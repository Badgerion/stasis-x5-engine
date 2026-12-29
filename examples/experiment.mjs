// Runtime snapshot experiment: QuickJS inside WebAssembly, snapshot = WASM linear memory image.
// Restore = fresh WASM instance + deterministic host re-registration + memory overwrite.
import { newQuickJSWASMModule, RELEASE_SYNC } from 'quickjs-emscripten';
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync, brotliCompressSync, constants as zc } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const hostLog = [];

async function makeInstance(memoryBytes = 16 * 1024 * 1024) {
  const t0 = performance.now();
  // Pre-size linear memory to the snapshot. Growing from JS after instantiation
  // detaches Emscripten's heap views, so restore must instantiate at final size.
  const pages = Math.max(256, Math.ceil(memoryBytes / 65536));
  const variant = {
    ...RELEASE_SYNC,
    importModuleLoader: async () => {
      const loader = await RELEASE_SYNC.importModuleLoader();
      return (options = {}) => loader({ ...options, arguments: [], thisProgram: 'hollow-snapshot', wasmMemory: new WebAssembly.Memory({ initial: pages, maximum: 32768 }) });
    },
  };
  const q = await newQuickJSWASMModule(variant);
  const ctx = q.newContext();
  // Host functions MUST be registered in identical order on every restore:
  // guest heap stores host-ref ids, the id-to-function table lives host-side.
  const hostPing = ctx.newFunction('hostPing', (msgHandle) => {
    hostLog.push(ctx.getString(msgHandle));
    return ctx.newString('pong');
  });
  ctx.setProp(ctx.global, 'hostPing', hostPing);
  hostPing.dispose();
  const hostAdd = ctx.newFunction('hostAdd', (a, b) => ctx.newNumber(ctx.getNumber(a) + ctx.getNumber(b)));
  ctx.setProp(ctx.global, 'hostAdd', hostAdd);
  hostAdd.dispose();
  return { q, ctx, instantiateMs: performance.now() - t0 };
}

function evalDump(ctx, code) {
  const r = ctx.evalCode(code);
  if (r.error) {
    const e = ctx.dump(r.error); r.error.dispose();
    throw new Error('guest error: ' + JSON.stringify(e));
  }
  const v = ctx.dump(r.value); r.value.dispose(); return v;
}

function snapshot(inst) {
  const t0 = performance.now();
  const bytes = Buffer.from(inst.q.module.HEAPU8); // copy of linear memory
  return { bytes, ms: performance.now() - t0 };
}

async function restore(bytes) {
  const inst = await makeInstance(bytes.length);
  const t0 = performance.now();
  const ext = inst.q.module.quickjsEmscriptenInit();
  const mem = ext.getWasmMemory();
  new Uint8Array(mem.buffer).set(bytes);
  const overwriteMs = performance.now() - t0;
  return { ...inst, overwriteMs, restoreTotalMs: inst.instantiateMs + overwriteMs };
}

const SETUP = `
  // private closure counter
  globalThis.counter = (() => { let n = 0; return { inc(){ return ++n; }, get(){ return n; } }; })();
  // minimal DOM-ish tree, all guest-side objects
  class El {
    constructor(tag, id){ this.tagName = tag.toUpperCase(); this.id = id || ''; this.children = []; this.listeners = {}; this.textContent = ''; this.parentNode = null; }
    appendChild(c){ c.parentNode = this; this.children.push(c); return c; }
    addEventListener(type, fn){ (this.listeners[type] ||= []).push(fn); }
    dispatch(type){ for (const fn of (this.listeners[type] || [])) fn({ type, target: this }); }
  }
  globalThis.documentShim = {
    body: new El('body'),
    _byId: {},
    createElement(tag){ return new El(tag); },
    register(el){ this._byId[el.id] = el; this.body.appendChild(el); return el; },
    getElementById(id){ return this._byId[id] || null; },
  };
  globalThis.btn = documentShim.register(Object.assign(new El('button', 'btn'), {}));
  globalThis.clicks = 0;
  btn.addEventListener('click', () => { globalThis.clicks++; counter.inc(); });
  // pending promise resolved after restore
  globalThis.promiseState = 'pending';
  globalThis._resolveLater = null;
  new Promise((res) => { globalThis._resolveLater = res; }).then((v) => { globalThis.promiseState = 'resolved:' + v; });
  'setup-done';
`;

async function main() {
  const results = { node: process.version, arch: process.arch, platform: process.platform };

  // --- Build initial instance, snapshot ---
  const A = await makeInstance();
  results.instantiateMs = +A.instantiateMs.toFixed(2);
  const tSetup = performance.now();
  evalDump(A.ctx, SETUP);
  evalDump(A.ctx, 'counter.inc(); btn.dispatch("click");');
  results.setupEvalMs = +(performance.now() - tSetup).toFixed(2);
  results.hostPingBefore = evalDump(A.ctx, 'hostPing("before") + ":" + hostAdd(20, 22)');
  const snapA = snapshot(A);
  results.snapshotRawBytes = snapA.bytes.length;
  results.snapshotCopyMs = +snapA.ms.toFixed(2);
  results.nonzeroBytes = snapA.bytes.reduce((a, b) => a + (b !== 0 ? 1 : 0), 0);
  let t = performance.now();
  const gz = gzipSync(snapA.bytes, { level: 6 });
  results.gzipBytes = gz.length; results.gzipMs = +(performance.now() - t).toFixed(2);
  t = performance.now();
  const br = brotliCompressSync(snapA.bytes, { params: { [zc.BROTLI_PARAM_QUALITY]: 5 } });
  results.brotliBytes = br.length; results.brotliMs = +(performance.now() - t).toFixed(2);
  writeFileSync(new URL('../snapshot.bin', import.meta.url), snapA.bytes);

  // --- 100 destruction/restoration cycles, fresh instance each time ---
  let bytes = snapA.bytes;
  const cycleMs = [];
  let identityOk = 0, listenerOk = 0;
  for (let i = 0; i < 100; i++) {
    const inst = await restore(bytes);
    const before = evalDump(inst.ctx, 'counter.get()');
    const ident = evalDump(inst.ctx, 'documentShim.getElementById("btn") === btn && btn.parentNode === documentShim.body');
    if (ident) identityOk++;
    const clicksBefore = evalDump(inst.ctx, 'clicks');
    evalDump(inst.ctx, 'btn.dispatch("click")'); // listener increments clicks and counter
    const after = evalDump(inst.ctx, 'counter.get()');
    const clicksAfter = evalDump(inst.ctx, 'clicks');
    if (after === before + 1 && clicksAfter === clicksBefore + 1) listenerOk++;
    const s = snapshot(inst);
    bytes = s.bytes;
    cycleMs.push(inst.restoreTotalMs + s.ms);
  }
  results.cycles = 100;
  results.finalCounter = evalDump((await restore(bytes)).ctx, 'counter.get()');
  results.identityOkCycles = identityOk;
  results.listenerOkCycles = listenerOk;
  cycleMs.sort((a, b) => a - b);
  results.cycleMsMedian = +cycleMs[50].toFixed(2);
  results.cycleMsP95 = +cycleMs[94].toFixed(2);
  results.cycleMsMax = +cycleMs[99].toFixed(2);

  // --- Host functions + pending promise after restore ---
  const B = await restore(bytes);
  results.hostPingAfterRestore = evalDump(B.ctx, 'hostPing("after") + ":" + hostAdd(1, 2)');
  evalDump(B.ctx, '_resolveLater("seat-A1")');
  B.ctx.runtime.executePendingJobs();
  results.promiseAfterRestore = evalDump(B.ctx, 'promiseState');
  results.hostLog = [...hostLog];

  // --- Incremental snapshot: page diff after one interaction ---
  const C = await restore(bytes);
  const beforeBytes = snapshot(C).bytes;
  evalDump(C.ctx, 'btn.dispatch("click")');
  const afterBytes = snapshot(C).bytes;
  const PAGE = 4096;
  let changedPages = 0, changedBytes = 0;
  const xor = Buffer.alloc(afterBytes.length);
  for (let i = 0; i < afterBytes.length; i++) {
    xor[i] = beforeBytes[i] ^ afterBytes[i];
    if (xor[i] !== 0) changedBytes++;
  }
  for (let p = 0; p < afterBytes.length; p += PAGE) {
    if (!beforeBytes.subarray(p, p + PAGE).equals(afterBytes.subarray(p, p + PAGE))) changedPages++;
  }
  const changedPageChunks = [];
  for (let p = 0; p < afterBytes.length; p += PAGE) {
    if (!beforeBytes.subarray(p, p + PAGE).equals(afterBytes.subarray(p, p + PAGE))) changedPageChunks.push(afterBytes.subarray(p, p + PAGE));
  }
  results.incremental = {
    changedBytes,
    changedPages4k: changedPages,
    pageDiffBytes: changedPages * PAGE,
    changedPagesBrotliBytes: brotliCompressSync(Buffer.concat(changedPageChunks), { params: { [zc.BROTLI_PARAM_QUALITY]: 5 } }).length,
    xorGzipBytes: gzipSync(xor, { level: 6 }).length,
    xorBrotliBytes: brotliCompressSync(xor, { params: { [zc.BROTLI_PARAM_QUALITY]: 5 } }).length,
  };

  // --- Memory growth: allocate past initial 16MiB, snapshot, restore ---
  const D = await restore(bytes);
  evalDump(D.ctx, 'globalThis.big = new Uint8Array(20 * 1024 * 1024); for (let i = 0; i < big.length; i += 4096) big[i] = 7; big.length');
  const snapD = snapshot(D);
  const E = await restore(snapD.bytes);
  results.growth = {
    snapshotBytesAfter20MiBAlloc: snapD.bytes.length,
    restoredBigLength: evalDump(E.ctx, 'big.length'),
    restoredBigSample: evalDump(E.ctx, 'big[4096 * 100]'),
    counterStill: evalDump(E.ctx, 'counter.get()'),
  };

  // --- Cross-process restoration ---
  writeFileSync(new URL('../snapshot.bin', import.meta.url), bytes);
  const child = spawnSync(process.execPath, [new URL('./child-restore.mjs', import.meta.url).pathname, 'child'], { encoding: 'utf8' });
  results.crossProcess = { status: child.status, stdout: child.stdout.trim(), stderr: child.stderr.trim().slice(0, 300) };

  // --- Economics derived from measured sizes ---
  results.economics = {
    rawPerTabMiB: +(results.snapshotRawBytes / 1048576).toFixed(2),
    brotliPerTabKiB: +(results.brotliBytes / 1024).toFixed(1),
    brotli1000TabsMiB: +(results.brotliBytes * 1000 / 1048576).toFixed(1),
    brotli100kTabsGiB: +(results.brotliBytes * 100000 / 1073741824).toFixed(2),
    raw100kTabsGiB: +(results.snapshotRawBytes * 100000 / 1073741824).toFixed(1),
    dataMovedPerCycleBrotliKiB: +(results.brotliBytes * 2 / 1024).toFixed(1),
    dataMovedPerCycleIncrementalKiB: +(results.incremental.pageDiffBytes / 1024).toFixed(1),
  };

  writeFileSync(new URL('../results.json', import.meta.url), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
}

if (process.argv[2] === 'child') {
  const bytes = readFileSync(new URL('../snapshot.bin', import.meta.url));
  const inst = await restore(bytes);
  const before = evalDump(inst.ctx, 'counter.get()');
  evalDump(inst.ctx, 'btn.dispatch("click")');
  const after = evalDump(inst.ctx, 'counter.get()');
  console.log(JSON.stringify({ pid: process.pid, before, after, identity: evalDump(inst.ctx, 'documentShim.getElementById("btn") === btn') }));
} else {
  await main();
}
