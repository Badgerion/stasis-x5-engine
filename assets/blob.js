// Snapshot-local binary objects and object URLs, with no host file/socket
// authority. The URL registry and immutable bytes live inside guest memory.
function __stasisInstallBlobRealm(isolated) {
  'use strict';
  const MAX_BLOB = 16 * 1024 * 1024;
  const MAX_URL_BYTES = 32 * 1024 * 1024;
  const MAX_URLS = 128, MAX_PARTS = 4096;
  const data = new WeakMap(), urls = new Map();
  let retainedBytes = 0;
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const uuid = crypto.randomUUID.bind(crypto);
  const typedArraySlice = Uint8Array.prototype.slice;
  const ownBytes = object => {
    const state = data.get(object);
    if (!state) throw new TypeError('Illegal invocation');
    return state;
  };
  function typeFor(v) {
    const s = String(v === undefined ? '' : v);
    return /[^\x20-\x7e]/.test(s) ? '' : s.toLowerCase();
  }
  function error(message, name) { return new DOMException(message, name); }
  function quota() { return error('Blob capacity exceeded', 'QuotaExceededError'); }
  function offset(value, size, fallback) {
    if (value === undefined) return fallback;
    let n = Number(value);
    if (Number.isNaN(n)) n = 0;
    n = Math.trunc(n);
    return n < 0 ? Math.max(size + n, 0) : Math.min(n, size);
  }
  class Blob {
    constructor(parts = [], options = {}) {
      if (!parts || typeof parts[Symbol.iterator] !== 'function') throw new TypeError('Blob parts must be iterable');
      if (typeof parts === 'string') throw new TypeError('Blob parts must be a sequence');
      options = options == null ? {} : options;
      if (options.endings !== undefined && !["transparent","native"].includes(String(options.endings))) throw new TypeError("Invalid Blob endings");
      const chunks = [];
      let size = 0;
      for (const part of parts) {
        if (chunks.length >= MAX_PARTS) throw quota();
        let bytes;
        if (data.has(part)) bytes = ownBytes(part).bytes;
        else if (part instanceof ArrayBuffer) bytes = new Uint8Array(part);
        else if (ArrayBuffer.isView(part)) bytes = new Uint8Array(part.buffer,part.byteOffset,part.byteLength);
        else {
          let text = String(part);
          if (text.length > MAX_BLOB) throw quota();
          // Stasis's guest OS is LF. The default is transparent.
          if (options.endings === 'native') text = text.replace(/\r\n|\r/g,'\n');
          bytes = encoder.encode(text);
        }
        if (size + bytes.length > MAX_BLOB) throw quota();
        size += bytes.length;
        // Copy each view now; caller-owned buffers can change later.
        chunks.push(typedArraySlice.call(bytes));
      }
      const bytes = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) { bytes.set(chunk,at); at += chunk.length; }
      data.set(this,{bytes,type:typeFor(options.type)});
    }
    get size() { return ownBytes(this).bytes.length; }
    get type() { return ownBytes(this).type; }
    slice(start = 0, end = undefined, type = '') {
      const bytes = ownBytes(this).bytes;
      const lo = offset(start,bytes.length,0), hi = Math.max(lo,offset(end,bytes.length,bytes.length));
      return new Blob([bytes.subarray(lo,hi)],{type});
    }
    stream() { const bytes=ownBytes(this).bytes;return new ReadableStream({start(c){c.enqueue(bytes);c.close();}}); }
    async arrayBuffer() { return typedArraySlice.call(ownBytes(this).bytes).buffer; }
    async bytes() { return typedArraySlice.call(ownBytes(this).bytes); }
    async text() { return decoder.decode(ownBytes(this).bytes); }
  }
  Object.defineProperty(Blob.prototype,Symbol.toStringTag,{value:'Blob',configurable:true});
  const fileData = new WeakMap();
  class File extends Blob {
    constructor(parts, name, options = {}) {
      if (arguments.length < 2) throw new TypeError('File requires parts and name');
      options = options == null ? {} : options;
      super(parts,options);
      const modified = options.lastModified === undefined ? Number(__stasisNow()) : Number(options.lastModified);
      fileData.set(this,{name:String(name),lastModified:Number.isFinite(modified)?Math.trunc(modified):0});
    }
    get name() { const v=fileData.get(this);if(!v)throw new TypeError('Illegal invocation');return v.name; }
    get lastModified() { const v=fileData.get(this);if(!v)throw new TypeError('Illegal invocation');return v.lastModified; }
    get webkitRelativePath() { return ''; }
  }
  Object.defineProperty(File.prototype,Symbol.toStringTag,{value:'File',configurable:true});
  const objectKey = value => String(value).split('#')[0];
  function getObject(value) { return urls.get(objectKey(value)) || null; }
  function createObjectURL(blob) {
    const state = ownBytes(blob);
    if (urls.size >= MAX_URLS || retainedBytes + state.bytes.length > MAX_URL_BYTES) throw quota();
    const origin = String(isolated ? globalThis.origin : (globalThis.location?.origin || 'null'));
    const url = 'blob:' + origin + '/' + uuid();
    urls.set(url,blob);retainedBytes += state.bytes.length;
    return url;
  }
  function revokeObjectURL(value) {
    const key = objectKey(value),blob=urls.get(key);
    if (blob) { urls.delete(key);retainedBytes -= ownBytes(blob).bytes.length; }
  }
  Object.defineProperty(globalThis,'Blob',{value:Blob,writable:true,configurable:true});
  Object.defineProperty(globalThis,'File',{value:File,writable:true,configurable:true});
  Object.defineProperties(URL,{
    createObjectURL:{value:createObjectURL,writable:true,configurable:true},
    revokeObjectURL:{value:revokeObjectURL,writable:true,configurable:true}
  });
  // A dedicated worker captures a locally-created script at construction;
  // revoked URLs cannot start new workers. Never pass a blob URL to egress.
  Object.defineProperty(globalThis,'__stasisReadBlobWorker',{
    value(url){const blob=getObject(url);return blob?decoder.decode(ownBytes(blob).bytes):null;}
  });
  // Local GET/HEAD only. HTTP requests still use the trusted network policy.
  const httpFetch = globalThis.fetch;
  globalThis.fetch = function(input, init) {
    if ((typeof input==='string'||input instanceof URL)&&String(input).startsWith('blob:')) {
      return Promise.resolve().then(()=>{
        if (init?.signal?.aborted) throw init.signal.reason;
        const method = String(init?.method||'GET').toUpperCase();
        if (method!=='GET'&&method!=='HEAD')throw new TypeError('Blob URLs are read-only');
        const blob = getObject(input);
        if (!blob)throw new TypeError('Object URL unavailable or revoked');
        const state = ownBytes(blob);
        // Response currently uses its own 1 MiB body bound.
        const response = new Response(method==='HEAD'?null:state.bytes,{headers:{'content-type':state.type,'content-length':String(state.bytes.length)},status:200});
        response.url=objectKey(input);
        return response;
      });
    }
    return httpFetch(input,init);
  };
  for (const ctor of [Response,Request]) {
    Object.defineProperty(ctor.prototype,'blob',{value:async function(){
      return new Blob([await this.arrayBuffer()],{type:this.headers.get('content-type')||''});
    },writable:true,configurable:true});
  }
  class ProgressEvent extends Event {
    constructor(type,init={}) {
      super(type,init);this.lengthComputable=!!init.lengthComputable;
      this.loaded=Math.max(0,Number(init.loaded)||0);this.total=Math.max(0,Number(init.total)||0);
    }
  }
  if (typeof globalThis.ProgressEvent==='undefined') globalThis.ProgressEvent=ProgressEvent;
  const readers=new WeakMap();
  function readerFor(reader) { const s=readers.get(reader);if(!s)throw new TypeError('Illegal invocation');return s; }
  function progress(reader,type,loaded=0,total=0) {
    reader.dispatchEvent(new globalThis.ProgressEvent(type,{lengthComputable:true,loaded,total}));
  }
  function dataURL(state) {
    if(state.bytes.length>4*1024*1024)throw quota();
    let encoded='';
    // The chunk multiple of 3 avoids padding in intermediate fragments.
    for(let i=0;i<state.bytes.length;i+=8190)encoded+=btoa(String.fromCharCode(...state.bytes.subarray(i,i+8190)));
    return 'data:'+(state.type||'application/octet-stream')+';base64,'+encoded;
  }
  function read(reader,blob,kind,encoding) {
    const s=readerFor(reader),bytes=ownBytes(blob);
    if(s.status===1)throw error('A read is already pending','InvalidStateError');
    if(kind==='text'&&encoding!==undefined&&!['utf-8','utf8','unicode-1-1-utf-8'].includes(String(encoding).toLowerCase()))
      throw error('Only UTF-8 is supported','NotSupportedError');
    const generation=++s.generation;
    s.status=1;s.result=null;s.error=null;
    s.timer=setTimeout(()=>{
      if(s.generation!==generation)return;
      s.timer=null;
      progress(reader,'loadstart',0,bytes.bytes.length);
      if(s.generation!==generation)return;
      try {
        s.result=kind==='text'?decoder.decode(bytes.bytes):kind==='arraybuffer'?typedArraySlice.call(bytes.bytes).buffer:dataURL(bytes);
      } catch(err) {
        if(s.generation!==generation)return;
        s.status=2;s.error=err;s.result=null;
        progress(reader,'error',0,bytes.bytes.length);
        if(s.generation===generation)progress(reader,'loadend',0,bytes.bytes.length);
        return;
      }
      progress(reader,'progress',bytes.bytes.length,bytes.bytes.length);
      if(s.generation!==generation)return;
      s.status=2;progress(reader,'load',bytes.bytes.length,bytes.bytes.length);
      if(s.generation===generation)progress(reader,'loadend',bytes.bytes.length,bytes.bytes.length);
    },0);
  }
  class FileReader extends EventTarget {
    constructor(){super();readers.set(this,{status:0,result:null,error:null,timer:null,generation:0});}
    get readyState(){return readerFor(this).status;}
    get result(){return readerFor(this).result;}
    get error(){return readerFor(this).error;}
    readAsArrayBuffer(blob){read(this,blob,'arraybuffer');}
    readAsText(blob,encoding){read(this,blob,'text',encoding);}
    readAsDataURL(blob){read(this,blob,'dataurl');}
    abort(){
      const s=readerFor(this);
      s.result=null;
      if(s.status!==1)return;
      const generation=++s.generation;
      if(s.timer!==null)clearTimeout(s.timer);
      s.timer=null;s.status=2;s.error=null;
      progress(this,'abort');
      if(s.generation===generation)progress(this,'loadend');
    }
  }
  for(const [name,v] of [['EMPTY',0],['LOADING',1],['DONE',2]]) {
    Object.defineProperty(FileReader,name,{value:v});
    Object.defineProperty(FileReader.prototype,name,{value:v});
  }
  for(const type of ['loadstart','progress','load','error','abort','loadend'])Object.defineProperty(FileReader.prototype,'on'+type,{
    configurable:true,enumerable:true,get(){return this._onHandlers?.[type]||null;},set(fn){setHandlerImpl(this,type,fn);}
  });
  Object.defineProperty(globalThis,'FileReader',{value:FileReader,writable:true,configurable:true});
}
__stasisInstallBlobRealm();
