/* Bounded affine sample×color raster kernel. No Wasm host callback or shader
 * code is run here. The trusted JS structural shader matcher supplies actual
 * post-vertex geometry and exact sampler-index branches; unsupported matches
 * stay on the existing JS shader executor. All writes are staged until a
 * fully successful draw, including validation and original work accounting. */
#include <math.h>
#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#define SC_SIDE 2048
#define SC_PIXELS (1024u*1024u)
#define SC_TEXTURE_BYTES (8u*1024u*1024u)
#define SC_MAX_TEX 32u
#define SC_MAX_VERTICES 16384u
#define SC_MAX_WORK (16u*1024u*1024u)
#define SC_MAX_THRESHOLDS 15u
#define SC_META_FIXED 20u
#define SC_META_MAX (SC_META_FIXED+SC_MAX_THRESHOLDS+SC_MAX_THRESHOLDS+1+6*SC_MAX_TEX)
#define SC_VERTEX_STRIDE 10u

typedef struct { const uint8_t *data; size_t len; } SCRawTexture;
typedef struct { const uint8_t *data; int w,h,filter,wrap_s,wrap_t; } SCTexture;
typedef struct { double x,y,z,u,v,r,g,b,a,id; } SCVertex;
_Static_assert(sizeof(SCVertex)==SC_VERTEX_STRIDE*sizeof(double),"unexpected vertex layout");
static int sc_int(double v,int min,int max,int *out) {
    if(!isfinite(v)||v<min||v>max||floor(v)!=v)return 0;
    *out=(int)v;return 1;
}
static double sc_min(double a,double b){return a<b?a:b;}
static double sc_max(double a,double b){return a>b?a:b;}
static double sc_clamp01(double v){return sc_max(0,sc_min(1,v));}
static int sc_overlap(const uint8_t *a,size_t al,const uint8_t *b,size_t bl){
    uintptr_t x=(uintptr_t)a,y=(uintptr_t)b;
    return al&&bl&&(x<=y?y-x<al:x-y<bl);
}
static int sc_wrap(double i,int n,int mode){
    if(mode==0)return (int)sc_max(0,sc_min(n-1,i));
    /* JS % has the sign of the dividend. Its double modulo correction is
       deliberately retained for negative coordinates and mirrored wrap. */
    double period=mode==1?n:2*n;
    double m=fmod(fmod(i,period)+period,period);
    if(!isfinite(m)||m<0||m>=period)return -1;
    return mode==1||m<n?(int)m:2*n-1-(int)m;
}
static int sc_sample(const SCTexture *t,double u,double v,double out[4]){
#ifdef __clang__
#pragma clang fp contract(off)
#endif
    if(!isfinite(u)||!isfinite(v))return 0;
    const int w=t->w,h=t->h;const uint8_t *data=t->data;
    if(t->filter==0){
        double x=floor(u*w),y=floor(v*h);if(!isfinite(x)||!isfinite(y))return 0;
        int s=sc_wrap(x,w,t->wrap_s),r=sc_wrap(y,h,t->wrap_t);if(s<0||r<0)return 0;
        size_t i=4*((size_t)r*w+s);for(int j=0;j<4;j++)out[j]=data[i+j]/255.0;
        return 1;
    }
    double x=u*w-.5,y=v*h-.5;if(!isfinite(x)||!isfinite(y))return 0;
    double x0=floor(x),y0=floor(y),fx=x-x0,fy=y-y0,wx=1-fx,wy=1-fy;
    int l=sc_wrap(x0,w,t->wrap_s),r=sc_wrap(x0+1,w,t->wrap_s),b=sc_wrap(y0,h,t->wrap_t),c=sc_wrap(y0+1,h,t->wrap_t);
    if(l<0||r<0||b<0||c<0)return 0;
    size_t ia=4*((size_t)b*w+l),ib=4*((size_t)b*w+r),ic=4*((size_t)c*w+l),id=4*((size_t)c*w+r);
    for(int i=0;i<4;i++)out[i]=(data[ia+i]/255.0*wx+data[ib+i]/255.0*fx)*wy+(data[ic+i]/255.0*wx+data[id+i]/255.0*fx)*fy;
    return 1;
}
static double sc_factor(int k,int i,const double src[4],const double dst[4]){
    switch(k){case 0:return 0;case 1:return 1;case 2:return src[3];case 3:return 1-src[3];case 4:return dst[3];case 5:return 1-dst[3];case 6:return src[i];case 7:return 1-src[i];case 8:return dst[i];case 9:return 1-dst[i];default:return 0;}
}
static uint8_t sc_byte(double v){
    /* JS Math.round on nonnegative numbers; comparing the fractional part
       avoids incorrectly rounding a value just below a half using x+.5. */
    const double n=sc_clamp01(v)*255.0,lo=floor(n);
    return (uint8_t)(lo+(n-lo>=.5));
}
static double sc_edge(const SCVertex *a,const SCVertex *b,double x,double y){
#ifdef __clang__
#pragma clang fp contract(off)
#endif
 return (x-a->x)*(b->y-a->y)-(y-a->y)*(b->x-a->x);
}
static int sc_owns_edge(const SCVertex *a,const SCVertex *b,double area){
    if(area>0){const SCVertex *t=a;a=b;b=t;}
    double dx=b->x-a->x,dy=b->y-a->y;return dy>0||(dy==0&&dx<0);
}
static double sc_mix(double a,double b,double c,double wa,double wb,double wc){
#ifdef __clang__
#pragma clang fp contract(off)
#endif
 return a*wa+b*wb+c*wc;
}

/* Metadata ABI (all f64 little-endian ArrayBuffer): W,H, viewport[4],
 * scissor[4], opaque, colorMask bits, blend[4] (-1 all disabled), comparison
 * inclusive, threshold count, texture count, remaining executor work;
 * thresholds, selected sampler slots (count+1), descriptors (w,h,filter,
 * wrapS,wrapT,byteOffset). Vertex stride x,y,z,u,v,r,g,b,a,id. */
static int stasis_sample_color_kernel(const uint8_t *meta,size_t meta_len,uint8_t *target,size_t target_len,
                                      const uint8_t *vertices,size_t vertex_len,const SCRawTexture *raw,size_t raw_count){
#ifdef __clang__
#pragma clang fp contract(off)
#endif
    double m[SC_META_MAX];
    if(!meta||!target||!vertices||!raw||meta_len%sizeof(double)||meta_len<SC_META_FIXED*sizeof(double)||meta_len>sizeof(m)||
       !vertex_len||vertex_len%(3*sizeof(SCVertex))||vertex_len/sizeof(SCVertex)>SC_MAX_VERTICES||raw_count>SC_MAX_TEX)return 0;
    memcpy(m,meta,meta_len);
    int W,H,vp[4],sc[4],opaque,mask,blend[4],inclusive,nt,ntex,remaining;
    if(!sc_int(m[0],1,SC_SIDE,&W)||!sc_int(m[1],1,SC_SIDE,&H)||(size_t)W*H>SC_PIXELS||target_len!=(size_t)W*H*4)return 0;
    for(int i=0;i<4;i++)if(!sc_int(m[2+i],i<2?-SC_SIDE:0,SC_SIDE,&vp[i])||!sc_int(m[6+i],i<2?-SC_SIDE:0,SC_SIDE,&sc[i]))return 0;
    if(!sc_int(m[10],0,1,&opaque)||!sc_int(m[11],0,15,&mask)||!sc_int(m[16],0,1,&inclusive)||
       !sc_int(m[17],1,SC_MAX_THRESHOLDS,&nt)||!sc_int(m[18],1,SC_MAX_TEX,&ntex)||!sc_int(m[19],0,SC_MAX_WORK,&remaining)||
       raw_count!=(size_t)ntex||meta_len!=(SC_META_FIXED+2*(size_t)nt+1+6*(size_t)ntex)*sizeof(double))return 0;
    const int no_blend=m[12]==-1;
    for(int i=0;i<4;i++)if(!sc_int(m[12+i],no_blend?-1:0,no_blend?-1:9,&blend[i]))return 0;
    if(sc_overlap(target,target_len,meta,meta_len)||sc_overlap(target,target_len,vertices,vertex_len))return 0;
    const double *threshold=m+SC_META_FIXED;int selected[SC_MAX_THRESHOLDS+1];
    for(int i=0;i<nt;i++)if(!isfinite(threshold[i])||(i&&threshold[i]<=threshold[i-1]))return 0;
    for(int i=0;i<=nt;i++)if(!sc_int(m[SC_META_FIXED+nt+i],0,ntex-1,&selected[i]))return 0;
    const double *desc=m+SC_META_FIXED+2*nt+1;SCTexture tex[SC_MAX_TEX];size_t total=0;
    for(int i=0;i<ntex;i++){
        SCTexture *t=&tex[i];int offset;const double *d=desc+6*i;
        if(!sc_int(d[0],1,SC_SIDE,&t->w)||!sc_int(d[1],1,SC_SIDE,&t->h)||!sc_int(d[2],0,1,&t->filter)||
           !sc_int(d[3],0,2,&t->wrap_s)||!sc_int(d[4],0,2,&t->wrap_t)||!sc_int(d[5],0,SC_TEXTURE_BYTES,&offset))return 0;
        size_t len=(size_t)t->w*t->h*4;
        if(len>SC_TEXTURE_BYTES-total||!raw[i].data||(size_t)offset>raw[i].len||len>raw[i].len-offset||raw[i].len>SC_TEXTURE_BYTES)return 0;
        t->data=raw[i].data+offset;total+=len;
        if(sc_overlap(target,target_len,t->data,len))return 0;
    }
    const size_t count=vertex_len/sizeof(SCVertex);
    SCVertex *points=malloc(vertex_len);uint8_t *next=malloc(target_len);
    if(!points||!next){free(points);free(next);return 0;}
    memcpy(points,vertices,vertex_len);memcpy(next,target,target_len);
    int success=0;size_t raster=0;
    /* Restrict native interpolation to finite, safely bounded doubles. Any
       valid but unusual stage draw not matched here remains on JS path. */
    for(size_t i=0;i<count;i++){
        const SCVertex *p=&points[i];double vals[]={p->x,p->y,p->z,p->u,p->v,p->r,p->g,p->b,p->a,p->id};
        for(int j=0;j<10;j++)if(!isfinite(vals[j])||fabs(vals[j])>(j<2?32768.0:1.0e12))goto done;
        if(p->z<0||p->z>1)goto done;
    }
    for(size_t i=0;i<count;i+=3){
        const SCVertex *a=&points[i],*b=&points[i+1],*c=&points[i+2];
        double area=sc_edge(a,b,c->x,c->y);if(area==0)continue;if(!isfinite(area))goto done;
        int lo_x=(int)sc_max(sc_max(sc_max(0,vp[0]),sc[0]),floor(sc_min(sc_min(a->x,b->x),c->x)));
        int hi_x=(int)sc_min(sc_min(sc_min(W,vp[0]+vp[2]),sc[0]+sc[2]),ceil(sc_max(sc_max(a->x,b->x),c->x)));
        int lo_y=(int)sc_max(sc_max(sc_max(0,vp[1]),sc[1]),floor(sc_min(sc_min(a->y,b->y),c->y)));
        int hi_y=(int)sc_min(sc_min(sc_min(H,vp[1]+vp[3]),sc[1]+sc[3]),ceil(sc_max(sc_max(a->y,b->y),c->y)));
        if(lo_x>=hi_x||lo_y>=hi_y)continue;
        raster+=(size_t)(hi_x-lo_x)*(hi_y-lo_y);if(raster>SC_PIXELS*4u)goto done;
        double abx=b->x-a->x,aby=b->y-a->y,bcx=c->x-b->x,bcy=c->y-b->y,cax=a->x-c->x,cay=a->y-c->y;
        int ea=sc_owns_edge(b,c,area),eb=sc_owns_edge(c,a,area),ec=sc_owns_edge(a,b,area);
        for(int y=lo_y;y<hi_y;y++){
            double py=y+.5,ay=(py-b->y)*bcx,by=(py-c->y)*cax,cy=(py-a->y)*abx;
            for(int x=lo_x;x<hi_x;x++){
                if(remaining<=0)goto done;remaining--;
                double px=x+.5,wa=((px-b->x)*bcy-ay)/area,wb=((px-c->x)*cay-by)/area,wc=((px-a->x)*aby-cy)/area;
                if(!isfinite(wa)||!isfinite(wb)||!isfinite(wc))goto done;
                if(wa<-1e-12||wb<-1e-12||wc<-1e-12||(fabs(wa)<=1e-12&&!ea)||(fabs(wb)<=1e-12&&!eb)||(fabs(wc)<=1e-12&&!ec))continue;
                double scalar=sc_mix(a->id,b->id,c->id,wa,wb,wc);if(!isfinite(scalar))goto done;
                int lo=0,hi=nt;while(lo<hi){int mid=(lo+hi)>>1;int yes=inclusive?scalar<=threshold[mid]:scalar<threshold[mid];if(yes)hi=mid;else lo=mid+1;}
                /* Exact original AST costs: indexed texture sample 4,
                   final local sample×varying color 3, each condition 3. */
                int work=7+3*(lo<nt?lo+1:nt);if(remaining<work)goto done;remaining-=work;
                double u=sc_mix(a->u,b->u,c->u,wa,wb,wc),v=sc_mix(a->v,b->v,c->v,wa,wb,wc),color[4];
                if(!sc_sample(&tex[selected[lo]],u,v,color))goto done;
                color[0]*=sc_mix(a->r,b->r,c->r,wa,wb,wc);color[1]*=sc_mix(a->g,b->g,c->g,wa,wb,wc);
                color[2]*=sc_mix(a->b,b->b,c->b,wa,wb,wc);color[3]*=sc_mix(a->a,b->a,c->a,wa,wb,wc);
                for(int j=0;j<4;j++)if(!isfinite(color[j]))goto done;
                size_t idx=4*((size_t)y*W+x);
                if(!no_blend){double src[4],dst[4];for(int j=0;j<4;j++){src[j]=sc_clamp01(color[j]);dst[j]=next[idx+j]/255.0;}
                    for(int j=0;j<4;j++)color[j]=src[j]*sc_factor(blend[j==3?2:0],j,src,dst)+dst[j]*sc_factor(blend[j==3?3:1],j,src,dst);}
                for(int j=0;j<4;j++)if(mask&(1<<j))next[idx+j]=sc_byte(color[j]);if(opaque)next[idx+3]=255;
            }
        }
    }
    memcpy(target,next,target_len);success=1;
done:
    free(next);free(points);return success;
}

#ifndef STASIS_RASTER_STANDALONE
static JSClassID sc_arraybuffer_class;
/* Collect any array properties before obtaining raw buffer pointers: a
 * direct malformed caller could supply a getter/proxy that detaches a
 * buffer. No JavaScript code runs while pointers are in use. JSValue refs
 * stay live until the synchronous native function has returned its data. */
static JSValue native_sample_color(JSContext *c,JSValueConst t,int argc,JSValueConst *argv){
    (void)t;if(argc!=4)return JS_FALSE;
    int array=JS_IsArray(c,argv[3]);if(array<0)return JS_EXCEPTION;if(!array)return JS_FALSE;
    JSValue lv=JS_GetPropertyStr(c,argv[3],"length");if(JS_IsException(lv))return lv;
    int ntex=0;double length=0;
    if(!JS_IsNumber(lv)||JS_ToFloat64(c,&length,lv)<0||!sc_int(length,1,SC_MAX_TEX,&ntex)){JS_FreeValue(c,lv);return JS_FALSE;}
    JS_FreeValue(c,lv);
    JSValue refs[SC_MAX_TEX];int count=0;JSValue ret=JS_FALSE;
    for(;count<ntex;count++){refs[count]=JS_GetPropertyUint32(c,argv[3],count);if(JS_IsException(refs[count])){ret=JS_EXCEPTION;goto cleanup;}}
    if(JS_GetClassID(argv[0])!=sc_arraybuffer_class||JS_GetClassID(argv[1])!=sc_arraybuffer_class||JS_GetClassID(argv[2])!=sc_arraybuffer_class)goto cleanup;
    for(int i=0;i<ntex;i++)if(JS_GetClassID(refs[i])!=sc_arraybuffer_class)goto cleanup;
    size_t ml=0,tl=0,vl=0;uint8_t *meta=JS_GetArrayBuffer(c,&ml,argv[0]);if(!meta){ret=JS_HasException(c)?JS_EXCEPTION:JS_FALSE;goto cleanup;}
    uint8_t *target=JS_GetArrayBuffer(c,&tl,argv[1]);if(!target){ret=JS_HasException(c)?JS_EXCEPTION:JS_FALSE;goto cleanup;}
    uint8_t *verts=JS_GetArrayBuffer(c,&vl,argv[2]);if(!verts){ret=JS_HasException(c)?JS_EXCEPTION:JS_FALSE;goto cleanup;}
    SCRawTexture textures[SC_MAX_TEX];for(int i=0;i<ntex;i++){textures[i].len=0;textures[i].data=JS_GetArrayBuffer(c,&textures[i].len,refs[i]);if(!textures[i].data){ret=JS_HasException(c)?JS_EXCEPTION:JS_FALSE;goto cleanup;}}
    ret=JS_NewBool(c,stasis_sample_color_kernel(meta,ml,target,tl,verts,vl,textures,ntex));
cleanup:
    for(int i=0;i<count;i++)JS_FreeValue(c,refs[i]);return ret;
}
static void install_sample_color_api(JSContext *c,JSValue global){
    if(!sc_arraybuffer_class){JSValue sample=JS_NewArrayBufferCopy(c,(const uint8_t *)"",0);if(JS_IsException(sample))return;sc_arraybuffer_class=JS_GetClassID(sample);JS_FreeValue(c,sample);}
    JS_DefinePropertyValueStr(c,global,"__stasisNativeWebGLSampleColor",JS_NewCFunction(c,native_sample_color,"__stasisNativeWebGLSampleColor",4),JS_PROP_CONFIGURABLE);
}
#endif
