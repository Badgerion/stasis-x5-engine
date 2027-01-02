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
    if(e.source!==parent||parent.window!==parent||parent.self!==parent||parent.frames!==parent||!Object.isFrozen(parent)||typeof parent.window.document!=='undefined'||e.origin!=='https://parent.example')throw Error('bad sender');
    document.querySelector('button').click();
    parent.window.postMessage({counter,received:e.data},e.origin);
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
  assert.equal(e.eval('framesForTest[0].contentDocument===null&&framesForTest[0].contentWindow.document===undefined&&framesForTest[0].contentWindow.window===framesForTest[0].contentWindow&&framesForTest[0].contentWindow.self===framesForTest[0].contentWindow&&framesForTest[0].contentWindow.frames===framesForTest[0].contentWindow'),true);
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

test('explicit generated srcdoc module capture uses inherited base and opaque messaging realm across restore',async()=>{
  const {inlineFrameCaptureHostEntry}=await import('../src/index.js');
  const parentUrl='https://parent.example/index.html',moduleUrl='https://cdn.example/vue.js';
  const host=inlineFrameCaptureHostEntry(parentUrl,{allowScripts:true,allowSameOriginAsIsolated:true,
    resources:{[moduleUrl]:'/*'+ 'x'.repeat(550000)+'*/ export const value=17;'}});
  const e=await createEngine({pool:false,host}),dir=mkdtempSync(join(tmpdir(),'stasis-inline-module-'));
  try{
    e.runScripts([],parentUrl);
    const html='<script type="importmap">{"imports":{"example":"'+moduleUrl+'"}}</script>'+
      '<button>0</button><script>addEventListener("message",e=>{const s=document.createElement("script");s.type="module";s.textContent=e.data;document.head.appendChild(s)});parent.postMessage({ready:true,origin,href:location.href,base:document.baseURI,parentDOM:typeof parent.document},"*")</script>';
    e.eval(`globalThis.messages=[];globalThis.f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts allow-same-origin');f.srcdoc=${JSON.stringify(html)};
      document.body.append(f);globalThis.proxy=f.contentWindow;
      addEventListener('message',e=>{if(e.source===proxy)messages.push({data:e.data,origin:e.origin})})`);
    assert.equal(e.eval('proxy!==null&&proxy===f.contentWindow'),true);
    assert.equal(e.eval('typeof __stasisResolveInlineFrameResources'),'undefined');
    tick(e,4);
    assert.deepEqual(e.eval('messages'),[{data:{ready:true,origin:'null',href:'about:srcdoc',base:parentUrl,parentDOM:'undefined'},origin:'null'}]);
    const id=e.eval('__stasisFrameIds()[0].id');
    assert.equal(e.evalFrame(id,'typeof __stasisResolveInlineFrameResources'),'undefined');
    assert.equal(e.evalFrame(id,"(()=>{try{localStorage;return false}catch(e){return e.name}})()"),'SecurityError');
    // Native module parse, import map resolution, and a true dynamic
    // script insertion in the captured child remain pending at freeze.
    e.eval(`proxy.postMessage("import {value} from 'example';document.querySelector('button').textContent=String(value);document.querySelector('button').onclick=()=>{document.querySelector('button').textContent=String(Number(document.querySelector('button').textContent)+1)};parent.postMessage('module executed','*')",'*')`);
    const file=join(dir,'tab.bin');writeFileSync(file,e.snapshotFull());
    const script=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine,inlineFrameCaptureHostEntry} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
      const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false,host:inlineFrameCaptureHostEntry('https://other.example/',{})});
      assert.equal(e.eval('proxy===f.contentWindow'),true);
      for(let i=0;i<10;i++)e.tick();
      assert.equal(e.evalFrame(${id},"document.querySelector('button').textContent"),'17');
      assert.ok(e.eval('messages.some(m=>m.data==="module executed")'));
      e.evalFrame(${id},"document.querySelector('button').click()");
      assert.equal(e.evalFrame(${id},"document.querySelector('button').textContent"),'18');
      e.dispose();`;
    const child=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:30000});
    assert.equal(child.status,0,child.stderr);
  }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('explicit isolated srcdoc root-class facade writes real child DOM without reads or forged control',async()=>{
 const {inlineFrameCaptureHostEntry}=await import('../src/index.js');
 const parentUrl='https://parent.example/index.html';
 const host=inlineFrameCaptureHostEntry(parentUrl,{allowScripts:true,allowSameOriginAsIsolated:true,allowParentRootClass:true});
 const e=await createEngine({pool:false,host}),dir=mkdtempSync(join(tmpdir(),'stasis-inline-theme-'));
 try{
   e.runScripts([],parentUrl);
   const html='<html class="initial"><body><script>addEventListener("message",e=>parent.postMessage(e.data,"*"))</script></body></html>';
   e.eval(`globalThis.messages=[];globalThis.f=document.createElement("iframe");f.setAttribute("sandbox","allow-scripts allow-same-origin");f.srcdoc=${JSON.stringify(html)};document.body.append(f);
     globalThis.rootFacade=f.contentDocument.documentElement;globalThis.proxy=f.contentWindow;
     addEventListener("message",e=>{if(e.source===proxy)messages.push(e.data)})`);
   assert.deepEqual(e.eval('[typeof rootFacade.className,typeof rootFacade.children,typeof f.contentDocument.body,typeof f.contentDocument.querySelector]'),
     ['undefined','undefined','undefined','undefined']);
   tick(e,4);
   const id=e.eval('__stasisFrameIds()[0].id');
   assert.equal(e.evalFrame(id,'document.documentElement.className'),'initial');
   e.eval("rootFacade.className='night';proxy.postMessage({kind:'rootClass',value:'forged'},'*')");
   tick(e,6);
   assert.equal(e.evalFrame(id,'document.documentElement.className'),'night');
   assert.deepEqual(e.eval('messages'),[{kind:'rootClass',value:'forged'}]);
   assert.throws(()=>e.eval("rootFacade.className='x'.repeat(4097)"),/Frame root class exceeds limit/);
   e.eval("rootFacade.className='day'");
   const file=join(dir,'tab.bin');writeFileSync(file,e.snapshotFull());
   const script=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine,inlineFrameCaptureHostEntry} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
     const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false,host:inlineFrameCaptureHostEntry("https://other.example/",{})});
     assert.equal(e.eval('rootFacade===f.contentDocument.documentElement'),true);
     assert.equal(e.evalFrame(${id},'document.documentElement.className'),'night');
     for(let i=0;i<4;i++)e.tick();
     assert.equal(e.evalFrame(${id},'document.documentElement.className'),'day');
     e.eval("f.remove();rootFacade.className='stale'");assert.equal(e.eval('f.contentDocument'),null);
     e.dispose();`;
   const child=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:30000});
   assert.equal(child.status,0,child.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true})}
});
