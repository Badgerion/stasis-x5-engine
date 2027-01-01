import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';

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
