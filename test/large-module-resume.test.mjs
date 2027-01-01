import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createEngine,restoreEngine,largeModuleResolverHostEntry,moduleResolverHostEntry,hostTableHash,decodeHeader} from '../src/index.js';

const base='https://large.example/',entry=base+'entry.js',dep=base+'dep.js',denied=base+'denied.js';
function importResult(engine,url) {
  engine.eval('globalThis.importStatus="pending"; import('+JSON.stringify(url)+').then(m=>{globalThis.ns=m;importStatus="ok"},e=>importStatus=String(e))');
  for(let i=0;i<10&&engine.eval('importStatus')==='pending';i++)engine.tick();
  return engine.eval('importStatus');
}
const pad='/*'+'x'.repeat(9*1024*1024)+'*/\n';
const moduleText=pad+'import {initial} from "./dep.js"; export let count=initial; export function bump(){return ++count}; export const unicode="😀猫";';

test('large raw module: original default refuses, explicit native UTF-8 path runs module and cold-restores in fresh process',async()=>{
  let called=0;
  let e=await createEngine({pool:false,host:moduleResolverHostEntry(()=>{called++;return moduleText;})});
  try{assert.match(importResult(e,entry),/invalid module source/);assert.equal(called,1);}
  finally{e.dispose();}
  let calls=[],normal=[];
  const raw=largeModuleResolverHostEntry([entry],url=>{calls.push(url);return moduleText;});
  const legacy=moduleResolverHostEntry(url=>{normal.push(url);return url===dep?'export const initial=40':null;});
  const host={...raw,...legacy};
  const dir=mkdtempSync(join(tmpdir(),'stasis-large-source-'));
  try{
    e=await createEngine({pool:false,host,maxGuestMemoryBytes:128*1024*1024});
    e.runScripts([],base);
    assert.equal(importResult(e,entry),'ok');
    assert.deepEqual(e.eval('[ns.count,ns.bump(),ns.unicode]'),[40,41,'😀猫']);
    assert.deepEqual(calls,[entry]);assert.deepEqual(normal,[dep]);
    assert.equal(e.eval('Object.keys(globalThis).some(x=>x.startsWith("__stasisResolveLargeModule_"))'),false);
    assert.match(e.eval('try{new Worker('+JSON.stringify(entry)+')}catch(e){String(e)}'),/confined to the top-level|source unavailable/);
    assert.match(e.eval('try{__stasisModuleSource('+JSON.stringify(entry)+')}catch(e){String(e)}'),/confined to the top-level/);
    assert.match(e.eval('try{__stasisRegisterModules({'+JSON.stringify(entry)+':"different"},'+JSON.stringify(base)+')}catch(e){String(e)}'),/already has different source/);
    assert.equal(importResult(e,denied).includes('unavailable'),true);
    assert.deepEqual(calls,[entry]); // outside allowlist never invokes caller
    assert.equal(importResult(e,entry),'ok');
    assert.deepEqual(calls,[entry]);assert.equal(e.eval('ns.count'),41);
    const snap=e.snapshotFull(),file=join(dir,'snapshot.bin');
    const header=decodeHeader(snap);
    assert.ok(header.memorySize>=16*1024*1024);
    assert.ok(header.memorySize<=128*1024*1024);
    writeFileSync(file,snap);
    e.dispose();e=null;
    const changed={...largeModuleResolverHostEntry([entry],()=>null,{maxSourceBytes:16*1024*1024}),...legacy};
    await assert.rejects(restoreEngine(snap,{pool:false,host:changed,maxGuestMemoryBytes:128*1024*1024}),x=>x.code==='host-table-mismatch');
    const child=spawnSync(process.execPath,['--input-type=module','-e',`
      import {readFileSync} from 'node:fs';
      import assert from 'node:assert/strict';
      import {restoreEngine,largeModuleResolverHostEntry,moduleResolverHostEntry} from './src/index.js';
      const host={...largeModuleResolverHostEntry(["https://large.example/entry.js"],()=>{throw Error('unexpected raw callback')}),...moduleResolverHostEntry(()=>{throw Error('unexpected ordinary callback')})};
      const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false,host,maxGuestMemoryBytes:128*1024*1024});
      assert.deepEqual(e.eval('[ns.count,ns.bump(),ns.unicode]'),[41,42,'😀猫']);
      e.eval('globalThis.cached=false; import("https://large.example/entry.js").then(m=>cached=m===ns)');
      assert.equal(e.eval('cached'),true);
      e.dispose();
    `,file],{cwd:process.cwd(),encoding:'utf8',timeout:45000});
    assert.equal(child.status,0,child.stderr||String(child.error));
  }finally{e?.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('large raw module policy: exact canonical HTTPS, bounded byte size, callback faults, ordinary fallback',async()=>{
  assert.throws(()=>largeModuleResolverHostEntry(['http://large.example/a'],()=>''),/HTTPS/);
  assert.throws(()=>largeModuleResolverHostEntry([entry,entry],()=>''),/duplicate/);
  assert.throws(()=>largeModuleResolverHostEntry([entry],()=>'',{maxSourceBytes:32*1024*1024+1}),/policy/);
  assert.equal(hostTableHash(largeModuleResolverHostEntry([entry,dep],()=>'')),hostTableHash(largeModuleResolverHostEntry([dep,entry],()=>'')));
  const bad=base+'bad.js',oversized=base+'oversized.js',empty=base+'empty.js',fallback=base+'fallback.js',utf=base+'utf.js';
  const raw=largeModuleResolverHostEntry([bad,oversized,empty,fallback,utf],url=>{
    if(url===bad)throw Error('fault');
    if(url===oversized)return '😀'.repeat(30);
    if(url===empty)return '';
    if(url===utf)return String.fromCharCode(0xd800);
    return null;
  },{maxSourceBytes:100});
  const e=await createEngine({pool:false,host:{...raw,...moduleResolverHostEntry(url=>url===fallback?'export default 9':null)}});
  try{
    assert.match(importResult(e,bad),/raw source rejected/);
    assert.match(importResult(e,oversized),/raw source rejected/);
    assert.match(importResult(e,utf),/raw source rejected/);
    assert.equal(importResult(e,empty),'ok');
    assert.equal(importResult(e,fallback),'ok');assert.equal(e.eval('ns.default'),9);
  }finally{e.dispose();}
});

test('large raw admission shares registry quota and respects outer Wasm memory ceiling',async()=>{
  const big=base+'quota.js',small=base+'small.js';
  const e=await createEngine({pool:false,maxGuestMemoryBytes:128*1024*1024,host:largeModuleResolverHostEntry([big,small],url=>url===big?moduleText:'export const n=9')});
  try{
    // Seven distinct registry keys intentionally charge the same shared
    // 8 MiB string seven times. The remaining 8 MiB must not be bypassed
    // merely because the host opted in to a 32 MiB raw source.
    e.eval("(()=>{const code='x'.repeat(8*1024*1024);for(let i=0;i<7;i++)__stasisRegisterModules({['https://large.example/fill'+i]:code},'https://large.example/')})()");
    assert.match(importResult(e,big),/raw source rejected/);
    assert.equal(importResult(e,small),'ok');
    assert.equal(e.eval('ns.n'),9);
  }finally{e.dispose();}
  const fault=base+'memory.js',tiny=base+'tiny.js';
  const bounded=await createEngine({pool:false,maxGuestMemoryBytes:32*1024*1024,host:largeModuleResolverHostEntry([fault,tiny],url=>url===fault?'/*'+'x'.repeat(24*1024*1024)+'*/':'export const n=7')});
  try{
    assert.match(importResult(bounded,fault),/out of memory|source rejected/i);
    assert.ok(bounded.memoryImage().length<=32*1024*1024);
    // A failed allocation cancels the two-phase host response. Subsequent
    // source import does not inherit abandoned bytes or poison the guest.
    assert.equal(importResult(bounded,tiny),'ok');
    assert.equal(bounded.eval('ns.n'),7);
  }finally{bounded.dispose();}
});
