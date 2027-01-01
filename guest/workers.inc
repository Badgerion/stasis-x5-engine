/*
 * Dedicated Worker realms in one snapshotable QuickJS runtime. No new WASM
 * imports, no shared globals, no external threads or C/host pointers. Native
 * static queues, contexts and JSValue references live in linear memory.
 * Every cross-realm payload is copied using QuickJS's data-only writer.
 */

#define WORKER_COUNT_MAX 16
#define WORKER_QUEUE_MAX 128
#define WORKER_MSG_MAX (8u * 1024 * 1024)
#define WORKER_BYTES_MAX (64u * 1024 * 1024)
#define WORKER_TRANSFER_MAX 64
#define WORKER_SOURCE_MAX (8u * 1024 * 1024)
#define WORKER_BOOTSTRAP_MAX (256u * 1024)

typedef struct WorkerMessage {
    struct WorkerMessage *next;
    JSValue data;
    size_t bytes;
    int kind; /* 0 message, 1 error */
} WorkerMessage;

typedef struct {
    WorkerMessage *head, *tail;
    unsigned count;
} WorkerQueue;

typedef struct WorkerState {
    uint32_t id;
    JSContext *realm;
    char *url; /* Immutable normalized URL, guest malloc allocation. */
    JSValue code; /* Immutable entry source string, retained until reap. */
    int module, frame, started, ready, closed, prefer_timer;
    WorkerQueue inbox, outbox;
} WorkerState;

static WorkerState worker_slots[WORKER_COUNT_MAX];
static uint32_t worker_seq;
static size_t worker_queued_bytes;
static unsigned worker_active;
static JSClassID worker_arraybuffer_class;

static WorkerState *worker_find(uint32_t id)
{
    if (!id) return NULL;
    for (unsigned i=0; i<WORKER_COUNT_MAX; i++)
        if (worker_slots[i].id == id) return &worker_slots[i];
    return NULL;
}

static WorkerState *worker_for_context(JSContext *c)
{
    if (!c || c == ctx) return NULL;
    for (unsigned i=0; i<WORKER_COUNT_MAX; i++)
        if (worker_slots[i].realm == c) return &worker_slots[i];
    return NULL;
}

static JSValue worker_native_class(JSContext *c, JSValueConst t, int argc, JSValueConst *argv)
{
    (void)t;
    return JS_NewInt32(c, argc ? JS_GetClassID(argv[0]) : 0);
}

static int worker_queue_room(WorkerQueue *q, size_t size)
{
    return q->count < WORKER_QUEUE_MAX && size <= WORKER_MSG_MAX &&
        size <= WORKER_BYTES_MAX - worker_queued_bytes;
}

static void worker_queue_append(WorkerQueue *q, WorkerMessage *m)
{
    m->next = NULL;
    if (q->tail) q->tail->next = m;
    else q->head = m;
    q->tail = m;
    q->count++;
    worker_queued_bytes += m->bytes;
}

static WorkerMessage *worker_queue_pop(WorkerQueue *q)
{
    WorkerMessage *m = q->head;
    if (!m) return NULL;
    q->head = m->next;
    if (!q->head) q->tail = NULL;
    q->count--;
    worker_queued_bytes -= m->bytes;
    return m;
}

static void worker_queue_clear(JSContext *target, WorkerQueue *q)
{
    WorkerMessage *m;
    while ((m = worker_queue_pop(q))) {
        JS_FreeValue(target, m->data);
        free(m);
    }
}

static void worker_release_slot(WorkerState *w)
{
    if (w->realm || w->outbox.head) return;
    free(w->url);
    memset(w, 0, sizeof(*w));
}

/* Only receive JS Arrays of genuine, non-shared ArrayBuffers. Duplicates,
   detached buffers and other transferables (ports, canvas, ...) fail. */
static int worker_validate_transfers(JSContext *c, JSValueConst list,
                                     JSValue *buffers, unsigned *count)
{
    if (JS_IsArray(c, list) <= 0) return -1;
    JSValue length = JS_GetPropertyStr(c, list, "length");
    uint32_t n;
    int err = JS_ToUint32(c, &n, length);
    JS_FreeValue(c, length);
    if (err || n > WORKER_TRANSFER_MAX) return -1;
    for (uint32_t i=0; i<n; i++) {
        JSValue v = JS_GetPropertyUint32(c, list, i);
        if (JS_IsException(v)) return -1;
        buffers[(*count)++] = v;
        if (JS_GetClassID(v) != worker_arraybuffer_class) return -1;
        size_t len;
        if (!JS_GetArrayBuffer(c, &len, v)) {
            if (JS_HasException(c)) return -1;
        }
        for (uint32_t j=0; j<i; j++)
            if (JS_VALUE_GET_PTR(buffers[j]) == JS_VALUE_GET_PTR(v)) return -1;
    }
    return 0;
}

static void worker_release_transfers(JSContext *c, JSValue *buffers, unsigned count, int detach)
{
    for (unsigned i=0; i<count; i++) {
        if (detach) JS_DetachArrayBuffer(c, buffers[i]);
        JS_FreeValue(c, buffers[i]);
    }
}

static void worker_clear_exception(JSContext *c)
{
    if (JS_HasException(c)) JS_FreeValue(c, JS_GetException(c));
}

/* The graph is produced by the shared JS structured-clone codec. WriteObject
   never enables bytecode, modules or shared buffers. Decode in the actual
   destination realm before enqueuing; sender retains ownership until success.
   ArrayBuffer transfers are serialized/copied, then detached atomically. */
static JSValue worker_copy_graph(JSContext *source, JSContext *target, JSValueConst graph,
                                  JSValueConst transfers, WorkerQueue *queue)
{
    JSValue buffers[WORKER_TRANSFER_MAX];
    unsigned n = 0;
    if (queue && !worker_queue_room(queue, 0))
        return JS_ThrowRangeError(source, "worker message queue limit exceeded");
    if (worker_validate_transfers(source, transfers, buffers, &n) < 0) {
        worker_release_transfers(source, buffers, n, 0);
        worker_clear_exception(source);
        return JS_ThrowTypeError(source, "invalid or unsupported transfer list");
    }
    size_t size = 0;
    uint8_t *bytes = JS_WriteObject(source, &size, graph, JS_WRITE_OBJ_REFERENCE);
    if (!bytes) {
        worker_release_transfers(source, buffers, n, 0);
        return JS_EXCEPTION;
    }
    if (size > WORKER_MSG_MAX || (queue && !worker_queue_room(queue, size))) {
        js_free(source, bytes);
        worker_release_transfers(source, buffers, n, 0);
        return JS_ThrowRangeError(source, "worker message byte limit exceeded");
    }
    JSValue value = JS_ReadObject(target, bytes, size, JS_READ_OBJ_REFERENCE);
    js_free(source, bytes);
    if (JS_IsException(value)) {
        worker_clear_exception(target);
        worker_release_transfers(source, buffers, n, 0);
        return JS_ThrowTypeError(source, "structured clone decode failed");
    }
    /* Getters invoked by serialization must not invalidate transfer buffers.
       Recheck after reading, but before publishing the clone or detaching. */
    for (unsigned i=0; i<n; i++) {
        size_t len;
        if (!JS_GetArrayBuffer(source, &len, buffers[i]) && JS_HasException(source)) {
            worker_clear_exception(source); JS_FreeValue(target, value);
            worker_release_transfers(source, buffers, n, 0);
            return JS_ThrowTypeError(source, "transfer buffer was detached during serialization");
        }
    }
    if (queue) {
        if (!worker_queue_room(queue, size)) {
            JS_FreeValue(target, value); worker_release_transfers(source, buffers, n, 0);
            return JS_ThrowRangeError(source, "worker message queue limit exceeded");
        }
        WorkerMessage *m = malloc(sizeof(*m));
        if (!m) {
            JS_FreeValue(target, value); worker_release_transfers(source, buffers, n, 0);
            return JS_ThrowOutOfMemory(source);
        }
        m->data = value; m->kind = 0; m->bytes = size;
        worker_queue_append(queue, m);
        value = JS_UNDEFINED;
    }
    worker_release_transfers(source, buffers, n, 1);
    return value;
}

static JSValue worker_clone(JSContext *c, JSValueConst t, int argc, JSValueConst *argv)
{
    (void)t;
    if (argc != 2) return JS_ThrowTypeError(c, "clone requires graph and transfer list");
    return worker_copy_graph(c, c, argv[0], argv[1], NULL);
}

static JSValue worker_main_send(JSContext *c, JSValueConst t, int argc, JSValueConst *argv)
{
    (void)t;
    uint32_t id;
    if (c != ctx || worker_active) return JS_ThrowTypeError(c, "reentrant worker operation");
    if (argc != 3 || JS_ToUint32(c,&id,argv[0])) return JS_ThrowTypeError(c,"invalid worker message");
    WorkerState *w = worker_find(id);
    if (!w || w->closed || !w->realm) return JS_UNDEFINED;
    worker_active++;
    JSValue v = worker_copy_graph(c,w->realm,argv[1],argv[2],&w->inbox);
    worker_active--;
    return v;
}

static JSValue worker_child_send(JSContext *c, JSValueConst t, int argc, JSValueConst *argv)
{
    (void)t;
    WorkerState *w = worker_for_context(c);
    if (!w || w->closed) return JS_UNDEFINED;
    if (argc != 2) return JS_ThrowTypeError(c, "invalid worker message");
    worker_active++;
    JSValue v = worker_copy_graph(c,ctx,argv[0],argv[1],&w->outbox);
    worker_active--;
    return v;
}

static void worker_error_message(WorkerState *w, const char *message)
{
    size_t len = strlen(message);
    if (len > 4096) len = 4096;
    if (!worker_queue_room(&w->outbox,len+64)) return;
    WorkerMessage *m = malloc(sizeof(*m));
    if (!m) return;
    JSValue value = JS_NewStringLen(ctx,message,len);
    if (JS_IsException(value)) { worker_clear_exception(ctx); free(m); return; }
    m->data = value; m->kind = 1; m->bytes = len+64;
    worker_queue_append(&w->outbox,m);
}

static void worker_report_exception(WorkerState *w)
{
    if (!w->realm) return;
    JSContext *c = w->realm;
    JSValue ex = JS_GetException(c);
    JSValue name = JS_UNDEFINED, msg = JS_UNDEFINED;
    if (JS_IsObject(ex) && interrupt_polls) {
        name = JS_GetPropertyStr(c,ex,"name");
        worker_clear_exception(c);
        msg = JS_GetPropertyStr(c,ex,"message");
        worker_clear_exception(c);
    }
    const char *n = JS_IsString(name) ? JS_ToCString(c,name) : NULL;
    const char *m = JS_IsString(msg) ? JS_ToCString(c,msg) :
                    JS_IsString(ex) ? JS_ToCString(c,ex) : NULL;
    char buf[4096];
    snprintf(buf,sizeof(buf),"%.128s: %.3900s",n?n:"Error",m?m:interrupt_polls?"worker execution failed":"worker interrupted");
    worker_error_message(w,buf);
    if (n) JS_FreeCString(c,n);
    if (m) JS_FreeCString(c,m);
    JS_FreeValue(c,name); JS_FreeValue(c,msg); JS_FreeValue(c,ex);
}

static void worker_discard_rejections(JSContext *c)
{
    unsigned retained = 0;
    for (unsigned i=0; i<rejection_count; i++) {
        if (rejections[i].realm == c) {
            JS_FreeValue(c,rejections[i].promise);
            JS_FreeValue(c,rejections[i].reason);
        } else rejections[retained++] = rejections[i];
    }
    rejection_count = retained;
}

static void worker_reap_closed(void)
{
    if (worker_active) return;
    for (unsigned i=0; i<WORKER_COUNT_MAX; i++) {
        WorkerState *w = &worker_slots[i];
        if (!w->closed || !w->realm) continue;
        JSContext *c = w->realm;
        JS_DiscardContextJobs(c);
        worker_discard_rejections(c);
        worker_queue_clear(c,&w->inbox);
        JS_FreeValue(c,w->code);
        w->code = JS_UNDEFINED;
        w->realm = NULL;
        JS_FreeContext(c);
        worker_release_slot(w);
    }
}

/* Worker source lookups use only main's explicit source resolver gateway.
   Pass immutable worker URL and primitive strings, never main realm objects.
   The gateway applies same-origin restrictions; host separately authorizes
   the requested resource. No arbitrary application host method is copied. */
static JSValue worker_resolver(JSContext *c, JSValueConst t, int argc, JSValueConst *argv, int magic)
{
    (void)t;
    WorkerState *w = worker_for_context(c);
    if (!w || w->closed) return JS_ThrowTypeError(c,"worker is closed");
    if (argc != (magic ? 1 : 2)) return JS_ThrowTypeError(c,"invalid worker source arguments");
    for (int i=0;i<argc;i++)
        if (!JS_IsString(argv[i])) return JS_ThrowTypeError(c,"worker URL must be a string");
    if (magic) {
        const char *u=JS_ToCString(c,argv[0]);
        if (!u) return JS_EXCEPTION;
        int same=!strcmp(u,w->url);
        JS_FreeCString(c,u);
        if (same) return JS_DupValue(c,w->code);
    }
    JSValue args[3];
    args[0]=JS_NewString(ctx,w->url);
    for (int i=0;i<argc;i++) args[i+1]=JS_DupValue(ctx,argv[i]);
    JSValue global=JS_GetGlobalObject(ctx);
    JSValue fn=JS_GetPropertyStr(ctx,global,magic?"__stasisWorkerSourceGateway":"__stasisWorkerNormalizeGateway");
    JS_FreeValue(ctx,global);
    JSValue result;
    worker_active++;
    if (JS_IsFunction(ctx,fn)) result=JS_Call(ctx,fn,JS_UNDEFINED,argc+1,args);
    else result=JS_ThrowTypeError(ctx,"worker source gateway unavailable");
    worker_active--;
    JS_FreeValue(ctx,fn);
    for(int i=0;i<argc+1;i++) JS_FreeValue(ctx,args[i]);
    if (!JS_IsString(result)) {
        if(JS_IsException(result)) worker_clear_exception(ctx);
        JS_FreeValue(ctx,result);
        return JS_ThrowTypeError(c,magic?"worker source unavailable or blocked":"worker URL unavailable or blocked");
    }
    /* Strings are immutable, runtime-owned values, safe across realms. */
    return result;
}

static JSValue worker_child_ready(JSContext *c, JSValueConst t, int argc, JSValueConst *argv)
{
    (void)t; (void)argc; (void)argv;
    WorkerState *w=worker_for_context(c);
    if(w && !w->closed) w->ready=1;
    return JS_UNDEFINED;
}

static JSValue worker_child_close(JSContext *c, JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;(void)argc;(void)argv;
    WorkerState *w=worker_for_context(c);
    if(w) w->closed=1;
    return JS_UNDEFINED;
}

static JSValue worker_child_error(JSContext *c, JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    WorkerState *w=worker_for_context(c);
    if(!w || w->closed) return JS_UNDEFINED;
    if(argc<1 || !JS_IsString(argv[0])) return JS_ThrowTypeError(c,"invalid worker error");
    const char *s=JS_ToCString(c,argv[0]);
    if(!s) return JS_EXCEPTION;
    worker_error_message(w,s);
    JS_FreeCString(c,s);
    if(argc>1 && JS_ToBool(c,argv[1])) w->closed=1;
    return JS_UNDEFINED;
}

/*
 * Realm-authenticated worker network bridge. ID and script URL come from the
 * native WorkerState, not caller-supplied metadata. Only primitive JSON
 * strings/IDs cross contexts; every trusted host dispatch is still validated
 * by the owning page's NetworkPolicy. No host transport lives in a worker.
 */
#define WORKER_NETWORK_JSON_MAX (6u * 1024 * 1024)
#define WORKER_NETWORK_RESULT_MAX (20u * 1024 * 1024)

static int worker_network_sequence(JSContext *c, JSValueConst arg, int64_t *sequence)
{
    double n;
    if (!JS_IsNumber(arg) || JS_ToFloat64(c,&n,arg) || !(n>=1 && n<=9007199254740991.0) ||
        (double)(int64_t)n != n) return -1;
    *sequence=(int64_t)n;
    return 0;
}

static int worker_network_string(JSContext *c, JSValueConst arg,size_t max)
{
    if(!JS_IsString(arg))return 0;
    size_t len;
    const char *s=JS_ToCStringLen(c,&len,arg);
    if(!s)return 0;
    JS_FreeCString(c,s);
    return len<=max;
}

static JSValue worker_network_call_broker(JSContext *c,WorkerState *w,const char *hook,
                                          int argc, JSValueConst *args)
{
    worker_active++;
    JSValue result=module_hook(ctx,hook,argc,args);
    worker_active--;
    if(JS_IsException(result)){
        worker_clear_exception(ctx);
        return JS_ThrowTypeError(c,"worker network broker rejected the operation");
    }
    /* Only scalar return values are allowed across the boundary. */
    if(!JS_IsBool(result)&&!JS_IsNumber(result)){
        JS_FreeValue(ctx,result);
        return JS_ThrowTypeError(c,"invalid worker network broker result");
    }
    return result;
}

static JSValue worker_network_submit(JSContext *c, JSValueConst this_val,int argc,JSValueConst *argv)
{
    (void)this_val;
    WorkerState *w=worker_for_context(c);
    if(!w||w->closed)return JS_ThrowTypeError(c,"worker is closed");
    if(argc!=1||!worker_network_string(c,argv[0],WORKER_NETWORK_JSON_MAX)){
        worker_clear_exception(c);return JS_ThrowTypeError(c,"invalid worker network request");
    }
    JSValue args[3]={JS_NewUint32(ctx,w->id),JS_NewString(ctx,w->url),JS_DupValue(ctx,argv[0])};
    JSValue ret=worker_network_call_broker(c,w,"__stasisWorkerNetworkSubmitBridge",3,args);
    for(int i=0;i<3;i++)JS_FreeValue(ctx,args[i]);
    return ret;
}

static JSValue worker_network_cancel(JSContext *c,JSValueConst this_val,int argc,JSValueConst *argv)
{
    (void)this_val;
    WorkerState *w=worker_for_context(c);
    if(!w||w->closed)return JS_FALSE;
    int64_t seq;
    if(argc!=1||worker_network_sequence(c,argv[0],&seq))return JS_ThrowTypeError(c,"invalid worker network identifier");
    JSValue args[2]={JS_NewUint32(ctx,w->id),JS_NewInt64(ctx,seq)};
    JSValue ret=worker_network_call_broker(c,w,"__stasisWorkerNetworkCancelBridge",2,args);
    for(int i=0;i<2;i++)JS_FreeValue(ctx,args[i]);
    return ret;
}

static JSValue worker_main_network_alive(JSContext *c,JSValueConst this_val,int argc,JSValueConst *argv)
{
    (void)this_val;
    uint32_t id;
    if(c!=ctx||argc!=1||JS_ToUint32(c,&id,argv[0]))return JS_ThrowTypeError(c,"invalid worker id");
    WorkerState *w=worker_find(id);
    return JS_NewBool(c,w&&w->realm&&!w->closed&&!w->frame);
}

static JSValue worker_main_network_complete(JSContext *c,JSValueConst this_val,int argc,JSValueConst *argv)
{
    (void)this_val;
    uint32_t id;
    int64_t seq;
    if(c!=ctx||worker_active)return JS_ThrowTypeError(c,"reentrant worker network delivery");
    if(argc!=3||JS_ToUint32(c,&id,argv[0])||worker_network_sequence(c,argv[1],&seq)||
       !worker_network_string(c,argv[2],WORKER_NETWORK_RESULT_MAX)){
        worker_clear_exception(c);return JS_ThrowTypeError(c,"invalid worker network delivery");
    }
    WorkerState *w=worker_find(id);
    if(!w||!w->realm||w->closed||w->frame)return JS_FALSE;
    JSContext *child=w->realm;
    JSValue args[2]={JS_NewInt64(child,seq),JS_DupValue(child,argv[2])};
    worker_active++;
    JSValue result=module_hook(child,"__stasisWorkerNetworkDeliver",2,args);
    int delivered=0;
    if(JS_IsException(result))worker_report_exception(w);
    else delivered=JS_IsBool(result)&&JS_ToBool(child,result);
    JS_FreeValue(child,result);
    JS_FreeValue(child,args[0]);JS_FreeValue(child,args[1]);
    worker_active--;
    worker_reap_closed();
    return JS_NewBool(c,delivered);
}

static void worker_def(JSContext *c, JSValue global, const char *name, JSCFunction *fn, int argc)
{
    JS_DefinePropertyValueStr(c,global,name,JS_NewCFunction(c,fn,name,argc),0);
}

static JSValue worker_main_create_impl(JSContext *c, JSValueConst t,int argc,JSValueConst *argv,int frame)
{
    (void)t;
    if(c!=ctx || worker_active) return JS_ThrowTypeError(c,"reentrant worker creation");
    if(argc!=4 || !JS_IsString(argv[0]) || !JS_IsString(argv[1]) || !JS_IsString(argv[2]))
        return JS_ThrowTypeError(c,"invalid worker source");
    worker_reap_closed();
    WorkerState *w=NULL;
    for(unsigned i=0;i<WORKER_COUNT_MAX;i++) if(!worker_slots[i].id) { w=&worker_slots[i]; break; }
    if(!w || worker_seq==UINT_MAX) return JS_ThrowRangeError(c,"worker realm capacity exceeded");
    size_t url_len, code_len, boot_len;
    const char *url=JS_ToCStringLen(c,&url_len,argv[0]);
    const char *code=JS_ToCStringLen(c,&code_len,argv[1]);
    const char *boot=JS_ToCStringLen(c,&boot_len,argv[2]);
    if(!url || !code || !boot || !url_len || url_len>8192 || memchr(url,0,url_len) ||
       code_len>WORKER_SOURCE_MAX || boot_len>(frame?1024u*1024u:WORKER_BOOTSTRAP_MAX)) {
        if(url)JS_FreeCString(c,url); if(code)JS_FreeCString(c,code); if(boot)JS_FreeCString(c,boot);
        worker_clear_exception(c);
        return JS_ThrowRangeError(c,"worker source exceeds limits or URL is invalid");
    }
    w->url=malloc(url_len+1);
    if(!w->url) { JS_FreeCString(c,url);JS_FreeCString(c,code);JS_FreeCString(c,boot);return JS_ThrowOutOfMemory(c); }
    memcpy(w->url,url,url_len+1);
    w->id=++worker_seq; w->frame=frame; w->module=frame?0:JS_ToBool(c,argv[3]);
    w->realm=JS_NewContext(rt);
    JS_FreeCString(c,url); JS_FreeCString(c,code);
    if(!w->realm) { free(w->url);memset(w,0,sizeof(*w));JS_FreeCString(c,boot);return JS_ThrowOutOfMemory(c); }
    JSContext *child=w->realm;
    /* Code is a string (no realm-owned object). Retain it before constructor
       returns so an immediately revoked Blob URL still boots this worker. */
    w->code=JS_DupValue(child,argv[1]);
    JSValue g=JS_GetGlobalObject(child);
    worker_def(child,g,"__stasisNow",now_fn,0);
    worker_def(child,g,"__stasisEvalClassic",eval_classic,2);
    worker_def(child,g,"__stasisTakeUnhandledRejections",drain_rejections,0);
    worker_def(child,g,"__stasisNativeCloneClass",worker_native_class,1);
    worker_def(child,g,"__stasisNativeClone",worker_clone,2);
    worker_def(child,g,"__stasisWorkerPost",worker_child_send,2);
    worker_def(child,g,"__stasisWorkerReady",worker_child_ready,0);
    worker_def(child,g,"__stasisWorkerFail",worker_child_error,2);
    if (!frame) {
    install_nested_api(child,g);
    worker_def(child,g,"__stasisWorkerClose",worker_child_close,0);
    worker_def(child,g,"__stasisWorkerNetworkSubmit",worker_network_submit,1);
    worker_def(child,g,"__stasisWorkerNetworkCancel",worker_network_cancel,1);
    JS_DefinePropertyValueStr(child,g,"__stasisWorkerResolve",
        JS_NewCFunctionMagic(child,worker_resolver,"__stasisWorkerResolve",2,JS_CFUNC_generic_magic,0),0);
    JS_DefinePropertyValueStr(child,g,"__stasisWorkerRead",
        JS_NewCFunctionMagic(child,worker_resolver,"__stasisWorkerRead",1,JS_CFUNC_generic_magic,1),0);
    JS_DefinePropertyValueStr(child,g,"__stasisWorkerEntryURL",JS_NewString(child,w->url),0);
    JS_DefinePropertyValueStr(child,g,"__stasisWorkerIsModule",JS_NewBool(child,w->module),0);
    } else {
        /* Pure reserved layout only; never copy an application host callback. */
        JSValue parent_global=JS_GetGlobalObject(ctx);
        JSValue layout=JS_GetPropertyStr(ctx,parent_global,"__stasisNativeLayout");
        if(JS_IsFunction(ctx,layout)) {
            JSValue layout_id=JS_NewInt32(child,-1);
            JS_DefinePropertyValueStr(child,g,"__stasisNativeLayout",JS_NewCFunctionData(child,host_fn,3,0,1,&layout_id),0);
            JS_FreeValue(child,layout_id);
        }
        JS_FreeValue(ctx,layout);JS_FreeValue(ctx,parent_global);
    }
    /* Reserved entropy capability only (no ordinary host functions). */
    JSValue entropy_id=JS_NewInt32(child,-2);
    JS_DefinePropertyValueStr(child,g,"__stasisRandomBytes",JS_NewCFunctionData(child,host_fn,1,0,1,&entropy_id),0);
    JS_FreeValue(child,entropy_id);
    JS_FreeValue(child,g);
    worker_active++;
    JSValue init=JS_Eval(child,boot,boot_len,"<stasis-worker-bootstrap>",JS_EVAL_TYPE_GLOBAL);
    worker_active--;
    JS_FreeCString(c,boot);
    if(JS_IsException(init)) {
        worker_clear_exception(child); w->closed=1; worker_reap_closed();
        return JS_ThrowTypeError(c,"worker realm bootstrap failed");
    }
    JS_FreeValue(child,init);
    return JS_NewUint32(c,w->id);
}

static JSValue worker_main_create(JSContext *c, JSValueConst t,int argc,JSValueConst *argv) {return worker_main_create_impl(c,t,argc,argv,0);}
static JSValue frame_main_create(JSContext *c, JSValueConst t,int argc,JSValueConst *argv) {return worker_main_create_impl(c,t,argc,argv,1);}

static JSValue worker_main_step(JSContext *c, JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    uint32_t id;
    if(c!=ctx || worker_active) return JS_ThrowTypeError(c,"reentrant worker operation");
    if(argc!=1 || JS_ToUint32(c,&id,argv[0])) return JS_ThrowTypeError(c,"invalid worker id");
    WorkerState *w=worker_find(id);
    if(!w || w->closed || !w->realm) { worker_reap_closed();return JS_NewInt32(c,0); }
    JSContext *child=w->realm; JSValue result=JS_UNDEFINED;
    int did_work=0;
    worker_active++;
    if(!w->started) {
        w->started=1; did_work=1;
        if(w->module) result=module_hook(child,"__stasisWorkerStartModule",0,NULL);
        else {
            size_t len;
            const char *source=JS_ToCStringLen(child,&len,w->code);
            if(!source) result=JS_EXCEPTION;
            else { result=JS_Eval(child,source,len,w->url,JS_EVAL_TYPE_GLOBAL);JS_FreeCString(child,source); }
            if(!JS_IsException(result)) w->ready=1;
        }
        if(JS_IsException(result)) { worker_report_exception(w);w->closed=1; }
    } else {
        /* Alternate task sources. A continuous message stream cannot
           starve a due timer; do not run two callbacks in the same step. */
        int have_message = w->ready && w->inbox.head;
        if (!have_message || w->prefer_timer) {
            result=module_hook(child,"__stasisWorkerTick",0,NULL);
            if(JS_IsException(result)) { worker_report_exception(w);did_work=1; }
            else did_work=JS_ToBool(child,result);
            if(!did_work && have_message && !w->closed) {
                JS_FreeValue(child,result);result=JS_UNDEFINED;
            }
        }
        if(!did_work && have_message && !w->closed) {
            WorkerMessage *m=worker_queue_pop(&w->inbox);
            did_work=1;
            result=module_hook(child,"__stasisWorkerDeliver",1,&m->data);
            JS_FreeValue(child,m->data);free(m);
            if(JS_IsException(result)) worker_report_exception(w);
            w->prefer_timer=1;
        } else w->prefer_timer=0;
    }
    JS_FreeValue(child,result);
    worker_active--;
    worker_reap_closed();
    return JS_NewInt32(c,did_work);
}

static JSValue worker_main_take(JSContext *c, JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    uint32_t id;
    if(c!=ctx || worker_active) return JS_ThrowTypeError(c,"reentrant worker operation");
    if(argc!=1 || JS_ToUint32(c,&id,argv[0])) return JS_ThrowTypeError(c,"invalid worker id");
    WorkerState *w=worker_find(id);
    if(!w) return JS_NULL;
    WorkerMessage *m=worker_queue_pop(&w->outbox);
    if(!m) { worker_release_slot(w);return JS_NULL; }
    JSValue event=JS_NewObject(c);
    if(JS_IsException(event)) { JS_FreeValue(c,m->data);free(m);return event; }
    JS_SetPropertyStr(c,event,"kind",JS_NewInt32(c,m->kind));
    JS_SetPropertyStr(c,event,"data",m->data);
    free(m);
    worker_release_slot(w);
    return event;
}

static JSValue worker_main_terminate(JSContext *c, JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    uint32_t id;
    if(c!=ctx || worker_active) return JS_ThrowTypeError(c,"reentrant worker operation");
    if(argc!=1 || JS_ToUint32(c,&id,argv[0])) return JS_ThrowTypeError(c,"invalid worker id");
    WorkerState *w=worker_find(id);
    if(w) { w->closed=1;worker_queue_clear(c,&w->outbox);worker_reap_closed();worker_release_slot(w); }
    return JS_UNDEFINED;
}

static JSValue worker_main_exists(JSContext *c, JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    uint32_t id;
    if(c!=ctx || argc!=1 || JS_ToUint32(c,&id,argv[0])) return JS_ThrowTypeError(c,"invalid worker id");
    return JS_NewBool(c,worker_find(id)!=NULL);
}

static void install_worker_main_api(JSContext *c, JSValue global)
{
    JSValue sample = JS_NewArrayBufferCopy(c,(const uint8_t *)"",0);
    worker_arraybuffer_class=JS_GetClassID(sample);
    JS_FreeValue(c,sample);
    worker_def(c,global,"__stasisNativeCloneClass",worker_native_class,1);
    worker_def(c,global,"__stasisNativeClone",worker_clone,2);
    worker_def(c,global,"__stasisNativeWorkerCreate",worker_main_create,4);
    worker_def(c,global,"__stasisNativeFrameCreate",frame_main_create,4);
    worker_def(c,global,"__stasisNativeWorkerSend",worker_main_send,3);
    worker_def(c,global,"__stasisNativeWorkerStep",worker_main_step,1);
    worker_def(c,global,"__stasisNativeWorkerTake",worker_main_take,1);
    worker_def(c,global,"__stasisNativeWorkerTerminate",worker_main_terminate,1);
    worker_def(c,global,"__stasisNativeWorkerExists",worker_main_exists,1);
    worker_def(c,global,"__stasisNativeWorkerNetworkAlive",worker_main_network_alive,1);
    worker_def(c,global,"__stasisNativeWorkerNetworkComplete",worker_main_network_complete,3);
}
