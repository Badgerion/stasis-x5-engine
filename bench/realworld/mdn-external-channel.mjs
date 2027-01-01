// Actual unmodified public MDN parent and child documents and scripts,
// loaded through iframe.src with an explicit anonymous exact-URL capture.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createEngine,restoreEngine,frameResolverHostEntry} from '../../src/index.js';

const base='https://mdn.github.io/dom-examples/channel-messaging-multimessage/';
const childURL=base+'page2.html';
const dir=path.resolve('realworld-results/mdn-external-channel');
const phase=process.argv[2];
if(!['freeze','restore'].includes(phase))throw new Error('Usage: mdn-external-channel.mjs freeze|restore');
fs.mkdirSync(dir,{recursive:true});
const names=['index.html','page2.html','style.css'];
if(phase==='freeze'&&(process.env.STASIS_REALWORLD_REUSE_CACHE!=='1'||!fs.existsSync(path.join(dir,'page2.html.headers')))){
 for(const name of names){
  const res=spawnSync('curl',['--proto','=https','--max-time','15','--max-filesize','1048576','-fsS','-D',path.join(dir,name+'.headers'),base+name],{maxBuffer:1050000,timeout:18000});
  assert.equal(res.status,0,'HTTP resource failed: '+name);
  fs.writeFileSync(path.join(dir,name),res.stdout);
 }
}
const sources=Object.fromEntries(names.map(n=>[n,fs.readFileSync(path.join(dir,n),'utf8')]));
const headers=fs.readFileSync(path.join(dir,'page2.html.headers'),'utf8').trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
const status=Number(headers.shift().match(/^HTTP\/\S+\s+(\d+)/)[1]);assert.equal(status,200);
const headerPairs=headers.map(l=>{const i=l.indexOf(':');return [l.slice(0,i),l.slice(i+1).trim()]});
const hashes=Object.fromEntries(names.map(n=>[n,createHash('sha256').update(sources[n]).digest('hex')]));
let resolverCalls=[];
const host=frameResolverHostEntry([childURL],url=>{
 resolverCalls.push(url);
 return {url,status,headers:headerPairs,html:sources['page2.html'],allowScripts:true,stylesheets:{[base+'style.css']:sources['style.css']}};
});
const scripts=[...sources['index.html'].matchAll(/<script>([\s\S]*?)<\/script>/gi)];assert.equal(scripts.length,1);
const output=e=>e.eval("document.getElementById('message-output').textContent");
const list=(e,id)=>e.evalFrame(id,"Array.from(document.querySelectorAll('li'),li=>li.textContent)");
const expected=value=>'Message received by IFrame: "'+value+'"';
function send(e,value){e.eval(`document.getElementById('message-input').value=${JSON.stringify(value)};document.querySelector('button').click()`);}
function settle(e,value){for(let i=0;i<40;i++){if(output(e)===expected(value))return;e.tick();}assert.equal(output(e),expected(value));}

if(phase==='freeze'){
 const e=await createEngine({pool:false,host});
 try{
  e.loadNativeDocument(sources['index.html'],{viewport:{width:800,height:600},stylesheets:{'style.css':sources['style.css']}});
  // No iframe DOM rewrites, original source URL and parser scripts.
  e.runScripts([{index:0,kind:'classic',code:scripts[0][1]}],base);
  assert.deepEqual(e.eval("[document.querySelector('iframe').getAttribute('src'),document.querySelector('iframe').getAttribute('srcdoc')]"),['page2.html',null]);
  for(let i=0;i<8;i++)e.tick();
  const frames=e.eval('__stasisFrameIds()');assert.equal(frames.length,1);assert.equal(frames[0].loaded,true);const id=frames[0].id;
  assert.deepEqual(resolverCalls,[childURL]);
  assert.deepEqual(e.evalFrame(id,'[document.URL,origin,document.readyState,port2 instanceof MessagePort]'),[childURL,new URL(childURL).origin,'complete',true]);
  e.eval("globalThis.originalButton=document.querySelector('button');globalThis.oldProxy=document.querySelector('iframe').contentWindow");
  e.evalFrame(id,"globalThis.originalList=document.querySelector('ul');true");
  send(e,'first message');settle(e,'first message');assert.deepEqual(list(e,id),['first message']);
  send(e,'queued before freeze');assert.equal(output(e),expected('first message'));assert.deepEqual(list(e,id),['first message']);
  const bytes=e.snapshotFull();fs.writeFileSync(path.join(dir,'channel.bin'),bytes);
  fs.writeFileSync(path.join(dir,'meta.json'),JSON.stringify({pid:process.pid,id,hashes}));
  console.log(JSON.stringify({phase,pid:process.pid,id,bytes:bytes.length,resolverCalls,state:output(e),pending:'queued before freeze'}));
 }finally{e.dispose();}
}else{
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'meta.json'),'utf8'));assert.notEqual(process.pid,meta.pid);assert.deepEqual(hashes,meta.hashes);
 const t=performance.now(),e=await restoreEngine(fs.readFileSync(path.join(dir,'channel.bin')),{pool:false,host});
 const restoreMs=Math.round(performance.now()-t);
 try{
  assert.equal(output(e),expected('first message'));
  assert.equal(e.eval("originalButton===document.querySelector('button')&&oldProxy===document.querySelector('iframe').contentWindow"),true);
  assert.equal(e.evalFrame(meta.id,"originalList===document.querySelector('ul')"),true);
  assert.deepEqual(list(e,meta.id),['first message']);
  settle(e,'queued before freeze');assert.deepEqual(list(e,meta.id),['first message','queued before freeze']);
  send(e,'fresh interaction');settle(e,'fresh interaction');assert.deepEqual(list(e,meta.id),['first message','queued before freeze','fresh interaction']);
  assert.deepEqual(resolverCalls,[]);
  console.log(JSON.stringify({phase,pid:process.pid,restoreMs,resolverCalls,initial:'first message',pendingDelivered:'queued before freeze',newInteraction:'fresh interaction',result:'MDN_EXTERNAL_IFRAME_CHANNEL_PASS'}));
 }finally{e.dispose();}
}
