import {test} from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {createEngine,restoreEngine,createPool} from '../src/index.js';

const leb=n=>{const out=[];do{let b=n%128;n=Math.floor(n/128);out.push(b|(n?128:0));}while(n);return out};
const named=s=>[...leb(s.length),...Buffer.from(s)];const section=(id,data)=>[id,...leb(data.length),...data];
const vec=xs=>[...leb(xs.length),...xs.flat()];
function fixture(startTrap=false){
 const types=vec([[0x60,0,0],[0x60,1,0x7f,1,0x7f],[0x60,2,0x7f,0x7f,0]]);
 const imports=vec([[...named('env'),...named('mem'),2,1,1,...leb(65536)],[...named('env'),...named('observe'),0,0]]);
 const funcs=vec([[0],[1],[2],[1],[0]]); // start, read, write, grow, invoke
 const exports=vec([[...named('mem'),2,0],[...named('alias'),2,0],[...named('read'),0,2],[...named('write'),0,3],[...named('grow'),0,4],[...named('invoke'),0,5]]);
 const body=ops=>{const x=[0,...ops,0x0b];return [...leb(x.length),...x]};
 const code=vec([
  body([0x41,8,0x41,9,0x36,2,0,0x10,0,...(startTrap?[0x00]:[])]),
  body([0x20,0,0x28,2,0]),body([0x20,0,0x20,1,0x36,2,0]),body([0x20,0,0x40,0]),body([0x10,0]),
 ]);
 const data=vec([[0,0x41,0,0x0b,4,7,0,0,0]]);
 return Buffer.from([0,97,115,109,1,0,0,0,...section(1,types),...section(2,imports),...section(3,funcs),...section(7,exports),...section(8,[1]),...section(10,code),...section(11,data)]);
}
const wire=fixture(),trapping=fixture(true);
const jsBytes=b=>`Uint8Array.fromBase64(${JSON.stringify(Buffer.from(b).toString('base64'))})`;

test('unbound imported memory keeps genuine bytes, typed views and alias identity across start, growth, traps and fresh process',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stasis-import-memory-')),snap=path.join(dir,'s.bin');const e=await createEngine({pool:false,maxGuestMemoryBytes:256*1024*1024});
 try{
  // Conventional Node WebAssembly is a separate standards oracle, not execution in Stasis.
  const ref=new WebAssembly.Memory({initial:1,maximum:65536});new Int32Array(ref.buffer)[1]=19;let seen;
  const oracle=new WebAssembly.Instance(new WebAssembly.Module(wire),{env:{mem:ref,observe(){const a=new Int32Array(ref.buffer);seen=[a[0],a[1],a[2]];a[3]=13}}});
  assert.deepEqual(seen,[7,19,9]);assert.equal(oracle.exports.mem,oracle.exports.alias);assert.equal(oracle.exports.mem,ref);assert.equal(oracle.exports.read(12),13);
  e.eval(`globalThis.mem=new WebAssembly.Memory({initial:1,maximum:65536});globalThis.old=mem.buffer;globalThis.oldView=new Uint8Array(old);oldView[4]=19;globalThis.log=[];globalThis.mod=new WebAssembly.Module(${jsBytes(wire)});globalThis.raise=false;globalThis.inst=new WebAssembly.Instance(mod,{env:{mem,observe(){let a=new Int32Array(mem.buffer);log.push([a[0],a[1],a[2]]);a[3]=13;if(raise){a[4]=99;throw Error('callback trap')}}}});`);
  assert.deepEqual(e.eval('[mem===inst.exports.mem,mem===inst.exports.alias,mem.buffer===old,oldView[4],inst.exports.read(12),log]'),[true,true,true,19,13,[[7,19,9]]]);
  assert.throws(()=>e.eval('new WebAssembly.Instance(mod,{env:{mem,observe(){}}})'),/LinkError.*interpreter store/);
  assert.deepEqual(e.eval('[inst.exports.grow(1),old.byteLength,oldView.byteLength,mem.buffer.byteLength,inst.exports.read(4)]'),[1,0,0,131072,19]);
  e.eval('globalThis.held=new Int32Array(mem.buffer);held[5]=33;raise=true');
  assert.throws(()=>e.eval('inst.exports.invoke()'),/callback trap/);
  assert.deepEqual(e.eval('[held[4],inst.exports.read(16),inst.exports.read(20)]'),[99,99,33]);
  fs.writeFileSync(snap,e.snapshotFull());e.dispose();
  const child=spawnSync(process.execPath,['--input-type=module','-e',`import assert from 'node:assert/strict';import fs from 'node:fs';import {restoreEngine} from './src/index.js';const e=await restoreEngine(fs.readFileSync(process.argv[1]),{pool:false,maxGuestMemoryBytes:256*1024*1024});assert.deepEqual(e.eval('[mem===inst.exports.mem,mem===inst.exports.alias,held.buffer===mem.buffer,held[5],inst.exports.read(16)]'),[true,true,true,33,99]);assert.deepEqual(e.eval('raise=false;[mem.grow(1),held.byteLength,mem.buffer.byteLength,inst.exports.read(20)]'),[2,0,196608,33]);e.eval('inst.exports.write(20,77)');assert.equal(e.eval('new Int32Array(mem.buffer)[5]'),77);console.log(process.pid);e.dispose()`,snap],{timeout:30000,encoding:'utf8'});
  assert.equal(child.status,0,child.stderr||String(child.error));assert.notEqual(Number(child.stdout),process.pid);
 }finally{e.dispose();fs.rmSync(dir,{recursive:true,force:true})}
});

test('standalone memory growth, failed-start effects and declared maximum subtyping remain bounded',async()=>{
 const e=await createEngine({pool:false});try{
  e.eval('globalThis.memory=new WebAssembly.Memory({initial:0,maximum:65536});globalThis.zero=memory.buffer;memory.grow(1);globalThis.first=memory.buffer;new Int32Array(first)[1]=17');
  assert.deepEqual(e.eval('[zero.byteLength,first.byteLength,memory.buffer===first,new Int32Array(first)[1]]'),[0,65536,true,17]);
  assert.throws(()=>e.eval('memory.grow(256)'),/RangeError/);assert.equal(e.eval('memory.buffer===first'),true);
  const init=`globalThis.trapMod=new WebAssembly.Module(${jsBytes(trapping)});new WebAssembly.Instance(trapMod,{env:{mem:memory,observe(){memory.grow(1);new Int32Array(memory.buffer)[3]=101}}})`;
  assert.throws(()=>e.eval(init),/LinkError.*unreachable/i);
  assert.deepEqual(e.eval('[first.byteLength,memory.buffer.byteLength,...new Int32Array(memory.buffer).slice(0,4)]'),[0,131072,7,17,9,101]);
  e.eval(`globalThis.goodMod=new WebAssembly.Module(${jsBytes(wire)});globalThis.good=new WebAssembly.Instance(goodMod,{env:{mem:memory,observe(){}}})`);
  assert.equal(e.eval('good.exports.mem===memory'),true);
  assert.throws(()=>e.eval('globalThis.other=new WebAssembly.Memory({initial:1});new WebAssembly.Instance(goodMod,{env:{mem:other,observe(){}}})'),/LinkError/);
  assert.equal(e.eval('other.buffer.byteLength'),65536);
  assert.throws(()=>e.eval('new WebAssembly.Memory({initial:257,maximum:65536})'),/RangeError/);
  const snap=e.snapshotFull();e.dispose();const r=await restoreEngine(snap,{pool:false});try{assert.deepEqual(r.eval('[good.exports.mem===memory,memory.buffer.byteLength,other.buffer.byteLength]'),[true,131072,65536]);}finally{r.dispose()}
 }finally{e.dispose()}
});

// A single valid module >2MiB exercises the explicit admission transition.
// A custom section is used solely for fixture sizing, not to stand in for
// original Figma; a separate hash-bound benchmark tests that real artifact.
function paddedModule(count=0){
 const head=[0,97,115,109,1,0,0,0],padding=Buffer.alloc(2*1024*1024,0);const custom=Buffer.concat([Buffer.from(named('padding')),padding]);
 const extra=count?Buffer.from(section(1,[...leb(count),...Array.from({length:count},()=>[0x60,0,0]).flat()])):Buffer.alloc(0);
 return Buffer.concat([Buffer.from(head),extra,Buffer.from([0,...leb(custom.length)]),custom]);
}
function install(e,raw){e.eval(`globalThis.largeBytes=new Uint8Array(${raw.length});`);for(let i=0;i<raw.length;i+=256*1024)e.eval(`largeBytes.set(${jsBytes(raw.subarray(i,i+256*1024))},${i})`);}
test('large module profile is explicit, byte/structure bounded, and restore/pool reauthorized',async()=>{
 const raw=paddedModule(),base={pool:false,maxGuestMemoryBytes:512*1024*1024};
 const def=await createEngine(base);try{install(def,raw);assert.throws(()=>def.eval('new WebAssembly.Module(largeBytes)'),/RangeError.*policy bytes/);}finally{def.dispose()}
 await assert.rejects(createEngine({...base,maxGuestMemoryBytes:128*1024*1024,experimentalLargeNestedWasm:true}),/512 MiB/);
 const options={...base,experimentalLargeNestedWasm:true};const e=await createEngine(options);
 try{
  install(e,paddedModule(4097));assert.throws(()=>e.eval('new WebAssembly.Module(largeBytes)'),/CompileError.*type quota/);
  install(e,raw);assert.equal(e.eval('globalThis.largeMod=new WebAssembly.Module(largeBytes);WebAssembly.Module.exports(largeMod).length'),0);
  assert.throws(()=>e.eval('new WebAssembly.Module(largeBytes)'),/RangeError.*Large nested Wasm module quota/);
  e.eval('largeBytes=null');const snap=e.snapshotFull();e.dispose();
  await assert.rejects(restoreEngine(snap,base),x=>x.code==='nested-wasm-large-policy-mismatch');
  const r=await restoreEngine(snap,options);try{assert.equal(r.eval('new WebAssembly.Instance(largeMod).exports!==null'),true);}finally{r.dispose()}
 }finally{e.dispose()}
});
