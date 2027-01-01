import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';

test('page-local BroadcastChannel clones on send, isolates recipients, and restores pending delivery',async()=>{
  const e=await createEngine({pool:false,clock:()=>100});
  e.runScripts([],'https://editor.example/');
  e.eval(`
    globalThis.sender=new BroadcastChannel('config');
    globalThis.a=new BroadcastChannel('config');
    globalThis.b=new BroadcastChannel('config');
    globalThis.other=new BroadcastChannel('other');
    globalThis.received=[];
    sender.onmessage=()=>received.push('sender');
    other.onmessage=()=>received.push('other');
    a.onmessage=e=>{received.push(['a',e.data.x,e.data===e.data.self,e.origin,e.source]);e.data.x=77;};
    b.addEventListener('message',e=>received.push(['b',e.data.x,e.data===e.data.self,e.origin,e.source]));
    globalThis.payload={x:3};payload.self=payload;
    sender.postMessage(payload);payload.x=9;
    globalThis.closed=new BroadcastChannel('config');closed.onmessage=()=>received.push('closed');
    sender.postMessage(payload);closed.close();
  `);
  assert.deepEqual(e.eval('received'),[]);
  const snap=e.snapshotFull();e.dispose();
  const r=await restoreEngine(snap,{pool:false,clock:()=>100});
  assert.deepEqual(r.eval('received'),[]);
  r.tick();r.tick();
  assert.deepEqual(r.eval('received'),[
    ['a',3,true,'https://editor.example',null],['b',3,true,'https://editor.example',null],
    ['a',9,true,'https://editor.example',null],['b',9,true,'https://editor.example',null]
  ]);
  assert.equal(r.eval(`(()=>{try{closed.postMessage(1)}catch(e){return e.name}})()`),'InvalidStateError');
  assert.equal(r.eval(`(()=>{try{sender.postMessage(()=>1)}catch(e){return e.name}})()`),'DataCloneError');
  assert.equal(r.eval(`(()=>{try{sender.postMessage(closed)}catch(e){return e.name}})()`),'DataCloneError');
  assert.equal(r.eval(`(()=>{try{sender.postMessage({get x(){for(let i=0;i<8;i++)sender.postMessage({x:i});return 9}})}catch(e){return e.name}})()`),'QuotaExceededError');
  assert.equal(r.eval(`(()=>{try{sender.postMessage({x:9})}catch(e){return e.name}})()`),'QuotaExceededError');
  r.eval('a.close();b.close();sender.postMessage({x:10})');
  r.tick();
  assert.equal(r.eval('received.length'),4);
  r.dispose();
});
