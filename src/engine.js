// Stasis Engine core.
//
// A guest JavaScript runtime (QuickJS compiled to WebAssembly) whose entire
// heap lives in WASM linear memory. snapshot() serializes that memory with a
// versioned header; restore creates a fresh WASM instance, re-registers host
// functions in identical deterministic order, verifies the host table hash,
// then overwrites linear memory with the snapshot image. Closures, listeners,
// guest DOM, timers, and pending promises survive because they are all guest
// heap objects.
//
// Host boundary: host functions are NOT in the snapshot. The guest heap
// stores host-ref ids, so registration order is part of the format. The host
// table is sorted by name, internal primitives first, and its hash is stored
// in the snapshot header. Restore with a different table is refused with a
// named error instead of silently binding ids to the wrong functions.
import { newQuickJSWASMModule, RELEASE_SYNC } from 'quickjs-emscripten';
import { GUEST_BOOTSTRAP } from './guest.js';
import {
  StasisSnapshotError, encodeSnapshot, decodeSnapshot, materializeSnapshot,
  xorImages, sha256Hex, MAX_CHAIN_DEPTH,
} from './format.js';

export { StasisSnapshotError, materializeSnapshot, decodeSnapshot };

export const HOST_TABLE_VERSION = 1;
const DEFAULT_MEMORY_BYTES = 16 * 1024 * 1024;
const PAGE = 65536;

// Internal host primitives, registered first, in this exact order, always.
// __stasisNow is the only primitive guest bootstrap needs in phase 1:
// timers run on a guest queue driven by the injected host clock.
const INTERNAL_HOST = ['__stasisNow'];

export function hostTableDescription(host) {
  const userNames = Object.keys(host || {}).sort();
  return { version: HOST_TABLE_VERSION, internal: INTERNAL_HOST, user: userNames };
}

export function hostTableHash(host) {
  return sha256Hex(Buffer.from(JSON.stringify(hostTableDescription(host)), 'utf8'));
}

async function makeInstance(memoryBytes) {
  // Pre-size linear memory to the snapshot. Growing from JS after
  // instantiation detaches Emscripten heap views, so restore must
  // instantiate at final size. Arguments and program name are normalized:
  // Emscripten writes argv into the heap and allocation addresses depend on
  // it, so any difference corrupts restore.
  const pages = Math.max(256, Math.ceil(memoryBytes / PAGE));
  const variant = {
    ...RELEASE_SYNC,
    importModuleLoader: async () => {
      const loader = await RELEASE_SYNC.importModuleLoader();
      return (options = {}) => loader({
        ...options,
        arguments: [],
        thisProgram: 'stasis-engine',
        wasmMemory: new WebAssembly.Memory({ initial: pages, maximum: 32768 }),
      });
    },
  };
  const q = await newQuickJSWASMModule(variant);
  const ctx = q.newContext();
  return { q, ctx };
}

function toGuestValue(ctx, value) {
  if (value === undefined) return ctx.undefined;
  if (value === null) return ctx.null;
  if (typeof value === 'number') return ctx.newNumber(value);
  if (typeof value === 'string') return ctx.newString(value);
  if (typeof value === 'boolean') return value ? ctx.true : ctx.false;
  // Objects cross as JSON. Host functions are primitives boundary in phase 1.
  const json = JSON.stringify(value);
  const r = ctx.evalCode(`JSON.parse(${JSON.stringify(json)})`);
  if (r.error) { r.error.dispose(); return ctx.undefined; }
  return r.value;
}

function registerHost(ctx, host, clock) {
  const now = ctx.newFunction('__stasisNow', () => ctx.newNumber(clock()));
  ctx.setProp(ctx.global, '__stasisNow', now);
  now.dispose();
  for (const name of Object.keys(host || {}).sort()) {
    const fn = host[name];
    if (typeof fn !== 'function') throw new TypeError(`host.${name} is not a function`);
    const handle = ctx.newFunction(name, (...args) => {
      const plain = args.map((a) => ctx.dump(a));
      return toGuestValue(ctx, fn(...plain));
    });
    ctx.setProp(ctx.global, name, handle);
    handle.dispose();
  }
}

class Engine {
  constructor({ q, ctx, host, clock }) {
    this._q = q;
    this._ctx = ctx;
    this._host = host || {};
    this._clock = clock;
    this._disposed = false;
  }

  eval(code) {
    if (this._disposed) throw new Error('engine disposed');
    const r = this._ctx.evalCode(String(code));
    if (r.error) {
      const e = this._ctx.dump(r.error);
      r.error.dispose();
      const message = e && e.message ? `${e.name || 'Error'}: ${e.message}` : JSON.stringify(e);
      throw new Error(`guest error: ${message}`);
    }
    const value = this._ctx.dump(r.value);
    // undefined/null/true/false are context singletons, disposing them
    // poisons later evals.
    if (value !== undefined && value !== null && typeof value !== 'boolean') {
      try { r.value.dispose(); } catch { /* handle already released by pending jobs */ }
    }
    this._ctx.runtime.executePendingJobs();
    return value;
  }

  // Fire due guest timers against the injected host clock, then drain
  // promise jobs. Returns number of timers fired.
  tick() {
    const fired = this.eval('__stasisRunTimers()');
    this._ctx.runtime.executePendingJobs();
    return fired;
  }

  memoryImage() {
    return Buffer.from(this._q.module.HEAPU8);
  }

  snapshot() {
    const memory = this.memoryImage();
    return encodeSnapshot({
      kind: 'full',
      memory,
      hostTableVersion: HOST_TABLE_VERSION,
      hostTableHash: hostTableHash(this._host),
      chainDepth: 0,
    });
  }

  // Incremental snapshot against a base full snapshot (or materialized
  // chain). Payload is XOR diff plus brotli. Chain depth is limited; past
  // the limit the caller must take a fresh full snapshot.
  snapshotIncremental(baseBytesOrChain) {
    const { header: baseHeader, memory: baseMemory } = materializeSnapshot(baseBytesOrChain);
    if (baseHeader.hostTableHash !== hostTableHash(this._host)) {
      throw new StasisSnapshotError('host-table-mismatch', 'incremental base was taken with a different host table');
    }
    const chainDepth = (baseHeader.chainDepth || 0) + 1;
    if (chainDepth > MAX_CHAIN_DEPTH) {
      throw new StasisSnapshotError('chain-too-deep', `incremental chain depth ${chainDepth} exceeds limit ${MAX_CHAIN_DEPTH}: take a fresh full snapshot`);
    }
    const memory = this.memoryImage();
    const diffImage = xorImages(baseMemory, memory);
    return encodeSnapshot({
      kind: 'incremental',
      memory,
      diffImage,
      hostTableVersion: HOST_TABLE_VERSION,
      hostTableHash: hostTableHash(this._host),
      baseId: sha256Hex(baseMemory),
      chainDepth,
    });
  }

  // Restore into a NEW engine instance. This engine is untouched.
  async restore(bytesOrChain, options = {}) {
    return restoreEngine(bytesOrChain, { host: this._host, clock: this._clock, ...options });
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    try { this._ctx.dispose(); } catch { /* already gone */ }
    try { this._q.dispose && this._q.dispose(); } catch { /* already gone */ }
  }
}

export async function createEngine({ host = {}, clock = () => Date.now(), memoryBytes = DEFAULT_MEMORY_BYTES } = {}) {
  const { q, ctx } = await makeInstance(memoryBytes);
  registerHost(ctx, host, clock);
  const engine = new Engine({ q, ctx, host, clock });
  // Strip comment-only lines and indentation before eval: the bootstrap
  // source and its compiled form live in the snapshotable heap, so every
  // byte here is paid per suspended tab.
  const bootstrap = GUEST_BOOTSTRAP.split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .map((line) => line.replace(/^\s+/, ''))
    .join('\n');
  engine.eval(bootstrap);
  return engine;
}

export async function restoreEngine(bytesOrChain, { host = {}, clock = () => Date.now() } = {}) {
  const { header, memory } = materializeSnapshot(bytesOrChain);
  if (header.hostTableVersion !== HOST_TABLE_VERSION || header.hostTableHash !== hostTableHash(host)) {
    throw new StasisSnapshotError(
      'host-table-mismatch',
      'snapshot host table does not match the supplied host functions: restore refused rather than binding host ids to the wrong functions',
    );
  }
  const { q, ctx } = await makeInstance(memory.length);
  registerHost(ctx, host, clock);
  const ext = q.module.quickjsEmscriptenInit();
  new Uint8Array(ext.getWasmMemory().buffer).set(memory);
  const engine = new Engine({ q, ctx, host, clock });
  engine._ctx.runtime.executePendingJobs();
  return engine;
}
