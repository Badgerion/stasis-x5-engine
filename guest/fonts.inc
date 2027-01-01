/* Synchronous guest-owned portable WOFF2 instance extraction. No host import.
   JS receives only bounded data, never a Rust pointer or foreign realm object. */
extern uint8_t *stasis_font_instance(const uint8_t *,size_t,uint32_t,size_t *);
extern void stasis_font_instance_free(uint8_t *,size_t);
static JSValue native_font_instance(JSContext *c,JSValueConst t,int argc,JSValueConst *argv)
{
    (void)t;
    if(argc!=2)return JS_ThrowTypeError(c,"font instance expects bytes and weight");
    size_t len=0;uint32_t weight=0;
    if(!JS_IsNumber(argv[1])||JS_ToUint32(c,&weight,argv[1])<0||weight<100||weight>900||weight%100)return JS_ThrowTypeError(c,"font weight outside bounds");
    uint8_t *input=JS_GetArrayBuffer(c,&len,argv[0]);if(!input)return JS_EXCEPTION;
    if(len>1024u*1024u)return JS_ThrowRangeError(c,"font input cap");
    size_t out_len=0;uint8_t *out=stasis_font_instance(input,len,weight,&out_len);
    if(!out)return JS_ThrowTypeError(c,"Portable WOFF2 instance rejected: %s",sn_error());
    if(out_len>4u*1024u*1024u){stasis_font_instance_free(out,out_len);return JS_ThrowRangeError(c,"font output cap");}
    /* QuickJS requires a terminator at out[out_len]; Rust owns that
       extra byte and the free function receives the logical JSON length. */
    if(out[out_len]!=0){stasis_font_instance_free(out,out_len);return JS_ThrowTypeError(c,"font JSON buffer missing terminator");}
    JSValue v=JS_ParseJSON(c,(const char *)out,out_len,"<stasis-font-instance>");
    stasis_font_instance_free(out,out_len);return v;
}
static void install_font_api(JSContext *c,JSValue global)
{
    JS_DefinePropertyValueStr(c,global,"__stasisNativeFontInstance",
        JS_NewCFunction(c,native_font_instance,"__stasisNativeFontInstance",2),JS_PROP_CONFIGURABLE);
}
