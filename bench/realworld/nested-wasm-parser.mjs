// Execute the exact deployed Svelte playground wasm-bindgen parser binary
// inside Stasis and compare its AST binary output with native V8 WebAssembly.
// The browser-delivered binary is taken from the read-only real-world cache
// and is never committed. Run after STASIS_SVELTE_COMPILE=1 probe.mjs svelte freeze.
import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';
import {createHash} from 'node:crypto';
import {createEngine,restoreEngine} from '../../src/index.js';
const dir=path.resolve('realworld-results/svelte'),phase=process.argv[2];
assert.ok(['freeze','restore'].includes(phase),'Usage: nested-wasm-parser.mjs freeze|restore');
const capture=JSON.parse(fs.readFileSync(path.join(dir,'freeze.json'),'utf8'));
const request=capture.network.find(r=>r.status===200&&/^https:\/\/svelte\.dev\/_app\/immutable\/workers\/assets\/bindings_wasm_bg-[\w-]+\.wasm$/.test(r.url));
assert.ok(request,'Capture actual deployed compiler parser first');
const digest=x=>createHash('sha256').update(x).digest('hex');
const wasm=fs.readFileSync(path.join(dir,'network-'+digest(request.url)+'.body'));
const src1='const value = 42; export function add(x) { return value + x; }',src2='export default (x) => x * 3 + 7;';
// Same exported parser ABI used by the site: allocate UTF-8 source, stack
// return area, parse into binary AST bytes, free output, restore stack.
// On these valid JS programs no JavaScript import must be invoked.
function parseNative(w,src){let b=new TextEncoder().encode(src),ret=w.__wbindgen_add_to_stack_pointer(-16),p=w.__wbindgen_export2(b.length,1);new Uint8Array(w.memory.buffer).set(b,p);
 try{w.parse(ret,p,b.length,0,0);let d=new DataView(w.memory.buffer),q=d.getInt32(ret,true),len=d.getInt32(ret+4,true);let result=new Uint8Array(w.memory.buffer,q,len).slice();w.__wbindgen_export(q,len,1);return result;}finally{w.__wbindgen_add_to_stack_pointer(16);}}
const hostMod=new WebAssembly.Module(wasm),imports=Object.create(null);
for(const d of WebAssembly.Module.imports(hostMod)){(imports[d.module]??={})[d.name]=()=>{throw new Error('Unexpected parser import '+d.name)};}
const v8=new WebAssembly.Instance(hostMod,imports),expected1=digest(parseNative(v8.exports,src1)),expected2=digest(parseNative(v8.exports,src2));
if(phase==='freeze'){
 const e=await createEngine({pool:false});try{
  e.eval(`globalThis.raw=Uint8Array.from(atob(${JSON.stringify(wasm.toString('base64'))}),c=>c.charCodeAt(0));globalThis.mod=new WebAssembly.Module(raw);globalThis.im=Object.create(null);for(const d of WebAssembly.Module.imports(mod)){(im[d.module]??={})[d.name]=()=>{throw new Error('Unexpected parser import '+d.name)}};globalThis.w=new WebAssembly.Instance(mod,im).exports;globalThis.parseNative=${parseNative.toString()};true`);
  const a=digest(Buffer.from(e.eval('Array.from(parseNative(w,'+JSON.stringify(src1)+'))')));assert.equal(a,expected1);
  const snap=e.snapshotFull();fs.writeFileSync(path.join(dir,'nested-parser.bin'),snap);
  const meta={phase,pid:process.pid,url:request.url,binaryHash:digest(wasm),firstAstHash:a,expected1,expected2,bytes:snap.length};fs.writeFileSync(path.join(dir,'nested-parser-meta.json'),JSON.stringify(meta));console.log(JSON.stringify(meta));
 }finally{e.dispose();}
}else{
 const previous=JSON.parse(fs.readFileSync(path.join(dir,'nested-parser-meta.json'),'utf8'));assert.notEqual(previous.pid,process.pid);assert.equal(previous.binaryHash,digest(wasm));
 const e=await restoreEngine(fs.readFileSync(path.join(dir,'nested-parser.bin')),{pool:false});try{
  assert.equal(digest(Buffer.from(e.eval('Array.from(parseNative(w,'+JSON.stringify(src1)+'))'))),expected1);
  const b=digest(Buffer.from(e.eval('Array.from(parseNative(w,'+JSON.stringify(src2)+'))')));assert.equal(b,expected2);
  console.log(JSON.stringify({phase,pid:process.pid,binaryHash:previous.binaryHash,firstAstHash:previous.firstAstHash,secondAstHash:b,result:'DEPLOYED_NESTED_PARSER_PASS'}));
 }finally{e.dispose();}
}
