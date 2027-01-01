import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {createEngine} from '../src/index.js';
const shaderSource=readFileSync(new URL('../assets/software-shader-stage.js',import.meta.url),'utf8');
const vertex=`in vec3 pos;in vec2 coord;in vec4 tint;out vec2 uv;out vec4 color;void main(){gl_Position=vec4(pos,1.0);uv=coord;color=tint;}`;
const frag=`precision mediump float;in vec2 uv;in vec4 color;uniform sampler2D image;out vec4 rgba;void main(){rgba=texture(image,uv)*color;}`;
const setup=`globalThis.stage=__stasisCreateSoftwareShaderStage(16,12);
globalThis.program=stage.compile(${JSON.stringify(vertex)},${JSON.stringify(frag)});
globalThis.pos=new Float32Array([-1,-1,-.4,1,-1,.2,-1,1,.5,-1,1,.5,1,-1,.2,1,1,.1]);
globalThis.coord=new Float32Array([-.3,-.7,2.3,-.7,-.3,2.1,-.3,2.1,2.3,-.7,2.3,2.1]);
globalThis.tint=new Float32Array([.1,.7,.9,.8,1,.6,.2,.5,.4,.2,1,1,.4,.2,1,1,1,.6,.2,.5,.7,.1,.1,.6]);
globalThis.tex=stage.uploadRGBA(3,2,new Uint8Array([255,0,0,255,0,255,0,191,0,0,255,127,34,56,78,1,255,255,0,0,125,80,200,220]));
globalThis.hash=data=>{let h=2166136261;const bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);for(let i=0;i<bytes.length;i++)h=Math.imul(h^bytes[i],16777619);return h>>>0;};
globalThis.proof=()=>{const out=[];for(const filter of ['nearest','linear'])for(const wrapS of ['clamp','repeat','mirror'])for(const wrapT of ['clamp','repeat','mirror']){
stage.textureOptions(tex,{filter,wrapS,wrapT});stage.clear(.1,.2,.3,.4);
const sb=new Uint8Array(16*12),db=new Uint32Array(16*12);
for(let i=0;i<sb.length;i++){sb[i]=i%7===0?1:2;db[i]=i%5===0?200:800;}
stage.drawTriangles(program,{pos,coord,tint},{},{image:tex},{viewport:[1,1,14,10],scissor:[2,0,12,11],blend:['src-alpha','one-minus-src-alpha','one','one-minus-src-alpha'],colorMask:[true,true,false,true],stencil:{bytes:sb,func:'equal',ref:2,readMask:255,writeMask:15,fail:'incr',depthFail:'decr',pass:'incr'},depth:{bytes:db,func:'less',max:1000,write:true}});
out.push([hash(stage.readRGBA()),hash(sb),hash(db)]);
}return out;};`;
// Reference output generated from exact pre-optimization stage a3713d72
// using these same programs, inputs, bounds, and framebuffer operations.
const expected=[[3895464558,818105651,3684026129],[2585689157,818105651,3684026129],[1257696107,818105651,3684026129],[2052465014,818105651,3684026129],[3014877513,818105651,3684026129],[1776476000,818105651,3684026129],[2672753804,818105651,3684026129],[71201650,818105651,3684026129],[4117468881,818105651,3684026129],[1153704480,818105651,3684026129],[675925148,818105651,3684026129],[1567547086,818105651,3684026129],[3614289785,818105651,3684026129],[1350951777,818105651,3684026129],[2184593674,818105651,3684026129],[1099163315,818105651,3684026129],[4093301970,818105651,3684026129],[1353477403,818105651,3684026129]];

test('raster inner loop preserves exact prior coverage, texture wraps, blend, stencil and depth bytes',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.eval(shaderSource);e.eval(setup);
  assert.deepEqual(e.eval('proof()'),expected);
  e.eval(`globalThis.conditional=stage.compile(${JSON.stringify(vertex)},'precision mediump float;in vec2 uv;out vec4 rgba;void main(){if(uv.x<0.5){rgba=vec4(1.0);}}');
   stage.clear(.2,.3,.4,.5);globalThis.initial=hash(stage.readRGBA());`);
  // Some earlier covered fragments assign rgba, later fragments do not.
  // Reused fragment environments must never retain the previous output.
  assert.throws(()=>e.eval('stage.drawTriangles(conditional,{pos,coord,tint})'),/undefined fragment output/);
  assert.equal(e.eval('hash(stage.readRGBA())===initial'),true);
 }finally{e.dispose();}
});
