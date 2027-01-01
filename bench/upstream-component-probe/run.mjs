// Recreate an import-free candidate provider in a separate Node process,
// preserving actual Stasis guest objects and closure state between processes.
// The three libraries remain independent of the shipped Stasis runtime.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createEngine, restoreEngine } from '../../src/index.js';

const [, , wasmPathArg, phase='parent', scratch] = process.argv;
if (!wasmPathArg) throw new Error('usage: node run.mjs <built wasm>');
const wasmPath=resolve(wasmPathArg);
const bytes=readFileSync(wasmPath);
const digest=createHash('sha256').update(bytes).digest('hex');
if (phase==='parent') {
  const dir=mkdtempSync(join(tmpdir(),'stasis-upstream-probe-'));
  try {
    const summaries=[];
    for (const stage of ['freeze','restore']) {
      const p=spawnSync(process.execPath,[fileURLToPath(import.meta.url),wasmPath,stage,dir],{
        encoding:'utf8',timeout:30_000,maxBuffer:1024*1024
      });
      assert.equal(p.status,0,p.error?.message||p.stderr);
      summaries.push(JSON.parse(p.stdout));
    }
    assert.notEqual(summaries[0].pid,summaries[1].pid);
    assert.deepEqual(summaries[0].result,summaries[1].result);
    console.log(JSON.stringify({result:'UPSTREAM_PROVIDER_RECREATION_PASS',bytes:bytes.length,sha256:digest,summaries},null,2));
  } finally {rmSync(dir,{recursive:true,force:true});}
} else {
  assert.ok(scratch);
  const compiled=new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(compiled),[],'unexpected OS or host import');
  // Explicit version identifies trusted implementation. Stasis snapshot host
  // table binds the name, not arbitrary JS closure bytes.
  const name='componentProbe_'+digest;
  const instance=new WebAssembly.Instance(compiled);
  const call=()=>({
    layout:instance.exports.layout_probe()>>>0,
    shape:instance.exports.shape_probe()>>>0,
    raster:instance.exports.raster_probe()>>>0
  });
  const result=call();
  assert.equal(result.layout,80003060);
  assert.equal(result.shape,2280);
  assert.equal(result.raster,4099855665);
  assert.deepEqual(call(),result);
  const host={[name]:call};
  let engine;
  try {
    if(phase==='freeze'){
      engine=await createEngine({host,pool:false});
      const value=engine.eval(`globalThis.__orig={value:${name}()}; globalThis.__origAlias=__orig; globalThis.__capture=(()=>{let count=0;return ()=>[++count,${name}()]})(); __capture()`);
      assert.deepEqual(value,[1,result]);
      const snapshot=engine.snapshotFull();
      writeFileSync(join(scratch,'snapshot.bin'),snapshot);
      writeFileSync(join(scratch,'first.json'),JSON.stringify({pid:process.pid,result}));
      console.log(JSON.stringify({phase,pid:process.pid,result,providerMemory:instance.exports.memory.buffer.byteLength,snapshotBytes:snapshot.length}));
    } else if(phase==='restore') {
      const first=JSON.parse(readFileSync(join(scratch,'first.json'),'utf8'));
      assert.notEqual(first.pid,process.pid);
      const snapshot=readFileSync(join(scratch,'snapshot.bin'));
      await assert.rejects(()=>restoreEngine(snapshot,{host:{[name+'_wrong']:call},pool:false}),/host table/i);
      engine=await restoreEngine(snapshot,{host,pool:false});
      assert.equal(engine.eval('__orig===__origAlias'),true);
      assert.deepEqual(engine.eval('__orig.value'),first.result);
      assert.deepEqual(engine.eval('__capture()'),[2,result]);
      console.log(JSON.stringify({phase,pid:process.pid,result,providerMemory:instance.exports.memory.buffer.byteLength,snapshotBytes:snapshot.length,identity:true,continuedClosure:true,wrongProviderRejected:true}));
    } else throw new Error('unexpected phase');
  } finally {engine?.dispose();}
}
