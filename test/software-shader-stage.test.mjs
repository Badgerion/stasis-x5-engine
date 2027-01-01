import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createEngine} from '../src/index.js';
const source=readFileSync(new URL('../assets/software-shader-stage.js',import.meta.url),'utf8');
// Original test shaders exercise the concrete Pixi blit/affine pipeline
// operations without substituting Pixi or claiming its renderer initialized.
const v=`#version 300 es
in vec2 pos;
out vec2 uv;
void main() {
 gl_Position = vec4(pos, 0.0, 1.0);
 uv = pos * 0.5 + 0.5;
 uv.y = 1.0 - uv.y;
}`;
const f=`#version 300 es
precision mediump float;
in vec2 uv;
out vec4 rgba;
uniform sampler2D image;
void main(){rgba = texture(image, uv);}`;
const transformed=`#version 300 es
in vec2 pos;
in vec2 coord;
uniform mat3 projection;
uniform mat3 model;
uniform vec4 color;
uniform float heading;
uniform float snap;
out vec2 uv;
out vec4 tint;
vec2 discretize(vec2 p){return floor(p*8.0+0.5)/8.0;}
void main(){mat3 affine=projection*model; vec2 p=vec2(pos.x*cos(heading)-pos.y*sin(heading),pos.x*sin(heading)+pos.y*cos(heading));gl_Position=vec4((affine*vec3(p,1.0)).xy,0.0,1.0);if(snap>0.0){gl_Position.xy=discretize(gl_Position.xy);}uv=coord;tint=color;}`;
const tinted=`#version 300 es
precision mediump float;
in vec2 uv;
in vec4 tint;
uniform sampler2D image;
out vec4 rgba;
void main(){vec4 sampled=texture(image,uv);rgba=sampled*tint;}`;
test('experimental affine shader stage actually interpolates textures and transforms vertices across a fresh process',async()=>{
 const e=await createEngine({pool:false}),dir=mkdtempSync(join(tmpdir(),'stasis-shader-stage-'));
 try{
  e.eval(source);
  e.eval(`globalThis.stage=__stasisCreateSoftwareShaderStage(8,8);globalThis.blit=stage.compile(${JSON.stringify(v)},${JSON.stringify(f)});globalThis.sprite=stage.compile(${JSON.stringify(transformed)},${JSON.stringify(tinted)});
    globalThis.tex=stage.uploadRGBA(2,2,new Uint8Array([255,0,0,255,0,255,0,255,0,0,255,255,255,255,0,255]));
    stage.drawTriangles(blit,{pos:new Float32Array([-1,-1,3,-1,-1,3])},{},{image:tex});
    globalThis.pixel=(x,y)=>Array.from(stage.readRGBA().slice((y*8+x)*4,(y*8+x)*4+4));`);
  assert.deepEqual(e.eval('[pixel(1,1),pixel(6,1),pixel(1,6),pixel(6,6)]'),[[0,0,255,255],[255,255,0,255],[255,0,0,255],[0,255,0,255]]);
  assert.throws(()=>e.eval(`stage.compile(${JSON.stringify(v)},${JSON.stringify(f.replace('texture(image, uv)','texture(image, vec3(uv,1.0))'))})`),/texture arguments/);
  assert.throws(()=>e.eval(`stage.compile(${JSON.stringify(v.replace('uv.y = 1.0 - uv.y;','while(true){}'))},${JSON.stringify(f)})`),/unsupported shader/);
  assert.throws(()=>e.eval(`stage.compile(${JSON.stringify(transformed.replace('floor(p*8.0+0.5)/8.0','discretize(p)'))},${JSON.stringify(tinted)})`),/unsupported shader/);
  assert.throws(()=>e.eval(`stage.compile(${JSON.stringify(transformed.replace('if(snap>0.0){gl_Position.xy=discretize(gl_Position.xy);}','if(snap>0.0){float q=1.0;}'))},${JSON.stringify(tinted)})`),/conditional local declaration/);
  assert.throws(()=>e.eval(`(()=>{const foreign=__stasisCreateSoftwareShaderStage(2,2);try{stage.drawTriangles(blit,{pos:new Float32Array([-1,-1,3,-1,-1,3])},{},{image:foreign.uploadRGBA(1,1,new Uint8Array(4))})}finally{foreign.dispose()}})()`),/foreign or deleted/);
  assert.throws(()=>e.eval('stage.uploadRGBA(2048,2048,new Uint8Array(0))'),/texture quota/);
  assert.deepEqual(e.eval(`(()=>{const extra=[__stasisCreateSoftwareShaderStage(1,1),__stasisCreateSoftwareShaderStage(1,1),__stasisCreateSoftwareShaderStage(1,1)];let denied=false,disposed=false;try{__stasisCreateSoftwareShaderStage(1,1)}catch(e){denied=e.name==='QuotaExceededError'};extra[0].dispose();try{extra[0].readRGBA()}catch(e){disposed=e.name==='InvalidStateError'};const replacement=__stasisCreateSoftwareShaderStage(1,1);replacement.dispose();extra.forEach(s=>s.dispose());return [denied,disposed]})()`),[true,true]);
  assert.throws(()=>e.eval(`stage.drawTriangles(blit,{pos:new Float32Array([-1,-1,3,-1,-1,3])},{},{})`),/missing sampler/);
  assert.throws(()=>e.eval(`stage.drawTriangles(sprite,{pos:new Float32Array([-1,-1,1,-1,-1,1]),coord:new Float32Array([0,0,1,0,0,1])},{projection:[1,0,0,0,1,0,0,0,1],model:[1,0,0,0,1,0,100,0,1],color:[1,1,1,1],heading:0,snap:1},{image:tex})`),/affine clip/);
  e.eval(`globalThis.conditional=stage.compile(${JSON.stringify(v)},'precision mediump float;uniform float flag;out vec4 rgba;void main(){if(flag==0.0){}else rgba=vec4(1.0);}')`);
  assert.throws(()=>e.eval('stage.drawTriangles(conditional,{pos:new Float32Array([-1,-1,3,-1,-1,3])},{flag:0})'),/undefined fragment output/);
  assert.deepEqual(e.eval('pixel(1,1)'),[0,0,255,255]);
  assert.equal(e.eval("document.createElement('canvas').getContext('webgl2')===null"),true);
  assert.equal(e.eval("document.createElement('canvas').getContext('webgl')===null"),true);
  const file=join(dir,'snapshot.bin');writeFileSync(file,e.snapshotFull());
  const child=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
    const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false});
    assert.deepEqual(e.eval('[pixel(1,1),pixel(6,1),pixel(1,6),pixel(6,6)]'),[[0,0,255,255],[255,255,0,255],[255,0,0,255],[0,255,0,255]]);
    e.eval(\`stage.updateRGBA(tex,new Uint8Array([255,128,64,255,255,128,64,255,255,128,64,255,255,128,64,255]));
      stage.drawTriangles(sprite,{pos:new Float32Array([-1,-1,1,-1,-1,1]),coord:new Float32Array([0,0,1,0,0,1])},{projection:[1,0,0,0,1,0,0,0,1],model:[.5,0,0,0,.5,0,.5,.5,1],color:[.5,1,.5,1],heading:0,snap:1},{image:tex});\`);
    assert.deepEqual(e.eval('[pixel(1,1),pixel(4,4),pixel(7,7)]'),[[0,0,255,255],[128,128,32,255],[0,255,0,255]]);
    e.dispose();`;
  const r=spawnSync(process.execPath,['--input-type=module','-e',child],{encoding:'utf8',timeout:60000});assert.equal(r.status,0,r.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});
