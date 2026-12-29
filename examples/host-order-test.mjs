// Host table mismatch: guest heap stores host-ref ids; registering host
// functions in a different order on restore binds ids to wrong functions.
import { newQuickJSWASMModule, RELEASE_SYNC } from 'quickjs-emscripten';

async function makeInstance(order) {
  const variant = { ...RELEASE_SYNC, importModuleLoader: async () => {
    const loader = await RELEASE_SYNC.importModuleLoader();
    return (options = {}) => loader({ ...options, arguments: [], thisProgram: 'hollow-snapshot', wasmMemory: new WebAssembly.Memory({ initial: 256, maximum: 32768 }) });
  }};
  const q = await newQuickJSWASMModule(variant);
  const ctx = q.newContext();
  const fns = {
    alpha: () => ctx.newString('ALPHA'),
    beta: () => ctx.newString('BETA'),
  };
  for (const name of order) {
    const f = ctx.newFunction(name, fns[name]);
    ctx.setProp(ctx.global, name, f); f.dispose();
  }
  return { q, ctx };
}
function evalDump(ctx, code) {
  const r = ctx.evalCode(code);
  if (r.error) { const e = ctx.dump(r.error); r.error.dispose(); return 'ERR:' + JSON.stringify(e); }
  const v = ctx.dump(r.value); r.value.dispose(); return v;
}
const A = await makeInstance(['alpha', 'beta']);
console.log('original alpha()', evalDump(A.ctx, 'alpha()'), 'beta()', evalDump(A.ctx, 'beta()'));
const bytes = Buffer.from(A.q.module.HEAPU8);

const same = await makeInstance(['alpha', 'beta']);
new Uint8Array(same.q.module.quickjsEmscriptenInit().getWasmMemory().buffer).set(bytes);
console.log('same order alpha()', evalDump(same.ctx, 'alpha()'), 'beta()', evalDump(same.ctx, 'beta()'));

const swapped = await makeInstance(['beta', 'alpha']);
new Uint8Array(swapped.q.module.quickjsEmscriptenInit().getWasmMemory().buffer).set(bytes);
console.log('swapped order alpha()', evalDump(swapped.ctx, 'alpha()'), 'beta()', evalDump(swapped.ctx, 'beta()'));
