// Strict verifier for the exact original app's font registry and two real
// rectangle interactions. The generic FEATURE_PASS alone permits rejections.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {restoreEngine,moduleResolverHostEntry} from '../../src/index.js';
const root=path.resolve('realworld-results/excalidraw');
const f=JSON.parse(fs.readFileSync(path.join(root,'freeze.json'),'utf8')),
 r=JSON.parse(fs.readFileSync(path.join(root,'restore.json'),'utf8'));
const expectedFont='https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/CascadiaCode/CascadiaCode-Regular.woff2';
const fd=f.fontCapture,rd=r.fontCapture;
assert.notEqual(f.pid,r.pid);
assert.equal(f.fatal,undefined);assert.equal(r.fatal,undefined);
assert.ok([...f.steps,...r.steps].every(s=>!s.error),'no failed checkpoint step');
assert.ok([...f.before.scripts,...r.before.scripts].every(s=>s.status==='ok'),'all original scripts pass');
assert.equal(f.rejections.dropped,0);assert.equal(r.rejections.dropped,0);
assert.deepEqual(f.rejections.rejections,[]);assert.deepEqual(r.rejections.rejections,[]);
const count=s=>s.scenes.find(x=>x.key==='excalidraw')?.elements;
assert.equal(count(f.action.before),0);assert.equal(count(f.appState),1);
assert.equal(count(r.preActionState),1);assert.equal(count(r.appState),2);
assert.ok(f.action.interaction?.pressed&&r.action.interaction?.pressed,'actual rectangle pointer');
assert.notEqual(f.action.before.hash,f.appState.hash);
assert.equal(f.appState.hash,r.preActionState.hash);assert.equal(f.appState.hash,r.action.before.hash);
assert.notEqual(r.appState.hash,r.preActionState.hash);
assert.ok(f.appState.painted>0&&r.appState.painted>0);
assert.equal(rd.canvasIdentity,true);assert.equal(rd.faceIdentity,true);
assert.equal(fd.registry.length,230);assert.equal(rd.preRegistry.length,230);
assert.equal(fd.metrics,112.5);assert.deepEqual(fd.cascadiaAfterLoad,['loaded',null,true]);
assert.deepEqual(fd.registry.find(x=>x[0]==='Cascadia'),['Cascadia','400','loaded']);
assert.deepEqual(rd.preRegistry.find(x=>x[0]==='Cascadia'),['Cascadia','400','loaded']);
assert.ok(fd.traced.find(x=>x.family==='Cascadia'&&x.source.includes(expectedFont)&&x.status==='loaded'));
assert.deepEqual(rd.requests,[]);assert.deepEqual(r.network,[]);
const required=fd.excalifontHashes?[expectedFont,...Object.keys(fd.excalifontHashes)]:[expectedFont];
assert.deepEqual(fd.requests.map(x=>x.url).sort(),required.sort());
assert.ok(fd.requests.every(x=>x.credentials==='omit'));
let defaultGlyphProof=null;
if(fd.excalifontHashes){
  const seven=Array.from({length:7},()=>['Excalifont','400','loaded']);
  assert.deepEqual(fd.excalifont,seven);assert.deepEqual(rd.preExcalifont,seven);
  // Separate read/diagnostic process, on the original first-scene snapshot.
  // Scratch Canvas is not attached to or substituted into the actual scene.
  let moduleRequests=0;
  const e=await restoreEngine(fs.readFileSync(path.join(root,'snapshot.bin')),{pool:false,host:moduleResolverHostEntry(()=>{moduleRequests++;return null})});
  try{
    defaultGlyphProof=e.eval(`(()=>{const c=document.createElement('canvas');c.width=256;c.height=80;const g=c.getContext('2d');g.font='400 32px Excalifont';g.fillText('Canvas',5,50);const data=g.getImageData(0,0,256,80).data;let painted=0;for(let i=3;i<data.length;i+=4)if(data[i])painted++;return {width:g.measureText('Canvas').width,painted,loaded:Array.from(document.fonts).filter(f=>f.family==='Excalifont').every(f=>f.status==='loaded')};})()`);
    // Independent actual Latin subset a88b FontTools hmtx oracle:
    // advances [629,576,526,525,576,543], units/em 1000.
    assert.ok(Math.abs(defaultGlyphProof.width-108)<1e-8);assert.equal(defaultGlyphProof.painted,626);assert.equal(defaultGlyphProof.loaded,true);assert.equal(moduleRequests,0);
  }finally{e.dispose()}
}
console.log(JSON.stringify({status:'EXCALIDRAW_ORIGINAL_FONT_AND_RECTANGLE_COLD_PASS',originalRegistry:fd.registry.length,loadedCascadia:true,loadedExcalifont:fd.excalifont?.length||0,defaultGlyphProof,explicitCascadiaLoad:fd.loadInitiated,firstHash:f.appState.hash,secondHash:r.appState.hash,canvasIdentity:rd.canvasIdentity,fontIdentity:rd.faceIdentity,snapshotBytes:f.snapshotBytes,restoreMs:r.restoreMs,restoreRequests:r.network.length,firstScene:count(f.appState),secondScene:count(r.appState)}));
