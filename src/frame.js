// Explicit embedder navigation capture. No transport is supplied by Stasis.
// All documents/resources returned by this callback must be public,
// anonymously captured, and approved for embedding by the embedder.
const LIMIT=512*1024, WORKER_LIMIT=16*1024*1024, WORKER_ITEM=8*1024*1024, DATA_LIMIT=8*1024*1024, DATA_ITEM=4*1024*1024;
function url(value,fragments=false) {
  if(typeof value!=='string'||!value||Buffer.byteLength(value)>8192||/[\s\x00-\x1f\x7f\\]/.test(value))throw new TypeError('invalid frame URL');
  const u=new URL(value);
  if(u.protocol!=='https:'||!u.hostname||u.username||u.password||(!fragments&&value.includes('#')))throw new TypeError('only approved HTTPS frame URLs without credentials or fragments');
  return u;
}
function resources(value,max=LIMIT,worker=false) {
  if(value===undefined)return {};
  if(!value||typeof value!=='object'||Array.isArray(value))throw new TypeError('invalid frame resources');
  const entries=Object.entries(value);
  if(entries.length>(worker?32:128))throw new RangeError('frame resource count exceeded');
  const result=Object.create(null);
  let rawBytes=0;
  for(const [key,source] of entries){
    const normalized=url(key).href;
    if(typeof source!=='string'||Object.hasOwn(result,normalized))throw new TypeError('invalid or duplicate captured frame resource');
    const sourceBytes=Buffer.byteLength(source);
    if(worker&&sourceBytes>WORKER_ITEM)throw new RangeError('captured frame worker script exceeds 8 MiB');
    rawBytes+=Buffer.byteLength(normalized)+sourceBytes;
    if(rawBytes>max)throw new RangeError(worker?(max===WORKER_LIMIT?'captured frame worker resources exceed 16 MiB':'inline frame module capture exceeds 8 MiB'):'frame capture exceeds 512 KiB');
    result[normalized]=source;
  }
  return result;
}
function workerResources(value) {
  const result=resources(value,WORKER_LIMIT,true);
  if(Object.keys(result).length>32)throw new RangeError('captured frame worker resource count exceeded');
  if(Buffer.byteLength(JSON.stringify(result))>WORKER_LIMIT)throw new RangeError('captured frame worker resources exceed 16 MiB');
  return result;
}
// Exact anonymous 200 GET captures. No fetch or credential authority.
function responseResources(value,documentUrl) {
  if(value===undefined)return {};
  if(!value||typeof value!=='object'||Array.isArray(value))throw new TypeError('invalid captured frame data responses');
  const entries=Object.entries(value);
  if(entries.length>64)throw new RangeError('captured frame data response count exceeded');
  // Reject an over-budget body set before decoding even the first body or
  // copying response records. Final encoded metadata still uses the exact
  // existing 8 MiB serialized-data / 16 MiB combined capture ceilings.
  let bodyChars=0;
  for(const [,response] of entries){
    const body=response?.bodyBase64;
    if(typeof body!=='string'||body.length>Math.ceil(DATA_ITEM/3)*4)
      throw new RangeError('captured frame data body invalid or exceeds 4 MiB');
    bodyChars+=body.length;
    if(bodyChars>DATA_LIMIT)throw new RangeError('captured frame data response capacity exceeded');
  }
  const result=Object.create(null);
  let rawBytes=0;
  for(const [key,response] of entries){
    const address=url(key),canonical=address.href;
    if(Object.hasOwn(result,canonical)||!response||typeof response!=='object'||url(response.url).href!==canonical||response.status!==200||
       !Array.isArray(response.headers)||response.headers.length>64||typeof response.bodyBase64!=='string'||response.bodyBase64.length>Math.ceil(DATA_ITEM/3)*4)
      throw new TypeError('invalid or redirected captured frame data response');
    const bytes=Buffer.from(response.bodyBase64,'base64');
    if(bytes.length>DATA_ITEM||bytes.toString('base64')!==response.bodyBase64)throw new TypeError('captured frame data body invalid or exceeds 4 MiB');
    let allowOrigin=null,headerBytes=0,retainedHeaderBytes=0;
    const headers=[];
    for(const pair of response.headers){
      if(!Array.isArray(pair)||pair.length!==2||pair.some(v=>typeof v!=='string'||/[\x00-\x1f\x7f]/.test(v))||! /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(pair[0]))
        throw new TypeError('invalid captured frame data response headers');
      const [name,content]=pair,key=name.toLowerCase();
      headerBytes+=Buffer.byteLength(name)+Buffer.byteLength(content);
      if(headerBytes>65536)throw new RangeError('captured frame data response headers exceed limit');
      if(key==='access-control-allow-origin'){
        if(allowOrigin!==null)throw new TypeError('duplicate captured frame data CORS origin');
        allowOrigin=content.trim();
      }
      if((key==='vary'&&/(?:cookie|authorization)/i.test(content))||(key==='cache-control'&&/\bprivate\b/i.test(content)))
        throw new TypeError('captured frame data must be public and credential-independent');
      // Do not surface cookies or encoding metadata for decoded bytes.
      if(!['set-cookie','set-cookie2','content-encoding','transfer-encoding','content-length'].includes(key)){headers.push([key,content]);retainedHeaderBytes+=Buffer.byteLength(key)+Buffer.byteLength(content);}
    }
    if(address.origin!==documentUrl.origin && allowOrigin!=='*' && allowOrigin!==documentUrl.origin)
      throw new TypeError('captured frame data CORS origin not authorized');
    rawBytes+=2*Buffer.byteLength(canonical)+response.bodyBase64.length+retainedHeaderBytes;
    if(rawBytes>DATA_LIMIT)throw new RangeError('captured frame data response capacity exceeded');
    result[canonical]={url:canonical,status:200,headers,allowOrigin,bodyBase64:response.bodyBase64};
  }
  if(Buffer.byteLength(JSON.stringify(result))>DATA_LIMIT)throw new RangeError('captured frame data response capacity exceeded');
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
    if(Buffer.byteLength(value.html)>LIMIT)throw new RangeError('frame capture exceeds 512 KiB');
    const capture={url:u.href,origin:u.origin,html:value.html,allowScripts:value.allowScripts===true,resources:resources(value.resources),stylesheets:resources(value.stylesheets)};
    if(Buffer.byteLength(JSON.stringify(capture))>LIMIT)throw new RangeError('frame capture exceeds 512 KiB');
    // Optional, separate source bytes used only by frame-owned workers.
    // Ordinary document and parser resources keep their 512 KiB bound.
    if(value.workerResources!==undefined)capture.workerResources=workerResources(value.workerResources);
    if(value.responseResources!==undefined)capture.responseResources=responseResources(value.responseResources,u);
    if(Buffer.byteLength(JSON.stringify({workers:capture.workerResources||{},data:capture.responseResources||{}}))>WORKER_LIMIT)
      throw new RangeError('combined frame worker and data capture exceeds 16 MiB');
    return capture;
  }};
}

/** Explicit public module bytes for a generated sandboxed srcdoc. The
 * embedding parent URL is exact; the srcdoc remains opaque and isolated
 * even if author markup requests allow-same-origin. */
export function inlineFrameCaptureHostEntry(parentDocumentUrl,capture) {
  const parent=url(parentDocumentUrl);
  if(!capture||typeof capture!=='object'||Array.isArray(capture))throw new TypeError('invalid inline frame capture');
  const modules=resources(capture.resources,8*1024*1024,true),stylesheets=resources(capture.stylesheets);
  if(Buffer.byteLength(JSON.stringify(modules))>8*1024*1024)throw new RangeError('inline frame module capture exceeds 8 MiB');
  if(Buffer.byteLength(JSON.stringify(stylesheets))>LIMIT)throw new RangeError('inline frame stylesheet capture exceeds 512 KiB');
  const result={parentUrl:parent.href,allowScripts:capture.allowScripts===true,
    allowSameOriginAsIsolated:capture.allowSameOriginAsIsolated===true,
    allowParentRootClass:capture.allowSameOriginAsIsolated===true&&capture.allowParentRootClass===true,resources:modules,stylesheets};
  return {__stasisResolveInlineFrameResources(requested,...extra) {
    if(extra.length)throw new TypeError('invalid inline frame resolver arguments');
    const u=url(requested,true);u.hash='';
    return u.href===parent.href?result:null;
  }};
}
