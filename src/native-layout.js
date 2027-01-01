// Standalone native Stasis CSS/layout module. The same Rust code powers
// Wasmtime and Node. Only the compiled module is shared. An active engine
// may reuse its own bounded WASM instance to cache parsed stylesheets;
// no instance or output is shared across engine lifecycles.
import { readFileSync } from 'node:fs';
import { StasisSnapshotError } from './format.js';

const MAX_INPUT = 16 * 1024 * 1024;
const MAX_OUTPUT = 64 * 1024 * 1024;
const MAX_RETAINED_MEMORY = 64 * 1024 * 1024;
// Small engine-local cache of exact structured input and serialized output.
// A transient measuring element inserted/removed by editors can alternate
// between identical document states many times within a single host turn.
const MAX_RESULT_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_RESULT_CACHE_ENTRIES = 8;
let compiled;
function moduleForLayout() {
  if (!compiled) {
    try {
      compiled = new WebAssembly.Module(readFileSync(new URL('../assets/layout.wasm', import.meta.url)));
      if (WebAssembly.Module.imports(compiled).length !== 0) throw new Error('layout module has unexpected imports');
    } catch (error) {
      compiled = null;
      throw new StasisSnapshotError('layout-unavailable', 'Cannot load native layout WASM: '+String(error?.message || error));
    }
  }
  return compiled;
}

/** Pure, synchronous native layout of HTML or a structured live DOM tree.
 * No implicit resource/network access. Stylesheets are supplied explicitly. */
export function nativeLayout(tree, viewport, extras = {}) {
  return callLayout(new WebAssembly.Instance(moduleForLayout()).exports, layoutInput(tree, viewport, extras)).tree;
}

/** One active engine's private, disposable optimization. The function
 * owns no host callbacks or network access. Its output is identical to
 * the one-shot nativeLayout API; restored engines start with no cache. */
export function createNativeLayoutProvider({cacheResults=true}={}) {
  let instance = null, cacheBytes=0, hits=0, misses=0;
  const cache=[];
  const remove=i=>{const [entry]=cache.splice(i,1);cacheBytes-=entry.input.length+entry.output.length;return entry;};
  const layout=function layout(tree, viewport, extras = {}) {
    // Include every structured DOM node and attribute, all supplied CSS,
    // viewport, and all extras exactly as the native module receives them.
    // No selector or mutation heuristic determines cache eligibility.
    const input=layoutInput(tree,viewport,extras);
    // HTML parsing and DOMParser are not the repeating live-layout path.
    const cacheable=cacheResults&&tree!==null&&typeof tree==='object'&&input.length<=MAX_RESULT_CACHE_BYTES;
    if(cacheable){
      const i=cache.findIndex(entry=>entry.input.equals(input));
      if(i!==-1){
        hits++;
        const entry=remove(i);cache.push(entry);cacheBytes+=entry.input.length+entry.output.length;
        // Never expose a cached mutable object. The fresh transfer must be
        // applied to current live node identities just like a native result.
        return JSON.parse(entry.output.toString('utf8')).v;
      }
    }
    misses++;
    try {
      if (!instance) instance = new WebAssembly.Instance(moduleForLayout());
      const result=callLayout(instance.exports,input);
      if(cacheable&&input.length+result.output.length<=MAX_RESULT_CACHE_BYTES){
        while(cache.length>=MAX_RESULT_CACHE_ENTRIES||cacheBytes+input.length+result.output.length>MAX_RESULT_CACHE_BYTES)remove(0);
        cache.push({input,output:result.output});cacheBytes+=input.length+result.output.length;
      }
      return result.tree;
    } catch (error) {
      // Traps may leave native stack, allocation, or RefCell state invalid.
      instance = null;
      cache.length=0;cacheBytes=0;
      throw error;
    } finally {
      // WASM pages cannot shrink; discard a large high-water instance
      // rather than retain its temporary working memory for the engine.
      if (instance && instance.exports.memory.buffer.byteLength > MAX_RETAINED_MEMORY)
        instance = null;
    }
  };
  // Internal benchmark/test telemetry, not a public engine capability.
  layout.cacheStats=()=>({hits,misses,entries:cache.length,bytes:cacheBytes});
  return layout;
}

function layoutInput(tree, viewport, extras) {
  const input = Buffer.from(JSON.stringify([tree, viewport ?? null, extras]), 'utf8');
  if (input.length > MAX_INPUT) throw new StasisSnapshotError('layout-input-limit', 'native layout input exceeds 16 MiB');
  return input;
}

function callLayout(e, input) {
  const ptr = e.stasis_layout_alloc(input.length) >>> 0;
  if (!ptr) throw new StasisSnapshotError('layout-allocation', 'native layout input allocation failed');
  try {
    new Uint8Array(e.memory.buffer, ptr, input.length).set(input);
    const status = e.stasis_layout_call(ptr, input.length);
    const size = e.stasis_layout_result_len() >>> 0;
    const resultPtr = e.stasis_layout_result_ptr() >>> 0;
    if (size > MAX_OUTPUT || resultPtr + size > e.memory.buffer.byteLength) {
      throw new StasisSnapshotError('layout-output-limit', 'invalid native layout output');
    }
    // Copy before free; WASM may have grown its linear memory during layout.
    const output = Buffer.from(new Uint8Array(e.memory.buffer, resultPtr, size));
    const envelope = JSON.parse(output.toString('utf8'));
    if (status !== 0 || envelope.e || !Array.isArray(envelope.v?.children)) {
      throw new StasisSnapshotError('layout-failed', String(envelope.e || 'native layout failed'));
    }
    return {tree:envelope.v,output};
  } finally {
    e.stasis_layout_free(ptr, input.length);
    e.stasis_layout_clear_result?.();
  }
}
