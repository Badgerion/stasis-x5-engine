// Dedicated workers execute in separate QuickJS contexts in the same guest
// runtime. All queued work is guest-owned and checkpointed. The native
// bridge transfers data-only graph encodings, never callable/realm objects.
(() => {
  function makeCloneCodec() {
    const cls=globalThis.__stasisNativeCloneClass;
    const cloneNative=globalThis.__stasisNativeClone;
    const keys=Object.keys, define=Object.defineProperty;
    const objectClass=cls({}), arrayClass=cls([]);
    const dateClass=cls(new Date(0)), regexClass=cls(/x/);
    const mapClass=cls(new Map()), setClass=cls(new Set());
    const bufferClass=cls(new ArrayBuffer(0)), dataViewClass=cls(new DataView(new ArrayBuffer(0)));
    const errorClass=cls(new Error()), numberClass=cls(new Number(0)), stringClass=cls(new String(''));
    const booleanClass=cls(new Boolean(false)), bigIntClass=cls(Object(0n));
    const typedNames=['Int8Array','Uint8Array','Uint8ClampedArray','Int16Array','Uint16Array','Int32Array','Uint32Array','Float16Array','Float32Array','Float64Array','BigInt64Array','BigUint64Array'];
    const typedById=new Map(), typedByName=new Map();
    for(const name of typedNames) if(typeof globalThis[name]==='function') {
      const ctor=globalThis[name]; typedById.set(cls(new ctor(0)),name); typedByName.set(name,ctor);
    }
    const domNode=globalThis.Node;
    const ERROR=globalThis.DOMException;
    const mapEntries=Map.prototype.entries, mapSet=Map.prototype.set;
    const setValues=Set.prototype.values,setAdd=Set.prototype.add;
    const dateTime=Date.prototype.getTime;
    const MAX_NODES=16000,MAX_PROPERTIES=131072;
    function bad(message) { return new ERROR(message,'DataCloneError'); }
    function transfers(option) {
      const value=Array.isArray(option)?option:option?.transfer;
      if(value===undefined || value===null) return [];
      const result=[];
      for(const item of value) {
        if(result.length>=64) throw bad('Too many transferable objects');
        if(cls(item)!==bufferClass || result.includes(item)) throw bad('Only distinct, attached ArrayBuffers can be transferred');
        result.push(item);
      }
      return result;
    }
    function encode(value) {
      const refs=new Map(), nodes=[], pending=[];
      let properties=0;
      function ref(v) {
        if(v===null || typeof v==='undefined'||typeof v==='boolean'||typeof v==='number'||typeof v==='string'||typeof v==='bigint') return [0,v];
        if(typeof v!=='object' || (domNode && v instanceof domNode)) throw bad('Value cannot be structured-cloned');
        if(refs.has(v)) return [1,refs.get(v)];
        const classId=cls(v);
        if(classId!==objectClass && classId!==arrayClass && classId!==dateClass && classId!==regexClass &&
           classId!==mapClass && classId!==setClass && classId!==bufferClass && classId!==dataViewClass &&
           classId!==errorClass&&classId!==numberClass&&classId!==stringClass&&classId!==booleanClass&&classId!==bigIntClass&&!typedById.has(classId)) {
          throw bad('Unsupported structured-clone object');
        }
        if(nodes.length>=MAX_NODES) throw bad('Structured-clone graph exceeds node limit');
        const index=nodes.length; refs.set(v,index); nodes.push(null);pending.push([index,v,classId]);
        return [1,index];
      }
      function own(v) {
        const names=keys(v);
        properties+=names.length;
        if(properties>MAX_PROPERTIES) throw bad('Structured-clone graph exceeds property limit');
        return names.map(k=>[k,ref(v[k])]);
      }
      const root=ref(value);
      for(let i=0;i<pending.length;i++) {
        const [index,v,kind]=pending[i]; let desc;
        if(kind===objectClass) desc=['object',own(v)];
        else if(kind===arrayClass) {
          if(v.length>0xffffffff) throw bad('Array length exceeds limit');
          desc=['array',v.length,own(v)];
        } else if(kind===dateClass) desc=['date',dateTime.call(v)];
        else if(kind===regexClass) desc=['regex',v.source,v.flags];
        else if(kind===bufferClass) {
          if(v.byteLength>8*1024*1024) throw bad('ArrayBuffer exceeds limit');
          desc=['buffer',v];
        } else if(kind===dataViewClass) desc=['view','DataView',ref(v.buffer),v.byteOffset,v.byteLength];
        else if(typedById.has(kind)) desc=['view',typedById.get(kind),ref(v.buffer),v.byteOffset,v.length];
        else if(kind===mapClass) {
          const pairs=[];
          for(const [k,x] of mapEntries.call(v)) {
            properties+=2; if(properties>MAX_PROPERTIES)throw bad('Structured-clone graph exceeds property limit');
            pairs.push([ref(k),ref(x)]);
          }
          desc=['map',pairs];
        } else if(kind===setClass) {
          const vals=[];for(const x of setValues.call(v)) {
            if(++properties>MAX_PROPERTIES)throw bad('Structured-clone graph exceeds property limit');
            vals.push(ref(x));
          }
          desc=['set',vals];
        } else if(kind===errorClass) desc=['error',String(v.name),String(v.message),typeof v.stack==='string'?v.stack:null, 'cause' in v?ref(v.cause):null];
        else if(kind===numberClass)desc=['boxed',Number.prototype.valueOf.call(v)];
        else if(kind===stringClass)desc=['boxed',String.prototype.valueOf.call(v)];
        else if(kind===booleanClass)desc=['boxed',Boolean.prototype.valueOf.call(v)];
        else desc=['boxed',BigInt.prototype.valueOf.call(v)];
        nodes[index]=desc;
      }
      return [root,nodes];
    }
    function decode(graph) {
      if(!Array.isArray(graph)||graph.length!==2||!Array.isArray(graph[1])||graph[1].length>MAX_NODES)throw bad('Invalid structured-clone graph');
      const [root,nodes]=graph, out=new Array(nodes.length);
      function val(r) {
        if(!Array.isArray(r)||r.length!==2)throw bad('Invalid structured-clone reference');
        if(r[0]===0)return r[1];
        if(r[0]!==1||!Number.isInteger(r[1])||r[1]<0||r[1]>=out.length)throw bad('Invalid structured-clone reference');
        return out[r[1]];
      }
      for(let i=0;i<nodes.length;i++) {
        const n=nodes[i];
        if(!Array.isArray(n))throw bad('Invalid structured-clone node');
        switch(n[0]) {
          case 'object':out[i]={};break;
          case 'array':out[i]=new Array(n[1]);break;
          case 'date':out[i]=new Date(n[1]);break;
          case 'regex':out[i]=new RegExp(n[1],n[2]);break;
          case 'buffer':if(cls(n[1])!==bufferClass)throw bad('Invalid buffer');out[i]=n[1];break;
          case 'view':break;
          case 'map':out[i]=new Map();break;
          case 'set':out[i]=new Set();break;
          case 'error':{const constructors={Error,TypeError,RangeError,ReferenceError,SyntaxError,URIError,EvalError};const ctor=Object.prototype.hasOwnProperty.call(constructors,n[1])?constructors[n[1]]:Error;out[i]=new ctor(n[2]);if(n[3]!==null)define(out[i],'stack',{value:n[3],writable:true,configurable:true});break;}
          case 'boxed':out[i]=Object(n[1]);break;
          default:throw bad('Unsupported structured-clone node');
        }
      }
      for(let i=0;i<nodes.length;i++)if(nodes[i][0]==='view') {
        const n=nodes[i], buffer=val(n[2]); if(cls(buffer)!==bufferClass)throw bad('Invalid view buffer');
        const ctor=n[1]==='DataView'?DataView:typedByName.get(n[1]);
        if(!ctor)throw bad('Invalid typed view');out[i]=new ctor(buffer,n[3],n[4]);
      }
      let properties=0;
      for(let i=0;i<nodes.length;i++) {
        const n=nodes[i], o=out[i];
        if(n[0]==='object'||n[0]==='array') {
          const props=n[n[0]==='array'?2:1];
          properties+=props.length;if(properties>MAX_PROPERTIES)throw bad('Structured-clone graph exceeds property limit');
          for(const [k,r] of props)define(o,k,{value:val(r),writable:true,enumerable:true,configurable:true});
        } else if(n[0]==='map') {for(const [k,r] of n[1])mapSet.call(o,val(k),val(r));}
        else if(n[0]==='set') {for(const r of n[1])setAdd.call(o,val(r));}
        else if(n[0]==='error'&&n[4]!==null)define(o,'cause',{value:val(n[4]),writable:true,configurable:true});
      }
      return val(root);
    }
    function send(native,args,value,option) {
      const list=transfers(option);
      const graph=encode(value);
      try{return native(...args,graph,list);}catch(e){throw bad(String(e?.message||e));}
    }
    function clone(value,option) {return decode(send(cloneNative,[],value,option));}
    return {encode,decode,send,clone,bad};
  }

  // This function runs in a newly created native JSContext. Its own function
  // declarations/prototypes/closures are distinct from the page's realm.
  function workerRealmBootstrap(makeCodec,URLCtor,URLSearchParamsCtor) {
    const now=globalThis.__stasisNow, read=globalThis.__stasisWorkerRead, resolve=globalThis.__stasisWorkerResolve;
    const classicEval=globalThis.__stasisEvalClassic, post=globalThis.__stasisWorkerPost;
    const ready=globalThis.__stasisWorkerReady, closeNative=globalThis.__stasisWorkerClose;
    const report=globalThis.__stasisWorkerFail, unhandled=globalThis.__stasisTakeUnhandledRejections;
    const entropy=globalThis.__stasisRandomBytes, entry=globalThis.__stasisWorkerEntryURL, isModule=globalThis.__stasisWorkerIsModule;
    class DOMException extends Error {constructor(message='',name='Error'){super(String(message));this.name=String(name);}}
    globalThis.DOMException=DOMException;
    globalThis.URL=URLCtor;globalThis.URLSearchParams=URLSearchParamsCtor;
    const codec=makeCodec();
    globalThis.structuredClone=codec.clone;
    class Event {
      constructor(type,opts={}){this.type=String(type);this.cancelable=!!opts.cancelable;this.bubbles=false;this.defaultPrevented=false;this.target=null;this.currentTarget=null;this.timeStamp=now();this.isTrusted=false;}
      preventDefault(){if(this.cancelable)this.defaultPrevented=true;}
      stopPropagation(){}
      stopImmediatePropagation(){this._stopped=true;}
    }
    class MessageEvent extends Event {
      constructor(type,opts={}){super(type,opts);this.data=Object.prototype.hasOwnProperty.call(opts,'data')?opts.data:null;this.origin=opts.origin||'';this.lastEventId='';this.source=null;this.ports=[];}
    }
    class ErrorEvent extends Event {
      constructor(type,opts={}){super(type,opts);this.message=String(opts.message||'');this.filename=String(opts.filename||'');this.lineno=0;this.colno=0;this.error=opts.error??null;}
    }
    class EventTarget {
      constructor(){this._listeners=new Map();this._handlers=new Map();}
      addEventListener(type,fn,opts={}){if(typeof fn!=='function'&&typeof fn?.handleEvent!=='function')return;const k=String(type),list=this._listeners.get(k)||[];const capture=typeof opts==='boolean'?opts:!!opts.capture;if(!list.some(e=>e.fn===fn&&e.capture===capture))list.push({fn,capture,once:!!opts?.once});this._listeners.set(k,list);}
      removeEventListener(type,fn,opts={}){const list=this._listeners.get(String(type));const capture=typeof opts==='boolean'?opts:!!opts.capture;if(list){const i=list.findIndex(x=>x.fn===fn&&x.capture===capture);if(i>=0)list.splice(i,1);}}
      dispatchEvent(event){return this._dispatch(event,this);}
      _dispatch(event,receiver){event.target=receiver;event.currentTarget=receiver;for(const x of (this._listeners.get(event.type)||[]).slice()){if(event._stopped)break;if(x.once)this.removeEventListener(event.type,x.fn,x.capture);if(typeof x.fn==='function')x.fn.call(receiver,event);else x.fn.handleEvent(event);}if(!event._stopped){const handler=this._handlers.get(event.type);if(handler&&handler.call(receiver,event)===false)event.preventDefault();}event.currentTarget=null;return !event.defaultPrevented;}
    }
    globalThis.Event=Event;globalThis.MessageEvent=MessageEvent;globalThis.ErrorEvent=ErrorEvent;globalThis.EventTarget=EventTarget;
    const target=new EventTarget();
    globalThis.addEventListener=(...args)=>target.addEventListener(...args);
    globalThis.removeEventListener=(...args)=>target.removeEventListener(...args);
    globalThis.dispatchEvent=e=>target._dispatch(e,globalThis);
    for(const type of ['message','messageerror','error','unhandledrejection'])Object.defineProperty(globalThis,'on'+type,{configurable:true,enumerable:true,get(){return target._handlers.get(type)||null;},set(fn){target._handlers.set(type,typeof fn==='function'?fn:null);}});
    globalThis.self=globalThis;
    globalThis.name='';
    const url=new URLCtor(entry);
    globalThis.location=Object.freeze({href:entry,protocol:url.protocol,host:url.host,hostname:url.hostname,port:url.port,pathname:url.pathname,search:url.search,hash:url.hash,origin:entry.startsWith('blob:')?new URLCtor(entry.slice(5)).origin:url.origin,toString(){return entry;}});
    globalThis.navigator={userAgent:'StasisEngine (QuickJS; dedicated worker)',language:'en',languages:['en'],onLine:true,hardwareConcurrency:1};
    globalThis.console={log(){},info(){},warn(){},error(){},debug(){}};
    const start=now();let latest=0;
    globalThis.performance={timeOrigin:start,now(){latest=Math.max(latest,now()-start);return latest;}};
    globalThis.queueMicrotask=fn=>Promise.resolve().then(fn);
    let closed=false, seq=0;const timers=[];
    function schedule(fn,delay,interval,args){
      if(typeof fn!=='function')throw new TypeError('worker timers require a callback');
      if(closed)return 0;
      if(timers.length>=4096)throw new DOMException('Worker timer capacity exceeded','QuotaExceededError');
      const ms=Math.max(0,Math.min(2147483647,Number(delay)||0));
      const id=++seq;timers.push({id,fn,args,due:now()+ms,interval:interval?Math.max(ms,1):0});return id;
    }
    globalThis.setTimeout=(fn,ms,...args)=>schedule(fn,ms,false,args);
    globalThis.setInterval=(fn,ms,...args)=>schedule(fn,ms,true,args);
    globalThis.clearTimeout=globalThis.clearInterval=id=>{const i=timers.findIndex(t=>t.id===Number(id));if(i>=0)timers.splice(i,1);};
    globalThis.postMessage=(value,options)=>{if(!closed)codec.send(post,[],value,options);};
    globalThis.close=()=>{closed=true;timers.length=0;closeNative();};

    // UTF-8 utilities, independent of page DOM or network bootstrap.
    globalThis.TextEncoder=class TextEncoder {
      get encoding(){return 'utf-8';}
      encode(input=''){const bytes=[];for(const char of String(input)){let cp=char.codePointAt(0);if(cp>=0xd800&&cp<=0xdfff)cp=0xfffd;if(cp<128)bytes.push(cp);else if(cp<2048)bytes.push(192|(cp>>6),128|(cp&63));else if(cp<65536)bytes.push(224|(cp>>12),128|((cp>>6)&63),128|(cp&63));else bytes.push(240|(cp>>18),128|((cp>>12)&63),128|((cp>>6)&63),128|(cp&63));}return Uint8Array.from(bytes);}
      encodeInto(input,dest){if(!(dest instanceof Uint8Array))throw new TypeError('Expected Uint8Array');let read=0,written=0;for(const char of String(input)){const b=this.encode(char);if(written+b.length>dest.length)break;dest.set(b,written);written+=b.length;read+=char.length;}return {read,written};}
    };
    globalThis.TextDecoder=class TextDecoder {
      constructor(label='utf-8',opts={}){if(!['utf-8','utf8','unicode-1-1-utf-8'].includes(String(label).toLowerCase().trim()))throw new RangeError('Only UTF-8 is available');this.fatal=!!opts.fatal;this.ignoreBOM=!!opts.ignoreBOM;this.encoding='utf-8';}
      decode(input=new Uint8Array(0),opts={}){if(opts.stream)throw new DOMException('Streaming text decoding is not available','NotSupportedError');let b;if(input instanceof ArrayBuffer)b=new Uint8Array(input);else if(ArrayBuffer.isView(input))b=new Uint8Array(input.buffer,input.byteOffset,input.byteLength);else throw new TypeError('Expected buffer source');let out='';const invalid=()=>{if(this.fatal)throw new TypeError('Invalid UTF-8');out+='\uFFFD';};
        for(let i=0;i<b.length;){const a=b[i++];if(a<128){out+=String.fromCharCode(a);continue;}let count,cp,min;if(a>=194&&a<=223){count=1;cp=a&31;min=128;}else if(a>=224&&a<=239){count=2;cp=a&15;min=2048;}else if(a>=240&&a<=244){count=3;cp=a&7;min=65536;}else{invalid();continue;}let consumed=0;while(consumed<count&&i<b.length&&b[i]>=128&&b[i]<=191){cp=(cp<<6)|(b[i++]&63);consumed++;}if(consumed!==count||cp<min||cp>0x10ffff||(cp>=0xd800&&cp<=0xdfff)){invalid();continue;}out+=String.fromCodePoint(cp);}
        return !this.ignoreBOM&&out.charCodeAt(0)===0xfeff?out.slice(1):out;}
    };
    const integerNames=new Set(['Int8Array','Uint8Array','Uint8ClampedArray','Int16Array','Uint16Array','Int32Array','Uint32Array','BigInt64Array','BigUint64Array']);
    const arrayTag=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),Symbol.toStringTag).get;
    globalThis.crypto={
      getRandomValues(array){if(!ArrayBuffer.isView(array)||!integerNames.has(arrayTag.call(array)))throw new DOMException('Expected integer TypedArray','TypeMismatchError');if(array.byteLength>65536)throw new DOMException('Entropy size exceeds limit','QuotaExceededError');const view=new Uint8Array(array.buffer,array.byteOffset,array.byteLength);if(view.length){const bytes=entropy(view.length);if(!Array.isArray(bytes)||bytes.length!==view.length||bytes.some(x=>!Number.isInteger(x)||x<0||x>255))throw new DOMException('Invalid entropy response','OperationError');view.set(bytes);}return array;},
      randomUUID(){const b=this.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const h=Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);}
    };
    // No implicit I/O. A per-worker network/durable lease policy is future
    // work; nested workers, sockets, storage and ports must not appear usable.
    function unsupported(){throw new DOMException('This worker I/O API is not implemented','NotSupportedError');}
    globalThis.fetch=()=>Promise.reject(new DOMException('Worker network I/O is not implemented','NotSupportedError'));
    for(const key of ['XMLHttpRequest','WebSocket','EventSource','Worker','SharedWorker','MessageChannel','BroadcastChannel'])globalThis[key]=class {constructor(){unsupported();}};
    globalThis.importScripts=(...urls)=>{
      if(isModule)throw new TypeError('importScripts is not available in module workers');
      for(let spec of urls){spec=String(spec);if(!/^[A-Za-z][A-Za-z0-9+.-]*:|^(\/|\.\.?\/|\?|#)/.test(spec))spec='./'+spec;
        const u=resolve(entry,spec), source=read(u);classicEval(source,u);}
    };
    // Native module loader hooks live in this realm and use only the trusted
    // source gateway. Relative imports use the immutable worker entry URL,
    // not the main document's import-map or mutable base.
    Object.defineProperties(globalThis,{
      __stasisModuleNormalize:{value:resolve},
      __stasisModuleSource:{value:read},
      __stasisModuleMetadataUrl:{value:url=>url},
      __stasisWorkerStartModule:{value:()=>{import(entry).then(ready,error=>report(formatError(error),true));}},
      __stasisWorkerDeliver:{value:graph=>{if(closed)return;let value;try{value=codec.decode(graph);}catch(error){globalThis.dispatchEvent(new MessageEvent('messageerror'));return;}globalThis.dispatchEvent(new MessageEvent('message',{data:value}));}},
      __stasisWorkerTick:{value:()=>{
        if(closed)return false;
        const diagnostics=unhandled();for(const x of diagnostics.rejections) {
          const event=new Event('unhandledrejection',{cancelable:true});event.promise=x.promise;event.reason=x.reason;
          if(globalThis.dispatchEvent(event))report(formatError(x.reason),false);
        }
        if(!timers.length)return false;
        const at=now();let index=-1;
        for(let i=0;i<timers.length;i++)if(timers[i].due<=at&&(index<0||timers[i].due<timers[index].due||(timers[i].due===timers[index].due&&timers[i].id<timers[index].id)))index=i;
        if(index<0)return false;const timer=timers[index];if(timer.interval)timer.due=at+timer.interval;else timers.splice(index,1);
        timer.fn.apply(globalThis,timer.args);return true;
      }}
    });
    function formatError(error){return String(error?.name||'Error')+': '+String(error?.message??error);}
  }

  const codec=makeCloneCodec();
  const source=globalThis.__stasisModuleSource;
  const create=globalThis.__stasisNativeWorkerCreate, send=globalThis.__stasisNativeWorkerSend;
  const step=globalThis.__stasisNativeWorkerStep, take=globalThis.__stasisNativeWorkerTake;
  const terminate=globalThis.__stasisNativeWorkerTerminate, exists=globalThis.__stasisNativeWorkerExists;
  const workerList=new Map(), brands=new WeakMap();
  const URLCtor=globalThis.URL;
  const normalizeModule=__stasisModuleURL, addressModule=__stasisModuleAddress;
  const bootstrapCode='(()=>{'+StasisURLSearchParams.toString()+';'+StasisURL.toString()+';('+workerRealmBootstrap.toString()+')('+makeCloneCodec.toString()+',StasisURL,StasisURLSearchParams);})()';
  const blobRead=()=>globalThis.__stasisReadBlobWorker;
  function docAddress(){return String(document.baseURI||globalThis.location.href);}
  function getOrigin(url){
    const text=String(url);
    if(text.startsWith('blob:'))return new URLCtor(text.slice(5)).origin;
    const u=new URLCtor(text);if(!['https:','http:','stasis:'].includes(u.protocol)||!u.host||u.host.includes('@'))throw new DOMException('Unsupported worker URL','SecurityError');
    return u.origin.toLowerCase();
  }
  function sameOrigin(entry,url){if(getOrigin(entry)!==getOrigin(url)||getOrigin(entry)!==getOrigin(docAddress()))throw new DOMException('Cross-origin worker resource denied','SecurityError');}
  function canonical(value,base){const text=String(value);if(text.startsWith('blob:'))return text;return addressModule(text,base);}
  function normalizeGateway(entry,referrer,spec){
    let base=/^[A-Za-z][A-Za-z0-9+.-]*:/.test(referrer)?referrer:entry;
    if(String(spec)===entry)return entry;
    if(base.startsWith('blob:')&&!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(spec))throw new TypeError('Relative imports from blob workers are unsupported');
    if(String(spec).startsWith('blob:'))throw new TypeError('Only the captured entry blob is supported');
    const url=normalizeModule(spec,base);sameOrigin(entry,url);return url;
  }
  function sourceGateway(entry,url){sameOrigin(entry,url);if(url.startsWith('blob:'))throw new TypeError('Only the captured entry blob is supported');return source(url);}
  Object.defineProperties(globalThis,{
    __stasisWorkerNormalizeGateway:{value:normalizeGateway},
    __stasisWorkerSourceGateway:{value:sourceGateway}
  });
  class MessageEvent extends Event {
    constructor(type,opts={}){super(type,opts);this.data=Object.prototype.hasOwnProperty.call(opts,'data')?opts.data:null;this.origin=opts.origin||'';this.source=null;this.ports=[];this.lastEventId='';}
  }
  class ErrorEvent extends Event {
    constructor(type,opts={}){super(type,opts);this.message=String(opts.message||'');this.filename=String(opts.filename||'');this.lineno=0;this.colno=0;this.error=opts.error??null;}
  }
  if(typeof globalThis.MessageEvent!=='function')globalThis.MessageEvent=MessageEvent;
  if(typeof globalThis.ErrorEvent!=='function')globalThis.ErrorEvent=ErrorEvent;
  class Worker extends EventTarget {
    constructor(scriptURL,options={}){
      super();
      const type=options?.type??'classic';
      if(type!=='classic'&&type!=='module')throw new TypeError('Invalid worker type');
      if(options?.credentials&&options.credentials!=='same-origin'&&options.credentials!=='omit')throw new DOMException('Worker credentials mode unsupported','NotSupportedError');
      const url=canonical(scriptURL,docAddress());
      sameOrigin(url,docAddress());
      let text;
      if(url.startsWith('blob:')){
        const read=blobRead();if(typeof read!=='function')throw new DOMException('Blob worker URLs are unavailable','NetworkError');
        text=read(url);
      }else{try{text=sourceGateway(url,url);}catch(error){throw new DOMException(String(error?.message||error),'NetworkError');}}
      if(typeof text!=='string')throw new DOMException('Worker script unavailable','NetworkError');
      const name=String(options?.name??'');if(name.length>1024)throw new DOMException('Worker name exceeds limit','QuotaExceededError');
      const id=create(url,text,bootstrapCode+';globalThis.name='+JSON.stringify(name)+';',type==='module');
      brands.set(this,{id,url});workerList.set(id,this);
    }
    postMessage(value,options){const state=brands.get(this);if(!state)throw new TypeError('Illegal invocation');if(exists(state.id))codec.send(send,[state.id],value,options);}
    terminate(){const state=brands.get(this);if(!state)throw new TypeError('Illegal invocation');terminate(state.id);workerList.delete(state.id);}
  }
  for(const type of ['message','messageerror','error'])Object.defineProperty(Worker.prototype,'on'+type,{configurable:true,enumerable:true,get(){return this._onHandlers?.[type]||null;},set(fn){setHandlerImpl(this,type,fn);}});
  globalThis.Worker=Worker;
  if(typeof globalThis.structuredClone!=='function')globalThis.structuredClone=codec.clone;
  let pumping=false;
  function pump(){
    if(pumping)throw new DOMException('Worker pump is already active','InvalidStateError');
    pumping=true;let fired=0;
    try{
      for(const [id,worker] of [...workerList]) {
        if(!exists(id)){workerList.delete(id);continue;}
        fired+=step(id);
        // Deliver at most one outgoing message/error per worker per tick.
        const item=take(id);
        if(item){
          fired++;
          if(item.kind===1)worker.dispatchEvent(new ErrorEvent('error',{message:item.data,filename:brands.get(worker)?.url,cancelable:true}));
          else {
            let data,didDecode=false;try{data=codec.decode(item.data);didDecode=true;}catch(error){}
            worker.dispatchEvent(didDecode?new MessageEvent('message',{data}):new MessageEvent('messageerror'));
          }
        }
        if(!exists(id))workerList.delete(id);
      }
    }finally{pumping=false;}
    return fired;
  }
  Object.defineProperty(globalThis,'__stasisPumpWorkers',{value:pump});
  const runTimers=globalThis.__stasisRunTimers;
  globalThis.__stasisRunTimers=function(){return runTimers()+pump();};
})();
