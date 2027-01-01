// Main-realm WebSocket adapter. All I/O is performed by a separately trusted
// embedder. Operations/events and DOM listeners live in the snapshot; a
// leased connection is not implicitly reconnected or re-sent after restore.
(() => {
  const MAX_SOCKETS=8, MAX_SENDS=64, MAX_MESSAGE=1024*1024, MAX_BUFFER=4*1024*1024;
  const CONNECTING=0, OPEN=1, CLOSING=2, CLOSED=3;
  const token=/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
  const brand=new WeakMap(), sockets=new Map(), operations=new Map();
  let nextSocket=1,nextOperation=1,scope=null,documentURL=null,authority=null,pendingBytes=0;
  const enc=new TextEncoder(), utf8=enc.encode.bind(enc), toWellFormed=String.prototype.toWellFormed;
  const nativeSetTimeout=setTimeout, nativeBtoa=btoa,nativeAtob=atob, nativeApply=Reflect.apply;
  const nativeBlob=Blob, blobRead=Blob.prototype.arrayBuffer,blobSize=Object.getOwnPropertyDescriptor(Blob.prototype,'size').get;
  const nativeThen=Promise.prototype.then, dispatch=EventTarget.prototype.dispatchEvent;
  const usv=s=>{if(typeof s==='symbol')throw new TypeError('Cannot convert Symbol to string');const v=String(s);return toWellFormed?nativeApply(toWellFormed,v,[]):v.replace(/[\uD800-\uDFFF]/gu,c=>c.length===1?'\ufffd':c);};
  const validId=n=>Number.isSafeInteger(n)&&n>0;
  const error=(name,message)=>new DOMException(message,name);
  function state(socket){const s=brand.get(socket);if(!s)throw new TypeError('Illegal invocation');return s;}
  function address(value){
    if(arguments.length===0)throw new TypeError('WebSocket URL required');
    let text=usv(value).trim(),u;
    if(text.length>8192||/[\x00-\x20\x7f\\#]/.test(text))throw error('SyntaxError','Invalid WebSocket URL');
    const base=globalThis.document?.baseURI;
    try{u=new URL(text,/^https?:\/\//i.test(base||'')?base:documentURL||location.href);}catch(_){throw error('SyntaxError','Invalid WebSocket URL');}
    let protocol=u.protocol;
    if(protocol==='http:')protocol='ws:';else if(protocol==='https:')protocol='wss:';
    if(!['ws:','wss:'].includes(protocol)||!u.host||u.host.includes('@')||u.hash)throw error('SyntaxError','Invalid WebSocket URL');
    // Preserve the parsed query string, not a reserialized URLSearchParams.
    // Host validates/canonicalizes against an exact trusted URL allowlist.
    const host=u.host.toLowerCase().replace(protocol==='ws:'?/:80$/:/:443$/,'');
    if(!host)throw error('SyntaxError','Invalid WebSocket host');
    return {url:protocol+'//'+host+(u.pathname||'/')+u.search,origin:protocol+'//'+host};
  }
  function protocols(value){
    if(value===undefined)return [];
    const result=[];
    const sequence=value!==null&&(typeof value==='object'||typeof value==='function')&&typeof value[Symbol.iterator]==='function';
    for(const candidate of sequence?value:[value]){if(result.length>=16)throw error('SyntaxError','Too many WebSocket subprotocols');result.push(usv(candidate));}
    if(new Set(result).size!==result.length||result.some(x=>x.length>256||!token.test(x)))throw error('SyntaxError','Invalid or duplicate WebSocket subprotocol');
    return result;
  }
  function enqueue(s,kind,extra={}){
    if(!validId(nextOperation))throw error('QuotaExceededError','WebSocket sequence exhausted');
    const op={id:nextOperation++,socketId:s.id,scope,document:documentURL,url:s.url,kind,state:'queued',ready:true,...extra};
    operations.set(op.id,op);return op;
  }
  function forget(op,ack){
    if(!operations.delete(op.id))return;
    if(op.kind==='send'){
      pendingBytes-=op.bytes;
      const s=sockets.get(op.socketId);
      if(ack&&s)s.buffered=Math.max(0,s.buffered-op.bytes);
    }
  }
  function emit(socket,event){try{nativeApply(dispatch,socket,[event]);}catch(err){try{console.error('WebSocket listener error:',String(err));}catch(_){}}}
  function closeEvent(socket,init){emit(socket,new CloseEvent('close',init));}
  function fail(s){
    if(s.readyState===CLOSED)return;
    s.readyState=CLOSED;sockets.delete(s.id);
    for(const op of operations.values())if(op.socketId===s.id)forget(op,false);
    emit(s.socket,new Event('error'));closeEvent(s.socket,{code:1006,wasClean:false});
  }
  function deferFailure(s){
    if(s.readyState===CLOSED)return;
    s.readyState=CLOSING;
    nativeSetTimeout(()=>fail(s),0);
  }
  function decode64(s){
    if(typeof s!=='string'||s.length>Math.ceil(MAX_MESSAGE/3)*4||!(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)))throw error('DataError','Invalid WebSocket binary data');
    const binary=nativeAtob(s);if(binary.length>MAX_MESSAGE||nativeBtoa(binary)!==s)throw error('DataError','Invalid WebSocket binary data');
    const bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);return bytes;
  }
  function encode64(bytes){let result='';for(let i=0;i<bytes.length;i+=8190)result+=nativeBtoa(String.fromCharCode(...bytes.subarray(i,i+8190)));return result;}
  function blobBytes(value){try{return nativeApply(blobSize,value,[]);}catch(_){return null;}}
  function reserveSend(s,data){
    let encoding,payload,size,blob=null;
    const n=blobBytes(data);
    if(n!==null){size=n;encoding='base64';blob=data;}
    else if(data instanceof ArrayBuffer||ArrayBuffer.isView(data)){
      const length=data.byteLength;if(length>MAX_MESSAGE)throw error('QuotaExceededError','WebSocket message exceeds limit');
      const bytes=data instanceof ArrayBuffer?new Uint8Array(data):new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
      size=bytes.byteLength;encoding='base64';payload=encode64(bytes);
    }else{payload=usv(data);if(payload.length>MAX_MESSAGE)throw error('QuotaExceededError','WebSocket message exceeds limit');size=utf8(payload).length;encoding='text';}
    if(size>MAX_MESSAGE)throw error('QuotaExceededError','WebSocket message exceeds limit');
    if(s.readyState!==OPEN){s.buffered=Math.min(Number.MAX_SAFE_INTEGER,s.buffered+size);return;}
    const sendCount=[...operations.values()].filter(x=>x.kind==='send').length;
    if(sendCount>=MAX_SENDS||pendingBytes+size>MAX_BUFFER)throw error('QuotaExceededError','WebSocket send queue exceeds limit');
    s.buffered+=size;pendingBytes+=size;
    const op=enqueue(s,'send',{encoding,payload:blob===null?payload:null,bytes:size,ready:blob===null});
    if(blob!==null){
      try{nativeApply(nativeThen,nativeApply(blobRead,blob,[]),[value=>{
        if(!operations.has(op.id))return;
        try{const bytes=new Uint8Array(value);if(bytes.length!==size)throw new TypeError('Blob size changed');op.payload=encode64(bytes);op.ready=true;}
        catch(_){forget(op,false);deferFailure(s);}
      },()=>{forget(op,false);deferFailure(s);}]);}catch(_){forget(op,false);deferFailure(s);}
    }
  }
  const closeBrand=new WeakMap();
  function closeState(event){const s=closeBrand.get(event);if(!s)throw new TypeError('Illegal invocation');return s;}
  class CloseEvent extends Event{
    constructor(type,init={}){if(arguments.length<1)throw new TypeError('CloseEvent requires type');init=init??{};super(type,init);closeBrand.set(this,{code:(Number(init.code)||0)&65535,reason:usv(init.reason??''),wasClean:!!init.wasClean});}
    get code(){return closeState(this).code;}get reason(){return closeState(this).reason;}get wasClean(){return closeState(this).wasClean;}
  }
  Object.defineProperty(CloseEvent.prototype,Symbol.toStringTag,{value:'CloseEvent',configurable:true});
  class WebSocket extends EventTarget {
    constructor(url,offered=undefined){
      if(arguments.length<1)throw new TypeError('WebSocket URL required');
      super();const a=address(url),p=protocols(offered);
      if(sockets.size>=MAX_SOCKETS||!validId(nextSocket))throw error('QuotaExceededError','WebSocket capacity exceeded');
      const s={id:nextSocket++,socket:this,url:a.url,origin:a.origin,offered:p,protocol:'',extensions:'',readyState:CONNECTING,binaryType:'blob',buffered:0,lastEvent:0,opened:false};
      brand.set(this,s);sockets.set(s.id,s);
      // A valid URL may be created before host configuration, but its actual
      // connection is denied asynchronously. Never invent an open event.
      if(scope===null){nativeSetTimeout(()=>fail(s),0);return;}
      enqueue(s,'open',{protocols:p});
    }
    get url(){return state(this).url;}get readyState(){return state(this).readyState;}
    get protocol(){return state(this).protocol;}get extensions(){return state(this).extensions;}
    get bufferedAmount(){return state(this).buffered;}
    get binaryType(){return state(this).binaryType;}
    set binaryType(value){const s=state(this),v=String(value);if(v==='blob'||v==='arraybuffer')s.binaryType=v;}
    send(data){const s=state(this);if(arguments.length<1)throw new TypeError('WebSocket.send requires data');if(s.readyState===CONNECTING)throw error('InvalidStateError','WebSocket is connecting');reserveSend(s,data);}
    close(code=undefined,reason=''){
      const s=state(this),r=usv(reason);
      if(code!==undefined){code=Number(code);if(!Number.isInteger(code)||(code!==1000&&(code<3000||code>4999)))throw error('InvalidAccessError','Invalid WebSocket close code');}
      if(utf8(r).length>123)throw error('SyntaxError','WebSocket close reason exceeds 123 bytes');
      if(s.readyState===CLOSING||s.readyState===CLOSED)return;
      if(s.readyState===CONNECTING){
        const open=[...operations.values()].find(x=>x.socketId===s.id&&x.kind==='open');
        if(!open||open.state==='queued'){if(open)forget(open,false);deferFailure(s);return;}
      }
      s.readyState=CLOSING;enqueue(s,'close',{code:code===undefined?null:code,reason:r});
    }
  }
  for(const key of ['url','readyState','protocol','extensions','bufferedAmount','binaryType','send','close'])Object.defineProperty(WebSocket.prototype,key,{...Object.getOwnPropertyDescriptor(WebSocket.prototype,key),enumerable:true});
  for(const key of ['code','reason','wasClean'])Object.defineProperty(CloseEvent.prototype,key,{...Object.getOwnPropertyDescriptor(CloseEvent.prototype,key),enumerable:true});
  Object.defineProperty(WebSocket.prototype,Symbol.toStringTag,{value:'WebSocket',configurable:true});
  for(const [name,n] of Object.entries({CONNECTING,OPEN,CLOSING,CLOSED}))for(const object of [WebSocket,WebSocket.prototype])Object.defineProperty(object,name,{value:n,enumerable:true});
  for(const type of ['open','message','error','close'])Object.defineProperty(WebSocket.prototype,'on'+type,{configurable:true,enumerable:true,get(){state(this);return this._onHandlers?.[type]||null;},set(fn){state(this);setHandlerImpl(this,type,fn);}});
  Object.defineProperties(globalThis,{WebSocket:{value:WebSocket,writable:true,configurable:true},CloseEvent:{value:CloseEvent,writable:true,configurable:true},
    __stasisWebSocketConfigure:{value:(doc,tab,policyFingerprint)=>{
      if(sockets.size||operations.size)throw error('InvalidStateError','Cannot reconfigure live WebSockets');
      documentURL=String(doc);scope=String(tab);authority=String(policyFingerprint);return true;
    }},
    __stasisWebSocketContext:{value:()=>({document:documentURL,scope,authority})},
    __stasisWebSocketDrain:{value:()=>{
      const result=[],blocked=new Set();
      for(const op of operations.values())if(op.state==='queued'){
        if(blocked.has(op.socketId))continue;
        if(!op.ready||result.length>=16){blocked.add(op.socketId);continue;}
        // Drain bounded message/operation batches, preserving each socket's
        // enqueue order. Public API caller must persist lease + host ledger.
        op.state='leased';result.push({...op});
      }
      return result;
    }},
    __stasisWebSocketPending:{value:()=>({sockets:[...sockets.values()].map(s=>({id:s.id,url:s.url,protocols:s.offered,readyState:s.readyState,lastEvent:s.lastEvent,opened:s.opened,scope,document:documentURL})),operations:[...operations.values()].map(op=>({id:op.id,socketId:op.socketId,kind:op.kind,state:op.state,ready:op.ready}))})},
    __stasisWebSocketOperation:{value:id=>{const op=operations.get(id);return op&&op.state==='leased'?{...op}:null;}},
    __stasisWebSocketAck:{value:id=>{const op=operations.get(id);if(!op||op.state!=='leased'||op.kind==='open')return false;forget(op,true);return true;}},
    __stasisWebSocketSocket:{value:id=>{const s=sockets.get(id);return s?{id:s.id,url:s.url,protocols:s.offered,readyState:s.readyState,lastEvent:s.lastEvent,opened:s.opened,scope,document:documentURL}:null;}},
    __stasisWebSocketEvent:{value:(id,event)=>{
      const s=sockets.get(id);if(!s||!event||event.sequence!==s.lastEvent+1)return false;
      let opened=null,data=null;
      if(event.type==='open'){
        if(s.readyState!==CONNECTING)return false;
        opened=[...operations.values()].find(x=>x.socketId===s.id&&x.kind==='open'&&x.state==='leased');
        if(!opened||typeof event.protocol!=='string'||event.protocol&&!s.offered.includes(event.protocol)||typeof event.extensions!=='string')return false;
      }else if(event.type==='message'){
        if(s.readyState!==OPEN)return false;
        if(event.encoding==='text'){if(typeof event.payload!=='string'||event.payload.length>MAX_MESSAGE||utf8(event.payload).length>MAX_MESSAGE)return false;data=event.payload;}
        else if(event.encoding==='base64'){try{const bytes=decode64(event.payload);data=s.binaryType==='arraybuffer'?bytes.buffer:new nativeBlob([bytes]);}catch(_){return false;}}
        else return false;
      }else if(event.type==='close'){
        if(!s.opened&&![...operations.values()].some(x=>x.socketId===s.id&&x.kind==='open'&&x.state==='leased'))return false;
        if(![CONNECTING,OPEN,CLOSING].includes(s.readyState)||!Number.isInteger(event.code)||typeof event.reason!=='string'||utf8(event.reason).length>123||typeof event.wasClean!=='boolean')return false;
      }else if(event.type==='failure'){
        if(!s.opened&&![...operations.values()].some(x=>x.socketId===s.id&&x.kind==='open'&&x.state==='leased'))return false;
        s.lastEvent=event.sequence;fail(s);return true;
      }else return false;
      // Commit the sequence before invoking app callbacks, so replay cannot
      // re-run a delivered event even if a script listener itself throws.
      s.lastEvent=event.sequence;
      if(opened){forget(opened,true);s.readyState=OPEN;s.opened=true;s.protocol=event.protocol;s.extensions=event.extensions;emit(s.socket,new Event('open'));}
      else if(event.type==='message')emit(s.socket,new MessageEvent('message',{data,origin:s.origin}));
      else{
        s.readyState=CLOSED;sockets.delete(s.id);for(const op of operations.values())if(op.socketId===s.id)forget(op,false);
        if(!event.wasClean&&event.code===1006)emit(s.socket,new Event('error'));
        closeEvent(s.socket,event);
      }
      return true;
    }},
    __stasisWebSocketInterrupt:{value:id=>{const s=sockets.get(id);if(!s)return false;fail(s);return true;}}
  });
})();
