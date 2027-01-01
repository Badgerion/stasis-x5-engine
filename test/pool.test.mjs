import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBaseImage, createEngine, restoreEngine, createPool,
  setDefaultPool, decodeSnapshot,
} from '../src/index.js';

const host = { ping: (s) => 'pong:' + s, add: (a, b) => a + b };

test('pool: warmup, fork, restore, stats', async () => {
  const base = await createBaseImage({ host });
  const pool = createPool({ size: 2, host, base });
  const warmed = await pool.warmup();
  assert.equal(warmed.idle, 2);
  assert.equal(warmed.totalInstances, 2);
  assert.equal(warmed.estimatedMemoryBytes, 2 * 16 * 1024 * 1024);

  const tab = await pool.fork();
  tab.eval('globalThis.n = 41; document.body.innerHTML = "<button id=b>Go</button>"');
  const diff = tab.snapshot();
  assert.equal(decodeSnapshot(diff).header.kind, 'pagediff');
  tab.dispose();
  assert.equal(pool.stats().idle, 2);

  const revived = await pool.restore(diff);
  assert.equal(revived.eval('n'), 41);
  assert.equal(revived.eval('document.getElementById("b").textContent'), 'Go');
  revived.dispose();

  const stats = pool.stats();
  assert.ok(stats.hits >= 2, `hits ${stats.hits}`);
  assert.equal(stats.fallbacks, 0);
  assert.equal(stats.pooledRestores, stats.restores);
  assert.ok(stats.checkoutMs.median !== null);
  assert.ok(stats.restoreMs.median !== null);
  pool.dispose();
  assert.equal(pool.stats().idle, 0);
});

test('pool: no state leak between tenants on reuse', async () => {
  const base = await createBaseImage({ host });
  const pool = createPool({ size: 1, host, base });
  await pool.warmup();

  const a = await pool.fork();
  a.eval(`
    globalThis.secret = 'TOPSECRET-A';
    localStorage.setItem('token', 'TOPSECRET-A');
    document.body.innerHTML = '<p id="x">TOPSECRET-A</p>';
    globalThis.counter = (() => { let n = 100; return () => ++n; })();
  `);
  const diffA = a.snapshot();
  a.dispose(); // checkin, dirty

  // Same single instance, next tenant forks fresh from base.
  const b = await pool.fork();
  assert.equal(b.eval('typeof secret'), 'undefined');
  assert.equal(b.eval('localStorage.getItem("token")'), null);
  assert.equal(b.eval('document.getElementById("x")'), null);
  assert.equal(b.eval('typeof counter'), 'undefined');
  b.eval('globalThis.secret = "B-only"');
  b.dispose();

  // And restoring A on the reused instance brings back exactly A.
  const ra = await pool.restore(diffA);
  assert.equal(ra.eval('secret'), 'TOPSECRET-A');
  assert.equal(ra.eval('counter()'), 101);
  ra.dispose();
  pool.dispose();
});

test('pool: host closures rebind per tenant, same table shape', async () => {
  const hostA = { who: () => 'tenant-A' };
  const hostB = { who: () => 'tenant-B' };
  const base = await createBaseImage({ host: hostA });
  const pool = createPool({ size: 1, host: hostA, base });
  await pool.warmup();

  const a = await pool.fork({ host: hostA });
  assert.equal(a.eval('who()'), 'tenant-A');
  a.dispose();

  // Same instance, same host names, different closures.
  const b = await pool.fork({ host: hostB });
  assert.equal(b.eval('who()'), 'tenant-B');
  b.dispose();
  pool.dispose();
});

test('pool: buckets segregated by host hash and base id', async () => {
  const host2 = { ping: host.ping, add: host.add, extra: () => 1 };
  const base = await createBaseImage({ host });
  const base2 = await createBaseImage({ host: host2 });
  const pool = createPool({ size: 2, host, base });
  await pool.warmup();
  assert.equal(pool.stats().buckets.length, 1);

  // Different host table: cannot take the warmed bucket, creates its own
  // only if capacity allows. Size 2 already full of bucket 1, so this
  // falls back cold instead of reusing a mismatched instance.
  const tab2 = await pool.fork({ host: host2, base: base2 });
  assert.equal(tab2.eval('extra()'), 1);
  tab2.dispose();
  const stats = pool.stats();
  assert.ok(stats.fallbacks >= 1, `fallbacks ${stats.fallbacks}`);
  assert.equal(stats.totalInstances, 2);
  pool.dispose();
});

test('pool: exhaustion falls back cold, never blocks', async () => {
  const base = await createBaseImage({ host });
  const pool = createPool({ size: 1, host, base });
  await pool.warmup();
  const a = await pool.fork(); // takes the one instance
  const b = await pool.fork(); // exhausted: cold ephemeral
  b.eval('globalThis.marker = "cold"');
  assert.equal(b.eval('marker'), 'cold');
  assert.ok(pool.stats().fallbacks >= 1);
  b.dispose(); // real dispose, not checkin
  assert.equal(pool.stats().idle, 0);
  a.dispose();
  assert.equal(pool.stats().idle, 1);
  pool.dispose();
});

test('pool: size zero always falls back cold', async () => {
  const base = await createBaseImage({ host });
  const pool = createPool({ size: 0, host, base });
  const tab = await pool.fork();
  tab.eval('globalThis.n = 7');
  assert.equal(tab.eval('n'), 7);
  tab.dispose();
  assert.equal(pool.stats().idle, 0);
  assert.ok(pool.stats().fallbacks >= 1);
  pool.dispose();
});

test('pool: idle timeout evicts', async () => {
  const base = await createBaseImage({ host });
  const pool = createPool({ size: 1, host, base, idleTimeoutMs: 30 });
  await pool.warmup();
  assert.equal(pool.stats().idle, 1);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(pool.stats().idle, 0);
  assert.ok(pool.stats().evicted >= 1);
  // Still functional after eviction: creates on demand.
  const tab = await pool.fork();
  tab.eval('globalThis.n = 3');
  assert.equal(tab.eval('n'), 3);
  tab.dispose();
  pool.dispose();
});

test('pool: memory cap bounds instances', async () => {
  const base = await createBaseImage({ host });
  const pool = createPool({
    size: 4, host, base, maxMemoryBytes: 16 * 1024 * 1024,
  });
  await pool.warmup(4);
  const stats = pool.stats();
  assert.equal(stats.totalInstances, 1);
  assert.equal(stats.estimatedMemoryBytes, 16 * 1024 * 1024);
  assert.equal(stats.maxMemoryBytes, 16 * 1024 * 1024);
  assert.equal(stats.memoryBytesPerInstance, 16 * 1024 * 1024);
  pool.dispose();
});

test('pool: default pool used by restoreEngine, pool:false forces cold', async () => {
  const base = await createBaseImage({ host });
  const pool = createPool({ size: 1, host, base });
  await pool.warmup();
  const tab = await createEngine({ host, base, pool: false });
  tab.eval('globalThis.n = 55');
  const diff = tab.snapshot();
  tab.dispose();

  setDefaultPool(pool);
  try {
    const revived = await restoreEngine(diff, { host, base });
    assert.equal(revived.eval('n'), 55);
    revived.dispose();
    assert.ok(pool.stats().pooledRestores >= 1);
    const cold = await restoreEngine(diff, { host, base, pool: false });
    assert.equal(cold.eval('n'), 55);
    cold.dispose();
  } finally {
    setDefaultPool(null);
    pool.dispose();
  }
});

test('pool: fresh engine without base snapshots full, no internal diff leak', async () => {
  const pool = createPool({ size: 1, host });
  await pool.warmup();
  const tab = await pool.createEngine();
  tab.eval('globalThis.secret = "fresh-A"; globalThis.n = 9');
  const snap = tab.snapshot();
  assert.equal(decodeSnapshot(snap).header.kind, 'full');
  tab.dispose();
  const next = await pool.createEngine();
  assert.equal(next.eval('typeof secret'), 'undefined');
  next.dispose();
  const revived = await pool.restore(snap);
  assert.equal(revived.eval('n'), 9);
  assert.equal(revived.eval('secret'), 'fresh-A');
  revived.dispose();
  pool.dispose();
});

test('pool: 100 pooled cycles preserve identity', async () => {
  const base = await createBaseImage({ host });
  const pool = createPool({ size: 1, host, base });
  await pool.warmup();
  let tab = await pool.fork();
  tab.eval(`
    document.body.innerHTML = '<button id="btn">Go</button>';
    globalThis.btn = document.getElementById('btn');
    globalThis.clicks = 0;
    btn.addEventListener('click', () => { globalThis.clicks++; });
    btn.click();
  `);
  for (let i = 0; i < 100; i++) {
    const diff = tab.snapshot();
    tab.dispose();
    tab = await pool.restore(diff);
    assert.equal(tab.eval('document.getElementById("btn") === btn'), true);
    tab.eval('btn.click()');
  }
  assert.equal(tab.eval('clicks'), 101);
  tab.dispose();
  const stats = pool.stats();
  assert.equal(stats.totalInstances, 1);
  assert.ok(stats.hits >= 100, `hits ${stats.hits}`);
  pool.dispose();
});

test('pool: private layout provider is discarded between engine lifecycles and snapshots stay portable', async () => {
  const base=await createBaseImage();
  const pool=createPool({size:1,base});await pool.warmup();
  let a,b,restored;
  try{
    a=await pool.fork();
    a.loadNativeDocument('<style>#a{width:77px;color:red}</style><div id=a>A</div>');
    assert.equal(a.eval("document.getElementById('a').offsetWidth"),77);
    const oldProvider=a._slot.defaultLayoutProvider;
    assert.equal(typeof oldProvider,'function');
    const snapshot=a.snapshotFull();a.dispose();
    assert.equal(a._slot.defaultLayoutProvider,null);
    b=await pool.fork();
    assert.notEqual(b._slot.defaultLayoutProvider,oldProvider);
    b.loadNativeDocument('<style>#a{width:93px;color:blue}</style><div id=a>B</div>');
    assert.deepEqual(b.eval("[document.getElementById('a').offsetWidth,getComputedStyle(document.getElementById('a')).color]"),[93,'rgb(0, 0, 255)']);
    b.dispose();
    restored=await pool.restore(snapshot);
    assert.notEqual(restored._slot.defaultLayoutProvider,oldProvider);
    assert.deepEqual(restored.eval("document.getElementById('a').style.width='82px';[document.getElementById('a').offsetWidth,getComputedStyle(document.getElementById('a')).color]"),[82,'rgb(255, 0, 0)']);
  }finally{a?.dispose();b?.dispose();restored?.dispose();pool.dispose()}
});

test('pool: concurrent/repeated warmup and retained cap while a lease is active', async () => {
  const base=await createBaseImage({host});
  const pool=createPool({size:1,host,base});
  await Promise.all([pool.warmup(1),pool.warmup(1),pool.warmup(1)]);
  assert.equal(pool.stats().totalInstances,1);
  assert.equal(pool.stats().idle,1);
  const lease=await pool.fork();
  await pool.warmup(1);
  assert.equal(pool.stats().totalInstances,1);
  const fallback=await pool.fork();
  assert.equal(pool.stats().totalInstances,1);
  fallback.dispose();lease.dispose();
  assert.equal(pool.stats().idle,1);
  pool.dispose();
  const zero=createPool({size:3,host,base,maxMemoryBytes:0});
  await zero.warmup();
  assert.equal(zero.stats().totalInstances,0);
  zero.dispose();
});

test('pool: a checked host table is immutable for one lease despite caller map changes',async()=>{
  const original={z:()=> 'original-z',a:()=> 'original-a'};
  const base=await createBaseImage({host:original});
  const pool=createPool({size:1,base,host:original});await pool.warmup();
  let a,b,restored;
  try {
    const map={...original};
    a=await pool.fork({host:map});
    a.eval('globalThis.saved=z');
    delete map.a;map.z=()=> 'later-z';map.zz=()=> 'wrong-id';
    assert.deepEqual(a.eval('[a(),z(),saved()]'),['original-a','original-z','original-z']);
    const snap=a.snapshot();a.dispose();
    const next={a:()=> 'tenant-B-a',z:()=> 'tenant-B-z'};
    const pending=pool.restore(snap,{host:next});
    delete next.a;next.zz=()=> 'wrong-id';next.z=()=> 'after-check-z';
    b=await pending;
    assert.deepEqual(b.eval('[a(),z(),saved()]'),['tenant-B-a','tenant-B-z','tenant-B-z']);
    assert.throws(()=>a.eval('saved()'),/disposed/);
    assert.throws(()=>a.snapshotIncremental(base),/disposed/);
    b.dispose();
    restored=await pool.restore(snap,{host:original});
    assert.equal(restored.eval('saved()'),'original-z');
    assert.equal(pool.stats().totalInstances,1);
    assert.ok(pool.stats().hits>=3);
  }finally{a?.dispose();b?.dispose();restored?.dispose();pool.dispose()}
});

test('host table: cold create and restore bind the checked own functions before awaiting guest compilation',async()=>{
  let a,b;
  try {
    const map={a:()=> 'first-a',z:()=> 'first-z'};
    const pending=createEngine({host:map,pool:false});
    delete map.a;map.zz=()=> 'wrong-id';map.z=()=> 'later-z';
    a=await pending;
    assert.deepEqual(a.eval('[a(),z()]'),['first-a','first-z']);
    const snap=a.snapshotFull();
    const next={a:()=> 'second-a',z:()=> 'second-z'};
    const restore=restoreEngine(snap,{host:next,pool:false});
    delete next.a;next.zz=()=> 'wrong-id';next.z=()=> 'later-z';
    b=await restore;
    assert.deepEqual(b.eval('[a(),z()]'),['second-a','second-z']);
    for(const name of ['bad\0name','\ud800','__stasisNow','__stasisNativeLayout','__stasisRandomBytes'])
      await assert.rejects(createEngine({host:{[name]:()=>1},pool:false}),/invalid or reserved/);
  }finally{a?.dispose();b?.dispose()}
});
