import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine,restoreEngine,frameResolverHostEntry,classicWorkerImportHostEntry} from '../src/index.js';

const parent='https://parent.example/index.html';
const documentURL='https://frame.example/app/index.html';
const entry='https://frame.example/app/entry.js';
const dep='https://frame.example/app/dep.js';
const module='https://frame.example/app/worker.mjs';
const moduleDep='https://frame.example/app/util.mjs';
const external='https://cdn.example/hidden.js';
const mainEntry='https://parent.example/main.js';
const tick=(e,n=8)=>{for(let i=0;i<n;i++)e.tick();};
const capture=url=>({url,status:200,headers:[['content-type','text/html']],html:'<p>Worker frame</p>',allowScripts:true,workerResources:{
 [entry]:`importScripts('./dep.js');let count=0;onmessage=e=>{if(e.ports.length){e.ports[0].postMessage('port:'+helper);return}postMessage([++count,e.data,helper,typeof __stasisWorkerNetworkSubmit,typeof document]);};`,
 [dep]:'globalThis.helper=17;',
 [module]:`import {increment} from './util.mjs';let v=2;onmessage=e=>postMessage(v=increment(v)+e.data);`,
 [moduleDep]:'export const increment=x=>x+1;'
}});
function host(calls=[]){return {
 ...frameResolverHostEntry([documentURL],capture),
 ...classicWorkerImportHostEntry(parent,[external],u=>{calls.push(u);return 'globalThis.secret=99;'})
};}
function setup(e){
 e.runScripts([],parent);
 e.eval(`__stasisRegisterModules({${JSON.stringify(mainEntry)}:'onmessage=e=>postMessage(e.data)'});
   globalThis.topWorker=new Worker(${JSON.stringify(mainEntry)});globalThis.topReplies=[];topWorker.onmessage=e=>topReplies.push(e.data);
   globalThis.frames=[0,1].map(i=>{const f=document.createElement('iframe');f.src=${JSON.stringify(documentURL)};document.body.append(f);return f});
   const inline=document.createElement('iframe');inline.setAttribute('sandbox','allow-scripts');inline.srcdoc='<p>inline</p>';document.body.append(inline);frames.push(inline);`);
 tick(e);
 return e.eval('__stasisFrameIds()').map(x=>x.id);
}
test('frame-owned classic/module/blob workers have independent realm, port and source authorization across cold restore',async()=>{
 const calls=[],e=await createEngine({pool:false,host:host(calls)}),dir=mkdtempSync(join(tmpdir(),'stasis-frame-workers-'));
 try{
  const [one,two,inline]=setup(e);assert.ok(one&&two&&inline);
  e.evalFrame(one,`globalThis.replies=[];globalThis.w=new Worker('./entry.js');w.onmessage=e=>replies.push(e.data);w.postMessage('first');
    globalThis.m=new Worker('./worker.mjs',{type:'module'});m.onmessage=e=>replies.push(e.data);m.postMessage(4);
    globalThis.channel=new MessageChannel();channel.port1.onmessage=e=>replies.push(e.data);w.postMessage('port',[channel.port2]);
    const blob=URL.createObjectURL(new Blob(['let n=0;onmessage=e=>postMessage(++n+":"+e.data)'],{type:'application/javascript'}));globalThis.b=new Worker(blob);URL.revokeObjectURL(blob);b.onmessage=e=>replies.push(e.data);b.postMessage('blob');`);
  e.evalFrame(two,"globalThis.replies=[];globalThis.w=new Worker('./entry.js');w.onmessage=e=>replies.push(e.data);w.postMessage('other');");
  e.evalFrame(inline,`globalThis.replies=[];const url=URL.createObjectURL(new Blob(['onmessage=e=>postMessage(location.origin+":"+e.data)']));globalThis.w=new Worker(url);w.onmessage=e=>replies.push(e.data);w.postMessage('opaque');`);
  tick(e,12);
  const replies=e.evalFrame(one,'replies');assert.ok(replies.some(x=>Array.isArray(x)&&x[0]===1&&x[1]==='first'&&x[2]===17&&x[3]==='undefined'&&x[4]==='undefined'),JSON.stringify(replies));
  assert.ok(replies.includes(7)&&replies.includes('port:17')&&replies.includes('1:blob'),JSON.stringify(replies));
  assert.deepEqual(e.evalFrame(two,'replies'),[[1,'other',17,'undefined','undefined']]);
  assert.deepEqual(e.evalFrame(inline,'replies'),['null:opaque']);
  // Raw native routes are owner-authenticated, even when an attacker guesses IDs.
  assert.equal(e.evalFrame(one,'__stasisNativeWorkerExists(1)'),false);
  assert.equal(e.evalFrame(one,"typeof __stasisFrameWorkerResources"),'undefined');
  assert.equal(e.evalFrame(one,"__stasisResolveModuleSource('https://frame.example/app/entry.js')"),null);
  assert.equal(e.evalFrame(one,`__stasisNativeWorkerExists(${two})`),false);
  assert.equal(e.evalFrame(one,'__stasisNativeWorkerTerminate(1);true'),true);
  e.eval('topWorker.postMessage(9)');tick(e,4);assert.deepEqual(e.eval('topReplies'),[9]);
  assert.equal(e.eval('__stasisNativeWorkerExists('+String(inline+1)+')'),false);
  e.evalFrame(one,`globalThis.denials=[];for(const address of ['https://parent.example/main.js','./missing.js'])try{new Worker(address)}catch(e){denials.push(e.name)}
   const u=URL.createObjectURL(new Blob([\"importScripts('${external}')\"]));const missing=new Worker(u);missing.onerror=e=>denials.push(e.message);
   const v=URL.createObjectURL(new Blob([\"fetch('https://frame.example/secret').then(()=>postMessage('bad'),e=>postMessage(e.name))\"]));const denied=new Worker(v);denied.onmessage=e=>denials.push(e.data);`);
  tick(e,8);const denials=e.evalFrame(one,'denials');assert.ok(denials.includes('SecurityError')&&denials.includes('NetworkError')&&denials.some(x=>/worker URL unavailable or blocked/.test(x)),JSON.stringify(denials));assert.deepEqual(calls,[]);
  // Freeze with newly queued messages; retain original worker instance/closure.
  e.evalFrame(one,"globalThis.oldW=w;w.postMessage('cold');b.postMessage('cold');m.postMessage(3)");
  const file=join(dir,'frame.bin');writeFileSync(file,e.snapshotFull());
  const code=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine,frameResolverHostEntry,classicWorkerImportHostEntry} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
   let calls=0;const host={...frameResolverHostEntry([],()=>{calls++;return null}),...classicWorkerImportHostEntry(${JSON.stringify(parent)},[],()=>{calls++;return null})};
   const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false,host});
   const one=${one},two=${two};assert.equal(e.evalFrame(one,'oldW===w'),true);
   for(let i=0;i<8;i++)e.tick();
   let replies=e.evalFrame(one,'replies');assert.ok(replies.some(x=>Array.isArray(x)&&x[0]===2&&x[1]==='cold')&&replies.includes('2:cold')&&replies.includes(11),JSON.stringify(replies));
   e.evalFrame(one,"w.postMessage('again')");for(let i=0;i<4;i++)e.tick();
   assert.ok(e.evalFrame(one,"replies.some(x=>Array.isArray(x)&&x[0]===3&&x[1]==='again')"));
   // Removing owner's iframe retires its workers, but not a sibling.
   e.eval('frames[0].remove()');for(let i=0;i<2;i++)e.tick();
   assert.throws(()=>e.evalFrame(one,'1'),/iframe context is unavailable/);
   e.evalFrame(two,"w.postMessage('survived')");for(let i=0;i<4;i++)e.tick();
   assert.deepEqual(e.evalFrame(two,'replies').at(-1),[2,'survived',17,'undefined','undefined']);
   assert.equal(calls,0);e.dispose();`;
  const proc=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',timeout:45000});assert.equal(proc.status,0,proc.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('frame worker captures have distinct bounded source map and do not increase document cap',()=>{
 const make=workerResources=>frameResolverHostEntry([documentURL],u=>({url:u,status:200,headers:[['content-type','text/html']],html:'<p>ok</p>',allowScripts:true,workerResources})).__stasisResolveFrameDocument;
 const large='/*'+'x'.repeat(700*1024)+'*/';
 assert.equal(make({[entry]:large})(documentURL).workerResources[entry],large);
 assert.throws(()=>make({[entry]:'x'.repeat(8*1024*1024+1)})(documentURL),/8 MiB/);
 assert.throws(()=>make(Object.fromEntries(Array.from({length:33},(_,i)=>[entry+'?'+i,'x'])))(documentURL),/count/);
 assert.throws(()=>make({'https://u:pw@frame.example/script.js':'x'})(documentURL),/credentials/);
 const ordinary=frameResolverHostEntry([documentURL],u=>({url:u,status:200,headers:[['content-type','text/html']],html:'<p>ok</p>',resources:{[entry]:large}})).__stasisResolveFrameDocument;
 assert.throws(()=>ordinary(documentURL),/512 KiB/);
});


test('pressure checkpoints drain frame-owned worker FIFO and microtasks without unrelated frame/worker timers',async()=>{
 const e=await createEngine({pool:false,clock:()=>0,host:host()});
 try {
  const [one]=setup(e);
  e.evalFrame(one,`globalThis.events=[];globalThis.frameTimer=0;globalThis.outer=[];
   addEventListener('message',e=>outer.push(e.data));
   const source='let sequence=0;setTimeout(()=>postMessage("timer"),0);onmessage=e=>{postMessage([++sequence,e.data,"sync"]);Promise.resolve().then(()=>postMessage([sequence,e.data,"micro"]));}';
   const url=URL.createObjectURL(new Blob([source]));globalThis.pressureWorker=new Worker(url);pressureWorker.onmessage=e=>events.push(e.data);
   for(let i=0;i<40;i++)pressureWorker.postMessage(i);`);
  assert.equal(e.evalFrame(one,"__stasisNativeWorkerStep(1,true)"),0); // main worker is not frame-owned
  assert.equal(e.eval("__stasisNativeWorkerStep(5,true)"),0); // frame child is not main-owned
  // Start the queued worker through a pressure-only step; no ordinary
  // page or frame timer should execute before the first normal tick.
  e.eval("__stasisDrainWorkerPressure()");e.evalFrame(one,'setTimeout(()=>frameTimer++,0);true');
  e.eval("frames[0].contentWindow.postMessage('outer-first','*');frames[0].contentWindow.postMessage('outer-second','*')");
  for(let i=0;i<7;i++)e.eval('__stasisDrainWorkerPressure()');
  assert.equal(e.evalFrame(one,'frameTimer'),0);
  assert.equal(e.evalFrame(one,'events.includes("timer")'),false);
  const image=e.snapshotFull(),restored=await restoreEngine(image,{pool:false,clock:()=>0,host:host()});
  try {
   for(let i=0;i<100;i++)restored.eval('__stasisDrainWorkerPressure()');
   assert.deepEqual(restored.evalFrame(one,'events'),Array.from({length:40},(_,i)=>[[i+1,i,'sync'],[i+1,i,'micro']]).flat());
   assert.deepEqual(restored.evalFrame(one,'outer'),['outer-first','outer-second']);
   assert.equal(restored.evalFrame(one,'frameTimer'),0);
   tick(restored,4);assert.equal(restored.evalFrame(one,'frameTimer'),1);
   assert.equal(restored.evalFrame(one,'events.at(-1)'),'timer');
  }finally{restored.dispose();}
 }finally{e.dispose();}
});

test('high frame-owned inbox pressure makes room before owner callbacks can post more input',async()=>{
 const e=await createEngine({pool:false,clock:()=>0,host:host()});
 try {
  const [one]=setup(e);
  e.evalFrame(one,`globalThis.replies=[];const source='postMessage("ready");onmessage=e=>postMessage(e.data)';
   globalThis.saturated=new Worker(URL.createObjectURL(new Blob([source])));
   saturated.onmessage=e=>{replies.push(e.data);if(e.data==="ready")saturated.postMessage(1000)};
   for(let i=0;i<128;i++)saturated.postMessage(i);`);
  // Guessing child ID from the main is not a queue-information leak.
  assert.equal(e.eval('__stasisNativeWorkerQueueCounts(5)'),0);
  assert.equal(e.evalFrame(one,'__stasisNativeWorkerQueueCounts(1)'),0);
  assert.equal(e.evalFrame(one,'__stasisNativeWorkerQueueCounts(5)&255'),128);
  e.eval('__stasisDrainWorkerPressure()'); // startup has emitted ready, inbox remains full
  assert.equal(e.evalFrame(one,'__stasisNativeWorkerQueueCounts(5)'),128|(1<<8));
  assert.deepEqual(e.evalFrame(one,'replies'),[]);
  for(let i=0;i<12;i++)e.eval('__stasisDrainWorkerPressure()');
  assert.equal(e.evalFrame(one,'__stasisNativeWorkerQueueCounts(5)&255'),116);
  assert.deepEqual(e.evalFrame(one,'replies'),[]);
  for(let i=0;i<270;i++)e.eval('__stasisDrainWorkerPressure()');
  assert.deepEqual(e.evalFrame(one,'replies'),['ready',...Array.from({length:128},(_,i)=>i),1000]);
  assert.equal(e.evalFrame(one,'__stasisNativeWorkerQueueCounts(5)'),0);
 }finally{e.dispose();}
});
