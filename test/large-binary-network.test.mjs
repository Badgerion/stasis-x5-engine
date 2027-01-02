import test from 'node:test';
import assert from 'node:assert/strict';
import{createHash}from'node:crypto';
import{mkdtempSync,writeFileSync,rmSync}from'node:fs';
import{join}from'node:path';
import{tmpdir}from'node:os';
import{spawnSync}from'node:child_process';
import{createEngine,NetworkPolicy}from'../src/index.js';
const documentURL='https://page.test/app',assetURL='https://static.test/assets/immutable.wasm',scope='raw-test';
const length=4*1024*1024+257,body=Uint8Array.from({length},(_,i)=>i%251);
const sha=createHash('sha256').update(body).digest('hex');
const newPolicy=()=>new NetworkPolicy(documentURL,scope).allowLargeBinaryResource(assetURL,length,sha);
const response=(bytes=body,allow='https://page.test')=>({status:200,statusText:'OK',headers:[['content-type','application/wasm'],['access-control-allow-origin',allow],['set-cookie','never exposed']],body:bytes,url:assetURL,redirected:false});
test('bounded exact public raw bytes complete real Fetch, bodyUsed, clone and cold identity',async()=>{
 const e=await createEngine({pool:false});const dir=mkdtempSync(join(tmpdir(),'stasis-raw-binary-')),file=join(dir,'heap.bin');
 try{
   const policy=newPolicy();e.configureNetwork(policy);
   e.eval(`globalThis.progress='pending';fetch(${JSON.stringify(assetURL)}).then(r=>{globalThis.r=r;progress='resolved'},e=>progress=e.name)`);
   const batch=e.drainNetwork(policy);assert.equal(batch.requests.length,1);assert.equal(batch.requests[0].credentials,'omit');
   const seq=batch.requests[0].sequence;
   assert.throws(()=>e.drainNetwork(new NetworkPolicy(documentURL,scope)),/does not match/);
   assert.equal(e.completeLargeBinaryNetwork(policy,seq,response()),true);
   assert.equal(e.eval('progress'),'resolved');
   assert.deepEqual(e.eval("[r.status,r.type,r.bodyUsed,r.headers.get('set-cookie'),r.headers.get('content-type')]"),[200,'cors',false,null,'application/wasm']);
   assert.equal(e.completeLargeBinaryNetwork(policy,seq,response()),false);
   assert.equal(e.eval("try{__stasisNetworkConfigure('https://other.test/','other');'bad'}catch(e){e.name}"),'TypeError');
   // Preserve real response and unconsumed buffer in a fresh OS process.
   writeFileSync(file,e.snapshotFull());e.dispose();
   const url=new URL('../src/index.js',import.meta.url).href;
   const child=spawnSync(process.execPath,['--input-type=module','-e',`import{readFileSync}from'node:fs';import assert from'node:assert/strict';import{restoreEngine,NetworkPolicy}from${JSON.stringify(url)};
   const p=new NetworkPolicy(${JSON.stringify(documentURL)},${JSON.stringify(scope)}).allowLargeBinaryResource(${JSON.stringify(assetURL)},${length},${JSON.stringify(sha)});
   const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false});assert.deepEqual(e.eval('[progress,r.bodyUsed]'),['resolved',false]);
   e.eval("globalThis.done=null;const clone=r.clone();Promise.all([r.arrayBuffer(),clone.arrayBuffer()]).then(([a,b])=>{let v=new Uint8Array(a),w=new Uint8Array(b);done=[v.length,v[0],v[251],v.at(-1),r.bodyUsed,clone.bodyUsed,w.at(-1),a!==b]})");
   assert.deepEqual(e.eval('done'),[${length},0,0,${body.at(-1)},true,true,${body.at(-1)},true]);
   e.eval("globalThis.second='pending';fetch("+JSON.stringify(${JSON.stringify(assetURL)})+").then(()=>second='bad',x=>second=x.name)");
   const b=e.drainNetwork(p);assert.equal(b.requests.length,1);
   const body=Uint8Array.from({length:${length}},(_,i)=>i%251);assert.equal(e.completeLargeBinaryNetwork(p,b.requests[0].sequence,{status:200,statusText:'OK',headers:[['content-type','application/wasm'],['access-control-allow-origin','https://page.test']],body,url:${JSON.stringify(assetURL)},redirected:false}),true);
   assert.equal(e.eval('second'),'TypeError');e.dispose();`,file],{encoding:'utf8',timeout:60000});
   assert.equal(child.status,0,child.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});
test('explicit raw transfer rejects wrong digest, wrong CORS, default path and spoofed URL',async()=>{
 for(const failure of ['digest','cors','default','url']){
   const e=await createEngine({pool:false});try{
     const p=newPolicy();e.configureNetwork(p);
     e.eval(`globalThis.progress='pending';fetch(${JSON.stringify(assetURL)}).then(()=>progress='bad',e=>progress=e.name)`);
     const seq=e.drainNetwork(p).requests[0].sequence;
     const wrong=body.slice();wrong[0]=255;
     const r=failure==='digest'?response(wrong):failure==='cors'?response(body,'https://wrong.test'):failure==='url'?{...response(),url:'https://static.test/other'}:response();
     assert.equal(failure==='default'?e.completeNetwork(p,seq,r):e.completeLargeBinaryNetwork(p,seq,r),true);
     assert.equal(e.eval('progress'),'TypeError');
   }finally{e.dispose();}
 }
});
test('exact raw admission never opens another resource at the same static origin and normal cap stays 4MiB',async()=>{
 const e=await createEngine({pool:false});try{
   const p=newPolicy();e.configureNetwork(p);
   e.eval("globalThis.other='waiting';fetch('https://static.test/assets/not-allowed.wasm').then(()=>other='bad',e=>other=e.name)");
   assert.equal(e.drainNetwork(p).requests.length,0);assert.equal(e.eval('other'),'TypeError');
   e.eval("globalThis.ordinary='waiting';fetch('https://page.test/normal').then(()=>ordinary='bad',e=>ordinary=e.name)");
   const seq=e.drainNetwork(p).requests[0].sequence;
   assert.equal(e.completeNetwork(p,seq,{...response(),url:'https://page.test/normal'}),true);
   assert.equal(e.eval('ordinary'),'TypeError');
 }finally{e.dispose();}
});
