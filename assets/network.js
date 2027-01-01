// Snapshotable browser network surface. No host socket or transport object
// is stored in the guest. The embedder drains requests, persists the
// leased checkpoint and durable operation ledger, then performs I/O and
// explicitly delivers the result. Promise resolvers are guest heap data.
function __stasisInstallNetworkRealm(workerRealm) {
  'use strict';
  const MAX_BODY = 1024 * 1024, MAX_RESPONSE = 4 * MAX_BODY, MAX_PENDING = 32, MAX_HEADERS = 64;
  const pending = new Map(), cancellations = [];
  let nextId = 1, documentBase = workerRealm ? String(globalThis.__stasisWorkerEntryURL) : 'about:blank', documentScope = null;
  let workersEnabled = false;
  const workerSubmit=workerRealm?globalThis.__stasisWorkerNetworkSubmit:null;
  const workerCancel=workerRealm?globalThis.__stasisWorkerNetworkCancel:null;
  const workerAlive=workerRealm?null:globalThis.__stasisNativeWorkerNetworkAlive;
  const workerDeliver=workerRealm?null:globalThis.__stasisNativeWorkerNetworkComplete;
  const token = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
  const forbidden = /^(accept-charset|accept-encoding|access-control-request-headers|access-control-request-method|connection|content-length|cookie|cookie2|date|expect|host|keep-alive|origin|referer|set-cookie|set-cookie2|te|trailer|transfer-encoding|upgrade|via|proxy-.*|sec-.*)$/i;

  function error(name, text) { const e = new Error(text || name); e.name = name; return e; }
  function utf8(s) {
    const out = [];
    for (const ch of String(s)) {
      let c = ch.codePointAt(0);
      if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
      if (c <= 0x7f) out.push(c);
      else if (c <= 0x7ff) out.push(0xc0 | c >> 6, 0x80 | c & 63);
      else if (c <= 0xffff) out.push(0xe0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63);
      else out.push(0xf0 | c >> 18, 0x80 | c >> 12 & 63, 0x80 | c >> 6 & 63, 0x80 | c & 63);
    }
    return out;
  }
  function decode(bytes) {
    let result = '';
    for (let i = 0; i < bytes.length;) {
      const a = bytes[i++];
      if (a < 128) { result += String.fromCharCode(a); continue; }
      const n = a >= 0xc2 && a <= 0xdf ? 1 : a >= 0xe0 && a <= 0xef ? 2 : a >= 0xf0 && a <= 0xf4 ? 3 : 0;
      if (!n || i + n > bytes.length) { result += '\ufffd'; continue; }
      let cp = a & (0x7f >> n + 1), j = 0;
      while (j < n && (bytes[i + j] & 0xc0) === 0x80) cp = (cp << 6) | (bytes[i + j++] & 63);
      if (j !== n || cp < [0, 0x80, 0x800, 0x10000][n] || cp > 0x10ffff || cp >= 0xd800 && cp <= 0xdfff) {
        result += '\ufffd'; i += j; continue;
      }
      i += n; result += String.fromCodePoint(cp);
    }
    return result.charCodeAt(0) === 0xfeff ? result.slice(1) : result;
  }
  function urlFor(input) {
    const value = String(input).trim();
    if (!value || value.length > 8192 || /[\u0000-\u0020\u007f\\]/.test(value)) throw new TypeError('Invalid request URL');
    let href = value, base = String(documentBase);
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) {
      const b = base.match(/^(https?:)(\/\/[^/?#]+)([^?#]*)(\?[^#]*)?(#.*)?$/i);
      if (!b) throw new TypeError('Network document URL is not configured');
      if (value.startsWith('//')) href = b[1] + value;
      else if (value.startsWith('/')) href = b[1] + b[2] + value;
      else if (value.startsWith('?')) href = b[1] + b[2] + (b[3] || '/') + value;
      else if (value.startsWith('#')) href = b[1] + b[2] + (b[3] || '/') + (b[4] || '') + value;
      else href = b[1] + b[2] + (b[3] || '/').replace(/[^/]*$/, '') + value;
    }
    if (!/^https?:\/\/[^/?#]+/i.test(href)) throw new TypeError('Only HTTP(S) requests are supported');
    // The trusted host reparses/canonicalizes the URL and enforces origin
    // policy, so this helper is not relied upon for security.
    return href.split('#')[0];
  }
  class Headers {
    constructor(init) {
      this._pairs = [];
      if (init == null) return;
      if (init instanceof Headers) init = init._pairs;
      if (typeof init[Symbol.iterator] === 'function') {
        for (const pair of init) {
          if (!pair || pair.length !== 2) throw new TypeError('Invalid header pair');
          this.append(pair[0], pair[1]);
        }
      } else {
        for (const k of Object.keys(init)) this.append(k, init[k]);
      }
    }
    _name(name) { const s = String(name).toLowerCase(); if (s.length>256 || !token.test(s)) throw new TypeError('Invalid header name'); return s; }
    _value(value) { const s = String(value).trim(); if (/[\0\r\n]/.test(s) || s.length > 8192) throw new TypeError('Invalid header value'); return s; }
    append(name, value) {
      name = this._name(name); value = this._value(value);
      if (this._pairs.length >= MAX_HEADERS) throw new TypeError('Too many headers');
      this._pairs.push([name, value]);
    }
    set(name, value) { name = this._name(name); value = this._value(value); this.delete(name); this.append(name, value); }
    get(name) { name = this._name(name); const found = this._pairs.filter(p => p[0] === name); return found.length ? found.map(p => p[1]).join(', ') : null; }
    has(name) { return this.get(name) !== null; }
    delete(name) { name = this._name(name); this._pairs = this._pairs.filter(p => p[0] !== name); }
    entries() { return Array.from(new Set(this._pairs.map(p => p[0]))).sort().map(k => [k, this.get(k)])[Symbol.iterator](); }
    keys() { return Array.from(this.entries(), p => p[0])[Symbol.iterator](); }
    values() { return Array.from(this.entries(), p => p[1])[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    forEach(fn, context) { for (const [k, v] of this.entries()) fn.call(context, v, k, this); }
  }
  function bodyBytes(value, headers) {
    if (value == null) return null;
    let bytes;
    if (value instanceof ArrayBuffer) {
      if (value.byteLength > MAX_BODY) throw new TypeError('Request body exceeds limit');
      bytes = Array.from(new Uint8Array(value));
    } else if (ArrayBuffer.isView(value)) {
      if (value.byteLength > MAX_BODY) throw new TypeError('Request body exceeds limit');
      bytes = Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    }
    else if (value instanceof URLSearchParams) {
      const str=value.toString().replace(/%20/g,'+'); if (str.length > MAX_BODY) throw new TypeError('Request body exceeds limit');
      bytes = utf8(str);
      if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
    } else if (typeof FormData === 'function' && value instanceof FormData) {
      // The current guest FormData supports text fields, not binary File.
      const pairs = Array.from(value.entries()), parts = [];
      let boundary = '----stasis-form-boundary';
      while (pairs.some(p => p.some(v => String(v).includes(boundary)))) boundary += '-';
      for (const [k, v] of pairs) {
        const name = String(k).replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/"/g, '%22');
        parts.push('--' + boundary + '\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + String(v) + '\r\n');
      }
      if (parts.reduce((n,p)=>n+p.length,0)>MAX_BODY) throw new TypeError('Request body exceeds limit');
      bytes = utf8(parts.join('') + '--' + boundary + '--\r\n');
      if (!headers.has('content-type')) headers.set('content-type', 'multipart/form-data; boundary=' + boundary);
    } else if (typeof value === 'string') {
      if (value.length > MAX_BODY) throw new TypeError('Request body exceeds limit');
      bytes = utf8(value);
      if (!headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8');
    } else throw new TypeError('Unsupported body type');
    if (bytes.length > MAX_BODY) throw new TypeError('Request body exceeds limit');
    return bytes;
  }
  class Body {
    _consume() {
      if (this.bodyUsed) throw new TypeError('Body already consumed');
      if (this._bytes !== null) this.bodyUsed = true;
      return this._bytes || [];
    }
    async text() { return decode(this._consume()); }
    async json() { return JSON.parse(await this.text()); }
    async arrayBuffer() { return Uint8Array.from(this._consume()).buffer; }
  }
  class Request extends Body {
    constructor(input, options) {
      super(); options = options || {};
      const previous = input instanceof Request ? input : null;
      this.url = previous ? previous.url : urlFor(input);
      this.method = String(options.method === undefined ? (previous ? previous.method : 'GET') : options.method).toUpperCase();
      if (!token.test(this.method) || /^(CONNECT|TRACE|TRACK)$/.test(this.method)) throw new TypeError('Forbidden HTTP method');
      this.headers = new Headers(options.headers === undefined ? previous && previous.headers : options.headers);
      for (const [name] of this.headers) if (forbidden.test(name)) throw new TypeError('Forbidden request header: ' + name);
      this.credentials = String(options.credentials === undefined ? (previous ? previous.credentials : 'same-origin') : options.credentials);
      this.mode = String(options.mode === undefined ? (previous ? previous.mode : 'cors') : options.mode);
      this.redirect = String(options.redirect === undefined ? (previous ? previous.redirect : 'follow') : options.redirect);
      if (!['omit', 'same-origin', 'include'].includes(this.credentials) || !['cors', 'same-origin'].includes(this.mode) || !['follow', 'error', 'manual'].includes(this.redirect)) throw new TypeError('Unsupported request policy');
      this.signal = options.signal == null ? (previous ? previous.signal : new AbortController().signal) : options.signal;
      if (!(this.signal instanceof AbortSignal)) throw new TypeError('Signal must be an AbortSignal');
      if (previous && previous.bodyUsed && options.body === undefined) throw new TypeError('Body already consumed');
      this._bytes = options.body !== undefined ? bodyBytes(options.body, this.headers)
        : previous && previous._bytes !== null ? previous._bytes.slice() : null;
      if (/^(GET|HEAD)$/.test(this.method) && this._bytes !== null) throw new TypeError('GET and HEAD cannot carry a body');
      this.bodyUsed = false;
    }
    clone() { return new Request(this); }
  }
  class Response extends Body {
    constructor(body, init) {
      super(); init = init || {};
      this.status = init.status === undefined ? 200 : Number(init.status);
      if (!Number.isInteger(this.status) || this.status < 200 || this.status > 599) throw new RangeError('Invalid response status');
      if ([204, 205, 304].includes(this.status) && body != null) throw new TypeError('Null-body response status');
      this.statusText = String(init.statusText || '');
      this.headers = new Headers(init.headers);
      this._bytes = bodyBytes(body, this.headers);
      this.url = ''; this.redirected = false; this.type = 'default'; this.bodyUsed = false;
    }
    get ok() { return this.status >= 200 && this.status < 300; }
    clone() {
      if (this.bodyUsed) throw new TypeError('Body already consumed');
      const r = Object.create(Response.prototype);
      Object.assign(r, this, { headers: new Headers(this.headers), _bytes: this._bytes === null ? null : this._bytes.slice() });
      return r;
    }
    static json(data, init) {
      const options = Object.assign({}, init); options.headers = new Headers(options.headers);
      if (!options.headers.has('content-type')) options.headers.set('content-type', 'application/json');
      return new Response(JSON.stringify(data), options);
    }
    static error() {
      const r = new Response(null); r.status = 0; r.type = 'error'; return r;
    }
  }
  function networkResponse(value, request) {
    if(value.opaqueRedirect) {
      const r=Response.error();r.type='opaqueredirect';r.url=request.url;return r;
    }
    if (!Number.isInteger(value.status) || value.status < 200 || value.status > 599 || !Array.isArray(value.body) || value.body.length > MAX_RESPONSE) throw new TypeError('Invalid host response');
    const r = Object.create(Response.prototype);
    Object.assign(r, {status:value.status, statusText:value.statusText || '', headers:new Headers(value.headers || []),
      _bytes:[204,205,304].includes(value.status) || request.method === 'HEAD' ? null : value.body.slice(),
      url:value.url || request.url, redirected:!!value.redirected, type:value.type==='cors'?'cors':'basic', bodyUsed:false});
    r.headers.delete('set-cookie'); r.headers.delete('set-cookie2');
    return r;
  }
  // General lightweight event target; listeners and callbacks stay in heap.
  class NetworkEventTarget {
    constructor() { this._listeners = Object.create(null); }
    addEventListener(type, listener, options) {
      if (!listener) return; type = String(type);
      const list = this._listeners[type] || (this._listeners[type] = []);
      if (list.some(x => x.listener === listener)) return;
      list.push({listener, once:!!(options && options.once)});
    }
    removeEventListener(type, listener) {
      type = String(type); this._listeners[type] = (this._listeners[type] || []).filter(x => x.listener !== listener);
    }
    dispatchEvent(event) {
      event.target = this; event.currentTarget = this;
      const list = (this._listeners[event.type] || []).slice();
      const handler = this['on' + event.type];
      if (typeof handler === 'function') { try { handler.call(this, event); } catch (e) { console.error(e); } }
      for (const item of list) {
        if (item.once) this.removeEventListener(event.type, item.listener);
        try {
          if (typeof item.listener === 'function') item.listener.call(this, event);
          else if (item.listener && typeof item.listener.handleEvent === 'function') item.listener.handleEvent(event);
        } catch (e) { console.error(e); }
      }
      return !event.defaultPrevented;
    }
  }
  class AbortSignal extends NetworkEventTarget {
    constructor() { super(); this.aborted = false; this.reason = undefined; this.onabort = null; }
    throwIfAborted() { if (this.aborted) throw this.reason; }
    static abort(reason) { const c = new AbortController(); c.abort(reason); return c.signal; }
    static timeout(ms) {
      const c = new AbortController(); setTimeout(() => c.abort(error('TimeoutError', 'Request timed out')), ms); return c.signal;
    }
    static any(signals) {
      const c = new AbortController(), input=Array.from(signals), registered=[];
      const cleanup=()=>{for(const [s,fn] of registered)s.removeEventListener('abort',fn);};
      if(input.some(s=>!(s instanceof AbortSignal))) throw new TypeError('Signal must be an AbortSignal');
      for(const s of input) {
        if (!(s instanceof AbortSignal)) throw new TypeError('Signal must be an AbortSignal');
        if (s.aborted) { cleanup(); c.abort(s.reason); break; }
        const fn=()=>{cleanup();c.abort(s.reason);};registered.push([s,fn]);s.addEventListener('abort',fn,{once:true});
      }
      return c.signal;
    }
  }
  class AbortController {
    constructor() { this.signal = new AbortSignal(); }
    abort(reason) {
      const s = this.signal;
      if (s.aborted) return;
      s.aborted = true; s.reason = reason === undefined ? error('AbortError', 'Request aborted') : reason;
      s.dispatchEvent(new Event('abort'));
    }
  }

  function forget(entry) {
    pending.delete(entry.request.sequence);
    if(entry.signal) entry.signal.removeEventListener('abort', entry.onAbort);
  }
  // Page and worker routes use one durable sequence namespace and share the
  // queue/byte budget. Cancellation reservations count towards this same
  // bound, so closing many leased workers cannot overflow a drain batch.
  function queueRoom(bytes) {
    let total=0;
    for(const e of pending.values()) total+=e.request.body?.length||0;
    return pending.size+cancellations.length<MAX_PENDING&&total+bytes<=4*MAX_BODY;
  }
  function pruneClosedWorkers() {
    if(workerRealm||typeof workerAlive!=='function')return;
    for(const entry of pending.values()) {
      if(entry.request.worker&&!workerAlive(entry.request.worker.id)) {
        if(entry.state==='leased')cancellations.push(entry.request.sequence);
        forget(entry);
      }
    }
  }
  function newSequence() {
    if(!Number.isSafeInteger(nextId))throw new TypeError('Request identifier exhausted');
    return nextId++;
  }
  function descriptorFor(req) {
    return {url:req.url,method:req.method,headers:Array.from(req.headers),body:req._bytes,
      credentials:req.credentials,mode:req.mode,redirect:req.redirect};
  }
  function requestFetch(input, options) {
    try {
      if (!workerRealm && documentScope === null) throw new TypeError('Network document URL is not configured');
      const req=new Request(input,options);
      req.signal.throwIfAborted();
      if (workerRealm) {
        if(pending.size>=MAX_PENDING)throw new TypeError('Worker network queue full');
      } else {
        pruneClosedWorkers();
        if(!queueRoom(req._bytes?.length||0))throw new TypeError('Network queue full');
      }
      const descriptor=descriptorFor(req);
      return new Promise((resolve,reject)=>{
        if(workerRealm) {
          // The C bridge authenticates the calling worker realm and returns
          // an ID assigned by the page broker. The worker cannot select
          // its scope, origin, sequence, or destination realm.
          descriptor.sequence=workerSubmit(JSON.stringify(descriptor));
          if(!descriptor.sequence)throw error('NotSupportedError','Worker network I/O is not enabled by the embedding policy');
        }else{
          descriptor.sequence=newSequence();descriptor.scope=documentScope;
        }
        if(input instanceof Request && input._bytes!==null && options?.body===undefined)input.bodyUsed=true;
        const entry={request:descriptor,state:workerRealm?'leased':'queued',signal:req.signal,resolve,reject};
        entry.onAbort=()=>{
          try{
            if(workerRealm)workerCancel(descriptor.sequence);
            else if(entry.state==='leased')cancellations.push(descriptor.sequence);
          }finally{forget(entry);reject(req.signal.reason);}
        };
        pending.set(descriptor.sequence,entry);
        req.signal.addEventListener('abort',entry.onAbort,{once:true});
      });
    }catch(e){return Promise.reject(e);}
  }
  // Main-only broker entrypoints. The native bridge supplies the actual
  // worker ID and immutable script URL; the payload is copied JSON, never
  // cross-realm objects or callbacks. Host validation remains authoritative.
  function submitWorker(id,url,encoded) {
    if(workerRealm||!workersEnabled||documentScope===null)return 0;
    pruneClosedWorkers();
    if(!Number.isInteger(id)||id<=0||id>0xffffffff||typeof url!=='string'||url.length>8192||
       typeof encoded!=='string'||encoded.length>6*MAX_BODY||!workerAlive(id))throw new TypeError('Invalid worker request route');
    const source=new URL(url.startsWith('blob:')?url.slice(5):url);
    const document=new URL(documentBase);
    if(!['http:','https:'].includes(source.protocol)||!source.host||source.host.includes('@')||
      source.origin.toLowerCase()!==document.origin.toLowerCase())throw new TypeError('Worker request origin mismatch');
    const raw=JSON.parse(encoded);
    if(!raw||typeof raw.url!=='string'||raw.url.length>8192||!/^https?:\/\//i.test(raw.url)||
       typeof raw.method!=='string'||raw.method.length>16||!Array.isArray(raw.headers)||raw.headers.length>MAX_HEADERS||
       !raw.headers.every(p=>Array.isArray(p)&&p.length===2&&typeof p[0]==='string'&&p[0].length<=256&&typeof p[1]==='string'&&p[1].length<=8192)||
       !(raw.body===null||Array.isArray(raw.body)&&raw.body.length<=MAX_BODY&&raw.body.every(b=>Number.isInteger(b)&&b>=0&&b<=255))||
       !['omit','same-origin','include'].includes(raw.credentials)||!['cors','same-origin'].includes(raw.mode)||!['follow','error','manual'].includes(raw.redirect))throw new TypeError('Invalid worker request descriptor');
    if(!queueRoom(raw.body?.length||0))throw new TypeError('Network queue full');
    // Construct the route rather than trusting extra fields from the worker.
    const sequence=newSequence();
    const request={sequence,scope:documentScope,url:raw.url,method:raw.method,headers:raw.headers,body:raw.body,
      credentials:raw.credentials,mode:raw.mode,redirect:raw.redirect,worker:{id,url}};
    pending.set(sequence,{request,state:'queued'});
    return sequence;
  }
  function cancelWorker(id,sequence) {
    if(workerRealm)return false;
    const entry=pending.get(sequence);
    if(!entry||entry.request.worker?.id!==id)return false;
    if(entry.state==='leased')cancellations.push(sequence);
    forget(entry);
    return true;
  }
  function complete(sequence,value) {
    if(!workerRealm)pruneClosedWorkers();
    const entry=pending.get(sequence);
    // Only a claimed broker route may be completed. Worker-local entries
    // represent a waiting promise and can only arrive from native delivery.
    if(!entry||entry.state!=='leased')return false;
    forget(entry);
    if(entry.request.worker) {
      return workerDeliver(entry.request.worker.id,sequence,JSON.stringify(value))===true;
    }
    if(value.error)entry.reject(error('TypeError','Network request failed: '+String(value.error)));
    else{
      try{entry.resolve(networkResponse(value,entry.request));}
      catch(e){entry.reject(e);}
    }
    return true;
  }
  class XMLHttpRequest extends NetworkEventTarget {
    constructor() {
      super(); this.readyState=0; this.status=0; this.statusText=''; this.responseType=''; this.responseURL='';
      this.response=null; this.responseText=''; this.timeout=0; this.withCredentials=false;
      this._headers=new Headers(); this._responseHeaders=new Headers(); this._controller=null;
    }
    _state(n) { this.readyState=n; this.dispatchEvent(new Event('readystatechange')); }
    _event(name) { this.dispatchEvent(new Event(name)); }
    open(method, url, async, user, password) {
      if (async === false) throw error('NotSupportedError','Synchronous XMLHttpRequest is unsupported');
      if (user != null || password != null) throw error('NotSupportedError','URL credentials are unsupported');
      if (this._controller) { this._controller.abort(); this._controller=null; }
      this._method=method; this._url=url; this.status=0; this.response=null; this.responseText='';
      this._headers=new Headers(); this._responseHeaders=new Headers(); this._state(1);
    }
    setRequestHeader(name,value) {
      if (this.readyState!==1 || this._controller) throw error('InvalidStateError','XHR is not opened');
      this._headers.append(name,value);
    }
    getResponseHeader(name) { return this.readyState<2 ? null : this._responseHeaders.get(name); }
    getAllResponseHeaders() {
      if (this.readyState<2) return '';
      return Array.from(this._responseHeaders, p=>p.join(': ')+'\r\n').join('');
    }
    overrideMimeType(type) { this._mimeType=String(type); }
    send(body) {
      if (this.readyState!==1 || this._controller) throw error('InvalidStateError','XHR is not opened');
      if (!['','text','json','arraybuffer'].includes(this.responseType)) throw error('NotSupportedError','Unsupported XHR responseType');
      const controller=new AbortController(); this._controller=controller;
      let timer=null, timedOut=false;
      const finish=()=>{
        if (timer!==null) clearTimeout(timer);
        if (this._controller!==controller) return false; this._controller=null; return true;
      };
      this._event('loadstart');
      if (this.timeout>0) timer=setTimeout(()=> {timedOut=true; controller.abort();}, this.timeout);
      requestFetch(this._url,{method:this._method, headers:this._headers, body:/^(GET|HEAD)$/i.test(this._method)?null:body,
        credentials:this.withCredentials?'include':'same-origin', signal:controller.signal})
        .then(async r=>{
          if (this._controller!==controller) return;
          this.status=r.status; this.statusText=r.statusText; this.responseURL=r.url; this._responseHeaders=r.headers; this._state(2);
          if (this._controller!==controller) return; this._state(3);
          if (this.responseType==='arraybuffer') this.response=await r.arrayBuffer();
          else {
            const value=await r.text();
            if (this.responseType==='json') { try { this.response=JSON.parse(value); } catch (_) { this.response=null; } }
            else this.response=this.responseText=value;
          }
          if (!finish()) return; this._state(4); this._event('load'); this._event('loadend');
        }).catch(e=>{
          if (!finish()) return;
          this.status=0; this.statusText=''; this.response=null; this.responseText='';
          this._state(4); this._event(timedOut?'timeout':controller.signal.aborted?'abort':'error'); this._event('loadend');
        });
    }
    abort() {
      if (this._controller) { this._controller.abort(); } else this.readyState=0;
    }
  }
  for (const [name, state] of [['UNSENT',0],['OPENED',1],['HEADERS_RECEIVED',2],['LOADING',3],['DONE',4]]) {
    XMLHttpRequest[name]=state; XMLHttpRequest.prototype[name]=state;
  }

  Object.assign(globalThis, {Headers,Request,Response,AbortSignal,AbortController,XMLHttpRequest,fetch:requestFetch});
  if (typeof globalThis.TextEncoder==='undefined') globalThis.TextEncoder=class TextEncoder { encode(s=''){return Uint8Array.from(utf8(s));} };
  if (typeof globalThis.TextDecoder==='undefined') globalThis.TextDecoder=class TextDecoder { decode(b){return b===undefined?'':decode(Array.from(b instanceof ArrayBuffer?new Uint8Array(b):new Uint8Array(b.buffer,b.byteOffset,b.byteLength)));} };
  // The worker realm only receives its private result delivery primitive.
  // It cannot configure/drain/complete other routes in the page broker.
  if(workerRealm) {
    Object.defineProperty(globalThis,'__stasisWorkerNetworkDeliver',{
      value:(sequence,encoded)=>complete(sequence,JSON.parse(encoded))
    });
    return;
  }
  // Host entrypoints use only serializable requests/results. Guest access
  // to these helpers is not a security boundary; the embedding validates
  // all output against its own trusted NetworkPolicy.
  Object.defineProperties(globalThis,{
    __stasisWorkerNetworkSubmitBridge:{value:submitWorker},
    __stasisWorkerNetworkCancelBridge:{value:cancelWorker},
    __stasisNetworkContext:{value:()=>({document:documentBase,scope:documentScope})},
    __stasisNetworkConfigure:{value:(value,scope,enableWorkers=false)=>{
      pruneClosedWorkers();
      if(pending.size||cancellations.length)throw new TypeError('Cannot change document URL with pending requests or cancellations');
      documentBase=String(value);documentScope=String(scope);workersEnabled=enableWorkers===true;
      const u=new URL(documentBase);
      Object.assign(location,{href:documentBase,origin:u.origin,protocol:u.protocol,host:u.host,hostname:u.hostname,pathname:u.pathname,search:u.search,hash:u.hash});
      return true;
    }},
    __stasisNetworkDrain:{value:()=>{
      pruneClosedWorkers();
      const requests=[];
      for(const entry of pending.values())if(entry.state==='queued'){entry.state='leased';requests.push(entry.request);}
      return {requests,cancellations:cancellations.splice(0)};
    }},
    __stasisNetworkPending:{value:()=>{
      pruneClosedWorkers();
      return Array.from(pending.values(),e=>({sequence:e.request.sequence,state:e.state}));
    }},
    __stasisNetworkLeased:{value:sequence=>{
      pruneClosedWorkers();
      const entry=pending.get(sequence);return entry&&entry.state==='leased'?entry.request:null;
    }},
    __stasisNetworkComplete:{value:complete}
  });
}
__stasisInstallNetworkRealm();
