import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine} from '../src/index.js';

test('integral 1:1 source-over copy fast path equals clipped general raster for arbitrary RGBA and crop',async()=>{
 const e=await createEngine({pool:false});
 try{
  const result=e.eval(`(()=>{
    const rgba=new Uint8ClampedArray([255,2,8,255,11,205,90,127,255,8,9,0,78,1,2,1,
      7,99,81,200,2,4,200,0,88,31,90,254,13,22,33,42,
      13,17,19,64,17,19,20,0,90,110,130,255,1,250,5,128]);
    const source=new OffscreenCanvas(4,3),sc=source.getContext('2d');sc.putImageData(new ImageData(rgba,4,3),0,0);
    const all=[];for(const alpha of [true,false])for(const smooth of [true,false])for(const args of [[0,0],[-1,1],[1,0,3,3,0,0,3,3]]){
      const outputs=[];for(const slow of [false,true]){
        const c=new OffscreenCanvas(5,4),x=c.getContext('2d',{alpha});const dest=new Uint8ClampedArray(80);
        for(let i=0;i<80;i++)dest[i]=(i*23+15)%256;
        // Include nonblack transparent pixels supplied by putImageData.
        dest[3]=0;dest[7]=0;x.putImageData(new ImageData(dest,5,4),0,0);x.imageSmoothingEnabled=smooth;
        if(slow){x.beginPath();x.rect(0,0,5,4);x.clip();}
        x.drawImage(source,...args);outputs.push(Array.from(x.getImageData(0,0,5,4).data));
      }all.push(JSON.stringify(outputs[0])===JSON.stringify(outputs[1]));
    }
    // Same canvas overlapping copy must use a pre-draw source snapshot.
    const same=[];for(const slow of [false,true]){const c=new OffscreenCanvas(4,3),x=c.getContext('2d');x.putImageData(new ImageData(rgba.slice(),4,3),0,0);if(slow){x.beginPath();x.rect(0,0,4,3);x.clip()}x.drawImage(c,1,0);same.push(Array.from(x.getImageData(0,0,4,3).data));}
    return {all,self:JSON.stringify(same[0])===JSON.stringify(same[1])};
  })()`);
  assert.ok(result.all.every(Boolean));assert.equal(result.self,true);
 }finally{e.dispose();}
});

test('constant scanline gradient preserves clamped-byte rounding and per-row color',async()=>{
 const e=await createEngine({pool:false});
 try{
  assert.deepEqual(e.eval(`(()=>{const c=new OffscreenCanvas(3,4),x=c.getContext('2d');const g=x.createLinearGradient(0,0,0,4);g.addColorStop(0,'#000000');g.addColorStop(1,'#ffffff');x.fillStyle=g;x.fillRect(0,0,3,4);const d=x.getImageData(0,0,3,4).data;return Array.from({length:4},(_,y)=>[d[y*12],d[y*12+4],d[y*12+8],d[y*12+3]]);})()`),[[32,32,32,255],[96,96,96,255],[159,159,159,255],[223,223,223,255]]);
 }finally{e.dispose();}
});
