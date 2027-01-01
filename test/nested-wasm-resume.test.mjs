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
   assert.equal(e.eval('inst.exports.memory===mem'),true);e.dispose();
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
