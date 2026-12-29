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
  StasisSnapshotError, encodeSnapshot, decodeSnapshot, materializeSnapshot,
  sha256Hex, snapshotId, pageHashIndex, pageIndexHash, dirtyPageIndices,
  encodePageDiff, scanDirtyPages, PAGE_SIZE, MAX_CHAIN_DEPTH,
  REBASE_DIRTY_FRACTION, REBASE_PAYLOAD_FRACTION,
} from './format.js';

export { StasisSnapshotError, materializeSnapshot, decodeSnapshot };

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
  constructor({ q, ctx, host, clock, base = null }) {
    this._q = q;
    this._ctx = ctx;
    this._host = host || {};
    this._clock = clock;
    this._disposed = false;
    this._base = base;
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

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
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

export async function createEngine({ host = {}, clock = () => Date.now(), memoryBytes = DEFAULT_MEMORY_BYTES, base = null } = {}) {
  if (base) {
    // Fork from a shared base image: no bootstrap eval, tab snapshots
    // default to dirty-page diffs against the base.
    return restoreEngine([base], { host, clock });
  }
  const { q, ctx } = await makeInstance(memoryBytes);
  registerHost(ctx, host, clock);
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

export async function restoreEngine(bytesOrChain, { host = {}, clock = () => Date.now(), base = null } = {}) {
  let chain = Array.isArray(bytesOrChain) ? [...bytesOrChain] : [bytesOrChain];
  if (base && chain.length === 1 && decodeSnapshot(chain[0]).header.kind === 'pagediff') {
    chain = [base, chain[0]];
  }
  const firstHeader = decodeSnapshot(chain[0]).header;
  const { header, memory } = materializeSnapshot(chain);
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
  const { q, ctx } = await makeInstance(memory.length);
  registerHost(ctx, host, clock);
  const ext = q.module.quickjsEmscriptenInit();
  new Uint8Array(ext.getWasmMemory().buffer).set(memory);
  // Tabs restored from a shared base keep diffing against it by default.
  const engineBase = firstHeader.kind === 'base' ? baseInfoFromBytes(chain[0]) : null;
  const engine = new Engine({ q, ctx, host, clock, base: engineBase });
  engine._ctx.runtime.executePendingJobs();
  return engine;
}
