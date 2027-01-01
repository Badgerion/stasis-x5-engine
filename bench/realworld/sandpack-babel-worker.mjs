// Actual upstream Babel worker and dependency, using its unmodified
// WorkerMessageBus protocol in an isolated captured iframe. This probes
// real compiler execution and cold resumption, not the whole Sandpack UI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createEngine,restoreEngine,frameResolverHostEntry} from '../../src/index.js';

const base='https://786946de.sandpack-bundler-4bw.pages.dev/';
const parent='https://react.dev/learn/state-a-components-memory';
const dir=path.resolve('realworld-results/sandpack-bundler-frame');
const phase=process.argv[2];
assert.ok(['freeze','restore'].includes(phase));
fs.mkdirSync(dir,{recursive:true});
const hash=v=>createHash('sha256').update(v).digest('hex');
function read(name){
 const url=new URL(name,base).href,file=path.join(dir,hash(url));
 if(phase==='freeze'&&(!fs.existsSync(file)||!fs.existsSync(file+'.headers'))){
   const p=spawnSync('curl',['--proto','=https','--max-time','30','--max-filesize','8388608','-fsS','-D',file+'.headers',url],{maxBuffer:8389632,timeout:35000});
   assert.equal(p.status,0,url);fs.writeFileSync(file,p.stdout);
 }
 const lines=fs.readFileSync(file+'.headers','utf8').trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
 assert.equal(Number(lines[0].match(/^HTTP\/\S+\s+(\d+)/)?.[1]),200,url);
 return [url,fs.readFileSync(file,'utf8')];
}
const workerResources=Object.fromEntries(['babel-worker.2693c117.js','babel-worker.runtime.018031fb.js'].map(read));
const hashes=Object.fromEntries(Object.entries(workerResources).map(([u,s])=>[u,hash(s)]));
const workerURL=new URL('babel-worker.2693c117.js',base).href;
const code=n=>({channel:'sandpack-babel',id:n,method:'transform',params:[{code:`const answer: number = ${n}; export default answer;`,filepath:'/index.ts',config:{}}]});
let calls=0;
const host=frameResolverHostEntry([base],u=>{calls++;return {url:u,status:200,headers:[['content-type','text/html']],html:'<p>Compiler worker fixture</p>',allowScripts:true,workerResources}});
const result=(e,id)=>e.evalFrame(id,'replies');
function assertReply(e,id,n){
 const value=result(e,id).find(x=>x.id===n);
 assert.ok(value,JSON.stringify({id:n,replies:result(e,id),errors:e.evalFrame(id,'errors')}));
 assert.equal(value.error,undefined,JSON.stringify(value.error));
 assert.equal(value.channel,'sandpack-babel');
 assert.ok(value.result.code.includes(String(n))&&value.result.code.includes('exports.default')&&!value.result.code.includes(': number'),value.result.code);
 assert.ok(value.result.code.includes('sourceMappingURL='));
}
if(phase==='freeze'){
 const e=await createEngine({pool:false,host});
 try{
   e.runScripts([],parent);
   e.eval(`globalThis.frame=document.createElement('iframe');frame.src=${JSON.stringify(base)};document.body.append(frame);`);
   for(let i=0;i<6;i++)e.tick();
   const id=e.eval('__stasisFrameIds()[0].id');
   e.evalFrame(id,`globalThis.replies=[];globalThis.errors=[];globalThis.w=new Worker(${JSON.stringify(workerURL)});globalThis.originalWorker=w;w.onmessage=e=>replies.push(e.data);w.onerror=e=>errors.push(e.message);w.postMessage(${JSON.stringify(code(41))});`);
   for(let i=0;i<12&&!result(e,id).length;i++)e.tick();
   assertReply(e,id,41);assert.deepEqual(e.evalFrame(id,'errors'),[]);
   e.evalFrame(id,`w.postMessage(${JSON.stringify(code(42))});`);
   const bytes=e.snapshotFull();
   fs.writeFileSync(path.join(dir,'babel-worker-snapshot.bin'),bytes);
   fs.writeFileSync(path.join(dir,'babel-worker-meta.json'),JSON.stringify({id,pid:process.pid,hashes}));
   console.log(JSON.stringify({phase,id,hashes,bytes:bytes.length,replies:result(e,id).map(x=>x.id),pending:42}));
 }finally{e.dispose();}
}else{
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'babel-worker-meta.json'),'utf8'));
 assert.notEqual(meta.pid,process.pid);assert.deepEqual(meta.hashes,hashes);
 const start=performance.now();
 const e=await restoreEngine(fs.readFileSync(path.join(dir,'babel-worker-snapshot.bin')),{pool:false,host});
 const restoreMs=Math.round(performance.now()-start),id=meta.id;
 try{
   assert.equal(e.evalFrame(id,'w===originalWorker'),true);assertReply(e,id,41);
   for(let i=0;i<12;i++)e.tick();assertReply(e,id,42);
   e.evalFrame(id,`w.postMessage(${JSON.stringify(code(43))});`);
   for(let i=0;i<12;i++)e.tick();assertReply(e,id,43);
   assert.equal(calls,0);assert.deepEqual(e.evalFrame(id,'errors'),[]);
   console.log(JSON.stringify({phase,result:'SANDPACK_BABEL_WORKER_COLD_PASS',scope:'unaltered Babel worker transform protocol, not full Sandpack bundler UI',restoreMs,replies:result(e,id).map(x=>x.id),resolverCalls:calls}));
 }finally{e.dispose();}
}
