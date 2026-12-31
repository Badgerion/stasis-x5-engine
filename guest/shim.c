#include <stdlib.h>
#include <string.h>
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

static void set_result(const char *s, int len) {
  free(result_buf);
  result_buf = malloc(len + 1);
  memcpy(result_buf, s, len);
  result_buf[len] = 0;
  result_len = len;
}

static JSValue host_fn(JSContext *c, JSValueConst this_val, int argc, JSValueConst *argv, int magic, JSValue *data) {
  int idv;
  if (JS_ToInt32(c, &idv, data[0]) < 0) return JS_EXCEPTION;
  JSValue arr = JS_NewArray(c);
  for (int i = 0; i < argc; i++) JS_SetPropertyUint32(c, arr, i, JS_DupValue(c, argv[i]));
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

static JSValue now_fn(JSContext *c, JSValueConst t, int argc, JSValueConst *argv) {
  return JS_NewFloat64(c, stasis_now());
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
static JSModuleDef *module_loader(JSContext *c, const char *name, void *opaque, JSValueConst attributes) {
  int module_type = module_attribute_type(c, attributes);
  if (module_type < 0) return NULL;
  // Native cache keys carry an internal prefix for typed JSON imports,
  // while the host resolver always receives the original absolute URL.
  const char *url_name = name;
  if (module_type == 1 && !strncmp(name, "\001json:", 6)) url_name += 6;
  JSValue arg = JS_NewString(c, url_name);
  JSValue source = module_hook(c, "__stasisModuleSource", 1, &arg);
  if (JS_IsException(source)) { JS_FreeValue(c, arg); return NULL; }
  if (!JS_IsString(source)) {
    JS_FreeValue(c, source); JS_FreeValue(c, arg);
    JS_ThrowReferenceError(c, "module source unavailable: %s", name);
    return NULL;
  }
  size_t size;
  const char *code = JS_ToCStringLen(c, &size, source);
  if (!code) { JS_FreeValue(c, source); JS_FreeValue(c, arg); return NULL; }
  if (module_type == 1) {
    JSValue parsed = JS_ParseJSON(c, code, size, url_name);
    JS_FreeCString(c, code); JS_FreeValue(c, source); JS_FreeValue(c, arg);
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
  JS_FreeCString(c, code);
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

__attribute__((export_name("stasis_init")))
int stasis_init(void) {
  if (ctx) return 0;
  rt = JS_NewRuntime();
  ctx = JS_NewContext(rt);
  if (!ctx) return -1;
  JS_SetModuleLoaderFunc2(rt, module_normalize, module_loader, module_check_attrs, NULL);
  JSValue global = JS_GetGlobalObject(ctx);
  JS_SetPropertyStr(ctx, global, "__stasisNow", JS_NewCFunction(ctx, now_fn, "__stasisNow", 0));
  JS_FreeValue(ctx, global);
  return ctx ? 0 : -1;
}

__attribute__((export_name("stasis_register_host")))
int stasis_register_host(int id, const char *name, int name_len) {
  char buf[256];
  if (name_len > 255) return -1;
  memcpy(buf, name, name_len); buf[name_len] = 0;
  JSValue data = JS_NewInt32(ctx, id);
  JSValue fn = JS_NewCFunctionData(ctx, host_fn, 0, 0, 1, &data);
  JS_FreeValue(ctx, data);
  JSValue global = JS_GetGlobalObject(ctx);
  JS_SetPropertyStr(ctx, global, buf, fn);
  JS_FreeValue(ctx, global);
  return 0;
}

static int run_jobs(void) {
  JSContext *c2;
  int r;
  while ((r = JS_ExecutePendingJob(rt, &c2)) > 0) {}
  return r;
}

__attribute__((export_name("stasis_eval")))
int stasis_eval(const char *code, int len) {
  JSValue v = JS_Eval(ctx, code, len, "<eval>", JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(v)) {
    JSValue ex = JS_GetException(ctx);
    JSValue name = JS_GetPropertyStr(ctx, ex, "name");
    JSValue msg = JS_GetPropertyStr(ctx, ex, "message");
    const char *n = JS_ToCString(ctx, name);
    const char *m = JS_ToCString(ctx, msg);
    char buf[4096];
    int bl = snprintf(buf, sizeof(buf), "{\"e\":\"%s: %s\"}", n ? n : "Error", m ? m : "");
    // Escape risk accepted for error path; host parses leniently.
    set_result(buf, bl < (int)sizeof(buf) ? bl : (int)sizeof(buf) - 1);
    if (n) JS_FreeCString(ctx, n);
    if (m) JS_FreeCString(ctx, m);
    JS_FreeValue(ctx, name); JS_FreeValue(ctx, msg); JS_FreeValue(ctx, ex);
    run_jobs();
    return 1;
  }
  run_jobs();
  if (JS_IsUndefined(v)) { set_result("{\"u\":1}", 7); JS_FreeValue(ctx, v); return 0; }
  JSValue wrap = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, wrap, "v", JS_DupValue(ctx, v));
  JSValue json = JS_JSONStringify(ctx, wrap, JS_UNDEFINED, JS_UNDEFINED);
  JS_FreeValue(ctx, wrap);
  if (JS_IsException(json)) {
    JSValue ex = JS_GetException(ctx); JS_FreeValue(ctx, ex);
    set_result("{\"u\":1}", 7);
  } else {
    const char *s = JS_ToCString(ctx, json);
    set_result(s ? s : "{\"u\":1}", s ? (int)strlen(s) : 7);
    if (s) JS_FreeCString(ctx, s);
  }
  JS_FreeValue(ctx, json);
  JS_FreeValue(ctx, v);
  return 0;
}

__attribute__((export_name("stasis_result_ptr"))) int stasis_result_ptr(void) { return (int)(size_t)result_buf; }
__attribute__((export_name("stasis_result_len"))) int stasis_result_len(void) { return result_len; }
__attribute__((export_name("stasis_alloc"))) int stasis_alloc(int len) { return (int)(size_t)malloc(len); }
__attribute__((export_name("stasis_free"))) void stasis_free(int ptr) { free((void*)(size_t)ptr); }
