import {test} from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createEngine,restoreEngine} from '../src/index.js';
const leb=n=>{const out=[];do{let b=n%128;n=Math.floor(n/128);out.push(b|(n?128:0))}while(n);return out};const named=s=>[...leb(s.length),...Buffer.from(s)];const vec=xs=>[...leb(xs.length),...xs.flat()];const sec=(n,v)=>[n,...leb(v.length),...v];const body=x=>[...leb(x.length),...x];
function fixture(startSpin=false,startGrowTrap=false){
 const types=vec([[0x60,1,0x7f,1,0x7f],[0x60,1,0x7f,0],[0x60,0,0],[0x60,2,0x7f,0x7f,1,0x7f]]);
 const imports=vec([[...named('env'),...named('f'),0,0],[...named('env'),...named('memory'),2,1,1,...leb(65536)]]);
 const fun=[0,0,2,0,0,0,0,3,2]; // run, catch-all, spin, trap, grow, uncaught, rethrow, dispatch, start
 const ex=vec([...['run','host','spin','trap','grow','uncaught','rethrow','dispatch'].map((n,i)=>[...named(n),0,i+1]),[...named('memory'),2,0],[...named('refs'),1,0],[...named('counter'),3,0]]);
 const code=[...body([0,0x41,0,0x20,0,0x10,0,0x36,2,0,0x06,0x7f,0x20,0,0x08,0,0x07,0,0x41,1,0x6a,0x0b,0x0b]),...body([0,0x06,0x7f,0x20,0,0x10,0,0x19,0x41,0xe3,0x00,0x0b,0x0b]),...body([0,0x03,0x40,0x0c,0,0x0b,0x0b]),...body([0,0x06,0x7f,0x00,0x19,0x41,0xe3,0x00,0x0b,0x0b]),...body([0,0x20,0,0x40,0,0x0b]),...body([0,0x20,0,0x10,0,0x0b]),...body([0,0x06,0x7f,0x20,0,0x10,0,0x19,0x09,0,0x0b,0x0b]),...body([0,0x20,1,0x20,0,0x11,0,0,0x0b]),...body(startGrowTrap?[0,0x41,0,0x40,0,0x1a,0x00,0x0b]:[0,0x41,0x08,0x41,0x0e,0x36,2,0,0x0b])];
 return Buffer.from([0,97,115,109,1,0,0,0,...sec(1,types),...sec(2,imports),...sec(3,[fun.length,...fun]),...sec(4,[1,0x70,1,2,4]),...sec(13,[1,0,1]),...sec(6,[1,0x7f,1,0x41,7,0x0b]),...sec(7,ex),...sec(8,[startSpin?3:9]),...sec(9,[1,0,0x41,0,0x0b,2,1,2]),...sec(10,[fun.length,...code])]);
}
const wire=fixture(),spin=fixture(true),growTrap=fixture(false,true),js=b=>`Uint8Array.fromBase64(${JSON.stringify(Buffer.from(b).toString('base64'))})`;
const opt={pool:false,maxGuestMemoryBytes:768*1024*1024,experimentalLargeNestedWasm:true,experimentalLegacyNestedWasm:true,experimentalLegacyNestedWasmExecution:true};
const adapter=[0,97,115,109,1,0,0,0,1,6,1,96,1,127,1,127,2,7,1,1,101,1,102,0,0,7,5,1,1,102,0,0];
test('actual legacy EH, JSValue identity, imported memory, real function-table reentry and cold restore',async()=>{
 assert.equal(WebAssembly.validate(wire),true);assert.equal(WebAssembly.validate(spin),true);
 const nativeM=new WebAssembly.Memory({initial:1,maximum:65536}),nativeObj={};let ni;ni=new WebAssembly.Instance(new WebAssembly.Module(wire),{env:{memory:nativeM,f(n){if(n===-1)throw Infinity;if(n===-2)throw nativeObj;if(n===-3)throw undefined;if(n===42)return ni.exports.refs.get(1)(3);return n*2}}});
 assert.deepEqual([ni.exports.run(17),ni.exports.host(-1),ni.exports.host(-2),ni.exports.host(-3),ni.exports.uncaught(42),ni.exports.refs.get(0)===ni.exports.run,new Int32Array(nativeM.buffer)[2]],[18,99,99,99,6,true,14]);assert.throws(()=>ni.exports.uncaught(-1),e=>e===Infinity);assert.throws(()=>ni.exports.rethrow(-2),e=>e===nativeObj);assert.throws(()=>ni.exports.trap(0),WebAssembly.RuntimeError);const nativeOld=nativeM.buffer;assert.equal(ni.exports.grow(0),1);assert.equal(nativeOld.byteLength,0);
 await assert.rejects(createEngine({...opt,maxGuestMemoryBytes:512*1024*1024}),/768 MiB/);
 const e=await createEngine(opt),dir=fs.mkdtempSync(path.join(os.tmpdir(),'stasis-legacy-execution-')),snap=path.join(dir,'s.bin');
 try{
  e.eval(`globalThis.legacyMod=new WebAssembly.Module(${js(wire)});globalThis.mem=new WebAssembly.Memory({initial:1,maximum:65536});globalThis.initialView=new Uint8Array(mem.buffer);globalThis.obj={marker:17};globalThis.calls=0;globalThis.i=new WebAssembly.Instance(legacyMod,{env:{memory:mem,f(n){calls++;if(n===-1)throw Infinity;if(n===-2)throw obj;if(n===-3)throw undefined;if(n===42)return i.exports.refs.get(1)(3);if(n===43)return i.exports.spin();return n*2}}});globalThis.saved=i.exports.refs.get(0)`);
  assert.deepEqual(e.eval('[i.exports.run(17),i.exports.host(-1),i.exports.host(-2),i.exports.host(-3),i.exports.uncaught(42),saved===i.exports.run,i.exports.refs.get(0)===saved,i.exports.memory===mem,initialView.buffer===mem.buffer,new Int32Array(mem.buffer)[2]]'),[18,99,99,99,6,true,true,true,true,14]);
  assert.deepEqual(e.eval(`(()=>{let got=[];for(const n of [-1,-2,-3]){try{i.exports.uncaught(n)}catch(x){got.push(n===-1?x===Infinity:n===-2?x===obj:x===undefined)}try{i.exports.rethrow(n)}catch(x){got.push(n===-1?x===Infinity:n===-2?x===obj:x===undefined)}}return got})()`),[true,true,true,true,true,true]);
  assert.throws(()=>e.eval('i.exports.trap(0)'),/RuntimeError.*unreachable/);
  assert.deepEqual(e.eval('[i.exports.counter.value,i.exports.counter.value=42,i.exports.counter.value,i.exports.dispatch(0,10)]'),[7,42,42,11]);
  e.eval(`globalThis.adapter=new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(${JSON.stringify(adapter)})),{e:{f(x){calls++;return x+9}}}).exports.f;i.exports.refs.set(0,adapter)`);
  assert.deepEqual(e.eval('[i.exports.refs.get(0)===adapter,i.exports.dispatch(0,3),i.exports.refs.grow(1,saved),i.exports.refs.get(2)===saved]'),[true,12,2,true]);
  assert.deepEqual(e.eval('[i.exports.grow(1),initialView.byteLength,mem.buffer.byteLength,new Int32Array(mem.buffer)[0]]'),[1,0,131072,20]);
  // Genuine declared 4GiB maximum is not physical allocation authorization.
  e.eval('globalThis.failedGrowBuffer=mem.buffer');assert.equal(e.eval('i.exports.grow(255)'),-1);assert.deepEqual(e.eval('[mem.buffer.byteLength,mem.buffer===failedGrowBuffer]'),[131072,true]);
  e.eval('globalThis.zeroGrowView=new Uint8Array(mem.buffer)');assert.deepEqual(e.eval('[i.exports.grow(0),zeroGrowView.byteLength,mem.buffer.byteLength,new Int32Array(mem.buffer)[0]]'),[2,0,131072,20]);
  assert.throws(()=>e.eval('i.exports.host(43)'),/fuel exhausted/);
  assert.equal(e.eval('i.exports.host(-1)'),99);
  fs.writeFileSync(snap,e.snapshotFull());e.dispose();
  await assert.rejects(restoreEngine(fs.readFileSync(snap),{...opt,experimentalLegacyNestedWasmExecution:false}),x=>x.code==='nested-wasm-legacy-execution-policy-mismatch');
  const child=spawnSync(process.execPath,['--input-type=module','-e',`import {restoreEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';const e=await restoreEngine(fs.readFileSync(process.argv[1]),${JSON.stringify(opt)});assert.deepEqual(e.eval('[i.exports.refs.get(0)===adapter,i.exports.refs.get(2)===saved,i.exports.memory===mem,i.exports.counter.value,mem.buffer.byteLength,i.exports.dispatch(2,9),i.exports.host(-1)]'),[true,true,true,42,131072,10,99]);assert.equal(e.eval('(()=>{try{i.exports.rethrow(-2)}catch(x){return x===obj}})()'),true);assert.deepEqual(e.eval('globalThis.restoredView=new Uint8Array(mem.buffer);[i.exports.grow(0),restoredView.byteLength,mem.buffer.byteLength]'),[2,0,131072]);console.log(process.pid);e.dispose()`,snap],{timeout:60000,encoding:'utf8'});
  assert.equal(child.status,0,child.stderr||String(child.error));assert.notEqual(Number(child.stdout),process.pid);
 }finally{e.dispose();fs.rmSync(dir,{recursive:true,force:true})}
});

test('legacy native start fuel exhaustion releases the owned memory binding',async()=>{
 const e=await createEngine(opt);try{
  e.eval(`globalThis.spinMod=new WebAssembly.Module(${js(spin)});globalThis.mem=new WebAssembly.Memory({initial:1,maximum:65536});globalThis.old=mem.buffer;new Uint8Array(old)[7]=88`);
  assert.throws(()=>e.eval('new WebAssembly.Instance(spinMod,{env:{memory:mem,f:n=>n}})'),/LinkError.*fuel exhausted/);
  assert.deepEqual(e.eval('[mem.buffer===old,new Uint8Array(mem.buffer)[7],mem.grow(1),old.byteLength,mem.buffer.byteLength]'),[true,88,1,0,131072]);
 }finally{e.dispose()}
});

test('legacy backend preserves genuine i64 BigInt import ABI',async()=>{
 const raw=Buffer.from([0,97,115,109,1,0,0,0,...sec(1,[1,0x60,1,0x7e,1,0x7e]),...sec(2,vec([[...named('env'),...named('echo'),0,0]])),...sec(3,[1,0]),...sec(7,vec([[...named('round'),0,1]])),...sec(10,[1,...body([0,0x06,0x7e,0x20,0,0x10,0,0x19,0x42,0,0x0b,0x0b])])]);
 assert.equal(WebAssembly.validate(raw),true);const native=new WebAssembly.Instance(new WebAssembly.Module(raw),{env:{echo:x=>x-1n}});assert.equal(native.exports.round(-9007199254740993n),-9007199254740994n);
 const e=await createEngine(opt);try{e.eval(`globalThis.m=new WebAssembly.Module(${js(raw)});globalThis.i=new WebAssembly.Instance(m,{env:{echo:x=>{if(typeof x!=='bigint')throw Error('not BigInt');return x-1n}}})`);assert.equal(e.eval('String(i.exports.round(-9007199254740993n))'),'-9007199254740994');}finally{e.dispose()}
});


test('legacy native grow(0) on failed start detaches old memory view but preserves bytes',async()=>{
 const nm=new WebAssembly.Memory({initial:1,maximum:65536}),nv=new Uint8Array(nm.buffer);nv[7]=88;assert.throws(()=>new WebAssembly.Instance(new WebAssembly.Module(growTrap),{env:{memory:nm,f:n=>n}}),WebAssembly.RuntimeError);assert.equal(nv.byteLength,0);assert.equal(new Uint8Array(nm.buffer)[7],88);
 const e=await createEngine(opt);try{e.eval(`globalThis.m=new WebAssembly.Module(${js(growTrap)});globalThis.mem=new WebAssembly.Memory({initial:1,maximum:65536});globalThis.old=new Uint8Array(mem.buffer);old[7]=88`);
  assert.throws(()=>e.eval('new WebAssembly.Instance(m,{env:{memory:mem,f:n=>n}})'),/LinkError.*unreachable/);assert.deepEqual(e.eval('[old.byteLength,mem.buffer.byteLength,new Uint8Array(mem.buffer)[7]]'),[0,65536,88]);
 }finally{e.dispose()}
});
