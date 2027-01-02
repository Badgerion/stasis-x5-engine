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
#define WORKER_GRAPHICS_SOURCE_MAX (256u * 1024) /* immutable host-selected graphics profile */
#define WORKER_INTL_SOURCE_MAX (1024u * 1024) /* engine-only immutable generated Intl source */
#define FRAME_WORKER_CAPTURE_MAX (16u * 1024 * 1024)
#define FRAME_WORKER_CAPTURE_GUEST (32u * 1024 * 1024)
/* Classic importScripts is synchronous, so cap all attempted reads and
   total imported source bytes across the lifetime of each worker and guest.
   Counters live in guest memory and cannot reset on checkpoint/resumption. */
#define CLASSIC_IMPORT_WORKER_COUNT_MAX 256u
#define CLASSIC_IMPORT_GUEST_COUNT_MAX 2048u
#define CLASSIC_IMPORT_WORKER_BYTES_MAX (32u * 1024 * 1024)
#define CLASSIC_IMPORT_GUEST_BYTES_MAX (64u * 1024 * 1024)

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
    uint32_t id, owner; /* 0 main; otherwise an actual owning frame ID. */
    JSContext *realm;
    char *url; /* Immutable normalized URL, guest malloc allocation. */
    JSValue code; /* Immutable entry source string, retained until reap. */
    int module, frame, started, ready, closed, prefer_timer, child_operation;
    unsigned classic_import_count;
    size_t classic_import_bytes, frame_worker_capture_bytes;
    WorkerQueue inbox, outbox;
} WorkerState;

static WorkerState worker_slots[WORKER_COUNT_MAX];
static uint32_t worker_seq;
static size_t worker_queued_bytes, frame_worker_capture_bytes;
static unsigned classic_import_count;
static size_t classic_import_bytes;
static int worker_classic_import_host_id=-1;
static unsigned worker_active;
static unsigned port_active;
static JSClassID worker_arraybuffer_class;
/* One engine-owned immutable source copy, installed before application JS.
   Not included in arbitrary worker bootstrap allowance or worker messages. */
static char *worker_intl_source;
static size_t worker_intl_source_len;
static JSValue worker_install_intl_source(JSContext *c,JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    if(c!=ctx || worker_intl_source || worker_seq || argc!=1 || !JS_IsString(argv[0]))
        return JS_ThrowTypeError(c,"Intl source initialization is engine-only");
    size_t len=0;const char *source=JS_ToCStringLen(c,&len,argv[0]);
    if(!source)return JS_EXCEPTION;
    if(!len||len>WORKER_INTL_SOURCE_MAX||memchr(source,0,len)){
        JS_FreeCString(c,source);return JS_ThrowRangeError(c,"Intl source exceeds limit");
    }
    char *copy=malloc(len+1);
    if(!copy){JS_FreeCString(c,source);return JS_ThrowOutOfMemory(c);}
    memcpy(copy,source,len);copy[len]=0;JS_FreeCString(c,source);
    worker_intl_source=copy;worker_intl_source_len=len;
    return JS_UNDEFINED;
}

/* One immutable optional engine-owned graphics source, installed only during
   the host-selected main bootstrap. No worker/frame may enroll or replace it.
   The ordinary worker bootstrap byte limit is unchanged. */
static char *worker_graphics_source;
static size_t worker_graphics_source_len;
static JSValue worker_install_graphics_source(JSContext *c,JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    if(c!=ctx || worker_graphics_source || worker_seq || argc!=1 || !JS_IsString(argv[0]))
        return JS_ThrowTypeError(c,"graphics source initialization is engine-only");
    size_t len=0;const char *source=JS_ToCStringLen(c,&len,argv[0]);
    if(!source)return JS_EXCEPTION;
    if(!len||len>WORKER_GRAPHICS_SOURCE_MAX||memchr(source,0,len)){
        JS_FreeCString(c,source);return JS_ThrowRangeError(c,"graphics source exceeds limit");
    }
    char *copy=malloc(len+1);
    if(!copy){JS_FreeCString(c,source);return JS_ThrowOutOfMemory(c);}
    memcpy(copy,source,len);copy[len]=0;JS_FreeCString(c,source);
    worker_graphics_source=copy;worker_graphics_source_len=len;
    return JS_UNDEFINED;
}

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

static JSContext *worker_owner_context(WorkerState *w)
{
    if (!w->owner) return ctx;
    WorkerState *owner=worker_find(w->owner);
    return owner && owner->frame && !owner->closed ? owner->realm : NULL;
}

static int worker_caller(JSContext *c, uint32_t *id)
{
    if (port_active) return -1;
    if (c == ctx) {
        if (worker_active) return -1;
        *id=0; return 0;
    }
    WorkerState *owner=worker_for_context(c);
    if (!owner || !owner->frame || owner->closed || owner->child_operation) return -1;
    *id=owner->id; return 0;
}

static int worker_id(JSContext *c, JSValueConst value, uint32_t *id)
{
    double d;
    if(!JS_IsNumber(value)||JS_ToFloat64(c,&d,value)||!(d>=1&&d<=UINT_MAX)||(double)(uint32_t)d!=d)return -1;
    *id=(uint32_t)d; return 0;
}

static void worker_enter_child(uint32_t owner)
{
    if(owner)worker_find(owner)->child_operation++;
    worker_active++;
}

static void worker_leave_child(uint32_t owner)
{
    worker_active--;
    if(owner)worker_find(owner)->child_operation--;
}

static JSValue worker_native_class(JSContext *c, JSValueConst t, int argc, JSValueConst *argv)
{
    (void)t;
    return JS_NewInt32(c, argc ? JS_GetClassID(argv[0]) : 0);
}

static JSValue worker_native_view(JSContext *c, JSValueConst t, int argc, JSValueConst *argv)
{
    (void)t;
    return JS_StasisArrayBufferViewInfo(c, argc ? argv[0] : JS_UNDEFINED);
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

/*
 * Transferable port capabilities. Native JS classes are unforgeable; only
 * the unique live handle owns an endpoint. An in-flight endpoint is owned
 * by its enclosing byte queue, not by a JS object from another context.
 * All pointers refer solely to allocations inside the guest linear memory.
 */
#define PORT_COUNT_MAX 4096
#define PORT_QUEUE_MAX 128
#define PORT_MAIN_MESSAGES 1024
#define PORT_MAIN_BYTES (64u * 1024 * 1024)
#define PORT_CHILD_MESSAGES 256
#define PORT_CHILD_BYTES (8u * 1024 * 1024)
#define PORT_PER_BYTES (16u * 1024 * 1024)
#define PORT_QUEUE_NESTING 64

typedef struct PortEndpoint PortEndpoint;
typedef struct PortMessage {
    struct PortMessage *next;
    uint8_t *wire;
    size_t size, charge;
    uint64_t sequence;
    unsigned count;
    PortEndpoint *ports[];
} PortMessage;

struct PortEndpoint {
    PortEndpoint *next, *peer, *container; /* owning port queue, if in flight */
    PortMessage *head, *tail;
    size_t bytes;
    unsigned count;
    uint64_t identity;
    uint32_t owner; /* 0 main, otherwise immutable native worker/frame ID. */
    unsigned closed, pending_free;
};
static PortEndpoint *port_endpoints;
static unsigned port_count;
static uint64_t port_sequence,port_identity;
static JSClassID port_handle_class;

static void port_destroy(PortEndpoint *p);

static void port_release_message(PortMessage *m)
{
    for (unsigned i=0;i<m->count;i++) port_destroy(m->ports[i]);
    js_free_rt(rt,m->wire);
    free(m);
}

static void port_close_endpoint(PortEndpoint *p)
{
    if(!p||p->closed)return;
    p->closed=1;
    if(p->peer){p->peer->peer=NULL;p->peer=NULL;}
    PortMessage *m=p->head;
    p->head=p->tail=NULL;p->count=0;p->bytes=0;
    while(m){PortMessage *next=m->next;port_release_message(m);m=next;}
}
static void port_destroy(PortEndpoint *p)
{
    if(!p)return;
    port_close_endpoint(p);
    PortEndpoint **at=&port_endpoints;
    while(*at && *at!=p)at=&(*at)->next;
    if(*at){*at=p->next;port_count--;free(p);}
}
static void port_finalizer(JSRuntime *r,JSValue value)
{
    (void)r;
    PortEndpoint *p=JS_GetOpaque(value,port_handle_class);
    if(p && port_active)p->pending_free=1;else port_destroy(p);
}
static void port_finish(void)
{
    if(--port_active)return;
    for(;;){PortEndpoint *p=port_endpoints;while(p&&!p->pending_free)p=p->next;if(!p)break;port_destroy(p);}
}
static int port_init_class(JSRuntime *r)
{
    JSClassDef cls={.class_name="StasisMessagePortCapability",.finalizer=port_finalizer};
    JS_NewClassID(&port_handle_class);
    return JS_NewClass(r,port_handle_class,&cls);
}
static int port_owner(JSContext *c,uint32_t *id)
{
    if(c==ctx){*id=0;return 0;}
    WorkerState *w=worker_for_context(c);
    if(!w||w->closed)return -1;
    *id=w->id;return 0;
}
static PortEndpoint *port_get(JSContext *c,JSValueConst val)
{
    uint32_t owner;
    PortEndpoint *p=JS_GetOpaque(val,port_handle_class);
    if(!p||p->closed||port_owner(c,&owner)||p->owner!=owner)return NULL;
    return p;
}
static void port_retire_realm(uint32_t owner)
{
    /* Closing one endpoint can destroy its queued child capabilities. Never
       hold an iterator across recursive destruction. Existing JS handles
       stay valid allocations (closed) until the QuickJS finalizer runs. */
    for(;;){
        PortEndpoint *p=port_endpoints;
        while(p&&(p->owner!=owner||p->closed))p=p->next;
        if(!p)break;
        port_close_endpoint(p);
    }
}
static PortEndpoint *port_allocate(uint32_t owner)
{
    if(port_count>=PORT_COUNT_MAX||port_identity>=9007199254740991ULL)return NULL;
    PortEndpoint *p=calloc(1,sizeof(*p));
    if(p){p->identity=++port_identity;p->owner=owner;p->next=port_endpoints;port_endpoints=p;port_count++;}
    return p;
}
static JSValue port_new_handle(JSContext *c)
{
    return JS_NewObjectClass(c,port_handle_class);
}
static JSValue port_quota(JSContext *c,const char *message)
{
    return JS_ThrowRangeError(c,"MessagePort %s",message);
}
static JSValue port_pair(JSContext *c,JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;(void)argv;
    uint32_t owner;
    if(port_active||argc!=0||port_owner(c,&owner))return JS_ThrowTypeError(c,"invalid port creation");
    if(port_count>PORT_COUNT_MAX-2)JS_RunGC(rt);
    if(port_count>PORT_COUNT_MAX-2)return port_quota(c,"endpoint capacity exceeded");
    JSValue a=port_new_handle(c),b=port_new_handle(c),list=JS_NewArray(c);
    if(JS_IsException(a)||JS_IsException(b)||JS_IsException(list)){
        JS_FreeValue(c,a);JS_FreeValue(c,b);JS_FreeValue(c,list);return JS_EXCEPTION;
    }
    PortEndpoint *one=port_allocate(owner),*two=port_allocate(owner);
    if(!one||!two){port_destroy(one);port_destroy(two);JS_FreeValue(c,a);JS_FreeValue(c,b);JS_FreeValue(c,list);return JS_ThrowOutOfMemory(c);}
    one->peer=two;two->peer=one;
    JS_SetOpaque(a,one);JS_SetOpaque(b,two);
    if(JS_DefinePropertyValueUint32(c,list,0,a,JS_PROP_C_W_E)<0){
        JS_FreeValue(c,b);JS_FreeValue(c,list);return JS_EXCEPTION;
    }
    if(JS_DefinePropertyValueUint32(c,list,1,b,JS_PROP_C_W_E)<0){
        JS_FreeValue(c,list);return JS_EXCEPTION;
    }
    return list;
}
static JSValue port_close(JSContext *c,JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    if(port_active||argc!=1||JS_GetClassID(argv[0])!=port_handle_class)return JS_ThrowTypeError(c,"invalid port close");
    PortEndpoint *p=port_get(c,argv[0]);
    if(p){JS_SetOpaque(argv[0],NULL);port_destroy(p);}
    return JS_UNDEFINED;
}
static JSValue port_peek(JSContext *c,JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    if(argc!=1||JS_GetClassID(argv[0])!=port_handle_class)return JS_ThrowTypeError(c,"invalid port capability");
    PortEndpoint *p=port_get(c,argv[0]);
    if(!p)return JS_NewInt32(c,-1);
    if(p->head)return JS_NewInt64(c,p->head->sequence);
    return JS_NewInt32(c,p->peer?0:-1);
}
/* Local identity is scheduling/GC metadata only, never authorization.
   No operation accepts an endpoint identity as a capability. */
static JSValue port_info(JSContext *c,JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    if(argc!=1||JS_GetClassID(argv[0])!=port_handle_class)return JS_ThrowTypeError(c,"invalid port capability");
    PortEndpoint *p=port_get(c,argv[0]);
    if(!p)return JS_NULL;
    uint64_t id=p->identity,peer=p->peer&&p->peer->owner==p->owner?p->peer->identity:0;
    JSValue pair=JS_NewArray(c);
    if(JS_IsException(pair))return pair;
    if(JS_DefinePropertyValueUint32(c,pair,0,JS_NewInt64(c,id),JS_PROP_C_W_E)<0||
       JS_DefinePropertyValueUint32(c,pair,1,JS_NewInt64(c,peer),JS_PROP_C_W_E)<0){JS_FreeValue(c,pair);return JS_EXCEPTION;}
    return pair;
}
/* Transfer lists use ordinary scoped JSValue references only while the
   source context executes. No JS object crosses the boundary. */
typedef struct {
    unsigned count;
    JSValue handles[WORKER_TRANSFER_MAX];
    PortEndpoint *ports[WORKER_TRANSFER_MAX];
} PortBatch;
static void port_release_batch(JSContext *c,PortBatch *b)
{
    for(unsigned i=0;i<b->count;i++)JS_FreeValue(c,b->handles[i]);
}
static int port_read_batch(JSContext *c,JSValueConst list,PortBatch *b)
{
    if(JS_IsArray(c,list)<=0)return -1;
    JSValue length=JS_GetPropertyStr(c,list,"length");
    uint32_t n;
    int bad=JS_ToUint32(c,&n,length);JS_FreeValue(c,length);
    if(bad||n>WORKER_TRANSFER_MAX)return -1;
    for(unsigned i=0;i<n;i++){
        JSValue handle=JS_GetPropertyUint32(c,list,i);
        if(JS_IsException(handle))return -1;
        unsigned j=b->count++;
        b->handles[j]=handle;b->ports[j]=port_get(c,handle);
        if(!b->ports[j])return -1;
        for(unsigned k=0;k<j;k++)if(b->ports[k]==b->ports[j])return -1;
    }
    return 0;
}
static int port_recheck_batch(JSContext *c,PortBatch *b,PortEndpoint *from,PortEndpoint *to)
{
    for(unsigned i=0;i<b->count;i++){
        PortEndpoint *p=port_get(c,b->handles[i]);
        if(!p||p!=b->ports[i]||p==from)return -1;
        /* A transferred endpoint cannot contain its destination anywhere
           in its in-flight queues: that would form an ownership cycle. */
        for(PortEndpoint *parent=to;parent;parent=parent->container)if(p==parent)return -1;
    }
    return 0;
}
/* In-flight children have the same logical owner as their containing
   endpoint; recursively move reservations with pending port messages.
   The ownership graph is a forest: the source cannot transfer a port
   already in flight, nor a destination into its own queue. */
static int port_move_cost(PortEndpoint *p,uint32_t owner,size_t *count,size_t *bytes,unsigned depth)
{
    if(depth>PORT_QUEUE_NESTING||(owner&&p->bytes>PORT_CHILD_BYTES))return -1;
    if(p->owner!=owner){*count+=p->count;*bytes+=p->bytes;}
    for(PortMessage *m=p->head;m;m=m->next)
        for(unsigned i=0;i<m->count;i++)if(port_move_cost(m->ports[i],owner,count,bytes,depth+1))return -1;
    return 0;
}
static void port_move(PortEndpoint *p,uint32_t owner)
{
    p->owner=owner;
    for(PortMessage *m=p->head;m;m=m->next)
        for(unsigned i=0;i<m->count;i++)port_move(m->ports[i],owner);
}
static int port_room(uint32_t owner,PortBatch *b,size_t count,size_t bytes,PortEndpoint *destination)
{
    for(PortEndpoint *p=port_endpoints;p;p=p->next)if(p->owner==owner){count+=p->count;bytes+=p->bytes;}
    unsigned depth=0;for(PortEndpoint *p=destination;p;p=p->container)depth++;
    for(unsigned i=0;i<b->count;i++)if(port_move_cost(b->ports[i],owner,&count,&bytes,depth))return 0;
    return count<=(owner?PORT_CHILD_MESSAGES:PORT_MAIN_MESSAGES)&&bytes<=(owner?PORT_CHILD_BYTES:PORT_MAIN_BYTES);
}
static void port_commit_batch(PortBatch *b,uint32_t owner,JSValue *handles,PortEndpoint *container)
{
    for(unsigned i=0;i<b->count;i++){
        JS_SetOpaque(b->handles[i],NULL);
        port_move(b->ports[i],owner);b->ports[i]->container=container;
        if(handles)JS_SetOpaque(handles[i],b->ports[i]);
    }
}
/* Prepare a realm-local delivery packet before ownership changes. The
   handle slots remain empty (safe to finalize on failure) until commit. */
static JSValue port_packet(JSContext *c,JSValue graph,unsigned count,JSValue *handles)
{
    JSValue packet=JS_NewObject(c),ports=JS_NewArray(c);
    if(JS_IsException(packet)||JS_IsException(ports)){
        JS_FreeValue(c,packet);JS_FreeValue(c,ports);JS_FreeValue(c,graph);return JS_EXCEPTION;
    }
    for(unsigned i=0;i<count;i++){
        JSValue val=port_new_handle(c);
        if(JS_IsException(val)){JS_FreeValue(c,packet);JS_FreeValue(c,ports);JS_FreeValue(c,graph);return JS_EXCEPTION;}
        handles[i]=val;
        if(JS_DefinePropertyValueUint32(c,ports,i,val,JS_PROP_C_W_E)<0){
            JS_FreeValue(c,packet);JS_FreeValue(c,ports);JS_FreeValue(c,graph);return JS_EXCEPTION;
        }
    }
    if(JS_DefinePropertyValueStr(c,packet,"graph",graph,JS_PROP_C_W_E)<0){
        JS_FreeValue(c,packet);JS_FreeValue(c,ports);return JS_EXCEPTION;
    }
    if(JS_DefinePropertyValueStr(c,packet,"ports",ports,JS_PROP_C_W_E)<0){JS_FreeValue(c,packet);return JS_EXCEPTION;}
    return packet;
}
static JSValue port_take(JSContext *c,JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    if(port_active||argc!=1||JS_GetClassID(argv[0])!=port_handle_class)return JS_ThrowTypeError(c,"invalid port receive");
    PortEndpoint *p=port_get(c,argv[0]);
    if(!p||!p->head)return JS_NULL;
    PortMessage *m=p->head;
    JSValue graph=JS_ReadObject(c,m->wire,m->size,JS_READ_OBJ_REFERENCE);
    if(JS_IsException(graph))return graph;
    JSValue handles[WORKER_TRANSFER_MAX];
    JSValue packet=port_packet(c,graph,m->count,handles);
    if(JS_IsException(packet))return packet;
    /* No fallible operation after ownership changes. */
    for(unsigned i=0;i<m->count;i++){m->ports[i]->container=NULL;JS_SetOpaque(handles[i],m->ports[i]);}
    p->head=m->next;if(!p->head)p->tail=NULL;
    p->count--;p->bytes-=m->charge;
    m->count=0;port_release_message(m);
    return packet;
}
static JSValue port_post_impl(JSContext *c,JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    uint32_t owner;
    if(argc!=4||JS_GetClassID(argv[0])!=port_handle_class||port_owner(c,&owner))
        return JS_ThrowTypeError(c,"invalid port post");
    PortEndpoint *from=port_get(c,argv[0]),*to=from?from->peer:NULL;
    JSValue buffers[WORKER_TRANSFER_MAX];unsigned n=0;PortBatch b={0};
    uint8_t *wire=NULL;size_t size=0;
    JSValue result=JS_EXCEPTION;
    if(worker_validate_transfers(c,argv[2],buffers,&n)||port_read_batch(c,argv[3],&b)||n+b.count>WORKER_TRANSFER_MAX||
       port_recheck_batch(c,&b,from,to)){
        worker_clear_exception(c);result=JS_ThrowTypeError(c,"invalid or unsupported transfer list");goto done;
    }
    wire=JS_WriteObject(c,&size,argv[1],JS_WRITE_OBJ_REFERENCE);
    if(!wire)goto done;
    if(size>WORKER_MSG_MAX){result=JS_ThrowRangeError(c,"structured clone byte limit exceeded");goto done;}
    /* Caller-supplied getters can run during validation/serialization.
       The port_active guard blocks reentrant native port mutations, and
       detached buffers are checked again before any commit. */
    for(unsigned i=0;i<n;i++){
        size_t len;if(!JS_GetArrayBuffer(c,&len,buffers[i])&&JS_HasException(c)){
            worker_clear_exception(c);result=JS_ThrowTypeError(c,"transfer buffer detached during serialization");goto done;
        }
    }
    if(port_recheck_batch(c,&b,from,to)){
        result=JS_ThrowTypeError(c,"port transfer invalidated during serialization");goto done;
    }
    if(to){
        size_t charge=size+sizeof(PortMessage)+b.count*sizeof(PortEndpoint *);
        size_t limit=to->owner?PORT_CHILD_BYTES:PORT_PER_BYTES;
        if(to->count>=PORT_QUEUE_MAX||charge>limit-to->bytes){result=port_quota(c,"pending queue capacity exceeded");goto done;}
        if(!port_room(to->owner,&b,1,charge,to)){result=port_quota(c,"aggregate pending queue capacity exceeded");goto done;}
        if(port_sequence>=9007199254740991ULL){result=port_quota(c,"sequence capacity exceeded");goto done;}
        PortMessage *m=malloc(sizeof(*m)+b.count*sizeof(PortEndpoint *));
        if(!m){result=JS_ThrowOutOfMemory(c);goto done;}
        m->next=NULL;m->wire=wire;wire=NULL;m->size=size;m->charge=charge;m->sequence=++port_sequence;m->count=b.count;
        for(unsigned i=0;i<b.count;i++)m->ports[i]=b.ports[i];
        port_commit_batch(&b,to->owner,NULL,to);
        if(to->tail)to->tail->next=m;else to->head=m;to->tail=m;to->count++;to->bytes+=charge;
    }else{
        /* Serialization and detachment still occur on disconnected sends. */
        port_commit_batch(&b,owner,NULL,NULL);
        for(unsigned i=0;i<b.count;i++)port_destroy(b.ports[i]);
    }
    worker_release_transfers(c,buffers,n,1);n=0;
    result=JS_UNDEFINED;
done:
    if(wire)js_free(c,wire);
    worker_release_transfers(c,buffers,n,0);
    port_release_batch(c,&b);
    return result;
}
static JSValue port_post(JSContext *c,JSValueConst t,int argc,JSValueConst *argv)
{
    if(port_active)return JS_ThrowTypeError(c,"reentrant port mutation");
    port_active++;JSValue result=port_post_impl(c,t,argc,argv);port_finish();return result;
}

/* The graph is produced by the shared JS structured-clone codec. WriteObject
   never enables bytecode, modules or shared buffers. Decode in the actual
   destination realm before enqueuing; sender retains ownership until success.
   ArrayBuffer transfers are serialized/copied, then detached atomically. */
static JSValue worker_copy_graph_impl(JSContext *source, JSContext *target, JSValueConst graph,
                                  JSValueConst transfers, JSValueConst port_list, WorkerQueue *queue)
{
    JSValue buffers[WORKER_TRANSFER_MAX];unsigned n=0;PortBatch b={0};
    uint32_t owner;
    JSValue result=JS_EXCEPTION,packet=JS_UNDEFINED;
    if(port_owner(target,&owner))return JS_ThrowTypeError(source,"invalid destination realm");
    if(queue&&!worker_queue_room(queue,0))return JS_ThrowRangeError(source,"worker message queue limit exceeded");
    if(worker_validate_transfers(source,transfers,buffers,&n)||port_read_batch(source,port_list,&b)||
       n+b.count>WORKER_TRANSFER_MAX){
        worker_clear_exception(source);result=JS_ThrowTypeError(source,"invalid or unsupported transfer list");goto done;
    }
    size_t size=0;
    uint8_t *bytes=JS_WriteObject(source,&size,graph,JS_WRITE_OBJ_REFERENCE);
    if(!bytes)goto done;
    if(size>WORKER_MSG_MAX||(queue&&!worker_queue_room(queue,size))){
        js_free(source,bytes);result=JS_ThrowRangeError(source,"worker message byte limit exceeded");goto done;
    }
    JSValue value=JS_ReadObject(target,bytes,size,JS_READ_OBJ_REFERENCE);
    js_free(source,bytes);
    if(JS_IsException(value)){
        worker_clear_exception(target);result=JS_ThrowTypeError(source,"structured clone decode failed");goto done;
    }
    JSValue handles[WORKER_TRANSFER_MAX];
    packet=port_packet(target,value,b.count,handles);
    if(JS_IsException(packet)){
        worker_clear_exception(target);result=JS_ThrowTypeError(source,"structured clone packet allocation failed");goto done;
    }
    for(unsigned i=0;i<n;i++){
        size_t len;if(!JS_GetArrayBuffer(source,&len,buffers[i])&&JS_HasException(source)){
            worker_clear_exception(source);result=JS_ThrowTypeError(source,"transfer buffer was detached during serialization");goto done;
        }
    }
    if(port_recheck_batch(source,&b,NULL,NULL)){
        result=JS_ThrowTypeError(source,"invalid transferred port");goto done;
    }
    if(!port_room(owner,&b,0,0,NULL)){
        result=port_quota(source,"aggregate pending queue capacity exceeded");goto done;
    }
    WorkerMessage *m=NULL;
    if(queue){
        if(!worker_queue_room(queue,size)){result=JS_ThrowRangeError(source,"worker message queue limit exceeded");goto done;}
        m=malloc(sizeof(*m));if(!m){result=JS_ThrowOutOfMemory(source);goto done;}
        m->data=packet;m->kind=0;m->bytes=size;
    }
    /* The receiving handles belong to the destination context. No
       fallible step follows the unique ownership transfer. */
    port_commit_batch(&b,owner,handles,NULL);
    if(queue){worker_queue_append(queue,m);result=JS_UNDEFINED;}
    else result=packet;
    packet=JS_UNDEFINED;
    worker_release_transfers(source,buffers,n,1);n=0;
done:
    JS_FreeValue(target,packet);
    worker_release_transfers(source,buffers,n,0);
    port_release_batch(source,&b);
    return result;
}
static JSValue worker_copy_graph(JSContext *source, JSContext *target, JSValueConst graph,
                                  JSValueConst transfers, JSValueConst ports, WorkerQueue *queue)
{
    if(port_active)return JS_ThrowTypeError(source,"reentrant structured clone");
    port_active++;
    JSValue ret=worker_copy_graph_impl(source,target,graph,transfers,ports,queue);
    port_finish();
    return ret;
}

static JSValue worker_clone(JSContext *c, JSValueConst t, int argc, JSValueConst *argv)
{
    (void)t;
    if (argc != 3) return JS_ThrowTypeError(c, "clone requires graph and transfer lists");
    return worker_copy_graph(c,c,argv[0],argv[1],argv[2],NULL);
}

static JSValue worker_main_send(JSContext *c, JSValueConst t, int argc, JSValueConst *argv)
{
    (void)t;
    uint32_t id,owner;
    if (worker_caller(c,&owner)) return JS_ThrowTypeError(c, "reentrant worker operation");
    if (argc != 4 || worker_id(c,argv[0],&id)) return JS_ThrowTypeError(c,"invalid worker message");
    WorkerState *w=worker_find(id);
    if(!w||w->owner!=owner||w->closed||!w->realm)return JS_UNDEFINED;
    worker_enter_child(owner);
    JSValue v=worker_copy_graph(c,w->realm,argv[1],argv[2],argv[3],&w->inbox);
    worker_leave_child(owner);
    return v;
}

static JSValue worker_child_send(JSContext *c, JSValueConst t, int argc, JSValueConst *argv)
{
    (void)t;
    WorkerState *w=worker_for_context(c);
    if(!w||w->closed)return JS_UNDEFINED;
    if(argc!=3)return JS_ThrowTypeError(c,"invalid worker message");
    JSContext *owner=worker_owner_context(w);
    if(!owner)return JS_UNDEFINED;
    worker_active++;
    JSValue v=worker_copy_graph(c,owner,argv[0],argv[1],argv[2],&w->outbox);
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
    JSContext *owner=worker_owner_context(w);
    if(!owner){free(m);return;}
    JSValue value = JS_NewStringLen(owner,message,len);
    if (JS_IsException(value)) { worker_clear_exception(owner); free(m); return; }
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
    if (worker_active || port_active) return;
    /* Retire descendants before their owner context: outbox messages are
       allocated in that realm, including transferred port handles. */
    for(unsigned i=0;i<WORKER_COUNT_MAX;i++){
        WorkerState *w=&worker_slots[i];
        if(!w->id||!w->owner)continue;
        WorkerState *owner=worker_find(w->owner);
        if(!owner||owner->closed||!owner->realm){
            w->closed=1;
            if(owner&&owner->realm)worker_queue_clear(owner->realm,&w->outbox);
            /* Normally the queue is already empty if its owner is gone. */
            else worker_queue_clear(ctx,&w->outbox);
            if(!w->realm)worker_release_slot(w);
        }
    }
    for (unsigned pass=0;pass<2;pass++) for (unsigned i=0; i<WORKER_COUNT_MAX; i++) {
        WorkerState *w = &worker_slots[i];
        if (!w->closed || !w->realm || (pass==0 && !w->owner)||(pass==1 && w->owner)) continue;
        JSContext *c = w->realm;
        frame_worker_capture_bytes-=w->frame_worker_capture_bytes;
        w->frame_worker_capture_bytes=0;
        port_retire_realm(w->id);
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

/* The native context identifies the immutable worker entry. ESM and
   classic importScripts use distinct capabilities. Only the latter can
   request an explicitly host-authorized cross-origin script; the classic
   gateway is unavailable to module workers or frames. Primitive strings
   cross realms, never main realm objects or arbitrary host methods. */
static JSValue worker_resolver(JSContext *c, JSValueConst t, int argc, JSValueConst *argv, int magic)
{
    (void)t;
    WorkerState *w = worker_for_context(c);
    int read = magic & 1, classic = magic & 2;
    if (!w || w->closed || w->frame) return JS_ThrowTypeError(c,"worker is closed");
    if (classic && w->module) return JS_ThrowTypeError(c,"classic script imports are unavailable in module workers");
    if (argc != (read ? 1 : 2)) return JS_ThrowTypeError(c,"invalid worker source arguments");
    for (int i=0;i<argc;i++)
        if (!JS_IsString(argv[i])) return JS_ThrowTypeError(c,"worker URL must be a string");
    if (classic && read) {
        if (w->classic_import_count >= CLASSIC_IMPORT_WORKER_COUNT_MAX ||
            classic_import_count >= CLASSIC_IMPORT_GUEST_COUNT_MAX ||
            w->classic_import_bytes >= CLASSIC_IMPORT_WORKER_BYTES_MAX ||
            classic_import_bytes >= CLASSIC_IMPORT_GUEST_BYTES_MAX)
            return JS_ThrowRangeError(c,"classic worker import capacity exceeded");
        w->classic_import_count++;
        classic_import_count++;
    }
    if (read && !classic) {
        const char *u=JS_ToCString(c,argv[0]);
        if (!u) return JS_EXCEPTION;
        int same=!strcmp(u,w->url);
        JS_FreeCString(c,u);
        if (same) return JS_DupValue(c,w->code);
    }
    JSContext *owner=worker_owner_context(w);
    if(!owner)return JS_ThrowTypeError(c,"worker owner is closed");
    JSValue args[3];
    args[0]=JS_NewString(owner,w->url);
    for (int i=0;i<argc;i++) args[i+1]=JS_DupValue(owner,argv[i]);
    JSValue global=JS_GetGlobalObject(owner);
    const char *name=classic ? (read ? "__stasisWorkerClassicSourceGateway":"__stasisWorkerClassicNormalizeGateway") :
                                (read ? "__stasisWorkerSourceGateway":"__stasisWorkerNormalizeGateway");
    JSValue fn=JS_GetPropertyStr(owner,global,name);
    JS_FreeValue(owner,global);
    JSValue result;
    worker_enter_child(w->owner);
    if (JS_IsFunction(owner,fn)) result=JS_Call(owner,fn,JS_UNDEFINED,argc+1,args);
    else result=JS_ThrowTypeError(owner,"worker source gateway unavailable");
    /* The canonical gateway returns null for an external classic source.
       Only this native path, authenticated by the actual worker context,
       may invoke the hidden trusted host binding with immutable entry URL.
       A user calling the JS gateway from main never obtains external text. */
    if (!w->owner && classic && read && JS_IsNull(result))
        result=invoke_private_host(ctx,worker_classic_import_host_id,argc+1,args);
    worker_leave_child(w->owner);
    JS_FreeValue(owner,fn);
    for(int i=0;i<argc+1;i++) JS_FreeValue(owner,args[i]);
    if (!JS_IsString(result)) {
        if(JS_IsException(result)) worker_clear_exception(owner);
        JS_FreeValue(owner,result);
        return JS_ThrowTypeError(c,read?"worker source unavailable or blocked":"worker URL unavailable or blocked");
    }
    if (classic && read) {
        size_t bytes;
        const char *source=JS_ToCStringLen(owner,&bytes,result);
        if(!source) {
            worker_clear_exception(owner); JS_FreeValue(owner,result);
            return JS_ThrowTypeError(c,"worker script source unavailable");
        }
        JS_FreeCString(owner,source);
        if(bytes > WORKER_SOURCE_MAX || bytes > CLASSIC_IMPORT_WORKER_BYTES_MAX-w->classic_import_bytes ||
           bytes > CLASSIC_IMPORT_GUEST_BYTES_MAX-classic_import_bytes) {
            JS_FreeValue(owner,result);
            return JS_ThrowRangeError(c,"classic worker import byte capacity exceeded");
        }
        w->classic_import_bytes+=bytes;
        classic_import_bytes+=bytes;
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
    if(port_active)return JS_ThrowTypeError(c,"reentrant worker close");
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
    if(argc>1 && JS_ToBool(c,argv[1])&&!port_active) w->closed=1;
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
    if(!w||w->closed||w->owner||w->frame)return JS_ThrowTypeError(c,"worker network is unavailable");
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
    if(!w||w->closed||w->owner||w->frame)return JS_FALSE;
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
    return JS_NewBool(c,w&&w->realm&&!w->closed&&!w->frame&&!w->owner);
}

static JSValue worker_main_network_complete(JSContext *c,JSValueConst this_val,int argc,JSValueConst *argv)
{
    (void)this_val;
    uint32_t id;
    int64_t seq;
    if(c!=ctx||worker_active||port_active)return JS_ThrowTypeError(c,"reentrant worker network delivery");
    if(argc!=3||JS_ToUint32(c,&id,argv[0])||worker_network_sequence(c,argv[1],&seq)||
       !worker_network_string(c,argv[2],WORKER_NETWORK_RESULT_MAX)){
        worker_clear_exception(c);return JS_ThrowTypeError(c,"invalid worker network delivery");
    }
    WorkerState *w=worker_find(id);
    if(!w||!w->realm||w->closed||w->frame||w->owner)return JS_FALSE;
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

static JSValue worker_main_create(JSContext *,JSValueConst,int,JSValueConst *);
static JSValue worker_main_step(JSContext *,JSValueConst,int,JSValueConst *);
static JSValue worker_main_take(JSContext *,JSValueConst,int,JSValueConst *);
static JSValue worker_main_terminate(JSContext *,JSValueConst,int,JSValueConst *);
static JSValue worker_main_exists(JSContext *,JSValueConst,int,JSValueConst *);
static JSValue worker_main_queue_counts(JSContext *,JSValueConst,int,JSValueConst *);

static JSValue worker_main_create_impl(JSContext *c, JSValueConst t,int argc,JSValueConst *argv,int frame)
{
    (void)t;
    uint32_t owner;
    if(worker_caller(c,&owner)||(frame&&owner))return JS_ThrowTypeError(c,"reentrant worker creation");
    if(argc!=(frame?6:4) || !JS_IsString(argv[0]) || !JS_IsString(argv[1]) || !JS_IsString(argv[2]) ||
       (frame&&(!JS_IsString(argv[4])||!JS_IsString(argv[5]))))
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
    size_t suffix_len=0;
    if(frame){
        const char *suffix=JS_ToCStringLen(c,&suffix_len,argv[5]);
        if(!suffix||suffix_len>1024u*1024u-boot_len){
            if(suffix)JS_FreeCString(c,suffix);
            JS_FreeCString(c,url);JS_FreeCString(c,code);JS_FreeCString(c,boot);
            worker_clear_exception(c);return JS_ThrowRangeError(c,"frame bootstrap exceeds capacity");
        }
        JS_FreeCString(c,suffix);
    }
    size_t capture_len=0;
    const char *capture=NULL;
    if(frame){
        capture=JS_ToCStringLen(c,&capture_len,argv[4]);
        if(!capture||capture_len>FRAME_WORKER_CAPTURE_MAX||
           capture_len>FRAME_WORKER_CAPTURE_GUEST-frame_worker_capture_bytes){
            if(capture)JS_FreeCString(c,capture);
            JS_FreeCString(c,url);JS_FreeCString(c,code);JS_FreeCString(c,boot);
            worker_clear_exception(c);return JS_ThrowRangeError(c,"frame worker capture exceeds capacity");
        }
    }
    w->url=malloc(url_len+1);
    if(!w->url) { JS_FreeCString(c,url);JS_FreeCString(c,code);JS_FreeCString(c,boot);if(capture)JS_FreeCString(c,capture);return JS_ThrowOutOfMemory(c); }
    memcpy(w->url,url,url_len+1);
    w->id=++worker_seq; w->owner=owner; w->frame=frame; w->module=frame?0:JS_ToBool(c,argv[3]);
    w->realm=JS_NewContext(rt);
    JS_FreeCString(c,url); JS_FreeCString(c,code);
    if(!w->realm) { free(w->url);memset(w,0,sizeof(*w));JS_FreeCString(c,boot);if(capture)JS_FreeCString(c,capture);return JS_ThrowOutOfMemory(c); }
    JSContext *child=w->realm;
    /* Code is a string (no realm-owned object). Retain it before constructor
       returns so an immediately revoked Blob URL still boots this worker. */
    w->code=JS_DupValue(child,argv[1]);
    JSValue g=JS_GetGlobalObject(child);
    if(frame){
        /* Copy a data-only captured source table into the frame, separate
           from executable bootstrap size and ordinary document assets. */
        JSValue sources=JS_ParseJSON(child,capture,capture_len,"<stasis-frame-worker-sources>");
        JS_FreeCString(c,capture);
        if(JS_IsException(sources)||!JS_IsObject(sources)){
            worker_clear_exception(child);JS_FreeValue(child,sources);JS_FreeValue(child,g);
            w->closed=1;worker_reap_closed();JS_FreeCString(c,boot);
            return JS_ThrowTypeError(c,"invalid frame worker capture");
        }
        frame_worker_capture_bytes+=capture_len;w->frame_worker_capture_bytes=capture_len;
        if(JS_DefinePropertyValueStr(child,g,"__stasisFrameWorkerResources",sources,JS_PROP_CONFIGURABLE)<0){
            worker_clear_exception(child);JS_FreeValue(child,g);w->closed=1;worker_reap_closed();JS_FreeCString(c,boot);
            return JS_ThrowTypeError(c,"frame worker source initialization failed");
        }
    }
    install_font_api(child,g);
    if(!frame)install_collator_api(child,g);
    if(!frame)install_sample_color_api(child,g);
    worker_def(child,g,"__stasisNow",now_fn,0);
    if(w->frame)worker_def(child,g,"__stasisNativeCheckpoint",checkpoint_fn,0);
    worker_def(child,g,"__stasisEvalClassic",eval_classic,2);
    worker_def(child,g,"__stasisTakeUnhandledRejections",drain_rejections,0);
    worker_def(child,g,"__stasisNativeCloneClass",worker_native_class,1);
    worker_def(child,g,"__stasisNativeCloneView",worker_native_view,1);
    worker_def(child,g,"__stasisNativeClone",worker_clone,3);
    worker_def(child,g,"__stasisNativePortPair",port_pair,0);
    worker_def(child,g,"__stasisNativePortClose",port_close,1);
    worker_def(child,g,"__stasisNativePortPeek",port_peek,1);
    worker_def(child,g,"__stasisNativePortInfo",port_info,1);
    worker_def(child,g,"__stasisNativePortTake",port_take,1);
    worker_def(child,g,"__stasisNativePortPost",port_post,4);
    worker_def(child,g,"__stasisWorkerPost",worker_child_send,3);
    worker_def(child,g,"__stasisWorkerReady",worker_child_ready,0);
    worker_def(child,g,"__stasisWorkerFail",worker_child_error,2);
    if (!frame) {
    install_nested_api(child,g);
    worker_def(child,g,"__stasisWorkerClose",worker_child_close,0);
    if (!owner) {
        worker_def(child,g,"__stasisWorkerNetworkSubmit",worker_network_submit,1);
        worker_def(child,g,"__stasisWorkerNetworkCancel",worker_network_cancel,1);
    }
    JS_DefinePropertyValueStr(child,g,"__stasisWorkerResolve",
        JS_NewCFunctionMagic(child,worker_resolver,"__stasisWorkerResolve",2,JS_CFUNC_generic_magic,0),0);
    JS_DefinePropertyValueStr(child,g,"__stasisWorkerRead",
        JS_NewCFunctionMagic(child,worker_resolver,"__stasisWorkerRead",1,JS_CFUNC_generic_magic,1),0);
    if (!w->module) {
        JS_DefinePropertyValueStr(child,g,"__stasisWorkerClassicResolve",
            JS_NewCFunctionMagic(child,worker_resolver,"__stasisWorkerClassicResolve",2,JS_CFUNC_generic_magic,2),0);
        JS_DefinePropertyValueStr(child,g,"__stasisWorkerClassicRead",
            JS_NewCFunctionMagic(child,worker_resolver,"__stasisWorkerClassicRead",1,JS_CFUNC_generic_magic,3),0);
    }
    JS_DefinePropertyValueStr(child,g,"__stasisWorkerEntryURL",JS_NewString(child,w->url),0);
    JS_DefinePropertyValueStr(child,g,"__stasisWorkerIsModule",JS_NewBool(child,w->module),0);
    } else {
        /* Native ownership checks make these routes frame-local. There is
           no frame creation or network broker in an isolated frame. */
        worker_def(child,g,"__stasisNativeWorkerCreate",worker_main_create,4);
        worker_def(child,g,"__stasisNativeWorkerSend",worker_main_send,4);
        worker_def(child,g,"__stasisNativeWorkerStep",worker_main_step,2);
        worker_def(child,g,"__stasisNativeWorkerTake",worker_main_take,1);
        worker_def(child,g,"__stasisNativeWorkerTerminate",worker_main_terminate,1);
        worker_def(child,g,"__stasisNativeWorkerExists",worker_main_exists,1);
        worker_def(child,g,"__stasisNativeWorkerQueueCounts",worker_main_queue_counts,1);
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
    worker_enter_child(owner);
    JSValue init=JS_Eval(child,boot,boot_len,"<stasis-worker-bootstrap>",JS_EVAL_TYPE_GLOBAL);
    worker_leave_child(owner);
    JS_FreeCString(c,boot);
    if(JS_IsException(init)) {
        worker_clear_exception(child); w->closed=1; worker_reap_closed();
        return JS_ThrowTypeError(c,"worker realm bootstrap failed");
    }
    JS_FreeValue(child,init);
    if(frame){
        const char *suffix=JS_ToCStringLen(c,&suffix_len,argv[5]);
        if(!suffix){worker_clear_exception(c);w->closed=1;worker_reap_closed();return JS_ThrowOutOfMemory(c);}
        worker_enter_child(owner);
        JSValue tail=JS_Eval(child,suffix,suffix_len,"<stasis-frame-bootstrap>",JS_EVAL_TYPE_GLOBAL);
        worker_leave_child(owner);
        JS_FreeCString(c,suffix);
        if(JS_IsException(tail)){worker_clear_exception(child);w->closed=1;worker_reap_closed();return JS_ThrowTypeError(c,"frame realm bootstrap failed");}
        JS_FreeValue(child,tail);
    }
    if(!frame){
        /* Opt-in graphics are a separate trusted parse/evaluation so growth
           of the immutable implementation cannot expand arbitrary bootstrap
           admission, or duplicate its source for every worker. Frame-owned
           workers retain their previous non-graphics scope. */
        if(!owner && worker_graphics_source){
            worker_enter_child(owner);
            JSValue graphics=JS_Eval(child,worker_graphics_source,worker_graphics_source_len,"<stasis-worker-graphics>",JS_EVAL_TYPE_GLOBAL);
            worker_leave_child(owner);
            if(JS_IsException(graphics)){worker_clear_exception(child);w->closed=1;worker_reap_closed();return JS_ThrowTypeError(c,"worker graphics bootstrap failed");}
            JS_FreeValue(child,graphics);
        }
        JSValue child_global=JS_GetGlobalObject(child);
        JSAtom sample=JS_NewAtom(child,"__stasisNativeWebGLSampleColor");
        int removed=JS_DeleteProperty(child,child_global,sample,0);
        JS_FreeAtom(child,sample);JS_FreeValue(child,child_global);
        if(removed<0){worker_clear_exception(child);w->closed=1;worker_reap_closed();return JS_ThrowTypeError(c,"worker graphics capability cleanup failed");}
        if(!worker_intl_source){w->closed=1;worker_reap_closed();return JS_ThrowTypeError(c,"worker Intl source unavailable");}
        worker_enter_child(owner);
        JSValue intl=JS_Eval(child,worker_intl_source,worker_intl_source_len,"<stasis-worker-intl>",JS_EVAL_TYPE_GLOBAL);
        worker_leave_child(owner);
        if(JS_IsException(intl)){worker_clear_exception(child);w->closed=1;worker_reap_closed();return JS_ThrowTypeError(c,"worker Intl bootstrap failed");}
        JS_FreeValue(child,intl);
    }
    return JS_NewUint32(c,w->id);
}

static JSValue worker_main_create(JSContext *c, JSValueConst t,int argc,JSValueConst *argv) {return worker_main_create_impl(c,t,argc,argv,0);}
static JSValue frame_main_create(JSContext *c, JSValueConst t,int argc,JSValueConst *argv) {return worker_main_create_impl(c,t,argc,argv,1);}

static JSValue worker_main_step(JSContext *c, JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    uint32_t id,owner;
    if(worker_caller(c,&owner)) return JS_ThrowTypeError(c,"reentrant worker operation");
    if((argc!=1&&argc!=2)||worker_id(c,argv[0],&id)||(argc==2&&!JS_IsBool(argv[1])))
        return JS_ThrowTypeError(c,"invalid worker step");
    int pressure=argc==2&&JS_ToBool(c,argv[1]);
    WorkerState *w=worker_find(id);
    if(!w || w->owner!=owner || w->closed || !w->realm) { worker_reap_closed();return JS_NewInt32(c,0); }
    /* A pressure checkpoint is not a general timer tick. Do not even
       start an unrelated idle child; an existing inbox may need startup. */
    if(pressure&&!w->started&&!w->inbox.head)return JS_NewInt32(c,0);
    JSContext *child=w->realm; JSValue result=JS_UNDEFINED;
    int did_work=0;
    worker_enter_child(owner);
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
        if ((!pressure||w->frame) && (!have_message || w->prefer_timer)) {
            result=module_hook(child,pressure?"__stasisWorkerPressureTick":"__stasisWorkerTick",0,NULL);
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
    worker_leave_child(owner);
    worker_reap_closed();
    return JS_NewInt32(c,did_work);
}

static JSValue worker_main_take(JSContext *c, JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    uint32_t id,owner;
    if(worker_caller(c,&owner)) return JS_ThrowTypeError(c,"reentrant worker operation");
    if(argc!=1 || worker_id(c,argv[0],&id)) return JS_ThrowTypeError(c,"invalid worker id");
    WorkerState *w=worker_find(id);
    if(!w||w->owner!=owner) return JS_NULL;
    WorkerMessage *m=worker_queue_pop(&w->outbox);
    if(!m) { worker_release_slot(w);return JS_NULL; }
    JSValue event=JS_NewObjectProto(c,JS_NULL);
    if(JS_IsException(event)) { JS_FreeValue(c,m->data);free(m);return event; }
    JS_DefinePropertyValueStr(c,event,"kind",JS_NewInt32(c,m->kind),JS_PROP_C_W_E);
    JS_DefinePropertyValueStr(c,event,"data",m->data,JS_PROP_C_W_E);
    free(m);
    worker_release_slot(w);
    return event;
}

static JSValue worker_main_terminate(JSContext *c, JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    uint32_t id,owner;
    if(worker_caller(c,&owner)) return JS_ThrowTypeError(c,"reentrant worker operation");
    if(argc!=1 || worker_id(c,argv[0],&id)) return JS_ThrowTypeError(c,"invalid worker id");
    WorkerState *w=worker_find(id);
    if(w&&w->owner==owner) { w->closed=1;worker_queue_clear(c,&w->outbox);worker_reap_closed();worker_release_slot(w); }
    return JS_UNDEFINED;
}

static JSValue worker_main_exists(JSContext *c, JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    uint32_t id,owner;
    if(worker_caller(c,&owner)||argc!=1||worker_id(c,argv[0],&id)) return JS_ThrowTypeError(c,"invalid worker id");
    WorkerState *w=worker_find(id);return JS_NewBool(c,w&&w->owner==owner);
}

/* Pressure scheduler metadata only. Counts are bounded to 128 and the
   same authenticated owner check as send/take/step prevents probing a
   sibling's queue. No message bytes or identities are returned. */
static JSValue worker_main_queue_counts(JSContext *c,JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    uint32_t id,owner;
    if(worker_caller(c,&owner)||argc!=1||worker_id(c,argv[0],&id))
        return JS_ThrowTypeError(c,"invalid worker queue query");
    WorkerState *w=worker_find(id);
    return JS_NewUint32(c,w&&w->owner==owner?(uint32_t)(w->inbox.count|(w->outbox.count<<8)):0);
}

static void install_worker_main_api(JSContext *c, JSValue global)
{
    JSValue sample = JS_NewArrayBufferCopy(c,(const uint8_t *)"",0);
    worker_arraybuffer_class=JS_GetClassID(sample);
    JS_FreeValue(c,sample);
    worker_def(c,global,"__stasisNativeCloneClass",worker_native_class,1);
    worker_def(c,global,"__stasisNativeCloneView",worker_native_view,1);
    worker_def(c,global,"__stasisNativeClone",worker_clone,3);
    worker_def(c,global,"__stasisNativePortPair",port_pair,0);
    worker_def(c,global,"__stasisNativePortClose",port_close,1);
    worker_def(c,global,"__stasisNativePortPeek",port_peek,1);
    worker_def(c,global,"__stasisNativePortInfo",port_info,1);
    worker_def(c,global,"__stasisNativePortTake",port_take,1);
    worker_def(c,global,"__stasisNativePortPost",port_post,4);
    JS_DefinePropertyValueStr(c,global,"__stasisNativeInstallIntlSource",
        JS_NewCFunction(c,worker_install_intl_source,"__stasisNativeInstallIntlSource",1),JS_PROP_CONFIGURABLE);
    JS_DefinePropertyValueStr(c,global,"__stasisNativeInstallGraphicsSource",
        JS_NewCFunction(c,worker_install_graphics_source,"__stasisNativeInstallGraphicsSource",1),JS_PROP_CONFIGURABLE);
    worker_def(c,global,"__stasisNativeWorkerCreate",worker_main_create,4);
    worker_def(c,global,"__stasisNativeFrameCreate",frame_main_create,6);
    worker_def(c,global,"__stasisNativeWorkerSend",worker_main_send,4);
    worker_def(c,global,"__stasisNativeWorkerStep",worker_main_step,2);
    worker_def(c,global,"__stasisNativeWorkerTake",worker_main_take,1);
    worker_def(c,global,"__stasisNativeWorkerTerminate",worker_main_terminate,1);
    worker_def(c,global,"__stasisNativeWorkerExists",worker_main_exists,1);
    worker_def(c,global,"__stasisNativeWorkerQueueCounts",worker_main_queue_counts,1);
    worker_def(c,global,"__stasisNativeWorkerNetworkAlive",worker_main_network_alive,1);
    worker_def(c,global,"__stasisNativeWorkerNetworkComplete",worker_main_network_complete,3);
}
