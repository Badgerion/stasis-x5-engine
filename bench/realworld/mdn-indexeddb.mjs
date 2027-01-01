// Real deployed MDN IndexedDB notes app: user-facing add/delete operations,
// queued transaction, database records and cursor-driven display across a
// fresh process. No changes to the downloaded app's code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createEngine,restoreEngine,NetworkPolicy} from '../../src/index.js';
const base='https://mdn.github.io/learning-area/javascript/apis/client-side-storage/indexeddb/notes/';
const dir=path.resolve('realworld-results/mdn-idb'),phase=process.argv[2];
assert.ok(['freeze','restore'].includes(phase),'Usage: mdn-indexeddb.mjs freeze|restore');
fs.mkdirSync(dir,{recursive:true});
const names=['index.html','index.js','style.css'];
if(phase==='freeze'&&process.env.STASIS_REALWORLD_REUSE_CACHE!=='1'){
 for(const name of names){
  const result=spawnSync('curl',['--proto','=https','--max-time','15','--max-filesize','1048576','-fsS',base+name],{maxBuffer:1050000,timeout:18000});
  assert.equal(result.status,0,'HTTP fetch failed: '+name);
  fs.writeFileSync(path.join(dir,name),result.stdout);
 }
}
const source=Object.fromEntries(names.map(n=>[n,fs.readFileSync(path.join(dir,n),'utf8')]));
const hashes=Object.fromEntries(names.map(n=>[n,createHash('sha256').update(source[n]).digest('hex')]));
const policy=new NetworkPolicy(base,'mdn-indexeddb');
const rows=e=>e.eval("Array.from(document.querySelectorAll('li[data-note-id]')).map(n=>({id:Number(n.getAttribute('data-note-id')),title:n.querySelector('h3').textContent,body:n.querySelector('p').textContent}))");
async function settle(e,pred,description){
 for(let i=0;i<100;i++){if(pred())return;await new Promise(r=>setTimeout(r,5));e.tick();}
 assert.ok(pred(),description);
}
const alpha={id:1,title:'Snapshot alpha',body:'First committed record'};
const beta={id:2,title:'Snapshot beta',body:'Pending record survives process'};
function add(e,n){
 e.eval(`document.getElementById('title').value=${JSON.stringify(n.title)};document.getElementById('body').value=${JSON.stringify(n.body)};document.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))`);
}
if(phase==='freeze'){
 const e=await createEngine({pool:false});
 try{
  e.loadNativeDocument(source['index.html'],{viewport:{width:800,height:600},stylesheets:{'style.css':source['style.css']}});
  e.configureNetwork(policy);
  e.runScripts([{index:0,kind:'classic',src:base+'index.js',code:source['index.js']}],base);
  await settle(e,()=>e.eval("typeof db!=='undefined'&&!!db&&document.querySelector('ul').textContent.includes('No notes stored')"),'Open/version upgrade/cursor failed');
  add(e,alpha);
  await settle(e,()=>rows(e).length===1,'First store transaction did not commit or display');
  assert.deepEqual(rows(e),[alpha]);
  add(e,beta);
  assert.deepEqual(rows(e),[alpha],'Second DB transaction must not complete synchronously');
  const t=performance.now(),snapshot=e.snapshotFull();
  fs.writeFileSync(path.join(dir,'idb.bin'),snapshot);fs.writeFileSync(path.join(dir,'idb-meta.json'),JSON.stringify({pid:process.pid,hashes,rows:rows(e)}));
  console.log(JSON.stringify({phase,pid:process.pid,committed:rows(e),pending:beta,bytes:snapshot.length,freezeMs:Math.round(performance.now()-t)}));
 }finally{e.dispose();}
}else{
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'idb-meta.json')));
 assert.notEqual(process.pid,meta.pid);assert.deepEqual(meta.hashes,hashes);
 const t=performance.now(),e=await restoreEngine(fs.readFileSync(path.join(dir,'idb.bin')),{pool:false});
 const restoreMs=Math.round(performance.now()-t);
 try{
  assert.deepEqual(rows(e),[alpha]);
  await settle(e,()=>rows(e).length===2,'Pending write/cursor did not finish after cold restore');
  assert.deepEqual(rows(e),[alpha,beta]);
  e.eval("document.querySelector('li[data-note-id=\"1\"] button').click()");
  await settle(e,()=>rows(e).length===1,'Actual delete handler did not finish');
  assert.deepEqual(rows(e),[beta]);
  e.eval("globalThis.__notesRead=null;db.transaction('notes_os').objectStore('notes_os').getAll().onsuccess=e=>{__notesRead=e.target.result}");
  await settle(e,()=>e.eval('__notesRead!==null'),'Database read did not finish');
  assert.deepEqual(e.eval('__notesRead'),[beta]);
  assert.deepEqual(e.drainNetwork(policy).requests,[]);
  console.log(JSON.stringify({phase,pid:process.pid,restoreMs,pendingCommitted:true,visible:rows(e),actualStore:e.eval('__notesRead'),result:'FEATURE_PASS'}));
 }finally{e.dispose();}
}
