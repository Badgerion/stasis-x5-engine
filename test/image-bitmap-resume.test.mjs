import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const svg='<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" fill="none"><g filter="url(#shadow)"><rect x="5" y="5" width="10" height="10" fill="#ff0000" rx="2"/></g><defs><filter id="shadow" x="0" y="0" width="20" height="20" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0" result="alpha"/><feOffset dy="2"/><feGaussianBlur stdDeviation="1"/><feComposite in2="alpha" operator="out"/><feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.5 0" result="shade"/><feBlend mode="normal" in="SourceGraphic" in2="shade"/></filter></defs></svg>';
const uri='data:image/svg+xml,'+encodeURIComponent(svg);
test('inert SVG data image decodes genuine shape and shadow; unsupported active content errors',async()=>{
 const e=await createEngine({pool:false,clock:()=>0});
 try{
  assert.deepEqual(e.eval(`globalThis.img=new Image;globalThis.events=[];globalThis.bmp=null;img.onload=()=>{events.push('load');createImageBitmap(img).then(b=>bmp=b)};img.onerror=()=>events.push('error');img.src=${JSON.stringify(uri)};[img.complete,img.naturalWidth]`),[false,0]);
  e.tick();
  assert.deepEqual(e.eval(`[events,img.complete,img.naturalWidth,img.naturalHeight,bmp instanceof ImageBitmap,bmp.width,bmp.height]`),[['load'],true,20,20,true,20,20]);
  const pixels=e.eval(`(()=>{const c=new OffscreenCanvas(20,20),x=c.getContext('2d');x.drawImage(bmp,0,0);globalThis.read=(a,b)=>Array.from(x.getImageData(a,b,1,1).data);return [read(10,10),read(10,16),read(0,0)]})()`);
  assert.deepEqual(pixels[0],[255,0,0,255]);assert.ok(pixels[1][3]>0&&pixels[1][3]<255&&pixels[1].slice(0,3).every(v=>v===0));assert.deepEqual(pixels[2],[0,0,0,0]);
  e.eval(`globalThis.rejected=[];for(const body of ['<script>throw 1</script>','<rect width="1" height="1" fill="url(https://example.com/a)"/>','<g filter="url(#bad)"><rect width="1" height="1"/></g><defs><filter id="bad"><feTurbulence/></filter></defs>']){const bad=new Image;bad.onerror=()=>rejected.push('error');bad.src='data:image/svg+xml,'+encodeURIComponent('<svg width="5" height="5">'+body+'</svg>')}`);
  for(let i=0;i<6;i++)e.tick();assert.deepEqual(e.eval('rejected'),['error','error','error']);
 }finally{e.dispose();}
});

test('ImageBitmap clone, transfer and actual worker pixels survive fresh process',async()=>{
 const e=await createEngine({pool:false,clock:()=>0}),dir=mkdtempSync(join(tmpdir(),'stasis-bitmap-'));
 try{
  const base='https://bitmap.example/app';
  e.runScripts([],base);
  e.registerModules({'https://bitmap.example/render.js':`
   let bitmap,canvas,ctx;
   onmessage=e=>{if(e.data.kind==='init'){bitmap=e.data.bitmap;canvas=e.data.canvas;ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);postMessage({brand:bitmap instanceof ImageBitmap,same:bitmap===e.data.again,w:bitmap.width,h:bitmap.height,pixel:Array.from(ctx.getImageData(10,10,1,1).data)});}
   else {ctx.drawImage(bitmap,20,0);postMessage({identity:ctx===canvas.getContext('2d'),pixel:Array.from(ctx.getImageData(30,10,1,1).data)});}};
  `},base);
  e.eval(`globalThis.img=new Image;globalThis.bmp=null;img.onload=()=>createImageBitmap(img).then(b=>bmp=b);img.src=${JSON.stringify(uri)}`);
  e.tick();
  assert.deepEqual(e.eval(`globalThis.clone=structuredClone(bmp);[bmp.width,clone.width,clone instanceof ImageBitmap]`),[20,20,true]);
  assert.throws(()=>e.eval("structuredClone({b:bmp,f:()=>{}},{transfer:[bmp]})"),/DataCloneError/);
  assert.equal(e.eval('bmp.width'),20);
  e.eval(`globalThis.html=document.createElement('canvas');html.width=40;html.height=20;document.body.append(html);
  globalThis.off=html.transferControlToOffscreen();globalThis.w=new Worker('render.js');globalThis.messages=[];w.onmessage=e=>messages.push(e.data);
  globalThis.copy=new OffscreenCanvas(40,20);globalThis.cx=copy.getContext('2d');
  globalThis.pixel=(x,y)=>{cx.clearRect(0,0,40,20);cx.drawImage(html,0,0);return Array.from(cx.getImageData(x,y,1,1).data)};
  w.postMessage({kind:'init',bitmap:bmp,again:bmp,canvas:off},[bmp,off]);`);
  assert.deepEqual(e.eval('[bmp.width,bmp.height,off.width,clone.width]'),[0,0,0,20]);
  assert.throws(()=>e.eval("cx.drawImage(bmp,0,0)"),/InvalidStateError/);
  const file=join(dir,'queued.bin');writeFileSync(file,e.snapshotFull());
  const child=`
   import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
   let e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false,clock:()=>0});
   for(let i=0;i<14;i++)e.tick();
   assert.deepEqual(e.eval('messages[0]'),{brand:true,same:true,w:20,h:20,pixel:[255,0,0,255]});
   assert.deepEqual(e.eval('pixel(10,10)'),[255,0,0,255]);
   let snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap,{pool:false,clock:()=>0});
   assert.deepEqual(e.eval('pixel(10,10)'),[255,0,0,255]);
   e.eval("w.postMessage({kind:'next'})");for(let i=0;i<14;i++)e.tick();
   assert.deepEqual(e.eval('messages.at(-1)'),{identity:true,pixel:[255,0,0,255]});
   assert.deepEqual(e.eval('[pixel(10,10),pixel(30,10)]'),[[255,0,0,255],[255,0,0,255]]);
   e.dispose();
  `;
  const r=spawnSync(process.execPath,['--input-type=module','-e',child],{encoding:'utf8',timeout:60000});assert.equal(r.status,0,r.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});
