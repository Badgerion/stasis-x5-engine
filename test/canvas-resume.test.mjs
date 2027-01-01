import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {inflateSync} from 'node:zlib';
import {createEngine,restoreEngine} from '../src/index.js';

const engine=()=>createEngine({pool:false});
const setup=async(w=32,h=24)=>{
  const e=await engine();
  e.loadNativeDocument('<!doctype html><canvas id=c width='+w+' height='+h+'></canvas>');
  e.eval("globalThis.c=document.getElementById('c');globalThis.ctx=c.getContext('2d');globalThis.pixel=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data)");
  return e;
};

test('canvas identity, RGBA compositing, intrinsic geometry, image data and dimension reset',async()=>{
  const e=await setup(16,12);
  try{
    assert.deepEqual(e.eval("[c instanceof HTMLCanvasElement,ctx instanceof CanvasRenderingContext2D,ctx===c.getContext('2d'),c.getContext('webgl2')===null,c.getBoundingClientRect().width,c.getBoundingClientRect().height]"),[true,true,true,true,16,12]);
    assert.deepEqual(e.eval('pixel(0,0)'),[0,0,0,0]);
    e.eval("ctx.fillStyle='#ff0000';ctx.fillRect(0,0,8,8);ctx.globalAlpha=.5;ctx.fillStyle='blue';ctx.fillRect(0,0,4,4);ctx.globalAlpha=1");
    const p=e.eval('pixel(1,1)');assert.equal(p[3],255);assert.ok(p[0]===127||p[0]===128);assert.ok(p[2]===127||p[2]===128);
    assert.deepEqual(e.eval('pixel(6,6)'),[255,0,0,255]);
    e.eval('ctx.clearRect(0,0,2,2)');
    assert.deepEqual(e.eval('pixel(0,0)'),[0,0,0,0]);
    e.eval("ctx.save();ctx.translate(6,6);ctx.beginPath();ctx.rect(0,0,1,1);ctx.clip();globalThis.im=new ImageData(new Uint8ClampedArray([20,40,60,80, 100,120,140,160]),2,1);ctx.globalAlpha=0;ctx.putImageData(im,0,0);ctx.restore()");
    assert.deepEqual(e.eval('pixel(0,0)'),[20,40,60,80]); // putImageData ignores transform/clip/alpha.
    assert.deepEqual(e.eval('Array.from(ctx.getImageData(-1,-1,1,1).data)'),[0,0,0,0]);
    assert.throws(()=>e.eval('ctx.getImageData(0,0,0,1)'),/IndexSizeError/);
    e.eval("globalThis.old=ctx;c.width=16");
    assert.deepEqual(e.eval("[c.getContext('2d')===old,ctx.fillStyle,ctx.globalAlpha,pixel(5,5)]"),[true,'#000000',1,[0,0,0,0]]);
    e.eval('c.width=21;c.height=13');
    assert.deepEqual(e.eval('[c.getBoundingClientRect().width,c.getBoundingClientRect().height]'),[21,13]);
    assert.throws(()=>e.eval('c.width=5000'),/QuotaExceededError/);
    assert.equal(e.eval('c.width'),21);
    assert.deepEqual(e.eval("(()=>{const o=new OffscreenCanvas(4,4),q=o.getContext('2d',{alpha:false});q.clearRect(0,0,4,4);return Array.from(q.getImageData(0,0,1,1).data)})()"),[0,0,0,255]);
  }finally{e.dispose()}
});

test('raster paths, evenodd holes, strokes, clipping, transforms, gradient and image drawing',async()=>{
  const e=await setup(40,40);
  try{
    e.eval("ctx.fillStyle='lime';ctx.beginPath();ctx.rect(2,2,20,20);ctx.rect(6,6,8,8);ctx.fill('evenodd')");
    assert.deepEqual(e.eval('pixel(3,3)'),[0,255,0,255]);assert.deepEqual(e.eval('pixel(8,8)'),[0,0,0,0]);
    assert.deepEqual(e.eval("[ctx.isPointInPath(8,8,'evenodd'),ctx.isPointInPath(3,3,'evenodd')]"),[false,true]);
    e.eval("ctx.save();ctx.translate(20,20);ctx.beginPath();ctx.arc(0,0,5,0,Math.PI*2);ctx.clip();ctx.fillStyle='red';ctx.fillRect(-5,-5,10,10);ctx.restore()");
    assert.deepEqual(e.eval('pixel(20,20)'),[255,0,0,255]);assert.deepEqual(e.eval('pixel(24,24)'),[0,0,0,0]);
    e.eval("ctx.strokeStyle='blue';ctx.lineWidth=4;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(26,6);ctx.lineTo(34,6);ctx.stroke()");
    assert.deepEqual(e.eval('pixel(27,6)'),[0,0,255,255]);assert.deepEqual(e.eval('pixel(34,6)'),[0,0,255,255]);
    assert.equal(e.eval('ctx.isPointInStroke(27,6)'),true);
    e.eval("globalThis.g=ctx.createLinearGradient(0,32,8,32);g.addColorStop(0,'black');g.addColorStop(1,'white');ctx.fillStyle=g;ctx.fillRect(0,32,8,4)");
    const gr=e.eval('[pixel(0,33)[0],pixel(7,33)[0]]');assert.ok(gr[0]<40&&gr[1]>215);
    e.eval("globalThis.src=new OffscreenCanvas(2,1);const s=src.getContext('2d');s.fillStyle='red';s.fillRect(0,0,1,1);s.fillStyle='blue';s.fillRect(1,0,1,1);ctx.imageSmoothingEnabled=false;ctx.drawImage(src,12,30,8,4)");
    assert.deepEqual(e.eval('pixel(12,30)'),[255,0,0,255]);assert.deepEqual(e.eval('pixel(19,33)'),[0,0,255,255]);
    e.eval("ctx.fillStyle='black';ctx.font='16px sans-serif';ctx.fillText('A',27,38)");
    assert.ok(e.eval("Array.from(ctx.getImageData(26,24,12,14).data).some((v,i)=>i%4===3&&v>0)"));
    assert.ok(e.eval("ctx.measureText('abc').width>ctx.measureText('a').width"));
    const p=e.eval("(()=>{let q=new Path2D('M 1 1 L 4 1 L 4 4 Z');return ctx.isPointInPath(q,3,2)})()");assert.equal(p,true);
  }finally{e.dispose()}
});

test('PNG export contains verifiable RGBA rows and not a mock signature',async()=>{
  const e=await setup(3,2);
  try{
    e.eval("ctx.fillStyle='#ff0000';ctx.fillRect(0,0,1,1);ctx.fillStyle='blue';ctx.fillRect(2,1,1,1)");
    const url=e.eval('c.toDataURL()');assert.match(url,/^data:image\/png;base64,/);
    const b=Buffer.from(url.split(',')[1],'base64');
    assert.deepEqual([...b.subarray(0,8)],[137,80,78,71,13,10,26,10]);
    const crc=(buf)=>{let v=0xffffffff;for(const x of buf){v^=x;for(let i=0;i<8;i++)v=v&1?0xedb88320^(v>>>1):v>>>1;}return (v^0xffffffff)>>>0;};
    let offset=8,idat=[],size;
    while(offset<b.length){const n=b.readUInt32BE(offset),kind=b.toString('ascii',offset+4,offset+8),payload=b.subarray(offset+8,offset+8+n);
      assert.equal(b.readUInt32BE(offset+8+n),crc(b.subarray(offset+4,offset+8+n)));if(kind==='IHDR'){size=[payload.readUInt32BE(),payload.readUInt32BE(4),payload[8],payload[9]];}if(kind==='IDAT')idat.push(payload);offset+=12+n;}
    assert.deepEqual(size,[3,2,8,6]);
    assert.deepEqual([...inflateSync(Buffer.concat(idat))],[
      0,255,0,0,255,0,0,0,0,0,0,0,0,
      0,0,0,0,0,0,0,0,0,0,0,255,255,
    ]);
  }finally{e.dispose()}
});

test('canvas pixel heap, context identity, path, clipping and closures survive fresh OS process',async()=>{
  const e=await setup(12,12);const dir=mkdtempSync(join(tmpdir(),'stasis-canvas-'));const file=join(dir,'canvas.bin');
  try{
    e.eval("globalThis.oldCtx=ctx;ctx.fillStyle='red';ctx.fillRect(0,0,12,12);ctx.save();ctx.translate(2,3);ctx.beginPath();ctx.rect(0,0,4,4);ctx.clip();ctx.fillStyle='blue';globalThis.resume=()=>ctx.fillRect(-10,-10,30,30)");
    writeFileSync(file,e.snapshotFull());e.dispose();
    const module=new URL('../src/index.js',import.meta.url).href;
    const code=`import fs from 'node:fs';import {restoreEngine} from ${JSON.stringify(module)};let r=await restoreEngine(fs.readFileSync(process.argv[1]),{pool:false});
      let before=r.eval("[ctx===c.getContext('2d'),ctx===oldCtx,pixel(0,0),ctx.fillStyle,ctx.getTransform().e,ctx.isPointInPath(3,4)]");
      r.eval('resume()');let after=r.eval('[pixel(3,4),pixel(0,0),pixel(8,8)]');
      r.eval("ctx.restore();ctx.fillStyle='lime';ctx.fillRect(0,0,1,1)");console.log(JSON.stringify({pid:process.pid,before,after,final:r.eval('pixel(0,0)')}));r.dispose();`;
    const child=spawnSync(process.execPath,['--input-type=module','-e',code,file],{encoding:'utf8',timeout:15000});
    assert.equal(child.status,0,child.stderr||child.stdout);
    const out=JSON.parse(child.stdout);assert.notEqual(out.pid,process.pid);
    assert.deepEqual(out.before,[true,true,[255,0,0,255],'#0000ff',2,true]);
    assert.deepEqual(out.after,[[0,0,255,255],[255,0,0,255],[255,0,0,255]]);
    assert.deepEqual(out.final,[0,255,0,255]);
  }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('canvas PNG Blob callback remains queued across restore when Blob support is installed',async t=>{
  const e=await setup(2,2);
  if(e.eval('typeof Blob')!=='function'){e.dispose();t.skip('Blob asset not installed in this engine build');return;}
  try{
    e.eval("ctx.fillStyle='red';ctx.fillRect(0,0,2,2);globalThis.blobResult=null;globalThis.blobCalls=0;c.toBlob(b=>{blobCalls++;b.arrayBuffer().then(buf=>blobResult={type:b.type,bytes:Array.from(new Uint8Array(buf).slice(0,8))})})");
    assert.equal(e.eval('blobCalls'),0);
    const snap=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snap,{pool:false});
    try{
      r.tick();
      assert.equal(r.eval('blobCalls'),1);
      assert.deepEqual(r.eval('blobResult'),{type:'image/png',bytes:[137,80,78,71,13,10,26,10]});
      r.tick();assert.equal(r.eval('blobCalls'),1);
    }finally{r.dispose()}
  }finally{e.dispose()}
});
