import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,NetworkPolicy} from '../src/index.js';

test('Blob immutable bytes, slices, types, file metadata, object URLs and local fetch survive restore',async()=>{
 const e=await createEngine({pool:false});
 e.configureNetwork(new NetworkPolicy('https://app.example/','blob-test'));
 try{
  const result=e.eval(`(()=>{
   const source=new Uint8Array([0,8,255,10]),view=source.subarray(1,3);
   globalThis.b=new Blob(['é',view],{type:'TEXT/PLAIN'});
   source.fill(9);
   globalThis.f=new File([b],'demo.txt',{lastModified:42});
   globalThis.u=URL.createObjectURL(b);
   globalThis.scriptUrl=URL.createObjectURL(new Blob(['self.x=1'],{type:'text/javascript'}));
   return {size:b.size,type:b.type,origin:new URL(u).origin,fileName:f.name,modified:f.lastModified,slice:b.slice(-2).size,script:__stasisReadBlobWorker(scriptUrl)};
  })()`);
  assert.deepEqual(result,{size:4,type:'text/plain',origin:'https://app.example',fileName:'demo.txt',modified:42,slice:2,script:'self.x=1'});
  e.eval("globalThis.payload=null;b.arrayBuffer().then(x=>{new Uint8Array(x).fill(1);return b.bytes()}).then(x=>payload=Array.from(x))");
  assert.deepEqual(e.eval('payload'),[195,169,8,255]);
  const snapshot=e.snapshotFull();e.dispose();
  const a=await restoreEngine(snapshot,{pool:false});
  try{
   assert.equal(a.eval('f.name'),'demo.txt');
   assert.equal(a.eval('__stasisReadBlobWorker(scriptUrl)'),'self.x=1');
   a.eval("globalThis.got=null;fetch(u).then(r=>r.arrayBuffer()).then(x=>got=Array.from(new Uint8Array(x)))");
   assert.deepEqual(a.eval('got'),[195,169,8,255]);
   assert.deepEqual(a.pendingNetwork(),[]);
   assert.equal(a.eval("URL.revokeObjectURL(scriptUrl);__stasisReadBlobWorker(scriptUrl)"),null);
   a.eval("globalThis.revoked=null;URL.revokeObjectURL(u);fetch(u).catch(err=>revoked=err.name)");
   assert.equal(a.eval('revoked'),'TypeError');
  }finally{a.dispose()}
 }finally{e.dispose()}
});

test('object URL registry is bounded; revocation releases quota and is snapshot-local',async()=>{
 const e=await createEngine({pool:false});
 try{
  assert.equal(e.eval("globalThis.urls=[];for(let i=0;i<128;i++)urls.push(URL.createObjectURL(new Blob([])));try{URL.createObjectURL(new Blob([]))}catch(e){e.name}"),'QuotaExceededError');
  const s=e.snapshotFull();const r=await restoreEngine(s,{pool:false});
  try{
   assert.equal(r.eval("URL.revokeObjectURL(urls[0]);URL.createObjectURL(new Blob(['new'])) !== urls[0]"),true);
   assert.equal(e.eval("__stasisReadBlobWorker(urls[0])"),'');
  }finally{r.dispose()}
 }finally{e.dispose()}
});

test('FileReader preserves queued reads and callback closures; abort does not replay',async()=>{
 const e=await createEngine({pool:false,clock:()=>100});
 try{
  e.eval(`globalThis.reads=[];globalThis.reader=new FileReader();
  reader.onload=e=>reads.push(reader.result);reader.onloadend=()=>reads.push('done');
  reader.readAsDataURL(new Blob([new Uint8Array([0,255,1])],{type:'application/octet-stream'}));`);
  assert.deepEqual(e.eval('[reader.readyState,reads.length]'),[1,0]);
  const snapshot=e.snapshotFull();e.dispose();
  const a=await restoreEngine(snapshot,{pool:false,clock:()=>100});
  try {
   assert.deepEqual(a.eval('[reader.readyState,reads.length]'),[1,0]);
   a.tick();
   assert.deepEqual(a.eval('[reader.readyState,reads]'),[2,['data:application/octet-stream;base64,AP8B','done']]);
   a.eval("reader.onabort=()=>reads.push('abort');reader.readAsText(new Blob(['do not read']));reader.abort()");
   a.tick();
   assert.deepEqual(a.eval('reads.slice(-2)'),['abort','done']);
  }finally{a.dispose()}
 }finally{e.dispose()}
});
