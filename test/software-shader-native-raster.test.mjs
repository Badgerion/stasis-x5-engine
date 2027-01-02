import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createEngine,restoreEngine} from '../src/index.js';

const stageSource=readFileSync(new URL('../assets/software-shader-stage.js',import.meta.url),'utf8');
const vertex='in vec3 pos;in vec2 coord;in vec4 tint;in float id;out vec2 uv;out vec4 color;out float tid;void main(){gl_Position=vec4(pos,1.0);uv=coord;color=tint;tid=id;}';
const fragment=op=>`precision mediump float;in vec2 uv;in vec4 color;in float tid;uniform sampler2D samplers[3];out vec4 rgba;void main(){vec4 sampleColor;if(tid${op}0.5){sampleColor=texture(samplers[0],uv);}else if(tid${op}1.5){sampleColor=texture(samplers[2],uv);}else{sampleColor=texture(samplers[1],uv);}rgba=sampleColor*color;}`;
const setup=`globalThis.stage=__stasisCreateSoftwareShaderStage(16,12);globalThis.programs=[stage.compile(${JSON.stringify(vertex)},${JSON.stringify(fragment('<'))}),stage.compile(${JSON.stringify(vertex)},${JSON.stringify(fragment('<='))})];globalThis.pos=new Float32Array([-1,-1,-.4,1,-1,.2,-1,1,.5,-1,1,.5,1,-1,.2,1,1,.1]);globalThis.coord=new Float32Array([-.3,-.7,2.3,-.7,-.3,2.1,-.3,2.1,2.3,-.7,2.3,2.1]);globalThis.tint=new Float32Array([.1,.7,.9,.8,1,.6,.2,.5,.4,.2,1,1,.4,.2,1,1,1,.6,.2,.5,.7,.1,.1,.6]);globalThis.id=new Float32Array([0.5,0.5,0.5,0,3,2]);globalThis.tex=[stage.uploadRGBA(3,2,new Uint8Array([255,0,0,255,0,255,0,191,0,0,255,127,34,56,78,1,255,255,0,0,125,80,200,220])),stage.uploadRGBA(1,1,new Uint8Array([100,33,82,127])),stage.uploadRGBA(1,2,new Uint8Array([0,144,255,255,90,0,255,127]))];globalThis.runProof=()=>{const out=[];for(const program of programs)for(const filter of ['nearest','linear'])for(const wrapS of ['clamp','repeat','mirror'])for(const wrapT of ['clamp','repeat','mirror']){for(const t of tex)stage.textureOptions(t,{filter,wrapS,wrapT});stage.clear(.1,.2,.3,.4);stage.drawTriangles(program,{pos,coord,tint,id},{},{samplers:tex},{viewport:[1,1,14,10],scissor:[2,0,12,11],blend:['src-alpha','one-minus-src-alpha','one','one-minus-src-alpha'],colorMask:[true,true,false,true],opaque:program===programs[1]});out.push(Array.from(stage.readRGBA()));}return out;};`;

test('native sampler-color raster exactly matches portable fallback and continues after cold restore',async()=>{
 const baseline=await createEngine({pool:false});
 const opt={pool:false,experimentalSoftwareWebGL2:true,experimentalSoftwareWebGL2Trace:true};
 let native=await createEngine(opt);let image,expect;
 try{
  assert.equal(baseline.eval('typeof globalThis.__stasisNativeWebGLSampleColor'),'undefined');
  assert.equal(native.eval('typeof globalThis.__stasisNativeWebGLSampleColor'),'undefined');
  const base='https://native-gl.example/app';baseline.runScripts([],base);baseline.registerModules({'https://native-gl.example/check.js':'postMessage(typeof globalThis.__stasisNativeWebGLSampleColor);'},base);baseline.eval("globalThis.privacy=null;globalThis.privacyWorker=new Worker('check.js');privacyWorker.onmessage=e=>privacy=e.data;");for(let i=0;i<12;i++)baseline.tick();assert.equal(baseline.eval('privacy'),'undefined');
  baseline.eval(stageSource);baseline.eval(setup);native.eval(setup);
  // A non-monotonic chain and active stencil must never be sent to native.
  const unmatched=fragment('<').replace('tid<0.5','tid<2.5');
  const fallbackProof=`globalThis.unmatched=stage.compile(${JSON.stringify(vertex)},${JSON.stringify(unmatched)});stage.clear(.1,.2,.3,.4);stage.drawTriangles(unmatched,{pos,coord,tint,id},{},{samplers:tex});const first=Array.from(stage.readRGBA());stage.clear(.2,.1,.3,.4);const stencil=new Uint8Array(16*12);stage.drawTriangles(programs[0],{pos,coord,tint,id},{},{samplers:tex},{stencil:{bytes:stencil,func:'always',ref:1,readMask:255,writeMask:255,fail:'keep',depthFail:'keep',pass:'replace'}});[first,Array.from(stage.readRGBA()),Array.from(stencil)];`;
  assert.deepEqual(native.eval(fallbackProof),baseline.eval(fallbackProof));assert.equal(native.eval("__stasisGraphicsTraceLog.some(x=>x.name==='native sampler-color raster')"),false);
  // A new constant-color blend uses the genuine portable raster, not an
  // unknown native kernel enum. Confirm exact output on both engine variants.
  const constantBlendProof="stage.clear(.1,.2,.3,.4);stage.drawTriangles(programs[0],{pos,coord,tint,id},{},{samplers:tex},{viewport:[1,1,14,10],scissor:[2,0,12,11],blend:['constant-color','one-minus-constant-color','constant-alpha','one-minus-constant-alpha'],blendColor:[.2,.4,.6,.8]});Array.from(stage.readRGBA());";
  const mixed=baseline.eval(constantBlendProof);assert.deepEqual(native.eval(constantBlendProof),mixed);
  assert.equal(native.eval("__stasisGraphicsTraceLog.some(x=>x.name==='native sampler-color raster')"),false);
  const constantCold=native.snapshotFull();native.dispose();native=await restoreEngine(constantCold,opt);
  assert.deepEqual(native.eval('Array.from(stage.readRGBA())'),mixed);
  assert.deepEqual(native.eval(constantBlendProof),mixed);

  expect=baseline.eval('runProof()');assert.deepEqual(native.eval('runProof()'),expect);
  assert.ok(native.eval("__stasisGraphicsTraceLog.some(x=>x.name==='native sampler-color raster')"),'actual native route not fallback');
  image=native.snapshotFull();
  native.dispose();native=null;
  const restored=await restoreEngine(image,opt);try{
   assert.deepEqual(restored.eval('Array.from(stage.readRGBA())'),expect.at(-1));
   const next='tex.forEach((t,i)=>stage.updateRGBA(t,new Uint8Array(stage.readRGBA().slice(0,[24,4,8][i]))));stage.clear(0,0,0,0);stage.drawTriangles(programs[0],{pos,coord,tint,id},{},{samplers:tex});';
   // A second real draw executes in the restored heap and changes texture-fed pixels.
   restored.eval(next);baseline.eval(next);
   const after=restored.eval('Array.from(stage.readRGBA())');assert.notDeepEqual(after,expect.at(-1));assert.deepEqual(after,baseline.eval('Array.from(stage.readRGBA())'));
  }finally{restored.dispose();}
 }finally{baseline.dispose();native?.dispose();}
});
