// Snapshotable browser network surface. No host socket or transport object
// is stored in the guest. The embedder drains requests, persists the
// leased checkpoint and durable operation ledger, then performs I/O and
// explicitly delivers the result. Promise resolvers are guest heap data.
function __stasisInstallNetworkRealm(workerRealm,isolatedRealm,capturedLookup) {
  'use strict';
  const MAX_BODY = 1024 * 1024, MAX_RESPONSE = 4 * MAX_BODY, MAX_PENDING = 32, MAX_HEADERS = 64;
  const pending = new Map(), cancellations = [];
  let nextId = 1, documentBase = workerRealm ? String(globalThis.__stasisWorkerEntryURL) : isolatedRealm ? String(globalThis.location.href) : 'about:blank', documentScope = null;
  let workersEnabled = false;
  const MAX_LARGE_RESPONSE=32*1024*1024,MAX_LARGE_TOTAL=64*1024*1024;
  let largeFingerprint=null,largeResources=new Map(),largeUsed=new Set(),largeBytes=0;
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
  function decode(bytes) { return new TextDecoder().decode(Uint8Array.from(bytes)); }
  class TextEncoder {
    get encoding(){return 'utf-8';}
    encode(input=''){return Uint8Array.from(utf8(input));}
    encodeInto(input,destination){
      if(!(destination instanceof Uint8Array))throw new TypeError('Expected Uint8Array destination');
      let read=0,written=0;
      for(const char of String(input)){const bytes=utf8(char);if(written+bytes.length>destination.length)break;destination.set(bytes,written);written+=bytes.length;read+=char.length;}
      return {read,written};
    }
  }
  // Snapshotable WHATWG UTF-8 and UTF-16 decoders. Byte-order selection
  // matters for editors that serialize rendered text via Uint16Array.
  // Streaming retains at most 3 bytes and a single BOM-recognition bit.
  const decoderLabels=new Map();
  for(const name of ['utf-8','utf8','unicode-1-1-utf-8','unicode11utf8','unicode20utf8','x-unicode20utf8'])decoderLabels.set(name,'utf-8');
  for(const name of ['utf-16','utf-16le','csunicode','iso-10646-ucs-2','ucs-2','unicode','unicodefeff'])decoderLabels.set(name,'utf-16le');
  for(const name of ['utf-16be','unicodefffe'])decoderLabels.set(name,'utf-16be');
  class TextDecoder {
    constructor(label='utf-8',options={}){
      const encoding=decoderLabels.get(String(label).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g,'').toLowerCase());
      if(!encoding)throw new RangeError('Unsupported text encoding');
      this._encoding=encoding;this._fatal=!!options?.fatal;this._ignoreBOM=!!options?.ignoreBOM;this._pending=[];this._bomSeen=false;
    }
    get encoding(){return this._encoding;}get fatal(){return this._fatal;}get ignoreBOM(){return this._ignoreBOM;}
    decode(input,options={}){
      let bytes;
      if(input===undefined)bytes=new Uint8Array(0);
      else if(input instanceof ArrayBuffer)bytes=new Uint8Array(input);
      else if(ArrayBuffer.isView(input))bytes=new Uint8Array(input.buffer,input.byteOffset,input.byteLength);
      else throw new TypeError('Expected buffer source');
      const stream=!!options?.stream;
      if(this._pending.length){
        const joined=new Uint8Array(this._pending.length+bytes.length);
        joined.set(this._pending);joined.set(bytes,this._pending.length);bytes=joined;this._pending=[];
      }
      let out='',index=0;
      const emit=cp=>{if(!this._bomSeen){this._bomSeen=true;if(cp===0xfeff&&!this._ignoreBOM)return;}out+=String.fromCodePoint(cp);};
      const invalid=()=>{if(this._fatal)throw new TypeError('Invalid byte sequence for '+this._encoding);emit(0xfffd);};
      const incomplete=start=>{if(stream){this._pending=Array.from(bytes.subarray(start));index=bytes.length;}else{invalid();index=bytes.length;}};
      try{
        if(this._encoding==='utf-8'){
          while(index<bytes.length){
            const start=index,a=bytes[index++];if(a<128){emit(a);continue;}
            let count,cp,min=128,max=191;
            if(a>=194&&a<=223){count=1;cp=a&31;}
            else if(a>=224&&a<=239){count=2;cp=a&15;if(a===224)min=160;if(a===237)max=159;}
            else if(a>=240&&a<=244){count=3;cp=a&7;if(a===240)min=144;if(a===244)max=143;}
            else{invalid();continue;}
            let complete=true;
            for(let j=0;j<count;j++){
              if(index===bytes.length){incomplete(start);complete=false;break;}
              const b=bytes[index];if(b<min||b>max){invalid();complete=false;break;}
              index++;cp=(cp<<6)|(b&63);min=128;max=191;
            }
            if(complete)emit(cp);
          }
        }else{
          const little=this._encoding==='utf-16le';
          const unit=at=>little?bytes[at]|(bytes[at+1]<<8):(bytes[at]<<8)|bytes[at+1];
          while(index<bytes.length){
            const start=index;if(index+1>=bytes.length){incomplete(start);break;}
            const a=unit(index);index+=2;
            if(a>=0xd800&&a<=0xdbff){
              if(index+1>=bytes.length){incomplete(start);break;}
              const b=unit(index);if(b<0xdc00||b>0xdfff){invalid();continue;}
              index+=2;emit(0x10000+((a-0xd800)<<10)+(b-0xdc00));
            }else if(a>=0xdc00&&a<=0xdfff)invalid();
            else emit(a);
          }
        }
      }catch(error){this._pending=[];this._bomSeen=false;throw error;}
      if(!stream){this._pending=[];this._bomSeen=false;}
      return out;
    }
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
  // Bounded, snapshotable byte-stream subset. Queues, promises and
  // decompression buffers are guest heap objects, not host handles.
  const MAX_STREAM_BYTES = 32 * 1024 * 1024, MAX_STREAM_CHUNKS = 4096;
  function binaryView(value) {
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
    throw new TypeError('Expected binary stream chunk');
  }
  function joinBytes(chunks,total) {
    const out=new Uint8Array(total);let at=0;
    for(const chunk of chunks){out.set(chunk,at);at+=chunk.length;}return out;
  }
  class ReadableStream {
    constructor(source={}) {
      if(source.type!==undefined)throw new TypeError('BYOB streams are not implemented');
      this._source=source;this._queue=[];this._waiting=[];this._queued=0;this._state='open';this._error=null;this._reader=null;this._pulling=false;this._started=false;this._onRead=null;
      const self=this;
      this._controller={enqueue(chunk){self._enqueue(chunk)},close(){self._close()},error(e){self._fail(e)},get desiredSize(){return self._state==='open'?MAX_STREAM_BYTES-self._queued:0}};
      try{this._start=Promise.resolve(source.start?.(this._controller)).then(()=>{this._started=true;this._pull()},e=>this._fail(e));}catch(e){this._fail(e);this._start=Promise.resolve();}
    }
    get locked(){return this._reader!==null;}
    _enqueue(chunk){
      if(this._state!=='open')throw new TypeError('Stream is not readable');
      const bytes=binaryView(chunk);
      if(bytes.byteLength>MAX_STREAM_BYTES||this._queued+bytes.byteLength>MAX_STREAM_BYTES||this._queue.length>=MAX_STREAM_CHUNKS){const err=new RangeError('Stream queue exceeds limit');this._fail(err);throw err;}
      const copy=bytes.slice();
      if(this._waiting.length)this._waiting.shift().resolve({value:copy,done:false});
      else {this._queue.push(copy);this._queued+=copy.length;}
    }
    _close(){if(this._state!=='open')return;this._state='closed';if(!this._queue.length)for(const p of this._waiting.splice(0))p.resolve({value:undefined,done:true});}
    _fail(e){if(this._state!=='open')return;this._state='errored';this._error=e;this._queue=[];this._queued=0;for(const p of this._waiting.splice(0))p.reject(e);}
    _pull(){
      if(!this._started||this._pulling||this._state!=='open'||!this._waiting.length||typeof this._source.pull!=='function')return;
      this._pulling=true;
      const prior=this._waiting.length;
      Promise.resolve().then(()=>this._source.pull(this._controller)).then(()=>{this._pulling=false;if(this._waiting.length<prior)this._pull()},e=>{this._pulling=false;this._fail(e)});
    }
    _read(){
      this._onRead?.();
      if(this._queue.length){const value=this._queue.shift();this._queued-=value.length;return Promise.resolve({value,done:false});}
      if(this._state==='closed')return Promise.resolve({value:undefined,done:true});
      if(this._state==='errored')return Promise.reject(this._error);
      if(this._waiting.length>=MAX_STREAM_CHUNKS)return Promise.reject(new RangeError('Too many pending reads'));
      return new Promise((resolve,reject)=>{this._waiting.push({resolve,reject});this._pull()});
    }
    getReader(options={}){
      if(options.mode!==undefined||this.locked)throw new TypeError('Stream is locked or unsupported reader mode');
      const self=this;let released=false;
      const reader={read(){if(released)return Promise.reject(new TypeError('Reader released'));return self._read();},
        async cancel(reason){if(released)throw new TypeError('Reader released');return self._cancel(reason);},
        releaseLock(){if(self._waiting.length)throw new TypeError('Pending reads');released=true;if(self._reader===reader)self._reader=null;}};
      this._reader=reader;return reader;
    }
    async _cancel(reason){this._onRead?.();if(this._state==='errored')throw this._error;this._queue=[];this._queued=0;this._close();await this._source.cancel?.(reason);}
    cancel(reason){if(this.locked)return Promise.reject(new TypeError('Stream is locked'));return this._cancel(reason);}
    pipeThrough(transform){
      if(!transform||!(transform.readable instanceof ReadableStream)||typeof transform.writable?.getWriter!=='function')throw new TypeError('Expected transform stream');
      const reader=this.getReader(),writer=transform.writable.getWriter();
      (async()=>{try{while(true){let p=await reader.read();if(p.done)break;await writer.write(p.value);}await writer.close();}catch(e){try{await writer.abort(e)}catch(_){}}finally{reader.releaseLock();writer.releaseLock?.();}})();
      return transform.readable;
    }
  }

  // RFC 1951/1952 gzip member decoding; bounded output and strict trailer
  // size+CRC verification. No host callbacks, WebAssembly extension or
  // platform zlib dependency. Huffman tables use reversed wire bit order.
  const gzipCrcTable=(()=>{
    const table=new Uint32Array(256);
    for(let i=0;i<256;i++){let c=i;for(let j=0;j<8;j++)c=c&1?(c>>>1)^0xedb88320:c>>>1;table[i]=c;}
    return table;
  })();
  function gzipCrc(bytes,start,end){let c=0xffffffff;for(let i=start;i<end;i++)c=(c>>>8)^gzipCrcTable[(c^bytes[i])&255];return (c^0xffffffff)>>>0;}
  function gunzip(input) {
    const bad=()=>{throw new TypeError('Invalid or truncated gzip data')};
    const n=input.length;let pos=0,count=0,out=new Uint8Array(Math.min(MAX_STREAM_BYTES,Math.max(1024,n*2)));
    if(n<18)bad();
    const need=k=>{if(pos+k>n)bad()};
    const u16=()=>{need(2);const v=input[pos]|input[pos+1]<<8;pos+=2;return v;};
    const u32=()=>{need(4);const v=(input[pos]|input[pos+1]<<8|input[pos+2]<<16|input[pos+3]<<24)>>>0;pos+=4;return v;};
    function grow(add){const need=count+add;if(need>MAX_STREAM_BYTES)throw new RangeError('Decompressed data exceeds 32 MiB');if(need>out.length){let next=new Uint8Array(Math.min(MAX_STREAM_BYTES,Math.max(need,out.length*2)));next.set(out.subarray(0,count));out=next;}}
    const lengths=[3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
    const distances=[1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
    function table(lens){
      const sizes=new Uint16Array(16),next=new Uint16Array(16);let max=0;
      for(const len of lens){if(len>15)bad();if(len){sizes[len]++;max=Math.max(max,len)}}
      if(!max)return {max:0,values:null};
      let available=1,code=0;
      for(let len=1;len<=max;len++){available=available*2-sizes[len];if(available<0)bad();code=(code+(sizes[len-1]||0))<<1;next[len]=code;}
      const values=new Uint32Array(1<<max);
      for(let sym=0;sym<lens.length;sym++){const len=lens[sym];if(!len)continue;let code=next[len]++,rev=0;for(let b=0;b<len;b++){rev=(rev<<1)|(code&1);code>>>=1;}for(let i=rev;i<values.length;i+=1<<len)values[i]=(sym<<4)|len;}
      return {max,values};
    }
    const literalFixed=table(Array.from({length:288},(_,i)=>i<144?8:i<256?9:i<280?7:8));
    const distFixed=table(new Array(32).fill(5));
    while(pos<n) {
      const head=pos;need(10);if(input[pos++]!==31||input[pos++]!==139||input[pos++]!==8)bad();const flag=input[pos++];if(flag&0xe0)bad();pos+=6;
      if(flag&4){const extra=u16();need(extra);pos+=extra;}
      for(const mask of [8,16])if(flag&mask){do{need(1);}while(input[pos++]!==0);}
      if(flag&2){const crc=gzipCrc(input,head,pos)&65535;if(u16()!==crc)bad();}
      const memberStart=count;
      let bits=0,hold=0;
      function fill(k){while(bits<k){if(pos===n)bad();hold|=input[pos++]<<bits;bits+=8;}}
      function take(k){if(!k)return 0;fill(k);const v=hold&((1<<k)-1);hold>>>=k;bits-=k;return v;}
      function symbol(t){if(!t.max)bad();fill(t.max);const v=t.values[hold&((1<<t.max)-1)],len=v&15;if(!len)bad();hold>>>=len;bits-=len;return v>>>4;}
      function align(){const drop=bits&7;hold>>>=drop;bits-=drop;}
      let final;
      do {
        final=take(1);const kind=take(2);
        if(kind===0){align();const len=take(16),inv=take(16);if((len^65535)!==inv)bad();grow(len);for(let i=0;i<len;i++)out[count++]=take(8);continue;}
        let lt,dt;
        if(kind===1){lt=literalFixed;dt=distFixed;}
        else if(kind===2){
          const hlit=take(5)+257,hdist=take(5)+1,hclen=take(4)+4;if(hlit>286||hdist>32)bad();
          const codeOrder=[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
          const cl=new Uint8Array(19);for(let j=0;j<hclen;j++)cl[codeOrder[j]]=take(3);const ct=table(cl),lens=[];
          while(lens.length<hlit+hdist){let c=symbol(ct);if(c<16){lens.push(c);continue;}let rep,val;if(c===16){if(!lens.length)bad();rep=take(2)+3;val=lens[lens.length-1];}else if(c===17){rep=take(3)+3;val=0;}else if(c===18){rep=take(7)+11;val=0;}else bad();if(lens.length+rep>hlit+hdist)bad();while(rep--)lens.push(val);}
          if(!lens[256])bad();lt=table(lens.slice(0,hlit));dt=table(lens.slice(hlit));
        } else bad();
        while(true){const sym=symbol(lt);if(sym<256){grow(1);out[count++]=sym;continue;}if(sym===256)break;const l=sym-257;if(l<0||l>=lengths.length)bad();
          const len=lengths[l]+take(l<8||l===28?0:((l-4)>>>2));const d=symbol(dt);if(d>=30)bad();const dist=distances[d]+take(d<4?0:(d>>>1)-1);
          if(dist>count-memberStart)bad();grow(len);for(let i=0;i<len;i++){out[count]=out[count-dist];count++;}
        }
      }while(!final);
      align();pos-=bits>>>3; // bytes fetched ahead by the lookup table belong to trailer
      const crc=u32(),size=u32();if(size!==((count-memberStart)>>>0)||crc!==gzipCrc(out,memberStart,count))bad();
    }
    return out.slice(0,count);
  }
  class DecompressionStream {
    constructor(format){
      if(format!=='gzip')throw new TypeError('Only bounded gzip decompression is supported');
      let controller,locked=false,closed=false,total=0,chunks=[];
      this.readable=new ReadableStream({start(c){controller=c;}});
      const readable=this.readable;
      this.writable={get locked(){return locked},getWriter(){
        if(locked)throw new TypeError('Writer locked');locked=true;
        return {async write(value){if(closed)throw new TypeError('Writer closed');const v=binaryView(value);if(total+v.byteLength>MAX_STREAM_BYTES||chunks.length>=MAX_STREAM_CHUNKS)throw new RangeError('Compressed stream exceeds limit');chunks.push(v.slice());total+=v.byteLength;},
          async close(){if(closed)throw new TypeError('Writer closed');closed=true;await readable._start;try{const decoded=gunzip(joinBytes(chunks,total));chunks=[];controller.enqueue(decoded);controller.close();}catch(e){chunks=[];controller.error(e);throw e;}},
          async abort(reason){closed=true;chunks=[];await readable._start;controller.error(reason);},
          releaseLock(){locked=false;}};
      }};
    }
  }
  async function consumeStream(stream){
    if(stream.locked)throw new TypeError('Body stream is locked');const r=stream.getReader(),chunks=[];let total=0;
    try{while(true){const p=await r.read();if(p.done)break;const b=binaryView(p.value);if(total+b.length>MAX_STREAM_BYTES||chunks.length>=MAX_STREAM_CHUNKS)throw new RangeError('Stream body exceeds limit');chunks.push(b);total+=b.length;}return joinBytes(chunks,total);}catch(e){try{await r.cancel(e)}catch(_){}throw e;}finally{r.releaseLock();}
  }

  class Body {
    get body() {
      if(!this._bodyStream&&this._bytes!==null){
        const bytes=Uint8Array.from(this._bytes),self=this;
        this._bodyStream=new ReadableStream({start(c){c.enqueue(bytes);c.close();}});
        this._bodyStream._onRead=()=>{self.bodyUsed=true;};
      }
      return this._bodyStream||null;
    }
    async _consume() {
      if (this.bodyUsed) throw new TypeError('Body already consumed');
      if(this._bodyStream){if(this._bodyStream.locked)throw new TypeError('Body stream is locked');this.bodyUsed=true;return consumeStream(this._bodyStream);}
      if (this._bytes !== null) this.bodyUsed = true;
      return this._bytes || [];
    }
    async text() { return decode(await this._consume()); }
    async json() { return JSON.parse(await this.text()); }
    async arrayBuffer() { const bytes=await this._consume();return bytes instanceof Uint8Array?bytes.buffer:Uint8Array.from(bytes).buffer; }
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
      if (previous && (previous.bodyUsed||previous._bodyStream?.locked) && options.body === undefined) throw new TypeError('Body already consumed');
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
      this._bodyStream=body instanceof ReadableStream?body:null;
      if(this._bodyStream?.locked)throw new TypeError('Body stream is locked');
      this._bytes=this._bodyStream?null:bodyBytes(body, this.headers);
      if(this._bodyStream){const self=this;this._bodyStream._onRead=()=>{self.bodyUsed=true;};}
      this.url = ''; this.redirected = false; this.type = 'default'; this.bodyUsed = false;
    }
    get ok() { return this.status >= 200 && this.status < 300; }
    clone() {
      if (this.bodyUsed || this._bodyStream?.locked) throw new TypeError('Body already consumed or locked');
      if(this._bodyStream && this._bytes===null)throw new TypeError('Cloning streaming responses is not implemented');
      const r = Object.create(Response.prototype);
      Object.assign(r, this, { headers: new Headers(this.headers), _bodyStream:null, _bytes: this._bytes === null ? null : this._bytes.slice() });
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
    constructor() { super(); this.aborted = false; this.reason = undefined; this.onabort = null; abortGraph.set(this,{composite:false,sources:new Set(),dependents:new Set()}); }
    throwIfAborted() { if (this.aborted) throw this.reason; }
    static abort(reason) { const c = new AbortController(); c.abort(reason); return c.signal; }
    static timeout(ms) {
      const c = new AbortController(); setTimeout(() => c.abort(new DOMException('Request timed out','TimeoutError')), ms); return c.signal;
    }
    static any(signals) {
      const input=Array.from(signals);
      if(input.some(s=>!abortGraph.has(s)))throw new TypeError('Signal must be an AbortSignal');
      const result=new AbortSignal();
      const aborted=input.find(s=>s.aborted);
      if(aborted){result.aborted=true;result.reason=aborted.reason;return result;}
      const state=abortGraph.get(result);state.composite=true;
      // Link directly to the original sources, not via event listeners on
      // intermediate signals. Insertion order is the abort event order.
      for(const s of input){
        const sourceState=abortGraph.get(s);
        for(const source of sourceState.composite?sourceState.sources:[s]){
          if(state.sources.has(source))continue;
          state.sources.add(source);abortGraph.get(source).dependents.add(result);
        }
      }
      return result;
    }
  }
  // Private guest-owned dependency graph. Detach completed links, including
  // links to other sources, before any author callback can reenter abort().
  const abortGraph=new WeakMap();
  function unlinkAbortSignal(signal){
    const state=abortGraph.get(signal);
    for(const source of state.sources)abortGraph.get(source).dependents.delete(signal);
    state.sources.clear();state.dependents.clear();
  }
  class AbortController {
    constructor() { this.signal = new AbortSignal(); }
    abort(reason) {
      const s = this.signal;
      if (s.aborted) return;
      s.aborted=true;s.reason=reason===undefined?new DOMException('Request aborted','AbortError'):reason;
      const dependents=[];
      for(const dependent of abortGraph.get(s).dependents){
        if(dependent.aborted)continue;
        dependent.aborted=true;dependent.reason=s.reason;dependents.push(dependent);
      }
      unlinkAbortSignal(s);
      for(const dependent of dependents)unlinkAbortSignal(dependent);
      s.dispatchEvent(new Event('abort'));
      for(const dependent of dependents)dependent.dispatchEvent(new Event('abort'));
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
  function completeRaw(value,buffer) {
    if(workerRealm||isolatedRealm||!value||!(buffer instanceof ArrayBuffer))return false;
    pruneClosedWorkers();
    const e=pending.get(value.sequence),r=largeResources.get(value.url);
    if(!e||e.state!=='leased'||e.request.worker)return false;
    if(e.request.url!==value.url||e.request.method!=='GET'||!r||largeUsed.has(value.url)||
       value.fingerprint!==largeFingerprint||r[0]!==buffer.byteLength||r[1]!==value.digest||
       buffer.byteLength<=MAX_RESPONSE||buffer.byteLength>MAX_LARGE_RESPONSE||
       largeBytes+buffer.byteLength>MAX_LARGE_TOTAL||value.status!==200||value.redirected){
      forget(e);e.reject(error('TypeError','Network request failed: invalid-response'));return true;
    }
    // Count inbound bytes once per immutable resource per durable tab, even
    // after consumption or restore. Host performs independent digest check.
    largeUsed.add(value.url);largeBytes+=buffer.byteLength;
    forget(e);
    try{
      const response=Object.create(Response.prototype);
      Object.assign(response,{status:200,statusText:value.statusText||'',headers:new Headers(value.headers||[]),
        _bytes:new Uint8Array(buffer),url:value.url,redirected:false,type:value.type==='cors'?'cors':'basic',bodyUsed:false});
      response.headers.delete('set-cookie');response.headers.delete('set-cookie2');e.resolve(response);
    }catch(ex){e.reject(ex);}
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

  Object.assign(globalThis, {Headers,Request,Response,ReadableStream,DecompressionStream,AbortSignal,AbortController,XMLHttpRequest,fetch:requestFetch});
  Object.assign(globalThis,{TextEncoder,TextDecoder});
  if(isolatedRealm) {
    const deny=()=>{throw new DOMException('This isolated realm has no ambient external I/O','SecurityError');};
    globalThis.fetch=(input,options)=>Promise.resolve().then(()=>{
      if(typeof capturedLookup!=='function')throw new DOMException('Frame network disabled','SecurityError');
      let req;try{req=new Request(input,options);}catch(_){return deny();}
      req.signal.throwIfAborted();
      if(req.method!=='GET'||req.credentials==='include'||req._bytes!==null||Array.from(req.headers).length)deny();
      const value=capturedLookup(req.url,req.mode);
      if(!value)deny();
      if(typeof value.bodyBase64!=='string'||value.bodyBase64.length>Math.ceil(MAX_RESPONSE/3)*4)deny();
      const binary=atob(value.bodyBase64);
      if(binary.length>MAX_RESPONSE)deny();
      const bytes=new Uint8Array(binary.length);
      for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
      // Capture stores decoded bytes. Each Response receives an independent
      // body and header copy, without any native broker or lease.
      const r=Object.create(Response.prototype);
      Object.assign(r,{status:200,statusText:'OK',headers:new Headers(value.headers),_bytes:bytes,
        url:value.url,redirected:false,type:value.type,bodyUsed:false});
      return r;
    });
    globalThis.XMLHttpRequest=class {constructor(){deny();}};
    return;
  }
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
    __stasisNetworkContext:{value:()=>({document:documentBase,scope:documentScope,largeFingerprint})},
    __stasisNetworkLargeAvailable:{value:(sequence,url)=>{const e=pending.get(sequence);return !!e&&e.state==='leased'&&!e.request.worker&&e.request.url===url&&largeResources.has(url)&&!largeUsed.has(url);}},
    __stasisNetworkCompleteRaw:{value:completeRaw},
    __stasisNetworkConfigure:{value:(value,scope,enableWorkers=false,fingerprint=null,resources=[])=>{
      pruneClosedWorkers();
      if(pending.size||cancellations.length)throw new TypeError('Cannot change document URL with pending requests or cancellations');
      if(!Array.isArray(resources)||resources.length>2||!(fingerprint===null&&resources.length===0||typeof fingerprint==='string'&&/^[0-9a-f]{64}$/.test(fingerprint)&&resources.length))throw new TypeError('Invalid large body policy');
      let total=0;const picked=new Map();
      for(const r of resources){if(!Array.isArray(r)||r.length!==3||typeof r[0]!=='string'||!Number.isInteger(r[1])||r[1]<=MAX_RESPONSE||r[1]>MAX_LARGE_RESPONSE||typeof r[2]!=='string'||!(/^[0-9a-f]{64}$/).test(r[2])||picked.has(r[0]))throw new TypeError('Invalid large body resource');total+=r[1];picked.set(r[0],[r[1],r[2]]);}
      if(total>MAX_LARGE_TOTAL)throw new TypeError('Large binary aggregate exceeds limit');
      const sameScope=documentBase===String(value)&&documentScope===String(scope);
      if((sameScope&&largeFingerprint!==fingerprint)||(largeFingerprint!==null&&(!sameScope||largeFingerprint!==fingerprint)))throw new TypeError('Cannot change large binary policy or durable document scope in an admitted guest');
      if(!sameScope){largeUsed=new Set();largeBytes=0;}
      largeFingerprint=fingerprint;largeResources=picked;
      documentBase=String(value);documentScope=String(scope);workersEnabled=enableWorkers===true;
      const u=new URL(documentBase);
      Object.assign(location,{href:documentBase,origin:u.origin,protocol:u.protocol,host:u.host,hostname:u.hostname,pathname:u.pathname,search:u.search});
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
