import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const MAX_BYTES = 1024 * 1024, MAX_PIXELS = 1024 * 1024;
const crcTable = Uint32Array.from({length:256}, (_,n)=>{
  for(let i=0;i<8;i++) n=(n>>>1)^((n&1)?0xedb88320:0);
  return n>>>0;
});
function crc32(bytes) {
  let n=0xffffffff;
  for(const b of bytes) n=(n>>>8)^crcTable[(n^b)&255];
  return (n^0xffffffff)>>>0;
}
function fail(message) { throw new Error('Captured PNG: '+message); }
function paeth(a,b,c) {
  const p=a+b-c, x=Math.abs(p-a), y=Math.abs(p-b),z=Math.abs(p-c);
  return x<=y && x<=z?a:y<=z?b:c;
}
// Restricted, bounded PNG subset for trusted host-owned captured rasters.
export function decodeCapturedPng(bytes) {
  if(!(bytes instanceof Uint8Array) || bytes.byteLength>MAX_BYTES) fail('input limit');
  const b=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(!b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) fail('signature');
  let width,height,depth,type,channels, palette,transparency, ended=false, seenData=false, dataEnded=false;
  const chunks=[]; let count=0;
  for(let pos=8;pos<b.length;) {
    if(++count>256 || pos+12>b.length) fail('chunk bounds');
    const n=b.readUInt32BE(pos), tag=b.toString('ascii',pos+4,pos+8), end=pos+12+n;
    if(end>b.length || crc32(b.subarray(pos+4,end-4))!==b.readUInt32BE(end-4)) fail('chunk CRC/bounds');
    const d=b.subarray(pos+8,end-4); pos=end;
    if(count===1 && tag!=='IHDR') fail('missing header');
    if(seenData && tag!=='IDAT') dataEnded=true;
    if(tag==='IHDR') {
      if(count!==1 || n!==13) fail('header');
      width=d.readUInt32BE(0);height=d.readUInt32BE(4);depth=d[8];type=d[9];channels=({0:1,2:3,3:1,4:2,6:4})[type];
      if(!width || !height || width*height>MAX_PIXELS || width>2048 || height>2048 || !channels ||
         !([0,3].includes(type)?[1,2,4,8]:[8]).includes(depth) || d[10] || d[11] || d[12]) fail('unsupported format or size');
    } else if(tag==='PLTE') {
      if(seenData || palette || !n || n>768 || n%3 || [0,4].includes(type)) fail('palette');
      palette=d;
    } else if(tag==='tRNS') {
      if(seenData || transparency || (type===3?(!palette || !n || n>palette.length/3):type===0?n!==2:type===2?n!==6:true)) fail('transparency');
      transparency=d;
    } else if(tag==='IDAT') {
      if(dataEnded || (type===3 && !palette)) fail('data order');
      seenData=true;chunks.push(d);
    } else if(tag==='IEND') {
      if(n || !seenData || pos!==b.length) fail('end');
      ended=true;break;
    } else if(!(tag.charCodeAt(0)&32)) fail('unknown critical chunk');
  }
  if(!ended || (type===3 && palette.length/3>2**depth)) fail('incomplete image');
  const stride=Math.ceil(width*channels*depth/8), bpp=Math.max(1,Math.ceil(channels*depth/8)), length=(stride+1)*height;
  const compressed=Buffer.concat(chunks), inflated=inflateSync(compressed,{maxOutputLength:length,info:true});
  const raw=inflated.buffer;
  if(raw.length!==length || inflated.engine.bytesWritten!==compressed.length) fail('data length');
  const pixels=new Uint8Array(width*height*4), rows=new Uint8Array(stride*height);
  for(let y=0;y<height;y++) {
    const filter=raw[y*(stride+1)];
    if(filter>4) fail('filter');
    for(let x=0;x<stride;x++) {
      const i=y*stride+x,a=x>=bpp?rows[i-bpp]:0,c=y&&x>=bpp?rows[i-stride-bpp]:0,b=y?rows[i-stride]:0;
      rows[i]=raw[y*(stride+1)+1+x]+[0,a,b,(a+b)>>1,paeth(a,b,c)][filter];
    }
    for(let x=0;x<width;x++) {
      const i=y*stride+x*channels, out=(y*width+x)*4;
      const sample=depth===8?rows[i]:(rows[y*stride+(x*depth>>3)]>>(8-depth-(x*depth%8)))&((1<<depth)-1);
      let r,g,bl,a=255;
      if(type===3) {
        if(sample*3+2>=palette.length) fail('palette index');
        [r,g,bl]=palette.subarray(sample*3,sample*3+3); a=transparency?.[sample]??255;
      } else if(type===0 || type===4) {
        r=g=bl=sample*255/((1<<depth)-1);
        if(type===4) a=rows[i+1]; else if(transparency?.readUInt16BE(0)===sample) a=0;
      } else {
        r=rows[i];g=rows[i+1];bl=rows[i+2];
        if(type===6) a=rows[i+3];
        else if(transparency && [r,g,bl].every((v,i)=>v===transparency.readUInt16BE(i*2))) a=0;
      }
      pixels.set([r,g,bl,a],out);
    }
  }
  return {width,height,pixels};
}
function exactUrl(raw) {
  if(typeof raw!=='string' || raw.length>4096) throw new TypeError('Captured image URL');
  const u=new URL(raw);
  if(u.protocol!=='https:'||u.username||u.password||u.hash||u.href!==raw) throw new TypeError('Captured image requires exact HTTPS URL');
  return raw;
}
// No network, no guest-readable pixel bytes. Caller supplies already-authorized captures.
export function createCapturedPngStore() {
  const images=new Map();let size=0;
  return {
    add(raw,bytes) {
      const url=exactUrl(raw);
      if(!(bytes instanceof Uint8Array)||bytes.byteLength>MAX_BYTES) fail('input limit');
      const hash=createHash('sha256').update(bytes).digest('hex'), prior=images.get(url);
      if(prior) {if(hash!==prior.hash) fail('source changed');return {url,width:prior.width,height:prior.height,hash};}
      if(images.size>=64) fail('store count limit');
      const image=decodeCapturedPng(bytes);
      if(size+image.pixels.byteLength>32*MAX_BYTES) fail('store size limit');
      images.set(url,{...image,hash});size+=image.pixels.byteLength;
      return {url,width:image.width,height:image.height,hash};
    },
    host: { __stasisResolveCapturedImage(raw) {
      if(typeof raw!=='string'||raw.length>4096) return null;
      const image=images.get(raw);
      return image?{url:raw,width:image.width,height:image.height}:null;
    }},
    paintLayer(viewport,placements) {
      const {x,y,width,height}=viewport;
      if(![x,y,width,height].every(Number.isFinite)||width<=0||height<=0||width>2048||height>2048||Math.ceil(width)*Math.ceil(height)>MAX_PIXELS||
         !Array.isArray(placements)||placements.length>64) throw new RangeError('Captured layer bounds');
      const w=Math.ceil(width),h=Math.ceil(height),pixels=new Uint8Array(w*h*4);
      for(const p of placements) {
        const image=images.get(p.url);if(!image) throw new Error('Missing captured layer source');
        const {x:px,y:py,width:pw,height:ph,opacity=1}=p;
        if(![px,py,pw,ph,opacity].every(Number.isFinite)||pw<=0||ph<=0||opacity<0||opacity>1) throw new RangeError('Captured placement bounds');
        const l=Math.max(0,Math.ceil(px-x-.5)),t=Math.max(0,Math.ceil(py-y-.5));
        const r=Math.min(w,Math.ceil(px+pw-x-.5)),b=Math.min(h,Math.ceil(py+ph-y-.5));
        for(let iy=t;iy<b;iy++) for(let ix=l;ix<r;ix++) {
          const sx=Math.min(image.width-1,Math.floor((ix+.5+x-px)*image.width/pw)),sy=Math.min(image.height-1,Math.floor((iy+.5+y-py)*image.height/ph));
          const s=(sy*image.width+sx)*4,d=(iy*w+ix)*4;
          const sa=image.pixels[s+3]/255*opacity,da=pixels[d+3]/255,oa=sa+da*(1-sa);
          if(!oa) continue;
          for(let c=0;c<3;c++) pixels[d+c]=Math.round((image.pixels[s+c]*sa+pixels[d+c]*da*(1-sa))/oa);
          pixels[d+3]=Math.round(oa*255);
        }
      }
      let paintedPixels=0;for(let i=3;i<pixels.length;i+=4) if(pixels[i]) paintedPixels++;
      return {width:w,height:h,pixels,paintedPixels};
    }
  };
}
