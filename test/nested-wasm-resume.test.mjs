import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createEngine,restoreEngine,NetworkPolicy} from '../src/index.js';
const raw=fs.readFileSync(new URL('./fixtures/nested-wasm.wasm',import.meta.url));const b64=raw.toString('base64');
const make=`globalThis.moduleBytes=Uint8Array.from(atob(${JSON.stringify(b64)}),c=>c.charCodeAt(0));globalThis.m=new WebAssembly.Module(moduleBytes);globalThis.log=[];globalThis.inst=new WebAssembly.Instance(m,{env:{notify(n){log.push(n);return inst.exports.reenter(n)+2;}}});globalThis.mem=inst.exports.memory;`;
test('nested WebAssembly validates, executes, reenters imports, traps, and restores memory and globals in a new process',async()=>{
 const e=await createEngine({pool:false}),dir=fs.mkdtempSync(path.join(os.tmpdir(),'stasis-nested-'));
 try{
  assert.equal(e.eval(make+'WebAssembly.validate(moduleBytes)'),true);
  assert.equal(e.eval('WebAssembly.validate(Uint8Array.from([1,2,3]))'),false);
  assert.deepEqual(e.eval('WebAssembly.Module.imports(m)'),[{kind:'function',module:'env',name:'notify'}]);
  const reference=new WebAssembly.Instance(new WebAssembly.Module(raw),{env:{notify:n=>n}});
  const names=['next','put','get','spin','trap'];
  assert.deepEqual(e.eval(`${JSON.stringify(names)}.map(k=>inst.exports[k].length)`),names.map(k=>reference.exports[k].length));
  assert.equal(e.eval('inst.exports.put.prototype===undefined'),true);
  assert.throws(()=>e.eval('new inst.exports.put(0,1)'),/TypeError/);
  assert.deepEqual(e.eval('[inst.exports.next(2),inst.exports.counter.value,inst.exports.indirect(5),String(inst.exports.wide(7n))]'),[12,9,15,'4294967303']);
  assert.deepEqual(e.eval('globalThis.old=mem.buffer;new Uint8Array(mem.buffer)[0]=19;inst.exports.put(4,42);[inst.exports.get(0),new Int32Array(mem.buffer)[1],mem.grow(1),old.byteLength,mem.buffer.byteLength,inst.exports.get(0)]'),[19,42,1,0,131072,19]);
  assert.throws(()=>e.eval('inst.exports.trap()'),/RuntimeError:.*unreachable/);
  assert.throws(()=>e.eval('inst.exports.spin()'),/RuntimeError:.*fuel/i);
  assert.equal(e.eval('inst.exports.counter.value'),9);
  assert.throws(()=>e.eval('inst.exports.get(131072)'),/RuntimeError:.*out of bounds/i);
  assert.equal(e.eval('inst.exports.get(4)'),42);
  assert.throws(()=>e.eval('mem.grow(10)'),/RangeError/);
  const snap=path.join(dir,'s.bin');fs.writeFileSync(snap,e.snapshotFull());
  const script=`
   import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
   const e=await restoreEngine(fs.readFileSync(${JSON.stringify(snap)}),{pool:false});
   assert.deepEqual(e.eval('[inst.exports.counter.value,inst.exports.next(3),log,inst.exports.get(4),mem.buffer.byteLength]'),[9,15,[9,12],42,131072]);
   e.eval("inst.exports.counter.value=20");assert.equal(e.eval("inst.exports.next(1)"),24);
   assert.equal(e.eval('inst.exports.memory===mem'),true);assert.deepEqual(e.eval('[inst.exports.put.length,inst.exports.trap.length]'),[2,0]);e.dispose();
  `;
  const p=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:60000});assert.equal(p.status,0,p.stderr);
 }finally{e.dispose();fs.rmSync(dir,{recursive:true,force:true})}
});
test('dedicated worker instantiates actual nested Wasm and resumes queued work plus private interpreter state',async()=>{
 let e=await createEngine({pool:false});
 const src='https://example.test/app';const policy=new NetworkPolicy(src,'nested-worker');e.configureNetwork(policy);
 try{
  e.registerModules({'https://example.test/worker.js':`let log=[],inst;onmessage=async e=>{
   if(!inst){const wasm=Uint8Array.from(${JSON.stringify([...raw])});({instance:inst}=await WebAssembly.instantiate(wasm,{env:{notify(n){log.push(n);return inst.exports.reenter(n)+2;}}}));new Uint8Array(inst.exports.memory.buffer)[0]=31}
   postMessage([inst.exports.next(e.data),inst.exports.get(0),log.slice()]);};`},src);
  e.eval("globalThis.messages=[];globalThis.w=new Worker('/worker.js');w.onmessage=e=>messages.push(e.data);w.postMessage(2)");
  for(let i=0;i<10;i++)e.tick();assert.deepEqual(e.eval('messages'),[[12,31,[9]]]);
  e.eval('w.postMessage(3)');const snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap,{pool:false});
  for(let i=0;i<10;i++)e.tick();assert.deepEqual(e.eval('messages'),[[12,31,[9]],[15,31,[9,12]]]);
 }finally{e.dispose()}
});
test('streaming instantiate accepts actual Wasm response bytes in guest and no ambient imports',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.eval(`globalThis.ready=null;WebAssembly.instantiateStreaming(Promise.resolve(new Response(Uint8Array.from(atob(${JSON.stringify(b64)}),c=>c.charCodeAt(0)),{headers:{'content-type':'application/wasm'}})),{env:{notify:n=>n*2}}).then(x=>ready=x.instance.exports.next(1),err=>ready=String(err))`);
  for(let i=0;i<10;i++)e.tick();assert.equal(e.eval('ready'),16);
  e.eval(`globalThis.denied=null;WebAssembly.instantiate(Uint8Array.from(atob(${JSON.stringify(b64)}),c=>c.charCodeAt(0))).then(()=>denied='unexpected',e=>denied=e.name)`);
  assert.equal(e.eval('denied'),'LinkError');
 }finally{e.dispose()}
});

test('trusted larger nested Wasm memory policy is bounded, reserved, and restored only with matching authorization',async()=>{
 const limit=32*1024*1024;
 const pages=338; // Real SQL.js initial memory size in Wasm pages.
 // Wasm memory export with initial 338 pages, max 1024 encoded using ULEB128.
 const raw=Uint8Array.from([0,97,115,109,1,0,0,0,5,6,1,1,0xd2,2,0x80,8,7,10,1,6,109,101,109,111,114,121,2,0]);
 assert.equal(new WebAssembly.Instance(new WebAssembly.Module(raw)).exports.memory.buffer.byteLength,pages*65536);
 const init='globalThis.largeModule=new WebAssembly.Module(Uint8Array.from('+JSON.stringify([...raw])+'));globalThis.large=new WebAssembly.Instance(largeModule);';
 const def=await createEngine({pool:false});
 try{assert.throws(()=>def.eval(init),/LinkError:.*resource limiter/i);assert.equal(def.eval('typeof stasis_set_nested_wasm_memory_limit'),'undefined')}
 finally{def.dispose()}
 await assert.rejects(createEngine({pool:false,nestedWasmMemoryBytes:65*1024*1024}),/page-aligned/);
 await assert.rejects(createEngine({pool:false,nestedWasmMemoryBytes:limit+1}),/page-aligned/);
 const e=await createEngine({pool:false,nestedWasmMemoryBytes:limit});
 try{
  assert.equal(e.eval(init+'large.exports.memory.buffer.byteLength'),pages*65536);
  e.eval('new Uint8Array(large.exports.memory.buffer)[123456]=77;globalThis.second=new WebAssembly.Instance(largeModule)');
  assert.throws(()=>e.eval('globalThis.third=new WebAssembly.Instance(largeModule)'),/instance memory reservation quota/);
  assert.throws(()=>e.eval('large.exports.memory.grow(200)'),/RangeError/);
  const snap=e.snapshotFull();
  await assert.rejects(restoreEngine(snap,{pool:false}),x=>x.code==='nested-wasm-memory-policy-mismatch');
  const r=await restoreEngine(snap,{pool:false,nestedWasmMemoryBytes:limit});
  try{
   assert.equal(r.eval('new Uint8Array(large.exports.memory.buffer)[123456]'),77);
   assert.throws(()=>r.eval('new WebAssembly.Instance(largeModule)'),/instance memory reservation quota/);
  }finally{r.dispose()}
 }finally{e.dispose()}
});

test('exported funcref table identity, bounded mutation, and captured references survive fresh-process restoration',async()=>{
 const bytes=fs.readFileSync(new URL('./fixtures/nested-wasm-table.wasm',import.meta.url));
 const init='globalThis.tm=new WebAssembly.Module(Uint8Array.from('+JSON.stringify([...bytes])+'));globalThis.ti=new WebAssembly.Instance(tm);globalThis.refs=ti.exports.refs;globalThis.oldRef=refs.get(0);';
 const e=await createEngine({pool:false}),dir=fs.mkdtempSync(path.join(os.tmpdir(),'stasis-table-'));
 try{
  assert.deepEqual(e.eval(init+'[refs instanceof WebAssembly.Table,refs.length,oldRef===ti.exports.plus,refs.get(0)===oldRef,refs.get(1),oldRef(8),oldRef.length]'),[true,2,true,true,null,9,1]);
  assert.deepEqual(e.eval('refs.set(0,ti.exports.minus);[refs.get(0)===ti.exports.minus,refs.get(0)(8),oldRef(8),refs.grow(1,oldRef),refs.get(2)===oldRef]'),[true,7,9,2,true]);
  assert.throws(()=>e.eval('refs.set(1,()=>5)'),/same-instance/);
  e.eval('globalThis.other=new WebAssembly.Instance(tm)');
  assert.throws(()=>e.eval('refs.set(1,other.exports.plus)'),/same-instance/);
  assert.throws(()=>e.eval('refs.get(3)'),/RangeError/);
  assert.throws(()=>e.eval('refs.grow(2)'),/RangeError/);
  const snap=path.join(dir,'s.bin');fs.writeFileSync(snap,e.snapshotFull());
  const script=`
   import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
   const e=await restoreEngine(fs.readFileSync(${JSON.stringify(snap)}),{pool:false});
   assert.deepEqual(e.eval('[refs.length,refs.get(0)===ti.exports.minus,oldRef(9),refs.get(2)===oldRef,oldRef.length]'),[3,true,10,true,1]);
   assert.deepEqual(e.eval('refs.set(0,null);refs.grow(1,ti.exports.minus);[refs.get(0),refs.get(3)(9),oldRef(9)]'),[null,8,10]);
   e.dispose();
  `;
  const p=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:60000});assert.equal(p.status,0,p.stderr);
 }finally{e.dispose();fs.rmSync(dir,{recursive:true,force:true})}
});

test('pooled restore does not inherit another tenant nested-memory policy',async()=>{
 const {createPool}=await import('../src/index.js');
 const pool=createPool({size:1});
 const limit=32*1024*1024;
 const hi=await createEngine({pool:false,nestedWasmMemoryBytes:limit});
 const approved=hi.snapshotFull();hi.dispose();
 const lo=await createEngine({pool:false});
 const ordinary=lo.snapshotFull();lo.dispose();
 try{
  const a=await restoreEngine(approved,{pool,nestedWasmMemoryBytes:limit});a.dispose();
  await assert.rejects(restoreEngine(approved,{pool}),x=>x.code==='nested-wasm-memory-policy-mismatch');
  const b=await restoreEngine(ordinary,{pool});
  assert.equal(b.eval('2+2'),4);b.dispose();
  await assert.rejects(restoreEngine(ordinary,{pool,nestedWasmMemoryBytes:limit}),x=>x.code==='nested-wasm-memory-policy-mismatch');
 }finally{pool.dispose()}
});

const adapterModuleBytes=[0,97,115,109,1,0,0,0,1,6,1,96,1,127,1,127,2,7,1,1,101,1,102,0,0,7,5,1,1,102,0,0];
function testTableCode(){
 const section=(id,payload)=>[id,payload.length,...payload];
 const name=s=>[s.length,...Buffer.from(s)];
 // A real exported funcref table and call_indirect in the destination
 // Wasmi store, plus memory/regular Wasm export to test callback reentry.
 return [0,97,115,109,1,0,0,0,
  ...section(1,[2,96,1,127,1,127,96,2,127,127,1,127]),
  ...section(3,[2,0,1]),
  ...section(4,[1,112,1,2,4]),
  ...section(5,[1,0,1]),
  ...section(7,[4,...name('plus'),0,0,...name('dispatch'),0,1,...name('refs'),1,0,...name('memory'),2,0]),
  ...section(10,[2,7,0,32,0,65,1,106,11,9,0,32,1,32,0,17,0,0,11])];
}
test('validated stateless import re-export adapters create genuine typed destination-store table functions and restore callback identity',async()=>{
 const tableBytes=testTableCode();
 const native=new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(tableBytes)));
 const nativeAdapter=new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(adapterModuleBytes)),{e:{f:x=>x+3}}).exports.f;
 native.exports.refs.set(0,nativeAdapter);assert.equal(native.exports.dispatch(0,9),12);
 const e=await createEngine({pool:false}),dir=fs.mkdtempSync(path.join(os.tmpdir(),'stasis-adapter-'));
 try{
  e.eval('globalThis.targetModule=new WebAssembly.Module(Uint8Array.from('+JSON.stringify(tableBytes)+'));globalThis.target=new WebAssembly.Instance(targetModule);globalThis.other=new WebAssembly.Instance(targetModule);globalThis.refs=target.exports.refs;globalThis.calls=0;globalThis.adapterBytes=Uint8Array.from('+JSON.stringify(adapterModuleBytes)+');');
  e.eval('globalThis.callback=function(n){calls++;new Uint8Array(target.exports.memory.buffer)[0]=n;return target.exports.plus(n)+calls};globalThis.adapter=(new WebAssembly.Instance(new WebAssembly.Module(adapterBytes),{e:{f:callback}})).exports.f;');
  assert.deepEqual(e.eval('[adapter.length,adapter.prototype===undefined,adapter(2),calls]'),[1,true,4,1]);
  assert.throws(()=>e.eval('new adapter(1)'),/TypeError/);
  e.eval('refs.set(0,adapter);refs.set(1,adapter)');
  assert.deepEqual(e.eval('[refs.get(0)===adapter,refs.get(1)===adapter,target.exports.dispatch(0,8),new Uint8Array(target.exports.memory.buffer)[0],calls]'),[true,true,11,8,2]);
  e.eval('globalThis.shared=(new WebAssembly.Instance(new WebAssembly.Module(adapterBytes),{e:{f:n=>n*3}})).exports.f;other.exports.refs.set(0,shared);refs.grow(1,shared)');
  assert.deepEqual(e.eval('[refs.get(2)===shared,other.exports.refs.get(0)===shared,target.exports.dispatch(2,7),other.exports.dispatch(0,5)]'),[true,true,21,15]);
  assert.throws(()=>e.eval('refs.set(0,other.exports.plus)'),/same-instance/);
  e.eval('globalThis.badAdapter=(new WebAssembly.Instance(new WebAssembly.Module(adapterBytes),{e:{f:()=>{throw new Error("adapter callback exception")}}})).exports.f;refs.set(0,badAdapter)');
  assert.throws(()=>e.eval('target.exports.dispatch(0,1)'),/adapter callback exception/);
  e.eval('globalThis.wideAdapter=(new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(adapterBytes,x=>x===127?126:x)),{e:{f:x=>x+1n}})).exports.f;refs.set(0,wideAdapter)');
  assert.equal(e.eval('String(wideAdapter(7n))'),'8');
  assert.throws(()=>e.eval('target.exports.dispatch(0,7)'),/RuntimeError:.*(signature|type)/i);
  e.eval('refs.set(0,adapter)');
  const snap=path.join(dir,'adapter.bin');fs.writeFileSync(snap,e.snapshotFull());
  const script='import fs from "node:fs";import assert from "node:assert/strict";import {restoreEngine} from '+JSON.stringify(new URL('../src/index.js',import.meta.url).href)+';const e=await restoreEngine(fs.readFileSync('+JSON.stringify(snap)+'),{pool:false});assert.deepEqual(e.eval("[refs.get(0)===adapter,target.exports.dispatch(0,9),calls,new Uint8Array(target.exports.memory.buffer)[0],refs.get(2)===shared,other.exports.dispatch(0,6)]"),[true,13,3,9,true,18]);e.dispose();';
  const p=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:60000});assert.equal(p.status,0,p.stderr);
 }finally{e.dispose();fs.rmSync(dir,{recursive:true,force:true});}
});

test('memoryless adapters have their own bounded quotas without relaxing normal instance memory reservation',async()=>{
 const e=await createEngine({pool:false,nestedWasmMemoryBytes:64*1024*1024});
 try{
  const tableBytes=testTableCode();
  e.eval('globalThis.targetModule=new WebAssembly.Module(Uint8Array.from('+JSON.stringify(tableBytes)+'));globalThis.target=new WebAssembly.Instance(targetModule);globalThis.adapterBytes=Uint8Array.from('+JSON.stringify(adapterModuleBytes)+');globalThis.a=[];for(let i=0;i<20;i++)a.push(new WebAssembly.Instance(new WebAssembly.Module(adapterBytes),{e:{f:x=>x+i}}).exports.f)');
  assert.deepEqual(e.eval('[a[0](7),a[19](7),a.length]'),[7,26,20]);
  e.eval('target.exports.refs.set(0,a[19])');assert.equal(e.eval('target.exports.dispatch(0,4)'),23);
  assert.throws(()=>e.eval('new WebAssembly.Instance(targetModule)'),/memory reservation quota/);
 }finally{e.dispose();}
});

test('general multi-import re-export modules retain regular Wasmi instance behavior',async()=>{
 const bytes=[0,97,115,109,1,0,0,0,1,6,1,96,1,127,1,127,
   2,13,2,1,101,1,102,0,0,1,101,1,103,0,0,7,9,2,1,102,0,0,1,103,0,1];
 const actual=new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(bytes)),{e:{f:x=>x+1,g:x=>x*2}});
 assert.equal(actual.exports.g(7),14);
 const e=await createEngine({pool:false});
 try {
  assert.deepEqual(e.eval('globalThis.multi=new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from('+JSON.stringify(bytes)+')),{e:{f:x=>x+1,g:x=>x*2}}).exports;[multi.f(7),multi.g(7)]'),[8,14]);
 }finally{e.dispose();}
});
