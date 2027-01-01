import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine,restoreEngine,frameResolverHostEntry} from '../src/index.js';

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
 assert.throws(()=>make(cors,data(cors,'*',Buffer.alloc(1024*1024+1)))(doc),/invalid|exceeds/);
 assert.throws(()=>make(cors,data(cors,'*',undefined,{headers:[['access-control-allow-origin','*'],['vary','Cookie']]}))(doc),/public/);
 assert.throws(()=>make(cors,data(cors,'*',undefined,{headers:[['access-control-allow-origin','*'],['access-control-allow-origin','*']]}))(doc),/duplicate/);
 assert.throws(()=>make('https://u:p@cdn.example/private',data(cors,'*'))(doc),/credentials/);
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
