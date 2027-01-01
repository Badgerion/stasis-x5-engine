import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

test('contextless OffscreenCanvas transfer is atomic, exclusive, and realm-local',async()=>{
 const e=await createEngine({pool:false,clock:()=>0});
 try{
  assert.deepEqual(e.eval(`globalThis.c=new OffscreenCanvas(6,4);
   globalThis.moved=structuredClone({a:c,b:c},{transfer:[c]});
   [c.width,c.height,moved.a===moved.b,moved.a instanceof OffscreenCanvas,moved.a instanceof EventTarget,moved.a.width,moved.a.height]`),[0,0,true,true,true,6,4]);
  assert.throws(()=>e.eval("c.getContext('2d')"),/InvalidStateError/);
  assert.throws(()=>e.eval("c.width=3"),/InvalidStateError/);
  assert.throws(()=>e.eval("document.createElement('canvas').getContext('2d').drawImage(c,0,0)"),/InvalidStateError/);
  assert.throws(()=>e.eval("structuredClone(c,{transfer:[c]})"),/InvalidStateError/);
  assert.throws(()=>e.eval("structuredClone(moved.a)"),/DataCloneError/);
  assert.throws(()=>e.eval("structuredClone({a:moved.a,f:()=>{}},{transfer:[moved.a]})"),/DataCloneError/);
  assert.equal(e.eval('moved.a.width'),6);
  assert.throws(()=>e.eval("structuredClone({a:moved.a,get k(){moved.a.getContext('2d');return 1;}},{transfer:[moved.a]})"),/InvalidStateError/);
  assert.equal(e.eval("moved.a.getContext('2d') instanceof OffscreenCanvasRenderingContext2D"),true);
  assert.throws(()=>e.eval("structuredClone(moved.a,{transfer:[moved.a]})"),/InvalidStateError/);
  assert.equal(e.eval("moved.a.getContext('webgl2')===null"),true);
  assert.throws(()=>e.eval("moved.a._context2d=null;structuredClone(moved.a,{transfer:[moved.a]})"),/InvalidStateError/);
  assert.throws(()=>e.eval("const h=document.createElement('canvas');h.getContext('2d');h._context2d=null;h.transferControlToOffscreen()"),/InvalidStateError/);
  e.eval("globalThis.q=new MessageChannel;for(let i=0;i<128;i++)q.port1.postMessage(i);globalThis.keep=document.createElement('canvas').transferControlToOffscreen()");
  assert.throws(()=>e.eval("q.port1.postMessage(keep,[keep])"),/QuotaExceededError/);
  assert.equal(e.eval('keep.width'),300);
  e.eval("q.port2.close();globalThis.keep2=structuredClone(keep,{transfer:[keep]})");
  assert.deepEqual(e.eval('[keep.width,keep2.width]'),[0,300]);
 }finally{e.dispose();}
});

test('actual worker-owned RGBA reaches placeholder and survives queued transfer plus fresh process',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'stasis-offscreen-')),e=await createEngine({pool:false,clock:()=>0});
 try{
  const base='https://canvas.example/app';
  e.runScripts([],base);
  e.registerModules({'https://canvas.example/render.js':`
   let canvas,ctx;
   onmessage=ev=>{
    if(ev.data.kind==='init'){
     canvas=ev.data.canvas;ctx=canvas.getContext('2d');
     ctx.fillStyle='red';ctx.fillRect(0,0,3,3);
     postMessage({stage:'first',same:canvas===ev.data.again,brand:canvas instanceof OffscreenCanvas,ports:ev.ports.length,pixel:Array.from(ctx.getImageData(1,1,1,1).data),gl2:canvas.getContext('webgl2')===null});
    }else if(ev.data.kind==='next'){
     ctx.fillStyle='blue';ctx.fillRect(3,3,2,2);
     postMessage({stage:'second',identity:ctx===canvas.getContext('2d')});
    }else if(ev.data.kind==='resize'){
     canvas.width=8;canvas.height=7;ctx.fillStyle='lime';ctx.fillRect(6,5,2,2);
     postMessage({stage:'resized',identity:ctx===canvas.getContext('2d')});
    }
   };
  `},base);
  e.eval(`globalThis.html=document.createElement('canvas');html.width=6;html.height=6;document.body.append(html);
   globalThis.off=html.transferControlToOffscreen();globalThis.w=new Worker('render.js');globalThis.messages=[];
   w.onmessage=e=>messages.push(e.data);
   globalThis.copy=document.createElement('canvas');copy.width=10;copy.height=10;globalThis.cx=copy.getContext('2d');
   globalThis.pixel=(x,y)=>{cx.clearRect(0,0,10,10);cx.drawImage(html,0,0);return Array.from(cx.getImageData(x,y,1,1).data)};
   w.postMessage({kind:'init',canvas:off,again:off},[off]);`);
  assert.equal(e.eval('off.width'),0);
  assert.throws(()=>e.eval("off.getContext('2d')"),/InvalidStateError/);
  assert.throws(()=>e.eval("html.getContext('2d')"),/InvalidStateError/);
  assert.throws(()=>e.eval("html.transferControlToOffscreen()"),/InvalidStateError/);
  const path=join(dir,'queued.bin');writeFileSync(path,e.snapshotFull());
  const child=`
   import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
   let e=await restoreEngine(fs.readFileSync(${JSON.stringify(path)}),{pool:false,clock:()=>0});
   for(let i=0;i<14;i++)e.tick();
   assert.deepEqual(e.eval('messages[0]'),{stage:'first',same:true,brand:true,ports:0,pixel:[255,0,0,255],gl2:true});
   assert.deepEqual(e.eval('[pixel(1,1),pixel(4,4)]'),[[255,0,0,255],[0,0,0,0]]);
   assert.equal(e.eval('off.width'),0);
   let snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap,{pool:false,clock:()=>0});
   assert.deepEqual(e.eval('pixel(1,1)'),[255,0,0,255]);
   e.eval("w.postMessage({kind:'next'})");for(let i=0;i<12;i++)e.tick();
   assert.deepEqual(e.eval('messages.at(-1)'),{stage:'second',identity:true});
   assert.deepEqual(e.eval('[pixel(1,1),pixel(4,4)]'),[[255,0,0,255],[0,0,255,255]]);
   e.eval("w.postMessage({kind:'resize'})");for(let i=0;i<12;i++)e.tick();
   assert.deepEqual(e.eval('messages.at(-1)'),{stage:'resized',identity:true});
   assert.deepEqual(e.eval('[pixel(1,1),pixel(7,6),html.width,html.height]'),[[0,0,0,0],[0,255,0,255],6,6]);
   e.dispose();
  `;
  const r=spawnSync(process.execPath,['--input-type=module','-e',child],{encoding:'utf8',timeout:60000});assert.equal(r.status,0,r.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});
