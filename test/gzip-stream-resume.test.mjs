import {test} from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync,constants} from 'node:zlib';
import {createEngine,restoreEngine,NetworkPolicy} from '../src/index.js';
const fixture=buffer=>JSON.stringify([...buffer]);
function pump(e,n=4){for(let i=0;i<n;i++)e.tick();}
const decodeCode=(bytes)=>`new Response(new ReadableStream({start(c){c.enqueue(Uint8Array.from(${fixture(bytes)}));c.close()}}).pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()`;
test('actual gzip byte streams decode stored, fixed, dynamic and concatenated members with CRC and size checks',async()=>{
 const e=await createEngine({pool:false});
 try{
  let random=Buffer.alloc(8192);let seed=12345;for(let i=0;i<random.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;random[i]=seed>>>24;}
  for(const [raw,compressed] of [
   [Buffer.alloc(0),gzipSync(Buffer.alloc(0))],[random,gzipSync(random,{level:0})],
   [Buffer.from('fixed data '.repeat(500)),gzipSync('fixed data '.repeat(500),{strategy:constants.Z_FIXED})],
   [Buffer.from('snow ☃ and emoji 🎈 '.repeat(1200)),gzipSync('snow ☃ and emoji 🎈 '.repeat(1200))],
   [Buffer.from('onetwo'),Buffer.concat([gzipSync('one'),gzipSync('two')])],
  ]){
   e.eval(`globalThis.value=null;globalThis.problem=null;${decodeCode(compressed)}.then(x=>value=Array.from(new Uint8Array(x)),err=>problem=String(err))`);pump(e);
   assert.equal(e.eval('problem'),null);assert.deepEqual(Buffer.from(e.eval('value')),raw);
  }
  const oversized=gzipSync(Buffer.alloc(32*1024*1024+1));
  e.eval(`globalThis.problem=null;${decodeCode(oversized)}.then(()=>problem='accepted',err=>problem=String(err))`);pump(e);assert.match(e.eval('problem'),/Decompressed data exceeds 32 MiB/);
  const damaged=gzipSync('CRC');damaged[damaged.length-8]^=1;
  for(const payload of [damaged,gzipSync('truncated').subarray(0,-1),Buffer.from([0,1,2])]){
   e.eval(`globalThis.problem=null;${decodeCode(payload)}.then(()=>problem='accepted',err=>problem=String(err))`);pump(e);assert.match(e.eval('problem'),/Invalid or truncated gzip/);
  }
  e.eval(`globalThis.blobText=null;new Response(new Blob([Uint8Array.from(${fixture(gzipSync('blob text'))})]).stream().pipeThrough(new DecompressionStream('gzip'))).text().then(x=>blobText=x)`);pump(e);assert.equal(e.eval('blobText'),'blob text');
 }finally{e.dispose()}
});
test('pending split gzip stream and locked Response survive cold restore without host handles',async()=>{
 const raw=Buffer.from('compressed before and after snapshot '.repeat(500)),gz=gzipSync(raw),split=Math.floor(gz.length/2);
 let e=await createEngine({pool:false});
 try{
  e.eval(`globalThis.result=null;globalThis.ctrl=null;globalThis.stream=new ReadableStream({start(c){ctrl=c;c.enqueue(Uint8Array.from(${fixture(gz.subarray(0,split))}))}});globalThis.response=new Response(stream.pipeThrough(new DecompressionStream('gzip')));response.arrayBuffer().then(x=>result=Array.from(new Uint8Array(x)))`);pump(e);
  assert.equal(e.eval('result'),null);assert.equal(e.eval('response.bodyUsed'),true);
  const snapshot=e.snapshotFull();e.dispose();e=await restoreEngine(snapshot,{pool:false});
  assert.equal(e.eval('result'),null);
  e.eval(`ctrl.enqueue(Uint8Array.from(${fixture(gz.subarray(split))}));ctrl.close()`);pump(e);
  assert.deepEqual(Buffer.from(e.eval('result')),raw);
 }finally{e.dispose()}
});
test('actual native worker decompresses a CORS-authorized binary tar payload after cold restore',async()=>{
 const source='https://app.example/index.html',policy=new NetworkPolicy(source,'gzip-worker').allowWorkerNetwork().allowCorsOrigin('https://packages.example');
 let e=await createEngine({pool:false});const raw=Buffer.from('tar package data\n'.repeat(650)),gz=gzipSync(raw);
 try{
  e.configureNetwork(policy);
  e.registerModules({'https://app.example/gzip-worker.js':`onmessage=async()=>{try{const r=await fetch('https://packages.example/archive.tgz'),b=await r.arrayBuffer(),s=new ReadableStream({start(c){c.enqueue(new Uint8Array(b));c.close()}}).pipeThrough(new DecompressionStream('gzip'));postMessage(await new Response(s).text())}catch(e){postMessage(String(e))}}`},source);
  e.eval("globalThis.result=null;globalThis.worker=new Worker('/gzip-worker.js');worker.onmessage=e=>result=e.data;worker.postMessage(1)");
  pump(e,8);const batch=e.drainNetwork(policy);assert.equal(batch.requests.length,1);assert.equal(batch.requests[0].credentials,'omit');assert.equal(batch.requests[0].worker.url,'https://app.example/gzip-worker.js');
  const snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap,{pool:false});
  assert.equal(e.drainNetwork(policy).requests.length,0);
  const q=batch.requests[0];assert.ok(e.completeNetwork(policy,q.sequence,{status:200,statusText:'OK',headers:[['access-control-allow-origin','*'],['content-type','application/gzip']],body:gz,url:q.url,redirected:false}));
  pump(e,20);assert.equal(e.eval('result'),raw.toString());
 }finally{e.dispose()}
});
