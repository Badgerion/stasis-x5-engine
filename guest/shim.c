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
  int id = JS_ToInt32(c, &id, data[0]), idv = id;
  JSValue arr = JS_NewArray(c);
  for (int i = 0; i < argc; i++) JS_SetPropertyUint32(c, arr, i, JS_DupValue(c, argv[i]));
  JSValue json = JS_JSONStringify(c, arr, JS_UNDEFINED, JS_UNDEFINED);
  JS_FreeValue(c, arr);
  const char *args = JS_ToCString(c, json);
  int args_len = args ? (int)strlen(args) : 2;
  int seq = ++call_seq;
  int need = stasis_host_call(seq, idv, args ? args : "[]", args_len, NULL, 0);
  char *out = malloc(need + 1);
  int got = stasis_host_call(seq, idv, args ? args : "[]", args_len, out, need + 1);
  if (args) JS_FreeCString(c, args);
  JS_FreeValue(c, json);
  if (got < 0) { free(out); return JS_ThrowTypeError(c, "host function error"); }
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

__attribute__((export_name("stasis_init")))
int stasis_init(void) {
  if (ctx) return 0;
  rt = JS_NewRuntime();
  ctx = JS_NewContext(rt);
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
