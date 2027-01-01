/* ICU4X static bridge: no host authority or pointers exposed to guest JS. */
extern int32_t stasis_icu_compare(const uint8_t *,size_t,uint32_t,const uint8_t *,size_t,const uint8_t *,size_t);
static JSValue collator_compare_fn(JSContext *c, JSValueConst self, int argc, JSValueConst *argv) {
    if(argc!=4)return JS_ThrowTypeError(c,"Collator bridge requires four arguments");
    int32_t flags;
    if(JS_ToInt32(c,&flags,argv[1])<0)return JS_EXCEPTION;
    size_t ln,an,bn;
    const char *l=JS_ToCStringLen2(c,&ln,argv[0],1);
    if(!l)return JS_EXCEPTION;
    const char *a=JS_ToCStringLen2(c,&an,argv[2],1);
    if(!a){JS_FreeCString(c,l);return JS_EXCEPTION;}
    const char *b=JS_ToCStringLen2(c,&bn,argv[3],1);
    if(!b){JS_FreeCString(c,a);JS_FreeCString(c,l);return JS_EXCEPTION;}
    int32_t result=stasis_icu_compare((const uint8_t *)l,ln,(uint32_t)flags,(const uint8_t *)a,an,(const uint8_t *)b,bn);
    JS_FreeCString(c,b);JS_FreeCString(c,a);JS_FreeCString(c,l);
    if(result==2)return JS_ThrowRangeError(c,"Intl collation input or locale exceeds supported bounds");
    return JS_NewInt32(c,result);
}
static void install_collator_api(JSContext *c, JSValueConst g) {
    JS_DefinePropertyValueStr(c,g,"__stasisNativeCollator",JS_NewCFunction(c,collator_compare_fn,"__stasisNativeCollator",4),JS_PROP_CONFIGURABLE);
}
