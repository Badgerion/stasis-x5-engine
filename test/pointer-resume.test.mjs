import test from 'node:test';import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';
test('pointer capture redirects subsequent actions and survives snapshot',async()=>{
 const e=await createEngine({pool:false});try{
  e.loadNativeDocument('<style>body{margin:0}#a{width:50px;height:40px}</style><div id=a>start</div><div id=b>target</div>',{viewport:{width:800,height:500}});
  const s=e.eval(`globalThis.a=document.getElementById('a');globalThis.b=document.getElementById('b');globalThis.events=[];
  a.onpointerdown=event=>{a.setPointerCapture(event.pointerId);events.push(['down',event instanceof PointerEvent,event.clientX])};
  a.addEventListener('gotpointercapture',event=>events.push(['got',event.pointerId]));
  a.onpointermove=event=>events.push(['move',event.target===a,event.clientX,event.offsetX]);
  a.onpointerup=event=>events.push(['up',event.target===a]);
  a.addEventListener('lostpointercapture',event=>events.push(['lost',event.pointerId]));
  b.onpointermove=()=>events.push(['other']);
  __stasisDispatchPointer(a,'pointerdown',{pointerId:4,clientX:10,clientY:5});[a.hasPointerCapture(4),events]`);
  assert.deepEqual(s,[true,[['down',true,10]]]);
  let snap=e.snapshotFull();e.dispose();
  const r=await restoreEngine(snap,{pool:false});try{
   assert.equal(r.eval('a.hasPointerCapture(4)'),true);
   r.eval("__stasisDispatchPointer(b,'pointermove',{pointerId:4,clientX:70,clientY:40});__stasisDispatchPointer(b,'pointerup',{pointerId:4,clientX:70,clientY:40});__stasisDispatchPointer(b,'pointermove',{pointerId:4});");
   assert.deepEqual(r.eval('events'),[['down',true,10],['got',4],['move',true,70,70],['up',true],['lost',4],['other']]);
   assert.equal(r.eval('a.hasPointerCapture(4)'),false);
   assert.deepEqual(r.eval('[screen.width,screen.height,screen.orientation.type]'),[800,500,'landscape-primary']);
   r.eval('__stasisSetViewport(300,600)');
   assert.deepEqual(r.eval('[screen.width,screen.height,screen.orientation.type]'),[300,600,'portrait-primary']);
  }finally{r.dispose()}
 }finally{e.dispose()}
});
