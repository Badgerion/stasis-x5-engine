import { createHash } from 'node:crypto';
const MAX=1024*1024;
const sha=b=>createHash('sha256').update(b).digest('hex');
function bytes(value){if(!(value instanceof Uint8Array)||value.byteLength<48||value.byteLength>MAX)throw new RangeError('Captured font byte bounds');return Buffer.from(value);}
/**
 * Verify an explicit trusted offline converter's original-source/instance
 * pair. This establishes byte/weight correspondence to the supplied manifest,
 * not independent provenance or a native WOFF2 decoder.
 */
export function verifyNormalizedFontCapture({source,normalized,manifest}) {
  const raw=bytes(source),font=bytes(normalized);
  if(!manifest||manifest.schema!=='stasis-normalized-woff2-v1')throw new TypeError('Unsupported captured font manifest');
  const url=new URL(manifest.url);
  if(url.href!==manifest.url||url.protocol!=='https:'||url.username||url.password||url.hash)throw new TypeError('Exact HTTPS source required');
  const weight=manifest.weight;
  if(!Number.isSafeInteger(weight)||weight<100||weight>900||weight%100)throw new TypeError('Unsupported instance weight');
  if(raw.toString('ascii',0,4)!=='wOF2'||raw.readUInt32BE(4)!==0x10000||raw.readUInt32BE(8)!==raw.length||raw.readUInt32BE(16)>4*MAX||raw.readUInt16BE(12)>64)throw new TypeError('Invalid original WOFF2 header');
  if(raw.length!==manifest.sourceBytes||font.length!==manifest.normalizedBytes||sha(raw)!==manifest.sourceSha256||sha(font)!==manifest.normalizedSha256)throw new Error('Captured source or normalized instance hash mismatch');
  if(font.readUInt32BE(0)!==0x10000)throw new TypeError('Normalized static TrueType required');
  const count=font.readUInt16BE(4);
  if(!count||count>64||12+count*16>font.length)throw new TypeError('Invalid normalized font table directory');
  let foundWeight=null;
  for(let i=0;i<count;i++){
    const a=12+i*16,tag=font.toString('ascii',a,a+4),off=font.readUInt32BE(a+8),len=font.readUInt32BE(a+12);
    if(off+len>font.length)throw new TypeError('Invalid normalized font table bounds');
    if(['fvar','gvar','HVAR','MVAR','CFF ','CFF2'].includes(tag))throw new TypeError('Unresolved variable or unsupported normalized table');
    if(tag==='OS/2'){
      if(len<8||foundWeight!==null)throw new TypeError('Invalid normalized weight table');
      foundWeight=font.readUInt16BE(off+4);
    }
  }
  if(foundWeight!==weight)throw new TypeError('Normalized instance weight mismatch');
  return {url:url.href,weight,sourceSha256:manifest.sourceSha256,normalizedSha256:manifest.normalizedSha256,normalized:Uint8Array.from(font)};
}
/**
 * Explicit trusted embedding operation: request a binary FontFace load from
 * the verified normalized instance. Does not change fetch, bootstrap, or
 * application URL loads. Status is read from the genuine guest FontFace.
 */
export function installNormalizedFontCapture(engine,capture,{family,handle='__stasisNormalizedFont'}={}) {
  if(typeof family!=='string'||!family.trim()||family.length>128||typeof handle!=='string'||!/^[$_a-zA-Z][$_a-zA-Z0-9]{0,79}$/.test(handle))throw new TypeError('Valid explicit family/handle required');
  const v=verifyNormalizedFontCapture(capture);
  const b64=Buffer.from(v.normalized).toString('base64');
  engine.eval(`(()=>{const k=${JSON.stringify(handle)};if(Object.hasOwn(globalThis,k))throw new TypeError('Normalized font handle already exists');const raw=atob(${JSON.stringify(b64)}),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));const face=new FontFace(${JSON.stringify(family)},bytes,{weight:${JSON.stringify(String(v.weight))}});globalThis[k]=face;document.fonts.add(face);face.load().catch(()=>{});return face.status})()`);
  return {url:v.url,weight:v.weight,sourceSha256:v.sourceSha256,normalizedSha256:v.normalizedSha256,handle};
}
