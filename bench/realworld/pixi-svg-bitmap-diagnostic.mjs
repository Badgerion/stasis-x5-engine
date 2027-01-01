// Extract original public SVG resources from the locally captured deployed
// Pixi bundle. No resource is rewritten or committed.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createEngine} from '../../src/index.js';
const dir=path.resolve('realworld-results/play2048'),files=fs.readdirSync(dir).filter(x=>/^[0-9a-f]{64}$/.test(x));
const file=files.find(f=>fs.readFileSync(path.join(dir,f),'utf8').includes('getImageBitmapForSVGResource')&&fs.readFileSync(path.join(dir,f),'utf8').includes('data:image/svg+xml'));
assert.ok(file,'Original Pixi resource bundle not captured');
const source=fs.readFileSync(path.join(dir,file),'utf8'),resources=source.match(/data:image\/svg\+xml[^"'\x60]+/g)||[];
assert.ok(resources.length,'No original SVG resources');
const indices=process.argv.slice(2).map(Number),selected=indices.length?indices:resources.map((_,i)=>i);
const e=await createEngine({clock:()=>0,pool:false});
try{
 for(const i of selected){
  const uri=resources[i];assert.ok(uri);
  const start=performance.now();
  try{
   // The app's original public Image → onload → createImageBitmap
   // lifecycle, preserving the URI exactly. No replacement image.
   e.eval(`globalThis.img=new Image;globalThis.result=null;img.onload=()=>createImageBitmap(img).then(bitmap=>{globalThis.bitmap=bitmap;const c=new OffscreenCanvas(bitmap.width,bitmap.height),ctx=c.getContext('2d');ctx.drawImage(bitmap,0,0);const d=ctx.getImageData(0,0,c.width,c.height).data;let hash=2166136261,painted=0,partial=0;for(let i=0;i<d.length;i++){hash=Math.imul(hash^d[i],16777619);if(i%4===3){if(d[i])painted++;if(d[i]&&d[i]<255)partial++;}}result={width:c.width,height:c.height,painted,partial,hash:hash>>>0,center:Array.from(ctx.getImageData(Math.floor(c.width/2),Math.floor(c.height/2),1,1).data)}},error=>result={error:String(error)});img.onerror=()=>result={error:'image load error'};img.src=${JSON.stringify(uri)}`);
   for(let tick=0;tick<4&&!e.eval('result!==null');tick++)e.tick();
   const result=e.eval('result');
   console.log(JSON.stringify({index:i,sourceHash:createHash('sha256').update(uri).digest('hex'),ms:Math.round(performance.now()-start),result}));
  }catch(error){console.log(JSON.stringify({index:i,error:String(error)}));}
 }
}finally{e.dispose();}
