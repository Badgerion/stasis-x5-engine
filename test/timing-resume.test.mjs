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

test('window RAF uses the same relative monotonic clock as Performance across cold recurring paint and rollback',async()=>{
 const epoch=1700000000000;let clock=epoch;const host={advance:ms=>{clock+=ms}};
 const e=await createEngine({host,pool:false,clock:()=>clock});let r;
 try{
   e.loadNativeDocument('<!doctype html><p>frame</p>');
   e.eval(`globalThis.frames=[];globalThis.second=false;
     const cancelled=requestAnimationFrame(()=>frames.push('cancelled'));cancelAnimationFrame(cancelled);
     globalThis.paint=t=>{frames.push([t,performance.now(),performance.timeOrigin]);
       if(!second){second=true;const next=(Math.floor(t*60/1000)+1)*1000/60;
         setTimeout(()=>requestAnimationFrame(paint),Math.max(0,Math.ceil(next-performance.now())));}};
     requestAnimationFrame(paint);
     requestAnimationFrame(t=>{advance(5);frames.push([t,performance.now(),performance.timeOrigin])});`);
   clock=epoch+16;e.tick();
   assert.deepEqual(e.eval('frames'),[[16,16,epoch],[16,21,epoch]]);
   const bytes=e.snapshotFull();e.dispose();
   const child=`import fs from 'node:fs';import assert from 'node:assert/strict';
      import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
      let now=${epoch}+10;const h={advance:ms=>{now+=ms}};
      const e=await restoreEngine(fs.readFileSync(0),{pool:false,host:h,clock:()=>now});try{
       assert.equal(e.eval('performance.now()'),21);
       assert.deepEqual(e.eval('frames'),[[16,16,${epoch}],[16,21,${epoch}]]);
       now=${epoch}+22;e.tick();now=${epoch}+38;e.tick();
       assert.deepEqual(e.eval('frames'),[[16,16,${epoch}],[16,21,${epoch}],[38,38,${epoch}]]);
       assert.throws(()=>e.eval('requestAnimationFrame(null)'),/callback must be a function/);
      }finally{e.dispose()}`;
   const {spawnSync}=await import('node:child_process');
   const childResult=spawnSync(process.execPath,['--input-type=module','-e',child],{input:bytes,encoding:'utf8',timeout:60_000,maxBuffer:1024*1024});
   assert.equal(childResult.status,0,childResult.stderr);
 }finally{r?.dispose();e.dispose()}
});

test('isolated frame RAF uses its own Performance time origin after restore',async()=>{
 let clock=1700000000000;const e=await createEngine({pool:false,clock:()=>clock});let r;
 try{
   e.runScripts([],'https://parent.example/');
   clock+=100;e.eval(`const frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-scripts');
     frame.srcdoc='<script>globalThis.frames=[];requestAnimationFrame(t=>{frames.push([t,performance.now(),performance.timeOrigin]);requestAnimationFrame(t2=>frames.push([t2,performance.now(),performance.timeOrigin]))})<\\/script>';document.body.append(frame)`);
   for(let i=0;i<4;i++)e.tick();
   const id=e.eval('__stasisFrameIds()[0].id');
   const origin=e.evalFrame(id,'performance.timeOrigin');assert.equal(origin,clock);
   clock+=16;for(let i=0;i<5;i++)e.tick();
   assert.deepEqual(e.evalFrame(id,'frames'),[[16,16,origin]]);
   const bytes=e.snapshotFull();e.dispose();r=await restoreEngine(bytes,{pool:false,clock:()=>clock});
   clock+=16;for(let i=0;i<5;i++)r.tick();
   assert.deepEqual(r.evalFrame(id,'frames'),[[16,16,origin],[32,32,origin]]);
 }finally{r?.dispose();e.dispose()}
});
