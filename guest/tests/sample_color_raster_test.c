/* Standalone native inner-kernel safety checks. Actual end-to-end shader
 * and application differentials use the package's opt-in JS matcher. */
#include <assert.h>
#include <stdio.h>
#define STASIS_RASTER_STANDALONE 1
#include "../sample_color_raster.inc"
static SCVertex v(double x,double y,double u,double vv,double id){return(SCVertex){x,y,.5,u,vv,1,1,1,1,id};}
static void setup(double meta[35],SCVertex vertices[6],uint8_t target[64],SCRawTexture tex[2]){
    static const uint8_t first[4]={17,63,191,255},second[4]={220,125,18,128};
    double values[]={4,4,0,0,4,4,0,0,4,4,0,15,-1,-1,-1,-1,0,1,2,10000,.5,0,1,1,1,0,0,0,0,1,1,1,0,0,0};
    assert(sizeof(values)==35*sizeof(double));memcpy(meta,values,sizeof(values));memset(target,0,64);
    vertices[0]=v(0,0,0,0,0);vertices[1]=v(4,0,1,0,0);vertices[2]=v(4,4,1,1,0);
    vertices[3]=v(0,0,0,0,1);vertices[4]=v(4,4,1,1,1);vertices[5]=v(0,4,0,1,1);
    tex[0]=(SCRawTexture){first,4};tex[1]=(SCRawTexture){second,4};
}
static int draw(double *meta,SCVertex *verts,uint8_t *target,SCRawTexture *tex){
    return stasis_sample_color_kernel((const uint8_t*)meta,35*sizeof(double),target,64,(const uint8_t*)verts,6*sizeof(SCVertex),tex,2);
}
int main(void){
    double meta[35];SCVertex vertices[6];uint8_t target[64],before[64];SCRawTexture tex[2];
    setup(meta,vertices,target,tex);assert(draw(meta,vertices,target,tex));
    int first=0,second=0;for(int i=0;i<16;i++){const uint8_t *p=target+4*i;
        if(!memcmp(p,tex[0].data,4))first++;else if(!memcmp(p,tex[1].data,4))second++;else assert(!"uncovered or corrupt pixel");}
    assert(first+second==16&&first>0&&second>0);
    /* A quota error after a partially rendered draw cannot mutate output. */
    setup(meta,vertices,target,tex);memset(target,0x7a,64);memcpy(before,target,64);meta[19]=25;assert(!draw(meta,vertices,target,tex));assert(!memcmp(target,before,64));
    /* Wrong metadata, attachment feedback and nonfinite data are rejected. */
    meta[19]=10000;meta[0]=2049;assert(!draw(meta,vertices,target,tex));assert(!memcmp(target,before,64));meta[0]=4;
    tex[0]=(SCRawTexture){target,64};assert(!draw(meta,vertices,target,tex));assert(!memcmp(target,before,64));
    setup(meta,vertices,target,tex);vertices[0].x=NAN;memcpy(before,target,64);assert(!draw(meta,vertices,target,tex));assert(!memcmp(target,before,64));
    setup(meta,vertices,target,tex);meta[20]=INFINITY;assert(!draw(meta,vertices,target,tex));assert(!memcmp(target,before,64));
    setup(meta,vertices,target,tex);meta[28]=1;assert(!draw(meta,vertices,target,tex));assert(!memcmp(target,before,64));
    /* Blend, masked output and opaque alpha on actually covered pixels. */
    setup(meta,vertices,target,tex);for(int i=0;i<6;i++)vertices[i].id=1;
    meta[10]=1;meta[11]=5;meta[12]=2;meta[13]=3;meta[14]=1;meta[15]=0;
    memset(target,100,64);assert(draw(meta,vertices,target,tex));
    for(int i=0;i<16;i++){const uint8_t *p=target+4*i;assert(p[0]==160&&p[1]==100&&p[2]==59&&p[3]==255);}
    puts("native sample-color: actual affine coverage, sampler branches, masked blend and atomic refusal passed");return 0;
}
