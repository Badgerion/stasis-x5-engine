// Preact + hooks state inside QuickJS, snapshot/restore across fresh instances.
import { newQuickJSWASMModule, RELEASE_SYNC } from 'quickjs-emscripten';
import { readFileSync } from 'node:fs';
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
async function restore(bytes) {
  const inst = await makeInstance(bytes.length);
  const ext = inst.q.module.quickjsEmscriptenInit();
  new Uint8Array(ext.getWasmMemory().buffer).set(bytes);
  return inst;
}

const domShim = `
  class Node {
    constructor(tag){ this.nodeType = 1; this.tagName = tag ? tag.toUpperCase() : undefined; this.childNodes = []; this.parentNode = null; this.attributes = {}; this.style = {}; this._text = ''; }
    get firstChild(){ return this.childNodes[0] || null; }
    get nextSibling(){ if (!this.parentNode) return null; const i = this.parentNode.childNodes.indexOf(this); return this.parentNode.childNodes[i + 1] || null; }
    appendChild(c){ if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
    insertBefore(c, ref){ if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; const i = ref ? this.childNodes.indexOf(ref) : -1; if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c); return c; }
    removeChild(c){ const i = this.childNodes.indexOf(c); if (i >= 0) this.childNodes.splice(i, 1); c.parentNode = null; return c; }
    setAttribute(k, v){ this.attributes[k] = String(v); }
    removeAttribute(k){ delete this.attributes[k]; }
    addEventListener(){}
    removeEventListener(){}
    set textContent(v){ this._text = String(v); this.childNodes = []; }
    get textContent(){ return this._text + this.childNodes.map(c => c.textContent).join(''); }
  }
  class TextNode extends Node {
    constructor(text){ super(null); this.nodeType = 3; this.data = text; }
    set textContent(v){ this.data = String(v); }
    get textContent(){ return this.data; }
  }
  globalThis.document = {
    createElement: (tag) => new Node(tag),
    createElementNS: (ns, tag) => new Node(tag),
    createTextNode: (t) => new TextNode(t),
    body: new Node('body'),
  };
  globalThis.window = globalThis;
`;

const preactUmd = readFileSync(new URL('../node_modules/preact/dist/preact.umd.js', import.meta.url), 'utf8');
const hooksUmd = readFileSync(new URL('../node_modules/preact/hooks/dist/hooks.umd.js', import.meta.url), 'utf8');

const A = await makeInstance();
const t0 = performance.now();
evalDump(A.ctx, domShim);
evalDump(A.ctx, preactUmd);
evalDump(A.ctx, hooksUmd);
console.log('preact globals', evalDump(A.ctx, 'Object.keys(globalThis).filter(k => /preact/i.test(k)).join(",")'));
evalDump(A.ctx, `
  preact.options.debounceRendering = (cb) => cb();
  globalThis.root = document.createElement('div');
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
console.log('before snapshot text', evalDump(A.ctx, 'root.textContent'));
const bytes = Buffer.from(A.q.module.HEAPU8);
console.log('snapshot bytes', bytes.length, 'setup ms', (performance.now() - t0).toFixed(1));

let cur = bytes;
for (let i = 0; i < 10; i++) {
  const inst = await restore(cur);
  evalDump(inst.ctx, 'setCountRef((c) => c + 1)');
  const text = evalDump(inst.ctx, 'root.textContent');
  console.log('cycle', i + 1, text);
  cur = Buffer.from(inst.q.module.HEAPU8);
}
