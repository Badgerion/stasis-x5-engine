// The actual upstream pinned editor worker and deployed AMD Blob bootstrap.
// This is an isolated worker startup/restore gate, not full Dillinger parity.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createEngine,restoreEngine,classicWorkerImportHostEntry} from '../../src/index.js';
const phase=process.argv[2];assert.ok(['freeze','restore'].includes(phase));
const dir=path.resolve('realworld-results','markdown');fs.mkdirSync(dir,{recursive:true});
const page='https://dillinger.io/';
const url='https://cdn.jsdelivr.net/npm/monaco-editor@0.55.1/min/vs/assets/editor.worker-Be8ye1pW.js';
const file=path.join(dir,createHash('sha256').update(url).digest('hex'));
if(!fs.existsSync(file)){
 const download=spawnSync('curl',['--proto','=https','--max-time','20','--max-filesize','1048576','-fsS',url],{maxBuffer:1050000,timeout:23000});
 assert.equal(download.status,0,'public pinned worker download failed');fs.writeFileSync(file,download.stdout);
}
const bytes=fs.readFileSync(file),hash=createHash('sha256').update(bytes).digest('hex');
assert.equal(bytes.length,251818);
assert.equal(hash,'816b0b9a5aa5626cbd29b19cf74a792829badeb8292316b88b1046dc0ecf2b4c');
const hits=[],host=classicWorkerImportHostEntry(page,[url],address=>{hits.push(address);return bytes.toString('utf8')});
// Same wrapper statements as the deployed Monaco AMD worker factory.
const bootstrap=`const ttPolicy = globalThis.trustedTypes?.createPolicy('defaultWorkerFactory', { createScriptURL: value => value });globalThis.workerttPolicy = ttPolicy;importScripts(ttPolicy?.createScriptURL(${JSON.stringify(url)}) ?? ${JSON.stringify(url)});globalThis.postMessage({ type: 'vscode-worker-ready' });`;
const snapshot=path.join(dir,'monaco-worker-import.bin');
let e;
try{
 if(phase==='freeze'){
  e=await createEngine({host,pool:false});e.runScripts([],page);
  e.eval(`globalThis.events=[];const b=new Blob([${JSON.stringify(bootstrap)}],{type:'application/javascript'});const u=URL.createObjectURL(b);globalThis.worker=new Worker(u);URL.revokeObjectURL(u);worker.onmessage=e=>events.push(e.data);worker.onerror=e=>events.push(['error',e.message]);`);
  assert.deepEqual(e.eval('events'),[]);assert.deepEqual(hits,[]);
  const image=e.snapshotFull();fs.writeFileSync(snapshot,image);fs.writeFileSync(snapshot+'.json',JSON.stringify({pid:process.pid}));
  console.log(JSON.stringify({phase,pid:process.pid,workerBytes:bytes.length,hash,snapshotBytes:image.length,result:'MONACO_EXTERNAL_WORKER_PENDING'}));
 }else{
  assert.notEqual(JSON.parse(fs.readFileSync(snapshot+'.json')).pid,process.pid);
  e=await restoreEngine(fs.readFileSync(snapshot),{host,pool:false});
  assert.deepEqual(e.eval('events'),[]);
  for(let i=0;i<12;i++)e.tick();
  assert.deepEqual(hits,[url]);assert.deepEqual(e.eval('events'),[{type:'vscode-worker-ready'}]);
  assert.equal(e.eval('typeof __stasisResolveClassicWorkerImport'),'undefined');
  console.log(JSON.stringify({phase,pid:process.pid,workerBytes:bytes.length,hash,hits,events:e.eval('events'),result:'MONACO_EXTERNAL_WORKER_BOOT_PASS'}));
 }
}finally{e?.dispose();}
