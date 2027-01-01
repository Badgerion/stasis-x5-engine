import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '../src/index.js';

const source=`<!doctype html><html><head><script>
  let counter=0;
  document.addEventListener('DOMContentLoaded',()=>document.querySelector('button').addEventListener('click',()=>{document.querySelector('output').textContent=String(++counter)}));
  parent.postMessage({ready:true,opaque:origin,host:typeof privateHost,bridge:typeof __stasisWorkerNetworkSubmit,resolver:typeof __stasisWorkerRead,parentDocument:typeof parent.document,storage:(()=>{try{localStorage;return true}catch(e){return e.name}})()}, '*');
  addEventListener('message',e=>{
    if(e.source!==parent||e.origin!=='https://parent.example')throw Error('bad sender');
    document.querySelector('button').click();
    parent.postMessage({counter,received:e.data},e.origin);
    parent.postMessage('wrong origin','https://different.example');
  });
  </script></head><body><button>Increment</button><output>0</output></body></html>`;
function tick(e,count=1){for(let i=0;i<count;i++)e.tick();}
async function setup(){
  const e=await createEngine({pool:false,host:{privateHost:()=>99}});
  e.runScripts([],'https://parent.example/index.html');
  e.eval(`globalThis.messages=[];globalThis.framesForTest=[];
    globalThis.addFrame=(title,src,sandbox='allow-scripts')=>{
      const frame=document.createElement('iframe');
      frame.setAttribute('title',title);frame.setAttribute('sandbox',sandbox);frame.srcdoc=src;
      document.body.append(frame);framesForTest.push(frame);return frame;
    };
    addEventListener('message',e=>messages.push({data:e.data,origin:e.origin,source:framesForTest.findIndex(f=>f.contentWindow===e.source)}));
    addFrame('first',${JSON.stringify(source)});addFrame('second',${JSON.stringify(source)});
    globalThis.messageTo=(i,value,target='*')=>framesForTest[i].contentWindow.postMessage(value,target);
  `);
  tick(e,3);return e;
}
test('sandboxed srcdoc has independent DOM and data-channel-only cross-realm messaging',async()=>{
 const e=await setup();
 try{
  const frames=e.eval('__stasisFrameIds()');assert.equal(frames.length,2);
  const messages=e.eval('messages');assert.equal(messages.length,2);
  for(const m of messages){assert.equal(m.origin,'null');assert.deepEqual(m.data,{ready:true,opaque:'null',host:'undefined',bridge:'undefined',resolver:'undefined',parentDocument:'undefined',storage:'SecurityError'});}
  assert.deepEqual(messages.map(m=>m.source),[0,1]);
  assert.equal(e.eval('framesForTest[0].contentDocument===null&&framesForTest[0].contentWindow.document===undefined'),true);
  e.eval("messageTo(0,{x:1},'https://parent.example');messageTo(0,{x:2});messageTo(1,{x:3});messageTo(1,{x:4})");tick(e,6);
  assert.deepEqual(e.eval("messages.slice(2).map(m=>[m.source,m.data.counter,m.data.received.x])"),[[0,1,2],[1,1,3],[1,2,4]]);
  assert.equal(e.evalFrame(frames[0].id,"document.querySelector('output').textContent"),'1');
  assert.equal(e.evalFrame(frames[1].id,"document.querySelector('output').textContent"),'2');
  assert.equal(e.eval("typeof __stasisEvalFrame==='undefined'"),true);
  e.eval("globalThis.oldProxy=framesForTest[0].contentWindow;framesForTest[0].remove();oldProxy.postMessage('stale','*')");
  assert.throws(()=>e.evalFrame(frames[0].id,'document.body.textContent'),/frame context is unavailable/);
  e.eval("document.body.append(framesForTest[0]);");tick(e,3);
  assert.equal(e.eval("oldProxy===framesForTest[0].contentWindow"),false);
  assert.notEqual(e.eval("__stasisFrameIds().find(f=>f.title==='first').id"),frames[0].id);
  assert.equal(e.evalFrame(e.eval("__stasisFrameIds().find(f=>f.title==='first').id"),"document.querySelector('output').textContent"),'0');
  e.eval("globalThis.oldSecond=framesForTest[1].contentWindow;framesForTest[1].srcdoc='<p>new document</p>';oldSecond.postMessage('stale','*')");
  assert.throws(()=>e.evalFrame(frames[1].id,'document.body.textContent'),/frame context is unavailable/);
  tick(e,3);assert.equal(e.eval("framesForTest[1].contentWindow!==oldSecond"),true);
  e.eval("addFrame('inert','<script>parent.postMessage(99,\"*\")</script><p>inert</p>','');addFrame('same-origin','<p>x</p>','allow-scripts allow-same-origin');");tick(e,3);
  assert.equal(e.eval("framesForTest[3].contentWindow"),null);
  assert.ok(!e.eval("messages").some(m=>m.data===99));
 }finally{e.dispose();}
});
test('cold restore retains frame realm DOM/listener closures and undelivered messages',async()=>{
 const e=await setup(),dir=mkdtempSync(join(tmpdir(),'stasis-frame-'));
 try{
   const id=e.eval('__stasisFrameIds()[0].id');
   e.eval("globalThis.proxyBefore=framesForTest[0].contentWindow;messageTo(0,{x:7})");tick(e,2);
   assert.equal(e.evalFrame(id,"document.querySelector('output').textContent"),'1');
   e.evalFrame(id,"globalThis.buttonBefore=document.querySelector('button');true");
   e.eval("messageTo(0,{x:8})"); // Freeze with pending inbound message.
   const file=join(dir,'tab.bin');writeFileSync(file,e.snapshotFull());
   const script=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
   const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false,host:{privateHost:()=>99}});
   const id=${id};assert.equal(e.eval('proxyBefore===framesForTest[0].contentWindow'),true);
   assert.equal(e.evalFrame(id,"buttonBefore===document.querySelector('button')"),true);
   assert.equal(e.evalFrame(id,"document.querySelector('output').textContent"),'1');
   for(let i=0;i<4;i++)e.tick();assert.equal(e.evalFrame(id,"document.querySelector('output').textContent"),'2');
   assert.equal(e.eval('messages.at(-1).data.received.x'),8);
   e.evalFrame(id,"document.querySelector('button').click();true");assert.equal(e.evalFrame(id,"document.querySelector('output').textContent"),'3');
   e.eval("messageTo(0,{x:9})");for(let i=0;i<4;i++)e.tick();
   assert.equal(e.evalFrame(id,"document.querySelector('output').textContent"),'4');
   assert.equal(e.eval('messages.at(-1).data.counter'),4);e.dispose();`;
   const child=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:30000});
   assert.equal(child.status,0,child.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});
