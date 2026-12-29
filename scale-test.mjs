// Snapshot economics at larger guest state sizes.
import { newQuickJSWASMModule, RELEASE_SYNC } from 'quickjs-emscripten';
import { gzipSync, brotliCompressSync, constants as zc } from 'node:zlib';
import { performance } from 'node:perf_hooks';

async function makeInstance(memoryBytes = 16 * 1024 * 1024) {
  const pages = Math.max(256, Math.ceil(memoryBytes / 65536));
  const variant = { ...RELEASE_SYNC, importModuleLoader: async () => {
    const loader = await RELEASE_SYNC.importModuleLoader();
    return (options = {}) => loader({ ...options, arguments: [], thisProgram: 'hollow-snapshot', wasmMemory: new WebAssembly.Memory({ initial: pages, maximum: 32768 }) });
  }};
  const q = await newQuickJSWASMModule(variant);
  return { q, ctx: q.newContext() };
}
function evalDump(ctx, code) {
  const r = ctx.evalCode(code);
  if (r.error) { const e = ctx.dump(r.error); r.error.dispose(); throw new Error(JSON.stringify(e)); }
  const v = ctx.dump(r.value); r.value.dispose(); return v;
}

for (const mb of [1, 5, 20]) {
  const A = await makeInstance();
  // Page-like state: many objects with text, not one compressible blob.
  evalDump(A.ctx, `
    globalThis.state = [];
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const words = 'the quick brown fox jumps over lazy dog seat flight booking cart checkout product price review'.split(' ');
    const target = ${mb} * 1024 * 1024;
    let approx = 0, i = 0;
    while (approx < target) {
      const text = Array.from({length: 40}, () => words[Math.floor(rnd() * words.length)]).join(' ');
      state.push({ id: i, text, price: Math.floor(rnd() * 100000) / 100, tags: [words[i % words.length], words[(i + 3) % words.length]] });
      approx += text.length + 60; i++;
    }
    state.length;
  `);
  let t = performance.now();
  const bytes = Buffer.from(A.q.module.HEAPU8);
  const copyMs = performance.now() - t;
  t = performance.now(); const gz = gzipSync(bytes, { level: 6 }); const gzMs = performance.now() - t;
  t = performance.now(); const br = brotliCompressSync(bytes, { params: { [zc.BROTLI_PARAM_QUALITY]: 5 } }); const brMs = performance.now() - t;
  t = performance.now();
  const B = await makeInstance(bytes.length);
  new Uint8Array(B.q.module.quickjsEmscriptenInit().getWasmMemory().buffer).set(bytes);
  const restoreMs = performance.now() - t;
  const check = evalDump(B.ctx, 'state.length + ":" + state[100].id');
  console.log(JSON.stringify({
    guestStateMiB: mb, rawMiB: +(bytes.length / 1048576).toFixed(2),
    gzipKiB: +(gz.length / 1024).toFixed(0), brotliKiB: +(br.length / 1024).toFixed(0),
    copyMs: +copyMs.toFixed(1), gzipMs: +gzMs.toFixed(1), brotliMs: +brMs.toFixed(1),
    restoreMs: +restoreMs.toFixed(1), check,
  }));
}
