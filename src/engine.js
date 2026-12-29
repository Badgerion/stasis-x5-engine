// Stasis Engine core.
//
// A guest JavaScript runtime (QuickJS compiled to WebAssembly) whose entire
// heap lives in WASM linear memory. snapshot() serializes that memory with a
// versioned header, as a full image or, for tabs forked from a shared
// base image, as a dirty-page diff against that base; restore creates a fresh WASM instance, re-registers host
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
  StasisSnapshotError, encodeSnapshot, decodeSnapshot, decodeHeader, materializeSnapshot,
  sha256Hex, snapshotId, pageHashIndex, pageIndexHash, dirtyPageIndices,
  encodePageDiff, scanDirtyPages, applyPageDiff, PAGE_SIZE, MAX_CHAIN_DEPTH,
  REBASE_DIRTY_FRACTION, REBASE_PAYLOAD_FRACTION,
} from './format.js';

export { StasisSnapshotError, materializeSnapshot, decodeSnapshot, decodeHeader };

export const HOST_TABLE_VERSION = 1;
// Bootstrap version of a shared base image. Bump when guest bootstrap
// changes in a way that makes old base diffs meaningless. A pagediff
// refuses a base whose baseVersion differs from the one it was taken
// against.
export const BASE_VERSION = 1;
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

// Host functions are registered as dispatchers reading a mutable slot.
// A pooled instance is reused across tenants only when the host table
// shape (names, order) is identical, but the closures behind the names
// may differ per tenant, so checkout swaps slot.host and slot.clock
// before any guest code runs. The guest heap stores host-ref ids; the
// dispatcher behind each id must never call a previous tenant's closure.
function registerHost(ctx, slot) {
  const now = ctx.newFunction('__stasisNow', () => ctx.newNumber(slot.clock()));
  ctx.setProp(ctx.global, '__stasisNow', now);
  now.dispose();
  for (const name of Object.keys(slot.host || {}).sort()) {
    if (typeof slot.host[name] !== 'function') throw new TypeError(`host.${name} is not a function`);
    const handle = ctx.newFunction(name, (...args) => {
      const fn = slot.host[name];
      if (typeof fn !== 'function') throw new TypeError(`host.${name} is not a function`);
      const plain = args.map((a) => ctx.dump(a));
      return toGuestValue(ctx, fn(...plain));
    });
    ctx.setProp(ctx.global, name, handle);
    handle.dispose();
  }
}

function overwriteMemory(q, memory) {
  const ext = q.module.quickjsEmscriptenInit();
  const heap = new Uint8Array(ext.getWasmMemory().buffer);
  if (heap.length !== memory.length) {
    throw new StasisSnapshotError('size-mismatch',
      `instance memory ${heap.length} does not match snapshot memory ${memory.length}`);
  }
  // Full overwrite, every byte, before any guest eval. This is the
  // tenant-isolation boundary for pooled reuse: nothing from the
  // previous tenant's heap survives it.
  heap.set(memory);
}

// Shared base cache: one materialized base image plus page-hash index per
// distinct base in this process, shared by every tab forked from it. The
// DOM bootstrap cost is paid once per base, tabs store only their diff.
// Capped: each entry holds a full memory image.
const BASE_CACHE_LIMIT = 4;
const baseCache = new Map();

function cacheBase(info) {
  if (baseCache.has(info.id)) baseCache.delete(info.id);
  baseCache.set(info.id, info);
  while (baseCache.size > BASE_CACHE_LIMIT) {
    baseCache.delete(baseCache.keys().next().value);
  }
  return info;
}

function baseInfoFromBytes(bytes) {
  const id = snapshotId(bytes);
  const cached = baseCache.get(id);
  if (cached) return cached;
  const { header, image } = decodeSnapshot(bytes);
  if (header.kind !== 'base' && header.kind !== 'full') {
    throw new StasisSnapshotError('bad-kind', `shared base must be a base or full snapshot, got ${header.kind}`);
  }
  const memory = Buffer.from(image);
  return cacheBase({
    id,
    bytesLength: Buffer.byteLength(bytes),
    header,
    memory,
    pageHashes: pageHashIndex(memory),
  });
}

export function baseImageInfo(bytes) {
  const info = baseInfoFromBytes(bytes);
  return {
    id: info.id,
    bytesLength: info.bytesLength,
    baseVersion: info.header.baseVersion,
    hostTableHash: info.header.hostTableHash,
    memorySize: info.memory.length,
    pageSize: PAGE_SIZE,
    totalPages: info.pageHashes.length,
  };
}

class Engine {
  constructor({ q, ctx, host, clock, base = null, poolRecord = null }) {
    this._q = q;
    this._ctx = ctx;
    this._host = host || {};
    this._clock = clock;
    this._disposed = false;
    this._base = base;
    this._poolRecord = poolRecord;
    this._lastPageHashes = null;
    this.lastFreezeStats = null;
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

  // Live view, no copy. Only safe for synchronous reads before next eval.
  _memoryView() {
    const heap = this._q.module.HEAPU8;
    return Buffer.from(heap.buffer, heap.byteOffset, heap.byteLength);
  }

  // Dirty pages against the shared base, or against the last snapshot
  // taken from this engine when there is no base. Page-hash scan: reads
  // full memory, hashes at bandwidth, no write barrier exists to do
  // better in WASM linear memory.
  dirtyPages() {
    const memory = this._memoryView();
    if (this._base) {
      const { dirty, index } = scanDirtyPages(memory, this._base.memory, this._base.pageHashes);
      return {
        pageSize: PAGE_SIZE, totalPages: index.length,
        dirtyCount: dirty.length, dirtyIndices: dirty, against: 'base',
      };
    }
    const index = pageHashIndex(memory);
    const against = this._base ? this._base.pageHashes : this._lastPageHashes;
    if (!against) {
      return { pageSize: PAGE_SIZE, totalPages: index.length, dirtyCount: index.length, dirtyIndices: null, against: null };
    }
    const dirty = dirtyPageIndices(index, against);
    return {
      pageSize: PAGE_SIZE,
      totalPages: index.length,
      dirtyCount: dirty.length,
      dirtyIndices: dirty,
      against: this._base ? 'base' : 'last-snapshot',
    };
  }

  snapshotFull(options = {}) {
    const started = performance.now();
    const memory = this._memoryView();
    const bytes = encodeSnapshot({
      kind: options.kind || 'full',
      memory,
      hostTableVersion: HOST_TABLE_VERSION,
      hostTableHash: hostTableHash(this._host),
      baseVersion: options.kind === 'base' ? BASE_VERSION : null,
      chainDepth: 0,
      rebasedFrom: options.rebasedFrom || null,
    });
    this._lastPageHashes = pageHashIndex(memory);
    this.lastFreezeStats = {
      kind: options.kind || 'full', bytes: bytes.length,
      dirtyPageCount: null, totalPages: this._lastPageHashes.length,
      freezeMs: performance.now() - started,
    };
    return bytes;
  }

  // Default snapshot. Tabs forked from a shared base store a dirty-page
  // diff against that base; the base artifact is stored once and shared.
  // If the diff grows past the rebase threshold (dirty fraction or
  // payload fraction), a fresh full image is stored instead and the tab
  // leaves the base: past that point the diff no longer pays. Pass
  // { full: true } to force a full image, { rebase: false } to force a
  // diff however large.
  snapshot(options = {}) {
    if (!this._base || options.full) return this.snapshotFull(options);
    const started = performance.now();
    const memory = this._memoryView();
    const { dirty, index } = scanDirtyPages(memory, this._base.memory, this._base.pageHashes);
    const scanMs = performance.now() - started;
    const dirtyFraction = dirty.length / index.length;
    if (options.rebase !== false && dirtyFraction > REBASE_DIRTY_FRACTION) {
      const rebasedFrom = this._base.id;
      this._base = null;
      return this.snapshotFull({ rebasedFrom });
    }
    const diffImage = encodePageDiff(memory, this._base.memory, dirty);
    const bytes = encodeSnapshot({
      kind: 'pagediff',
      memory,
      diffImage,
      hostTableVersion: HOST_TABLE_VERSION,
      hostTableHash: hostTableHash(this._host),
      baseId: this._base.id,
      baseVersion: this._base.header.baseVersion,
      pageSize: PAGE_SIZE,
      dirtyPageCount: dirty.length,
      chainDepth: 0,
      imagePageHash: pageIndexHash(index),
    });
    if (options.rebase !== false && bytes.length > REBASE_PAYLOAD_FRACTION * this._base.bytesLength) {
      const rebasedFrom = this._base.id;
      this._base = null;
      return this.snapshotFull({ rebasedFrom });
    }
    this._lastPageHashes = index;
    this.lastFreezeStats = {
      kind: 'pagediff', bytes: bytes.length,
      dirtyPageCount: dirty.length, totalPages: index.length,
      scanMs, freezeMs: performance.now() - started,
    };
    return bytes;
  }

  // Chained diff against a previous snapshot or chain, as a pagediff.
  // Prefer snapshot() against the shared base: depth stays 0 and no
  // chain accumulates. Chain depth is limited; past the limit, compact
  // or take a fresh full snapshot.
  snapshotIncremental(baseBytesOrChain) {
    const started = performance.now();
    const { header: baseHeader, memory: baseMemory } = materializeSnapshot(baseBytesOrChain);
    if (baseHeader.hostTableHash !== hostTableHash(this._host)) {
      throw new StasisSnapshotError('host-table-mismatch', 'incremental base was taken with a different host table');
    }
    const chainDepth = (baseHeader.chainDepth || 0) + 1;
    if (chainDepth > MAX_CHAIN_DEPTH) {
      throw new StasisSnapshotError('chain-too-deep', `incremental chain depth ${chainDepth} exceeds limit ${MAX_CHAIN_DEPTH}: compact the chain or take a fresh full snapshot`);
    }
    const chain = Array.isArray(baseBytesOrChain) ? baseBytesOrChain : [baseBytesOrChain];
    const memory = this._memoryView();
    const { dirty, index } = scanDirtyPages(memory, baseMemory, pageHashIndex(baseMemory));
    const bytes = encodeSnapshot({
      kind: 'pagediff',
      memory,
      diffImage: encodePageDiff(memory, baseMemory, dirty),
      hostTableVersion: HOST_TABLE_VERSION,
      hostTableHash: hostTableHash(this._host),
      baseId: snapshotId(chain[chain.length - 1]),
      baseVersion: baseHeader.baseVersion ?? null,
      pageSize: PAGE_SIZE,
      dirtyPageCount: dirty.length,
      chainDepth,
      imagePageHash: pageIndexHash(index),
    });
    this._lastPageHashes = index;
    this.lastFreezeStats = {
      kind: 'pagediff', bytes: bytes.length,
      dirtyPageCount: dirty.length, totalPages: index.length,
      freezeMs: performance.now() - started,
    };
    return bytes;
  }

  // Restore into a NEW engine instance. This engine is untouched.
  async restore(bytesOrChain, options = {}) {
    return restoreEngine(bytesOrChain, { host: this._host, clock: this._clock, ...options });
  }

  // For a pooled engine, dispose() is checkin: the instance returns to
  // the pool dirty and is only reused after a full memory overwrite at
  // checkout. It is never handed out with this tenant's heap intact.
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this._poolRecord) {
      const record = this._poolRecord;
      this._poolRecord = null;
      record.pool._checkin(record);
      return;
    }
    this._disposeReal();
  }

  _disposeReal() {
    try { this._ctx.dispose(); } catch { /* already gone */ }
    try { this._q.dispose && this._q.dispose(); } catch { /* already gone */ }
  }
}

function bootstrapCode() {
  // Strip comment-only lines and indentation before eval: the bootstrap
  // source and its compiled form live in the snapshotable heap, so every
  // byte here is paid per base image.
  return GUEST_BOOTSTRAP.split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .map((line) => line.replace(/^\s+/, ''))
    .join('\n');
}

export async function createEngine({ host = {}, clock = () => Date.now(), memoryBytes = DEFAULT_MEMORY_BYTES, base = null, pool } = {}) {
  const usePool = pool === false ? null : (pool || defaultPool);
  if (base) {
    // Fork from a shared base image: no bootstrap eval, tab snapshots
    // default to dirty-page diffs against the base.
    return restoreEngine([base], { host, clock, pool: usePool || false });
  }
  if (usePool) return usePool._createFresh({ host, clock, memoryBytes });
  const { q, ctx } = await makeInstance(memoryBytes);
  registerHost(ctx, { host, clock });
  const engine = new Engine({ q, ctx, host, clock });
  engine.eval(bootstrapCode());
  return engine;
}

// Create the shared base image for a host table: a freshly bootstrapped
// engine, frozen once. Store it once, fork every tab from it, and each
// tab snapshot is only its dirty-page diff.
export async function createBaseImage({ host = {}, clock = () => Date.now(), memoryBytes = DEFAULT_MEMORY_BYTES } = {}) {
  const engine = await createEngine({ host, clock, memoryBytes });
  const memory = engine.memoryImage();
  const bytes = engine.snapshotFull({ kind: 'base' });
  cacheBase({
    id: snapshotId(bytes),
    bytesLength: bytes.length,
    header: decodeSnapshot(bytes).header,
    memory,
    pageHashes: pageHashIndex(memory),
  });
  engine.dispose();
  return bytes;
}

// Collapse a chain [base, diff, diff, ...] into a single pagediff against
// the base, or a fresh full image if the collapsed diff passes the rebase
// threshold. Storage per tab goes back to one artifact plus shared base.
export function compactChain(bytesOrChain, { host = {} } = {}) {
  const chain = Array.isArray(bytesOrChain) ? bytesOrChain : [bytesOrChain];
  if (chain.length < 2) return chain[0];
  const base = baseInfoFromBytes(chain[0]);
  const { header, memory } = materializeSnapshot(chain);
  if (header.hostTableHash !== hostTableHash(host)) {
    throw new StasisSnapshotError('host-table-mismatch', 'chain was taken with a different host table');
  }
  const { dirty, index } = scanDirtyPages(memory, base.memory, base.pageHashes);
  if (dirty.length / index.length > REBASE_DIRTY_FRACTION) {
    return encodeSnapshot({
      kind: 'full', memory,
      hostTableVersion: HOST_TABLE_VERSION,
      hostTableHash: hostTableHash(host),
      rebasedFrom: base.id,
    });
  }
  const bytes = encodeSnapshot({
    kind: 'pagediff',
    memory,
    diffImage: encodePageDiff(memory, base.memory, dirty),
    hostTableVersion: HOST_TABLE_VERSION,
    hostTableHash: hostTableHash(host),
    baseId: base.id,
    baseVersion: base.header.baseVersion,
    pageSize: PAGE_SIZE,
    dirtyPageCount: dirty.length,
    chainDepth: 0,
    imagePageHash: pageIndexHash(index),
  });
  if (bytes.length > REBASE_PAYLOAD_FRACTION * base.bytesLength) {
    return encodeSnapshot({
      kind: 'full', memory,
      hostTableVersion: HOST_TABLE_VERSION,
      hostTableHash: hostTableHash(host),
      rebasedFrom: base.id,
    });
  }
  return bytes;
}

// Materialize a restore chain, reusing the cached base image instead of
// re-decompressing the base artifact on every restore. The cached base
// memory is copied, never mutated: diffs apply to the copy.
function materializeForRestore(chain) {
  // Header-only first: decoding the base artifact decompresses 16 MiB
  // and dominated restore before pooling even entered the picture.
  const firstHeader = decodeHeader(chain[0]);
  const restHeaders = chain.slice(1).map((b) => decodeHeader(b));
  if ((firstHeader.kind === 'base' || firstHeader.kind === 'full')
      && restHeaders.every((h) => h.kind === 'pagediff')) {
    const info = baseInfoFromBytes(chain[0]); // cached after first decode
    const memory = Buffer.from(info.memory);
    let header = info.header;
    let index = info.pageHashes;
    let lastArtifactId = info.id;
    for (const bytes of chain.slice(1)) {
      const decoded = decodeSnapshot(bytes);
      header = decoded.header;
      if (header.chainDepth > MAX_CHAIN_DEPTH) {
        throw new StasisSnapshotError('chain-too-deep', `snapshot chain depth ${header.chainDepth} exceeds limit ${MAX_CHAIN_DEPTH}: take a fresh full snapshot`);
      }
      if (header.baseId !== lastArtifactId) {
        throw new StasisSnapshotError('base-mismatch', 'pagediff baseId does not match the supplied base artifact');
      }
      if (header.memorySize !== memory.length) {
        throw new StasisSnapshotError('size-mismatch', 'pagediff memory size does not match base memory size');
      }
      index = applyPageDiff(memory, decoded.image, header, index) || index;
      lastArtifactId = snapshotId(bytes);
    }
    return {
      header, firstHeader, memory,
      engineBase: firstHeader.kind === 'base' ? info : null,
    };
  }
  const { header, memory } = materializeSnapshot(chain);
  return { header, firstHeader, memory, engineBase: null };
}

export async function restoreEngine(bytesOrChain, { host = {}, clock = () => Date.now(), base = null, pool } = {}) {
  const started = performance.now();
  let chain = Array.isArray(bytesOrChain) ? [...bytesOrChain] : [bytesOrChain];
  if (base && chain.length === 1 && decodeHeader(chain[0]).kind === 'pagediff') {
    chain = [base, chain[0]];
  }
  // Headers first, payloads later: a pristine pooled instance with the
  // base loaded needs no materialized copy at all.
  const firstHeader = decodeHeader(chain[0]);
  const header = decodeHeader(chain[chain.length - 1]);
  if (chain.length === 2 && header.kind === 'pagediff' && header.baseId !== snapshotId(chain[0])) {
    throw new StasisSnapshotError('base-mismatch', 'pagediff baseId does not match the supplied base artifact');
  }
  if (header.hostTableVersion !== HOST_TABLE_VERSION || header.hostTableHash !== hostTableHash(host)
      || firstHeader.hostTableHash !== hostTableHash(host)) {
    throw new StasisSnapshotError(
      'host-table-mismatch',
      'snapshot host table does not match the supplied host functions: restore refused rather than binding host ids to the wrong functions',
    );
  }
  if (header.kind === 'pagediff' && firstHeader.kind === 'base'
      && header.baseVersion !== firstHeader.baseVersion) {
    throw new StasisSnapshotError(
      'base-version-mismatch',
      `pagediff was taken against base version ${header.baseVersion}, supplied base is version ${firstHeader.baseVersion}: restore refused`,
    );
  }
  const engineBase = firstHeader.kind === 'base' ? baseInfoFromBytes(chain[0]) : null;
  const baseId = engineBase ? engineBase.id : null;
  const usePool = pool === false ? null : (pool || defaultPool);
  let record = null;
  if (usePool) {
    record = await usePool._checkout({ host, clock, baseId, memoryBytes: header.memorySize });
    if (!record) usePool._noteFallback();
  }
  let engine;
  const pristineBase = record && record.state === 'pristine' && baseId && record.baseId === baseId;
  if (pristineBase && chain.length === 1) {
    // Fork: base image already in memory, nothing to overwrite.
    record.slot.host = host;
    record.slot.clock = clock;
    record.state = 'dirty';
    engine = new Engine({ q: record.q, ctx: record.ctx, host, clock, base: engineBase, poolRecord: record });
  } else if (pristineBase && chain.length === 2 && header.kind === 'pagediff') {
    if (header.baseId !== baseId) {
      usePool._checkin(record);
      throw new StasisSnapshotError('base-mismatch', 'pagediff baseId does not match the supplied base artifact');
    }
    record.slot.host = host;
    record.slot.clock = clock;
    const decoded = decodeSnapshot(chain[1]);
    const heap = record.q.module.HEAPU8;
    const view = Buffer.from(heap.buffer, heap.byteOffset, heap.byteLength);
    try {
      applyPageDiff(view, decoded.image, decoded.header, engineBase.pageHashes);
    } catch (err) {
      usePool._disposeRecord(record);
      throw err;
    }
    record.state = 'dirty';
    engine = new Engine({ q: record.q, ctx: record.ctx, host, clock, base: engineBase, poolRecord: record });
  } else {
    const { memory } = materializeForRestore(chain);
    if (record) {
      // Segregated by host hash, base id, and memory size at checkout.
      // Slot rebind plus full memory overwrite before any eval: the
      // previous tenant's heap does not survive checkout.
      record.slot.host = host;
      record.slot.clock = clock;
      overwriteMemory(record.q, memory);
      record.state = 'dirty';
      engine = new Engine({ q: record.q, ctx: record.ctx, host, clock, base: engineBase, poolRecord: record });
    } else {
      const { q, ctx } = await makeInstance(memory.length);
      registerHost(ctx, { host, clock });
      overwriteMemory(q, memory);
      engine = new Engine({ q, ctx, host, clock, base: engineBase });
    }
  }
  engine._ctx.runtime.executePendingJobs();
  if (usePool) usePool._recordRestore(performance.now() - started, Boolean(record));
  return engine;
}

// ---------------------------------------------------------------------------
// Instance pooling.
//
// WASM instance creation dominates restore (about 220 ms measured, diff
// application is single-digit ms). A pool keeps pre-instantiated QuickJS
// instances with host dispatchers registered and, when a base is
// configured, the base image already loaded. Checkout overwrites the
// full linear memory with the target image before any guest eval, and
// rebinds the host slot to the checking-out tenant's closures. That
// overwrite is the isolation boundary: a pooled instance is never
// handed out carrying a previous tenant's heap.
//
// Instances are segregated into buckets by host table hash, base id,
// and memory size. A checkout only takes an idle instance from its own
// bucket. Exhaustion falls back to a cold ephemeral instance, never to
// a mismatched bucket and never blocks.
//
// Pooling helps a warm process or fleet. A single cold serverless
// invocation still pays warmup, so pooling is not a cold-start fix.
// ---------------------------------------------------------------------------

let defaultPool = null;
export function setDefaultPool(pool) { defaultPool = pool || null; }
export function getDefaultPool() { return defaultPool; }

function percentile(samples, q) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return +sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].toFixed(2);
}

export class StasisPool {
  constructor({
    size = 4, host = {}, clock = () => Date.now(), base = null,
    memoryBytes = DEFAULT_MEMORY_BYTES, idleTimeoutMs = 60000,
    maxMemoryBytes = null,
  } = {}) {
    if (!Number.isInteger(size) || size < 0) throw new TypeError('pool size must be a non-negative integer');
    this.size = size;
    this.host = host;
    this.clock = clock;
    this.base = base;
    this.memoryBytes = memoryBytes;
    this.idleTimeoutMs = idleTimeoutMs;
    this.maxMemoryBytes = maxMemoryBytes ?? size * memoryBytes;
    this._buckets = new Map(); // key -> idle records
    this._checkedOut = new Set();
    this._total = 0;
    this._disposed = false;
    this._bootstrapBase = null; // internal, for fresh pooled engines
    this._stats = {
      hits: 0, misses: 0, fallbacks: 0, checkouts: 0, checkins: 0,
      created: 0, evicted: 0, disposedInstances: 0, restores: 0,
      pooledRestores: 0, checkoutSamplesMs: [], restoreSamplesMs: [],
    };
  }

  _bucketKey({ hostHash, baseId, memoryBytes }) {
    return `${hostHash}|${baseId || 'none'}|${memoryBytes}`;
  }

  _idleCount() {
    let n = 0;
    for (const idle of this._buckets.values()) n += idle.length;
    return n;
  }

  async _newRecord({ host, clock, baseId, memoryBytes, preloadImage = null }) {
    const { q, ctx } = await makeInstance(memoryBytes);
    const slot = { host, clock };
    registerHost(ctx, slot);
    const record = {
      pool: this, q, ctx, slot, memoryBytes,
      key: this._bucketKey({ hostHash: hostTableHash(host), baseId, memoryBytes }),
      baseId: baseId || null,
      state: 'blank', lastUsedAt: Date.now(), idleTimer: null,
    };
    if (preloadImage) {
      overwriteMemory(q, preloadImage);
      record.state = 'pristine';
    }
    this._total++;
    this._stats.created++;
    return record;
  }

  // Pre-create instances for the pool's configured host and base (or an
  // internal bootstrap base for fresh engines). Warmup pays instance
  // creation up front so checkout restore is overwrite-only.
  async warmup(count = this.size) {
    if (this._disposed) throw new Error('pool disposed');
    const target = Math.min(count, this.size, Math.floor(this.maxMemoryBytes / this.memoryBytes));
    let preloadImage = null;
    let baseId = null;
    if (this.base) {
      const info = baseInfoFromBytes(this.base);
      preloadImage = info.memory;
      baseId = info.id;
    } else {
      if (!this._bootstrapBase) {
        this._bootstrapBase = await createBaseImage({ host: this.host, clock: this.clock, memoryBytes: this.memoryBytes });
      }
      const info = baseInfoFromBytes(this._bootstrapBase);
      preloadImage = info.memory;
      baseId = info.id;
    }
    const jobs = [];
    for (let i = this._total; i < target; i++) {
      jobs.push(this._newRecord({
        host: this.host, clock: this.clock, baseId,
        memoryBytes: this.memoryBytes, preloadImage,
      }).then((record) => this._parkIdle(record)));
    }
    await Promise.all(jobs);
    return this.stats();
  }

  _parkIdle(record) {
    record.lastUsedAt = Date.now();
    if (!this._buckets.has(record.key)) this._buckets.set(record.key, []);
    this._buckets.get(record.key).push(record);
    if (this.idleTimeoutMs > 0 && Number.isFinite(this.idleTimeoutMs)) {
      clearTimeout(record.idleTimer);
      record.idleTimer = setTimeout(() => this._evictIdle(record), this.idleTimeoutMs);
      record.idleTimer.unref?.();
    }
  }

  _evictIdle(record) {
    const idle = this._buckets.get(record.key) || [];
    const i = idle.indexOf(record);
    if (i === -1) return;
    idle.splice(i, 1);
    this._disposeRecord(record);
    this._stats.evicted++;
  }

  _disposeRecord(record) {
    clearTimeout(record.idleTimer);
    this._checkedOut.delete(record);
    this._total--;
    this._stats.disposedInstances++;
    try { record.ctx.dispose(); } catch { /* already gone */ }
    try { record.q.dispose && record.q.dispose(); } catch { /* already gone */ }
  }

  _sweepExpired() {
    if (!(this.idleTimeoutMs > 0)) return;
    const cutoff = Date.now() - this.idleTimeoutMs;
    for (const idle of this._buckets.values()) {
      for (const record of [...idle]) {
        if (record.lastUsedAt <= cutoff) this._evictIdle(record);
      }
    }
  }

  // Returns a checked-out record, or null on exhaustion (caller falls
  // back cold). Never returns a record from another bucket.
  async _checkout({ host, clock, baseId, memoryBytes }) {
    if (this._disposed || this.size === 0) { this._stats.misses++; return null; }
    const started = performance.now();
    this._sweepExpired();
    const key = this._bucketKey({ hostHash: hostTableHash(host), baseId, memoryBytes });
    const idle = this._buckets.get(key) || [];
    let record = idle.pop() || null;
    if (record) {
      clearTimeout(record.idleTimer);
      this._stats.hits++;
    } else {
      this._stats.misses++;
      const estimated = (this._total + 1) * memoryBytes;
      if (this._total < this.size && estimated <= this.maxMemoryBytes) {
        record = await this._newRecord({ host, clock, baseId, memoryBytes });
      } else {
        return null; // exhausted: cold fallback, counted by caller
      }
    }
    record.slot.host = host;
    record.slot.clock = clock;
    record.lastUsedAt = Date.now();
    this._checkedOut.add(record);
    this._stats.checkouts++;
    const ms = performance.now() - started;
    this._stats.checkoutSamplesMs.push(ms);
    if (this._stats.checkoutSamplesMs.length > 512) this._stats.checkoutSamplesMs.shift();
    return record;
  }

  _checkin(record) {
    this._checkedOut.delete(record);
    this._stats.checkins++;
    record.state = 'dirty';
    // Drop tenant closures at checkin so an idle instance holds no
    // reference to the previous tenant's host functions.
    record.slot.host = {};
    record.slot.clock = () => Date.now();
    const estimatedIdleBytes = (this._idleCount() + 1) * record.memoryBytes;
    if (this._disposed || this._idleCount() >= this.size
        || estimatedIdleBytes > this.maxMemoryBytes) {
      this._disposeRecord(record);
      this._stats.evicted++;
      return;
    }
    this._parkIdle(record);
  }

  _noteFallback() { this._stats.fallbacks++; }

  _recordRestore(ms, pooled) {
    this._stats.restores++;
    if (pooled) this._stats.pooledRestores++;
    this._stats.restoreSamplesMs.push(ms);
    if (this._stats.restoreSamplesMs.length > 512) this._stats.restoreSamplesMs.shift();
  }

  // Fresh engine from the pool. With a configured base this is a fork
  // (tab diffs vs base). Without one, the instance is overwritten with
  // an internal bootstrap image and snapshots are full images, exactly
  // like a cold createEngine: the internal base is never exposed as a
  // diff target the caller does not hold.
  async _createFresh({ host, clock, memoryBytes }) {
    let baseBytes = this.base;
    let exposeBase = Boolean(this.base);
    if (!baseBytes) {
      if (!this._bootstrapBase) {
        this._bootstrapBase = await createBaseImage({ host, clock, memoryBytes });
      }
      baseBytes = this._bootstrapBase;
      exposeBase = false;
    }
    const info = baseInfoFromBytes(baseBytes);
    const record = await this._checkout({
      host, clock, baseId: info.id, memoryBytes: info.memory.length,
    });
    if (!record) {
      this._noteFallback();
      return createEngine({ host, clock, memoryBytes, base: exposeBase ? baseBytes : null, pool: false });
    }
    record.slot.host = host;
    record.slot.clock = clock;
    if (record.state !== 'pristine') overwriteMemory(record.q, info.memory);
    record.state = 'dirty';
    const engine = new Engine({
      q: record.q, ctx: record.ctx, host, clock,
      base: exposeBase ? info : null, poolRecord: record,
    });
    engine._ctx.runtime.executePendingJobs();
    return engine;
  }

  async createEngine(options = {}) {
    return createEngine({
      host: this.host, clock: this.clock, memoryBytes: this.memoryBytes,
      base: this.base, ...options, pool: this,
    });
  }

  async fork(options = {}) {
    if (!this.base && !options.base) throw new Error('pool.fork requires a base image');
    return this.createEngine(options);
  }

  async restore(bytesOrChain, options = {}) {
    return restoreEngine(bytesOrChain, {
      host: this.host, clock: this.clock, base: this.base, ...options, pool: this,
    });
  }

  stats() {
    const s = this._stats;
    return {
      size: this.size,
      idle: this._idleCount(),
      checkedOut: this._checkedOut.size,
      totalInstances: this._total,
      memoryBytesPerInstance: this.memoryBytes,
      estimatedMemoryBytes: this._total * this.memoryBytes,
      maxMemoryBytes: this.maxMemoryBytes,
      hits: s.hits, misses: s.misses, fallbacks: s.fallbacks,
      checkouts: s.checkouts, checkins: s.checkins,
      created: s.created, evicted: s.evicted,
      disposedInstances: s.disposedInstances,
      restores: s.restores, pooledRestores: s.pooledRestores,
      checkoutMs: {
        median: percentile(s.checkoutSamplesMs, 0.5),
        p95: percentile(s.checkoutSamplesMs, 0.95),
        last: s.checkoutSamplesMs.length ? +s.checkoutSamplesMs[s.checkoutSamplesMs.length - 1].toFixed(2) : null,
      },
      restoreMs: {
        median: percentile(s.restoreSamplesMs, 0.5),
        p95: percentile(s.restoreSamplesMs, 0.95),
        last: s.restoreSamplesMs.length ? +s.restoreSamplesMs[s.restoreSamplesMs.length - 1].toFixed(2) : null,
      },
      buckets: [...this._buckets.entries()]
        .filter(([, idle]) => idle.length)
        .map(([key, idle]) => ({ key, idle: idle.length })),
    };
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (defaultPool === this) defaultPool = null;
    for (const idle of this._buckets.values()) {
      for (const record of idle) this._disposeRecord(record);
      idle.length = 0;
    }
    // Checked-out instances are disposed on checkin, not yanked here.
  }
}

export function createPool(options = {}) {
  return new StasisPool(options);
}
