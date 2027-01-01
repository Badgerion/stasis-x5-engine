import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine,restoreEngine,createPool} from '../src/index.js';

const guest=()=>createEngine({clock:()=>0,pool:false});

test('paired MessagePorts queue serialized graph data, start explicitly or via onmessage, and deliver FIFO tasks',async()=>{
 const e=await guest();
 try {
  assert.deepEqual(e.eval(`globalThis.channel=new MessageChannel;globalThis.log=[];
   let p=channel.port2;
   p.onmessageerror=()=>log.push("unexpected messageerror");
   p.addEventListener('message',ev=>log.push(['first',ev.data.n,ev instanceof MessageEvent,ev.target===p,ev.currentTarget===p,ev.source,ev.origin,ev.ports.length,Object.isFrozen(ev.ports)]),{once:true});
   channel.port1.postMessage({n:1});
   [channel.port1 instanceof MessagePort,channel.port2 instanceof EventTarget,channel.port1!==p,Object.prototype.toString.call(p),p.onmessage]`),
   [true,true,true,'[object MessagePort]',null]);
  e.tick();assert.deepEqual(e.eval('log'),[],'adding a listener must not implicitly start the port');
  e.eval(`channel.port2.start();channel.port2.start();
    p.onmessage=function(ev){log.push(['handler',ev.data.n,this===p]);queueMicrotask(()=>log.push(['microtask',ev.data.n]));};
    p.addEventListener('message',ev=>log.push(['last',ev.data.n]));
    channel.port1.postMessage({n:2});channel.port1.postMessage({n:3});`);
  assert.deepEqual(e.eval('log'),[]);
  e.tick();assert.deepEqual(e.eval('log'),[['first',1,true,true,true,null,'',0,true],['handler',1,true],['last',1],['microtask',1]]);
  e.eval(`p.onmessage=function(ev){log.push(['replacement',ev.data.n]);Promise.resolve().then(()=>log.push(['microtask',ev.data.n]));}`);
  e.tick();assert.deepEqual(e.eval('log.slice(-3)'),[['replacement',2],['last',2],['microtask',2]]);
  e.tick();assert.deepEqual(e.eval('log.slice(-3)'),[['replacement',3],['last',3],['microtask',3]]);
  e.eval(`channel.port1.addEventListener('message',ev=>log.push(['reply',ev.data]));channel.port1.onmessage=null;channel.port2.postMessage('reverse')`);
  e.tick();assert.deepEqual(e.eval('log.at(-1)'),['reply','reverse']);
  assert.throws(()=>e.eval('new MessagePort()'),/Illegal constructor/);
  assert.throws(()=>e.eval('MessagePort.prototype.postMessage.call({},null)'),/Illegal invocation/);
 }finally{e.dispose()}
});

test('MessageChannel structured clone is independent, transfers buffers atomically, rejects port objects and preserves queued delivery on sender close',async()=>{
 const e=await guest();
 try{
  assert.deepEqual(e.eval(`globalThis.ch=new MessageChannel;globalThis.got=[];
    ch.port2.onmessage=ev=>got.push(ev.data);
    globalThis.buf=new Uint8Array([11,22,33]);globalThis.original={n:1,bytes:buf};original.self=original;original.map=new Map([['bytes',buf]]);
    ch.port1.postMessage(original,{transfer:[buf.buffer]});original.n=99;
    [buf.byteLength,got.length]`),[0,0]);
  e.tick();
  assert.deepEqual(e.eval('[got[0].n,got[0].self===got[0],got[0].map.get("bytes")===got[0].bytes,Array.from(got[0].bytes)]'),[1,true,true,[11,22,33]]);
  for(const expr of ['structuredClone(ch)','structuredClone(ch.port1)','structuredClone({port:ch.port2})','ch.port1.postMessage({port:ch.port2})','ch.port1.postMessage("x",[ch.port2])','ch.port1.postMessage(()=>1)'])
    assert.throws(()=>e.eval(expr),/DataCloneError/);
  e.eval('globalThis.keep=new ArrayBuffer(4)');
  assert.throws(()=>e.eval('ch.port1.postMessage({},[keep,ch.port2])'),/DataCloneError/);
  assert.equal(e.eval('keep.byteLength'),4);
  e.eval('ch.port1.postMessage("before sender close");ch.port1.close();ch.port1.postMessage("discard");ch.port2.postMessage("discard reply")');
  e.tick();assert.equal(e.eval('got.at(-1)'),'before sender close');e.tick();assert.equal(e.eval('got.length'),2);
  e.eval('globalThis.receiver=new MessageChannel;receiver.port2.onmessage=ev=>got.push(ev.data);receiver.port1.postMessage("queued");receiver.port2.close();receiver.port1.postMessage("later")');
  e.tick();assert.equal(e.eval('got.length'),2);
  // A closed source still checks serialization and transfer lists, just
  // like the platform algorithm; no future task receives its bytes.
  e.eval('globalThis.closedBuf=new ArrayBuffer(3);ch.port1.postMessage(closedBuf,[closedBuf])');
  assert.equal(e.eval('closedBuf.byteLength'),0);
  assert.throws(()=>e.eval('ch.port1.postMessage({p:ch.port2})'),/DataCloneError/);
 }finally{e.dispose()}
});

test('pending quota rejection leaves transfer buffers attached; closing a port frees ready tasks',async()=>{
 const e=await guest();
 try{
  e.eval('globalThis.bounded=new MessageChannel;for(let i=0;i<128;i++)bounded.port1.postMessage(i);globalThis.buffer=new ArrayBuffer(16)');
  assert.throws(()=>e.eval('bounded.port1.postMessage(buffer,[buffer])'),/QuotaExceededError/);
  assert.equal(e.eval('buffer.byteLength'),16);
  e.eval('bounded.port2.onmessage=()=>{};bounded.port2.close();globalThis.nextChannel=new MessageChannel;globalThis.delivered=0;nextChannel.port2.onmessage=()=>delivered++;nextChannel.port1.postMessage(1)');
  e.tick();assert.equal(e.eval('delivered'),1);
 }finally{e.dispose()}
});

test('fresh-process resumption preserves started and disabled queues, signal graph data and listener identity',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'stasis-ports-')),e=await createEngine({clock:()=>100000,pool:false});
 try{
  e.eval(`globalThis.started=new MessageChannel;globalThis.disabled=new MessageChannel;globalThis.delivery=[];
    globalThis.savedPort=started.port2;let obj={name:'one'};obj.self=obj;
    started.port2.onmessage=ev=>delivery.push([ev.data.name,ev.data.self===ev.data,ev.target===savedPort]);
    disabled.port2.addEventListener('message',ev=>delivery.push(['disabled',ev.data]));
    started.port1.postMessage(obj);started.port1.postMessage({name:'two'});disabled.port1.postMessage('waiting');obj.name='modified';
    setTimeout(()=>delivery.push(['timer']),1);`);
  assert.deepEqual(e.eval('delivery'),[]);
  const path=join(dir,'s.bin');writeFileSync(path,e.snapshotFull());
  const script=`
    import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
    // Port task delivery must not be delayed by a different checkpoint clock.
    const e=await restoreEngine(fs.readFileSync(${JSON.stringify(path)}),{clock:()=>0,pool:false});
    assert.equal(e.eval('started.port2===savedPort'),true);assert.deepEqual(e.eval('delivery'),[]);
    e.tick();assert.deepEqual(e.eval('delivery'),[['one',true,true]]);
    e.tick();assert.deepEqual(e.eval('delivery'),[['one',true,true],['two',false,true]]);
    e.tick();assert.equal(e.eval('delivery.length'),2);
    e.eval('disabled.port2.start();started.port1.postMessage({name:"three"})');
    e.tick();assert.deepEqual(e.eval('delivery.at(-1)'),['disabled','waiting']);
    e.tick();assert.deepEqual(e.eval('delivery.at(-1)'),['three',false,true]);
    e.dispose();
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:60000});
  assert.equal(result.status,0,result.stderr);
 }finally{e.dispose();rmSync(dir,{force:true,recursive:true})}
});

test('port tasks alternate with due timers and pooled restore cannot inherit another page queue',async()=>{
 const pool=createPool({size:1});const e=await createEngine({clock:()=>0,pool:false});
 try{
  e.eval(`globalThis.ch=new MessageChannel;globalThis.log=[];ch.port2.onmessage=ev=>{log.push(ev.data);ch.port1.postMessage(ev.data+1)};ch.port1.postMessage(1);
    setTimeout(()=>log.push('timer'),0)`);
  e.tick();e.tick();e.tick();assert.deepEqual(e.eval('log'),[1,'timer',2]);
  const withQueue=e.snapshotFull();
  const pristine=await guest();const noQueue=pristine.snapshotFull();pristine.dispose();
  const a=await restoreEngine(withQueue,{pool,clock:()=>0});a.tick();assert.equal(a.eval('log.at(-1)'),3);a.dispose();
  const b=await restoreEngine(noQueue,{pool,clock:()=>0});b.tick();assert.equal(b.eval('typeof ch'),'undefined');b.dispose();
 }finally{e.dispose();pool.dispose()}
});

test('dedicated workers and opaque sandboxed frames own separate local channels and reject ports omitted from transfer lists',async()=>{
 let e=await guest();
 try{
  const base='https://channel.example/app';
  e.runScripts([],base);
  e.registerModules({'https://channel.example/ports.js':`
   const ch=new MessageChannel;let count=0;ch.port2.onmessage=e=>postMessage(['worker',++count,e.data,typeof document,typeof parent,ch.port2 instanceof MessagePort]);
   ch.port1.postMessage(7);ch.port1.postMessage(8);
   onmessage=e=>ch.port1.postMessage(e.data);
   for(const item of [ch,ch.port1]){try{postMessage(item)}catch(error){postMessage(error.name)}}
  `},base);
  const html=`<script>const ch=new MessageChannel;let count=0;ch.port2.onmessage=e=>parent.postMessage(['frame',++count,e.data,typeof WorkerGlobalScope,typeof secretHost,ch.port2 instanceof MessagePort],'*');ch.port1.postMessage(10);ch.port1.postMessage(11);onmessage=e=>ch.port1.postMessage(e.data);try{parent.postMessage({p:ch.port1},'*')}catch(err){parent.postMessage(err.name,'*')}</script>`;
  e.eval(`globalThis.workerMessages=[];globalThis.frameMessages=[];globalThis.secretHost=42;
    globalThis.w=new Worker('ports.js');w.onmessage=e=>workerMessages.push(e.data);
    globalThis.frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-scripts');frame.setAttribute('srcdoc',${JSON.stringify(html)});document.body.append(frame);
    addEventListener('message',e=>frameMessages.push(e.data));
    globalThis.mainChannel=new MessageChannel;`);
  e.tick(); // Start both realms; their local task queues have not drained.
  assert.throws(()=>e.eval('w.postMessage({port:mainChannel.port1})'),/DataCloneError/);
  assert.throws(()=>e.eval("frame.contentWindow.postMessage({port:mainChannel.port1},'*')"),/DataCloneError/);
  const snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap,{clock:()=>0,pool:false});
  for(let i=0;i<12;i++)e.tick();
  assert.deepEqual(e.eval('workerMessages'),['DataCloneError','DataCloneError',['worker',1,7,'undefined','undefined',true],['worker',2,8,'undefined','undefined',true]]);
  assert.deepEqual(e.eval('frameMessages'),['DataCloneError',['frame',1,10,'undefined','undefined',true],['frame',2,11,'undefined','undefined',true]]);
  e.eval("w.postMessage(9);frame.contentWindow.postMessage(12,'*')");
  for(let i=0;i<8;i++)e.tick();
  assert.deepEqual(e.eval('workerMessages.at(-1)'),['worker',3,9,'undefined','undefined',true]);
  assert.deepEqual(e.eval('frameMessages.at(-1)'),['frame',3,12,'undefined','undefined',true]);
 }finally{e.dispose()}
});

test('aggregate count and bytes charge disabled ports and close releases reservations before new transfers',async()=>{
 const e=await guest();
 try {
  // Eight completely disabled destination queues saturate the realm count.
  e.eval(`globalThis.paused=Array.from({length:8},()=>new MessageChannel);
    for(const channel of paused)for(let i=0;i<128;i++)channel.port1.postMessage(i);
    globalThis.extra=new MessageChannel;globalThis.keep=new ArrayBuffer(4)`);
  assert.throws(()=>e.eval('extra.port1.postMessage(keep,[keep])'),/QuotaExceededError: MessagePort aggregate/);
  assert.equal(e.eval('keep.byteLength'),4);
  e.eval('paused[0].port2.close();extra.port1.postMessage(keep,[keep])');
  assert.equal(e.eval('keep.byteLength'),0);
  e.eval('for(const channel of paused)channel.port2.close();extra.port2.close()');
  // A small count of paused ports can also saturate the *byte* allowance,
  // so aggregate queue size is not merely a message-count heuristic.
  e.eval(`globalThis.heavy=Array.from({length:5},()=>new MessageChannel);
    for(const channel of heavy)for(let i=0;i<3;i++){let b=new ArrayBuffer(4*1024*1024);channel.port1.postMessage(b,[b]);}
    globalThis.transfer=new ArrayBuffer(5*1024*1024);globalThis.last=new MessageChannel`);
  assert.throws(()=>e.eval('last.port1.postMessage(transfer,[transfer])'),/QuotaExceededError: MessagePort aggregate/);
  assert.equal(e.eval('transfer.byteLength'),5*1024*1024);
  e.eval('heavy[0].port2.close();last.port1.postMessage(transfer,[transfer])');
  assert.equal(e.eval('transfer.byteLength'),0);
  e.eval('for(const channel of heavy)channel.port2.close();last.port2.close()');
 }finally{e.dispose()}
});

test('continuous main port tasks do not starve a ready worker or timers',async()=>{
 const e=await guest();
 try{
  e.runScripts([],'https://fairness.example/');
  e.registerModules({'https://fairness.example/task.js':"postMessage('worker ready');onmessage=e=>postMessage(e.data);"},'https://fairness.example/');
  e.eval(`globalThis.log=[];globalThis.ch=new MessageChannel;
    ch.port2.onmessage=e=>{log.push(e.data);ch.port1.postMessage(e.data+1);};
    ch.port1.postMessage(0);setTimeout(()=>log.push('timer'),0);
    globalThis.w=new Worker('task.js');w.onmessage=e=>log.push(e.data);w.postMessage('worker reply')`);
  for(let i=0;i<8;i++)e.tick();
  const log=e.eval('log');
  assert.ok(log.includes('timer'));assert.ok(log.includes('worker ready'));assert.ok(log.includes('worker reply'));
  assert.ok(log.filter(x=>typeof x==='number').length>=4);
 }finally{e.dispose()}
});

test('frame installation preserves IndexedDB task pump while main channel and frame queues are active',async()=>{
 const e=await guest();
 try{
  e.runScripts([],'https://queue.example/');
  e.eval(`globalThis.messages=[];
   globalThis.ch=new MessageChannel;
   ch.port2.onmessage=e=>{messages.push(e.data);if(e.data<5)ch.port1.postMessage(e.data+1)};
   ch.port1.postMessage(0);
   globalThis.request=indexedDB.open('queue-interleave',1);
   request.onupgradeneeded=()=>request.result.createObjectStore('records');
   request.onsuccess=()=>messages.push('idb-open');
   addEventListener('message',e=>messages.push(e.data));
   const f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts');
   f.srcdoc='<script>parent.postMessage("frame-ready","*")<\\/script>';document.body.append(f);
  `);
  const bytes=e.snapshotFull();e.dispose();
  const r=await restoreEngine(bytes,{pool:false,clock:()=>0});
  try{
   for(let i=0;i<16;i++)r.tick();
   const messages=r.eval('messages');
   assert.ok(messages.includes('idb-open'), 'IndexedDB wrapper remains in the composed task loop');
   assert.ok(messages.includes('frame-ready'), 'frame task remains active');
   assert.deepEqual(messages.filter(x=>typeof x==='number'),[0,1,2,3,4,5]);
  }finally{r.dispose()}
 }finally{e.dispose()}
});

test('same-realm transfer preserves queued graph identity, neuters old wrapper and rejects invalid entries atomically',async()=>{
 const e=await guest();
 try{
  assert.deepEqual(e.eval(`globalThis.ch=new MessageChannel;globalThis.old=ch.port2;globalThis.log=[];
    old.onmessage=e=>log.push(['old',e.data]);
    ch.port1.postMessage('before-transfer');
    globalThis.value={port:old};value.self=value;value.map=new Map([[old,old]]);
    globalThis.copy=structuredClone(value,{transfer:[old]});
    copy.port.onmessage=e=>log.push(['new',e.data,e.target===copy.port]);
    old.postMessage('detached sender');
    ch.port1.postMessage('after-transfer');
    [copy.port!==old,copy.self===copy,copy.map.get(copy.port)===copy.port]`),[true,true,true]);
  e.tick();e.tick();e.tick();assert.deepEqual(e.eval('log'),[['new','before-transfer',true],['new','after-transfer',true]]);
  e.eval(`globalThis.b=new ArrayBuffer(8);globalThis.extra=new MessageChannel;extra.port2.close();`);
  for(const expr of ['structuredClone({},[b,old])','structuredClone({},[b,extra.port2])','structuredClone({},[b,copy.port,copy.port])','structuredClone({},[b,{}])','ch.port1.postMessage({},[b,ch.port1])','ch.port1.postMessage({},[b,copy.port])']){
    assert.throws(()=>e.eval(expr),/DataCloneError/);assert.equal(e.eval('b.byteLength'),8);
  }
  e.eval(`globalThis.transport=new MessageChannel;globalThis.peer=new MessageChannel;globalThis.delivered=null;
    transport.port2.onmessage=e=>{delivered=e.ports[0];log.push([e.data.x===delivered,e.ports.length,Object.isFrozen(e.ports),delivered instanceof MessagePort]);delivered.onmessage=e=>log.push(e.data)};
    peer.port2.postMessage('pending at destination');
    transport.port1.postMessage({x:peer.port1},[peer.port1]);`);
  e.tick();e.tick();assert.deepEqual(e.eval('log.slice(-2)'),[[true,1,true,true],'pending at destination']);
 }finally{e.dispose()}
});

test('real native worker and opaque iframe transfer queued endpoints in both directions and preserve them across a fresh process',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'stasis-transfer-')),path=join(dir,'s.bin');
 const e=await createEngine({clock:()=>0,pool:false});
 try{
  const url='https://ports.example/';
  e.runScripts([],url);
  e.registerModules({'https://ports.example/worker.js':`
    let received,log=[];
    onmessage=e=>{
      received=e.ports[0];
      postMessage(['worker-adopted',e.data===received,received instanceof MessagePort,Object.getPrototypeOf(received)===MessagePort.prototype,typeof document,typeof parent]);
      received.onmessage=e=>{log.push(e.data);received.postMessage(['worker-reply',...log]);};
      const back=new MessageChannel;back.port1.onmessage=e=>postMessage(['worker-back',e.data]);
      postMessage({back:back.port2},[back.port2]);
    };
  `},url);
  const html=`<script>let received,log=[];onmessage=e=>{
    received=e.ports[0];parent.postMessage(['frame-adopted',e.data===received,received instanceof MessagePort,Object.getPrototypeOf(received)===MessagePort.prototype,typeof secretHost],'*');
    received.onmessage=e=>{log.push(e.data);received.postMessage(['frame-reply',...log]);};
    const back=new MessageChannel;back.port1.onmessage=e=>parent.postMessage(['frame-back',e.data],'*');
    parent.postMessage({back:back.port2},'*',[back.port2]);
  };</script>`;
  e.eval(`globalThis.secretHost=42;globalThis.log=[];globalThis.returned={};
    globalThis.w=new Worker('worker.js');w.onmessage=e=>{if(e.ports.length){returned.worker=e.ports[0];log.push(['worker-returned',e.data.back===returned.worker]);}else log.push(e.data);};
    globalThis.f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts');f.srcdoc=${JSON.stringify(html)};document.body.append(f);
    addEventListener('message',e=>{if(e.ports.length){returned.frame=e.ports[0];log.push(['frame-returned',e.data.back===returned.frame,e.origin]);}else log.push(e.data);});
    globalThis.wc=new MessageChannel;globalThis.fc=new MessageChannel;
    wc.port1.onmessage=e=>log.push(e.data);fc.port1.onmessage=e=>log.push(e.data);
    wc.port1.postMessage('worker-first');fc.port1.postMessage('frame-first');`);
  e.tick();
  e.eval(`w.postMessage(wc.port2,[wc.port2]);f.contentWindow.postMessage(fc.port2,'*',[fc.port2]);
    wc.port1.postMessage('worker-second');fc.port1.postMessage('frame-second');`);
  // Checkpoint before the receiving realm constructs either wrapper.
  writeFileSync(path,e.snapshotFull());
  const moduleURL=new URL('../src/index.js',import.meta.url).href;
  const script=`
    import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(moduleURL)};
    const e=await restoreEngine(fs.readFileSync(${JSON.stringify(path)}),{clock:()=>0,pool:false});
    for(let i=0;i<18;i++)e.tick();
    const logs=e.eval('log');
    assert.ok(logs.some(x=>JSON.stringify(x)===JSON.stringify(['worker-adopted',true,true,true,'undefined','undefined'])),JSON.stringify(logs));
    assert.ok(logs.some(x=>JSON.stringify(x)===JSON.stringify(['frame-adopted',true,true,true,'undefined'])),JSON.stringify(logs));
    assert.ok(logs.some(x=>JSON.stringify(x)===JSON.stringify(['worker-reply','worker-first','worker-second'])));
    assert.ok(logs.some(x=>JSON.stringify(x)===JSON.stringify(['frame-reply','frame-first','frame-second'])));
    assert.ok(logs.some(x=>JSON.stringify(x)===JSON.stringify(['worker-returned',true])));
    assert.ok(logs.some(x=>JSON.stringify(x)===JSON.stringify(['frame-returned',true,'null'])));
    e.eval("returned.worker.postMessage('worker roundtrip');returned.frame.postMessage('frame roundtrip');wc.port2.postMessage('detached-noop');fc.port2.postMessage('detached-noop')");
    for(let i=0;i<10;i++)e.tick();
    assert.ok(e.eval("log.some(x=>x[0]==='worker-back'&&x[1]==='worker roundtrip')"));
    assert.ok(e.eval("log.some(x=>x[0]==='frame-back'&&x[1]==='frame roundtrip')"));
    e.eval("w.terminate();f.remove();wc.port1.postMessage('closed realm');fc.port1.postMessage('closed realm')");
    for(let i=0;i<3;i++)e.tick();
    assert.ok(!e.eval("log.some(x=>Array.isArray(x)&&x.includes('detached-noop'))"));
    e.dispose();
  `;
  const proc=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:60000});
  assert.equal(proc.status,0,proc.stderr);
 }finally{e.dispose();rmSync(dir,{force:true,recursive:true})}
});

test('in-flight ownership cycles and deeply nested queues are rejected before any transfer detaches',async()=>{
 const e=await guest();
 try {
  e.eval(`globalThis.a=new MessageChannel;globalThis.b=new MessageChannel;globalThis.buffer=new ArrayBuffer(4);
    a.port1.postMessage(null,[b.port1]);`);
  // b.port1 is inside a.port2's queue. Its peer cannot transfer the whole
  // containing endpoint into that queue, which would create a native cycle.
  assert.throws(()=>e.eval('b.port2.postMessage(null,[buffer,a.port2])'),/DataCloneError/);
  assert.equal(e.eval('buffer.byteLength'),4);
  e.eval(`globalThis.chain=new MessageChannel;globalThis.peers=[chain.port1];
    globalThis.head=chain.port2;
    for(let i=0;i<64;i++){let c=new MessageChannel;c.port1.postMessage(null,[head]);head=c.port2;peers.push(c.port1);}`);
  // Another layer exceeds the finite native ancestry bound.
  e.eval('globalThis.tail=new MessageChannel');
  assert.throws(()=>e.eval('tail.port1.postMessage(null,[buffer,head])'),/QuotaExceededError/);
  assert.equal(e.eval('buffer.byteLength'),4);
  e.eval('head.close();a.port2.close();tail.port2.close();for(const p of peers)p.close()');
  assert.equal(e.eval('new MessageChannel().port1 instanceof MessagePort'),true);
 }finally{e.dispose()}
});

test('moving pending reservations into a bounded child realm is atomic and child termination releases ownership',async()=>{
 const e=await guest();
 try{
  const url='https://bounded.example/';
  e.runScripts([],url);e.registerModules({'https://bounded.example/worker.js':'onmessage=e=>{}'},url);
  e.eval(`globalThis.w=new Worker('worker.js');globalThis.big=new MessageChannel;globalThis.buffer=new ArrayBuffer(16);
    for(let i=0;i<3;i++)big.port1.postMessage(new ArrayBuffer(3*1024*1024));`);
  assert.throws(()=>e.eval('w.postMessage(null,[buffer,big.port2])'),/QuotaExceededError/);
  assert.equal(e.eval('buffer.byteLength'),16);
  // Source ownership and its pending data remain valid.
  e.eval('globalThis.got=0;big.port2.onmessage=e=>got++;');e.tick();e.tick();e.tick();e.tick();e.tick();e.tick();
  assert.equal(e.eval('got'),3);
  e.eval(`w.postMessage(null,[buffer,big.port2]);big.port1.postMessage('before death');w.terminate();big.port1.postMessage('after death');`);
  assert.equal(e.eval('buffer.byteLength'),0);
  // IDs and ordinary records cannot fabricate a native endpoint handle.
  for(const expr of ['__stasisNativePortPost(1,[[],[]],[],[])','__stasisNativePortClose({id:1})']){
    assert.throws(()=>e.eval(expr),/invalid port/);
  }
 }finally{e.dispose()}
});

test('getters cannot forge or reenter native ownership operations during a transfer transaction',async()=>{
 const e=await guest();
 try {
  e.eval(`globalThis.c=new MessageChannel;globalThis.aux=new MessageChannel;globalThis.buf=new ArrayBuffer(5);`);
  // Application serialization invokes accessors before native transfer.
  // The closed port must be rejected without detaching the unrelated buffer.
  assert.throws(()=>e.eval('c.port1.postMessage({get x(){aux.port1.close();return 1}},[buf,aux.port1])'),/DataCloneError/);
  assert.equal(e.eval('buf.byteLength'),5);
  // Even callers of the low-level guest-native bridge cannot close a
  // recipient or recursively transfer a port while native list accessors run.
  assert.deepEqual(e.eval(`globalThis.raw=__stasisNativePortPair();globalThis.rawOther=__stasisNativePortPair();
    let prevented=false;let list=[];Object.defineProperty(list,0,{get(){try{__stasisNativePortClose(raw[1])}catch(e){prevented=true}return rawOther[0]}});
    __stasisNativePortPost(raw[0],[[0,'data'],[]],[],list);
    let packet=__stasisNativePortTake(raw[1]);
    let invalid=false;try{__stasisNativePortPost(rawOther[0],[[0,null],[]],[],[rawOther[0]])}catch(e){invalid=true}
    [prevented,packet.graph[0][1],packet.ports.length,invalid,__stasisNativePortPeek(rawOther[0])]`),[true,'data',1,true,-1]);
 }finally{e.dispose()}
});

test('abandoned started local pairs reclaim native capabilities while pending tasks retain their receiver',async()=>{
 const e=await guest();
 try{
  e.eval(`globalThis.done=0;
    ({run(){const ch=new MessageChannel;ch.port2.onmessage=()=>done++;ch.port1.postMessage(1);}}).run();`);
  // Produce enough ordinary allocations to encourage QuickJS cycle GC.
  for(let i=0;i<8;i++){
    assert.equal(e.eval(`(()=>{for(let i=0;i<600;i++){const c=new MessageChannel;c.port1.start();c.port2.start();let garbage=[];for(let j=0;j<32;j++)garbage.push({j});}return true})()`),true);
    e.tick();
  }
  assert.equal(e.eval('done'),1);
 }finally{e.dispose()}
});
