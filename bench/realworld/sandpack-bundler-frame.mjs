// Unmodified public Sandpack bundler entry (the one configured in the React
// documentation source). Standalone fixture at a cross-origin parent, not
// the React docs' still-dehydrated Sandpack component. Proves actual startup,
// registration and upstream console message protocol, not npm compilation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createEngine,restoreEngine,frameResolverHostEntry} from '../../src/index.js';

const base='https://786946de.sandpack-bundler-4bw.pages.dev/';
const parent='https://react.dev/learn/state-a-components-memory';
const origin=new URL(base).origin,dir=path.resolve('realworld-results/sandpack-bundler-frame');
const phase=process.argv[2];
assert.ok(['freeze','restore','compile-diagnostic'].includes(phase),'Usage: sandpack-bundler-frame.mjs freeze|restore|compile-diagnostic');
fs.mkdirSync(dir,{recursive:true});
const hash=value=>createHash('sha256').update(value).digest('hex');
const file=url=>path.join(dir,hash(url));
function headersAt(url){
 const lines=fs.readFileSync(file(url)+'.headers','utf8').trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
 const status=Number(lines.shift()?.match(/^HTTP\/\S+\s+(\d+)/)?.[1]);assert.equal(status,200,url);
 return lines.map(l=>{const i=l.indexOf(':');assert.ok(i>0,'invalid response header');return [l.slice(0,i),l.slice(i+1).trim()]});
}
function read(url){
 if(phase!=='restore'&&(process.env.STASIS_REALWORLD_REUSE_CACHE!=='1'||!fs.existsSync(file(url))||!fs.existsSync(file(url)+'.headers'))){
  const u=new URL(url);assert.equal(u.origin,origin);assert.equal(u.username,'');assert.equal(u.password,'');
  const p=spawnSync('curl',['--proto','=https','--max-time','20','--max-filesize','524288','-fsS','-D',file(url)+'.headers',url],{maxBuffer:525000,timeout:25000});
  assert.equal(p.status,0,url);fs.writeFileSync(file(url),p.stdout);
 }
 headersAt(url);return fs.readFileSync(file(url),'utf8');
}
const html=read(base);
const scripts=[...html.matchAll(/<script\s[^>]*src=["']([^"']+)["']/gi)].map(m=>new URL(m[1],base).href);
assert.ok(scripts.length>=2);
const resources=Object.fromEntries(scripts.map(src=>[src,read(src)]));
const hashes=Object.fromEntries([[base,hash(html)],...Object.entries(resources).map(([url,source])=>[url,hash(source)])]);
const headers=headersAt(base);
let resolverCalls=[];
const host=frameResolverHostEntry([base],url=>{resolverCalls.push(url);return {url,status:200,headers,html,resources,allowScripts:true}});
const messages=e=>e.eval('messages');
const replies=e=>messages(e).filter(m=>m.data?.type==='console').map(m=>{
 assert.equal(m.origin,origin);assert.equal(m.fromFrame,true);assert.equal(m.data.$id,'stasis-probe');assert.equal(m.data.codesandbox,true);assert.equal(m.data.error,false);
 assert.equal(m.data.result.length,1);return m.data.result[0];
});
function pump(e,count=8){for(let i=0;i<count;i++)e.tick();}
function evaluate(e){e.eval(`frame.contentWindow.postMessage({type:'evaluate',codesandbox:true,command:'globalThis.__stasisSandpackCounter=(globalThis.__stasisSandpackCounter||0)+1'},${JSON.stringify(origin)})`);}
if(phase==='compile-diagnostic'){
 // Bounded diagnostic only. Request the actual upstream compiler with a
 // dependency-free entry through its public message protocol. The current
 // frame policy deliberately does not expose nested Worker or IO.
 let clock=1000;const e=await createEngine({pool:false,host,clock:()=>clock});
 try{
  e.runScripts([],parent);
  e.eval(`globalThis.messages=[];globalThis.errors=[];console.error=(...a)=>errors.push(a.map(String));globalThis.frame=document.createElement('iframe');frame.src=${JSON.stringify(base)};
   frame.addEventListener('load',()=>messages.push({kind:'load'}));frame.addEventListener('error',()=>errors.push('frame error'));
   addEventListener('message',ev=>messages.push({data:ev.data,origin:ev.origin,fromFrame:ev.source===frame.contentWindow}));document.body.append(frame);`);
  for(let i=0;i<10;i++){clock+=100;e.tick();}
  assert.ok(messages(e).some(m=>m.data?.type==='initialized'&&m.origin===origin&&m.fromFrame));
  const probe={type:'compile',codesandbox:true,template:'react',modules:{
    package:{path:'/package.json',code:JSON.stringify({dependencies:{},main:'/index.js'})},
    index:{path:'/index.js',code:'document.querySelector("#root").textContent="Hello from Sandpack"'}
  }};
  e.eval(`frame.contentWindow.postMessage({type:'register-frame',id:'stasis-compile-probe'},${JSON.stringify(origin)});
    frame.contentWindow.postMessage(${JSON.stringify(probe)},${JSON.stringify(origin)})`);
  for(let i=0;i<60;i++){clock+=100;e.tick();}
  const observed=messages(e).filter(m=>m.origin===origin&&m.fromFrame&&m.data?.$id==='stasis-compile-probe').map(m=>m.data);
  const id=e.eval('__stasisFrameIds()[0].id'),heading=e.evalFrame(id,"document.querySelector('#root')?.textContent||''");
  assert.ok(observed.some(m=>m.type==='start'), 'upstream compile request did not reach bundler');
  const success=observed.some(m=>m.type==='success')&&heading==='Hello from Sandpack';
  console.log(JSON.stringify({phase,result:success?'COMPILE_OBSERVED':'COMPILE_NOT_PROVEN',turns:60,heading,
    status:observed.filter(m=>m.type==='status').map(m=>m.status),
    errors:observed.flatMap(m=>m.log||[]).filter(l=>l.method==='error').map(l=>l.data),
    resolverCalls,frameErrors:e.eval('errors')}));
 }finally{e.dispose();}
}else if(phase==='freeze'){
 const e=await createEngine({pool:false,host});
 try{
  e.runScripts([],parent);
  e.eval(`globalThis.messages=[];globalThis.errors=[];console.error=(...a)=>errors.push(a.map(String));globalThis.frame=document.createElement('iframe');frame.src=${JSON.stringify(base)};
   frame.addEventListener('load',()=>messages.push({kind:'load'}));frame.addEventListener('error',()=>errors.push('frame error'));
   addEventListener('message',ev=>messages.push({data:ev.data,origin:ev.origin,fromFrame:ev.source===frame.contentWindow}));document.body.append(frame);`);
  pump(e);
  const initial=messages(e).find(m=>m.data?.type==='initialized');
  assert.deepEqual(initial,{data:{$id:null,type:'initialized',codesandbox:true},origin,fromFrame:true});
  assert.ok(messages(e).some(m=>m.kind==='load'));
  assert.deepEqual(resolverCalls,[base]);assert.deepEqual(e.eval('errors'),[]);
  const id=e.eval('__stasisFrameIds()[0].id');assert.equal(e.evalFrame(id,'document.title'),'Sandpack Preview');
  e.eval(`globalThis.originalProxy=frame.contentWindow;frame.contentWindow.postMessage({type:'register-frame',id:'stasis-probe'},${JSON.stringify(origin)})`);
  evaluate(e);pump(e);assert.deepEqual(replies(e),[1]);
  evaluate(e);assert.deepEqual(replies(e),[1]);
  const bytes=e.snapshotFull();fs.writeFileSync(path.join(dir,'snapshot.bin'),bytes);
  fs.writeFileSync(path.join(dir,'meta.json'),JSON.stringify({pid:process.pid,id,hashes}));
  console.log(JSON.stringify({phase,pid:process.pid,id,hashes,scriptBytes:Object.fromEntries(Object.entries(resources).map(([u,s])=>[u,Buffer.byteLength(s)])),resolverCalls,bytes:bytes.length,replies:replies(e),pending:2}));
 }finally{e.dispose();}
}else{
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'meta.json'),'utf8'));
 assert.notEqual(process.pid,meta.pid);assert.deepEqual(hashes,meta.hashes);
 const t=performance.now(),e=await restoreEngine(fs.readFileSync(path.join(dir,'snapshot.bin')),{pool:false,host});
 const restoreMs=Math.round(performance.now()-t);
 try{
  assert.equal(e.eval('originalProxy===frame.contentWindow'),true);
  assert.equal(e.evalFrame(meta.id,'document.title'),'Sandpack Preview');
  assert.deepEqual(replies(e),[1]);pump(e);assert.deepEqual(replies(e),[1,2]);
  evaluate(e);pump(e);assert.deepEqual(replies(e),[1,2,3]);
  assert.equal(e.evalFrame(meta.id,'__stasisSandpackCounter'),3);
  assert.deepEqual(resolverCalls,[]);assert.deepEqual(e.eval('errors'),[]);
  console.log(JSON.stringify({phase,pid:process.pid,restoreMs,resolverCalls,replies:replies(e),result:'SANDPACK_BUNDLER_CONSOLE_COLD_PASS',scope:'actual standalone upstream bundler startup and console protocol; not React docs hydration or npm compilation'}));
 }finally{e.dispose();}
}
