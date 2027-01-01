// Explicit embedder navigation capture. No transport is supplied by Stasis.
// All documents/resources returned by this callback must be public,
// anonymously captured, and approved for embedding by the embedder.
const LIMIT=512*1024;
function url(value,fragments=false) {
  if(typeof value!=='string'||!value||Buffer.byteLength(value)>8192||/[\s\x00-\x1f\x7f\\]/.test(value))throw new TypeError('invalid frame URL');
  const u=new URL(value);
  if(u.protocol!=='https:'||!u.hostname||u.username||u.password||(!fragments&&value.includes('#')))throw new TypeError('only approved HTTPS frame URLs without credentials or fragments');
  return u;
}
function resources(value) {
  if(value===undefined)return {};
  if(!value||typeof value!=='object'||Array.isArray(value))throw new TypeError('invalid frame resources');
  const entries=Object.entries(value);
  if(entries.length>128)throw new RangeError('frame resource count exceeded');
  const result=Object.create(null);
  for(const [key,source] of entries){
    const normalized=url(key).href;
    if(typeof source!=='string'||Object.hasOwn(result,normalized))throw new TypeError('invalid or duplicate captured frame resource');
    result[normalized]=source;
  }
  return result;
}
export function frameResolverHostEntry(allowedDocumentUrls,resolver) {
  if(!Array.isArray(allowedDocumentUrls)||allowedDocumentUrls.length>128||typeof resolver!=='function')throw new TypeError('frame capture requires an explicit document URL allowlist and resolver');
  const allowed=new Set(allowedDocumentUrls.map(s=>url(s).href));
  return { __stasisResolveFrameDocument(requested,...extra) {
    if(extra.length)throw new TypeError('invalid frame resolver arguments');
    const u=url(requested,true);u.hash='';
    if(!allowed.has(u.href))return null;
    const value=resolver(u.href);
    if(value==null)return null;
    // Capture must describe the exact successful response; redirects and
    // embedding restrictions are conservatively refused, never overridden.
    if(typeof value!=='object'||url(value.url).href!==u.href||value.status!==200||typeof value.html!=='string'||!Array.isArray(value.headers)||value.headers.length>128)
      throw new TypeError('invalid or redirected frame capture');
    let mime='',headerBytes=0;
    for(const pair of value.headers){
      if(!Array.isArray(pair)||pair.length!==2||pair.some(v=>typeof v!=='string'||/[\x00-\x1f\x7f]/.test(v)))throw new TypeError('invalid frame response headers');
      const [k,v]=pair;if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k))throw new TypeError('invalid frame response header name');headerBytes+=Buffer.byteLength(k)+Buffer.byteLength(v);
      if(headerBytes>65536)throw new RangeError('frame headers exceed limit');
      const key=k.toLowerCase();
      if(key==='content-type'){if(mime)throw new TypeError('duplicate frame content type');mime=v.split(';')[0].trim().toLowerCase();}
      if(key==='x-frame-options'||key==='content-security-policy'||key==='content-disposition')throw new TypeError('frame embedding response policy unsupported');
    }
    if(mime!=='text/html')throw new TypeError('frame capture must be HTML');
    const capture={url:u.href,origin:u.origin,html:value.html,allowScripts:value.allowScripts===true,resources:resources(value.resources),stylesheets:resources(value.stylesheets)};
    if(Buffer.byteLength(JSON.stringify(capture))>LIMIT)throw new RangeError('frame capture exceeds 512 KiB');
    return capture;
  }};
}
