import fs from 'node:fs';import path from 'node:path';import {createEngine} from '../../src/index.js';import assert from 'node:assert/strict';
const dir=path.resolve('realworld-results/play2048'),files=fs.readdirSync(dir).filter(x=>/^[0-9a-f]{64}$/.test(x));
const file=files.find(f=>{const s=fs.readFileSync(path.join(dir,f),'utf8');return s.includes('getImageBitmapForSVGResource')&&s.includes('data:image/svg+xml')});
assert.ok(file);const uris=fs.readFileSync(path.join(dir,file),'utf8').match(/data:image\/svg\+xml[^"'\x60]+/g);
const e=await createEngine({pool:false,clock:()=>Date.now()});
try{
 for(const i of process.argv.slice(2).map(Number)){
  e.eval(`globalThis.img=new Image;globalThis.loaded=false;globalThis.failed=false;img.onload=()=>loaded=true;img.onerror=()=>failed=true;img.src=${JSON.stringify(uris[i])}`);
  const a=performance.now();e.tick();const decode=performance.now()-a;
  assert.equal(e.eval('loaded&&!failed'),true);
  const b=performance.now();e.eval('createImageBitmap(img).then(x=>globalThis.bitmap=x)');const bitmap=performance.now()-b;
  const c=performance.now();e.eval('globalThis.c=new OffscreenCanvas(bitmap.width,bitmap.height);globalThis.ctx=c.getContext("2d");ctx.drawImage(bitmap,0,0)');const draw=performance.now()-c;
  const d=performance.now();const proof=e.eval(`(()=>{const d=ctx.getImageData(0,0,c.width,c.height).data;let hash=2166136261,painted=0;for(let i=0;i<d.length;i++){hash=Math.imul(hash^d[i],16777619);if(i%4===3&&d[i])painted++}return {hash:hash>>>0,painted}})()`);const hash=performance.now()-d;
  console.log(JSON.stringify({i,decode,bitmap,draw,hash,proof}));
 }
}finally{e.dispose()}
