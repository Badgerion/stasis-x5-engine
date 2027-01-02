// Stasis X5 WASM package host (Node / Vercel serverless).
//
// The guest is our own QuickJS build compiled to WebAssembly
// (assets/guest.wasm, guest/shim.c over vendored QuickJS). This host
// instantiates it directly with the platform WebAssembly API: no
// native binary, no external QuickJS package, no browser process.
// Snapshot format is the shared v2 container (src/format.js), host
// table version 2, same guest binary and bootstrap as the Rust host,
// so a memory image belongs to the guest binary, not to whichever
// host (Rust/wasmtime or JS/V8) froze it.
import { networkMethods } from './network.js';
import { websocketMethods } from './websocket.js';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createNativeLayoutProvider, nativeLayout } from './native-layout.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  StasisSnapshotError, encodeSnapshot, decodeSnapshot, decodeHeader,
  materializeSnapshot, sha256Hex, snapshotId, pageHashIndex, pageIndexHash,
  encodePageDiff, scanDirtyPages, applyPageDiff, PAGE_SIZE, MAX_CHAIN_DEPTH,
  REBASE_DIRTY_FRACTION, REBASE_PAYLOAD_FRACTION, MAX_CHAIN_ARTIFACTS, MAX_SNAPSHOT_MEMORY_BYTES,
} from './format.js';

export { StasisSnapshotError, materializeSnapshot, decodeSnapshot, decodeHeader };
export { NetworkPolicy } from './network.js';
export const HOST_TABLE_VERSION = 2;
export const BASE_VERSION = 2;
export const ENGINE_ABI = 'guest-wasm-quickjs-2';
const DEFAULT_GUEST_MEMORY = 16 * 1024 * 1024;
function guestMemoryLimit(options = {}) {
  const bytes = options.maxGuestMemoryBytes ?? MAX_SNAPSHOT_MEMORY_BYTES;
  if (!Number.isSafeInteger(bytes) || bytes < DEFAULT_GUEST_MEMORY ||
      bytes > MAX_SNAPSHOT_MEMORY_BYTES || bytes % 65536)
    throw new RangeError('maxGuestMemoryBytes must be page-aligned between 16 MiB and 2 GiB');
  return bytes;
}
const NESTED_WASM_DEFAULT_MEMORY = 16 * 1024 * 1024;
const NESTED_WASM_MAX_MEMORY = 64 * 1024 * 1024;
function nestedWasmMemoryLimit(options = {}) {
  const bytes=options.nestedWasmMemoryBytes ?? NESTED_WASM_DEFAULT_MEMORY;
  if(!Number.isSafeInteger(bytes)||bytes<NESTED_WASM_DEFAULT_MEMORY||bytes>NESTED_WASM_MAX_MEMORY||bytes%65536)
    throw new RangeError('nestedWasmMemoryBytes must be page-aligned between 16 and 64 MiB');
  return bytes;
}
function largeNestedWasmPolicy(options={}) {
  const flag=options.experimentalLargeNestedWasm??false;
  if(typeof flag!=='boolean'||(flag&&guestMemoryLimit(options)<512*1024*1024))throw new RangeError('experimentalLargeNestedWasm requires a boolean and at least 512 MiB admitted outer memory');
  return flag;
}
function legacyNestedWasmPolicy(options={}) {
  const flag=options.experimentalLegacyNestedWasm??false;
  if(typeof flag!=='boolean'||(flag&&!largeNestedWasmPolicy(options)))throw new RangeError('experimentalLegacyNestedWasm requires experimentalLargeNestedWasm and 512 MiB admitted outer memory');
  return flag;
}
function legacyNestedWasmExecutionPolicy(options={}) {
  const flag=options.experimentalLegacyNestedWasmExecution??false;
  if(typeof flag!=='boolean'||(flag&&(!legacyNestedWasmPolicy(options)||guestMemoryLimit(options)<768*1024*1024)))throw new RangeError('experimentalLegacyNestedWasmExecution requires experimentalLegacyNestedWasm authorization and at least 768 MiB admitted outer memory');
  return flag;
}
function authorizeNestedWasmRestore(inst, options) {
  const limit=nestedWasmMemoryLimit(options);
  if(inst.ex.stasis_nested_wasm_memory_limit()!==limit)
    throw new StasisSnapshotError('nested-wasm-memory-policy-mismatch','snapshot nested Wasm memory policy does not match supplied host authorization');
  if(inst.ex.stasis_large_nested_wasm()!==Number(largeNestedWasmPolicy(options)))throw new StasisSnapshotError('nested-wasm-large-policy-mismatch','snapshot large nested Wasm profile does not match host authorization');
  if(inst.ex.stasis_legacy_nested_wasm()!==Number(legacyNestedWasmPolicy(options)))throw new StasisSnapshotError('nested-wasm-legacy-policy-mismatch','snapshot legacy nested Wasm profile does not match host authorization');
  if(inst.ex.stasis_legacy_nested_wasm_execution()!==Number(legacyNestedWasmExecutionPolicy(options)))throw new StasisSnapshotError('nested-wasm-legacy-execution-policy-mismatch','snapshot legacy nested Wasm execution does not match host authorization');
}
const INTERNAL_HOST = ['__stasisNow', '__stasisNativeLayout', '__stasisRandomBytes'];
const MAX_HOST_BRIDGE_BYTES = 64 * 1024 * 1024;
const RAW_MODULE_PREFIX = '__stasisResolveLargeModule_';
const MAX_RAW_MODULE_BYTES = 32 * 1024 * 1024;
const isRawModuleHost = name => typeof name === 'string' && /^__stasisResolveLargeModule_[0-9a-f]{64}$/.test(name);

const here = dirname(fileURLToPath(import.meta.url));

let cachedWasm = null;
let cachedBootstrap = null, cachedGraphicsBootstrap = null, cachedGraphicsTraceBootstrap = null;
function guestWasmBytes(options = {}) {
  if (options.wasmBytes) return options.wasmBytes;
  const path = options.wasmPath || process.env.STASIS_WASM_PATH;
  if (path) return readFileSync(path);
  return cachedWasm ||= readFileSync(join(here, '..', 'assets', 'guest.wasm'));
}
function bootstrapPhases(options={}) {
  if (options.experimentalSoftwareWebGL2!==undefined && typeof options.experimentalSoftwareWebGL2!=='boolean')throw new TypeError('experimentalSoftwareWebGL2 must be boolean');
  if (options.experimentalSoftwareWebGL2Trace!==undefined && typeof options.experimentalSoftwareWebGL2Trace!=='boolean')throw new TypeError('experimentalSoftwareWebGL2Trace must be boolean');
  if(options.experimentalSoftwareWebGL2Trace&&!options.experimentalSoftwareWebGL2)throw new TypeError('graphics trace requires explicit graphics opt-in');
  if (options.experimentalSoftwareWebGL2Trace ? !cachedGraphicsTraceBootstrap : options.experimentalSoftwareWebGL2 ? !cachedGraphicsBootstrap : !cachedBootstrap) {
    const joined=names=>names.flatMap(name=>
      readFileSync(join(here, '..', 'assets', name), 'utf8').replace(/\r?\n$/, '').split(/\r?\n/))
      .filter(l => !l.trimStart().startsWith('//')).map(l => l.trimStart()).join('\n');
    const before=joined(['guest.js','network.js','fonts.js','crypto.js','timing.js','image.js','blob.js','websocket.js','eventsource.js','regexp-legacy.js','canvas.js','svg-raster.js','input.js','nested-wasm.js']);
    const after=joined(['workers.js','indexeddb.js','intl-data.js','intl.js']);
    const trace=options.experimentalSoftwareWebGL2Trace===true;
    const graphics=options.experimentalSoftwareWebGL2?(trace?'globalThis.__stasisGraphicsTraceEnabled=true;\n':'')+joined(['software-shader-stage.js','software-webgl2.js'])+'\n;__stasisInstallSoftwareWebGL2();':null;
    const main=before+'\n'+(graphics?'globalThis.__stasisDedicatedGraphicsBootstrap='+JSON.stringify('\n;'+graphics+'\n')+';\n':'')+(trace?'globalThis.__stasisGraphicsTraceEnabled=true;\n':'')+after;
    const intl=joined(['intl-data.js','intl.js']);
    const intlInstall=';globalThis.__stasisNativeInstallIntlSource('+JSON.stringify(intl)+');delete globalThis.__stasisNativeInstallIntlSource;';
    const frame=joined(['guest.js','fonts.js','crypto.js','timing.js','image.js','regexp-legacy.js','canvas.js','svg-raster.js','input.js']);
    const frameInstall=';globalThis.__stasisInstallFrames('+JSON.stringify(frame)+');';
    // Separate source-heavy trusted installation steps release compiler
    // and input buffers before parsing the next source, preserving globals.
    const phases=Object.freeze([main,intlInstall,frameInstall+(graphics?'\n;'+graphics:'\n;delete globalThis.__stasisNativeWebGLSampleColor;')]);
    if(trace)cachedGraphicsTraceBootstrap=phases;else if(graphics)cachedGraphicsBootstrap=phases;else cachedBootstrap=phases;
  }
  return options.experimentalSoftwareWebGL2Trace?cachedGraphicsTraceBootstrap:options.experimentalSoftwareWebGL2?cachedGraphicsBootstrap:cachedBootstrap;
}
function guestFingerprint(options = {}) {
  return sha256Hex(Buffer.from('stasis:guest-image:v3\n' +
    sha256Hex(guestWasmBytes(options)) + '\n' + sha256Hex(Buffer.from(JSON.stringify(bootstrapPhases(options))))));
}

// A registered integer host ID must remain bound to the same name and
// function for the lifetime of a lease. Copy before any await, including
// snapshot validation, so caller-owned maps cannot change the checked table.
function captureHostTable(host) {
  const table=Object.create(null);
  let rawModuleHosts=0;
  for(const name of Object.keys(host || {})) {
    const bytes=Buffer.from(name,'utf8');
    if(!bytes.length||bytes.length>255||name.includes('\0')||bytes.toString('utf8')!==name||INTERNAL_HOST.includes(name))
      throw new TypeError('invalid or reserved host function name');
    if(name.startsWith(RAW_MODULE_PREFIX) && (!isRawModuleHost(name) || ++rawModuleHosts>1))
      throw new TypeError('invalid or duplicate large-module policy');
    const fn=host[name];
    if(typeof fn!=='function')throw new TypeError(`host.${name} is not a function`);
    table[name]=fn;
  }
  return Object.freeze(table);
}

export function hostTableDescription(host) {
  return { version: HOST_TABLE_VERSION, internal: INTERNAL_HOST, user: Object.keys(host || {}).sort() };
}
export function hostTableHash(host) {
  // Canonical key order matches the Rust host's serde_json map
  // (alphabetical), so hashes agree across hosts.
  const d = hostTableDescription(host);
  const canonical = JSON.stringify({ internal: d.internal, user: d.user, version: d.version });
  return sha256Hex(Buffer.from(canonical, 'utf8'));
}

function secureRandomBytes(length, ...extra) {
  if (extra.length || !Number.isInteger(length) || length < 0 || length > 65536) throw new RangeError('invalid entropy request');
  return Array.from(randomBytes(length));
}

async function makeInstance(slot, options = {}) {
  let memory = null;
  let cache = null;
  // Pool leases sharing this instance have exactly the same host table hash;
  // keep the deterministic ordering rather than sorting on each transfer.
  const names=Object.keys(slot.host || {}).sort();
  const maxGuestMemoryBytes=guestMemoryLimit(options);
  const wasmBytes=guestWasmBytes(options);
  const module=await WebAssembly.compile(wasmBytes);
  const importedMemory=WebAssembly.Module.imports(module).some(i=>i.module==='env' && i.name==='memory' && i.kind==='memory');
  if (!importedMemory && maxGuestMemoryBytes!==MAX_SNAPSHOT_MEMORY_BYTES)
    throw new StasisSnapshotError('guest-memory-policy', 'guest binary does not support host-selected memory ceiling');
  if (importedMemory) memory=new WebAssembly.Memory({initial:DEFAULT_GUEST_MEMORY/65536,maximum:maxGuestMemoryBytes/65536});
  const imports = {
    env: {
      ...(importedMemory?{memory}:{}),
      stasis_now: () => slot.clock(),
      stasis_host_call: (seq, id, argsPtr, argsLen, outPtr, outCap) => {
        if (!memory || argsLen < 0 || argsLen > MAX_HOST_BRIDGE_BYTES) return -1;
        const raw = isRawModuleHost(names[id]);
        // The string-free source transport is private to the native module
        // loader. Existing host calls retain their JSON wire format.
        if(raw && outCap===-1) {
          if(cache&&cache[0]===seq&&cache[3]===id)cache=null;
          return 0;
        }
        if(outCap<0)return -1;
        if (cache && cache[0] === seq && cache[2] === (slot._gen || 0) && cache[3] === id) {
          const bytes = cache[1];
          if (outCap > 0) {
            const n = Math.min(outCap, bytes.length);
            cache = null;
            if(raw && outCap!==bytes.length)return -1;
            if (outPtr < 0 || outPtr + n > memory.buffer.byteLength) return -1;
            new Uint8Array(memory.buffer, outPtr, n).set(bytes.subarray(0, n));
            return n;
          }
          return bytes.length;
        }
        cache = null;
        if (outCap !== 0 || argsPtr < 0 || argsPtr + argsLen > memory.buffer.byteLength) return -1;
        if(raw){
          // outPtr is the guest's remaining byte budget on the first
          // (size query) call, not a pointer. Refuse before encoding.
          if(argsLen<1||argsLen>8192||outPtr<0||outPtr>MAX_RAW_MODULE_BYTES)return -1;
          try {
            const urlBytes=Buffer.from(memory.buffer,argsPtr,argsLen);
            const url=urlBytes.toString('utf8');
            if(!Buffer.from(url,'utf8').equals(urlBytes))return -1;
            const source=slot.host[names[id]](url);
            if(source==null)return -2; // this exact URL not admitted
            if(typeof source!=='string'||/[\ud800-\udfff]/u.test(source))return -1;
            const len=Buffer.byteLength(source);
            if(len>outPtr||len>MAX_RAW_MODULE_BYTES)return -1;
            const bytes=Buffer.from(source,'utf8');
            cache=[seq,bytes,slot._gen||0,id];
            return len;
          } catch { return -1; }
        }
        let args;
        try { args = JSON.parse(Buffer.from(memory.buffer, argsPtr, argsLen).toString('utf8') || '[]'); }
        catch { return -1; }
        if (!Array.isArray(args)) return -1;
        const fn = id === -2 ? secureRandomBytes : id === -1 ? (slot.layoutProvider || slot.defaultLayoutProvider || nativeLayout) : slot.host[names[id]];
        let result;
        try {
          if (typeof fn !== 'function') throw new Error(`unknown host id ${id}`);
          const v = fn(...args);
          result = v === undefined ? { u: 1 } : { v };
        } catch (e) { result = { e: String((e && e.message) || e) }; }
        let json;
        try { json = JSON.stringify(result); }
        catch { json = '{"e":"host result is not JSON serializable"}'; }
        // Native guest also enforces this bound. Check before allocating a
        // second UTF-8 copy or retaining the response in a host cache.
        if (Buffer.byteLength(json) > MAX_HOST_BRIDGE_BYTES) return -1;
        const bytes = Buffer.from(json, 'utf8');
        cache = [seq, bytes, slot._gen || 0, id];
        return bytes.length;
      },
    },
    wasi_snapshot_preview1: {
      fd_write: () => 0, fd_close: () => 0, fd_prestat_get: () => 8, fd_prestat_dir_name: () => 8, fd_seek: () => 0,
      // QuickJS Date uses WASI CLOCK_REALTIME, not the performance/timer
      // callback. Supply the embedder's explicit epoch millisecond clock.
      // Never report success without writing the required u64 nanoseconds.
      clock_time_get: (id, _precision, pointer) => {
        if(id!==0)return id>=1&&id<=3?58:28; // NOTSUP / INVAL
        const offset=pointer>>>0;
        if(!memory||offset>memory.buffer.byteLength-8)return 21; // FAULT
        let ms;
        try{ms=Number(slot.clock());}catch{return 29;} // IO
        if(!Number.isFinite(ms)||ms<0)return 28;
        const whole=Math.floor(ms);
        // Avoid performing the epoch-to-nanos conversion in f64, where
        // modern epoch timestamps lose enough precision to cross a ms.
        const ns=BigInt(whole)*1000000n+BigInt(Math.floor((ms-whole)*1000000));
        if(ns>0xffffffffffffffffn)return 61; // OVERFLOW
        new DataView(memory.buffer).setBigUint64(offset,ns,true);
        return 0;
      },
      environ_get: () => 0,
      environ_sizes_get: (count, size) => {
        const view = new DataView(memory.buffer);
        view.setUint32(count, 0, true); view.setUint32(size, 0, true); return 0;
      },
      poll_oneoff: () => 52,
      proc_exit: code => { throw new Error(`guest proc_exit(${code})`); },
    },
  };
  const instance = await WebAssembly.instantiate(module, imports);
  if (importedMemory && instance.exports.memory!==memory)
    throw new StasisSnapshotError('guest-memory-policy','guest does not export the policy-bound memory');
  memory = instance.exports.memory;
  const ex = instance.exports;
  if (ex._initialize) ex._initialize();
  if (ex.stasis_init() !== 0) throw new StasisSnapshotError("guest-init", "guest initialization failed");
  if(ex.stasis_set_nested_wasm_memory_limit(nestedWasmMemoryLimit(options))!==0)
    throw new StasisSnapshotError('guest-init','could not configure nested Wasm memory policy');
  if(ex.stasis_set_large_nested_wasm(Number(largeNestedWasmPolicy(options)))!==0)throw new StasisSnapshotError('guest-init','could not configure large nested Wasm profile');
  if(ex.stasis_set_legacy_nested_wasm(Number(legacyNestedWasmPolicy(options)))!==0)throw new StasisSnapshotError('guest-init','could not configure legacy nested Wasm profile');
  if(ex.stasis_set_legacy_nested_wasm_execution(Number(legacyNestedWasmExecutionPolicy(options)))!==0)throw new StasisSnapshotError('guest-init','could not configure legacy nested Wasm execution profile');
  // Register host functions in deterministic sorted order; guest heap
  // stores ids, so order is part of the snapshot format.
  function register(name, id) {
    const bytes = Buffer.from(name, 'utf8');
    if (bytes.length === 0 || bytes.length > 255) throw new TypeError("invalid host function name");
    const ptr = ex.stasis_alloc(bytes.length);
    if (!ptr) throw new StasisSnapshotError("guest-out-of-memory", "cannot register host function");
    new Uint8Array(memory.buffer).set(bytes, ptr);
    const status = ex.stasis_register_host(id, ptr, bytes.length);
    ex.stasis_free(ptr);
    if (status !== 0) throw new StasisSnapshotError("guest-init", "host registration failed");
  }
  Object.keys(slot.host || {}).sort().forEach((name, id) => {
    if (typeof slot.host[name] !== 'function') throw new TypeError(`host.${name} is not a function`);
    register(name, id);
  });
  // Same reserved host name, ID and registration order as native Rust.
  register('__stasisNativeLayout', -1);
  register('__stasisRandomBytes', -2);
  return { instance, memory, ex, fingerprint: guestFingerprint(options), wasmBytes, maxGuestMemoryBytes, clearHostCache: () => { cache = null; } };
}

const baseCache = new Map();
function baseInfoFromBytes(bytes) {
  const id = snapshotId(bytes);
  if (baseCache.has(id)) { const v = baseCache.get(id); baseCache.delete(id); baseCache.set(id, v); return v; }
  const { header, image } = decodeSnapshot(bytes);
  if (header.kind !== 'base' && header.kind !== 'full') {
    throw new StasisSnapshotError('bad-kind', `shared base must be a base or full snapshot, got ${header.kind}`);
  }
  const memory = Buffer.from(image);
  const info = { id, bytesLength: Buffer.byteLength(bytes), header, memory, pageHashes: pageHashIndex(memory) };
  baseCache.set(id, info);
  while (baseCache.size > 4) baseCache.delete(baseCache.keys().next().value);
  return info;
}
export function baseImageInfo(bytes) {
  const info = baseInfoFromBytes(bytes);
  return {
    id: info.id, bytesLength: info.bytesLength, baseVersion: info.header.baseVersion,
    hostTableHash: info.header.hostTableHash, memorySize: info.memory.length,
    pageSize: PAGE_SIZE, totalPages: info.pageHashes.length,
  };
}

class Engine {
  constructor({ inst, slot, base = null, poolRecord = null }) {
    this._inst = inst; this._slot = slot; this._base = base;
    // The default native provider never survives a tenant lifecycle.
    // Custom host providers keep their existing caller-defined lifetime.
    slot.defaultLayoutProvider = slot.layoutProvider ? null : createNativeLayoutProvider();
    this._poolRecord = poolRecord; this._disposed = false; this._poisoned = false; this._evaluating = false; this.lastFreezeStats = null;
  }
  get _host() { return this._slot.host; }
  _assertUsable() {
    if (this._poisoned) throw new StasisSnapshotError('guest-trap', 'guest trapped; restore an earlier checkpoint or create a new engine');
    if (this._disposed) throw new Error('engine disposed');
    if (this._evaluating) throw new StasisSnapshotError('guest-reentrant', 'guest is already executing; nested host entry or snapshot is unsafe');
  }
  get poisoned() { return this._poisoned; }
  _discardTrapped() {
    this._poisoned = true;
    this._slot.defaultLayoutProvider = null;
    if (this._poolRecord) {
      const r = this._poolRecord;
      this._poolRecord = null;
      r.pool._discard(r.record);
    }
    this._inst = null;
  }
  eval(code) { return this._eval(code); }
  // Privileged embedding operation, never installed in the JS page realm.
  evalFrame(id,code) {
    if(!Number.isInteger(id)||id<=0||id>0xffffffff)throw new RangeError('invalid frame id');
    return this._eval(code,id);
  }
  _eval(code,frameId=undefined) {
    this._assertUsable();
    const { ex, memory } = this._inst;
    const bytes = Buffer.from(String(code), 'utf8');
    if (bytes.length >= 0x7fffffff) throw new RangeError('guest input exceeds ABI length');
    let status, envelope;
    this._evaluating = true;
    try {
      const ptr = ex.stasis_alloc(bytes.length + 1);
      if (!ptr) throw new StasisSnapshotError('guest-out-of-memory', 'cannot allocate guest input');
      const heap = new Uint8Array(memory.buffer);
      if (ptr < 0 || ptr + bytes.length + 1 > heap.length) throw new Error('invalid guest allocation');
      heap.set(bytes, ptr); heap[ptr + bytes.length] = 0;
      status = frameId===undefined?ex.stasis_eval(ptr,bytes.length):ex.stasis_eval_frame(frameId,ptr,bytes.length);
      ex.stasis_free(ptr);
      const rptr = ex.stasis_result_ptr(); const rlen = ex.stasis_result_len();
      if (rptr <= 0 || rlen < 0 || rptr + rlen > memory.buffer.byteLength) throw new Error('invalid guest result');
      envelope = JSON.parse(Buffer.from(memory.buffer, rptr, rlen).toString('utf8'));
    } catch (error) {
      // A trap or uncaught host exception aborts Wasm before C/QuickJS can
      // unwind. Linear memory alone cannot repair the native stack global.
      // Never freeze or reuse that instance, even after a pool overwrite.
      if (error?.code === 'guest-out-of-memory') throw error;
      this._discardTrapped();
      throw new StasisSnapshotError('guest-trap', 'guest trapped; instance discarded: ' + String(error?.message || error));
    } finally { this._evaluating = false; }
    if (status !== 0 || envelope.e) throw new Error(`guest error: ${envelope.e || 'guest error'}`);
    return envelope.u ? undefined : envelope.v;
  }
  // Trusted host-only raw byte transport. The C export adopts the body
  // allocation as a guest ArrayBuffer and owns it even on validation failure.
  _completeLargeBinaryRaw(metadata,body) {
    this._assertUsable();
    const {ex,memory}=this._inst;
    const meta=Buffer.from(JSON.stringify(metadata),'utf8');
    if(meta.length>262144||!(body instanceof Uint8Array)||body.byteLength<=4*1024*1024||body.byteLength>32*1024*1024)throw new RangeError('raw network input exceeds limit');
    let mp=0,bp=0,status,envelope;
    this._evaluating=true;
    try{
      mp=ex.stasis_alloc(meta.length+1);
      if(!mp)throw new StasisSnapshotError('guest-out-of-memory','cannot allocate raw network metadata');
      bp=ex.stasis_alloc(body.byteLength);
      if(!bp){ex.stasis_free(mp);mp=0;throw new StasisSnapshotError('guest-out-of-memory','cannot allocate raw network bytes');}
      const heap=new Uint8Array(memory.buffer);
      if(mp<0||mp+meta.length+1>heap.length||bp<0||bp+body.byteLength>heap.length)throw new Error('invalid raw network allocation');
      heap.set(meta,mp);heap[mp+meta.length]=0;heap.set(body,bp);
      status=ex.stasis_network_raw_complete(mp,meta.length,bp,body.byteLength);
      bp=0; // C owns the body on every normal return.
      ex.stasis_free(mp);mp=0;
      const rptr=ex.stasis_result_ptr(),rlen=ex.stasis_result_len();
      if(rptr<=0||rlen<0||rptr+rlen>memory.buffer.byteLength)throw new Error('invalid raw network result');
      envelope=JSON.parse(Buffer.from(memory.buffer,rptr,rlen).toString('utf8'));
    }catch(error){
      if(error?.code==='guest-out-of-memory')throw error;
      this._discardTrapped();throw new StasisSnapshotError('guest-trap','guest trapped; instance discarded: '+String(error?.message||error));
    }finally{this._evaluating=false;}
    if(status!==0||envelope.e)throw new Error('guest error: '+(envelope.e||'raw network completion failed'));
    return envelope.v===true;
  }
  tick() {
    this._assertUsable();
    // Preserve a real microtask checkpoint between worker tasks. Running
    // multiple native callbacks inside a single guest eval would reorder
    // promise jobs. The trusted export never runs guest code; old custom
    // Wasm images without it keep their original single-tick behavior.
    const pressure=this._inst.ex.stasis_worker_pressure;
    if(typeof pressure!=='function')return this.eval('__stasisRunTimers()');
    let budget=8,extra=0;
    const drain=()=>{
      while(budget>0&&pressure()>=32){
        budget--;
        const worked=this.eval('__stasisDrainWorkerPressure()');
        if(!Number.isSafeInteger(worked)||worked<=0)break;
        extra+=worked;
      }
    };
    drain();
    // A full mailbox must obtain headroom before new main-page timers
    // can enqueue more work. Return a bounded pressure-only turn rather
    // than raising quotas or invoking worker callbacks reentrantly.
    if(extra>0&&pressure()>=64)return extra;
    const normal=this._tickTimerTasks();drain();
    return extra?extra+(Number(normal)||0):normal;
  }
  _tickTimerTasks() {
    const batch=this.eval("typeof __stasisTakeTimerTasks==='function'?__stasisTakeTimerTasks():null");
    if(batch===null)return this.eval('__stasisRunTimers()');
    if(!batch||!Number.isFinite(batch.cutoff)||typeof batch.other!=='boolean'||
       !Array.isArray(batch.ids)||batch.ids.length>16||
       batch.ids.some(id=>!Number.isSafeInteger(id)||id<=0)){
      throw new StasisSnapshotError('guest-error','invalid timer task batch');
    }
    let fired=0;
    for(const id of batch.ids){
      // A fresh bounded JS evaluation drains this task's Promise jobs.
      // Errors propagate immediately: no remaining task or pump is hidden
      // behind an interrupted/failed timer.
      const work=this.eval('__stasisRunTimerTask('+id+','+JSON.stringify(batch.cutoff)+')');
      if(work!==0&&work!==1)throw new StasisSnapshotError('guest-error','invalid timer task result');
      fired+=work;
    }
    const turn={skipTimers:true,forceOther:batch.other,priorTimerCount:fired};
    const rest=this.eval('__stasisRunTimers('+JSON.stringify(turn)+')');
    if(!Number.isSafeInteger(rest)||rest<0)throw new StasisSnapshotError('guest-error','invalid task pump result');
    return fired+rest;
  }
  loadNativeDocument(html, { viewport, stylesheets = {} } = {}) {
    this._assertUsable();
    const tree = (this._slot.layoutProvider || this._slot.defaultLayoutProvider || nativeLayout)(String(html), viewport, { stylesheets, nativeTransferred:false, compactStyles:true });
    return this.eval('globalThis.__stasisLoadTransfer('+JSON.stringify(tree)+')');
  }
  registerModules(sources, base) {
    return this.eval('globalThis.__stasisRegisterModules(' + JSON.stringify(sources) + ',' + JSON.stringify(base ?? null) + ')');
  }
  runScripts(entries, documentUrl) {
    return this.eval('globalThis.__stasisRunScripts(' + JSON.stringify(entries) + ',' + JSON.stringify(documentUrl ?? null) + ')');
  }
  memoryImage() { this._assertUsable(); return Buffer.from(this._inst.memory.buffer.slice(0)); }
  _memoryView() { this._assertUsable(); return Buffer.from(this._inst.memory.buffer); }
  dirtyPages() {
    const memory = this._memoryView();
    if (!this._base) { const t = Math.ceil(memory.length / PAGE_SIZE); return { dirtyCount: t, totalPages: t, against: 'none' }; }
    if (memory.length !== this._base.memory.length) return { dirtyCount: Math.ceil(memory.length / PAGE_SIZE), totalPages: Math.ceil(memory.length / PAGE_SIZE), against: 'base' };
    const { dirty, index } = scanDirtyPages(memory, this._base.memory, this._base.pageHashes);
    return { dirtyCount: dirty.length, totalPages: index.length, against: 'base' };
  }
  snapshotFull(options = {}) {
    const started = performance.now();
    const memory = this.memoryImage();
    const kind = options.kind || 'full';
    const bytes = encodeSnapshot({
      kind, memory, hostTableVersion: HOST_TABLE_VERSION,
      hostTableHash: hostTableHash(this._host), engineAbi: ENGINE_ABI, guestImageSha256: this._inst.fingerprint,
      baseVersion: kind === 'base' ? BASE_VERSION : null,
      rebasedFrom: options.rebasedFrom || null,
    });
    this.lastFreezeStats = { kind, bytes: bytes.length, dirtyPageCount: null, totalPages: Math.ceil(memory.length / PAGE_SIZE), freezeMs: performance.now() - started };
    return bytes;
  }
  snapshot(options = {}) {
    if (!this._base || options.full) return this.snapshotFull(options);
    const started = performance.now();
    const memory = this.memoryImage();
    if (memory.length !== this._base.memory.length) { const rebasedFrom = this._base.id; this._base = null; return this.snapshotFull({ rebasedFrom }); }
    const { dirty, index } = scanDirtyPages(memory, this._base.memory, this._base.pageHashes);
    if (options.rebase !== false && dirty.length / index.length > REBASE_DIRTY_FRACTION) {
      const rebasedFrom = this._base.id; this._base = null;
      return this.snapshotFull({ rebasedFrom });
    }
    const bytes = encodeSnapshot({
      kind: 'pagediff', memory, hostTableVersion: HOST_TABLE_VERSION,
      hostTableHash: hostTableHash(this._host), engineAbi: ENGINE_ABI, guestImageSha256: this._inst.fingerprint,
      baseId: this._base.id, baseVersion: this._base.header.baseVersion,
      diffImage: encodePageDiff(memory, this._base.memory, dirty),
      pageSize: PAGE_SIZE, dirtyPageCount: dirty.length,
      imagePageHash: pageIndexHash(index),
    });
    if (options.rebase !== false && bytes.length > REBASE_PAYLOAD_FRACTION * this._base.bytesLength) {
      const rebasedFrom = this._base.id; this._base = null;
      return this.snapshotFull({ rebasedFrom });
    }
    this.lastFreezeStats = { kind: 'pagediff', bytes: bytes.length, dirtyPageCount: dirty.length, totalPages: index.length, freezeMs: performance.now() - started };
    return bytes;
  }
  snapshotIncremental(baseBytesOrChain) {
    this._assertUsable();
    const chain = Array.isArray(baseBytesOrChain) ? baseBytesOrChain : [baseBytesOrChain];
    checkHeaders(chain, this._host, this._inst.fingerprint);
    const { header: baseHeader, memory: baseMemory } = materializeSnapshot(chain);
    if (baseHeader.hostTableHash !== hostTableHash(this._host)) {
      throw new StasisSnapshotError('host-table-mismatch', 'incremental base was taken with a different host table');
    }
    const chainDepth = baseHeader.chainDepth + 1;
    if (chainDepth > MAX_CHAIN_DEPTH) {
      throw new StasisSnapshotError('chain-too-deep', `incremental chain depth ${chainDepth} exceeds limit ${MAX_CHAIN_DEPTH}`);
    }
    const memory = this.memoryImage();
    if (memory.length !== baseMemory.length) return this.snapshotFull({ rebasedFrom: snapshotId(chain.at(-1)) });
    const { dirty, index } = scanDirtyPages(memory, baseMemory, pageHashIndex(baseMemory));
    return encodeSnapshot({
      kind: 'pagediff', memory, hostTableVersion: HOST_TABLE_VERSION,
      hostTableHash: hostTableHash(this._host), engineAbi: ENGINE_ABI, guestImageSha256: this._inst.fingerprint,
      baseId: snapshotId(chain[chain.length - 1]), baseVersion: baseHeader.baseVersion,
      chainDepth, diffImage: encodePageDiff(memory, baseMemory, dirty),
      pageSize: PAGE_SIZE, dirtyPageCount: dirty.length, imagePageHash: pageIndexHash(index),
    });
  }
  async restore(bytesOrChain, options = {}) {
    this._assertUsable();
    return restoreEngine(bytesOrChain, { host: this._host, clock: this._slot.clock, layoutProvider: this._slot.layoutProvider, wasmBytes: this._inst.wasmBytes, maxGuestMemoryBytes:this._inst.maxGuestMemoryBytes, nestedWasmMemoryBytes:this._inst.ex.stasis_nested_wasm_memory_limit(), experimentalLargeNestedWasm:!!this._inst.ex.stasis_large_nested_wasm(), experimentalLegacyNestedWasm:!!this._inst.ex.stasis_legacy_nested_wasm(), experimentalLegacyNestedWasmExecution:!!this._inst.ex.stasis_legacy_nested_wasm_execution(), ...options });
  }
  dispose() {
    if (this._disposed) return;
    if (this._evaluating) throw new StasisSnapshotError("guest-reentrant", "cannot dispose an executing engine");
    this._disposed = true;
    this._slot.defaultLayoutProvider = null;
    if (this._poolRecord) { const r = this._poolRecord; this._poolRecord = null; r.pool._checkin(r.record); }
    this._inst = null;
  }
}

Object.assign(Engine.prototype, networkMethods, websocketMethods);

export function moduleResolverHostEntry(resolver) {
  if (typeof resolver !== "function") throw new TypeError("resolver must be a function");
  return { __stasisResolveModuleSource(url) {
    if (typeof url !== "string" || url.length > 8192 || !/^https?:\/\//.test(url) || /[\s\x00-\x1f\x7f\\]/.test(url)) throw new TypeError("invalid module URL");
    const u = new URL(url); if (u.username || u.password) throw new TypeError("invalid module URL");
    const source = resolver(url); if (source == null) return null;
    if (typeof source !== "string" || Buffer.byteLength(source) > 8*1024*1024) throw new TypeError("invalid module source");
    return source;
  } };
}

/**
 * Opt in to direct UTF-8 transfer for a finite set of top-level module URLs.
 * The policy digest is part of the registered host name and thus the
 * snapshot's host table hash. No ambient fetching, redirects or credentials.
 */
export function largeModuleResolverHostEntry(allowedUrls, resolver, {maxSourceBytes=MAX_RAW_MODULE_BYTES}={}){
  if(!Array.isArray(allowedUrls)||!allowedUrls.length||allowedUrls.length>128||typeof resolver!=='function'||
      !Number.isSafeInteger(maxSourceBytes)||maxSourceBytes<1||maxSourceBytes>MAX_RAW_MODULE_BYTES)
    throw new TypeError('invalid large-module resolver policy');
  const urls=allowedUrls.map(value=>{
    if(typeof value!=='string'||!value.length||Buffer.byteLength(value)>8192||/[\s\x00-\x1f\x7f\\]/.test(value))
      throw new TypeError('invalid large-module URL');
    const u=new URL(value);
    if(u.protocol!=='https:'||u.username||u.password||u.hash||value.includes('#')||u.href!==value)
      throw new TypeError('large-module URL must be exact canonical HTTPS without credentials');
    return u.href;
  }).sort();
  const allowed=new Set(urls);
  if(allowed.size!==urls.length)throw new TypeError('duplicate large-module URL');
  const name=RAW_MODULE_PREFIX+sha256Hex(Buffer.from(JSON.stringify([maxSourceBytes,urls])));
  return {[name](url){
    if(!allowed.has(url))return null;
    const source=resolver(url);
    if(source==null)return null;
    if(typeof source!=='string'||/[\ud800-\udfff]/u.test(source)||Buffer.byteLength(source)>maxSourceBytes)
      throw new RangeError('large-module source exceeds policy or is not valid UTF-8 text');
    return source;
  }};
}

// An independent, exact-URL classic worker script authorization. No network
// transport is provided here; the caller supplies bounded captured bytes or
// its own anonymous, non-redirecting, egress-controlled resolver.
function classicImportURL(value, protocols) {
  if(typeof value!=='string'||!value.length||Buffer.byteLength(value)>8192||/[\s\x00-\x1f\x7f\\]/.test(value))
    throw new TypeError('invalid classic worker import URL');
  const url=new URL(value);
  if(!protocols.includes(url.protocol)||url.username||url.password||value.includes('#')||url.href!==value)
    throw new TypeError('classic worker import URL must be canonical and credential-free');
  return url;
}
export function classicWorkerImportHostEntry(documentUrl, allowedUrls, resolver) {
  if(typeof resolver!=='function'||!Array.isArray(allowedUrls)||allowedUrls.length>128)
    throw new TypeError('classic worker import requires a resolver and at most 128 exact URLs');
  const origin=classicImportURL(documentUrl,['http:','https:']).origin;
  const allow=new Set(allowedUrls.map(value=>{
    const url=classicImportURL(value,['https:']);
    if(url.origin===origin)throw new TypeError('classic worker import allowlist is for external scripts only');
    return url.href;
  }));
  return {__stasisResolveClassicWorkerImport(entry,value,...extra) {
    if(extra.length||typeof entry!=='string'||Buffer.byteLength(entry)>8192)throw new TypeError('invalid worker entry URL');
    const workerOrigin=classicImportURL(entry.startsWith('blob:')?entry.slice(5):entry,['http:','https:']).origin;
    const url=classicImportURL(value,['https:']);
    if(workerOrigin!==origin||!allow.has(url.href))return null;
    const source=resolver(url.href);
    if(source==null)return null;
    if(typeof source!=='string'||Buffer.byteLength(source)>8*1024*1024)
      throw new TypeError('classic worker script exceeds 8 MiB or is not text');
    return source;
  }};
}

export async function createEngine({ host = {}, clock = () => Date.now(), base = null, pool, ...options } = {}) {
  host=captureHostTable(host);
  const usePool = pool === undefined ? defaultPool : pool;
  if (base) return restoreEngine([base], { host, clock, pool: usePool || false, ...options });
  if (usePool) return usePool._createFresh({ host, clock, options });
  const slot = { host, clock, layoutProvider: options.layoutProvider || null };
  const inst = await makeInstance(slot, options);
  const engine = new Engine({ inst, slot });
  for(const code of bootstrapPhases(options)) engine.eval(code);
  return engine;
}
export async function createBaseImage({ host = {}, clock = () => Date.now(), ...options } = {}) {
  const engine = await createEngine({ host, clock, pool: false, ...options });
  const bytes = engine.snapshotFull({ kind: 'base' });
  engine.dispose();
  baseInfoFromBytes(bytes);
  return bytes;
}
export function compactChain(bytesOrChain, { host = {} } = {}) {
  const chain = Array.isArray(bytesOrChain) ? bytesOrChain : [bytesOrChain];
  checkHeaders(chain, host);
  if (chain.length < 2) return chain[0];
  const base = baseInfoFromBytes(chain[0]);
  const { header, memory } = materializeSnapshot(chain);
  if (header.hostTableHash !== hostTableHash(host)) {
    throw new StasisSnapshotError('host-table-mismatch', 'chain was taken with a different host table');
  }
  const { dirty, index } = scanDirtyPages(memory, base.memory, base.pageHashes);
  if (dirty.length / index.length > REBASE_DIRTY_FRACTION) {
    return encodeSnapshot({ kind: 'full', memory, hostTableVersion: HOST_TABLE_VERSION, hostTableHash: hostTableHash(host), engineAbi: ENGINE_ABI, guestImageSha256: header.guestImageSha256, rebasedFrom: base.id });
  }
  const bytes = encodeSnapshot({
    kind: 'pagediff', memory, hostTableVersion: HOST_TABLE_VERSION,
    hostTableHash: hostTableHash(host), engineAbi: ENGINE_ABI, guestImageSha256: header.guestImageSha256, baseId: base.id,
    baseVersion: base.header.baseVersion, diffImage: encodePageDiff(memory, base.memory, dirty),
    pageSize: PAGE_SIZE, dirtyPageCount: dirty.length, imagePageHash: pageIndexHash(index),
  });
  if (bytes.length > REBASE_PAYLOAD_FRACTION * base.bytesLength) {
    return encodeSnapshot({ kind: 'full', memory, hostTableVersion: HOST_TABLE_VERSION, hostTableHash: hostTableHash(host), engineAbi: ENGINE_ABI, guestImageSha256: header.guestImageSha256, rebasedFrom: base.id });
  }
  return bytes;
}

function checkHeaders(chain, host, fingerprint = guestFingerprint(), memoryLimit = MAX_SNAPSHOT_MEMORY_BYTES) {
  if (!chain.length) throw new StasisSnapshotError('empty-chain', 'snapshot chain is empty');
  if (chain.length > MAX_CHAIN_ARTIFACTS) throw new StasisSnapshotError('chain-too-deep', 'snapshot chain contains too many artifacts');
  for (const bytes of chain) {
    const h = decodeHeader(bytes);
    if (h.engineAbi !== ENGINE_ABI) throw new StasisSnapshotError('engine-abi-mismatch', 'snapshot ABI does not match this host');
    if (h.guestImageSha256 !== fingerprint) throw new StasisSnapshotError('guest-image-mismatch', 'snapshot guest binary or bootstrap does not match this host');
    if (h.hostTableVersion !== HOST_TABLE_VERSION || h.hostTableHash !== hostTableHash(host))
      throw new StasisSnapshotError('host-table-mismatch', 'snapshot host table does not match the supplied host functions: restore refused');
    if (!Number.isSafeInteger(h.memorySize) || h.memorySize < MEMORY_BYTES ||
        h.memorySize > MAX_SNAPSHOT_MEMORY_BYTES || h.memorySize % 65536)
      throw new StasisSnapshotError('size-mismatch', 'invalid declared guest Wasm memory size');
    if (h.memorySize > memoryLimit)
      throw new StasisSnapshotError('guest-memory-limit', 'snapshot exceeds supplied guest memory ceiling');
  }
  const first=decodeHeader(chain[0]), last=decodeHeader(chain.at(-1));
  if (first.kind==='base' && chain.slice(1).some(bytes=>decodeHeader(bytes).baseVersion!==first.baseVersion))
    throw new StasisSnapshotError('base-version-mismatch', 'pagediff base version does not match supplied base');
  return { first, last };
}

export async function restoreEngine(bytesOrChain, { host = {}, clock = () => Date.now(), base = null, pool, ...options } = {}) {
  host=captureHostTable(host);
  nestedWasmMemoryLimit(options);largeNestedWasmPolicy(options);legacyNestedWasmPolicy(options);legacyNestedWasmExecutionPolicy(options);
  const memoryLimit=guestMemoryLimit(options);
  let chain = Array.isArray(bytesOrChain) ? [...bytesOrChain] : [bytesOrChain];
  if (base && chain.length === 1 && decodeHeader(chain[0]).kind === 'pagediff') {
    if (decodeHeader(chain[0]).baseId !== snapshotId(base)) {
      throw new StasisSnapshotError('base-mismatch', 'pagediff baseId does not match the supplied base artifact');
    }
    chain = [base, chain[0]];
  }
  const { first } = checkHeaders(chain, host, guestFingerprint(options),memoryLimit);
  const engineBase = first.kind === 'base' ? baseInfoFromBytes(chain[0]) : null;
  let memory;
  if (engineBase && chain.length === 1) memory = Buffer.from(engineBase.memory);
  else if (engineBase) {
    memory = Buffer.from(engineBase.memory);
    let lastId = engineBase.id;
    let pageHashes = engineBase.pageHashes;
    for (const bytes of chain.slice(1)) {
      const { header, image } = decodeSnapshot(bytes);
      if (header.kind !== 'pagediff') throw new StasisSnapshotError('bad-chain', 'non-pagediff after base');
      if (header.chainDepth > MAX_CHAIN_DEPTH) throw new StasisSnapshotError('chain-too-deep', 'snapshot chain too deep');
      if (header.memorySize !== memory.length) throw new StasisSnapshotError('size-mismatch', 'pagediff memory size differs from base');
      if (header.baseId !== lastId) throw new StasisSnapshotError('base-mismatch', 'pagediff baseId does not match the supplied base artifact');
      pageHashes = applyPageDiff(memory, image, header, pageHashes);
      lastId = snapshotId(bytes);
    }
  } else memory = materializeSnapshot(chain).memory;

  const usePool = pool === undefined ? defaultPool : pool;
  if (usePool) return usePool._restore({ host, clock, memory, base: engineBase, options });
  const slot = { host, clock, layoutProvider: options.layoutProvider || null };
  const inst = await makeInstance(slot, options);
  overwrite(inst, memory, slot);
  authorizeNestedWasmRestore(inst,options);
  return new Engine({ inst, slot, base: engineBase });
}
function overwrite(inst, memory, slot) {
  // Guest call_seq rewinds with the snapshot; cached host results from
  // a previous tenant must never answer a same-seq call.
  if (slot) slot._gen = (slot._gen || 0) + 1;
  if (inst.memory.buffer.byteLength < memory.length) {
    const grow = (memory.length - inst.memory.buffer.byteLength) / 65536;
    if (!Number.isInteger(grow)) throw new StasisSnapshotError('size-mismatch', 'unaligned snapshot memory');
    inst.memory.grow(grow);
  }
  const heap = new Uint8Array(inst.memory.buffer);
  if (heap.length !== memory.length) {
    throw new StasisSnapshotError('size-mismatch', `instance memory ${heap.length} does not match snapshot memory ${memory.length}`);
  }
  heap.set(memory); // full overwrite before any eval: tenant isolation
}

// Instance pool: checkout overwrites full linear memory, buckets are
// segregated by host-table hash so host ids never bind wrong closures.
let defaultPool = null;
export function setDefaultPool(pool) { defaultPool = pool || null; }
export function getDefaultPool() { return defaultPool; }
const MEMORY_BYTES = DEFAULT_GUEST_MEMORY;
function percentile(samples, q) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return +sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].toFixed(2);
}
export class StasisPool {
  constructor({ size = 4, host = {}, clock = () => Date.now(), base = null,
    idleTimeoutMs = 0, maxMemoryBytes = null, memoryBytes = MEMORY_BYTES } = {}) {
    if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(memoryBytes) || memoryBytes < MEMORY_BYTES ||
      (maxMemoryBytes !== null && (!Number.isSafeInteger(maxMemoryBytes) || maxMemoryBytes < 0)) ||
      !Number.isFinite(idleTimeoutMs) || idleTimeoutMs < 0) throw new RangeError('invalid pool capacity');
    this.size = size; this.host = captureHostTable(host); this.clock = clock; this.base = base;
    this.idleTimeoutMs = idleTimeoutMs; this.memoryBytes = memoryBytes;
    this.maxMemoryBytes = maxMemoryBytes;
    this._cap = maxMemoryBytes !== null ? Math.min(size, Math.floor(maxMemoryBytes / memoryBytes)) : size;
    this._buckets = new Map(); this._checkedOut = new Set(); this._total = 0; this._disposed = false;
    this._stats = { hits: 0, misses: 0, fallbacks: 0, checkouts: 0, checkins: 0,
      created: 0, evicted: 0, disposedInstances: 0, restores: 0, pooledRestores: 0,
      checkoutSamplesMs: [], restoreSamplesMs: [] };
  }
  _key(host, options, size = MEMORY_BYTES) { return hostTableHash(host) + ":" + guestFingerprint(options) + ":" + size + ":" + guestMemoryLimit(options) + ":" + nestedWasmMemoryLimit(options) + ":" + Number(largeNestedWasmPolicy(options)) + ":" + Number(legacyNestedWasmPolicy(options)) + ":" + Number(legacyNestedWasmExecutionPolicy(options)); }
  _idleCount() { return [...this._buckets.values()].reduce((a, b) => a + b.length, 0); }
  _assertOpen() { if (this._disposed) throw new Error('pool disposed'); }
  _reserve(size) {
    if (this._disposed || size !== this.memoryBytes || this._total >= this._cap) return false;
    this._total++;
    return true;
  }
  _sample(samples, value) {
    samples.push(value);
    if (samples.length > 1024) samples.shift();
  }
  _clearTenant(record) {
    record.slot.host = {};
    record.slot.clock = () => Date.now();
    record.slot.layoutProvider = null;
    record.slot.defaultLayoutProvider = null;
    record.inst.clearHostCache();
  }
  async _checkout(host, clock, options, size) {
    this._assertOpen();
    const started = performance.now();
    const key = this._key(host, options, size);
    const bucket = this._buckets.get(key) || [];
    this._stats.checkouts++;
    let record;
    if (bucket.length) {
      record = bucket.pop(); if (!bucket.length) this._buckets.delete(key); this._stats.hits++;
      if (record.timer) clearTimeout(record.timer);
      if (record.used) this._stats.evicted++; // dirty heap overwritten at restore
      record.slot.host = host; record.slot.clock = clock; record.slot.layoutProvider = options.layoutProvider || null;
    } else {
      this._stats.misses++;
      const slot = { host, clock, layoutProvider: options.layoutProvider || null };
      const reserved = this._reserve(size);
      let inst;
      try { inst = await makeInstance(slot, options); this._assertOpen(); }
      catch (error) { if (reserved) this._total--; throw error; }
      this._stats.created++;
      record = { inst, slot, key, used: false, ephemeral: !reserved };
      if (record.ephemeral) this._stats.fallbacks++;
    }
    record.used = true;
    this._checkedOut.add(record);
    this._sample(this._stats.checkoutSamplesMs, performance.now() - started);
    return record;
  }
  _discard(record) {
    this._clearTenant(record);
    this._checkedOut.delete(record);
    if (record.timer) clearTimeout(record.timer);
    if (!record.ephemeral) this._total = Math.max(0, this._total - 1);
    this._stats.disposedInstances++;
  }
  _checkin(record) {
    this._clearTenant(record);
    this._stats.checkins++;
    this._checkedOut.delete(record);
    if (record.inst.memory.buffer.byteLength !== this.memoryBytes) { if (!record.ephemeral) this._total--; this._stats.disposedInstances++; return; }
    const bucket = this._buckets.get(record.key) || [];
    if (this._disposed || record.ephemeral || bucket.length >= this._cap) {
      if (!record.ephemeral) this._total = Math.max(0, this._total - 1);
      this._stats.disposedInstances++;
      return;
    }
    if (this.idleTimeoutMs > 0) {
      record.timer = setTimeout(() => {
        const b = this._buckets.get(record.key) || [];
        const i = b.indexOf(record);
        if (i >= 0) { b.splice(i, 1); if (!b.length) this._buckets.delete(record.key); this._total--; this._stats.evicted++; this._stats.disposedInstances++; }
      }, this.idleTimeoutMs);
      if (record.timer.unref) record.timer.unref();
    }
    bucket.push(record); this._buckets.set(record.key, bucket);
  }
  async _createFresh({ host, clock, options }) {
    this._assertOpen();
    host=captureHostTable(host);
    // Reserve before awaiting compilation so concurrent callers cannot
    // oversubscribe the retained-pool capacity.
    const slot = { host, clock, layoutProvider: options.layoutProvider || null };
    let reserved = this._reserve(MEMORY_BYTES);
    let inst;
    try { inst = await makeInstance(slot, options); this._assertOpen(); }
    catch (error) { if (reserved) this._total--; throw error; }
    if (reserved && inst.memory.buffer.byteLength !== this.memoryBytes) { this._total--; reserved = false; }
    this._stats.created++;
    const record = { inst, slot, key: this._key(host, options, inst.memory.buffer.byteLength), used: true, ephemeral: !reserved };
    if (record.ephemeral) this._stats.fallbacks++;
    this._checkedOut.add(record);
    const engine = new Engine({ inst, slot, poolRecord: { pool: this, record } });
    try { for(const code of bootstrapPhases(options)) engine.eval(code); }
    catch (error) { engine.dispose(); throw error; }
    return engine;
  }
  async _restore({ host, clock, memory, base, options }) {
    const started = performance.now();
    const record = await this._checkout(host, clock, options, memory.length);
    this._stats.restores++; if (!record.ephemeral) this._stats.pooledRestores++;
    try {
      overwrite(record.inst, memory, record.slot);
      authorizeNestedWasmRestore(record.inst,options);
    } catch(error) {this._discard(record);throw error;}
    this._sample(this._stats.restoreSamplesMs, performance.now() - started);
    return new Engine({ inst: record.inst, slot: record.slot, base, poolRecord: { pool: this, record } });
  }
  async warmup(count = this.size, options = {}) {
    this._assertOpen();
    if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('invalid warmup count');
    const host = captureHostTable(options.host || this.host); const clock = options.clock || this.clock;
    const n = Math.min(count, this._cap);
    for (let i = this._idleCount(); i < n; i++) {
      if (!this._reserve(MEMORY_BYTES)) break;
      const slot = { host, clock, layoutProvider: options.layoutProvider || null };
      let inst;
      try { inst = await makeInstance(slot, options); this._assertOpen(); }
      catch (error) { this._total--; throw error; }
      if (inst.memory.buffer.byteLength !== this.memoryBytes) { this._total--; break; }
      this._stats.created++;
      const key = this._key(host, options, inst.memory.buffer.byteLength);
      const bucket = this._buckets.get(key) || [];
      const record = { inst, slot, key, used: false, ephemeral: false };
      this._clearTenant(record);
      if (this.idleTimeoutMs > 0) {
        record.timer = setTimeout(() => {
          const b = this._buckets.get(key) || [];
          const i = b.indexOf(record);
          if (i >= 0) { b.splice(i, 1); if (!b.length) this._buckets.delete(record.key); this._total--; this._stats.evicted++; this._stats.disposedInstances++; }
        }, this.idleTimeoutMs);
        if (record.timer.unref) record.timer.unref();
      }
      bucket.push(record);
      this._buckets.set(key, bucket);
    }
    return this.stats();
  }
  async createEngine(options = {}) {
    const merged = { host: this.host, clock: this.clock, base: this.base, ...options };
    if (merged.base) return restoreEngine([merged.base], { ...merged, pool: this });
    return this._createFresh({ host: merged.host, clock: merged.clock, options: merged });
  }
  async fork(options = {}) {
    if (Buffer.isBuffer(options) || options instanceof Uint8Array) options = { base: options };
    if (!this.base && !options.base) throw new Error('pool.fork requires a base image');
    return this.createEngine(options);
  }
  async restore(bytesOrChain, options = {}) {
    return restoreEngine(bytesOrChain, { host: this.host, clock: this.clock, base: this.base, ...options, pool: this });
  }
  stats() {
    const s = this._stats;
    return {
      size: this.size, idle: this._idleCount(), checkedOut: this._checkedOut.size,
      totalInstances: this._total, memoryBytesPerInstance: this.memoryBytes,
      estimatedMemoryBytes: this._total * this.memoryBytes, maxMemoryBytes: this.maxMemoryBytes,
      hits: s.hits, misses: s.misses, fallbacks: s.fallbacks, checkouts: s.checkouts,
      checkins: s.checkins, created: s.created, evicted: s.evicted,
      disposedInstances: s.disposedInstances, restores: s.restores, pooledRestores: s.pooledRestores,
      checkoutMs: { median: percentile(s.checkoutSamplesMs, 0.5), p95: percentile(s.checkoutSamplesMs, 0.95), last: s.checkoutSamplesMs.length ? +s.checkoutSamplesMs.at(-1).toFixed(2) : null },
      restoreMs: { median: percentile(s.restoreSamplesMs, 0.5), p95: percentile(s.restoreSamplesMs, 0.95), last: s.restoreSamplesMs.length ? +s.restoreSamplesMs.at(-1).toFixed(2) : null },
      buckets: [...this._buckets.entries()].filter(([, idle]) => idle.length).map(([key, idle]) => ({ key, idle: idle.length })),
    };
  }
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (defaultPool === this) defaultPool = null;
    for (const bucket of this._buckets.values()) {
      for (const record of bucket) { if (record.timer) clearTimeout(record.timer); this._total--; this._stats.disposedInstances++; }
      bucket.length = 0;
    }
    this._buckets.clear();
  }
}
export function createPool(options) { return new StasisPool(options); }
