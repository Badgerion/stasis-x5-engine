import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,createBaseImage} from '../src/index.js';

test('Web Crypto entropy is real, bounded and operates only on the supplied integer array view', async()=>{
 const e=await createEngine({pool:false});
 try {
  const v=e.eval(`(()=>{
   const a=new Uint8Array(40);a.fill(7);
   const window=a.subarray(4,36);
   const same=crypto.getRandomValues(window)===window;
   const names=[];for(const x of [new Float32Array(4),new DataView(new ArrayBuffer(4)),new Uint8Array(65537)]) {
     try{crypto.getRandomValues(x);names.push('missing error')}catch(e){names.push(e.name)}
   }
   return {same,outer:[...a.slice(0,4),...a.slice(36)],middle:Array.from(window),names,uuid:crypto.randomUUID(),instance:crypto instanceof Crypto};
  })()`);
  assert.equal(v.same,true);assert.equal(v.instance,true);
  assert.deepEqual(v.outer,new Array(8).fill(7));assert.notDeepEqual(v.middle,new Array(32).fill(7));
  assert.deepEqual(v.names,['TypeMismatchError','TypeMismatchError','QuotaExceededError']);
  assert.match(v.uuid,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(e.eval("typeof crypto.subtle"),"undefined");
 }finally{e.dispose()}
});

test('fresh entropy after snapshot restoration and multiple forks',async()=>{
 const base=await createBaseImage({pool:false});
 const e=await createEngine({base,pool:false});
 const before=e.eval("globalThis.initialUuid=crypto.randomUUID()");
 const snapshot=e.snapshotFull();e.dispose();
 const a=await restoreEngine(snapshot,{pool:false}),b=await restoreEngine(snapshot,{pool:false});
 try {
  assert.equal(a.eval('initialUuid'),before);assert.equal(b.eval('initialUuid'),before);
  const u=a.eval('crypto.randomUUID()'),v=b.eval('crypto.randomUUID()');
  assert.equal(new Set([u,v,before]).size,3);
 } finally { a.dispose();b.dispose() }
});
