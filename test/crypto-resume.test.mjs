import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,createBaseImage,NetworkPolicy} from '../src/index.js';

test('Web Crypto entropy is real, bounded and operates only on the supplied integer array view', async()=>{
 const e=await createEngine({pool:false});
 try {
  const v=e.eval(`(()=>{
   const a=new Uint8Array(40);a.fill(7);
   const window=a.subarray(4,36);
   const same=crypto.getRandomValues(window)===window;
   const names=[];for(const x of [new Float32Array(4),new DataView(new ArrayBuffer(4)),new Uint8Array(65537)]) {
     try{crypto.getRandomValues(x);names.push('missing error')}catch(e){names.push(e.name)}
   }
   return {same,outer:[...a.slice(0,4),...a.slice(36)],middle:Array.from(window),names,uuid:crypto.randomUUID(),instance:crypto instanceof Crypto};
  })()`);
  assert.equal(v.same,true);assert.equal(v.instance,true);
  assert.deepEqual(v.outer,new Array(8).fill(7));assert.notDeepEqual(v.middle,new Array(32).fill(7));
  assert.deepEqual(v.names,['TypeMismatchError','TypeMismatchError','QuotaExceededError']);
  assert.match(v.uuid,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(e.eval("typeof crypto.subtle"),"undefined");
 }finally{e.dispose()}
});

test('fresh entropy after snapshot restoration and multiple forks',async()=>{
 const base=await createBaseImage({pool:false});
 const e=await createEngine({base,pool:false});
 const before=e.eval("globalThis.initialUuid=crypto.randomUUID()");
 const snapshot=e.snapshotFull();e.dispose();
 const a=await restoreEngine(snapshot,{pool:false}),b=await restoreEngine(snapshot,{pool:false});
 try {
  assert.equal(a.eval('initialUuid'),before);assert.equal(b.eval('initialUuid'),before);
  const u=a.eval('crypto.randomUUID()'),v=b.eval('crypto.randomUUID()');
  assert.equal(new Set([u,v,before]).size,3);
 } finally { a.dispose();b.dispose() }
});

const known={
 'SHA-1':'a9993e364706816aba3e25717850c26c9cd0d89d',
 'SHA-256':'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
 'SHA-384':'cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7',
 'SHA-512':'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f'
};
const secure=e=>e.configureNetwork(new NetworkPolicy('https://crypto.example/','crypto-fixture'));
const tick=(e,n)=>{for(let i=0;i<n;i++)e.tick();};

test('digest actual NIST hashes, exact BufferSource copies, errors and asynchronous results',async()=>{
 const e=await createEngine({pool:false});
 try {
  secure(e);
  assert.deepEqual(e.eval("[isSecureContext,crypto.subtle===crypto.subtle,crypto.subtle instanceof SubtleCrypto,Object.prototype.toString.call(crypto.subtle),typeof crypto.subtle.encrypt]"),[true,true,true,'[object SubtleCrypto]','undefined']);
  e.eval(`globalThis.out={};globalThis.errors={};globalThis.hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
   for(const name of ['SHA-1','SHA-256','SHA-384','SHA-512']) {
     const a=new Uint8Array([9,97,98,99,9]);const ref=a.subarray(1,4);
     const p=crypto.subtle.digest({name:name.toLowerCase()},ref);p.then(b=>out[name]=hex(b),e=>out[name]=e.name);a.fill(0);
   }
   const b=new Uint8Array([0,97,98,99,0]);crypto.subtle.digest('sha-256',new DataView(b.buffer,1,3)).then(b=>out.view=hex(b));b.fill(0);
   const invalid={algorithm:()=>crypto.subtle.digest('AES-GCM',new Uint8Array()),missing:()=>crypto.subtle.digest({},new Uint8Array()),invalid:()=>crypto.subtle.digest('SHA-256',[]),large:()=>crypto.subtle.digest('SHA-256',new Uint8Array(262145)),resizable:()=>crypto.subtle.digest('SHA-256',new ArrayBuffer(4,{maxByteLength:8})),receiver:()=>crypto.subtle.digest.call({},'SHA-256',new Uint8Array())};
   for(const [key,f] of Object.entries(invalid)){const p=f();p.then(()=>errors[key]='unexpected pass',e=>errors[key]=e.name)}
   true`);
  assert.deepEqual(e.eval('out'),{});
  tick(e,15);
  assert.deepEqual(e.eval('out'),{...known,view:known['SHA-256']});
  assert.deepEqual(e.eval('errors'),{algorithm:'NotSupportedError',missing:'TypeError',invalid:'TypeError',large:'QuotaExceededError',resizable:'TypeError',receiver:'TypeError'});
 }finally{e.dispose()}
});

test('digest queue admission bound is deterministic, pending promises survive full cold process',async()=>{
 const {spawnSync}=await import('node:child_process');
 const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const e=await createEngine({pool:false}),dir=mkdtempSync(join(tmpdir(),'stasis-digest-'));
 try {
  secure(e);
  const url='https://crypto.example/';
  e.runScripts([],url);
  e.registerModules({[url+'worker.js']:`let saved=crypto.subtle;postMessage(['ready',isSecureContext,saved instanceof SubtleCrypto]);onmessage=()=>{let p=saved.digest('sha-256',new Uint8Array([97,98,99]));postMessage('queued');p.then(b=>postMessage(['digest',saved===crypto.subtle,p instanceof Promise,Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('')]));};`},url);
  e.eval(`globalThis.events=[];globalThis.w=new Worker('worker.js');w.onmessage=e=>events.push(e.data);globalThis.oldW=w;true`);
  tick(e,5);
  assert.deepEqual(e.eval('events'),[['ready',true,true]]);
  e.eval(`globalThis.saved=crypto.subtle;globalThis.savedCrypto=crypto;globalThis.done=[];let a=new Uint8Array([97,98,99]);globalThis.savedPromise=crypto.subtle.digest('sha-256',a);savedPromise.then(b=>done.push(Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('')));a.fill(0);
   for(let i=0;i<15;i++)crypto.subtle.digest('SHA-1',new Uint8Array()).then(()=>done.push('extra'));
   crypto.subtle.digest('SHA-1',new Uint8Array()).catch(e=>globalThis.quota=e.name);w.postMessage(null);true`);
  for(let i=0;i<5;i++)e.eval('__stasisDrainWorkerPressure()');
  assert.deepEqual(e.eval('events'),[['ready',true,true],'queued']);
  assert.deepEqual(e.eval('done'),[]);
  const file=join(dir,'snapshot.bin');writeFileSync(file,e.snapshotFull());
  const code=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false});
  assert.deepEqual(e.eval('[saved===crypto.subtle,savedCrypto===crypto,savedPromise instanceof Promise,oldW===w,isSecureContext]'),[true,true,true,true,true]);
  assert.deepEqual(e.eval('done'),[]);for(let i=0;i<40;i++)e.tick();
  assert.equal(e.eval('done[0]'),${JSON.stringify(known['SHA-256'])});assert.equal(e.eval('done.length'),16);assert.equal(e.eval('quota'),'QuotaExceededError');
  assert.deepEqual(e.eval('events.at(-1)'),['digest',true,true,${JSON.stringify(known['SHA-256'])}]);e.dispose();`;
  const child=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',timeout:90000});
  assert.equal(child.status,0,child.stderr||String(child.error));
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true})}
});

test('digest realm exposure respects configured secure and insecure document/worker/frame owners',async()=>{
 for(const trusted of [true,false]){
  const e=await createEngine({pool:false});
  try{
   const base=(trusted?'https':'http')+'://crypto.example/';
   e.configureNetwork(new NetworkPolicy(base,'crypto-fixture'));e.runScripts([],base);
   e.registerModules({[base+'worker.js']:`postMessage([isSecureContext,crypto instanceof Crypto,typeof crypto.subtle,typeof SubtleCrypto]);`},base);
   e.eval(`globalThis.results=[];globalThis.w=new Worker('worker.js');w.onmessage=e=>results.push(e.data);const f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts');f.srcdoc='<p>isolated</p>';document.body.append(f);true`);
   tick(e,8);
   const id=e.eval('__stasisFrameIds()')[0].id;
   const expected=[trusted,true,trusted?'object':'undefined',trusted?'function':'undefined'];
   assert.deepEqual(e.eval('results'),[expected]);
   assert.deepEqual(e.evalFrame(id,'[isSecureContext,crypto instanceof Crypto,typeof crypto.subtle,typeof SubtleCrypto]'),expected);
   if(trusted){
    e.evalFrame(id,`globalThis.saved=crypto.subtle;globalThis.result=null;saved.digest('SHA-256',new Uint8Array([97,98,99])).then(b=>result=Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join(''));true`);
    assert.equal(e.evalFrame(id,'result'),null);
    const image=e.snapshotFull(),r=await restoreEngine(image,{pool:false});
    try{tick(r,6);assert.equal(r.evalFrame(id,'result'),known['SHA-256']);assert.equal(r.evalFrame(id,'saved===crypto.subtle'),true);}finally{r.dispose()}
   }
  }finally{e.dispose()}
 }
});

test('maximum digest and aggregate queue limits preserve correct SHA-512 results',async()=>{
 const {createHash}=await import('node:crypto');
 const e=await createEngine({pool:false});
 try{
  secure(e);
  const expected=createHash('sha512').update(Buffer.alloc(262144,7)).digest('hex');
  e.eval(`globalThis.out=[];for(let i=0;i<5;i++)crypto.subtle.digest('SHA-512',new Uint8Array(262144).fill(7)).then(b=>out.push(Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('')),err=>out.push(err.name));true`);
  tick(e,8);
  assert.deepEqual(e.eval('out'),['QuotaExceededError',...Array(4).fill(expected)]);
 }finally{e.dispose()}
});
