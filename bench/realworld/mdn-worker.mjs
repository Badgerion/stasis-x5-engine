// Actual deployed MDN Worker example, no script modifications.
// Run once with "freeze", then in a separate process with "restore".
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';

const base='https://mdn.github.io/dom-examples/web-workers/simple-web-worker/';
const dir=path.resolve('realworld-results/mdn-worker');
const phase=process.argv[2];
if(!['freeze','restore'].includes(phase))throw new Error('Usage: mdn-worker.mjs freeze|restore');
fs.mkdirSync(dir,{recursive:true});
const names=['index.html','main.js','worker.js','style.css'];
if(phase==='freeze'&&process.env.STASIS_REALWORLD_REUSE_CACHE!=='1') {
 for(const name of names){
  const response=spawnSync('curl',['--proto','=https','--max-time','15','--max-filesize','1048576','-fsS',base+name],{maxBuffer:1050000,timeout:18000});
  assert.equal(response.status,0,'HTTP resource failed: '+name);
  fs.writeFileSync(path.join(dir,name),response.stdout);
 }
}
const sources=Object.fromEntries(names.map(n=>[n,fs.readFileSync(path.join(dir,n),'utf8')]));
const hashes=Object.fromEntries(names.map(n=>[n,createHash('sha256').update(sources[n]).digest('hex')]));
const requests=[];
const host=moduleResolverHostEntry(url=>{
 requests.push(url);
 return url===base+'worker.js'?sources['worker.js']:null;
});
const policy=new NetworkPolicy(base,'mdn-worker');
const state=e=>e.eval("document.querySelector('.result').textContent.trim()");
async function settle(e,expected){
 for(let i=0;i<30;i++){
  if(state(e)===expected)return;
  await new Promise(r=>setTimeout(r,10));e.tick();
 }
 assert.equal(state(e),expected);
}
function send(e,a,b){
 e.eval(`document.getElementById('number1').value='${a}';document.getElementById('number2').value='${b}';document.getElementById('number2').dispatchEvent(new Event('change',{bubbles:true}));`);
}

if(phase==='freeze'){
 const e=await createEngine({host,pool:false});
 try{
  e.loadNativeDocument(sources['index.html'],{viewport:{width:800,height:500},stylesheets:{'style.css':sources['style.css']}});
  e.configureNetwork(policy);
  e.runScripts([{index:0,kind:'classic',src:base+'main.js',code:sources['main.js']}],base);
  // Establish actual worker boot and its callback, not just existence.
  send(e,2,3);await settle(e,'Result: 6');
  send(e,6,7);
  assert.equal(state(e),'Result: 6','Worker message must be queued, not delivered synchronously');
  const t=performance.now(),snap=e.snapshotFull();
  fs.writeFileSync(path.join(dir,'worker.bin'),snap);
  fs.writeFileSync(path.join(dir,'worker-meta.json'),JSON.stringify({pid:process.pid,hashes,requests,state:state(e)}));
  console.log(JSON.stringify({phase,pid:process.pid,state:state(e),pendingProduct:42,requests,bytes:snap.length,freezeMs:Math.round(performance.now()-t)}));
 }finally{e.dispose()}
}else{
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'worker-meta.json')));
 assert.notEqual(process.pid,meta.pid);assert.deepEqual(hashes,meta.hashes);
 const t=performance.now(),e=await restoreEngine(fs.readFileSync(path.join(dir,'worker.bin')),{host,pool:false});
 const restoreMs=Math.round(performance.now()-t);
 try {
  assert.equal(state(e),'Result: 6');
  await settle(e,'Result: 42');
  send(e,8,9);await settle(e,'Result: 72');
  assert.deepEqual(requests,[],'A booted worker must not reload its script after restore');
  assert.deepEqual(e.drainNetwork(policy).requests,[]);
  console.log(JSON.stringify({phase,pid:process.pid,restored:'Result: 6',pendingDelivered:'Result: 42',newInteraction:state(e),restoreMs,scriptReloads:requests.length,result:'FEATURE_PASS'}));
 }finally{e.dispose()}
}
