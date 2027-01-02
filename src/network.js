import { StasisSnapshotError, sha256Hex } from './format.js';
const denied = msg => new StasisSnapshotError('network-policy', msg);
const fail = msg => { throw denied(msg); };
const bytes = s => Buffer.byteLength(s);
const validId = n => Number.isSafeInteger(n) && n > 0;
const validBody = (b, max) => Array.isArray(b) && b.length <= max && b.every(v => Number.isInteger(v) && v >= 0 && v <= 255);
const text = (s, max) => typeof s === 'string' && bytes(s) <= max;
const checkedUrl = (input, base) => {
  if (!text(input,8192) || !input || /[\x00-\x1f\x7f\\]/.test(input)) fail('invalid URL');
  let u;
  try { u = new URL(input, base); } catch { fail('invalid URL'); }
  if (!['http:','https:'].includes(u.protocol) || !u.hostname || u.username || u.password) fail('only HTTP(S) without credentials allowed');
  u.hash = ''; return u;
};
const forbidden = /^(accept-charset|accept-encoding|access-control-request-headers|access-control-request-method|connection|content-length|cookie2?|date|expect|host|keep-alive|origin|referer|te|trailer|transfer-encoding|upgrade|via|set-cookie2?)$|^(proxy-|sec-)/i;
function headersValid(headers, request) {
  if (!Array.isArray(headers) || headers.length > 64) fail('too many headers');
  let total = 0;
  for (const pair of headers) {
    if (!Array.isArray(pair) || pair.length !== 2) fail('invalid header pair');
    const [k,v]=pair;
    if (!text(k,256) || !/^[\w!#$%&'*+.^`|~-]+$/.test(k) || !text(v,8192) || /[\x00-\x08\x0a-\x1f\x7f]/.test(v) || request && forbidden.test(k)) fail('invalid or forbidden header');
    total += bytes(k)+bytes(v);
  }
  if (total > 65536) fail('too many headers');
}
const unsafe = /[\x00-\x08\x0a-\x1f\x7f"():<>?@[\]\\{}]/;
const simple = headers => headers.every(([k,v]) => {
  if (bytes(v)>128) return false;
  switch(k.toLowerCase()) {
    case 'accept': return !unsafe.test(v);
    case 'accept-language': case 'content-language': return /^[a-z0-9 *,.\-;=]*$/i.test(v);
    case 'content-type': return !unsafe.test(v) && ['application/x-www-form-urlencoded','multipart/form-data','text/plain'].includes(v.split(';')[0].trim().toLowerCase());
    default: return false;
  }
});
export class NetworkPolicy {
  #document; #scope; #mutations=false; #workerNetwork=false; #cors=new Set(); #large=new Map();
  constructor(documentUrl, scope) {
    this.#document = checkedUrl(documentUrl);
    if (typeof scope !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(scope)) fail('invalid durable network scope');
    this.#scope=scope;
  }
  get documentUrl() { return this.#document.href; }
  get scope() { return this.#scope; }
  get workerNetworkEnabled() { return this.#workerNetwork; }
  allowWorkerNetwork(allowed=true) { this.#workerNetwork=allowed===true; return this; }
  allowMutations(allowed=true) { this.#mutations=allowed===true; return this; }
  allowCorsOrigin(origin) {
    const u=checkedUrl(origin);
    if (u.pathname!=='/' || u.search || origin.includes('#')) fail('CORS allowlist entries must be origins');
    this.#cors.add(u.origin); return this;
  }
  allowLargeBinaryResource(url,length,sha256) {
    const u=checkedUrl(url);
    if(u.protocol!=='https:'||u.href!==url||u.search||url.includes('#')||!Number.isSafeInteger(length)||length<=4194304||length>32*1024*1024||
       typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256)||this.#large.has(url)||this.#large.size>=2)fail('invalid large binary resource');
    if([...this.#large.values()].reduce((n,v)=>n+v.length,0)+length>64*1024*1024)fail('large binary aggregate exceeds limit');
    this.#large.set(url,Object.freeze({length,sha256}));return this;
  }
  largeResource(url) {return this.#large.get(url);}
  get largeResources() {return [...this.#large].map(([url,v])=>[url,v.length,v.sha256]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);}
  get largeFingerprint() {return this.#large.size?sha256Hex(Buffer.from(JSON.stringify([this.documentUrl,this.scope,this.largeResources]))):null;}
  operationId(sequence) { if (!validId(sequence)) fail('invalid request sequence'); return this.#scope+':'+sequence; }
  #allows(u) { return u.origin===this.#document.origin || this.#cors.has(u.origin) || this.#large.has(u.href); }
  authorizeRedirect(current, location) {
    const a=checkedUrl(current), b=checkedUrl(location,a);
    if (!this.#allows(a) || a.origin!==b.origin || this.#large.has(a.href)) fail('redirect origin is not authorized');
    return b.href;
  }
  authorize(raw) {
    if (!raw || raw.scope!==this.#scope || !validId(raw.sequence)) fail('invalid request sequence');
    let worker;
    if(raw.worker!==undefined&&raw.worker!==null) {
      const w=raw.worker;
      if(!this.#workerNetwork||!w||!validId(w.id)||w.id>0xffffffff||!text(w.url,8192))fail('worker network is not authorized');
      const script=checkedUrl(w.url.startsWith('blob:')?w.url.slice(5):w.url);
      if(script.origin!==this.#document.origin)fail('worker script origin is not authorized');
      worker={id:w.id,url:w.url};
    }
    // The worker guest resolves its relative URL against its script URL.
    // Reject malformed relative worker targets rather than resolving them
    // against the page (a different base).
    const target=checkedUrl(raw.url,worker?undefined:this.#document);
    if (!this.#allows(target)) fail('request origin is not authorized');
    const {method,headers,body,credentials,mode,redirect}=raw;
    if (!['GET','HEAD','OPTIONS','POST','PUT','PATCH','DELETE'].includes(method) || !this.#mutations && !['GET','HEAD','OPTIONS'].includes(method)) fail('request method is not authorized');
    if (body!==null && (!validBody(body,1048576) || ['GET','HEAD'].includes(method))) fail('invalid request body');
    headersValid(headers,true);
    if (!['omit','same-origin','include'].includes(credentials) || !['same-origin','cors'].includes(mode) || !['follow','error','manual'].includes(redirect)) fail('unsupported request policy');
    const crossOrigin=target.origin!==this.#document.origin;
    const large=this.#large.has(target.href);
    if(large&&(worker||method!=='GET'||body!==null||credentials==='include'||!simple(headers)))fail('large binary resource requires a main-realm credential-free GET');

    if (crossOrigin && (mode!=='cors' || credentials==='include' || !['GET','HEAD','POST'].includes(method) || !simple(headers))) fail('cross-origin request requires unsupported credentials or preflight');
    return {sequence:raw.sequence,operationId:this.operationId(raw.sequence),url:target.href,method,headers,body:body===null?null:Uint8Array.from(body),credentials:crossOrigin||large?'omit':credentials,mode,redirect,origin:this.#document.origin,crossOrigin,...(worker?{worker}: {})};
  }
  response(request,response) {
    if (!response || !Number.isInteger(response.status) || response.status<200 || response.status>599 ||
        !text(response.statusText,1024) || /[\x00-\x1f\x7f]/.test(response.statusText) || typeof response.redirected!=='boolean') fail('invalid response');
    let body=response.body;
    if (body instanceof Uint8Array) { if(body.length>4194304) fail('response exceeds limit');body=Array.from(body); }
    if (!validBody(body,4194304)) fail('invalid response body');
    headersValid(response.headers,false);
    let headers=response.headers;
    const initial=checkedUrl(request.url), actual=checkedUrl(response.url);
    if(initial.origin!==actual.origin || !this.#allows(actual)) fail('response origin is not authorized');
    const redirectStatus=[301,302,303,307,308].includes(response.status);
    if(request.redirect==='error'&&(response.redirected||redirectStatus)||request.redirect==='manual'&&response.redirected||!response.redirected&&actual.href!==initial.href) fail('unexpected redirect');
    if(request.redirect==='manual'&&redirectStatus) return {opaqueRedirect:true};
    if(request.crossOrigin) {
      const allow=headers.filter(([k])=>k.toLowerCase()==='access-control-allow-origin');
      if(allow.length!==1 || !['*',request.origin].includes(allow[0][1])) fail('CORS response did not authorize document origin');
      const exposed=(headers.find(([k])=>k.toLowerCase()==='access-control-expose-headers')?.[1]||'').split(',').map(s=>s.trim().toLowerCase());
      headers=headers.filter(([k])=>exposed.includes('*')||exposed.includes(k.toLowerCase())||['cache-control','content-language','content-length','content-type','expires','last-modified','pragma'].includes(k.toLowerCase()));
    }
    headers=headers.filter(([k])=>!/^set-cookie2?$/i.test(k));
    if([204,205,304].includes(response.status)||request.method==='HEAD') body=[];
    return {status:response.status,statusText:response.statusText,headers,body,url:actual.href,redirected:response.redirected,type:request.crossOrigin?'cors':'basic'};
  }
}
function policyCheck(engine,policy) {
  if (!(policy instanceof NetworkPolicy)) fail('trusted NetworkPolicy required');
  const c=engine.eval('globalThis.__stasisNetworkContext()');
  if(c?.document!==policy.documentUrl||c?.scope!==policy.scope||c?.largeFingerprint!==policy.largeFingerprint) fail('network policy scope/document does not match restored tab');
}
export const networkMethods={
  configureNetwork(policy) {
    if (!(policy instanceof NetworkPolicy)) fail('trusted NetworkPolicy required');
    this.eval('globalThis.__stasisNetworkConfigure('+JSON.stringify(policy.documentUrl)+','+JSON.stringify(policy.scope)+','+JSON.stringify(policy.workerNetworkEnabled)+','+JSON.stringify(policy.largeFingerprint)+','+JSON.stringify(policy.largeResources)+')');
  },
  drainNetwork(policy) {
    policyCheck(this,policy);
    const batch=this.eval('globalThis.__stasisNetworkDrain()');
    if(!Array.isArray(batch?.requests)||!Array.isArray(batch?.cancellations)||batch.requests.length>32||batch.cancellations.length>32) fail('malformed network queue');
    const requests=[];
    for (const raw of batch.requests) {
      if(!validId(raw?.sequence)) fail('malformed network identifier');
      try { requests.push(policy.authorize(raw)); } catch { this.eval('globalThis.__stasisNetworkComplete('+raw.sequence+',{"error":"denied"})'); }
    }
    return {requests,cancellations:batch.cancellations.map(sequence=>({sequence,operationId:policy.operationId(sequence)}))};
  },
  pendingNetwork() {
    const pending=this.eval('globalThis.__stasisNetworkPending()');
    if(!Array.isArray(pending)||pending.length>32||pending.some(x=>!validId(x?.sequence)||!['queued','leased'].includes(x?.state))) fail('malformed pending records');
    return pending;
  },
  completeNetwork(policy,sequence,completion) {
    policyCheck(this,policy);
    if(!validId(sequence)) fail('invalid completion identifier');
    const raw=this.eval('globalThis.__stasisNetworkLeased('+sequence+')');
    if(raw===null) return false;
    let value;
    try { const req=policy.authorize(raw);
      if(typeof completion==='string') {
        if(!['denied','transport-error','interrupted','timeout','invalid-response'].includes(completion)) fail('invalid failure');
        value={error:completion};
      } else { try { if(policy.largeResource(req.url))fail('large binary resource requires dedicated completion'); value=policy.response(req,completion); } catch { value={error:'invalid-response'}; } }
    } catch { value={error:'denied'}; }
    return this.eval('globalThis.__stasisNetworkComplete('+sequence+','+JSON.stringify(value)+')')===true;
  },
  completeLargeBinaryNetwork(policy,sequence,response) {
    policyCheck(this,policy);
    if(!validId(sequence))fail('invalid completion identifier');
    const raw=this.eval('globalThis.__stasisNetworkLeased('+sequence+')');
    if(raw===null)return false;
    let req,metadata,body;
    try {
      req=policy.authorize(raw);const r=policy.largeResource(req.url);
      if(!r||req.worker||req.method!=='GET'||req.credentials!=='omit'||!response||response.status!==200||response.redirected!==false||
         response.url!==req.url||!(response.body instanceof Uint8Array)||response.body.buffer instanceof SharedArrayBuffer||response.body.byteLength!==r.length||
         !this.eval('globalThis.__stasisNetworkLargeAvailable('+sequence+','+JSON.stringify(req.url)+')'))fail('large binary completion is not authorized');
      body=response.body;
      if(sha256Hex(body)!==r.sha256)fail('large binary digest mismatch');
      metadata=policy.response(req,{...response,body:[]});delete metadata.body;
      Object.assign(metadata,{sequence,digest:r.sha256,fingerprint:policy.largeFingerprint});
    }catch{return this.completeNetwork(policy,sequence,'invalid-response');}
    return this._completeLargeBinaryRaw(metadata,body)===true;
  }
};
