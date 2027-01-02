#include <stdlib.h>
#include <string.h>
#include <limits.h>
#include "quickjs.h"

__attribute__((import_module("env"), import_name("stasis_host_call")))
extern int stasis_host_call(int seq, int id, const char *args, int args_len, char *out, int out_cap);
__attribute__((import_module("env"), import_name("stasis_now")))
extern double stasis_now(void);

static JSRuntime *rt;
static JSContext *ctx;
static char *result_buf;
static int result_len;
static int call_seq;

/* The linker reserves 2 MiB of linear stack. QuickJS checks a smaller
   per-entry allowance, leaving space for error creation/unwinding, plus
   internal C-library frames. This is a linear-memory safety guard, not a
   claim that every Wasm host's own native stack is the same size. */
#define STASIS_JS_STACK_BYTES (256 * 1024)
/* QuickJS calls the interrupt hook on loop backedges and function calls,
   approximately once per 10,000 polls. Count them, rather than using the
   injectable browser clock which can be paused or constant. */
#define STASIS_INTERRUPT_POLLS 20000
#define STASIS_JOB_LIMIT 25000
static unsigned interrupt_polls;
static unsigned job_allowance;
/* One generation per bounded outer host eval, not per Promise job. */
static uint32_t outer_checkpoint;
static unsigned classic_depth;
static int jobs_active;
static unsigned top_level_pressure_allowance;
static unsigned top_level_pressure_scan_budget;
static unsigned top_level_pressure_cursor;
#define STASIS_PRESSURE_JOB_STEPS 128u
#define STASIS_PRESSURE_JOB_SCAN 500000u
enum JobDrain { JOBS_OK, JOBS_EXCEPTION, JOBS_INTERRUPTED, JOBS_LIMIT };
static enum JobDrain drain_pending_jobs(JSContext **failed_context);
static const char result_oom[] = "{\"e\":\"guest result allocation failed\"}";

static int interrupt_handler(JSRuntime *runtime, void *opaque) {
  (void)runtime; (void)opaque;
  if (interrupt_polls == 0) return 1;
  interrupt_polls--;
  return 0;
}

static void set_result(const char *s, int len) {
  free(result_buf);
  result_buf = malloc(len + 1);
  if (!result_buf) { result_len = sizeof(result_oom) - 1; return; }
  memcpy(result_buf, s, len);
  result_buf[len] = 0;
  result_len = len;
}

static JSValue host_fn(JSContext *c, JSValueConst this_val, int argc, JSValueConst *argv, int magic, JSValue *data) {
  int idv;
  if (JS_ToInt32(c, &idv, data[0]) < 0) return JS_EXCEPTION;
  JSValue arr = JS_NewArray(c);
  if (JS_IsException(arr)) return arr;
  /* For native-only capability calls all arguments are validated primitive
     strings. Prevent a poisoned Array.prototype.toJSON from replacing
     the native-supplied owning URL or requested exact source URL. */
  if (magic && JS_SetPrototype(c,arr,JS_NULL)<0) {
    JS_FreeValue(c,arr); return JS_EXCEPTION;
  }
  for (int i = 0; i < argc; i++) {
    if (JS_SetPropertyUint32(c, arr, i, JS_DupValue(c, argv[i]))<0) {
      JS_FreeValue(c,arr); return JS_EXCEPTION;
    }
  }
  JSValue json = JS_JSONStringify(c, arr, JS_UNDEFINED, JS_UNDEFINED);
  JS_FreeValue(c, arr);
  if (JS_IsException(json)) return json;
  const char *args = JS_ToCString(c, json);
  if (!args) { JS_FreeValue(c, json); return JS_EXCEPTION; }
  int args_len = args ? (int)strlen(args) : 2;
  int seq = ++call_seq;
  int need = stasis_host_call(seq, idv, args ? args : "[]", args_len, NULL, 0);
  if (need < 0 || need > 64 * 1024 * 1024) {
    JS_FreeCString(c, args); JS_FreeValue(c, json);
    return JS_ThrowRangeError(c, "host response size invalid");
  }
  char *out = malloc(need + 1);
  if (!out) { JS_FreeCString(c, args); JS_FreeValue(c, json); return JS_ThrowOutOfMemory(c); }
  int got = stasis_host_call(seq, idv, args ? args : "[]", args_len, out, need + 1);
  if (args) JS_FreeCString(c, args);
  JS_FreeValue(c, json);
  if (got < 0 || got > need) { free(out); return JS_ThrowTypeError(c, "host function error"); }
  out[got] = 0;
  // Host returns JSON envelope: {"v":value} or {"u":1} for undefined or {"e":"msg"}
  JSValue env = JS_ParseJSON(c, out, got, "<host>");
  free(out);
  if (JS_IsException(env)) return env;
  JSValue err = JS_GetPropertyStr(c, env, "e");
  if (!JS_IsUndefined(err)) {
    const char *m = JS_ToCString(c, err);
    JSValue ex = JS_ThrowTypeError(c, "%s", m ? m : "host error");
    if (m) JS_FreeCString(c, m);
    JS_FreeValue(c, err); JS_FreeValue(c, env);
    return ex;
  }
  JS_FreeValue(c, err);
  JSValue v = JS_GetPropertyStr(c, env, "v");
  JS_FreeValue(c, env);
  return v;
}

/* Native-only host capabilities are indexed in the same deterministic
   host table but never registered on a guest global. Only native callers
   that authenticate their context and pass strings may invoke them. */
static JSValue invoke_private_host(JSContext *c, int id, int argc, JSValueConst *argv) {
  if (id < 0) return JS_NULL;
  for (int i=0;i<argc;i++)
    if (!JS_IsString(argv[i])) return JS_ThrowTypeError(c,"private host arguments must be strings");
  JSValue data=JS_NewInt32(c,id);
  JSValue result=host_fn(c,JS_UNDEFINED,argc,argv,1,&data);
  JS_FreeValue(c,data);
  return result;
}

/* Promise rejection diagnostics are distinct from turn failure. A promise
   may be handled before the next checkpoint; keep just the still-unhandled
   promises in bounded guest-owned storage. The browser shell can drain
   this at a microtask checkpoint and dispatch its own window events.
   No host callbacks or non-snapshotable pointers are involved. */
#define STASIS_REJECTION_LIMIT 64
static struct {
  JSValue promise, reason;
  JSContext *realm;
} rejections[STASIS_REJECTION_LIMIT];
static unsigned rejection_count, rejection_dropped;

static void rejection_tracker(JSContext *c, JSValueConst promise,
                              JSValueConst reason, JS_BOOL handled, void *opaque) {
  (void)opaque;
  if (handled) {
    for (unsigned i = 0; i < rejection_count; i++) {
      if (rejections[i].realm != c || JS_VALUE_GET_PTR(rejections[i].promise) != JS_VALUE_GET_PTR(promise))
        continue;
      JS_FreeValue(c, rejections[i].promise);
      JS_FreeValue(c, rejections[i].reason);
      for (unsigned j = i + 1; j < rejection_count; j++)
        rejections[j - 1] = rejections[j];
      rejection_count--;
      return;
    }
    return;
  }
  if (rejection_count == STASIS_REJECTION_LIMIT) {
    if (c == ctx && rejection_dropped < UINT_MAX) rejection_dropped++;
    return;
  }
  rejections[rejection_count].realm = c;
  rejections[rejection_count].promise = JS_DupValue(c, promise);
  rejections[rejection_count].reason = JS_DupValue(c, reason);
  rejection_count++;
}

static JSValue drain_rejections(JSContext *c, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  JSValue result = JS_NewObject(c);
  if (JS_IsException(result)) return result;
  JSValue list = JS_NewArray(c);
  if (JS_IsException(list)) { JS_FreeValue(c, result); return list; }
  unsigned output_count = 0;
  for (unsigned i = 0; i < rejection_count; i++) {
    if (rejections[i].realm != c) continue;
    JSValue item = JS_NewObject(c);
    if (JS_IsException(item)) goto fail;
    if (JS_SetPropertyStr(c, item, "promise", JS_DupValue(c, rejections[i].promise)) < 0 ||
        JS_SetPropertyStr(c, item, "reason", JS_DupValue(c, rejections[i].reason)) < 0) {
      JS_FreeValue(c, item);
      goto fail;
    }
    if (JS_SetPropertyUint32(c, list, output_count++, item) < 0) goto fail;
  }
  if (JS_SetPropertyStr(c, result, "dropped", JS_NewUint32(c, c == ctx ? rejection_dropped : 0)) < 0)
    goto fail;
  if (JS_SetPropertyStr(c, result, "rejections", list) < 0) {
    JS_FreeValue(c, result);
    return JS_EXCEPTION;
  }
  unsigned retained = 0;
  for (unsigned i = 0; i < rejection_count; i++) {
    if (rejections[i].realm == c) {
      JS_FreeValue(c, rejections[i].promise);
      JS_FreeValue(c, rejections[i].reason);
    } else rejections[retained++] = rejections[i];
  }
  rejection_count = retained;
  if (c == ctx) rejection_dropped = 0;
  return result;
fail:
  JS_FreeValue(c, list);
  JS_FreeValue(c, result);
  return JS_EXCEPTION;
}

static JSValue now_fn(JSContext *c, JSValueConst t, int argc, JSValueConst *argv) {
  return JS_NewFloat64(c, stasis_now());
}

static JSValue checkpoint_fn(JSContext *c, JSValueConst t, int argc, JSValueConst *argv) {
  (void)t; (void)argc; (void)argv;
  return JS_NewUint32(c, outer_checkpoint);
}

/* A classic external script needs its actual URL as the source filename.
   Indirect eval has no caller filename in QuickJS, so dynamic import()
   within a real classic bundle cannot resolve relative module specifiers.
   This preserves global-script behavior (not module or function scope).
   Resolving/fetching module sources remains the guest/host policy's job. */
static JSValue eval_classic(JSContext *c, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if ((argc != 2 && argc != 3) || !JS_IsString(argv[0]) || !JS_IsString(argv[1]))
    return JS_ThrowTypeError(c, "classic script requires source text and filename");
  size_t len, name_len;
  const char *src = JS_ToCStringLen(c, &len, argv[0]);
  if (!src) return JS_EXCEPTION;
  const char *filename = JS_ToCStringLen(c, &name_len, argv[1]);
  if (!filename) { JS_FreeCString(c, src); return JS_EXCEPTION; }
  if (name_len == 0 || name_len > 8192 || memchr(filename, 0, name_len) || len > INT_MAX) {
    JS_FreeCString(c, src); JS_FreeCString(c, filename);
    return JS_ThrowRangeError(c, "invalid classic script source or filename");
  }
  classic_depth++;
  JSValue result = JS_Eval(c, src, len, filename, JS_EVAL_TYPE_GLOBAL);
  JS_FreeCString(c, src); JS_FreeCString(c, filename);
  /* Keep the parser/external classic script's currentScript active until
     cleanup finishes. Nested inline evaluation during author code or a
     job does not start a second checkpoint. Share the outer entry's
     interrupt, job and Wasm fuel counters; never reset them per script. */
  if (argc == 3 && JS_ToBool(c, argv[2]) && c == ctx && classic_depth == 1 && !jobs_active && interrupt_polls != 0) {
    JSValue prior = JS_UNDEFINED;
    int threw = JS_IsException(result);
    if (threw) prior = JS_GetException(c);
    JSContext *failed = NULL;
    enum JobDrain status = drain_pending_jobs(&failed);
    if (status != JOBS_OK) {
      JS_FreeValue(c, prior);
      if (!threw) JS_FreeValue(c, result);
      if (status == JOBS_EXCEPTION && failed == c) result = JS_EXCEPTION;
      else {
        // Do not return another realm's exception object into main JS.
        if (status == JOBS_EXCEPTION && failed) JS_FreeValue(failed, JS_GetException(failed));
        result = JS_ThrowInternalError(c, "%s",
          status == JOBS_LIMIT ? "guest microtask checkpoint limit exceeded" :
          status == JOBS_INTERRUPTED ? "guest microtask execution interrupted" :
          "guest microtask failed");
      }
    } else if (threw) result = JS_Throw(c, prior);
  }
  classic_depth--;
  return result;
}

// Module loader uses QuickJS's native graph, binding, job and namespace
// semantics. Guest functions resolve URLs/import maps and provide source
// from the snapshotable registry or a deliberately registered host resolver.
// No filesystem or network access is implicit.
static JSValue module_hook(JSContext *c, const char *name, int argc, JSValueConst *argv) {
  JSValue global = JS_GetGlobalObject(c);
  JSValue fn = JS_GetPropertyStr(c, global, name);
  JS_FreeValue(c, global);
  if (!JS_IsFunction(c, fn)) {
    JS_FreeValue(c, fn);
    return JS_ThrowReferenceError(c, "module hook unavailable: %s", name);
  }
  JSValue result = JS_Call(c, fn, JS_UNDEFINED, argc, argv);
  JS_FreeValue(c, fn);
  return result;
}

static char *module_normalize(JSContext *c, const char *base, const char *name, void *opaque) {
  JSValue args[2] = { JS_NewString(c, base), JS_NewString(c, name) };
  JSValue v = module_hook(c, "__stasisModuleNormalize", 2, args);
  JS_FreeValue(c, args[0]); JS_FreeValue(c, args[1]);
  if (JS_IsException(v)) return NULL;
  if (!JS_IsString(v)) {
    JS_FreeValue(c, v);
    JS_ThrowTypeError(c, "invalid module URL");
    return NULL;
  }
  const char *str = JS_ToCString(c, v);
  char *out = str ? js_strdup(c, str) : NULL;
  if (str) JS_FreeCString(c, str);
  JS_FreeValue(c, v);
  return out;
}

static JSValue module_meta_resolve(JSContext *c, JSValueConst this_val, int argc,
                                   JSValueConst *argv, int magic, JSValue *data) {
  JSValue spec = argc ? JS_ToString(c, argv[0]) : JS_NewString(c, "undefined");
  if (JS_IsException(spec)) return spec;
  JSValue args[2] = { data[0], spec };
  JSValue out = module_hook(c, "__stasisModuleNormalize", 2, args);
  JS_FreeValue(c, spec);
  return out;
}

// Import attributes are deliberately explicit. Reject unknown attributes
// rather than silently running them as Javascript.
static int module_attribute_type(JSContext *c, JSValueConst attributes) {
  if (JS_IsUndefined(attributes) || JS_IsNull(attributes)) return 0;
  JSPropertyEnum *props = NULL;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(c, &props, &len, attributes, JS_GPN_STRING_MASK) < 0) return -1;
  if (len == 0) { JS_FreePropertyEnum(c, props, len); return 0; }
  int json = 0;
  if (len == 1) {
    const char *key = JS_AtomToCString(c, props[0].atom);
    JSValue val = JS_GetProperty(c, attributes, props[0].atom);
    const char *type = JS_IsString(val) ? JS_ToCString(c, val) : NULL;
    json = key && type && !strcmp(key, "type") && !strcmp(type, "json");
    if (key) JS_FreeCString(c, key);
    if (type) JS_FreeCString(c, type);
    JS_FreeValue(c, val);
  }
  JS_FreePropertyEnum(c, props, len);
  if (json) return 1;
  JS_ThrowTypeError(c, "unsupported module import attributes");
  return -1;
}
static int module_check_attrs(JSContext *c, void *opaque, JSValueConst attributes) {
  return module_attribute_type(c, attributes) < 0 ? -1 : 0;
}
static int json_module_init(JSContext *c, JSModuleDef *m) {
  return JS_SetModuleExport(c, m, "default", JS_GetModulePrivateValue(c, m));
}
/* Raw top-level module source capability. The host table stores its policy
   digest as part of the capability name, and registration does not expose
   that callback on a JavaScript global. The normal loader is unchanged for
   all other URLs, frames and workers. Retain direct UTF-8 guest bytes once
   for stable module source identity; no full JSON/JS string conversion. */
#define RAW_MODULE_PREFIX "__stasisResolveLargeModule_"
#define RAW_MODULE_LIMIT (32 * 1024 * 1024)
#define RAW_MODULE_TOTAL (64 * 1024 * 1024)
#define RAW_MODULE_COUNT 1024
static int raw_module_host_id=-1;
static struct RawModuleSource { char *name, *code; size_t size; } raw_modules[RAW_MODULE_COUNT];
static unsigned raw_module_count;
static size_t raw_module_bytes;

static struct RawModuleSource *raw_module_find(const char *name) {
  for (unsigned i=0;i<raw_module_count;i++)
    if(!strcmp(raw_modules[i].name,name))return &raw_modules[i];
  return NULL;
}
static JSValue raw_module_equals_fn(JSContext *c,JSValueConst self,int argc,JSValueConst *argv) {
  if(c!=ctx||argc!=2||!JS_IsString(argv[0])||!JS_IsString(argv[1]))return JS_FALSE;
  const char *name=JS_ToCString(c,argv[0]);
  if(!name)return JS_EXCEPTION;
  struct RawModuleSource *entry=raw_module_find(name);
  JS_FreeCString(c,name);
  if(!entry)return JS_FALSE;
  size_t size;
  const char *code=JS_ToCStringLen(c,&size,argv[1]);
  if(!code)return JS_EXCEPTION;
  int equals=size==entry->size&&!memcmp(code,entry->code,size);
  JS_FreeCString(c,code);
  return JS_NewBool(c,equals);
}
/* 1 = admitted, 0 = absent, -1 = exception. The same sized cache remains
   owned by the current host call only until the native guest copies it. */
static int raw_module_load(JSContext *c,const char *name,JSValueConst arg,
                           const char **code,size_t *size) {
  struct RawModuleSource *entry=raw_module_find(name);
  if(entry){*code=entry->code;*size=entry->size;return 1;}
  JSValue available=module_hook(c,"__stasisRawModuleCapacity",0,NULL);
  if(JS_IsException(available))return -1;
  int budget=0;
  int ok=JS_ToInt32(c,&budget,available);
  JS_FreeValue(c,available);
  if(ok<0)return -1;
  if(raw_module_count>=RAW_MODULE_COUNT||raw_module_bytes>=RAW_MODULE_TOTAL)
    budget=0;
  if(budget<0)budget=0;
  if(budget>RAW_MODULE_LIMIT)budget=RAW_MODULE_LIMIT;
  if((size_t)budget>RAW_MODULE_TOTAL-raw_module_bytes)
    budget=(int)(RAW_MODULE_TOTAL-raw_module_bytes);
  size_t name_len=strlen(name);
  if(!name_len||name_len>8192)return 0;
  int seq=++call_seq;
  // In the private raw protocol a zero output capacity queries length;
  // out pointer carries the remaining authorized byte budget.
  int need=stasis_host_call(seq,raw_module_host_id,name,(int)name_len,(char *)(uintptr_t)budget,0);
  if(need==-2)return 0;
  if(need<0||need>budget){JS_ThrowRangeError(c,"large-module raw source rejected");return -1;}
  char *buf=malloc((size_t)need+1),*key=NULL;
  if(buf) {
    key=malloc(name_len+1);
    if(key)memcpy(key,name,name_len+1);
  }
  if(!buf||!key) {
    free(buf);free(key);
    stasis_host_call(seq,raw_module_host_id,name,(int)name_len,NULL,-1);
    JS_ThrowOutOfMemory(c);return -1;
  }
  int got;
  if(need==0) {
    got=0;
    stasis_host_call(seq,raw_module_host_id,name,(int)name_len,NULL,-1);
  } else {
    got=stasis_host_call(seq,raw_module_host_id,name,(int)name_len,buf,need);
  }
  if(got!=need){free(buf);free(key);JS_ThrowTypeError(c,"large-module raw source transfer failed");return -1;}
  buf[need]=0;
  JSValue args[2]={JS_DupValue(c,arg),JS_NewInt32(c,need)};
  JSValue reserved=module_hook(c,"__stasisReserveRawModuleSource",2,args);
  JS_FreeValue(c,args[0]);JS_FreeValue(c,args[1]);
  if(JS_IsException(reserved)||!JS_IsBool(reserved)||!JS_ToBool(c,reserved)||
     raw_module_count>=RAW_MODULE_COUNT||raw_module_bytes>RAW_MODULE_TOTAL-(size_t)need||raw_module_find(name)) {
    int thrown=JS_IsException(reserved);
    JS_FreeValue(c,reserved);free(buf);free(key);
    if(!thrown)JS_ThrowRangeError(c,"Module registry capacity exceeded");
    return -1;
  }
  JS_FreeValue(c,reserved);
  entry=&raw_modules[raw_module_count++];
  entry->name=key;entry->code=buf;entry->size=(size_t)need;
  raw_module_bytes+=(size_t)need;
  *code=entry->code;*size=entry->size;return 1;
}
static JSModuleDef *module_loader(JSContext *c, const char *name, void *opaque, JSValueConst attributes) {
  int module_type = module_attribute_type(c, attributes);
  if (module_type < 0) return NULL;
  // Upstream QuickJS's module map distinguishes URL + import attributes.
  // No Stasis internal typed prefix is needed in names or host requests.
  const char *url_name = name;
  JSValue arg = JS_NewString(c, url_name);
  JSValue source=JS_UNDEFINED;
  size_t size=0;
  const char *code=NULL;
  int raw=0;
  if(c==ctx && raw_module_host_id>=0) {
    source=module_hook(c,"__stasisRegisteredModuleSource",1,&arg);
    if(JS_IsException(source)){JS_FreeValue(c,arg);return NULL;}
    if(!JS_IsString(source)) {
      JS_FreeValue(c,source);source=JS_UNDEFINED;
      raw=raw_module_load(c,url_name,arg,&code,&size);
      if(raw<0){JS_FreeValue(c,arg);return NULL;}
    }
  }
  if(!raw) {
    if(!JS_IsString(source)) {
      JS_FreeValue(c,source);
      source=module_hook(c,"__stasisModuleSource",1,&arg);
    }
    if(JS_IsException(source)){JS_FreeValue(c,arg);return NULL;}
    if(!JS_IsString(source)){
      JS_FreeValue(c,source);JS_FreeValue(c,arg);
      JS_ThrowReferenceError(c,"module source unavailable: %s",name);return NULL;
    }
    code=JS_ToCStringLen(c,&size,source);
    if(!code){JS_FreeValue(c,source);JS_FreeValue(c,arg);return NULL;}
  }
  if (module_type == 1) {
    JSValue parsed = JS_ParseJSON(c, code, size, url_name);
    if(!raw)JS_FreeCString(c, code); JS_FreeValue(c, source); JS_FreeValue(c, arg);
    if (JS_IsException(parsed)) return NULL;
    JSModuleDef *json = JS_NewCModule(c, name, json_module_init);
    if (!json || JS_AddModuleExport(c, json, "default") < 0) {
      JS_FreeValue(c, parsed); return NULL;
    }
    JS_SetModulePrivateValue(c, json, parsed);
    return json;
  }
  JSValue val = JS_Eval(c, code, size, name,
    JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
  if(!raw)JS_FreeCString(c, code);
  JS_FreeValue(c, source);
  if (JS_IsException(val)) { JS_FreeValue(c, arg); return NULL; }

  JSModuleDef *m = JS_VALUE_GET_PTR(val);
  JSValue meta = JS_GetImportMeta(c, m);
  JSValue url = module_hook(c, "__stasisModuleMetadataUrl", 1, &arg);
  JSValue resolve = JS_NewCFunctionData(c, module_meta_resolve, 1, 0, 1, &arg);
  JS_FreeValue(c, arg);
  if (JS_IsException(meta) || JS_IsException(url) || JS_IsException(resolve)) {
    JS_FreeValue(c, meta); JS_FreeValue(c, url); JS_FreeValue(c, resolve); JS_FreeValue(c, val);
    return NULL;
  }
  if (JS_SetPropertyStr(c, meta, "url", url) < 0) {
    JS_FreeValue(c, resolve); JS_FreeValue(c, meta); JS_FreeValue(c, val);
    return NULL;
  }
  if (JS_SetPropertyStr(c, meta, "resolve", resolve) < 0) {
    JS_FreeValue(c, meta); JS_FreeValue(c, val);
    return NULL;
  }
  JS_FreeValue(c, meta);
  // The module is kept alive by the runtime's loaded-module list.
  JS_FreeValue(c, val);
  return m;
}

#include "nested.inc"
#include "fonts.inc"
#include "sample_color_raster.inc"
#include "collator.inc"
#include "workers.inc"

__attribute__((export_name("stasis_init")))
int stasis_init(void) {
  if (ctx) return 0;
  rt = JS_NewRuntime();
  if (!rt) return -1;
  if(nested_init_classes(rt)<0||port_init_class(rt)<0)return -1;
  nested_reset_budget();
  JS_SetMaxStackSize(rt, STASIS_JS_STACK_BYTES);
  interrupt_polls = STASIS_INTERRUPT_POLLS;
  JS_SetInterruptHandler(rt, interrupt_handler, NULL);
  ctx = JS_NewContext(rt);
  if (!ctx) return -1;
  JS_SetModuleLoaderFunc2(rt, module_normalize, module_loader, module_check_attrs, NULL);
  JS_SetHostPromiseRejectionTracker(rt, rejection_tracker, NULL);
  JSValue global = JS_GetGlobalObject(ctx);
  JS_SetPropertyStr(ctx, global, "__stasisNow", JS_NewCFunction(ctx, now_fn, "__stasisNow", 0));
  JS_DefinePropertyValueStr(ctx, global, "__stasisNativeRawModuleEquals",
      JS_NewCFunction(ctx, raw_module_equals_fn, "__stasisNativeRawModuleEquals", 2), 0);
  JS_DefinePropertyValueStr(ctx, global, "__stasisNativeCheckpoint",
      JS_NewCFunction(ctx, checkpoint_fn, "__stasisNativeCheckpoint", 0), 0);
  JS_DefinePropertyValueStr(ctx, global, "__stasisEvalClassic",
      JS_NewCFunction(ctx, eval_classic, "__stasisEvalClassic", 2), 0);
  JS_DefinePropertyValueStr(ctx, global, "__stasisTakeUnhandledRejections",
      JS_NewCFunction(ctx, drain_rejections, "__stasisTakeUnhandledRejections", 0), 0);
  install_worker_main_api(ctx, global);
  install_font_api(ctx,global);
  install_collator_api(ctx,global);
  install_sample_color_api(ctx,global);
  install_nested_api(ctx,global);
  JS_FreeValue(ctx, global);
  return ctx ? 0 : -1;
}

__attribute__((export_name("stasis_register_host")))
int stasis_register_host(int id, const char *name, int name_len) {
  char buf[256];
  if (name_len > 255) return -1;
  memcpy(buf, name, name_len); buf[name_len] = 0;
  if (!strncmp(buf,RAW_MODULE_PREFIX,sizeof(RAW_MODULE_PREFIX)-1)) {
    const char *digest=buf+sizeof(RAW_MODULE_PREFIX)-1;
    if(id<0||strlen(digest)!=64||raw_module_host_id>=0)return -1;
    for(unsigned i=0;i<64;i++)if(!((digest[i]>='0'&&digest[i]<='9')||(digest[i]>='a'&&digest[i]<='f')))return -1;
    raw_module_host_id=id;
    return 0;
  }
  if (!strcmp(buf,"__stasisResolveClassicWorkerImport")) {
    if (id<0) return -1;
    worker_classic_import_host_id=id;
    return 0;
  }
  JSValue data = JS_NewInt32(ctx, id);
  JSValue fn = JS_NewCFunctionData(ctx, host_fn, 0, 0, 1, &data);
  JS_FreeValue(ctx, data);
  JSValue global = JS_GetGlobalObject(ctx);
  JS_SetPropertyStr(ctx, global, buf, fn);
  JS_FreeValue(ctx, global);
  return 0;
}

/* JSON-encode exception messages: error text may contain quotes, newlines,
   backslashes, or other characters that would break a hand-built envelope.
   Format only string properties, never arbitrary exception toString. */
static void set_exception_result(JSContext *c) {
  JSValue ex = JS_GetException(c);
  JSValue name = JS_UNDEFINED, msg = JS_UNDEFINED;
  if (JS_IsObject(ex) && interrupt_polls != 0) {
    name = JS_GetPropertyStr(c, ex, "name");
    if (JS_IsException(name)) JS_FreeValue(c, JS_GetException(c));
    msg = JS_GetPropertyStr(c, ex, "message");
    if (JS_IsException(msg)) JS_FreeValue(c, JS_GetException(c));
  }
  const char *n = JS_IsString(name) ? JS_ToCString(c, name) : NULL;
  const char *m = JS_IsString(msg) ? JS_ToCString(c, msg) :
                  JS_IsString(ex) ? JS_ToCString(c, ex) : NULL;
  /* Avoid unbounded error messages; name/message are for host diagnostics. */
  char buf[4096];
  snprintf(buf, sizeof(buf), "%.128s: %.3900s",
           n ? n : "Error", m ? m : interrupt_polls == 0 ? "interrupted" : "guest exception");
  JSValue envelope = JS_NewObjectProto(c, JS_NULL);
  JS_SetPropertyStr(c, envelope, "e", JS_NewString(c, buf));
  JSValue json = JS_JSONStringify(c, envelope, JS_UNDEFINED, JS_UNDEFINED);
  JS_FreeValue(c, envelope);
  if (JS_IsException(json)) {
    JS_FreeValue(c, JS_GetException(c));
    set_result("{\"e\":\"guest error\"}", 19);
  } else {
    const char *encoded = JS_ToCString(c, json);
    if (encoded) { set_result(encoded, strlen(encoded)); JS_FreeCString(c, encoded); }
    else set_result("{\"e\":\"guest error\"}", 19);
    JS_FreeValue(c, json);
  }
  if (n) JS_FreeCString(c, n);
  if (m) JS_FreeCString(c, m);
  JS_FreeValue(c, name); JS_FreeValue(c, msg); JS_FreeValue(c, ex);
}

/* Preserve pending work in the snapshot when a microtask checkpoint is
   bounded. The embedding can resume or discard it explicitly. Do not
   report success after a native job throws. */
/* Only called from the outer microtask checkpoint, between completed
   JS jobs and never from a postMessage cloning transaction or parser's
   nested classic checkpoint. A ready dedicated worker may receive one
   inbox message without dispatching any parent event. Its own Promise
   jobs are drained in per-context FIFO order before another worker task;
   all other realms retain their pending-job order. No queue cap changes. */
static void relieve_job_queue_pressure(void) {
  if(!top_level_pressure_allowance||!top_level_pressure_scan_budget||!job_allowance||!interrupt_polls||worker_active||port_active)return;
  for(unsigned n=0;n<WORKER_COUNT_MAX;n++) {
    unsigned i=(top_level_pressure_cursor+n)%WORKER_COUNT_MAX;
    WorkerState *w=&worker_slots[i];
    if(!w->realm||w->owner!=0||w->frame||w->closed||!w->started||!w->ready||w->inbox.count<96||w->outbox.count>=96)continue;
    top_level_pressure_cursor=(i+1)%WORKER_COUNT_MAX;
    top_level_pressure_allowance--;
    JSContext *child=JS_DupContext(w->realm);
    /* A previous worker-task microtask must finish before a new message.
       Charge each executed job to the ordinary global checkpoint limit. */
    int ready=0;
    while(job_allowance&&interrupt_polls&&!w->closed) {
      int status=JS_ExecutePendingJobForContext(rt,child,&top_level_pressure_scan_budget);
      if(status==0){ready=1;break;}
      if(status==-2)break;
      job_allowance--;
      if(status<0)worker_report_exception(w);
    }
    if(ready&&job_allowance&&interrupt_polls&&!w->closed&&w->inbox.head&&w->outbox.count<96){
      WorkerMessage *m=worker_queue_pop(&w->inbox);
      job_allowance--;
      worker_enter_child(0);
      JSValue result=module_hook(child,"__stasisWorkerDeliver",1,&m->data);
      JS_FreeValue(child,m->data);free(m);
      if(JS_IsException(result))worker_report_exception(w);
      JS_FreeValue(child,result);
      worker_leave_child(0);w->prefer_timer=1;
      /* The worker's own microtask checkpoint is independent of the main
         job queue. A bounded scan failure defers remaining jobs intact. */
      while(job_allowance&&interrupt_polls&&!w->closed) {
        int status=JS_ExecutePendingJobForContext(rt,child,&top_level_pressure_scan_budget);
        if(status==0||status==-2)break;
        job_allowance--;
        if(status<0)worker_report_exception(w);
      }
    }
    JS_FreeContext(child);
    worker_reap_closed();
    return; /* bounded, at most one independent worker task per main job */
  }
}

static enum JobDrain drain_pending_jobs(JSContext **failed_context) {
  if (jobs_active) return JOBS_OK;
  jobs_active = 1;
  enum JobDrain status = JOBS_OK;
  JSContext *c2 = NULL;
  while (job_allowance > 0 && JS_IsJobPending(rt)) {
    worker_reap_closed();
    relieve_job_queue_pressure();
    if (interrupt_polls == 0) { status = JOBS_INTERRUPTED; break; }
    if (!JS_IsJobPending(rt)||!job_allowance) break;
    job_allowance--;
    int r = JS_ExecutePendingJob(rt, &c2);
    if (r == 0) break;
    if (r < 0) {
      WorkerState *worker = worker_for_context(c2);
      if (worker && interrupt_polls != 0) worker_report_exception(worker);
      else { *failed_context = c2 ? c2 : ctx; status = JOBS_EXCEPTION; break; }
    }
    if (interrupt_polls == 0) { status = JOBS_INTERRUPTED; break; }
  }
  worker_reap_closed();
  if (status == JOBS_OK && JS_IsJobPending(rt)) status = JOBS_LIMIT;
  jobs_active = 0;
  return status;
}
static int run_jobs(void) {
  JSContext *failed = NULL;
  enum JobDrain status = drain_pending_jobs(&failed);
  if (status == JOBS_OK) return 0;
  if (status == JOBS_EXCEPTION) set_exception_result(failed ? failed : ctx);
  else if (status == JOBS_INTERRUPTED) {
    const char error[] = "{\"e\":\"guest microtask execution interrupted\"}";
    set_result(error, sizeof(error)-1);
  } else {
    const char error[] = "{\"e\":\"guest microtask checkpoint limit exceeded\"}";
    set_result(error, sizeof(error)-1);
  }
  return -1;
}

static int eval_context(JSContext *c, const char *code, int len) {
  /* Each host call begins with a fresh, bounded execution allowance.
     Recompute the stack top at the outer entry so restored guests never
     rely on an active stack pointer from a prior host. */
  JS_UpdateStackTop(rt);
  interrupt_polls = STASIS_INTERRUPT_POLLS;
  job_allowance = STASIS_JOB_LIMIT;
  outer_checkpoint++;
  nested_reset_budget();
  JSValue v = JS_Eval(c, code, len, "<eval>", JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(v)) {
    set_exception_result(c);
    /* A failed turn returns its error without running arbitrary additional
       guest work. Its queued jobs remain pending for the next checkpoint. */
    return 1;
  }
  top_level_pressure_allowance=c==ctx?STASIS_PRESSURE_JOB_STEPS:0;
  top_level_pressure_scan_budget=c==ctx?STASIS_PRESSURE_JOB_SCAN:0;
  top_level_pressure_cursor=0;
  int jobs_status=run_jobs();
  top_level_pressure_allowance=0;
  top_level_pressure_scan_budget=0;
  if (jobs_status < 0) {
    JS_FreeValue(c, v);
    return 1;
  }
  if (JS_IsUndefined(v)) { set_result("{\"u\":1}", 7); JS_FreeValue(c, v); return result_buf ? 0 : 1; }
  JSValue wrap = JS_NewObjectProto(c, JS_NULL);
  JS_SetPropertyStr(c, wrap, "v", JS_DupValue(c, v));
  JSValue json = JS_JSONStringify(c, wrap, JS_UNDEFINED, JS_UNDEFINED);
  JS_FreeValue(c, wrap);
  if (JS_IsException(json)) {
    if (interrupt_polls == 0) {
      set_exception_result(c);
      JS_FreeValue(c, v);
      return 1;
    }
    JSValue ex = JS_GetException(c); JS_FreeValue(c, ex);
    set_result("{\"u\":1}", 7);
  } else {
    const char *s = JS_ToCString(c, json);
    set_result(s ? s : "{\"u\":1}", s ? (int)strlen(s) : 7);
    if (s) JS_FreeCString(c, s);
  }
  JS_FreeValue(c, json);
  JS_FreeValue(c, v);
  return result_buf ? 0 : 1;
}

__attribute__((export_name("stasis_eval")))
int stasis_eval(const char *code, int len) { return eval_context(ctx,code,len); }

/* Trusted embedder-only raw response completion. The host has verified the
   leased operation, exact resource digest/size, and response policy before
   copying bytes into a guest malloc allocation. Adopt its allocation as an
   ordinary guest ArrayBuffer. Ownership is transferred on every return. */
static void raw_response_free(JSRuntime *runtime, void *opaque, void *ptr) {
    (void)runtime;(void)opaque;free(ptr);
}
__attribute__((export_name("stasis_network_raw_complete")))
int stasis_network_raw_complete(const char *meta,int meta_len,uint8_t *body,int len) {
    if(!ctx||!meta||meta_len<=0||meta_len>262144||!body||len<=4*1024*1024||len>32*1024*1024){
        free(body);const char e[]="{\"e\":\"invalid raw network input\"}";set_result(e,sizeof(e)-1);return 1;
    }
    JS_UpdateStackTop(rt);
    interrupt_polls=STASIS_INTERRUPT_POLLS;
    job_allowance=STASIS_JOB_LIMIT;
    outer_checkpoint++;
    nested_reset_budget();
    JSValue m=JS_ParseJSON(ctx,meta,meta_len,"<stasis-raw-network>");
    if(JS_IsException(m)){free(body);set_exception_result(ctx);return 1;}
    JSValue b=JS_NewArrayBuffer(ctx,body,len,raw_response_free,NULL,0);
    if(JS_IsException(b)){free(body);JS_FreeValue(ctx,m);set_exception_result(ctx);return 1;}
    JSValue g=JS_GetGlobalObject(ctx),f=JS_GetPropertyStr(ctx,g,"__stasisNetworkCompleteRaw");
    JSValue argv[2]={m,b};
    JSValue v=JS_Call(ctx,f,g,2,argv);
    JS_FreeValue(ctx,f);JS_FreeValue(ctx,g);JS_FreeValue(ctx,m);JS_FreeValue(ctx,b);
    if(JS_IsException(v)){set_exception_result(ctx);return 1;}
    int success=JS_ToBool(ctx,v);JS_FreeValue(ctx,v);
    if(success<0){set_exception_result(ctx);return 1;}
    top_level_pressure_allowance=STASIS_PRESSURE_JOB_STEPS;
    top_level_pressure_scan_budget=STASIS_PRESSURE_JOB_SCAN;
    top_level_pressure_cursor=0;
    int status=run_jobs();
    top_level_pressure_allowance=0;top_level_pressure_scan_budget=0;top_level_pressure_cursor=0;
    if(status<0)return 1;
    if(success)set_result("{\"v\":true}",10);else set_result("{\"v\":false}",11);
    return result_buf?0:1;
}


/* Trusted embedder-only queue pressure. It reports no messages, realm IDs
   or data, and never runs JS. The host may schedule additional bounded
   eval checkpoints to service pending queues before new main-page work.
   Existing message/byte/realm quotas remain unchanged. */
__attribute__((export_name("stasis_worker_pressure")))
int stasis_worker_pressure(void) {
    unsigned pressure=0;
    for(unsigned i=0;i<WORKER_COUNT_MAX;i++){
        WorkerState *w=&worker_slots[i];
        if(!w->id)continue;
        if(w->inbox.count>pressure)pressure=w->inbox.count;
        if(w->outbox.count>pressure)pressure=w->outbox.count;
    }
    return (int)pressure;
}

/* Trusted embedding entry only. No page or frame JS receives this function.
   Restrict context IDs to actual live frames, not dedicated workers. */
__attribute__((export_name("stasis_eval_frame")))
int stasis_eval_frame(uint32_t id, const char *code, int len) {
    WorkerState *w=worker_find(id);
    if(!w||!w->realm||!w->frame||w->closed||!w->started||worker_active) {
        const char msg[]="{\"e\":\"iframe context is unavailable\"}";
        set_result(msg,sizeof(msg)-1);return 1;
    }
    JSContext *child=JS_DupContext(w->realm);
    int status=eval_context(child,code,len);
    JS_FreeContext(child);
    return status;
}

__attribute__((export_name("stasis_result_ptr"))) int stasis_result_ptr(void) { return (int)(size_t)(result_buf ? result_buf : result_oom); }
__attribute__((export_name("stasis_result_len"))) int stasis_result_len(void) { return result_len; }
__attribute__((export_name("stasis_alloc"))) int stasis_alloc(int len) { return (int)(size_t)malloc(len); }
__attribute__((export_name("stasis_free"))) void stasis_free(int ptr) { free((void*)(size_t)ptr); }
