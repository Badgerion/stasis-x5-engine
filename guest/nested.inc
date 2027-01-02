/* Nested Wasm is a portable, fuel-metered Wasmi interpreter linked into the
 * same outer guest linear memory. No host socket, external VM, or file API.
 * The JS-owned buffer mirrors nested memory; synchronise at synchronous
 * Wasm/JS boundaries so realloc never leaves a dangling C-backed ArrayBuffer.
 */
#include <stdint.h>
typedef struct {uint32_t tag,pad;uint64_t bits;} SnValue;
typedef struct {uint32_t argc,results;uint8_t args[64],result[16];} SnSig;
typedef struct {uint8_t *ptr;size_t len;} SnMem;
extern int sn_legacy_probe(const uint8_t*,size_t);
extern int sn_legacy_preflight(const uint8_t*,size_t);
extern void *sw_validate(const uint8_t*,size_t,size_t);
extern const char *sw_meta(void*);
extern const char *sw_error(void);
extern void sw_free(void*);
extern int sw_has_memory_import(void*);
extern void *sw_instantiate(void*,uintptr_t,uint64_t*,size_t,const uint8_t*,size_t,int32_t);
extern void sw_instance_free(void*);
extern int sw_func_ref(void*,size_t,void*);
extern int sw_func_arity(void*,size_t,void*);
extern int sw_table_len(void*,size_t,void*);
extern int sw_table_get(void*,size_t,void*,uint32_t);
extern int sw_table_write(void*,size_t,void*,uint32_t,int32_t,int32_t,uint64_t*);
extern int sw_signature(void*,size_t,void*,SnSig*);
extern int sw_call(void*,size_t,void*,const SnValue*,size_t,SnValue*,size_t,uint64_t*);
extern int sw_memory(void*,void*,SnMem*);
extern uint64_t sw_memory_epoch(void*,void*);
extern int sw_grow(void*,void*,uint32_t,uint64_t*);
extern int sw_global(void*,size_t,void*,int,SnValue*);
extern int sw_adapter_ref(void*,void*,const SnSig*,size_t);
extern int sw_charge_mirror(void*,size_t,int);
extern int sn_adapter_candidate(const uint8_t*,size_t);
extern void *sn_compile(const uint8_t*,size_t,int);
extern int sn_has_memory_import(void*);
extern int sn_is_adapter(void*);
extern int sn_adapter_signature(void*,SnSig*);
extern int sn_adapter_ref(void*,void*,const SnSig*,size_t);
extern const char *sn_meta(void*);
extern void sn_module_free(void*);
extern void *sn_instantiate(void*,uintptr_t,uint64_t*,size_t,const uint8_t*,size_t,int32_t);
extern void sn_instance_free(void*);
extern int sn_func_ref(void*,size_t,void*);
extern int sn_func_arity(void*,size_t,void*);
extern int sn_table_len(void*,size_t,void*);
extern int sn_table_get(void*,size_t,void*,uint32_t);
extern int sn_table_write(void*,size_t,void*,uint32_t,int32_t,int32_t);
extern int sn_signature(void*,size_t,void*,SnSig*);
extern int sn_call(void*,size_t,void*,const SnValue*,size_t,SnValue*,size_t,uint64_t*);
extern int sn_memory(void*,void*,SnMem*);
extern int sn_grow(void*,void*,uint32_t);
extern int sn_global(void*,size_t,void*,int,SnValue*);
extern const char *sn_error(void);
static JSClassID nested_module_class,nested_live_class,nested_adapter_class,nested_memory_class;
static unsigned nested_modules,nested_instances,nested_compile_turn,nested_standalone,nested_large_modules,nested_large_turn;
static unsigned nested_large_profile,nested_legacy_profile,nested_legacy_execution_profile,nested_legacy_instances;
static unsigned nested_adapter_modules,nested_adapter_compile_turn,nested_adapters,nested_adapter_depth;
#define NESTED_ADAPTER_MODULES_MAX 256u
#define NESTED_ADAPTER_COMPILE_MAX 128u
#define NESTED_ADAPTERS_MAX 1024u
#define NESTED_BINDINGS_MAX 1024u
#define NESTED_ADAPTER_BIT 0x80000000u
static uint64_t nested_fuel;
#define NESTED_DEFAULT_MEMORY (16u*1024u*1024u)
#define NESTED_TOTAL_MEMORY (64u*1024u*1024u)
/* Only the owning host can select this policy (not a JS-visible function).
 * Selection is immutable after instantiation, and stored in the image.
 * Reserve the full per-instance ceiling, including for unexported memory:
 * concurrency drops rather than relaxing the original aggregate ceiling. */
static size_t nested_memory_limit=NESTED_DEFAULT_MEMORY;
__attribute__((export_name("stasis_set_nested_wasm_memory_limit")))
int stasis_set_nested_wasm_memory_limit(uint32_t bytes){
    if(nested_instances||nested_standalone||bytes<NESTED_DEFAULT_MEMORY||bytes>NESTED_TOTAL_MEMORY||bytes%65536u)return -1;
    nested_memory_limit=bytes;return 0;
}
__attribute__((export_name("stasis_nested_wasm_memory_limit")))
uint32_t stasis_nested_wasm_memory_limit(void){return nested_memory_limit;}
__attribute__((export_name("stasis_set_large_nested_wasm")))
int stasis_set_large_nested_wasm(uint32_t flag){
    if(flag>1||nested_modules||nested_instances||nested_standalone||nested_adapter_modules)return -1;
    nested_large_profile=flag;return 0;
}
__attribute__((export_name("stasis_large_nested_wasm")))
uint32_t stasis_large_nested_wasm(void){return nested_large_profile;}
__attribute__((export_name("stasis_set_legacy_nested_wasm")))
int stasis_set_legacy_nested_wasm(uint32_t flag){
    if(flag>1||(flag&&!nested_large_profile)||nested_modules||nested_instances||nested_standalone||nested_adapter_modules)return -1;
    nested_legacy_profile=flag;return 0;
}
__attribute__((export_name("stasis_legacy_nested_wasm")))
uint32_t stasis_legacy_nested_wasm(void){return nested_legacy_profile;}
__attribute__((export_name("stasis_set_legacy_nested_wasm_execution")))
int stasis_set_legacy_nested_wasm_execution(uint32_t flag){
    if(flag>1||(flag&&!nested_legacy_profile)||nested_modules||nested_instances||nested_standalone||nested_adapter_modules)return -1;
    nested_legacy_execution_profile=flag;return 0;
}
__attribute__((export_name("stasis_legacy_nested_wasm_execution")))
uint32_t stasis_legacy_nested_wasm_execution(void){return nested_legacy_execution_profile;}
/* One large module retained and a single attempt per outer turn; even failed
   validation work counts. Keep the existing eight small-module quota. */
#define NESTED_LARGE_MODULE_BYTES (32u*1024u*1024u)
static JSValue nested_memory_quota(JSContext *c){return JS_ThrowRangeError(c,"Nested Wasm instance memory reservation quota");}
static int nested_reservation_room(void){return nested_instances+nested_standalone<4&&nested_instances+nested_standalone<NESTED_TOTAL_MEMORY/nested_memory_limit;}


typedef struct {
    JSContext *context;
    JSValue callback;
    SnSig signature;
} NestedAdapter;
typedef struct {JSValue adapter;int ref;} NestedBinding;
typedef struct {
    JSContext *context;
    JSValue buffer, owner;
    uint32_t pages; int32_t maximum;
} NestedMemory;


typedef struct {
    void *live,*caller;
    JSContext *context; JSRuntime *runtime;
    JSValue imports,buffer,error,imported_memory;
    unsigned in_callback,binding_count,binding_capacity,legacy,has_error;
    JSValue *legacy_errors; uint64_t exception_mask,legacy_epoch;unsigned legacy_epoch_seen;
    NestedBinding *bindings;
} Nested;
static Nested *nested_active;
static void nested_reset_budget(void){nested_fuel=1000000000;nested_compile_turn=0;nested_adapter_compile_turn=0;nested_large_turn=0;}

typedef struct {void *module; unsigned large,legacy;} NestedModule;
static NestedModule *nested_get_module(JSContext *c,JSValueConst value){return JS_GetOpaque2(c,value,nested_module_class);}
/* GC traces all JS references held in native interpreter owners. */
static void nested_module_finalizer(JSRuntime *r,JSValue val){(void)r;NestedModule *m=JS_GetOpaque(val,nested_module_class);if(m){if(m->legacy){nested_modules--;nested_large_modules--;sw_free(m->module);}else{if(sn_is_adapter(m->module))nested_adapter_modules--;else{nested_modules--;if(m->large)nested_large_modules--;}sn_module_free(m->module);}free(m);}}
static void nested_live_finalizer(JSRuntime *r,JSValue val){Nested *n=JS_GetOpaque(val,nested_live_class);if(!n)return;
    if(n->live){if(n->legacy)sw_instance_free(n->live);else sn_instance_free(n->live);}
    if(n->legacy){nested_legacy_instances--;for(unsigned i=0;i<64;i++)if(n->exception_mask&(UINT64_C(1)<<i))JS_FreeValueRT(r,n->legacy_errors[i]);free(n->legacy_errors);}
    JS_FreeValueRT(r,n->imports);JS_FreeValueRT(r,n->buffer);JS_FreeValueRT(r,n->error);JS_FreeValueRT(r,n->imported_memory);
    for(unsigned i=0;i<n->binding_count;i++)JS_FreeValueRT(r,n->bindings[i].adapter);
    free(n->bindings);free(n);nested_instances--;}
static void nested_live_mark(JSRuntime *r,JSValueConst val,JS_MarkFunc *mark){Nested *n=JS_GetOpaque(val,nested_live_class);if(n){JS_MarkValue(r,n->imports,mark);JS_MarkValue(r,n->buffer,mark);JS_MarkValue(r,n->error,mark);JS_MarkValue(r,n->imported_memory,mark);for(unsigned i=0;i<64;i++)if(n->exception_mask&(UINT64_C(1)<<i))JS_MarkValue(r,n->legacy_errors[i],mark);for(unsigned i=0;i<n->binding_count;i++)JS_MarkValue(r,n->bindings[i].adapter,mark);}}
static void nested_adapter_finalizer(JSRuntime *r,JSValue val){
    NestedAdapter *a=JS_GetOpaque(val,nested_adapter_class);
    if(a){JS_FreeValueRT(r,a->callback);free(a);nested_adapters--;}
}
static void nested_adapter_mark(JSRuntime *r,JSValueConst val,JS_MarkFunc *mark){
    NestedAdapter *a=JS_GetOpaque(val,nested_adapter_class);if(a)JS_MarkValue(r,a->callback,mark);
}
static void nested_memory_finalizer(JSRuntime *r,JSValue val){
    NestedMemory *m=JS_GetOpaque(val,nested_memory_class);if(!m)return;
    if(JS_IsUndefined(m->owner))nested_standalone--;
    JS_FreeValueRT(r,m->buffer);JS_FreeValueRT(r,m->owner);free(m);
}
static void nested_memory_mark(JSRuntime *r,JSValueConst val,JS_MarkFunc *mark){
    NestedMemory *m=JS_GetOpaque(val,nested_memory_class);if(m){JS_MarkValue(r,m->buffer,mark);JS_MarkValue(r,m->owner,mark);}
}
static int nested_init_classes(JSRuntime *r){
    JSClassDef mod={.class_name="StasisWasmModule",.finalizer=nested_module_finalizer};
    JSClassDef live={.class_name="StasisWasmInstance",.finalizer=nested_live_finalizer,.gc_mark=nested_live_mark};
    JSClassDef adapter={.class_name="StasisWasmFunctionAdapter",.finalizer=nested_adapter_finalizer,.gc_mark=nested_adapter_mark};
    JSClassDef memory={.class_name="StasisWasmMemory",.finalizer=nested_memory_finalizer,.gc_mark=nested_memory_mark};
    JS_NewClassID(&nested_module_class);JS_NewClassID(&nested_live_class);JS_NewClassID(&nested_adapter_class);JS_NewClassID(&nested_memory_class);
    if(JS_NewClass(r,nested_module_class,&mod)<0||JS_NewClass(r,nested_live_class,&live)<0||
       JS_NewClass(r,nested_adapter_class,&adapter)<0||JS_NewClass(r,nested_memory_class,&memory)<0)return -1;
    return 0;
}
static JSValue nested_throw(JSContext *c,const char *name,const char *message){
    JSValue e=JS_NewError(c);
    if(JS_IsException(e))return e;
    JS_SetPropertyStr(c,e,"name",JS_NewString(c,name));JS_SetPropertyStr(c,e,"message",JS_NewString(c,message));
    return JS_Throw(c,e);
}
static JSValue nested_failure(JSContext *c,Nested *n,const char *name){
    if(n&&n->has_error){JSValue e=n->error;n->error=JS_UNDEFINED;n->has_error=0;return JS_Throw(c,e);}
    return nested_throw(c,name,n&&n->legacy?sw_error():sn_error());
}
static int nested_to_value(JSContext *c,JSValueConst v,uint32_t tag,SnValue *out){
    out->tag=tag;out->pad=0;out->bits=0;
    if(tag==1){int32_t x;if(JS_ToInt32(c,&x,v))return -1;out->bits=(uint32_t)x;}
    else if(tag==2){int64_t x;if(!JS_IsBigInt(c,v)){JS_ThrowTypeError(c,"Wasm i64 expects BigInt");return -1;}if(JS_ToBigInt64(c,&x,v))return -1;out->bits=(uint64_t)x;}
    else if(tag==3){double x;float y;uint32_t u;if(JS_ToFloat64(c,&x,v))return -1;y=(float)x;memcpy(&u,&y,4);out->bits=u;}
    else if(tag==4){double x;if(JS_ToFloat64(c,&x,v))return -1;memcpy(&out->bits,&x,8);}
    else{JS_ThrowTypeError(c,"Unsupported Wasm numeric value");return -1;}
    return 0;
}
static JSValue nested_from_value(JSContext *c,const SnValue *v){
    if(v->tag==1)return JS_NewInt32(c,(int32_t)v->bits);
    if(v->tag==2)return JS_NewBigInt64(c,(int64_t)v->bits);
    if(v->tag==3){uint32_t u=(uint32_t)v->bits;float x;memcpy(&x,&u,4);return JS_NewFloat64(c,x);}
    if(v->tag==4){double x;memcpy(&x,&v->bits,8);return JS_NewFloat64(c,x);}
    return JS_ThrowTypeError(c,"Unsupported Wasm numeric value");
}
static int nested_charge_mirror(JSContext *c,Nested*n,size_t len,int mandatory){
    if(!n->legacy)return 0;
    if(n->caller){if(sw_charge_mirror(n->caller,len,mandatory)==0)return 0;}else{
        uint64_t cost=len/1024u+(len%1024u!=0)+1;
        if(cost<=nested_fuel){nested_fuel-=cost;return 0;}
        if(mandatory){nested_fuel=0;return 0;}
    }
    JS_ThrowRangeError(c,"Nested legacy Wasm mirror fuel exhausted");return -1;
}
static int nested_mirror(JSContext *c,Nested *n,SnMem m,int mandatory){
    if(nested_charge_mirror(c,n,m.len,mandatory)<0)return -1;
    size_t len=0;uint8_t *p=NULL;
    if(!JS_IsUndefined(n->buffer)){p=JS_GetArrayBuffer(c,&len,n->buffer);if(!p){JSValue ex=JS_GetException(c);JS_FreeValue(c,ex);}}
    if(p&&len==m.len){if(len)memcpy(p,m.ptr,len);return 0;}
    JSValue b=JS_NewArrayBufferCopy(c,m.ptr,m.len);
    if(JS_IsException(b))return -1;
    if(!JS_IsUndefined(n->buffer)){JS_DetachArrayBuffer(c,n->buffer);JS_FreeValue(c,n->buffer);}
    n->buffer=b;return 0;
}
static void nested_legacy_epoch(JSContext*c,Nested*n,uint64_t epoch){
    if(n->legacy_epoch_seen&&n->legacy_epoch!=epoch&&!JS_IsUndefined(n->buffer)){JS_DetachArrayBuffer(c,n->buffer);JS_FreeValue(c,n->buffer);n->buffer=JS_UNDEFINED;}
    n->legacy_epoch=epoch;n->legacy_epoch_seen=1;
}
static int nested_sync_out_mode(JSContext *c,Nested *n,int mandatory){SnMem m={0};if((n->legacy?sw_memory(n->live,n->caller,&m):sn_memory(n->live,n->caller,&m))<=0)return 0;if(n->legacy)nested_legacy_epoch(c,n,sw_memory_epoch(n->live,n->caller));return nested_mirror(c,n,m,mandatory);}
static int nested_sync_out(JSContext *c,Nested *n){return nested_sync_out_mode(c,n,1);}
int stasis_nested_failed_memory(uintptr_t owner,const uint8_t *ptr,size_t len){
    Nested *n=(Nested*)owner;SnMem m={(uint8_t*)ptr,len};return nested_mirror(n->context,n,m,1);
}
int stasis_nested_failed_memory_epoch(uintptr_t owner,const uint8_t *ptr,size_t len,uint64_t epoch){
    Nested *n=(Nested*)owner;SnMem m={(uint8_t*)ptr,len};nested_legacy_epoch(n->context,n,epoch);return nested_mirror(n->context,n,m,1);
}
static int nested_sync_in_mode(JSContext *c,Nested *n,int mandatory){
    if(JS_IsUndefined(n->buffer))return 0;
    SnMem m={0};if((n->legacy?sw_memory(n->live,n->caller,&m):sn_memory(n->live,n->caller,&m))<=0)return 0;
    size_t len=0;uint8_t *p=JS_GetArrayBuffer(c,&len,n->buffer);
    if(!p){JSValue e=JS_GetException(c);JS_FreeValue(c,e);return nested_sync_out_mode(c,n,mandatory);}
    if(len!=m.len)return nested_sync_out_mode(c,n,mandatory);
    if(nested_charge_mirror(c,n,len,mandatory)<0)return -1;
    if(len)memcpy(m.ptr,p,len);return 0;
}
static int nested_sync_in(JSContext *c,Nested *n){return nested_sync_in_mode(c,n,0);}
static void nested_save_error(JSContext *c,Nested *n){JS_FreeValue(c,n->error);n->error=JS_GetException(c);n->has_error=1;}
/* Exception token retains the exact JSValue (primitive Infinity/undefined or
 * object identity), not an error string. The interpreter's Exception object
 * finalizer retires the root. No token or pointer is supplied by JS. */
uint32_t stasis_nested_capture_exception(uintptr_t owner){
    Nested*n=(Nested*)owner;if(!n->legacy||!n->has_error)return 0;
    if(!n->legacy_errors){n->legacy_errors=calloc(64,sizeof(JSValue));if(!n->legacy_errors)return 0;}
    for(unsigned i=0;i<64;i++)if(!(n->exception_mask&(UINT64_C(1)<<i))){n->legacy_errors[i]=n->error;n->error=JS_UNDEFINED;n->has_error=0;n->exception_mask|=UINT64_C(1)<<i;return i+1;}
    return 0;
}
void stasis_nested_release_exception(uintptr_t owner,uint32_t token){
    Nested*n=(Nested*)owner;if(!token||token>64)return;unsigned i=token-1;if(n->exception_mask&(UINT64_C(1)<<i)){JS_FreeValueRT(n->runtime,n->legacy_errors[i]);n->legacy_errors[i]=JS_UNDEFINED;n->exception_mask&=~(UINT64_C(1)<<i);}
}
void stasis_nested_restore_exception(uintptr_t owner,uint32_t token){
    Nested*n=(Nested*)owner;if(!token||token>64)return;unsigned i=token-1;if(n->exception_mask&(UINT64_C(1)<<i)){JS_FreeValue(n->context,n->error);n->error=JS_DupValue(n->context,n->legacy_errors[i]);n->has_error=1;}
}
int stasis_nested_js_import(uintptr_t owner,size_t idx,void *caller,const SnValue *args,size_t argc,SnValue *results,size_t result_count){
    Nested *n=(Nested*)owner;JSContext *c=n->context;
    if(argc>64||result_count>16||n->in_callback>=16)return -1;
    void *old=n->caller;n->caller=caller;n->in_callback++;
    int rc=-1,entered_js=0;JSValue av[64],value=JS_UNDEFINED,fn=JS_UNDEFINED;size_t i=0;
    if(nested_sync_out(c,n)<0)goto fail;
    if(idx&NESTED_ADAPTER_BIT){
        size_t binding=idx&~(size_t)NESTED_ADAPTER_BIT;
        if(binding>=n->binding_count){JS_ThrowTypeError(c,"Invalid Wasm adapter binding");goto fail;}
        NestedAdapter *a=JS_GetOpaque(n->bindings[binding].adapter,nested_adapter_class);
        if(!a||a->context!=c||a->signature.argc!=argc||a->signature.results!=result_count){
            JS_ThrowTypeError(c,"Invalid Wasm adapter callback");goto fail;
        }
        for(size_t j=0;j<argc;j++)if(args[j].tag!=a->signature.args[j]){JS_ThrowTypeError(c,"Invalid Wasm adapter parameter");goto fail;}
        for(size_t j=0;j<result_count;j++)if(results[j].tag!=a->signature.result[j]){JS_ThrowTypeError(c,"Invalid Wasm adapter result");goto fail;}
        fn=JS_DupValue(c,a->callback);
    }else{
        fn=JS_GetPropertyUint32(c,n->imports,idx);if(JS_IsException(fn))goto fail;
    }
    for(;i<argc;i++){av[i]=nested_from_value(c,&args[i]);if(JS_IsException(av[i]))goto fail;}
    entered_js=1;value=JS_Call(c,fn,JS_UNDEFINED,(int)argc,av);if(JS_IsException(value))goto fail;
    if(result_count==1){if(nested_to_value(c,value,results[0].tag,&results[0])<0)goto fail;}
    else if(result_count>1){
        for(size_t j=0;j<result_count;j++){JSValue v=JS_GetPropertyUint32(c,value,j);if(JS_IsException(v))goto fail;int ok=nested_to_value(c,v,results[j].tag,&results[j]);JS_FreeValue(c,v);if(ok<0)goto fail;}
    }
    if(nested_sync_in_mode(c,n,1)<0)goto fail;
    rc=0;goto done;
fail:
    nested_save_error(c,n);
    /* Writes in a throwing JS import remain observable in Wasm memory after
       the trap; copy them before the interpreter unwinds the borrowed Caller. */
    if(entered_js&&nested_sync_in_mode(c,n,1)<0){JSValue ignored=JS_GetException(c);JS_FreeValue(c,ignored);}

done:
    for(size_t j=0;j<i;j++)JS_FreeValue(c,av[j]);JS_FreeValue(c,value);JS_FreeValue(c,fn);
    n->in_callback--;n->caller=old;return rc;
}
static JSValue nested_compile(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=1&&argc!=3)return JS_ThrowTypeError(c,"Wasm module bytes required");
    size_t buf_len=0;uint8_t *p=JS_GetArrayBuffer(c,&buf_len,argv[0]);if(!p)return JS_EXCEPTION;
    size_t len=buf_len;if(argc==3){int64_t off,count;if(!JS_IsNumber(argv[1])||!JS_IsNumber(argv[2])||JS_ToInt64(c,&off,argv[1])<0||JS_ToInt64(c,&count,argv[2])<0||off<0||count<0||(uint64_t)off>buf_len||(uint64_t)count>buf_len-(size_t)off)return JS_ThrowRangeError(c,"Invalid Wasm source range");p+=(size_t)off;len=(size_t)count;}
    int large=len>2*1024*1024;
    if(large&&(!nested_large_profile||len>NESTED_LARGE_MODULE_BYTES))return JS_ThrowRangeError(c,"Nested Wasm module exceeds policy bytes");
    int legacy=0,candidate=sn_adapter_candidate(p,len);
    if(candidate){
        if(nested_adapter_modules>=NESTED_ADAPTER_MODULES_MAX||nested_adapter_compile_turn>=NESTED_ADAPTER_COMPILE_MAX)
            return JS_ThrowRangeError(c,"Nested Wasm function adapter module quota");
        nested_adapter_compile_turn++;
    }else{
        if(nested_modules>=8||nested_compile_turn>=4)return JS_ThrowRangeError(c,"Nested Wasm module quota");
        nested_compile_turn++;
        if(nested_legacy_profile)legacy=sn_legacy_probe(p,len);
        if(legacy)large=1;
        if(large){if(nested_large_modules||nested_large_turn||nested_legacy_instances)return JS_ThrowRangeError(c,"Large nested Wasm module quota");nested_large_turn++;}
    }
    // Only a module over the ordinary transport threshold invokes the wider
    // compiler/count/table profile; ordinary modules preserve strict policy.
    void *m=NULL;
    if(legacy){int reserve=sn_legacy_preflight(p,len);if(reserve<0)return nested_throw(c,"CompileError",sn_error());m=sw_validate(p,len,(size_t)reserve);if(!m)return nested_throw(c,"CompileError",sw_error());}
    else{m=sn_compile(p,len,large);if(!m)return nested_throw(c,"CompileError",sn_error());if(sn_is_adapter(m)!=candidate){sn_module_free(m);return nested_throw(c,"CompileError","Invalid function adapter classification");}}
    NestedModule *owned=malloc(sizeof(*owned));if(!owned){if(legacy)sw_free(m);else sn_module_free(m);return JS_ThrowOutOfMemory(c);}owned->module=m;owned->large=(unsigned)large;owned->legacy=(unsigned)legacy;
    JSValue obj=JS_NewObjectClass(c,nested_module_class);if(JS_IsException(obj)){free(owned);if(legacy)sw_free(m);else sn_module_free(m);return obj;}
    JS_SetOpaque(obj,owned);if(candidate)nested_adapter_modules++;else{nested_modules++;if(large)nested_large_modules++;}return obj;
}
static JSValue nested_metadata(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=1)return JS_ThrowTypeError(c,"Wasm module required");
    NestedModule *m=nested_get_module(c,argv[0]);if(!m)return JS_EXCEPTION;
    const char *meta=m->legacy?sw_meta(m->module):sn_meta(m->module);return JS_ParseJSON(c,meta,strlen(meta),"<wasm module>");
}
static JSValue nested_instantiate_adapter(JSContext *c,void *m,JSValueConst imports){
    if(nested_adapters>=NESTED_ADAPTERS_MAX)return JS_ThrowRangeError(c,"Nested Wasm function adapter quota");
    if(!JS_IsArray(c,imports))return JS_ThrowTypeError(c,"Wasm import array required");
    JSValue lenv=JS_GetPropertyStr(c,imports,"length");uint32_t len=0;
    int bad=JS_ToUint32(c,&len,lenv);JS_FreeValue(c,lenv);if(bad<0)return JS_EXCEPTION;
    if(len!=1)return nested_throw(c,"LinkError","Wasm function adapter requires one import");
    JSValue fn=JS_GetPropertyUint32(c,imports,0);
    if(JS_IsException(fn))return fn;
    if(!JS_IsFunction(c,fn)){JS_FreeValue(c,fn);return nested_throw(c,"LinkError","Wasm adapter import is not callable");}
    NestedAdapter *a=calloc(1,sizeof(*a));if(!a){JS_FreeValue(c,fn);return JS_ThrowOutOfMemory(c);}
    if(sn_adapter_signature(m,&a->signature)<0){free(a);JS_FreeValue(c,fn);return nested_throw(c,"LinkError",sn_error());}
    a->context=c;a->callback=fn;
    JSValue obj=JS_NewObjectClass(c,nested_adapter_class);
    if(JS_IsException(obj)){JS_FreeValue(c,fn);free(a);return obj;}
    JS_SetOpaque(obj,a);nested_adapters++;return obj;
}
static JSValue nested_adapter_arity(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=1)return JS_ThrowTypeError(c,"Wasm adapter required");
    NestedAdapter *a=JS_GetOpaque2(c,argv[0],nested_adapter_class);if(!a)return JS_EXCEPTION;
    if(a->context!=c)return JS_ThrowTypeError(c,"Cross-realm Wasm adapter");
    return JS_NewUint32(c,a->signature.argc);
}
static JSValue nested_adapter_call(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=2||!JS_IsArray(c,argv[1]))return JS_ThrowTypeError(c,"Invalid Wasm adapter call");
    NestedAdapter *a=JS_GetOpaque2(c,argv[0],nested_adapter_class);if(!a)return JS_EXCEPTION;
    if(a->context!=c||nested_adapter_depth>=16)return JS_ThrowTypeError(c,"Cross-realm or recursive Wasm adapter call");
    nested_adapter_depth++;
    JSValue av[64],raw=JS_UNDEFINED,ret=JS_EXCEPTION;size_t i=0;
    SnValue convert={0};
    // Numeric coercion of the actual validated Wasm ABI. This exact
    // stateless re-export has no Wasm instructions to interpret before
    // or after the one imported JS call.
    for(;i<a->signature.argc;i++){
        JSValue v=JS_GetPropertyUint32(c,argv[1],i);
        if(JS_IsException(v))goto done;
        int ok=nested_to_value(c,v,a->signature.args[i],&convert);JS_FreeValue(c,v);
        if(ok<0)goto done;
        av[i]=nested_from_value(c,&convert);if(JS_IsException(av[i]))goto done;
    }
    raw=JS_Call(c,a->callback,JS_UNDEFINED,(int)a->signature.argc,av);if(JS_IsException(raw))goto done;
    if(!a->signature.results)ret=JS_UNDEFINED;
    else if(a->signature.results==1){
        if(nested_to_value(c,raw,a->signature.result[0],&convert)<0)goto done;
        ret=nested_from_value(c,&convert);
    }else{
        JSValue list=JS_NewArray(c);if(JS_IsException(list))goto done;
        for(unsigned j=0;j<a->signature.results;j++){
            JSValue v=JS_GetPropertyUint32(c,raw,j);
            if(JS_IsException(v)){JS_FreeValue(c,list);goto done;}
            int ok=nested_to_value(c,v,a->signature.result[j],&convert);JS_FreeValue(c,v);
            if(ok<0){JS_FreeValue(c,list);goto done;}
            JSValue x=nested_from_value(c,&convert);if(JS_IsException(x)||JS_SetPropertyUint32(c,list,j,x)<0){JS_FreeValue(c,list);goto done;}
        }
        ret=list;
    }
done:
    for(size_t j=0;j<i;j++)JS_FreeValue(c,av[j]);
    if(!JS_IsException(raw))JS_FreeValue(c,raw);
    nested_adapter_depth--;return ret;
}
static JSValue nested_memory_new(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=2||!JS_IsNumber(argv[0])||!JS_IsNumber(argv[1]))return JS_ThrowTypeError(c,"Wasm memory descriptor required");
    int32_t min,max;if(JS_ToInt32(c,&min,argv[0])||JS_ToInt32(c,&max,argv[1]))return JS_EXCEPTION;
    if(min<0||max< -1||max>65536||(max>=0&&min>max)||(uint32_t)min>nested_memory_limit/65536u)return JS_ThrowRangeError(c,"Nested Wasm memory initial/maximum exceeds policy");
    if(!nested_reservation_room())return nested_memory_quota(c);
    NestedMemory *m=calloc(1,sizeof(*m));if(!m)return JS_ThrowOutOfMemory(c);
    m->context=c;m->pages=(uint32_t)min;m->maximum=max;m->owner=JS_UNDEFINED;
    m->buffer=JS_NewArrayBufferCopy(c,NULL,(size_t)m->pages*65536u);
    if(JS_IsException(m->buffer)){free(m);return JS_EXCEPTION;}
    JSValue obj=JS_NewObjectClass(c,nested_memory_class);if(JS_IsException(obj)){JS_FreeValue(c,m->buffer);free(m);return obj;}
    JS_SetOpaque(obj,m);nested_standalone++;return obj;
}
static NestedMemory *nested_memory_checked(JSContext *c,JSValueConst arg){
    NestedMemory *m=JS_GetOpaque2(c,arg,nested_memory_class);if(!m)return NULL;
    if(m->context!=c){JS_ThrowTypeError(c,"Cross-realm Wasm memory");return NULL;}return m;
}
static int memory_standalone_buffer(JSContext *c,NestedMemory *m){
    size_t len;uint8_t *p=JS_GetArrayBuffer(c,&len,m->buffer);if(p&&len==(size_t)m->pages*65536u)return 0;
    if(!p){JSValue err=JS_GetException(c);JS_FreeValue(c,err);}
    // A detached mirror must never be silently replaced with zeroed bytes;
    // refuse attachment/growth rather than losing state already owned by JS.
    JS_ThrowTypeError(c,"Detached standalone Wasm memory buffer");return -1;
}
static JSValue nested_instantiate(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=2&&argc!=3)return JS_ThrowTypeError(c,"Wasm module and imports required");
    NestedModule *compiled=nested_get_module(c,argv[0]);if(!compiled)return JS_EXCEPTION;
    if(compiled->legacy&&!nested_legacy_execution_profile)return nested_throw(c,"LinkError","Legacy Wasm module validated; execution adapter not admitted");
    if(compiled->legacy&&nested_legacy_instances)return nested_throw(c,"LinkError","Only one admitted legacy interpreter Store");
    void *m=compiled->module;
    if(!compiled->legacy&&sn_is_adapter(m)){
        if(argc==3&&!JS_IsUndefined(argv[2]))return nested_throw(c,"LinkError","Unexpected function adapter memory");
        if(nested_active&&nested_active->context!=c)return JS_ThrowTypeError(c,"Cross-realm Wasm adapter");
        return nested_instantiate_adapter(c,m,argv[1]);
    }
    if(nested_active)return JS_ThrowTypeError(c,"Nested Wasm instantiation during a call is unsupported");
    NestedMemory *memory=NULL;JSValueConst memarg=argc==3?argv[2]:JS_UNDEFINED;
    if(compiled->legacy?sw_has_memory_import(m):sn_has_memory_import(m)){
        memory=nested_memory_checked(c,memarg);if(!memory)return JS_EXCEPTION;
        if(!JS_IsUndefined(memory->owner))return nested_throw(c,"LinkError","Wasm memory already owns a different interpreter store");
        if(memory_standalone_buffer(c,memory)<0)return JS_EXCEPTION;
        // Its existing full-ceiling reservation is transferred to this instance.
    }else{
        if(!JS_IsUndefined(memarg))return nested_throw(c,"LinkError","Unexpected Wasm memory import");
        if(!nested_reservation_room())return nested_memory_quota(c);
    }
    if(!JS_IsArray(c,argv[1]))return JS_ThrowTypeError(c,"Wasm import array required");
    JSValue lenv=JS_GetPropertyStr(c,argv[1],"length");uint32_t len=0;
    int bad=JS_ToUint32(c,&len,lenv);JS_FreeValue(c,lenv);if(bad<0)return JS_EXCEPTION;if(len>(nested_large_profile?1024:128))return JS_ThrowRangeError(c,"Wasm import quota");
    JSValue imports=JS_NewArray(c);if(JS_IsException(imports))return imports;
    for(uint32_t i=0;i<len;i++){JSValue f=JS_GetPropertyUint32(c,argv[1],i);if(JS_IsException(f)){JS_FreeValue(c,imports);return f;}if(!JS_IsFunction(c,f)&&!JS_IsUndefined(f)){JS_FreeValue(c,f);JS_FreeValue(c,imports);return nested_throw(c,"LinkError","Wasm import is not callable");}if(JS_DefinePropertyValueUint32(c,imports,i,f,JS_PROP_C_W_E)<0){JS_FreeValue(c,imports);return JS_EXCEPTION;}}
    // JS imports getters could have bound the memory or consumed reservations.
    if(memory){if(!JS_IsUndefined(memory->owner)||memory_standalone_buffer(c,memory)<0){JS_FreeValue(c,imports);return nested_throw(c,"LinkError","Invalidated Wasm memory import");}}
    else if(!nested_reservation_room()){JS_FreeValue(c,imports);return nested_memory_quota(c);}
    Nested *n=calloc(1,sizeof(*n));if(!n){JS_FreeValue(c,imports);return JS_ThrowOutOfMemory(c);}
    n->context=c;n->runtime=JS_GetRuntime(c);n->imports=imports;n->buffer=n->error=n->imported_memory=JS_UNDEFINED;n->legacy=compiled->legacy;
    JSValue object=JS_NewObjectClass(c,nested_live_class);if(JS_IsException(object)){JS_FreeValue(c,imports);free(n);return object;}
    JS_SetOpaque(object,n);nested_instances++;if(n->legacy)nested_legacy_instances++;
    size_t mem_len=0;uint8_t *mem_ptr=NULL;int32_t mem_max=-1;
    if(memory){
        nested_standalone--;memory->owner=JS_DupValue(c,object);n->imported_memory=JS_DupValue(c,memarg);if(n->legacy)n->legacy_epoch_seen=1;
        n->buffer=memory->buffer;memory->buffer=JS_UNDEFINED;
        mem_ptr=JS_GetArrayBuffer(c,&mem_len,n->buffer);mem_max=memory->maximum;
    }
    nested_active=n;
    n->live=n->legacy?sw_instantiate(m,(uintptr_t)n,&nested_fuel,nested_memory_limit,mem_ptr,mem_len,mem_max):sn_instantiate(m,(uintptr_t)n,&nested_fuel,nested_memory_limit,mem_ptr,mem_len,mem_max);nested_active=NULL;
    if(!n->live){
        if(memory){
            size_t len=0;uint8_t *p=JS_GetArrayBuffer(c,&len,n->buffer);
            if(p)memory->pages=(uint32_t)(len/65536u);else{JSValue ignored=JS_GetException(c);JS_FreeValue(c,ignored);}
            memory->buffer=n->buffer;n->buffer=JS_UNDEFINED;
            JSValue owner=memory->owner;memory->owner=JS_UNDEFINED;nested_standalone++;JS_FreeValue(c,owner);
        }
        JSValue err=nested_failure(c,n,"LinkError");JS_FreeValue(c,object);return err;
    }
    if(nested_sync_out(c,n)<0){JS_FreeValue(c,object);return JS_EXCEPTION;}
    return object;
}
static JSValue nested_call(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=3)return JS_ThrowTypeError(c,"Invalid Wasm call");
    Nested *n=JS_GetOpaque2(c,argv[0],nested_live_class);if(!n)return JS_EXCEPTION;
    if(n->context!=c||!n->live||(nested_active&&nested_active!=n))return JS_ThrowTypeError(c,"Cross-realm or cross-instance Wasm reentry");
    uint32_t index;if(JS_ToUint32(c,&index,argv[1])<0)return JS_EXCEPTION;
    if(!JS_IsArray(c,argv[2]))return JS_ThrowTypeError(c,"Wasm arguments required");
    SnSig sig={0};if((n->legacy?sw_signature(n->live,index,n->caller,&sig):sn_signature(n->live,index,n->caller,&sig))<0)return nested_failure(c,n,"RuntimeError");
    SnValue args[64]={{0}},results[16]={{0}};
    for(unsigned i=0;i<sig.argc;i++){JSValue v=JS_GetPropertyUint32(c,argv[2],i);if(JS_IsException(v))return v;int ok=nested_to_value(c,v,sig.args[i],&args[i]);JS_FreeValue(c,v);if(ok<0)return JS_EXCEPTION;}
    if(nested_sync_in(c,n)<0)return JS_EXCEPTION;
    Nested *prior=nested_active;nested_active=n;
    int rc=n->legacy?sw_call(n->live,index,n->caller,args,sig.argc,results,sig.results,&nested_fuel):sn_call(n->live,index,n->caller,args,sig.argc,results,sig.results,&nested_fuel);
    nested_active=prior;
    if(nested_sync_out(c,n)<0)return JS_EXCEPTION;
    if(rc<0)return nested_failure(c,n,"RuntimeError");
    if(!sig.results)return JS_UNDEFINED;
    if(sig.results==1)return nested_from_value(c,&results[0]);
    JSValue arr=JS_NewArray(c);if(JS_IsException(arr))return arr;
    for(unsigned i=0;i<sig.results;i++)JS_SetPropertyUint32(c,arr,i,nested_from_value(c,&results[i]));
    return arr;
}
static JSValue nested_buffer(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=1)return JS_ThrowTypeError(c,"Wasm memory/instance required");
    NestedMemory *memory=JS_GetOpaque(argv[0],nested_memory_class);
    if(memory){if(memory->context!=c)return JS_ThrowTypeError(c,"Cross-realm Wasm memory");if(JS_IsUndefined(memory->owner)){if(memory_standalone_buffer(c,memory)<0)return JS_EXCEPTION;return JS_DupValue(c,memory->buffer);}}
    Nested *n=JS_GetOpaque2(c,memory?memory->owner:argv[0],nested_live_class);if(!n)return JS_EXCEPTION;
    if(n->context!=c||(nested_active&&nested_active!=n))return JS_ThrowTypeError(c,"Cross-instance Wasm memory access");
    if(!JS_IsUndefined(n->buffer)){size_t len=0;if(!JS_GetArrayBuffer(c,&len,n->buffer)){JSValue ex=JS_GetException(c);JS_FreeValue(c,ex);JS_FreeValue(c,n->buffer);n->buffer=JS_UNDEFINED;}}
    if(JS_IsUndefined(n->buffer)&&nested_sync_out_mode(c,n,0)<0)return JS_EXCEPTION;
    if(JS_IsUndefined(n->buffer))return JS_ThrowTypeError(c,"No exported Wasm memory");
    return JS_DupValue(c,n->buffer);
}
static JSValue nested_grow(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=2)return JS_ThrowTypeError(c,"Wasm memory grow arguments required");
    uint32_t pages;if(JS_ToUint32(c,&pages,argv[1])<0)return JS_EXCEPTION;
    NestedMemory *memory=JS_GetOpaque(argv[0],nested_memory_class);
    if(memory){
        if(memory->context!=c)return JS_ThrowTypeError(c,"Cross-realm Wasm memory");
        if(JS_IsUndefined(memory->owner)){
            if(memory_standalone_buffer(c,memory)<0)return JS_EXCEPTION;
            uint64_t next=(uint64_t)memory->pages+pages;
            if(next>nested_memory_limit/65536u||(memory->maximum>=0&&next>(uint32_t)memory->maximum))return JS_ThrowRangeError(c,"Nested Wasm memory growth exceeds policy");
            JSValue b=JS_NewArrayBufferCopy(c,NULL,(size_t)next*65536u);if(JS_IsException(b))return b;
            size_t old_len,new_len;uint8_t *old=JS_GetArrayBuffer(c,&old_len,memory->buffer);uint8_t *fresh=JS_GetArrayBuffer(c,&new_len,b);
            if(!old||!fresh){JS_FreeValue(c,b);return JS_EXCEPTION;}if(old_len)memcpy(fresh,old,old_len);
            JS_DetachArrayBuffer(c,memory->buffer);JS_FreeValue(c,memory->buffer);memory->buffer=b;uint32_t old_pages=memory->pages;memory->pages=(uint32_t)next;return JS_NewUint32(c,old_pages);
        }
    }
    Nested *n=JS_GetOpaque2(c,memory?memory->owner:argv[0],nested_live_class);if(!n)return JS_EXCEPTION;
    if(n->context!=c||(nested_active&&nested_active!=n))return JS_ThrowTypeError(c,"Cross-instance Wasm memory access");
    if(nested_sync_in(c,n)<0)return JS_EXCEPTION;int r=n->legacy?sw_grow(n->live,n->caller,pages,&nested_fuel):sn_grow(n->live,n->caller,pages);
    if(r<0)return JS_ThrowRangeError(c,"%s",n->legacy?sw_error():sn_error());
    // grow(0) also detaches the old JS buffer per the non-shared Wasm API.
    if(!JS_IsUndefined(n->buffer)){JS_DetachArrayBuffer(c,n->buffer);JS_FreeValue(c,n->buffer);n->buffer=JS_UNDEFINED;}
    if(nested_sync_out(c,n)<0)return JS_EXCEPTION;return JS_NewInt32(c,r);
}
static JSValue nested_global(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc<2||argc>3)return JS_ThrowTypeError(c,"Wasm global arguments required");
    Nested *n=JS_GetOpaque2(c,argv[0],nested_live_class);if(!n)return JS_EXCEPTION;
    if(n->context!=c||(nested_active&&nested_active!=n))return JS_ThrowTypeError(c,"Cross-instance Wasm global access");
    uint32_t index;if(JS_ToUint32(c,&index,argv[1])<0)return JS_EXCEPTION;
    SnValue v={0};if((n->legacy?sw_global(n->live,index,n->caller,0,&v):sn_global(n->live,index,n->caller,0,&v))<0)return nested_failure(c,n,"RuntimeError");
    if(argc==2)return nested_from_value(c,&v);
    if(nested_to_value(c,argv[2],v.tag,&v)<0)return JS_EXCEPTION;
    if((n->legacy?sw_global(n->live,index,n->caller,1,&v):sn_global(n->live,index,n->caller,1,&v))<0)return nested_failure(c,n,"RuntimeError");return JS_UNDEFINED;
}
static Nested *nested_checked(JSContext *c,JSValueConst val){
    Nested *n=JS_GetOpaque2(c,val,nested_live_class);if(!n)return NULL;
    if(n->context!=c||!n->live||(nested_active&&nested_active!=n)){JS_ThrowTypeError(c,"Cross-instance Wasm reference");return NULL;}
    return n;
}
static JSValue nested_bind_adapter(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=2)return JS_ThrowTypeError(c,"Wasm instance and adapter required");
    Nested *n=nested_checked(c,argv[0]);if(!n)return JS_EXCEPTION;
    NestedAdapter *a=JS_GetOpaque2(c,argv[1],nested_adapter_class);if(!a)return JS_EXCEPTION;
    if(a->context!=c)return JS_ThrowTypeError(c,"Cross-realm Wasm adapter");
    for(unsigned i=0;i<n->binding_count;i++)
        if(JS_VALUE_GET_PTR(n->bindings[i].adapter)==JS_VALUE_GET_PTR(argv[1]))return JS_NewInt32(c,n->bindings[i].ref);
    if(n->binding_count>=NESTED_BINDINGS_MAX)return JS_ThrowRangeError(c,"Nested Wasm adapter binding quota");
    if(n->binding_count==n->binding_capacity){
        unsigned capacity=n->binding_capacity?n->binding_capacity*2:16;
        NestedBinding *bindings=realloc(n->bindings,capacity*sizeof(*bindings));
        if(!bindings)return JS_ThrowOutOfMemory(c);
        n->bindings=bindings;n->binding_capacity=capacity;
    }
    unsigned index=n->binding_count;
    int ref=n->legacy?sw_adapter_ref(n->live,n->caller,&a->signature,index):sn_adapter_ref(n->live,n->caller,&a->signature,index);
    if(ref<0)return nested_failure(c,n,"RuntimeError");
    n->bindings[index].adapter=JS_DupValue(c,argv[1]);
    n->bindings[index].ref=ref;n->binding_count++;
    return JS_NewInt32(c,ref);
}
static JSValue nested_func_ref(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=2)return JS_ThrowTypeError(c,"Wasm function arguments required");
    Nested *n=nested_checked(c,argv[0]);if(!n)return JS_EXCEPTION;
    uint32_t index;if(JS_ToUint32(c,&index,argv[1])<0)return JS_EXCEPTION;
    int r=n->legacy?sw_func_ref(n->live,index,n->caller):sn_func_ref(n->live,index,n->caller);
    return r<0?nested_failure(c,n,"RuntimeError"):JS_NewInt32(c,r);
}
static JSValue nested_func_arity(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=2)return JS_ThrowTypeError(c,"Wasm function arguments required");
    Nested *n=nested_checked(c,argv[0]);if(!n)return JS_EXCEPTION;
    uint32_t index;if(JS_ToUint32(c,&index,argv[1])<0)return JS_EXCEPTION;
    int r=n->legacy?sw_func_arity(n->live,index,n->caller):sn_func_arity(n->live,index,n->caller);
    return r<0?nested_failure(c,n,"RuntimeError"):JS_NewInt32(c,r);
}
static JSValue nested_table(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc<2||argc>5)return JS_ThrowTypeError(c,"Wasm table arguments required");
    Nested *n=nested_checked(c,argv[0]);if(!n)return JS_EXCEPTION;
    uint32_t index;if(JS_ToUint32(c,&index,argv[1])<0)return JS_EXCEPTION;
    int r;
    if(argc==2){r=n->legacy?sw_table_len(n->live,index,n->caller):sn_table_len(n->live,index,n->caller);return r<0?nested_failure(c,n,"RuntimeError"):JS_NewInt32(c,r);}
    uint32_t slot;if(JS_ToUint32(c,&slot,argv[2])<0)return JS_EXCEPTION;
    if(argc==3){r=n->legacy?sw_table_get(n->live,index,n->caller,slot):sn_table_get(n->live,index,n->caller,slot);if(r<0)return JS_ThrowRangeError(c,"%s",n->legacy?sw_error():sn_error());return r==0?JS_NULL:JS_NewInt32(c,r-1);}
    int32_t token,grow=0;if(JS_ToInt32(c,&token,argv[3])<0)return JS_EXCEPTION;
    if(argc==5&&JS_ToInt32(c,&grow,argv[4])<0)return JS_EXCEPTION;
    r=n->legacy?sw_table_write(n->live,index,n->caller,slot,token,grow,&nested_fuel):sn_table_write(n->live,index,n->caller,slot,token,grow);
    return r<0?JS_ThrowRangeError(c,"%s",n->legacy?sw_error():sn_error()):JS_NewInt32(c,r);
}
static void install_nested_api(JSContext *c,JSValue global){
#define NESTED_DEF(name,fn,n) JS_DefinePropertyValueStr(c,global,name,JS_NewCFunction(c,fn,name,n),0)
    NESTED_DEF("__stasisWasmCompile",nested_compile,3);NESTED_DEF("__stasisWasmMemoryNew",nested_memory_new,2);NESTED_DEF("__stasisWasmMetadata",nested_metadata,1);
    NESTED_DEF("__stasisWasmInstantiate",nested_instantiate,3);NESTED_DEF("__stasisWasmCall",nested_call,3);
    NESTED_DEF("__stasisWasmFuncRef",nested_func_ref,2);NESTED_DEF("__stasisWasmFuncArity",nested_func_arity,2);NESTED_DEF("__stasisWasmTable",nested_table,2);
    NESTED_DEF("__stasisWasmAdapterArity",nested_adapter_arity,1);NESTED_DEF("__stasisWasmAdapterCall",nested_adapter_call,2);
    NESTED_DEF("__stasisWasmBindAdapter",nested_bind_adapter,2);
    NESTED_DEF("__stasisWasmBuffer",nested_buffer,1);NESTED_DEF("__stasisWasmGrow",nested_grow,2);NESTED_DEF("__stasisWasmGlobal",nested_global,3);
#undef NESTED_DEF
}
