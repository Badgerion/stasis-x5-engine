import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine,decodeCapturedPng,createCapturedPngStore} from '../src/index.js';
const url='https://images.example/tile.png';
function chunk(name,data) {
  data=Buffer.from(data);const body=Buffer.concat([Buffer.from(name),data]),len=Buffer.alloc(4),crc=Buffer.alloc(4);
  let n=0xffffffff;for(const b of body){n^=b;for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);}
  crc.writeUInt32BE((n^0xffffffff)>>>0);len.writeUInt32BE(data.length);
  return Buffer.concat([len,body,crc]);
}
function png(width=2,height=2) {
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=3;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('PLTE',[255,0,0,0,255,0,0,0,255,255,255,255]),chunk('tRNS',[255,255,255,128]),chunk('IDAT',deflateSync(Buffer.from([0,0,1,0,2,3]))),chunk('IEND',[])]);
}
const expected=[255,0,0,255,0,255,0,255,0,0,255,255,255,255,255,128];
test('captured indexed PNG decodes actual pixels and bounded host-only compositing clips/scales',()=>{
  const bytes=png();assert.deepEqual([...decodeCapturedPng(bytes).pixels],expected);
  const store=createCapturedPngStore();const meta=store.add(url,bytes);
  assert.equal(meta.width,2);assert.deepEqual(store.host.__stasisResolveCapturedImage(url),{url,width:2,height:2});
  assert.equal(store.host.__stasisResolveCapturedImage(url+'?other'),null);
  assert.throws(()=>store.add('http://images.example/tile.png',bytes));
  const view=store.paintLayer({x:1,y:0,width:2,height:2},[{url,x:0,y:0,width:2,height:2}]);
  assert.equal(view.paintedPixels,2);assert.deepEqual([...view.pixels],[0,255,0,255,0,0,0,0,255,255,255,128,0,0,0,0]);
  const corrupted=Buffer.from(bytes);corrupted[40]^=1;
  assert.throws(()=>decodeCapturedPng(corrupted));assert.throws(()=>decodeCapturedPng(bytes.subarray(0,-1)));assert.throws(()=>decodeCapturedPng(png(4096,4096)));
});
test('actual guest image metadata/load is deferred, exact-capture only, and survives a fresh process',async()=>{
  const store=createCapturedPngStore(), bytes=png();store.add(url,bytes);
  const e=await createEngine({pool:false,host:store.host});
  const dir=mkdtempSync(join(tmpdir(),'stasis-raster-'));
  try{
    e.runScripts([],'https://page.example/');
    e.eval(`globalThis.loads=[];globalThis.img=document.createElement('img');img.onload=()=>loads.push(img.currentSrc);img.src=${JSON.stringify(url)};document.body.append(img);globalThis.absent=document.createElement('img');absent.src='https://images.example/missing.png';document.body.append(absent)`);
    assert.deepEqual(e.eval('[img.complete,img.naturalWidth,typeof __stasisResolveCapturedImage]'),[false,0,'undefined']);
    e.tick();e.tick();
    assert.deepEqual(e.eval('[img.complete,img.naturalWidth,img.naturalHeight,loads,absent.complete]'),[true,2,2,[url],false]);
    e.eval(`globalThis.pending=document.createElement('img');pending.onload=()=>loads.push('pending');pending.src=${JSON.stringify(url)};document.body.append(pending);globalThis.stale=document.createElement('img');stale.onload=()=>loads.push('stale');stale.src=img.src;stale.src='https://images.example/missing.png';document.body.append(stale)`);
    const paintedBefore=[...store.paintLayer({x:0,y:0,width:2,height:2},[{url,x:0,y:0,width:2,height:2}]).pixels];
    assert.deepEqual(paintedBefore,expected);
    const path=join(dir,'snapshot.bin');writeFileSync(path,e.snapshot());writeFileSync(join(dir,'capture.png'),bytes);
    const child=spawnSync(process.execPath,['--input-type=module','-e',`
      import {readFileSync} from 'node:fs';import {restoreEngine,createCapturedPngStore} from './src/index.js';
      const store=createCapturedPngStore();store.add(${JSON.stringify(url)},readFileSync(${JSON.stringify(join(dir,'capture.png'))}));
      const e=await restoreEngine(readFileSync(${JSON.stringify(path)}),{host:store.host,pool:false});
      const pre=e.eval('[img===document.querySelector("img"),img.complete,img.naturalWidth,pending.complete,loads]');
      e.tick();e.tick();const url=${JSON.stringify(url)};console.log(JSON.stringify([pre,e.eval('[pending.complete,pending.naturalWidth,loads,absent.complete,stale.complete]'),[...store.paintLayer({x:0,y:0,width:2,height:2},[{url,x:0,y:0,width:2,height:2}]).pixels]]));e.dispose();
    `],{cwd:process.cwd(),encoding:'utf8',timeout:60000});
    assert.equal(child.status,0,child.stderr);assert.deepEqual(JSON.parse(child.stdout),[[true,true,2,false,[url]],[true,2,[url,'pending'],false,false],paintedBefore]);
  }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('captured image uses genuine null-namespace src mutation without foreign source authority',async()=>{
  const store=createCapturedPngStore(),bytes=png();store.add(url,bytes);
  const calls=[],host={__stasisResolveCapturedImage:u=>{calls.push(u);return store.host.__stasisResolveCapturedImage(u)}};
  const e=await createEngine({pool:false,host});let r;
  try{
    e.runScripts([],'https://page.example/');
    e.eval(`globalThis.imgNS=document.createElement('img');globalThis.loadedNS=[];
      imgNS.onload=()=>loadedNS.push(imgNS.currentSrc);
      imgNS.setAttributeNS('urn:foreign','src','https://images.example/not-allowed.png');
      document.body.append(imgNS);`);
    e.tick();assert.deepEqual(calls,[]);
    e.eval('imgNS.src='+JSON.stringify(url));e.tick();e.tick();
    assert.deepEqual(calls,[url]);assert.deepEqual(e.eval('[imgNS.complete,imgNS.naturalWidth,loadedNS]'),[true,2,[url]]);
    const snapshot=e.snapshotFull();e.dispose();
    const {restoreEngine}=await import('../src/index.js');r=await restoreEngine(snapshot,{pool:false,host});
    r.eval("imgNS.getAttributeNodeNS('urn:foreign','src').value='https://images.example/foreign-changed.png'");
    r.tick();assert.deepEqual(calls,[url]);assert.equal(r.eval('imgNS.naturalWidth'),2);
    r.eval("imgNS.removeAttributeNS(null,'src')");r.tick();assert.equal(r.eval('imgNS.naturalWidth'),0);
    r.eval('imgNS.setAttributeNS(null,"src",'+JSON.stringify(url)+')');r.tick();r.tick();
    assert.deepEqual(calls,[url,url]);assert.deepEqual(r.eval('[imgNS.complete,imgNS.naturalWidth,loadedNS]'),[true,2,[url,url]]);
  }finally{if(r)r.dispose();else e.dispose();}
});
