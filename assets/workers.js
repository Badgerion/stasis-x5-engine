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
    let rejectObjects=()=>false;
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
        if(typeof v!=='object' || (domNode && v instanceof domNode)||rejectObjects(v)) throw bad('Value cannot be structured-cloned');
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
    // Produce an isolated serialized graph now, but defer decoding until a
    // MessagePort's asynchronous event task. The native writer independently
    // enforces its exact 8 MiB limit. Charge a conservative JS graph estimate
    // against pending-port quotas before transfers can detach sender buffers.
    function copyForPort(value,option,validateQuota) {
      const list=transfers(option),graph=encode(value),pending=[graph];let cost=0;
      while(pending.length) {
        const item=pending.pop();
        if(Array.isArray(item)){cost+=32+item.length*8;for(let i=0;i<item.length;i++)pending.push(item[i]);}
        else if(typeof item==='string')cost+=16+item.length*2;
        else if(typeof item==='bigint')cost+=16+String(item).length*2;
        else if(item!==null&&typeof item==='object'&&cls(item)===bufferClass)cost+=32+item.byteLength;
        else cost+=16;
        if(cost>32*1024*1024)throw bad('MessagePort clone exceeds pending graph limit');
      }
      validateQuota(cost);
      let copy;
      try{copy=cloneNative(graph,list);}catch(e){throw bad(String(e?.message||e));}
      return {graph:copy,cost};
    }
    return {encode,decode,send,clone,bad,copyForPort,rejectWith(fn){rejectObjects=fn;}};
  }

  // Local, entangled message ports in one realm. The pair, pending cloned
  // message graphs, handlers, ready task queue and scheduler preference are
  // entirely guest-owned. No host timers, sockets or realm object exchange.
  function installMessageChannels(codec,childRealm=false) {
    const ports=new WeakMap(),channels=new WeakMap(),secret={};
    const base=globalThis.EventTarget, Message=globalThis.MessageEvent, Exception=globalThis.DOMException;
    const add=base.prototype.addEventListener, remove=base.prototype.removeEventListener, dispatch=base.prototype.dispatchEvent;
    const MAX_PENDING_MESSAGES=childRealm?256:1024,MAX_PENDING_BYTES=(childRealm?8:64)*1024*1024;
    const MAX_PORT_MESSAGES=128,MAX_PORT_BYTES=Math.min(16*1024*1024,MAX_PENDING_BYTES);
    let ready=[],pendingCount=0,pendingBytes=0,seq=0,preferPort=true;
    // Quotas charge every port, including disabled queues. Held ledgers do
    // not reference their ports, so unreachable/unstarted queues may still
    // be reclaimed. Until a collection callback runs their reservations
    // remain conservative; explicit close releases them immediately.
    function release(ledger,count,bytes){
      ledger.count-=count;ledger.bytes-=bytes;pendingCount-=count;pendingBytes-=bytes;
    }
    function releaseAll(ledger){release(ledger,ledger.count,ledger.bytes);}
    const reclaimed=new FinalizationRegistry(releaseAll);
    // A realm's structured clone never degrades privileged port/interface
    // objects to ordinary records. Only ArrayBuffer transfer is implemented.
    codec.rejectWith(value=>ports.has(value)||channels.has(value));
    function state(port){const s=ports.get(port);if(!s)throw new TypeError('Illegal invocation');return s;}
    function quota(message){throw new Exception(message,'QuotaExceededError');}
    function reserve(s,cost){
      const ledger=s.ledger;
      if(ledger.count>=MAX_PORT_MESSAGES||cost>MAX_PORT_BYTES-ledger.bytes)quota('MessagePort pending queue capacity exceeded');
      if(pendingCount>=MAX_PENDING_MESSAGES||cost>MAX_PENDING_BYTES-pendingBytes)quota('MessagePort aggregate pending queue capacity exceeded');
      ledger.count++;ledger.bytes+=cost;pendingCount++;pendingBytes+=cost;
    }
    function enable(s){
      if(s.started||s.closed)return;
      s.started=true;
      for(const task of s.pending)ready.push(task);
      if(s.pending.length)ready.sort((a,b)=>a.seq-b.seq);
      s.pending=[];
    }
    function setHandler(port,type,fn) {
      const s=state(port),previous=s.handlers[type];
      if(typeof fn!=='function'){
        if(previous)remove.call(port,type,previous.wrapper,false);
        s.handlers[type]=null;
      }else if(previous)previous.callback=fn;
      else {
        const entry={callback:fn,wrapper:null};
        entry.wrapper=function(event){if(s.handlers[type]===entry)entry.callback.call(port,event);};
        add.call(port,type,entry.wrapper,false);
        s.handlers[type]=entry;
      }
      // Setting onmessage (even null) enables its port message task source.
      // Adding listeners, or assigning onmessageerror, does not.
      if(type==='message')enable(s);
    }
    class MessagePort extends base {
      constructor(token){
        super();if(token!==secret)throw new TypeError('Illegal constructor');
        const ledger={count:0,bytes:0};
        ports.set(this,{port:this,peer:null,started:false,closed:false,pending:[],ledger,handlers:Object.create(null)});
        reclaimed.register(this,ledger,ledger);
      }
      postMessage(message,option=undefined){
        if(arguments.length===0)throw new TypeError('MessagePort.postMessage requires a message');
        const from=state(this),to=from.peer;
        let copy,charged=0;
        try{
          copy=codec.copyForPort(message,option,cost=>{
            if(!to||to.closed)return;
            reserve(to,cost);charged=cost;
          });
        }catch(error){
          if(charged&&!to.closed)release(to.ledger,1,charged);
          throw error;
        }
        // Serialization is performed even when disconnected, including
        // transfer validation/detachment, as for browser MessagePorts.
        if(!to||to.closed)return;
        const task={to,graph:copy.graph,cost:copy.cost,seq:++seq};
        if(to.started)ready.push(task);else to.pending.push(task);
      }
      start(){enable(state(this));}
      close(){
        const s=state(this);if(s.closed)return;
        s.closed=true;
        const other=s.peer;s.peer=null;
        if(other&&other.peer===s)other.peer=null;
        // Closing the destination discards its pending tasks. Closing only
        // the sender does not revoke messages it has already sent.
        if(s.started)ready=ready.filter(task=>task.to!==s);
        s.pending=[];releaseAll(s.ledger);reclaimed.unregister(s.ledger);
      }
      get onmessage(){return state(this).handlers.message?.callback||null;}
      set onmessage(fn){setHandler(this,'message',fn);}
      get onmessageerror(){return state(this).handlers.messageerror?.callback||null;}
      set onmessageerror(fn){setHandler(this,'messageerror',fn);}
    }
    class MessageChannel {
      constructor(){
        const port1=new MessagePort(secret),port2=new MessagePort(secret),s1=state(port1),s2=state(port2);
        s1.peer=s2;s2.peer=s1;channels.set(this,{port1,port2});
      }
      get port1(){const s=channels.get(this);if(!s)throw new TypeError('Illegal invocation');return s.port1;}
      get port2(){const s=channels.get(this);if(!s)throw new TypeError('Illegal invocation');return s.port2;}
    }
    for(const [proto,keys] of [[MessagePort.prototype,['onmessage','onmessageerror']],[MessageChannel.prototype,['port1','port2']]])
      for(const key of keys)Object.defineProperty(proto,key,{enumerable:true});
    Object.defineProperty(MessagePort.prototype,Symbol.toStringTag,{value:'MessagePort',configurable:true});
    Object.defineProperty(MessageChannel.prototype,Symbol.toStringTag,{value:'MessageChannel',configurable:true});
    globalThis.MessagePort=MessagePort;globalThis.MessageChannel=MessageChannel;
    function pumpOne(){
      const task=ready.shift();if(!task)return 0;
      release(task.to.ledger,1,task.cost);
      if(task.to.closed)return 1;
      let data,type='message';
      try{data=codec.decode(task.graph);}catch(_){type='messageerror';data=null;}
      const event=new Message(type,{data,origin:'',source:null});
      Object.defineProperty(event,'ports',{value:Object.freeze([]),enumerable:true,writable:false,configurable:false});
      dispatch.call(task.to.port,event);
      return 1;
    }
    // One channel task per cooperative turn (microtasks drain before the
    // next tick); alternate with the realm's other task sources to ensure a
    // continuous posted-message loop cannot starve timers or native queues.
    // Work posted by another source during this tick is not run inline.
    function run(other){
      const pending=ready.length>0;
      if(pending&&preferPort){preferPort=false;return pumpOne();}
      const worked=other();
      if(worked){preferPort=true;return worked;}
      if(pending){preferPort=false;return pumpOne();}
      return 0;
    }
    return {run};
  }

  // This function runs in a newly created native JSContext. Its own function
  // declarations/prototypes/closures are distinct from the page's realm.
  function workerRealmBootstrap(makeCodec,URLCtor,URLSearchParamsCtor,installNetwork,installWasm,installChannels) {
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
    const eventTargets=new WeakMap();
    function eventState(receiver){const state=eventTargets.get(receiver);if(!state)throw new TypeError('Illegal invocation');return state;}
    class EventTarget {
      constructor(){eventTargets.set(this,{listeners:new Map(),handlers:new Map()});}
      addEventListener(type,fn,opts={}){const {listeners}=eventState(this);if(typeof fn!=='function'&&typeof fn?.handleEvent!=='function')return;const k=String(type),list=listeners.get(k)||[];const capture=typeof opts==='boolean'?opts:!!opts.capture;if(!list.some(e=>e.fn===fn&&e.capture===capture))list.push({fn,capture,once:!!opts?.once});listeners.set(k,list);}
      removeEventListener(type,fn,opts={}){const list=eventState(this).listeners.get(String(type));const capture=typeof opts==='boolean'?opts:!!opts.capture;if(list){const i=list.findIndex(x=>x.fn===fn&&x.capture===capture);if(i>=0)list.splice(i,1);}}
      dispatchEvent(event){return this._dispatch(event,this);}
      _dispatch(event,receiver){const {listeners,handlers}=eventState(this);event.target=receiver;event.currentTarget=receiver;for(const x of (listeners.get(event.type)||[]).slice()){if(event._stopped)break;if(x.once)this.removeEventListener(event.type,x.fn,x.capture);if(typeof x.fn==='function')x.fn.call(receiver,event);else x.fn.handleEvent(event);}if(!event._stopped){const handler=handlers.get(event.type);if(handler&&handler.call(receiver,event)===false)event.preventDefault();}event.currentTarget=null;return !event.defaultPrevented;}
    }
    // The dedicated Worker global is a genuine realm-local EventTarget with
    // the appropriate global-scope prototypes. Constructors are illegal;
    // only the engine-created global object has the global-scope identity.
    class WorkerGlobalScope extends EventTarget {constructor(){throw new TypeError('Illegal constructor');}}
    class DedicatedWorkerGlobalScope extends WorkerGlobalScope {constructor(){throw new TypeError('Illegal constructor');}}
    Object.defineProperty(WorkerGlobalScope.prototype,Symbol.toStringTag,{value:'WorkerGlobalScope',configurable:true});
    Object.defineProperty(DedicatedWorkerGlobalScope.prototype,Symbol.toStringTag,{value:'DedicatedWorkerGlobalScope',configurable:true});
    globalThis.Event=Event;globalThis.MessageEvent=MessageEvent;globalThis.ErrorEvent=ErrorEvent;globalThis.EventTarget=EventTarget;
    globalThis.WorkerGlobalScope=WorkerGlobalScope;globalThis.DedicatedWorkerGlobalScope=DedicatedWorkerGlobalScope;
    Object.setPrototypeOf(globalThis,DedicatedWorkerGlobalScope.prototype);
    Object.defineProperty(globalThis,Symbol.toStringTag,{value:'DedicatedWorkerGlobalScope',configurable:true});
    const target=new EventTarget(),targetState=eventState(target);
    eventTargets.set(globalThis,targetState);
    globalThis.addEventListener=(...args)=>target.addEventListener(...args);
    globalThis.removeEventListener=(...args)=>target.removeEventListener(...args);
    globalThis.dispatchEvent=e=>target._dispatch(e,globalThis);
    for(const type of ['message','messageerror','error','unhandledrejection'])Object.defineProperty(globalThis,'on'+type,{configurable:true,enumerable:true,get(){return targetState.handlers.get(type)||null;},set(fn){targetState.handlers.set(type,typeof fn==='function'?fn:null);}});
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
    // Worker fetch/XHR use the owning page's policy-bound lease broker.
    // No other implicit I/O: socket/nested worker/port APIs refuse explicitly.
    function unsupported(){throw new DOMException('This worker I/O API is not implemented','NotSupportedError');}
    installNetwork(true);
    installWasm();
    for(const key of ['WebSocket','EventSource','Worker','SharedWorker','BroadcastChannel'])globalThis[key]=class {constructor(){unsupported();}};
    const channels=installChannels(codec,true);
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
        return channels.run(()=>{
        if(!timers.length)return 0;
        const at=now();let index=-1;
        for(let i=0;i<timers.length;i++)if(timers[i].due<=at&&(index<0||timers[i].due<timers[index].due||(timers[i].due===timers[index].due&&timers[i].id<timers[index].id)))index=i;
        if(index<0)return 0;const timer=timers[index];if(timer.interval)timer.due=at+timer.interval;else timers.splice(index,1);
        timer.fn.apply(globalThis,timer.args);return 1;
        })>0;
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
  const bootstrapCode='(()=>{'+StasisURLSearchParams.toString()+';'+StasisURL.toString()+';('+workerRealmBootstrap.toString()+')('+makeCloneCodec.toString()+',StasisURL,StasisURLSearchParams,'+__stasisInstallNetworkRealm.toString()+','+__stasisInstallNestedWasmRealm.toString()+','+installMessageChannels.toString()+');})()';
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
  const channels=installMessageChannels(codec);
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
  const runWithoutChannels=()=>runTimers()+pump();
  globalThis.__stasisRunTimers=()=>channels.run(runWithoutChannels);
  // Sandboxed inline browsing contexts. They deliberately use the same
  // bounded native data-only queues as dedicated workers, but the native
  // frame constructor supplies an independent DOM realm, not worker I/O.
  function installFrames(frameDOMSource) {
    if(typeof frameDOMSource!=='string'||globalThis.__stasisFrameWindow)throw new TypeError('invalid iframe bootstrap');
    const frameCreate=globalThis.__stasisNativeFrameCreate;
    const frames=new Map();
    const maxFrames=8;
    const origin=()=>{try{return new URL(location.href).origin;}catch(_){return 'null';}};
    function supported(el) {return el.isConnected && el.ownerDocument===document &&
      el.hasAttribute('srcdoc') && el.hasAttribute('sandbox') &&
      !el.getAttribute('sandbox').split(/\s+/).includes('allow-same-origin');}
    function signature(el) {return JSON.stringify([el.getAttribute('srcdoc'),el.getAttribute('sandbox')]);}
    function retire(el) {const f=frames.get(el);if(!f)return;frames.delete(el);if(f.id)terminate(f.id);}
    function targetMatches(value,target,defaultOrigin) {
      if(value&&typeof value==='object')value=value.targetOrigin??'/';
      const t=String(value??'/');
      if(t==='*')return true;
      if(t==='/')return defaultOrigin!=='null'&&defaultOrigin===target;
      let u;try{u=new URLCtor(t);if(u.origin==='null')throw new Error();}catch(_){throw new DOMException('Invalid target origin','SyntaxError');}
      return u.origin===target&&target!=='null';
    }
    function frameRealmBootstrap(makeCodec,html,scriptAllowed,parentOrigin,installChannels) {
      const codec=makeCodec(), post=globalThis.__stasisWorkerPost;
      const report=globalThis.__stasisWorkerFail, unhandled=globalThis.__stasisTakeUnhandledRejections;
      // No native resolver, broker or host functions (other than pure layout
      // and entropy) are installed in a frame. This proxy is realm-local.
      function accepts(value) {
        if(value&&typeof value==='object')value=value.targetOrigin??'/';
        const t=String(value??'/');
        if(t==='*')return true;
        if(t==='/')return false; // The child has an opaque origin.
        let u;try{u=new URL(t);if(u.origin==='null')throw new Error();}catch(_){throw new DOMException('Invalid target origin','SyntaxError');}
        return parentOrigin!=='null'&&u.origin===parentOrigin;
      }
      const parentProxy=Object.freeze(Object.assign(Object.create(null),{
        postMessage(value,target='/',transfer=undefined) {
          if(accepts(target))codec.send(post,[],value,typeof target==='object'?target:transfer);
        }
      }));
      Object.defineProperties(globalThis,{
        parent:{value:parentProxy},top:{value:parentProxy},frameElement:{value:null},origin:{value:'null'}
      });
      Object.assign(location,{href:'about:srcdoc',protocol:'about:',pathname:'srcdoc',origin:'null'});
      const deny=()=>{throw new DOMException('This sandboxed inline frame has no external I/O','SecurityError');};
      location.assign=location.replace=location.reload=deny;
      // A distinct, opaque-origin storage namespace must not accidentally
      // grant same-origin storage (even within its own isolated DOM).
      Object.defineProperties(globalThis,{
        localStorage:{get:deny,configurable:false},sessionStorage:{get:deny,configurable:false},
        fetch:{value:()=>Promise.reject(new DOMException('Frame network disabled','SecurityError'))},
        XMLHttpRequest:{value:class{constructor(){deny();}}},Worker:{value:class{constructor(){deny();}}},
        SharedWorker:{value:class{constructor(){deny();}}},WebSocket:{value:class{constructor(){deny();}}}
      });
      Object.defineProperty(document,'cookie',{get:deny,set:deny});
      const selfDelivery=value=>globalThis.dispatchEvent(new MessageEvent('message',{data:value,origin:'null',source:globalThis}));
      globalThis.postMessage=(value,target='/',transfer=undefined)=>{
        if(target==='*'||target?.targetOrigin==='*'){const copy=codec.clone(value,typeof target==='object'?target:transfer);setTimeout(()=>selfDelivery(copy),0);}
      };
      globalThis.structuredClone=codec.clone;
      class MessageEvent extends Event {
        constructor(type,options={}){super(type,options);this.data=Object.prototype.hasOwnProperty.call(options,'data')?options.data:null;this.origin=options.origin||'';this.source=options.source||null;this.ports=[];this.lastEventId='';}
      }
      globalThis.MessageEvent=MessageEvent;
      const channels=installChannels(codec,true);
      Object.defineProperty(globalThis,'onmessage',{configurable:true,get(){return globalThis._onHandlers?.message||null;},set(fn){setHandlerImpl(globalThis,'message',fn);}});
      globalThis.CustomElementRegistry=class CustomElementRegistry {};
      const registry=globalThis.customElements;
      for(const key of ['define','get','whenDefined']) {
        globalThis.CustomElementRegistry.prototype[key]=registry[key];delete registry[key];
      }
      Object.setPrototypeOf(registry,globalThis.CustomElementRegistry.prototype);
      for(const name of ['clear','trace','dir','assert','group','groupCollapsed','groupEnd','table','time','timeEnd','timeLog','count','countReset'])
        if(typeof console[name]!=='function')console[name]=()=>{};
      Object.defineProperties(globalThis,{
        __stasisWorkerDeliver:{value:graph=>{
          let data;try{data=codec.decode(graph);}catch(_){dispatchEvent(new MessageEvent('messageerror'));return;}
          dispatchEvent(new MessageEvent('message',{data,origin:parentOrigin,source:parentProxy}));
        }},
        __stasisWorkerTick:{value:()=>{
          for(const item of unhandled().rejections){
            const e=new Event('unhandledrejection',{cancelable:true});e.reason=item.reason;e.promise=item.promise;
            if(dispatchEvent(e))report(String(item.reason),false);
          }
          return channels.run(()=>__stasisRunTimers())>0;
        }},
        __stasisFrameStart:{value:()=>{
          // Parser-produced scripts do not execute on arbitrary DOM insert;
          // initial inline classic scripts run only when sandbox permits.
          const roots=parseHTML(html,document,null),htmlEl=roots.find(n=>n.localName==='html');
          document.readyState='loading';
          if(htmlEl) {
            document.replaceChild(htmlEl,document.documentElement);
            if(!document.head)htmlEl.prepend(document.createElement('head'));
            if(!document.body)htmlEl.appendChild(document.createElement('body'));
            document.activeElement=document.body;
          } else {
            document.body.textContent='';
            for(const n of roots)document.body.appendChild(n);
          }
          const hasCsp=Array.from(document.querySelectorAll('meta[http-equiv]')).some(n=>n.getAttribute('http-equiv').toLowerCase()==='content-security-policy');
          if(scriptAllowed&&!hasCsp)for(const script of document.scripts.slice()){
            const type=(script.getAttribute('type')||'').trim().toLowerCase();
            if(script.hasAttribute('src')||!['','text/javascript','application/javascript'].includes(type))continue;
            try{__stasisEvalClassicSource(script.textContent,'about:srcdoc',script);}
            catch(error){report(String(error?.stack||error),false);}
          }
          document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';
          dispatchEvent(new Event('load'));
        }}
      });
    }
    function start(el) {
      const html=el.getAttribute('srcdoc');
      if(html.length>512*1024)throw new DOMException('Inline frame exceeds source limit','QuotaExceededError');
      const hasScript=el.getAttribute('sandbox').split(/\s+/).includes('allow-scripts');
      const boot=frameDOMSource+'\n;('+frameRealmBootstrap.toString()+')('+makeCloneCodec.toString()+','+JSON.stringify(html)+','+JSON.stringify(hasScript)+','+JSON.stringify(origin())+','+installMessageChannels.toString()+');';
      // Native bootstrap limit includes srcdoc contents. The child receives
      // no main globals or function objects.
      const id=frameCreate('about:srcdoc','__stasisFrameStart()',boot,false);
      const frame={id,sig:signature(el),loaded:false};
      frame.proxy=Object.freeze(Object.assign(Object.create(null),{
        postMessage(value,target='/',transfer=undefined) {
          if(frames.get(el)!==frame||!supported(el)||frame.sig!==signature(el))return;
          if(targetMatches(target,'null',origin()))codec.send(send,[id],value,typeof target==='object'?target:transfer);
        }
      }));
      frames.set(el,frame);
      return frame;
    }
    Object.defineProperties(globalThis,{
      __stasisFrameWindow:{value:el=>{const f=frames.get(el);return f&&supported(el)&&f.sig===signature(el)?f.proxy:null;}},
      // IDs, not content or a general realm evaluator. Trusted host
      // embedders can inspect/evaluate a live frame through a WASM export.
      __stasisFrameIds:{value:()=>Array.from(frames,([el,f])=>({id:f.id,title:el.getAttribute('title'),loaded:f.loaded})).filter(f=>f.id)},
      __stasisFrameMutation:{value:record=>{
        if(record.type==='attributes'&&frames.has(record.target)&&['srcdoc','sandbox','src'].includes(record.attributeName))retire(record.target);
        if(record.type==='childList'&&record.removedNodes.length&&frames.size)
          for(const [el] of frames)if(record.removedNodes.some(n=>n===el||n.contains?.(el)))retire(el);
      }}
    });
    function pumpFrames(){
      let fired=0;
      for(const [el,f] of frames)if(!supported(el)||f.sig!==signature(el)||f.id&&!exists(f.id))retire(el);
      for(const el of document.querySelectorAll('iframe[srcdoc][sandbox]')){
        if(!supported(el)||frames.has(el)||frames.size>=maxFrames)continue;
        try{start(el);}catch(error){frames.set(el,{id:0,sig:signature(el),proxy:null,loaded:false});el.dispatchEvent(new Event('error'));console.error('iframe bootstrap failed:',String(error));}
      }
      for(const [el,f] of [...frames]){
        if(!f.id||frames.get(el)!==f)continue;
        fired+=step(f.id);
        if(!f.loaded&&exists(f.id)){f.loaded=true;el.dispatchEvent(new Event('load'));}
        if(frames.get(el)!==f)continue;
        const item=take(f.id);
        if(item){fired++;
          if(item.kind===1){el.dispatchEvent(new Event('error'));console.error('iframe execution failed:',item.data);}
          else{
            let data;try{data=codec.decode(item.data);}catch(_){continue;}
            const ev=new MessageEvent('message',{data,origin:'null'});
            ev.source=f.proxy;globalThis.dispatchEvent(ev);
          }
        }
      }
      return fired;
    }
    // Frame bootstrap is installed after the other guest bootstrap assets.
    // Preserve any intervening wrapper (notably IndexedDB's task pump)
    // instead of calling the workers-only closure again. The current
    // wrapper already schedules at most one main port task per turn.
    const run=globalThis.__stasisRunTimers;
    globalThis.__stasisRunTimers=()=>run()+pumpFrames();
  }
  Object.defineProperty(globalThis,'__stasisInstallFrames',{value:installFrames});
})();
