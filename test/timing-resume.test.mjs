import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,createPool} from '../src/index.js';

test('performance origin, bounded marks and monotonic clock survive restore',async()=>{
 let clock=1000;
 const e=await createEngine({clock:()=>clock,pool:false});
 try {
  e.loadNativeDocument('<p>timing</p>',{viewport:{width:100,height:100}});
  assert.equal(e.eval('performance.timeOrigin'),1000);
  clock=1030;assert.equal(e.eval("performance.now()"),30);
  e.eval("performance.mark('begin',{detail:{x:3}})");
  const snapshot=e.snapshotFull();clock=1020;
  const a=await restoreEngine(snapshot,{clock:()=>clock,pool:false});
  try{
   assert.deepEqual(a.eval("[performance.timeOrigin,performance.now(),performance.getEntriesByName('begin')[0].detail.x]"),[1000,30,3]);
   clock=1100;assert.equal(a.eval("performance.measure('elapsed','begin').duration"),70);
   assert.equal(a.eval("performance.getEntriesByType('measure').length"),1);
   a.eval("performance.clearMarks('begin')");
   assert.equal(a.eval("performance.getEntriesByType('mark').length"),0);
   a.loadNativeDocument('<p>new page</p>',{viewport:{width:100,height:100}});
   assert.deepEqual(a.eval("[performance.timeOrigin,performance.now(),performance.getEntries().length]"),[1100,0,0]);
  }finally{a.dispose()}
 }finally{e.dispose()}
});

test('native Date sees the injected epoch clock in window and dedicated worker, then resumes',async()=>{
 let clock=1700000000123;
 const e=await createEngine({clock:()=>clock,pool:false});let revived;
 try{
  assert.deepEqual(e.eval("globalThis.savedDate=new Date();[Date.now(),savedDate.getTime(),savedDate.toISOString(),Date.parse('2000-01-01T00:00:00Z'),new Date(42).getTime()]"),[clock,clock,'2023-11-14T22:13:20.123Z',946684800000,42]);
  e.runScripts([],'https://clock.example/');
  e.registerModules({'https://clock.example/time.js':"const created=new Date();onmessage=()=>postMessage([Date.now(),new Date().getTime(),created.getTime()])"},'https://clock.example/');
  e.eval("globalThis.times=[];globalThis.worker=new Worker('time.js');worker.onmessage=ev=>times.push(ev.data);worker.postMessage(null)");
  for(let i=0;i<4;i++)e.tick();
  assert.deepEqual(e.eval('times'),[[clock,clock,clock]]);
  const snapshot=e.snapshotFull();e.dispose();clock=1700000000789;
  revived=await restoreEngine(snapshot,{clock:()=>clock,pool:false});
  assert.deepEqual(revived.eval("[Date.now(),new Date().getTime(),savedDate.getTime()]"),[clock,clock,1700000000123]);
  revived.eval('worker.postMessage(null)');for(let i=0;i<4;i++)revived.tick();
  assert.deepEqual(revived.eval('times.at(-1)'),[clock,clock,1700000000123]);
 }finally{if(revived)revived.dispose();else e.dispose();}
});

test('pooled Date clock reads use the current tenant, not prior host state',async()=>{
 const pool=createPool({size:1,clock:()=>1700000000000});
 let a,b,r;
 try{
  a=await createEngine({pool,clock:()=>1700000000100});
  assert.equal(a.eval("globalThis.recorded=new Date();Date.now()"),1700000000100);
  const snap=a.snapshotFull();a.dispose();a=null;
  b=await createEngine({pool,clock:()=>1700000000200});
  assert.deepEqual(b.eval("[Date.now(),typeof recorded]"),[1700000000200,'undefined']);
  b.dispose();b=null;
  r=await pool.restore(snap,{clock:()=>1700000000300});
  assert.deepEqual(r.eval('[Date.now(),new Date().getTime(),recorded.getTime()]'),[1700000000300,1700000000300,1700000000100]);
 }finally{a?.dispose();b?.dispose();r?.dispose();pool.dispose()}
});
