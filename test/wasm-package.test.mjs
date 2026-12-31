import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEngine, restoreEngine, createBaseImage, createPool, decodeHeader, ENGINE_ABI,
} from '../src/index.js';

test('wasm package: snapshot/restore preserves JS state, closures, DOM', async () => {
  const a = await createEngine();
  a.eval('globalThis.c = 41; globalThis.inc = () => ++c; document.body.innerHTML = "<button id=b>hi</button>";');
  a.eval('inc()');
  const snap = a.snapshot();
  assert.equal(decodeHeader(snap).engineAbi, ENGINE_ABI);
  a.dispose();
  const b = await restoreEngine(snap);
  assert.equal(b.eval('c'), 42);
  assert.equal(b.eval('inc()'), 43);
  assert.equal(b.eval('document.querySelector("#b").textContent'), 'hi');
  assert.equal(b.eval("'onclick' in document.querySelector('#b')"), true);
  b.dispose();
});

test('wasm package: base + pagediff fork, host functions', async () => {
  const host = { double: (n) => n * 2 };
  const base = await createBaseImage({ host });
  const tab = await createEngine({ host, base: base });
  tab.eval('globalThis.v = double(21)');
  const diff = tab.snapshot();
  assert.equal(decodeHeader(diff).kind, 'pagediff');
  tab.dispose();
  const revived = await restoreEngine([base, diff], { host });
  assert.equal(revived.eval('v'), 42);
  assert.equal(revived.eval('double(2)'), 4);
  revived.dispose();
  await assert.rejects(() => restoreEngine([base, diff], { host: {} }), /host table/);
});

test('wasm package: pool checkout isolates tenants', async () => {
  const pool = createPool({ size: 2 });
  const base = await createBaseImage();
  const one = await pool.fork(base);
  one.eval('globalThis.secret = "tenant-one"');
  const snap = one.snapshot();
  one.dispose();
  const two = await pool.fork(base);
  assert.equal(two.eval('typeof secret'), 'undefined');
  two.dispose();
  const back = await restoreEngine([base, snap], { pool });
  assert.equal(back.eval('secret'), 'tenant-one');
  back.dispose();
  pool.dispose();
});

test('public npm host: ESM source resolution, fetch lease, and snapshot/revive', async () => {
  const { NetworkPolicy, moduleResolverHostEntry } = await import('../src/index.js');
  const host=moduleResolverHostEntry(url=>url==='https://example.test/app/util.js'?'export const answer = 42;':null);
  const policy=new NetworkPolicy('https://example.test/app/','npm-tab').allowMutations();
  const a=await createEngine({host}); a.configureNetwork(policy);
  a.runScripts([{index:0,kind:'module',code:"import { answer } from './util.js'; globalThis.answer=answer; const r=await fetch('/submit',{method:'POST',body:'payload'}); globalThis.result=await r.text();"}],policy.documentUrl);
  assert.equal(a.eval('answer'),42);
  const {requests}=a.drainNetwork(policy);
  assert.equal(requests.length,1);
  const [req]=requests;
  assert.equal(req.operationId,'npm-tab:1');
  assert.equal(Buffer.from(req.body).toString(),'payload');
  const snap=a.snapshot(); a.dispose();
  const b=await restoreEngine(snap,{host});
  assert.equal(b.drainNetwork(policy).requests.length,0);
  assert.equal(b.pendingNetwork()[0].state,'leased');
  assert.equal(b.completeNetwork(policy,req.sequence,{status:200,statusText:'OK',headers:[],body:Buffer.from('done'),url:req.url,redirected:false}),true);
  assert.equal(b.eval('result'),'done');
  assert.equal(b.completeNetwork(policy,req.sequence,'interrupted'),false);
  b.dispose();
});
test('public npm host: build fingerprint rejected, deny unauthorized egress', async () => {
  const { NetworkPolicy } = await import('../src/index.js');
  const a=await createEngine();
  const policy=new NetworkPolicy('https://example.test/','check');
  a.configureNetwork(policy);
  a.eval("fetch('https://other.test/').catch(e=>globalThis.denied=e.name)");
  assert.deepEqual(a.drainNetwork(policy).requests,[]);
  assert.equal(a.eval('denied'),'TypeError');
  const snap=a.snapshot(); a.dispose();
  const header=decodeHeader(snap);
  assert.match(header.guestImageSha256,/^[0-9a-f]{64}$/);
  const index=snap.indexOf(Buffer.from(header.guestImageSha256));
  snap[index]=snap[index]===48?49:48;
  await assert.rejects(()=>restoreEngine(snap),e=>e.code==='guest-image-mismatch');
});
test('public npm host: expanded heap restores and never contaminates a smaller pooled tenant', async () => {
  const pool=createPool({size:2});
  const base=await createBaseImage();
  const large=await pool.fork(base);
  large.eval('globalThis.buf=new Uint8Array(25*1024*1024); buf[buf.length-1]=77;');
  const snap=large.snapshot();
  assert.equal(decodeHeader(snap).kind,'full');
  assert.ok(decodeHeader(snap).memorySize > decodeHeader(base).memorySize);
  large.dispose();
  const revived=await restoreEngine(snap,{pool});
  assert.equal(revived.eval('buf[buf.length-1]'),77);
  revived.dispose();
  const small=await pool.fork(base);
  assert.equal(small.eval('typeof buf'),'undefined');
  small.dispose(); pool.dispose();
});
test('public npm host: replay multi-delta chain against rolling page hashes', async () => {
  const base=await createBaseImage();
  const a=await createEngine({base});
  a.eval('globalThis.buf=new Uint8Array(300000); buf[0]=12');
  const chain=[base,a.snapshot({rebase:false})];
  a.eval('buf[100000]=21');
  chain.push(a.snapshotIncremental(chain));
  a.eval('buf[200000]=42');
  chain.push(a.snapshotIncremental(chain));
  a.dispose();
  const b=await restoreEngine(chain);
  assert.deepEqual(b.eval('[buf[0],buf[100000],buf[200000]]'),[12,21,42]);
  b.dispose();
});
