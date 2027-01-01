/* Nested Wasm is a portable, fuel-metered Wasmi interpreter linked into the
 * same outer guest linear memory. No host socket, external VM, or file API.
 * The JS-owned buffer mirrors nested memory; synchronise at synchronous
 * Wasm/JS boundaries so realloc never leaves a dangling C-backed ArrayBuffer.
 */
#include <stdint.h>
typedef struct {uint32_t tag,pad;uint64_t bits;} SnValue;
typedef struct {uint32_t argc,results;uint8_t args[64],result[16];} SnSig;
typedef struct {uint8_t *ptr;size_t len;} SnMem;
extern void *sn_compile(const uint8_t*,size_t);
extern const char *sn_meta(void*);
extern void sn_module_free(void*);
extern void *sn_instantiate(void*,uintptr_t,uint64_t*,size_t);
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
static JSClassID nested_module_class,nested_live_class;
static unsigned nested_modules,nested_instances,nested_compile_turn;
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
    if(nested_instances||bytes<NESTED_DEFAULT_MEMORY||bytes>NESTED_TOTAL_MEMORY||bytes%65536u)return -1;
    nested_memory_limit=bytes;return 0;
}
__attribute__((export_name("stasis_nested_wasm_memory_limit")))
uint32_t stasis_nested_wasm_memory_limit(void){return nested_memory_limit;}

typedef struct {
    void *live,*caller;
    JSContext *context;
    JSValue imports,buffer,error;
    unsigned in_callback;
} Nested;
static Nested *nested_active;
static void nested_reset_budget(void){nested_fuel=1000000000;nested_compile_turn=0;}

/* GC traces all JS references held in native interpreter owners. */
static void nested_module_finalizer(JSRuntime *r,JSValue val){(void)r;void *m=JS_GetOpaque(val,nested_module_class);if(m){sn_module_free(m);nested_modules--;}}
static void nested_live_finalizer(JSRuntime *r,JSValue val){Nested *n=JS_GetOpaque(val,nested_live_class);if(!n)return;
    if(n->live)sn_instance_free(n->live);
    JS_FreeValueRT(r,n->imports);JS_FreeValueRT(r,n->buffer);JS_FreeValueRT(r,n->error);free(n);nested_instances--;}
static void nested_live_mark(JSRuntime *r,JSValueConst val,JS_MarkFunc *mark){Nested *n=JS_GetOpaque(val,nested_live_class);if(n){JS_MarkValue(r,n->imports,mark);JS_MarkValue(r,n->buffer,mark);JS_MarkValue(r,n->error,mark);}}
static int nested_init_classes(JSRuntime *r){
    JSClassDef mod={.class_name="StasisWasmModule",.finalizer=nested_module_finalizer};
    JSClassDef live={.class_name="StasisWasmInstance",.finalizer=nested_live_finalizer,.gc_mark=nested_live_mark};
    JS_NewClassID(&nested_module_class);JS_NewClassID(&nested_live_class);
    if(JS_NewClass(r,nested_module_class,&mod)<0||JS_NewClass(r,nested_live_class,&live)<0)return -1;
    return 0;
}
static JSValue nested_throw(JSContext *c,const char *name,const char *message){
    JSValue e=JS_NewError(c);
    if(JS_IsException(e))return e;
    JS_SetPropertyStr(c,e,"name",JS_NewString(c,name));JS_SetPropertyStr(c,e,"message",JS_NewString(c,message));
    return JS_Throw(c,e);
}
static JSValue nested_failure(JSContext *c,Nested *n,const char *name){
    if(n&&!JS_IsUndefined(n->error)){JSValue e=n->error;n->error=JS_UNDEFINED;return JS_Throw(c,e);}
    return nested_throw(c,name,sn_error());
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
static int nested_sync_out(JSContext *c,Nested *n){
    SnMem m={0};if(sn_memory(n->live,n->caller,&m)<=0)return 0;
    size_t len=0;uint8_t *p=NULL;
    if(!JS_IsUndefined(n->buffer)){p=JS_GetArrayBuffer(c,&len,n->buffer);if(!p){JSValue ex=JS_GetException(c);JS_FreeValue(c,ex);}}
    if(p&&len==m.len){if(len)memcpy(p,m.ptr,len);return 0;}
    JSValue b=JS_NewArrayBufferCopy(c,m.ptr,m.len);
    if(JS_IsException(b))return -1;
    if(!JS_IsUndefined(n->buffer)){JS_DetachArrayBuffer(c,n->buffer);JS_FreeValue(c,n->buffer);}
    n->buffer=b;return 0;
}
static int nested_sync_in(JSContext *c,Nested *n){
    if(JS_IsUndefined(n->buffer))return 0;
    SnMem m={0};if(sn_memory(n->live,n->caller,&m)<=0)return 0;
    size_t len=0;uint8_t *p=JS_GetArrayBuffer(c,&len,n->buffer);
    if(!p){JSValue e=JS_GetException(c);JS_FreeValue(c,e);return nested_sync_out(c,n);}
    if(len!=m.len)return nested_sync_out(c,n);
    if(len)memcpy(m.ptr,p,len);return 0;
}
static void nested_save_error(JSContext *c,Nested *n){JS_FreeValue(c,n->error);n->error=JS_GetException(c);}
int stasis_nested_js_import(uintptr_t owner,size_t idx,void *caller,const SnValue *args,size_t argc,SnValue *results,size_t result_count){
    Nested *n=(Nested*)owner;JSContext *c=n->context;
    if(argc>64||result_count>16||n->in_callback>=16)return -1;
    void *old=n->caller;n->caller=caller;n->in_callback++;
    int rc=-1;JSValue av[64],value=JS_UNDEFINED,fn=JS_UNDEFINED;size_t i=0;
    if(nested_sync_out(c,n)<0)goto fail;
    fn=JS_GetPropertyUint32(c,n->imports,idx);if(JS_IsException(fn))goto fail;
    for(;i<argc;i++){av[i]=nested_from_value(c,&args[i]);if(JS_IsException(av[i]))goto fail;}
    value=JS_Call(c,fn,JS_UNDEFINED,(int)argc,av);if(JS_IsException(value))goto fail;
    if(result_count==1){if(nested_to_value(c,value,results[0].tag,&results[0])<0)goto fail;}
    else if(result_count>1){
        for(size_t j=0;j<result_count;j++){JSValue v=JS_GetPropertyUint32(c,value,j);if(JS_IsException(v))goto fail;int ok=nested_to_value(c,v,results[j].tag,&results[j]);JS_FreeValue(c,v);if(ok<0)goto fail;}
    }
    if(nested_sync_in(c,n)<0)goto fail;
    rc=0;goto done;
fail:
    nested_save_error(c,n);
done:
    for(size_t j=0;j<i;j++)JS_FreeValue(c,av[j]);JS_FreeValue(c,value);JS_FreeValue(c,fn);
    n->in_callback--;n->caller=old;return rc;
}
static JSValue nested_compile(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=1)return JS_ThrowTypeError(c,"Wasm module bytes required");
    if(nested_modules>=8||nested_compile_turn>=4)return JS_ThrowRangeError(c,"Nested Wasm module quota");
    size_t len=0;uint8_t *p=JS_GetArrayBuffer(c,&len,argv[0]);if(!p)return JS_EXCEPTION;
    if(len>2*1024*1024)return JS_ThrowRangeError(c,"Nested Wasm module exceeds 2 MiB");
    nested_compile_turn++;
    void *m=sn_compile(p,len);if(!m)return nested_throw(c,"CompileError",sn_error());
    JSValue obj=JS_NewObjectClass(c,nested_module_class);if(JS_IsException(obj)){sn_module_free(m);return obj;}
    JS_SetOpaque(obj,m);nested_modules++;return obj;
}
static JSValue nested_metadata(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=1)return JS_ThrowTypeError(c,"Wasm module required");
    void *m=JS_GetOpaque2(c,argv[0],nested_module_class);if(!m)return JS_EXCEPTION;
    const char *meta=sn_meta(m);return JS_ParseJSON(c,meta,strlen(meta),"<wasm module>");
}
static JSValue nested_instantiate(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=2)return JS_ThrowTypeError(c,"Wasm module and imports required");
    if(nested_active)return JS_ThrowTypeError(c,"Nested Wasm instantiation during a call is unsupported");
    if(nested_instances>=4||nested_instances>=NESTED_TOTAL_MEMORY/nested_memory_limit)return JS_ThrowRangeError(c,"Nested Wasm instance memory reservation quota");
    void *m=JS_GetOpaque2(c,argv[0],nested_module_class);if(!m)return JS_EXCEPTION;
    if(!JS_IsArray(c,argv[1]))return JS_ThrowTypeError(c,"Wasm import array required");
    // Snapshot the import function list; arbitrary mutation of the input
    // array must not change a linked instance.
    JSValue lenv=JS_GetPropertyStr(c,argv[1],"length");uint32_t len=0;
    int bad=JS_ToUint32(c,&len,lenv);JS_FreeValue(c,lenv);if(bad<0)return JS_EXCEPTION;if(len>128)return JS_ThrowRangeError(c,"Wasm import quota");
    JSValue imports=JS_NewArray(c);if(JS_IsException(imports))return imports;
    for(uint32_t i=0;i<len;i++){JSValue f=JS_GetPropertyUint32(c,argv[1],i);if(!JS_IsFunction(c,f)){JS_FreeValue(c,f);JS_FreeValue(c,imports);return nested_throw(c,"LinkError","Wasm import is not callable");}JS_SetPropertyUint32(c,imports,i,f);}
    Nested *n=calloc(1,sizeof(*n));if(!n){JS_FreeValue(c,imports);return JS_ThrowOutOfMemory(c);}
    n->context=c;n->imports=imports;n->buffer=n->error=JS_UNDEFINED;
    JSValue object=JS_NewObjectClass(c,nested_live_class);if(JS_IsException(object)){JS_FreeValue(c,imports);free(n);return object;}
    JS_SetOpaque(object,n);nested_instances++;nested_active=n;
    n->live=sn_instantiate(m,(uintptr_t)n,&nested_fuel,nested_memory_limit);nested_active=NULL;
    if(!n->live){JSValue err=nested_failure(c,n,"LinkError");JS_FreeValue(c,object);return err;}
    if(nested_sync_out(c,n)<0){JS_FreeValue(c,object);return JS_EXCEPTION;}
    return object;
}
static JSValue nested_call(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=3)return JS_ThrowTypeError(c,"Invalid Wasm call");
    Nested *n=JS_GetOpaque2(c,argv[0],nested_live_class);if(!n)return JS_EXCEPTION;
    if(n->context!=c||!n->live||(nested_active&&nested_active!=n))return JS_ThrowTypeError(c,"Cross-realm or cross-instance Wasm reentry");
    uint32_t index;if(JS_ToUint32(c,&index,argv[1])<0)return JS_EXCEPTION;
    if(!JS_IsArray(c,argv[2]))return JS_ThrowTypeError(c,"Wasm arguments required");
    SnSig sig={0};if(sn_signature(n->live,index,n->caller,&sig)<0)return nested_failure(c,n,"RuntimeError");
    SnValue args[64]={{0}},results[16]={{0}};
    for(unsigned i=0;i<sig.argc;i++){JSValue v=JS_GetPropertyUint32(c,argv[2],i);if(JS_IsException(v))return v;int ok=nested_to_value(c,v,sig.args[i],&args[i]);JS_FreeValue(c,v);if(ok<0)return JS_EXCEPTION;}
    if(nested_sync_in(c,n)<0)return JS_EXCEPTION;
    Nested *prior=nested_active;nested_active=n;
    int rc=sn_call(n->live,index,n->caller,args,sig.argc,results,sig.results,&nested_fuel);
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
    (void)self;if(argc!=1)return JS_ThrowTypeError(c,"Wasm instance required");
    Nested *n=JS_GetOpaque2(c,argv[0],nested_live_class);if(!n)return JS_EXCEPTION;
    if(n->context!=c||(nested_active&&nested_active!=n))return JS_ThrowTypeError(c,"Cross-instance Wasm memory access");
    if(!JS_IsUndefined(n->buffer)){size_t len=0;if(!JS_GetArrayBuffer(c,&len,n->buffer)){JSValue ex=JS_GetException(c);JS_FreeValue(c,ex);JS_FreeValue(c,n->buffer);n->buffer=JS_UNDEFINED;}}
    if(JS_IsUndefined(n->buffer)&&nested_sync_out(c,n)<0)return JS_EXCEPTION;
    if(JS_IsUndefined(n->buffer))return JS_ThrowTypeError(c,"No exported Wasm memory");
    return JS_DupValue(c,n->buffer);
}
static JSValue nested_grow(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=2)return JS_ThrowTypeError(c,"Wasm memory grow arguments required");
    Nested *n=JS_GetOpaque2(c,argv[0],nested_live_class);if(!n)return JS_EXCEPTION;
    if(n->context!=c||(nested_active&&nested_active!=n))return JS_ThrowTypeError(c,"Cross-instance Wasm memory access");
    uint32_t pages;if(JS_ToUint32(c,&pages,argv[1])<0)return JS_EXCEPTION;
    if(nested_sync_in(c,n)<0)return JS_EXCEPTION;int r=sn_grow(n->live,n->caller,pages);
    if(r<0)return JS_ThrowRangeError(c,"%s",sn_error());
    // grow(0) also detaches the old JS buffer per the non-shared Wasm API.
    if(!JS_IsUndefined(n->buffer)){JS_DetachArrayBuffer(c,n->buffer);JS_FreeValue(c,n->buffer);n->buffer=JS_UNDEFINED;}
    if(nested_sync_out(c,n)<0)return JS_EXCEPTION;return JS_NewInt32(c,r);
}
static JSValue nested_global(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc<2||argc>3)return JS_ThrowTypeError(c,"Wasm global arguments required");
    Nested *n=JS_GetOpaque2(c,argv[0],nested_live_class);if(!n)return JS_EXCEPTION;
    if(n->context!=c||(nested_active&&nested_active!=n))return JS_ThrowTypeError(c,"Cross-instance Wasm global access");
    uint32_t index;if(JS_ToUint32(c,&index,argv[1])<0)return JS_EXCEPTION;
    SnValue v={0};if(sn_global(n->live,index,n->caller,0,&v)<0)return nested_failure(c,n,"RuntimeError");
    if(argc==2)return nested_from_value(c,&v);
    if(nested_to_value(c,argv[2],v.tag,&v)<0)return JS_EXCEPTION;
    if(sn_global(n->live,index,n->caller,1,&v)<0)return nested_failure(c,n,"RuntimeError");return JS_UNDEFINED;
}
static Nested *nested_checked(JSContext *c,JSValueConst val){
    Nested *n=JS_GetOpaque2(c,val,nested_live_class);if(!n)return NULL;
    if(n->context!=c||!n->live||(nested_active&&nested_active!=n)){JS_ThrowTypeError(c,"Cross-instance Wasm reference");return NULL;}
    return n;
}
static JSValue nested_func_ref(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=2)return JS_ThrowTypeError(c,"Wasm function arguments required");
    Nested *n=nested_checked(c,argv[0]);if(!n)return JS_EXCEPTION;
    uint32_t index;if(JS_ToUint32(c,&index,argv[1])<0)return JS_EXCEPTION;
    int r=sn_func_ref(n->live,index,n->caller);
    return r<0?nested_failure(c,n,"RuntimeError"):JS_NewInt32(c,r);
}
static JSValue nested_func_arity(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc!=2)return JS_ThrowTypeError(c,"Wasm function arguments required");
    Nested *n=nested_checked(c,argv[0]);if(!n)return JS_EXCEPTION;
    uint32_t index;if(JS_ToUint32(c,&index,argv[1])<0)return JS_EXCEPTION;
    int r=sn_func_arity(n->live,index,n->caller);
    return r<0?nested_failure(c,n,"RuntimeError"):JS_NewInt32(c,r);
}
static JSValue nested_table(JSContext *c,JSValueConst self,int argc,JSValueConst *argv){
    (void)self;if(argc<2||argc>5)return JS_ThrowTypeError(c,"Wasm table arguments required");
    Nested *n=nested_checked(c,argv[0]);if(!n)return JS_EXCEPTION;
    uint32_t index;if(JS_ToUint32(c,&index,argv[1])<0)return JS_EXCEPTION;
    int r;
    if(argc==2){r=sn_table_len(n->live,index,n->caller);return r<0?nested_failure(c,n,"RuntimeError"):JS_NewInt32(c,r);}
    uint32_t slot;if(JS_ToUint32(c,&slot,argv[2])<0)return JS_EXCEPTION;
    if(argc==3){r=sn_table_get(n->live,index,n->caller,slot);if(r<0)return JS_ThrowRangeError(c,"%s",sn_error());return r==0?JS_NULL:JS_NewInt32(c,r-1);}
    int32_t token,grow=0;if(JS_ToInt32(c,&token,argv[3])<0)return JS_EXCEPTION;
    if(argc==5&&JS_ToInt32(c,&grow,argv[4])<0)return JS_EXCEPTION;
    r=sn_table_write(n->live,index,n->caller,slot,token,grow);
    return r<0?JS_ThrowRangeError(c,"%s",sn_error()):JS_NewInt32(c,r);
}
static void install_nested_api(JSContext *c,JSValue global){
#define NESTED_DEF(name,fn,n) JS_DefinePropertyValueStr(c,global,name,JS_NewCFunction(c,fn,name,n),0)
    NESTED_DEF("__stasisWasmCompile",nested_compile,1);NESTED_DEF("__stasisWasmMetadata",nested_metadata,1);
    NESTED_DEF("__stasisWasmInstantiate",nested_instantiate,2);NESTED_DEF("__stasisWasmCall",nested_call,3);
    NESTED_DEF("__stasisWasmFuncRef",nested_func_ref,2);NESTED_DEF("__stasisWasmFuncArity",nested_func_arity,2);NESTED_DEF("__stasisWasmTable",nested_table,2);
    NESTED_DEF("__stasisWasmBuffer",nested_buffer,1);NESTED_DEF("__stasisWasmGrow",nested_grow,2);NESTED_DEF("__stasisWasmGlobal",nested_global,3);
#undef NESTED_DEF
}
