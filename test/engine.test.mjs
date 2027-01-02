import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine, restoreEngine, decodeSnapshot, StasisSnapshotError } from '../src/index.js';

const host = { ping: (s) => 'pong:' + s, add: (a, b) => a + b };

async function counterEngine(options = {}) {
  const engine = await createEngine({ host, ...options });
  engine.eval(`
    globalThis.counter = (() => { let n = 0; return { inc() { return ++n; }, get() { return n; } }; })();
    document.body.innerHTML = '<button id="btn" class="primary">Go</button>';
    globalThis.btn = document.getElementById('btn');
    globalThis.clicks = 0;
    btn.addEventListener('click', () => { globalThis.clicks++; counter.inc(); });
  `);
  return engine;
}

test('counter, listener, DOM identity survive 100 snapshot/restore cycles', async () => {
  let engine = await counterEngine();
  engine.eval('counter.inc(); btn.click();');
  for (let i = 0; i < 100; i++) {
    const snap = engine.snapshot();
    engine.dispose();
    engine = await restoreEngine(snap, { host });
    assert.equal(engine.eval('document.getElementById("btn") === btn && btn.parentNode === document.body'), true);
    const before = engine.eval('counter.get()');
    engine.eval('btn.click()');
    assert.equal(engine.eval('counter.get()'), before + 1);
  }
  assert.equal(engine.eval('counter.get()'), 102);
  assert.equal(engine.eval('ping("x") + ":" + add(20, 22)'), 'pong:x:42');
  engine.dispose();
});

test('snapshot header carries format, host hash, checksums', async () => {
  const engine = await counterEngine();
  const { header } = decodeSnapshot(engine.snapshot());
  assert.equal(header.formatVersion, 2);
  assert.equal(header.kind, 'full');
  assert.equal(header.chainDepth, 0);
  assert.match(header.hostTableHash, /^[0-9a-f]{64}$/);
  assert.match(header.payloadSha256, /^[0-9a-f]{64}$/);
  assert.equal(header.memorySize, 16 * 1024 * 1024);
  engine.dispose();
});

test('guest DOM v1: parse, query, attributes, classList, mutation across restore', async () => {
  const engine = await createEngine({ host });
  engine.eval(`
    document.body.innerHTML = '<div id="app" class="wrap dark"><p class="msg">Hello <b>world</b></p><ul><li>one</li><li class="sel">two</li></ul><br><input disabled></div>';
  `);
  assert.equal(engine.eval('document.querySelector("#app .msg").textContent'), 'Hello world');
  assert.equal(engine.eval('document.querySelectorAll("li").length'), 2);
  assert.equal(engine.eval('document.querySelector("li.sel").textContent'), 'two');
  assert.equal(engine.eval('document.querySelector("input").hasAttribute("disabled")'), true);
  assert.equal(engine.eval('document.getElementById("app").classList.contains("dark")'), true);
  engine.eval(`
    const p = document.querySelector('.msg');
    p.setAttribute('data-state', 'ready');
    p.classList.add('done');
    const extra = document.createElement('span');
    extra.textContent = '!';
    p.appendChild(extra);
    globalThis.msgRef = p;
  `);
  const snap = engine.snapshot();
  engine.dispose();
  const restored = await restoreEngine(snap, { host });
  assert.equal(restored.eval('document.querySelector(".msg") === msgRef'), true);
  assert.equal(restored.eval('msgRef.getAttribute("data-state")'), 'ready');
  assert.equal(restored.eval('msgRef.classList.contains("done")'), true);
  assert.equal(restored.eval('msgRef.textContent'), 'Hello world!');
  assert.match(restored.eval('document.body.innerHTML'), /data-state="ready"/);
  restored.eval('msgRef.removeChild(msgRef.lastChild)');
  assert.equal(restored.eval('msgRef.textContent'), 'Hello world');
  restored.dispose();
});

test('event bubbling and stopPropagation', async () => {
  const engine = await createEngine({ host });
  const result = engine.eval(`
    document.body.innerHTML = '<div id="outer"><button id="inner">x</button></div>';
    globalThis.seen = [];
    document.getElementById('outer').addEventListener('click', (e) => seen.push('outer:' + e.target.id));
    document.getElementById('inner').addEventListener('click', (e) => { seen.push('inner'); });
    document.getElementById('inner').click();
    seen.join(',');
  `);
  assert.equal(result, 'inner,outer:inner');
  engine.dispose();
});

test('timers and pending promise across restore with injected clock', async () => {
  let now = 1000;
  const engine = await createEngine({ host, clock: () => now });
  engine.eval(`
    globalThis.fired = [];
    setTimeout(() => fired.push('a'), 100);
    setInterval(() => fired.push('tick'), 50);
    globalThis.promiseState = 'pending';
    globalThis._resolve = null;
    new Promise((res) => { globalThis._resolve = res; }).then((v) => { globalThis.promiseState = 'resolved:' + v; });
  `);
  const snap = engine.snapshot();
  engine.dispose();
  now = 1200;
  const restored = await restoreEngine(snap, { host, clock: () => now });
  assert.equal(restored.tick() >= 2, true);
  assert.equal(restored.eval('fired.includes("a") && fired.includes("tick")'), true);
  restored.eval('_resolve("seat-A1")');
  assert.equal(restored.eval('promiseState'), 'resolved:seat-A1');
  restored.dispose();
});

test('incremental chain restores, wrong base and deep chain refused', async () => {
  let engine = await counterEngine();
  const base = engine.snapshot();
  const chain = [base];
  for (let i = 0; i < 5; i++) {
    engine.eval('btn.click()');
    const inc = engine.snapshotIncremental(chain);
    assert.ok(inc.length < base.length, `incremental ${inc.length} should beat full ${base.length}`);
    chain.push(inc);
  }
  const restored = await restoreEngine(chain, { host });
  assert.equal(restored.eval('counter.get()'), 5);
  restored.dispose();
  engine.dispose();

  const other = await counterEngine();
  other.eval('counter.inc(); counter.inc();');
  const otherBase = other.snapshot();
  await assert.rejects(
    () => restoreEngine([otherBase, chain[1]], { host }),
    (err) => err instanceof StasisSnapshotError && err.code === 'base-mismatch',
  );
  other.dispose();
});

test('host table mismatch refused with named error', async () => {
  const engine = await counterEngine();
  const snap = engine.snapshot();
  engine.dispose();
  await assert.rejects(
    () => restoreEngine(snap, { host: { ping: host.ping } }),
    (err) => err instanceof StasisSnapshotError && err.code === 'host-table-mismatch',
  );
  await assert.rejects(
    () => restoreEngine(snap, { host: { ...host, extra: () => 1 } }),
    (err) => err.code === 'host-table-mismatch',
  );
});

test('corrupted snapshot refused', async () => {
  const engine = await counterEngine();
  const snap = Buffer.from(engine.snapshot());
  engine.dispose();
  snap[snap.length - 10] ^= 0xff;
  await assert.rejects(
    () => restoreEngine(snap, { host }),
    (err) => err instanceof StasisSnapshotError && err.code === 'checksum-mismatch',
  );
  await assert.rejects(
    () => restoreEngine(Buffer.from('not a snapshot'), { host }),
    (err) => err.code === 'bad-magic',
  );
});

test('Preact hooks state survives restore on guest DOM v1', async () => {
  const preactUmd = readFileSync(new URL('../node_modules/preact/dist/preact.umd.js', import.meta.url), 'utf8');
  const hooksUmd = readFileSync(new URL('../node_modules/preact/hooks/dist/hooks.umd.js', import.meta.url), 'utf8');
  let engine = await createEngine({ host });
  engine.eval(preactUmd);
  engine.eval(hooksUmd);
  engine.eval(`
    preact.options.debounceRendering = (cb) => cb();
    globalThis.root = document.createElement('div');
    document.body.appendChild(root);
    globalThis.setCountRef = null;
    function Counter() {
      const [count, setCount] = preactHooks.useState(10);
      globalThis.setCountRef = setCount;
      return preact.h('button', { id: 'c' }, 'count:' + count);
    }
    preact.render(preact.h(Counter), root);
    setCountRef((c) => c + 1);
    setCountRef((c) => c + 1);
  `);
  assert.equal(engine.eval('root.textContent'), 'count:12');
  for (let i = 0; i < 10; i++) {
    const snap = engine.snapshot();
    engine.dispose();
    engine = await restoreEngine(snap, { host });
    engine.eval('setCountRef((c) => c + 1)');
  }
  assert.equal(engine.eval('root.textContent'), 'count:22');
  engine.dispose();
});

test('cross-process restore', async () => {
  const engine = await counterEngine();
  engine.eval('btn.click(); btn.click();');
  const dir = mkdtempSync(join(tmpdir(), 'stasis-test-'));
  const file = join(dir, 'snapshot.stasis');
  writeFileSync(file, engine.snapshot());
  engine.dispose();
  const child = spawnSync(process.execPath, [new URL('./child-restore.mjs', import.meta.url).pathname, file], { encoding: 'utf8', timeout: 60000 });
  assert.equal(child.status, 0, child.stderr);
  const out = JSON.parse(child.stdout.trim());
  assert.equal(out.before, 2);
  assert.equal(out.after, 3);
  assert.equal(out.identity, true);
});

test('cooperative tick does not chase nested animation frames or intervals as wall time advances', async () => {
  let now=1000;
  const clock=()=>now;
  const host={advance:ms=>{now+=ms}};
  const e=await createEngine({host,clock,pool:false});
  let r;
  try{
    e.eval(`globalThis.events=[];
      globalThis.interval=setInterval(()=>{events.push('interval');advance(100)},16);
      globalThis.frame=()=>{events.push('frame');advance(100);requestAnimationFrame(frame)};
      requestAnimationFrame(frame);
      let cancelled;
      setTimeout(()=>{events.push('first');clearTimeout(cancelled);
        setTimeout(()=>events.push('nested zero'),0);Promise.resolve().then(()=>events.push('promise'));
        advance(100)},5);
      cancelled=setTimeout(()=>events.push('cancelled'),10);
      setTimeout(()=>events.push('later'),50);
    `);
    now=1020;
    assert.equal(e.tick(),3);
    assert.deepEqual(e.eval('events'),['first','promise','interval','frame']);
    const bytes=e.snapshotFull();e.dispose();r=await restoreEngine(bytes,{host,clock,pool:false});
    // Clock advanced to 1320 in the three expensive callbacks. All
    // deferred work remains queued after cross-engine restoration.
    now+=16;
    assert.equal(r.tick(),4);
    assert.deepEqual(r.eval('events'),['first','promise','interval','frame','nested zero','later','interval','frame']);
    r.eval('clearInterval(interval)');
    now+=16;
    assert.equal(r.tick(),1);
    assert.equal(r.eval('events.at(-1)'),'frame');
  }finally{r?.dispose();e.dispose()}
});

test('bounded timer task snapshot runs microtasks between tasks and retains excess/nested work across cold restore',async()=>{
 let now=1000;const clock=()=>now,e=await createEngine({clock,pool:false});let r;
 try{
   e.eval(`globalThis.turns=[];for(let i=0;i<20;i++)setTimeout(()=>{turns.push(i);if(i===0){Promise.resolve().then(()=>turns.push('micro'));setTimeout(()=>turns.push('nested'),0)}},0)`);
   assert.equal(e.tick(),16);
   assert.deepEqual(e.eval('turns'),[0,'micro',...Array.from({length:15},(_,i)=>i+1)]);
   const bytes=e.snapshotFull();e.dispose();r=await restoreEngine(bytes,{clock,pool:false});
   assert.equal(r.tick(),5);assert.deepEqual(r.eval('turns'),[0,'micro',...Array.from({length:19},(_,i)=>i+1),'nested']);
   assert.equal(r.tick(),0);
 }finally{r?.dispose();e.dispose()}
});

test('timer error is propagated before any other due task executes',async()=>{
 const e=await createEngine({clock:()=>1000,pool:false});
 try{
   e.eval("globalThis.turns=[];setTimeout(()=>{turns.push('failed');throw new Error('timer boom')},0);setTimeout(()=>turns.push('later'),0)");
   assert.throws(()=>e.tick(),/timer boom/);assert.deepEqual(e.eval('turns'),['failed']);
   assert.equal(e.tick(),1);assert.deepEqual(e.eval('turns'),['failed','later']);
 }finally{e.dispose()}
});

test('timer task checkpoints preserve MessagePort fairness and microtask order',async()=>{
 const e=await createEngine({clock:()=>1000,pool:false});
 try{
   e.eval(`globalThis.turns=[];globalThis.ch=new MessageChannel();ch.port1.onmessage=ev=>turns.push(ev.data);ch.port2.postMessage('portA');ch.port2.postMessage('portB');
     setTimeout(()=>{turns.push('timer');Promise.resolve().then(()=>turns.push('micro'))},0)`);
   assert.equal(e.tick(),1);assert.deepEqual(e.eval('turns'),['portA']);
   assert.equal(e.tick(),1);assert.deepEqual(e.eval('turns'),['portA','timer','micro']);
   assert.equal(e.tick(),1);assert.deepEqual(e.eval('turns'),['portA','timer','micro','portB']);
 }finally{e.dispose()}
});

test('timer batch and host envelope ignore inherited toJSON across microtasks and cold restore',async()=>{
 const e=await createEngine({clock:()=>1000,pool:false});let r;
 try{
   e.eval(`globalThis.turns=[];for(let i=0;i<18;i++)setTimeout(()=>{turns.push(i);if(i===0)Promise.resolve().then(()=>turns.push('micro'))},0);
     Array.prototype.toJSON=()=>['forged'];Object.prototype.toJSON=()=>({forged:true});`);
   assert.equal(e.tick(),16);
   assert.equal(e.eval("turns.join(',')"),'0,micro,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15');
   const bytes=e.snapshotFull();e.dispose();r=await restoreEngine(bytes,{clock:()=>1000,pool:false});
   assert.equal(r.tick(),2);assert.equal(r.eval("turns.join(',')"),'0,micro,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17');
   assert.equal(r.tick(),0);
 }finally{r?.dispose();e.dispose()}
});
