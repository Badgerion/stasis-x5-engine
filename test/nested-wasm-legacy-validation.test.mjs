import {test} from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createEngine,restoreEngine} from '../src/index.js';
// 100-byte authored legacy-EH module shared with the upstream feasibility proof.
const bytes=Uint8Array.from([0,97,115,109,1,0,0,0,1,10,2,96,1,127,1,127,96,1,127,0,2,24,2,3,101,110,118,1,102,0,0,3,101,110,118,6,109,101,109,111,114,121,2,1,1,4,3,2,1,0,13,3,1,0,1,7,16,2,3,114,117,110,0,1,6,109,101,109,111,114,121,2,0,10,25,1,23,0,65,0,32,0,16,0,54,2,0,6,127,32,0,8,0,7,0,65,1,106,11,11]);
const js=b=>`Uint8Array.fromBase64(${JSON.stringify(Buffer.from(b).toString('base64'))})`;
const options={pool:false,maxGuestMemoryBytes:512*1024*1024,experimentalLargeNestedWasm:true,experimentalLegacyNestedWasm:true};
test('separately authorized legacy-EH validation uses WABT while normal Wasmi semantics and restore policy stay intact',async()=>{
 assert.equal(WebAssembly.validate(bytes),true,'native independent oracle');
 await assert.rejects(createEngine({...options,experimentalLargeNestedWasm:false}),/requires experimentalLargeNestedWasm/);
 const normal=await createEngine({...options,experimentalLegacyNestedWasm:false});try{assert.throws(()=>normal.eval(`new WebAssembly.Module(${js(bytes)})`),/CompileError/);}finally{normal.dispose()}
 const e=await createEngine(options),dir=fs.mkdtempSync(path.join(os.tmpdir(),'stasis-legacy-validate-')),snap=path.join(dir,'s.bin');
 try{
  const malformed=Uint8Array.from(bytes);malformed[malformed.length-1]=0;assert.equal(WebAssembly.validate(malformed),false);assert.throws(()=>e.eval(`new WebAssembly.Module(${js(malformed)})`),/CompileError/);
  const expected=[WebAssembly.Module.imports(new WebAssembly.Module(bytes)),WebAssembly.Module.exports(new WebAssembly.Module(bytes))];
  e.eval(`globalThis.legacyModule=null;globalThis.streamingError=null;globalThis.response=new Response(${js(bytes)},{headers:{'content-type':'application/wasm'}});WebAssembly.compileStreaming(Promise.resolve(response)).then(x=>legacyModule=x,e=>streamingError=String(e))`);
  for(let n=0;n<6;n++)e.tick();assert.equal(e.eval('streamingError'),null);assert.deepEqual(e.eval('[WebAssembly.Module.imports(legacyModule),WebAssembly.Module.exports(legacyModule)]'),expected);assert.equal(e.eval('response.bodyUsed'),true);
  assert.throws(()=>e.eval('new WebAssembly.Instance(legacyModule,{env:{f:x=>x,memory:new WebAssembly.Memory({initial:1,maximum:4})}})'),/LinkError.*execution adapter not admitted/);
  const normalBytes=Uint8Array.from([0,97,115,109,1,0,0,0]);assert.equal(e.eval(`new WebAssembly.Instance(new WebAssembly.Module(${js(normalBytes)})).exports!==null`),true);
  assert.throws(()=>e.eval(`new WebAssembly.Module(${js(bytes)})`),/RangeError.*Large nested Wasm module quota/);
  fs.writeFileSync(snap,e.snapshotFull());e.dispose();
  await assert.rejects(restoreEngine(fs.readFileSync(snap),{...options,experimentalLegacyNestedWasm:false}),x=>x.code==='nested-wasm-legacy-policy-mismatch');
  const child=spawnSync(process.execPath,['--input-type=module','-e',`import {restoreEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';const e=await restoreEngine(fs.readFileSync(process.argv[1]),${JSON.stringify(options)});assert.deepEqual(e.eval('[WebAssembly.Module.imports(legacyModule),WebAssembly.Module.exports(legacyModule)]'),${JSON.stringify(expected)});console.log(process.pid);e.dispose()`,snap],{timeout:30000,encoding:'utf8'});
  assert.equal(child.status,0,child.stderr||String(child.error));assert.notEqual(Number(child.stdout),process.pid);
 }finally{e.dispose();fs.rmSync(dir,{recursive:true,force:true})}
});
