// The actual deployed sqlite.org/fiddle UI, worker and 1.47MB nested
// SQLite shell Wasm. Uses the real Run control and SQLite database;
// neither SQL execution nor UI outputs are substituted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const phase=process.argv[2];assert.ok(['freeze','restore'].includes(phase));
const dir=path.resolve('realworld-results/sqlite'),manifest=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const base='https://sqlite.org/fiddle/';assert.equal(manifest.url,base);
const hash=x=>createHash('sha256').update(x).digest('hex');
const publicWorkerUrls=['fiddle-worker.js','fiddle-module.js'].map(x=>new URL(x,base).href);
const wasmURL=new URL('fiddle-module.wasm',base).href;
function read(url,limit){
 const file=path.join(dir,hash(url));
 if(phase==='freeze'&&!fs.existsSync(file)){
   const q=spawnSync('curl',['--proto','=https','--max-time','25','--max-filesize',String(limit),'-fsS','-D',file+'.headers',url],{maxBuffer:limit+1024,timeout:30000});
   assert.equal(q.status,0,url);fs.writeFileSync(file,q.stdout);
 }
 return fs.readFileSync(file);
}
const workerSources=new Map(publicWorkerUrls.map(url=>[url,read(url,2*1024*1024).toString('utf8')]));
const wasm=read(wasmURL,2*1024*1024);
const wasmFile=path.join(dir,hash(wasmURL));
const metadata=fs.readFileSync(wasmFile+'.headers','utf8').trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
const responseLine=metadata.shift().match(/^HTTP\/\S+\s+(\d+)\s*(.*)/);const status=Number(responseLine?.[1]),statusText=responseLine?.[2]||'';assert.equal(status,200);
const headers=metadata.map(l=>{const i=l.indexOf(':');assert.ok(i>0);return [l.slice(0,i),l.slice(i+1).trim()]});
assert.ok(headers.some(([k,v])=>k.toLowerCase()==='content-type'&&v.split(';')[0]==='application/wasm'));
const hashes=Object.fromEntries([[wasmURL,hash(wasm)],...Array.from(workerSources,([u,s])=>[u,hash(s)]),...manifest.entries.filter(x=>x.src).map(x=>[x.src,hash(x.code)])]);
const resolverCalls=[],networkCalls=[],checkpointErrors=[];
const host=moduleResolverHostEntry(u=>{resolverCalls.push(u);return phase==='freeze'?workerSources.get(u)||null:null;});
const policy=new NetworkPolicy(base,'sqlite-fiddle-strict');policy.allowWorkerNetwork();
function pump(e) {
 try{e.tick();}catch(error){if(!/microtask checkpoint limit exceeded/.test(String(error)))throw error;checkpointErrors.push(String(error));}
 const batch=e.drainNetwork(policy);
 for(const request of batch.requests){
   networkCalls.push([request.method,request.url]);assert.equal(phase,'freeze');assert.equal(request.method,'GET');assert.equal(request.url,wasmURL);
   e.completeNetwork(policy,request.sequence,{status:200,statusText,headers,body:wasm,url:wasmURL,redirected:false});
 }
}
const state=e=>e.eval("({ready:!!globalThis.SqliteFiddle&&!Object.hasOwn(SqliteFiddle._msgMap,'fiddle-ready'),output:document.querySelector('#output').value,disabled:document.querySelector('#btn-shell-exec').disabled,version:document.querySelector('#sqlite-version-link').innerText,workerEvents:globalThis.probeWorkerEvents||[],errors:globalThis.probeErrors||[]})");
function wait(e,label,check){
 for(let i=0;i<220;i++){pump(e);const s=state(e);if(check(s))return {turns:i+1,state:s};}
 throw Error(label+' not proven: '+JSON.stringify(state(e)));
}
const query=(e,sql)=>e.eval("document.querySelector('#input').value="+JSON.stringify(sql)+";document.querySelector('#input').selectionStart=document.querySelector('#input').selectionEnd=0;document.querySelector('#btn-shell-exec').click();true");
const hasResult=(s,n)=>s.output.split(/\r?\n/).some(line=>line.trim()===String(n)||line.replace(/^\s*│\s*|\s*│\s*$/g,'').trim()===String(n));
const firstSQL='CREATE TABLE stasis_probe(n INTEGER); INSERT INTO stasis_probe VALUES (20); SELECT SUM(n) FROM stasis_probe;';
const secondSQL='INSERT INTO stasis_probe VALUES (22); SELECT SUM(n) FROM stasis_probe;';
if(phase==='freeze'){
 const e=await createEngine({pool:false,host});
 try{
   e.loadNativeDocument(fs.readFileSync(manifest.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:manifest.styles});e.configureNetwork(policy);
   e.eval("globalThis.probeErrors=[];globalThis.probeWorkerEvents=[];console.error=(...a)=>probeErrors.push(a.map(String));document.readyState='loading'");
   const scripts=e.runScripts(manifest.entries,base);assert.ok(scripts.every(x=>x.status==='ok' || x.status==='skipped'),JSON.stringify(scripts));
   e.eval("SqliteFiddle.worker.addEventListener('error',e=>probeErrors.push(e.message));SqliteFiddle.worker.addEventListener('message',e=>{if(probeWorkerEvents.length<128)probeWorkerEvents.push({type:e.data.type,data:['stdout','stderr','working'].includes(e.data.type)?e.data.data:null})});document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'));true");
   const boot=wait(e,'actual Fiddle worker ready',s=>s.ready&&!!s.version&&!s.disabled);
   e.eval("if(document.body.classList.contains('terminal-mode'))document.querySelector('#terminal-button-placeholder button').click();true");
   assert.equal(e.eval("document.querySelector('#view-split').classList.contains('hidden')"),false);
   query(e,firstSQL);const first=wait(e,'first real SQLite query',s=>!s.disabled&&hasResult(s,20));assert.deepEqual(first.state.errors,[]);
   e.eval("globalThis.originalWorker=SqliteFiddle.worker;globalThis.originalInput=document.querySelector('#input');globalThis.originalOutput=document.querySelector('#output');globalThis.originalRun=document.querySelector('#btn-shell-exec');true");
   const bytes=e.snapshotFull();fs.writeFileSync(path.join(dir,'strict-snapshot.bin'),bytes);fs.writeFileSync(path.join(dir,'strict-meta.json'),JSON.stringify({pid:process.pid,hashes}));
   console.log(JSON.stringify({phase,result:'SQLITE_FIDDLE_REAL_QUERY_PASS',boot:boot.turns,first,wasmBytes:wasm.length,hashes,snapshotBytes:bytes.length,resolverCalls,networkCalls,checkpointErrors}));
 }finally{e.dispose();}
}else{
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'strict-meta.json'),'utf8'));assert.notEqual(meta.pid,process.pid);assert.deepEqual(meta.hashes,hashes);
 const start=performance.now(),e=await restoreEngine(fs.readFileSync(path.join(dir,'strict-snapshot.bin')),{pool:false,host});const restoreMs=Math.round(performance.now()-start);
 try{
   assert.equal(e.eval("originalWorker===SqliteFiddle.worker&&originalInput===document.querySelector('#input')&&originalOutput===document.querySelector('#output')&&originalRun===document.querySelector('#btn-shell-exec')"),true);
   assert.ok(hasResult(state(e),20));
   query(e,secondSQL);const second=wait(e,'continued actual SQLite database',s=>!s.disabled&&hasResult(s,42));assert.deepEqual(second.state.errors,[]);
   assert.deepEqual(networkCalls,[]);assert.deepEqual(resolverCalls,[]);
   console.log(JSON.stringify({phase,result:'SQLITE_FIDDLE_REAL_QUERY_COLD_PASS',restoreMs,second,resolverCalls,networkCalls,checkpointErrors}));
 }finally{e.dispose();}
}
