// Standalone native Stasis CSS/layout module. The same Rust code powers
// Wasmtime and Node. Only the compiled module is shared. An active engine
// may reuse its own bounded WASM instance to cache parsed stylesheets;
// no instance or output is shared across engine lifecycles.
import { readFileSync } from 'node:fs';
import { StasisSnapshotError } from './format.js';

const MAX_INPUT = 16 * 1024 * 1024;
const MAX_OUTPUT = 64 * 1024 * 1024;
const MAX_RETAINED_MEMORY = 64 * 1024 * 1024;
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
  return callLayout(new WebAssembly.Instance(moduleForLayout()).exports, tree, viewport, extras);
}

/** One active engine's private, disposable optimization. The function
 * owns no host callbacks or network access. Its output is identical to
 * the one-shot nativeLayout API; restored engines start with no cache. */
export function createNativeLayoutProvider() {
  let instance = null;
  return function layout(tree, viewport, extras = {}) {
    try {
      if (!instance) instance = new WebAssembly.Instance(moduleForLayout());
      return callLayout(instance.exports, tree, viewport, extras);
    } catch (error) {
      // Traps may leave native stack, allocation, or RefCell state invalid.
      instance = null;
      throw error;
    } finally {
      // WASM pages cannot shrink; discard a large high-water instance
      // rather than retain its temporary working memory for the engine.
      if (instance && instance.exports.memory.buffer.byteLength > MAX_RETAINED_MEMORY)
        instance = null;
    }
  };
}

function callLayout(e, tree, viewport, extras) {
  const input = Buffer.from(JSON.stringify([tree, viewport ?? null, extras]), 'utf8');
  if (input.length > MAX_INPUT) throw new StasisSnapshotError('layout-input-limit', 'native layout input exceeds 16 MiB');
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
    const envelope = JSON.parse(Buffer.from(new Uint8Array(e.memory.buffer, resultPtr, size)).toString('utf8'));
    if (status !== 0 || envelope.e || !Array.isArray(envelope.v?.children)) {
      throw new StasisSnapshotError('layout-failed', String(envelope.e || 'native layout failed'));
    }
    return envelope.v;
  } finally {
    e.stasis_layout_free(ptr, input.length);
    e.stasis_layout_clear_result?.();
  }
}
