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

test('runtime safety: deep JS recursion is bounded and recoverable across snapshots', async () => {
  const e = await createEngine({ clock: () => 0 });
  e.eval('globalThis.retained=17; function descend(n){return n===0?1:descend(n-1)+1}');
  assert.equal(e.eval('descend(256)'), 257, 'the previous crash depth must work');
  assert.throws(() => e.eval('descend(100000)'), /stack overflow/);
  assert.equal(e.poisoned, false);
  assert.equal(e.eval('retained'), 17);
  const snapshot=e.snapshotFull(); e.dispose();
  const restored=await restoreEngine(snapshot,{clock:()=>0});
  assert.equal(restored.eval('descend(320)'),321);
  assert.throws(()=>restored.eval('descend(100000)'), /stack overflow/);
  assert.equal(restored.eval('++retained'),18);
  restored.dispose();
});

test('runtime safety: infinite bytecode work and recursive microtasks are bounded', async () => {
  const e=await createEngine({ clock: () => 0 });
  assert.throws(()=>e.eval('while(true){}'), /interrupted/);
  assert.equal(e.eval('20+22'),42);
  assert.throws(()=>e.eval('throw new Error("line1\\nline2 \\"quoted\\"")'), /line1\nline2 "quoted"/);
  assert.throws(()=>e.eval('globalThis.keepScheduling=true; function spin(){if(keepScheduling)Promise.resolve().then(spin)};spin()'), /microtask checkpoint limit/);
  assert.equal(e.poisoned,false);
  assert.equal(e.eval('keepScheduling=false; 7'),7, 'pending jobs preserved for next checkpoint');
  e.dispose();
});

test('runtime safety: fatal host trap invalidates instance and excludes it from pool', async () => {
  const pool=createPool({size:1});
  const base=await createBaseImage({clock:()=>0});
  await pool.warmup(1,{clock:()=>0});
  const e=await pool.fork({base,clock:()=>{throw new Error('clock trap fixture')}});
  assert.throws(()=>e.eval('__stasisNow()'),error=>error.code==='guest-trap');
  assert.equal(e.poisoned,true);
  assert.throws(()=>e.eval('1'),error=>error.code==='guest-trap');
  assert.throws(()=>e.snapshotFull(),error=>error.code==='guest-trap');
  assert.throws(()=>e.memoryImage(),error=>error.code==='guest-trap');
  e.dispose(); assert.equal(pool.stats().idle,0); assert.equal(pool.stats().checkedOut,0);
  const healthy=await pool.fork({base,clock:()=>12});
  assert.equal(healthy.eval('__stasisNow()'),12);
  assert.equal(healthy.poisoned,false);
  healthy.dispose(); pool.dispose();
});

test('runtime safety: classic source filenames enable native dynamic imports', async () => {
  const e=await createEngine();
  e.registerModules({'https://example.test/dist/dep.js':'export const answer=42;'},'https://example.test/dist/');
  e.eval(`__stasisEvalClassic("import('./dep.js').then(m=>globalThis.classicAnswer=m.answer)", 'https://example.test/dist/entry.js')`);
  assert.equal(e.eval('classicAnswer'),42);
  assert.throws(()=>e.eval("__stasisEvalClassic('1','')"),/invalid classic script/);
  e.dispose();
});

test('runtime safety: rejection tracker is bounded, drains once, and survives restore', async () => {
  const e=await createEngine();
  e.eval(`globalThis.p=Promise.reject(new Error('persist')); Promise.reject('handled').catch(()=>{}); globalThis.late=Promise.reject('handled later')`);
  e.eval('late.catch(()=>{})');
  const snap=e.snapshotFull(); e.dispose();
  const r=await restoreEngine(snap);
  assert.deepEqual(r.eval("__stasisTakeUnhandledRejections().rejections.map(x=>({same:x.promise===p,message:x.reason.message}))"),
    [{same:true,message:'persist'}]);
  assert.equal(r.eval('__stasisTakeUnhandledRejections().rejections.length'),0);
  r.eval('for(let i=0;i<80;i++)Promise.reject(i)');
  assert.deepEqual(r.eval('(()=>{let x=__stasisTakeUnhandledRejections();return [x.rejections.length,x.dropped]})()'),[64,16]);
  r.dispose();
});

test('outer guest memory ceiling is a real Wasm limit and is reauthorized before restore', async () => {
  const MiB=1024*1024;
  const small=await createEngine({pool:false,maxGuestMemoryBytes:16*MiB});
  assert.throws(()=>small.eval('globalThis.large=new ArrayBuffer(32*1024*1024); true'));
  if (!small.poisoned) assert.equal(small.memoryImage().length,16*MiB);
  small.dispose();
  const large=await createEngine({pool:false,maxGuestMemoryBytes:64*MiB});
  assert.equal(large.eval('globalThis.large=new ArrayBuffer(32*1024*1024); large.byteLength'),32*MiB);
  const snapshot=large.snapshotFull();
  assert.ok(decodeHeader(snapshot).memorySize>16*MiB);
  await assert.rejects(restoreEngine(snapshot,{pool:false,maxGuestMemoryBytes:16*MiB}),e=>e.code==='guest-memory-limit');
  const revived=await large.restore(snapshot,{pool:false});
  assert.equal(revived.eval('large.byteLength'),32*MiB);
  assert.throws(()=>revived.eval('globalThis.second=new ArrayBuffer(64*1024*1024); true'));
  if (!revived.poisoned) assert.ok(revived.memoryImage().length<=64*MiB);
  revived.dispose();large.dispose();
});

test('pool separates guest memory ceilings and bounds cold fallback', async () => {
  const MiB=1024*1024;
  const base=await createBaseImage({maxGuestMemoryBytes:64*MiB});
  const pool=createPool({size:1,base});
  await pool.warmup(1,{maxGuestMemoryBytes:64*MiB});
  const low=await pool.fork({maxGuestMemoryBytes:16*MiB});
  assert.equal(pool.stats().hits,0);
  assert.throws(()=>low.eval('new ArrayBuffer(32*1024*1024); true'));
  low.dispose();
  const high=await pool.fork({maxGuestMemoryBytes:64*MiB});
  assert.ok(pool.stats().hits>=1);
  assert.equal(high.eval('new ArrayBuffer(32*1024*1024).byteLength'),32*MiB);
  high.dispose();pool.dispose();
});

test('oversized host bridge responses are refused without poisoning or repeated host calls', async () => {
  let calls=0;
  const engine=await createEngine({pool:false,host:{
    tooLarge:()=>{calls++;return 'x'.repeat(64*1024*1024);},
    small:()=>42,
    cycle:()=>{const value={};value.self=value;return value;}
  }});
  assert.throws(()=>engine.eval('tooLarge()'),/host response size invalid/);
  assert.equal(calls,1);
  assert.equal(engine.poisoned,false);
  assert.throws(()=>engine.eval('cycle()'),/not JSON serializable/);
  assert.equal(engine.eval('small()'),42);
  engine.dispose();
});
