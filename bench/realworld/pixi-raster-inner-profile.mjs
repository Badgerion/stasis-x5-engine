// Profile exact observed public Pixi batch shader source with a
// representative 4×4 synthetic tile grid and 16 actual texture inputs.
// The geometry is a deterministic benchmark, not captured gameplay.
import {readFileSync} from 'node:fs';import {createHash} from 'node:crypto';import assert from 'node:assert/strict';
import {createEngine} from '../../src/index.js';
const [traceFile,stageFile,...sizes]=process.argv.slice(2);assert.ok(traceFile&&stageFile&&sizes.length);
const trace=readFileSync(traceFile,'utf8').split(/\r?\n/).map(s=>{try{return JSON.parse(s)}catch{return null}}).find(x=>x?.result==='OBSERVED'&&x.initial?.graphicsTrace);
assert.ok(trace,'actual captured shader trace required');
const submitted=trace.initial.graphicsTrace.filter(x=>x.name==='shader source').map(x=>x.detail);
const vertex=submitted.find(x=>x.stage===35633&&x.bytes===2027),fragment=submitted.find(x=>x.stage===35632&&x.bytes===1820);
assert.ok(vertex&&fragment);
for(const x of [vertex,fragment])assert.equal(createHash('sha256').update(x.source).digest('hex'),x.sha256);
const shader=readFileSync(stageFile,'utf8');
for(const n of sizes.map(Number)){
 const e=await createEngine({pool:false});
 try{
  e.eval(shader);
  e.eval(`globalThis.stage=__stasisCreateSoftwareShaderStage(${n},${n});globalThis.program=stage.compile(${JSON.stringify(vertex.source)},${JSON.stringify(fragment.source)});
  globalThis.textures=Array.from({length:16},(_,i)=>stage.uploadRGBA(2,2,new Uint8Array([i*16,245-i*13,40+i*11,255,255-i*15,i*12,80+i*5,120,14+i*9,100+i*7,220-i*12,200,200-i*3,20+i*9,40+i*13,255]),{filter:'linear'}));
  const p=[],uv=[],c=[],ids=[];
  for(let j=0;j<16;j++){
   const x=-1+(j%4)/2,y=-1+Math.floor(j/4)/2,X=x+.5,Y=y+.5;
   p.push(x,y,X,y,x,Y,x,Y,X,y,X,Y);uv.push(0,0,1,0,0,1,0,1,1,0,1,1);
   for(let k=0;k<6;k++){c.push(1,.7,.9,.85);ids.push(1,j)}
  }
  globalThis.attrs={aPosition:new Float32Array(p),aUV:new Float32Array(uv),aColor:new Float32Array(c),aTextureIdAndRound:new Float32Array(ids)};
  globalThis.uniforms={uProjectionMatrix:[1,0,0,0,1,0,0,0,1],uWorldTransformMatrix:[1,0,0,0,1,0,0,0,1],uWorldColorAlpha:[1,1,1,1],uResolution:[${n},${n}]};`);
  const start=performance.now();
  try{
   e.eval('stage.drawTriangles(program,attrs,uniforms,{uTextures:textures},{blend:["one","one-minus-src-alpha","one","one-minus-src-alpha"]})');
   const ms=Math.round(performance.now()-start),proof=e.eval(`(()=>{const pix=stage.readRGBA();let h=2166136261,n=0;for(let i=0;i<pix.length;i++){h=Math.imul(h^pix[i],16777619);if(i%4===3&&pix[i])n++}return {hash:h>>>0,painted:n}})()`);
   console.log(JSON.stringify({size:n,ms,proof,vertexSha:vertex.sha256,fragmentSha:fragment.sha256,geometry:'synthetic 4x4 tiles',vertices:96,textures:16}));
  }catch(error){console.log(JSON.stringify({size:n,ms:Math.round(performance.now()-start),error:String(error),vertexSha:vertex.sha256,fragmentSha:fragment.sha256}));}
 }finally{e.dispose()}
}
