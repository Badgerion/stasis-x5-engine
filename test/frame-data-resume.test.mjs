import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine,restoreEngine,frameResolverHostEntry,createBaseImage,createPool,decodeHeader} from '../src/index.js';

const parent='https://parent.example/';
const doc='https://frame.example/page.html';
const same='https://frame.example/private-namespace.bin';
const cors='https://cdn.example/public.bin';
const onlyTuple='https://cdn.example/frame-origin.bin';
const data=(url,allowOrigin,body=Buffer.from([0,127,128,255]),extra={})=>({
 url,status:200,headers:[['content-type','application/octet-stream'],['x-private-header','unexposed'],['set-cookie','never'],...(allowOrigin?[['access-control-allow-origin',allowOrigin]]:[])],bodyBase64:body.toString('base64'),...extra
});
const fixture=url=>({url,status:200,headers:[['content-type','text/html']],html:'<p>Frame capture</p>',allowScripts:true,responseResources:{
 [same]:data(same,null),[cors]:data(cors,'*'),[onlyTuple]:data(onlyTuple,'https://frame.example')
}});
test('frame host capture validates exact URLs, anonymous public CORS, canonical body and limits',()=>{
 const make=(key,response)=>frameResolverHostEntry([doc],url=>({url,status:200,headers:[['content-type','text/html']],html:'<p>x</p>',responseResources:{[key]:response}})).__stasisResolveFrameDocument;
 assert.equal(make(cors,data(cors,'*'))(doc).responseResources[cors].bodyBase64,'AH+A/w==');
 assert.throws(()=>make(cors,data(cors,null))(doc),/CORS/);
 assert.throws(()=>make(cors,data(cors,'https://evil.example'))(doc),/CORS/);
 assert.throws(()=>make(cors,data(cors,'*',undefined,{url:same}))(doc));
 assert.throws(()=>make(cors,data(cors,'*',undefined,{status:302}))(doc));
 assert.throws(()=>make(cors,data(cors,'*',undefined,{bodyBase64:'YR=='}))(doc),/invalid/);
 assert.throws(()=>make(cors,data(cors,'*',Buffer.alloc(4*1024*1024+1)))(doc),/invalid|exceeds/);
 assert.throws(()=>make(cors,data(cors,'*',undefined,{headers:[['access-control-allow-origin','*'],['vary','Cookie']]}))(doc),/public/);
 assert.throws(()=>make(cors,data(cors,'*',undefined,{headers:[['access-control-allow-origin','*'],['access-control-allow-origin','*']]}))(doc),/duplicate/);
 assert.throws(()=>make('https://u:p@cdn.example/private',data(cors,'*'))(doc),/credentials/);
 assert.ok(make(cors,data(cors,'*',Buffer.alloc(2440000)))(doc).responseResources[cors].bodyBase64.length>1024*1024);
 const huge=Buffer.alloc(4*1024*1024);
 assert.throws(()=>frameResolverHostEntry([doc],url=>({url,status:200,headers:[['content-type','text/html']],html:'<p>x</p>',responseResources:{[cors]:data(cors,'*',huge),[onlyTuple]:data(onlyTuple,'*',huge)}})).__stasisResolveFrameDocument(doc),/capacity exceeded/);
 const out=make(cors,data(cors,'*'))(doc).responseResources[cors];
 assert.ok(!out.headers.some(([k])=>k==='set-cookie'));
});
const tick=(e,n=6)=>{for(let i=0;i<n;i++)e.tick();};
test('exact captured binary GET data stays frame-local, anonymous, CORS filtered and snapshotable',async()=>{
 let calls=0;const e=await createEngine({pool:false,host:frameResolverHostEntry([doc],url=>{calls++;return fixture(url)})});
 const dir=mkdtempSync(join(tmpdir(),'stasis-frame-data-'));
 try{
  e.runScripts([],parent);
  e.eval('globalThis.frames=[false,true].map(opaque=>{const f=document.createElement("iframe");if(opaque)f.setAttribute("sandbox","allow-scripts");f.src="'+doc+'";document.body.append(f);return f;});');
  tick(e);const [one,two]=e.eval('__stasisFrameIds()').map(f=>f.id);assert.equal(calls,2);
  const body='globalThis.log=[];globalThis.read=async(u,o)=>{try{const r=await fetch(u,o);log.push([r.type,r.url,Array.from(new Uint8Array(await r.arrayBuffer())),r.headers.get("x-private-header"),r.headers.get("set-cookie")]);}catch(e){log.push(e.name);}};';
  e.evalFrame(one,body+'read('+JSON.stringify(same)+');read('+JSON.stringify(cors)+');read('+JSON.stringify(onlyTuple)+');');
  e.evalFrame(two,body+'read('+JSON.stringify(same)+');read('+JSON.stringify(cors)+');read('+JSON.stringify(onlyTuple)+');');
  tick(e);
  assert.deepEqual(e.evalFrame(one,'log'),[['basic',same,[0,127,128,255],'unexposed',null],['cors',cors,[0,127,128,255],null,null],['cors',onlyTuple,[0,127,128,255],null,null]]);
  assert.deepEqual(e.evalFrame(two,'log'),['SecurityError','SecurityError',['cors',cors,[0,127,128,255],null,null]]);
  e.evalFrame(one,'read('+JSON.stringify(cors)+',{method:"POST"});read('+JSON.stringify(cors)+',{credentials:"include"});read('+JSON.stringify(cors)+',{headers:{"authorization":"fake"}});read('+JSON.stringify(cors)+',{mode:"same-origin"});read("https://cdn.example/nope");');
  tick(e);assert.deepEqual(e.evalFrame(one,'log.slice(-5)'),Array(5).fill('SecurityError'));
  assert.equal(e.evalFrame(one,'typeof __stasisNetworkDrain'),'undefined');
  e.evalFrame(one,'globalThis.denied=null;try{new XMLHttpRequest()}catch(e){denied=e.name}');
  assert.equal(e.evalFrame(one,'denied'),'SecurityError');
  // Application pending message and local capture survive independently
  // of the future host's narrowed frame authorization.
  e.evalFrame(one,'addEventListener("message",e=>read(e.data));');
  e.eval('frames[0].contentWindow.postMessage('+JSON.stringify(cors)+',"*")');
  const file=join(dir,'frame.bin');writeFileSync(file,e.snapshotFull());
  const child='import fs from "node:fs";import assert from "node:assert/strict";import {restoreEngine,frameResolverHostEntry} from '+JSON.stringify(new URL('../src/index.js',import.meta.url).href)+';let calls=0;const e=await restoreEngine(fs.readFileSync('+JSON.stringify(file)+'),{pool:false,host:frameResolverHostEntry([],u=>{calls++;return null})});for(let i=0;i<4;i++)e.tick();assert.deepEqual(e.evalFrame('+one+',"log.at(-1)"),'+JSON.stringify(['cors',cors,[0,127,128,255],null,null])+');assert.equal(calls,0);e.dispose();';
  const p=spawnSync(process.execPath,['--input-type=module','-e',child],{encoding:'utf8',timeout:45000});
  assert.equal(p.status,0,p.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true})}
});

test('captured frame response read budget persists on snapshot restore',async()=>{
 const host=frameResolverHostEntry([doc],fixture),e=await createEngine({pool:false,host});
 try {
  e.runScripts([],parent);e.eval('globalThis.f=document.createElement("iframe");f.src='+JSON.stringify(doc)+';document.body.append(f)');
  tick(e);const id=e.eval('__stasisFrameIds()[0].id');
  e.evalFrame(id,'globalThis.count=0;globalThis.denied=0;globalThis.read=()=>fetch('+JSON.stringify(cors)+').then(r=>count++,e=>denied++);for(let i=0;i<127;i++)read();true');
  tick(e);assert.deepEqual(e.evalFrame(id,'[count,denied]'),[127,0]);
  const frozen=e.snapshotFull();const restored=await restoreEngine(frozen,{pool:false,host:frameResolverHostEntry([],()=>null)});
  try {
   restored.evalFrame(id,'read();read();true');tick(restored);
   assert.deepEqual(restored.evalFrame(id,'[count,denied]'),[128,1]);
  }finally{restored.dispose();}
 }finally{e.dispose();}
});

test('same retained pool: separate tenants keep exact frame source, data and queued worker state across repeated lease changes',async()=>{
 const entry='https://frame.example/tenant-worker.js', counts={A:0,B:0,C:0};
 const makeHost=tenant=>({...frameResolverHostEntry([doc],url=>{counts[tenant]++;return {
   url,status:200,headers:[['content-type','text/html']],html:'<p>'+tenant+'</p>',allowScripts:true,
   workerResources:{[entry]:`let n=0;onmessage=e=>postMessage([${JSON.stringify(tenant)},++n,e.data]);`},
   responseResources:{[same]:data(same,null,Buffer.from(tenant))}
 }}),tenant:()=>tenant});
 const hostA=makeHost('A'),hostB=makeHost('B'),hostC=makeHost('C');
 const base=await createBaseImage({host:hostA,pool:false});
 const pool=createPool({size:1,host:hostA,base});await pool.warmup();
 const checkpoints=new Map(),tenantTimes=[];let active;
 try {
  for(const [tenant,host] of [['A',hostA],['B',hostB],['C',hostC]]){
   const before=performance.now();active=await pool.fork({host});assert.equal(active.eval('tenant()'),tenant);
   assert.equal(active.eval('typeof leaseMarker'), 'undefined');assert.deepEqual(active.eval('__stasisFrameIds()'),[]);
   active.runScripts([],parent);active.eval(`globalThis.leaseMarker=tenant();localStorage.setItem('marker',leaseMarker);const f=document.createElement('iframe');f.src=${JSON.stringify(doc)};document.body.append(f);`);
   tick(active);const id=active.eval('__stasisFrameIds()[0].id');
   active.evalFrame(id,`globalThis.replies=[];globalThis.w=new Worker(${JSON.stringify(entry)});w.onmessage=e=>replies.push(e.data);w.postMessage('first');globalThis.read=()=>fetch(${JSON.stringify(same)}).then(r=>r.text()).then(v=>reply=v);globalThis.reply='';read();`);
   tick(active);assert.deepEqual(active.evalFrame(id,'[reply,replies]'),[tenant,[[tenant,1,'first']]]);
   active.evalFrame(id,'w.postMessage("pending")');
   const snapshot=active.snapshot();checkpoints.set(tenant,{snapshot,id});tenantTimes.push({tenant,freezeBytes:snapshot.length,guestBytes:decodeHeader(snapshot).memorySize,setupMs:Math.round(performance.now()-before)});
   active.dispose();active=undefined;
  }
  for(const [tenant,other] of [['C','A'],['A','B'],['B','C']]){
   const before=performance.now(),{snapshot,id}=checkpoints.get(tenant);
   // Restore trusted own snapshot under narrowed exact host table: no new
   // document is permitted and no old resolver callback can be invoked.
   const narrowed={...frameResolverHostEntry([],()=>{throw new Error('resolver must not run')}),tenant:()=>tenant};
   active=await pool.restore(snapshot,{host:narrowed});tick(active);
   assert.deepEqual(active.eval('[leaseMarker,localStorage.getItem("marker"),tenant()]'),[tenant,tenant,tenant]);
   active.evalFrame(id,'w.postMessage("continued");read();');tick(active);
   assert.deepEqual(active.evalFrame(id,'[reply,replies]'),[tenant,[[tenant,1,'first'],[tenant,2,'pending'],[tenant,3,'continued']]]);
   assert.equal(active.evalFrame(id,`replies.some(r=>r[0]===${JSON.stringify(other)})`),false);
   tenantTimes.find(x=>x.tenant===tenant).restoreMs=Math.round(performance.now()-before);
   active.dispose();active=undefined;
  }
  assert.deepEqual(counts,{A:1,B:1,C:1});
  const stats=pool.stats();assert.equal(stats.idle,1);assert.equal(stats.totalInstances,1);assert.equal(stats.fallbacks,0);assert.ok(stats.hits>=6);
  console.log('three-tenant frame-worker-data lease measurements',JSON.stringify({tenants:tenantTimes,retainedBytes:stats.estimatedMemoryBytes,hits:stats.hits}));
 }finally{active?.dispose();pool.dispose()}
});

test('frame capture admission rejects aggregate sources and exact escaped JSON size before transport',()=>{
 const frame=extra=>frameResolverHostEntry([doc],url=>({url,status:200,headers:[['content-type','text/html']],html:'<p>ok</p>',...extra})).__stasisResolveFrameDocument(doc);
 assert.throws(()=>frame({html:'x'.repeat(512*1024+1)}),/512 KiB/);
 assert.throws(()=>frame({html:'\0'.repeat(100000)}),/512 KiB/); // encoded JSON > raw byte count
 const script='x'.repeat(6*1024*1024);
 assert.throws(()=>frame({workerResources:{[same+'?1']:script,[same+'?2']:script,[same+'?3']:script}}),/16 MiB/);
 const body=Buffer.alloc(1024*1024);
 assert.throws(()=>frame({responseResources:Object.fromEntries(Array.from({length:7},(_,i)=>[same+'?'+i,data(same+'?'+i,null,body)]))}),/capacity/);
});

test('2.44 MB bounded public captured module body survives a frame restore without expanding egress',async()=>{
 const url='https://cdn.example/large-public.bin',bytes=Buffer.alloc(2440000,0x5a);bytes[0]=1;bytes[bytes.length-1]=255;
 const host=frameResolverHostEntry([doc],u=>({url:u,status:200,headers:[['content-type','text/html']],html:'<p>Frame</p>',allowScripts:true,responseResources:{[url]:data(url,'*',bytes)}}));
 const e=await createEngine({pool:false,host});
 let r;
 try{
  e.runScripts([],parent);e.eval('globalThis.f=document.createElement("iframe");f.src='+JSON.stringify(doc)+';document.body.append(f)');tick(e);
  const id=e.eval('__stasisFrameIds()[0].id');
  e.evalFrame(id,`globalThis.values=[];globalThis.read=async()=>{const result=await fetch(${JSON.stringify(url)});const b=new Uint8Array(await result.arrayBuffer());values.push([b.length,b[0],b[b.length-1],result.type]);};read();true`);tick(e);
  assert.deepEqual(e.evalFrame(id,'values'),[[2440000,1,255,'cors']]);
  e.evalFrame(id,"addEventListener('message',()=>read())");
  e.eval("f.contentWindow.postMessage('read','*')");
  const snap=e.snapshotFull();e.dispose();
  r=await restoreEngine(snap,{pool:false,host:frameResolverHostEntry([],()=>null)});tick(r);
  assert.deepEqual(r.evalFrame(id,'values'),[[2440000,1,255,'cors'],[2440000,1,255,'cors']]);
  r.evalFrame(id,`fetch(${JSON.stringify(url)},{credentials:'include'}).catch(e=>values.push(e.name));true`);tick(r);
  assert.equal(r.evalFrame(id,'values.at(-1)'),'SecurityError');
 }finally{if(r)r.dispose();e.dispose();}
});

test('native split frame bootstrap retains aggregate UTF-8 source limit',async()=>{
 const e=await createEngine();
 try{
  const errors=e.eval(`[ [' '.repeat(600*1024),' '.repeat(600*1024)], ['é'.repeat(300*1024),'é'.repeat(300*1024)] ].map(([first,second])=>{
   try{__stasisNativeFrameCreate('https://frame.example/','',first,false,'{}',second);return 'unexpected';}
   catch(e){return [e.name,e.message];}
  })`);
  assert.deepEqual(errors,[['RangeError','frame bootstrap exceeds capacity'],['RangeError','frame bootstrap exceeds capacity']]);
  assert.deepEqual(e.eval('__stasisFrameIds()'),[]);
 }finally{e.dispose();}
});
