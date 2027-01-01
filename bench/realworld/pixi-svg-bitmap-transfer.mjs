// Actual captured original SVG resource → guest raster → transferred
// ImageBitmap → dedicated test worker → real placeholder pixels.
// The worker here is intentionally a focused test renderer, not Pixi.
import fs from 'node:fs';import path from 'node:path';
import {tmpdir} from 'node:os';import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';import assert from 'node:assert/strict';
import {createEngine} from '../../src/index.js';
const dir=path.resolve('realworld-results/play2048'),files=fs.readdirSync(dir).filter(x=>/^[0-9a-f]{64}$/.test(x));
const file=files.find(f=>{const s=fs.readFileSync(path.join(dir,f),'utf8');return s.includes('getImageBitmapForSVGResource')&&s.includes('data:image/svg+xml')});
assert.ok(file);
const resource=fs.readFileSync(path.join(dir,file),'utf8').match(/data:image\/svg\+xml[^"'\x60]+/g)[Number(process.argv[2]||4)];
assert.ok(resource);const root=fs.mkdtempSync(path.join(tmpdir(),'actual-svg-transfer-'));
const e=await createEngine({pool:false,clock:()=>0});
const hashCode=`const hash=(ctx,w,h,x=0)=>{let hsh=2166136261,count=0;let data=ctx.getImageData(x,0,w,h).data;for(let i=0;i<data.length;i++){hsh=Math.imul(hsh^data[i],16777619);if(i%4===3&&data[i])count++}return {hash:hsh>>>0,painted:count}};`;
try{
 const base='https://play2048.co/';
 e.runScripts([],base);
 e.registerModules({[base+'__stasis_bitmap_diagnostic__.js']:`
   ${hashCode}
   let bitmap,canvas,ctx;
   onmessage=e=>{if(e.data.kind==='init'){bitmap=e.data.bitmap;canvas=e.data.canvas;ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);postMessage({brand:bitmap instanceof ImageBitmap,identity:bitmap===e.data.alias,proof:hash(ctx,bitmap.width,bitmap.height)});}
   else {ctx.drawImage(bitmap,bitmap.width,0);postMessage({contextIdentity:ctx===canvas.getContext('2d'),proof:hash(ctx,bitmap.width,bitmap.height,bitmap.width)});}};
 `},base);
 e.eval(`globalThis.img=new Image;globalThis.bitmap=null;globalThis.failed=false;img.onerror=()=>failed=true;img.onload=()=>createImageBitmap(img,{resizeWidth:144,resizeHeight:144}).then(b=>bitmap=b);img.src=${JSON.stringify(resource)}`);
 e.tick();assert.equal(e.eval('!failed&&bitmap instanceof ImageBitmap'),true);
 const proof=e.eval(`(()=>{${hashCode}const c=new OffscreenCanvas(bitmap.width,bitmap.height),ctx=c.getContext('2d');ctx.drawImage(bitmap,0,0);return hash(ctx,c.width,c.height)})()`);
 assert.ok(proof.painted>1000);
 e.eval(`globalThis.html=document.createElement('canvas');html.width=288;html.height=144;document.body.append(html);globalThis.off=html.transferControlToOffscreen();
 globalThis.worker=new Worker('__stasis_bitmap_diagnostic__.js');globalThis.responses=[];worker.onmessage=e=>responses.push(e.data);
 globalThis.copy=new OffscreenCanvas(288,144);globalThis.cx=copy.getContext('2d');${hashCode}
 globalThis.read=(x=0)=>{cx.clearRect(0,0,288,144);cx.drawImage(html,0,0);return hash(cx,144,144,x)};
 worker.postMessage({kind:'init',bitmap,alias:bitmap,canvas:off},[bitmap,off]);`);
 assert.deepEqual(e.eval('[bitmap.width,off.width]'),[0,0]);
 const a=path.join(root,'queued.bin'),b=path.join(root,'painted.bin');const bytes=e.snapshotFull();fs.writeFileSync(a,bytes);
 const common=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../../src/index.js',import.meta.url).href)};const proof=${JSON.stringify(proof)};`;
 const first=spawnSync(process.execPath,['--input-type=module','-e',common+`
  const e=await restoreEngine(fs.readFileSync(${JSON.stringify(a)}),{pool:false,clock:()=>0});
  for(let i=0;i<16;i++)e.tick();
  assert.deepEqual(e.eval('responses[0]'),{brand:true,identity:true,proof});
  assert.deepEqual(e.eval('read()'),proof);
  fs.writeFileSync(${JSON.stringify(b)},e.snapshotFull());
  console.log(JSON.stringify({pid:process.pid,proof:e.eval('read()')}));e.dispose();
 `],{encoding:'utf8',timeout:90000});assert.equal(first.status,0,first.stderr);
 const second=spawnSync(process.execPath,['--input-type=module','-e',common+`
  const e=await restoreEngine(fs.readFileSync(${JSON.stringify(b)}),{pool:false,clock:()=>0});
  assert.deepEqual(e.eval('read()'),proof);e.eval("worker.postMessage({kind:'next'})");for(let i=0;i<16;i++)e.tick();
  assert.deepEqual(e.eval('responses.at(-1)'),{contextIdentity:true,proof});assert.deepEqual(e.eval('read(144)'),proof);
  console.log(JSON.stringify({pid:process.pid,left:e.eval('read()'),right:e.eval('read(144)')}));e.dispose();
 `],{encoding:'utf8',timeout:90000});assert.equal(second.status,0,second.stderr);
 const one=JSON.parse(first.stdout),two=JSON.parse(second.stdout);assert.notEqual(one.pid,two.pid);
 console.log(JSON.stringify({result:'ACTUAL_SVG_BITMAP_TRANSFER_PASS',sourceHash:createHash('sha256').update(resource).digest('hex'),proof,queuedBytes:bytes.length,first:one,second:two}));
}finally{e.dispose();fs.rmSync(root,{recursive:true,force:true});}
