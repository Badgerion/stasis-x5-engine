// Reference engine test of the common snapshotable guest API. Unlike
// native Rust tests, this does not implement/claim a secure JS host policy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEngine, restoreEngine } from '../src/index.js';
const networkBootstrap=readFileSync(new URL('../assets/network.js',import.meta.url),'utf8');

test('network guest API preserves pending promise and drain lease in reference-engine snapshot',async()=>{
  let e=await createEngine();
  e.eval(networkBootstrap);
  e.eval("globalThis.__stasisNetworkConfigure('https://example.test/app','tab'); globalThis.result='waiting'; fetch('/api',{method:'POST',body:'hello'}).then(r=>r.json()).then(data=>result=data.n)");
  const batch=e.eval('globalThis.__stasisNetworkDrain()');
  assert.equal(batch.requests.length,1);
  assert.equal(batch.requests[0].method,'POST');
  assert.equal(batch.requests[0].sequence,1);
  const snap=e.snapshot(); e.dispose();
  e=await restoreEngine(snap);
  assert.deepEqual(e.eval('globalThis.__stasisNetworkDrain()').requests,[]);
  assert.equal(e.eval("globalThis.__stasisNetworkComplete(1,{status:200,statusText:'OK',headers:[],body:[123,34,110,34,58,52,50,125],url:'https://example.test/api',redirected:false})"),true);
  assert.equal(e.eval("result"),42);
  assert.equal(e.eval("globalThis.__stasisNetworkComplete(1,{error:'transport-error'})"),false);
  e.dispose();
});
