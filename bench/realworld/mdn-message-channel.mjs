// Actual deployed MDN multimessage demo. Both application scripts are
// unchanged; the host maps its separately fetched child HTML to an opaque
// sandboxed srcdoc because general iframe URL navigation is not implemented.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createEngine,restoreEngine} from '../../src/index.js';

const base='https://mdn.github.io/dom-examples/channel-messaging-multimessage/';
const dir=path.resolve('realworld-results/mdn-message-channel');
const phase=process.argv[2];
if(!['freeze','restore'].includes(phase))throw new Error('Usage: mdn-message-channel.mjs freeze|restore');
fs.mkdirSync(dir,{recursive:true});
const names=['index.html','page2.html','style.css'];
if(phase==='freeze'&&process.env.STASIS_REALWORLD_REUSE_CACHE!=='1'){
 for(const name of names){
  const res=spawnSync('curl',['--proto','=https','--max-time','15','--max-filesize','1048576','-fsS',base+name],{maxBuffer:1050000,timeout:18000});
  assert.equal(res.status,0,'HTTP resource failed: '+name);
  fs.writeFileSync(path.join(dir,name),res.stdout);
 }
}
const sources=Object.fromEntries(names.map(n=>[n,fs.readFileSync(path.join(dir,n),'utf8')]));
const hashes=Object.fromEntries(names.map(n=>[n,createHash('sha256').update(sources[n]).digest('hex')]));
const scripts=[...sources['index.html'].matchAll(/<script>([\s\S]*?)<\/script>/gi)];
assert.equal(scripts.length,1);
const output=e=>e.eval("document.getElementById('message-output').textContent");
const list=(e,id)=>e.evalFrame(id,"Array.from(document.querySelectorAll('li'),li=>li.textContent)");
const expected=value=>'Message received by IFrame: "'+value+'"';
function send(e,value) {
 e.eval(`document.getElementById('message-input').value=${JSON.stringify(value)};document.querySelector('button').click()`);
}
function settle(e,value){
 for(let i=0;i<40;i++){if(output(e)===expected(value))return;e.tick();}
 assert.equal(output(e),expected(value));
}
if(phase==='freeze'){
 const e=await createEngine({pool:false});
 try{
  e.loadNativeDocument(sources['index.html'],{viewport:{width:800,height:600},stylesheets:{'style.css':sources['style.css']}});
  e.eval(`const frame=document.querySelector('iframe');frame.removeAttribute('src');frame.setAttribute('sandbox','allow-scripts');frame.srcdoc=${JSON.stringify(sources['page2.html'])};`);
  e.runScripts([{index:0,kind:'classic',code:scripts[0][1]}],base);
  for(let i=0;i<8;i++)e.tick();
  const frames=e.eval('__stasisFrameIds()');assert.equal(frames.length,1);
  const id=frames[0].id;
  assert.equal(e.evalFrame(id,'port2 instanceof MessagePort'),true);
  e.eval("globalThis.originalButton=document.querySelector('button')");
  e.evalFrame(id,"globalThis.originalList=document.querySelector('ul');true");
  send(e,'first message');settle(e,'first message');
  assert.deepEqual(list(e,id),["first message"]);
  send(e,'queued before freeze');
  assert.equal(output(e),expected('first message'));
  assert.deepEqual(list(e,id),["first message"]);
  const bytes=e.snapshotFull();
  fs.writeFileSync(path.join(dir,'channel.bin'),bytes);
  fs.writeFileSync(path.join(dir,'meta.json'),JSON.stringify({pid:process.pid,id,hashes}));
  console.log(JSON.stringify({phase,pid:process.pid,id,bytes:bytes.length,state:output(e),pending:'queued before freeze'}));
 }finally{e.dispose();}
}else{
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'meta.json'),'utf8'));
 assert.notEqual(process.pid,meta.pid);assert.deepEqual(hashes,meta.hashes);
 const t=performance.now(),e=await restoreEngine(fs.readFileSync(path.join(dir,'channel.bin')),{pool:false});
 const restoreMs=Math.round(performance.now()-t);
 try{
  assert.equal(output(e),expected('first message'));
  assert.equal(e.eval("originalButton===document.querySelector('button')"),true);
  assert.equal(e.evalFrame(meta.id,"originalList===document.querySelector('ul')"),true);
  assert.deepEqual(list(e,meta.id),["first message"]);
  settle(e,'queued before freeze');
  assert.deepEqual(list(e,meta.id),["first message","queued before freeze"]);
  send(e,'fresh interaction');settle(e,'fresh interaction');
  assert.deepEqual(list(e,meta.id),["first message","queued before freeze","fresh interaction"]);
  assert.equal(e.eval("document.getElementById('message-input').value"),'');
  console.log(JSON.stringify({phase,pid:process.pid,restoreMs,initial:'first message',pendingDelivered:'queued before freeze',newInteraction:'fresh interaction',result:'MDN_CHANNEL_TRANSFER_PASS',scope:'original demo scripts, opaque srcdoc host mapping'}));
 }finally{e.dispose();}
}
