// Unmodified public Sandpack bundler entry (the one configured in the React
// documentation source). Standalone fixture at a cross-origin parent, not
// the React docs' still-dehydrated Sandpack component. Proves actual startup,
// registration, upstream console protocol, and a separate actual compile gate.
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
assert.ok(['freeze','restore','compile-diagnostic','compile-freeze','compile-restore'].includes(phase),'Usage: sandpack-bundler-frame.mjs freeze|restore|compile-diagnostic|compile-freeze|compile-restore');
const compilePhase=phase.startsWith('compile-'),restoring=phase.endsWith('restore');
fs.mkdirSync(dir,{recursive:true});
const hash=value=>createHash('sha256').update(value).digest('hex');
const file=url=>path.join(dir,hash(url));
function headersAt(url){
 const lines=fs.readFileSync(file(url)+'.headers','utf8').trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
 const status=Number(lines.shift()?.match(/^HTTP\/\S+\s+(\d+)/)?.[1]);assert.equal(status,200,url);
 return lines.map(l=>{const i=l.indexOf(':');assert.ok(i>0,'invalid response header');return [l.slice(0,i),l.slice(i+1).trim()]});
}
function read(url,limit=524288){
 if(!restoring&&(process.env.STASIS_REALWORLD_REUSE_CACHE!=='1'||!fs.existsSync(file(url))||!fs.existsSync(file(url)+'.headers'))){
  const u=new URL(url);assert.equal(u.origin,origin);assert.equal(u.username,'');assert.equal(u.password,'');
  const p=spawnSync('curl',['--proto','=https','--max-time','20','--max-filesize',String(limit),'-fsS','-D',file(url)+'.headers',url],{maxBuffer:limit+1024,timeout:25000});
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
const workerResources=compilePhase?Object.fromEntries(['babel-worker.2693c117.js','babel-worker.runtime.018031fb.js','babel.c9f0a191.js','babel.1255bdd3.js'].map(path=>{const url=new URL(path,base).href;return [url,read(url,8*1024*1024)]})):{};
if(compilePhase)console.log(JSON.stringify({workerSources:Object.fromEntries(Object.entries(workerResources).map(([u,s])=>[u,{bytes:Buffer.byteLength(s),sha256:hash(s)}]))}));
let resolverCalls=[];
const dataUrls=[
 'https://sandpack-cdn-staging.blazingly.io/dep_tree/NSh7ImNvcmUtanMiOiIzLjIyLjciLCJyZWFjdC1yZWZyZXNoIjoiXjAuMTEuMCJ9KQ==',
 'https://sandpack-cdn-staging.blazingly.io/package/NShjb3JlLWpzQDMuMjIuNyk=',
 'https://sandpack-cdn-staging.blazingly.io/package/NShyZWFjdC1yZWZyZXNoQDAuMTEuMCk='
];
function captureData(url){
 assert.ok(dataUrls.includes(url),'only explicitly approved exact public data captures');
 const f=file(url);
 if(!restoring&&(process.env.STASIS_REALWORLD_REUSE_CACHE!=='1'||!fs.existsSync(f)||!fs.existsSync(f+'.headers'))){
  const p=spawnSync('curl',['--proto','=https','--max-time','25','--max-filesize','1048576','-H','Origin: '+origin,'-fsS','-D',f+'.headers',url],{maxBuffer:1049600,timeout:30000});
  assert.equal(p.status,0,url);fs.writeFileSync(f,p.stdout);
 }
 return {url,status:200,headers:headersAt(url),bodyBase64:fs.readFileSync(f).toString('base64')};
}
const responseResources=compilePhase?Object.fromEntries(dataUrls.map(url=>[url,captureData(url)])):{};
if(compilePhase)console.log(JSON.stringify({dataSources:Object.fromEntries(Object.entries(responseResources).map(([u,v])=>[u,{bytes:Buffer.from(v.bodyBase64,'base64').length,sha256:hash(Buffer.from(v.bodyBase64,'base64'))}]))}));
const host=frameResolverHostEntry(compilePhase&&restoring?[]:[base],url=>{resolverCalls.push(url);return {url,status:200,headers,html,resources,workerResources,responseResources,allowScripts:true}});
const messages=e=>e.eval('messages');
const replies=e=>messages(e).filter(m=>m.data?.type==='console').map(m=>{
 assert.equal(m.origin,origin);assert.equal(m.fromFrame,true);assert.equal(m.data.$id,'stasis-probe');assert.equal(m.data.codesandbox,true);assert.equal(m.data.error,false);
 assert.equal(m.data.result.length,1);return m.data.result[0];
});
function pump(e,count=8){for(let i=0;i<count;i++)e.tick();}
function evaluate(e){e.eval(`frame.contentWindow.postMessage({type:'evaluate',codesandbox:true,command:'globalThis.__stasisSandpackCounter=(globalThis.__stasisSandpackCounter||0)+1'},${JSON.stringify(origin)})`);}
function compileProbe(label){
 const code='const root=document.querySelector("#root");root.innerHTML='+JSON.stringify('<h1>'+label+'</h1><button>0</button>')+';let n=0;const button=root.querySelector("button");button.addEventListener("click",()=>button.textContent=String(++n));if(module.hot)module.hot.accept();';
 return {type:'compile',codesandbox:true,template:'react',modules:{
   package:{path:'/package.json',code:JSON.stringify({dependencies:{},main:'/index.js'})},
   index:{path:'/index.js',code}
 }};
}
function protocolMessages(e){return messages(e).filter(m=>m.origin===origin&&m.fromFrame&&m.data?.$id==='stasis-compile-probe').map(m=>m.data);}
const compiledState=(e,id)=>e.evalFrame(id,"({heading:document.querySelector('#root h1')?.textContent,button:document.querySelector('#root button')?.textContent})");
function compileErrors(e){return protocolMessages(e).flatMap(m=>m.log||[]).filter(l=>l.method==='error').map(l=>l.data);}
function compiledPump(e,advance,checkpointErrors){
 advance();
 try{e.tick();return true;}catch(err){if(!/microtask checkpoint limit exceeded/.test(String(err)))throw err;checkpointErrors.push(String(err));return false;}
}
function awaitCompile(e,id,label,previous,advance,checkpointErrors){
 e.eval('frame.contentWindow.postMessage('+JSON.stringify(compileProbe(label))+','+JSON.stringify(origin)+')');
 for(let i=0;i<300;i++){
   if(!compiledPump(e,advance,checkpointErrors)||i%5!==4)continue;
   const observed=protocolMessages(e),done=observed.filter(m=>m.type==='success').length;
   if(done>previous){
     assert.equal(compiledState(e,id).heading,label);
     assert.equal(compiledState(e,id).button,'0');
     assert.equal(observed.filter(m=>m.type==='done').at(-1).compilatonError,false);
     assert.deepEqual(compileErrors(e),[]);return i+1;
   }
 }
 throw Error('actual Sandpack compile not proven: '+JSON.stringify({state:compiledState(e,id),status:protocolMessages(e).filter(m=>m.type==='status').map(m=>m.status),errors:compileErrors(e)}));
}
const captureHashes={...hashes,...Object.fromEntries(Object.entries(workerResources).map(([u,v])=>[u,hash(v)])),...Object.fromEntries(Object.entries(responseResources).map(([u,v])=>[u,hash(Buffer.from(v.bodyBase64,'base64'))]))};
if(phase==='compile-freeze'){
 let clock=1000;const e=await createEngine({pool:false,host,clock:()=>clock});const checkpointErrors=[],advance=()=>clock+=100;
 try{
  e.runScripts([],parent);
  e.eval("globalThis.messages=[];globalThis.errors=[];console.error=(...a)=>errors.push(a.map(String));globalThis.frame=document.createElement('iframe');frame.src="+JSON.stringify(base)+";frame.addEventListener('load',()=>messages.push({kind:'load'}));frame.addEventListener('error',()=>errors.push('frame error'));addEventListener('message',ev=>messages.push({data:ev.data,origin:ev.origin,fromFrame:ev.source===frame.contentWindow}));document.body.append(frame);");
  for(let i=0;i<10;i++)compiledPump(e,advance,checkpointErrors);
  assert.ok(messages(e).some(m=>m.data?.type==='initialized'&&m.origin===origin&&m.fromFrame));
  const id=e.eval('__stasisFrameIds()[0].id');
  e.eval("globalThis.originalProxy=frame.contentWindow;frame.contentWindow.postMessage({type:'register-frame',id:'stasis-compile-probe'},"+JSON.stringify(origin)+");");
  const turns=awaitCompile(e,id,'Sandpack initial',0,advance,checkpointErrors);
  e.evalFrame(id,"globalThis.originalButton=document.querySelector('#root button');originalButton.click();true");
  assert.deepEqual(compiledState(e,id),{heading:'Sandpack initial',button:'1'});
  const command="document.querySelector('#root button').click();document.querySelector('#root button').textContent";
  e.eval('frame.contentWindow.postMessage('+JSON.stringify({type:'evaluate',codesandbox:true,command})+','+JSON.stringify(origin)+')');
  assert.equal(compiledState(e,id).button,'1');
  assert.deepEqual(resolverCalls,[base]);assert.deepEqual(e.eval('errors'),[]);
  const bytes=e.snapshotFull();fs.writeFileSync(path.join(dir,'compiled-snapshot.bin'),bytes);
  fs.writeFileSync(path.join(dir,'compiled-meta.json'),JSON.stringify({pid:process.pid,id,clock,captureHashes}));
  console.log(JSON.stringify({phase,result:'SANDPACK_FULL_COMPILE_PASS',turns,state:compiledState(e,id),checkpointErrors,bytes:bytes.length,resolverCalls,pendingClick:true}));
 }finally{e.dispose();}
}else if(phase==='compile-restore'){
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'compiled-meta.json'),'utf8'));assert.notEqual(meta.pid,process.pid);assert.deepEqual(meta.captureHashes,captureHashes);
 let clock=meta.clock;const checkpointErrors=[],advance=()=>clock+=100;
 const t=performance.now(),e=await restoreEngine(fs.readFileSync(path.join(dir,'compiled-snapshot.bin')),{pool:false,host,clock:()=>clock});
 const restoreMs=Math.round(performance.now()-t),id=meta.id;
 try{
  assert.equal(e.eval('originalProxy===frame.contentWindow'),true);
  assert.equal(e.evalFrame(id,"originalButton===document.querySelector('#root button')"),true);
  assert.deepEqual(compiledState(e,id),{heading:'Sandpack initial',button:'1'});
  for(let i=0;i<8;i++)compiledPump(e,advance,checkpointErrors);
  assert.deepEqual(compiledState(e,id),{heading:'Sandpack initial',button:'2'});
  e.evalFrame(id,"originalButton.click();true");assert.equal(compiledState(e,id).button,'3');
  console.log(JSON.stringify({phase:'cold-interaction',restoreMs,state:compiledState(e,id),resolverCalls}));
  const turns=awaitCompile(e,id,'Sandpack restored',1,advance,checkpointErrors);
  e.evalFrame(id,"document.querySelector('#root button').click();true");
  assert.deepEqual(compiledState(e,id),{heading:'Sandpack restored',button:'1'});
  assert.deepEqual(resolverCalls,[]);assert.deepEqual(e.eval('errors'),[]);
  console.log(JSON.stringify({phase,result:'SANDPACK_FULL_COMPILE_COLD_PASS',restoreMs,turns,state:compiledState(e,id),checkpointErrors,resolverCalls,scope:'actual standalone upstream bundler, Babel, dependency captures, DOM evaluation, preserved click closure and recompilation'}));
 }finally{e.dispose();}
}else if(phase==='compile-diagnostic'){
 // Bounded diagnostic only. Request the actual upstream compiler with a
 // dependency-free entry through its public message protocol. The current
 // worker source is separately captured by exact public URL. No ambient IO.
 let clock=1000;const e=await createEngine({pool:false,host,clock:()=>clock});
 try{
  e.runScripts([],parent);
  e.eval(`globalThis.messages=[];globalThis.errors=[];console.error=(...a)=>errors.push(a.map(String));globalThis.frame=document.createElement('iframe');frame.src=${JSON.stringify(base)};
   frame.addEventListener('load',()=>messages.push({kind:'load'}));frame.addEventListener('error',()=>errors.push('frame error'));
   addEventListener('message',ev=>messages.push({data:ev.data,origin:ev.origin,fromFrame:ev.source===frame.contentWindow}));document.body.append(frame);`);
  for(let i=0;i<10;i++){clock+=100;e.tick();}
  assert.ok(messages(e).some(m=>m.data?.type==='initialized'&&m.origin===origin&&m.fromFrame));
  const frameId=e.eval('__stasisFrameIds()[0].id');
  e.evalFrame(frameId,"globalThis.frameRequests=[];globalThis.originalFrameFetch=fetch;globalThis.fetch=(input,init)=>{frameRequests.push({url:String(input?.url||input),method:String(init?.method||input?.method||'GET')});return originalFrameFetch(input,init)};true");
  const probe={type:'compile',codesandbox:true,template:'react',modules:{
    package:{path:'/package.json',code:JSON.stringify({dependencies:{},main:'/index.js'})},
    index:{path:'/index.js',code:'document.querySelector("#root").textContent="Hello from Sandpack"'}
  }};
  e.eval(`frame.contentWindow.postMessage({type:'register-frame',id:'stasis-compile-probe'},${JSON.stringify(origin)});
    frame.contentWindow.postMessage(${JSON.stringify(probe)},${JSON.stringify(origin)})`);
  const checkpointErrors=[];
  for(let i=0;i<120;i++){clock+=100;try{e.tick();}catch(err){if(!/microtask checkpoint limit exceeded/.test(String(err)))throw err;checkpointErrors.push(String(err));}}
  const observed=messages(e).filter(m=>m.origin===origin&&m.fromFrame&&m.data?.$id==='stasis-compile-probe').map(m=>m.data);
  const id=e.eval('__stasisFrameIds()[0].id'),heading=e.evalFrame(id,"document.querySelector('#root')?.textContent||''");
  assert.ok(observed.some(m=>m.type==='start'), 'upstream compile request did not reach bundler');
  const success=observed.some(m=>m.type==='success')&&heading==='Hello from Sandpack';
  const diagnostics=observed.filter(m=>!['log','status','start'].includes(m.type)).map(m=>({type:m.type,keys:Object.keys(m),message:m.message,error:m.error,errors:m.errors,path:m.path}));
  console.log(JSON.stringify({phase,result:success?'COMPILE_OBSERVED':'COMPILE_NOT_PROVEN',turns:120,heading,checkpointErrors,diagnostics,
    status:observed.filter(m=>m.type==='status').map(m=>m.status),
    errors:observed.flatMap(m=>m.log||[]).filter(l=>l.method==='error').map(l=>l.data),
    resolverCalls,frameErrors:e.eval('errors'),frameRequests:e.evalFrame(frameId,'frameRequests')}));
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
