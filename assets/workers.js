// Dedicated workers execute in separate QuickJS contexts in the same guest
// runtime. All queued work is guest-owned and checkpointed. The native
// bridge transfers data-only graph encodings, never callable/realm objects.
(() => {
  // Optional source comes only from the host-selected immutable bootstrap
  // variant, is captured before application scripts, and never exposed to
  // page/frame code as a worker bootstrap injection API.
  if(typeof globalThis.__stasisDedicatedGraphicsBootstrap==='string'&&globalThis.__stasisDedicatedGraphicsBootstrap)globalThis.__stasisNativeInstallGraphicsSource(globalThis.__stasisDedicatedGraphicsBootstrap);
  delete globalThis.__stasisDedicatedGraphicsBootstrap;
  delete globalThis.__stasisNativeInstallGraphicsSource;
  const traceGraphics=globalThis.__stasisGraphicsTraceEnabled===true;
  if(traceGraphics)globalThis.__stasisGraphicsTraceLog=[];
  function makeCloneCodec(canvasHooks) {
    const cls=globalThis.__stasisNativeCloneClass;
    const nativeView=globalThis.__stasisNativeCloneView;
    const byteLength=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'byteLength').get;
    const detached=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'detached').get;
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
    let rejectObjects=()=>false,portHandle=()=>null,adoptPort=()=>{throw bad("MessagePort support unavailable");},afterTransfer=()=>{};
    function bad(message) { return new ERROR(message,'DataCloneError'); }
    function transfers(option) {
      const value=Array.isArray(option)?option:option?.transfer;
      const buffers=[],ports=[],handles=[],canvases=[],hidden=[],bitmaps=[],result={buffers,ports,handles,canvases,hidden,bitmaps};
      if(value===undefined||value===null)return result;
      // WebIDL sequence<object> conversion precedes transferable validation.
      // Reject primitives before committing any port or buffer transfer.
      const items=[];
      for(const item of value){
        if(item===null||(typeof item!=='object'&&typeof item!=='function'))throw new TypeError('Transfer list elements must be objects');
        if(items.length>=64)throw bad('Transfer list exceeds capacity');
        items.push(item);
      }
      const seen=new Set();
      for(const item of items){
        if(seen.has(item))throw bad('Transfer list must contain distinct transferable objects');
        seen.add(item);
        if(cls(item)===bufferClass)buffers.push(item);
        else if(canvasHooks?.isBitmap(item)){const info=canvasHooks.readBitmap(item);buffers.push(info.pixels.buffer);bitmaps.push({value:item,...info});}
        else if(canvasHooks?.is(item)){
          const info=canvasHooks.prepare(item);let portIndex=-1;
          if(info.port){const handle=portHandle(info.port);if(!handle)throw bad('Invalid canvas presentation capability');portIndex=ports.length;ports.push(info.port);handles.push(handle);hidden.push(portIndex);}
          canvases.push({value:item,width:info.width,height:info.height,portIndex});
        }else {const handle=portHandle(item);if(!handle)throw bad('Unsupported transferable');ports.push(item);handles.push(handle);}
      }
      return result;
    }
    function encode(value,transferPorts=[],transferCanvases=[],hidden=[]) {
      const refs=new Map(), nodes=[], pending=[],imageData=[];
      let properties=0;
      function ref(v) {
        if(v===null || typeof v==='undefined'||typeof v==='boolean'||typeof v==='number'||typeof v==='string'||typeof v==='bigint') return [0,v];
        if(typeof v!=='object' || (domNode && v instanceof domNode)) throw bad('Value cannot be structured-cloned');
        if(refs.has(v))return [1,refs.get(v)];
        if(canvasHooks?.isImageData(v)){
          const info=canvasHooks.readImageData(v);
          if(nodes.length>=MAX_NODES)throw bad('Structured-clone graph exceeds node limit');
          const index=nodes.length;refs.set(v,index);nodes.push(null);
          nodes[index]=['imagedata',info.w,info.h,ref(info.pixels)];
          imageData.push({value:v,...info});
          return [1,index];
        }
        if(canvasHooks?.isBitmap(v)){
          const info=canvasHooks.readBitmap(v);
          if(nodes.length>=MAX_NODES)throw bad('Structured-clone graph exceeds node limit');
          const index=nodes.length;refs.set(v,index);nodes.push(['bitmap',info.w,info.h,info.pixels]);return [1,index];
        }
        if(canvasHooks?.is(v)){
          const info=transferCanvases.find(c=>c.value===v);
          if(!info)throw bad('OffscreenCanvas must be transferred, not cloned');
          if(nodes.length>=MAX_NODES)throw bad('Structured-clone graph exceeds node limit');
          const index=nodes.length;refs.set(v,index);nodes.push(['offscreen',info.width,info.height,info.portIndex]);return [1,index];
        }
        if(portHandle(v)){
          const portIndex=transferPorts.indexOf(v);
          if(portIndex<0)throw bad('MessagePort must be transferred, not cloned');
          if(nodes.length>=MAX_NODES)throw bad('Structured-clone graph exceeds node limit');
          const index=nodes.length;refs.set(v,index);nodes.push(['port',portIndex]);return [1,index];
        }
        if(rejectObjects(v))throw bad('Value cannot be structured-cloned');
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
          if(detached.call(v)||byteLength.call(v)>8*1024*1024) throw bad('Detached or oversized ArrayBuffer');
          desc=['buffer',v];
        } else if(kind===dataViewClass||typedById.has(kind)) {
          let info;try{info=nativeView(v);}catch(e){throw bad(String(e?.message||e));}
          desc=['view',kind===dataViewClass?'DataView':typedById.get(kind),ref(info[0]),info[1],info[2]];
        }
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
      // Getters during graph traversal may have detached or resized a buffer.
      // Revalidate before sending any graph to the native transfer commit.
      for(const [index,v,kind] of pending) {
        if(kind===bufferClass&&(detached.call(v)||byteLength.call(v)>8*1024*1024))throw bad('Detached or oversized ArrayBuffer');
        if(kind===dataViewClass||typedById.has(kind)) {
          let info;try{info=nativeView(v);}catch(e){throw bad(String(e?.message||e));}
          const desc=nodes[index];
          if(refs.get(info[0])!==desc[2][1]||info[1]!==desc[3]||info[2]!==desc[4])throw bad('View changed during structured clone');
        }
      }
      for(const item of imageData){
        const current=canvasHooks.readImageData(item.value);
        if(current.pixels!==item.pixels||current.w!==item.w||current.h!==item.h)throw bad('ImageData changed during structured clone');
      }
      return [root,nodes,hidden];
    }
    function decode(graph,ports=[]) {
      if(!Array.isArray(graph)||(graph.length!==2&&graph.length!==3)||!Array.isArray(graph[1])||graph[1].length>MAX_NODES)throw bad('Invalid structured-clone graph');
      const [root,nodes,hidden=[]]=graph, out=new Array(nodes.length);
      if(!Array.isArray(hidden)||hidden.some(i=>!Number.isInteger(i)||i<0||i>=ports.length)||new Set(hidden).size!==hidden.length)throw bad('Invalid hidden canvas presentation ports');
      const used=new Set();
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
          case 'port':if(!Number.isInteger(n[1])||n[1]<0||n[1]>=ports.length||hidden.includes(n[1]))throw bad('Invalid transferred port index');out[i]=ports[n[1]];break;
          case 'bitmap':if(!canvasHooks)throw bad('ImageBitmap support unavailable');out[i]=canvasHooks.adoptBitmap(n[1],n[2],n[3]);break;
          case 'offscreen':{
            if(!canvasHooks||!Number.isSafeInteger(n[1])||!Number.isSafeInteger(n[2])||!Number.isInteger(n[3])||n[3]<-1||n[3]!==-1&&(!hidden.includes(n[3])||used.has(n[3])))throw bad('Invalid OffscreenCanvas transfer');
            if(n[3]>=0)used.add(n[3]);out[i]=canvasHooks.adopt(n[1],n[2],n[3]>=0?ports[n[3]]:null);break;
          }
          case 'object':out[i]={};break;
          case 'array':out[i]=new Array(n[1]);break;
          case 'date':out[i]=new Date(n[1]);break;
          case 'regex':out[i]=new RegExp(n[1],n[2]);break;
          case 'buffer':if(cls(n[1])!==bufferClass)throw bad('Invalid buffer');out[i]=n[1];break;
          case 'view':case 'imagedata':break;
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
        if(!ctor)throw bad('Invalid typed view');out[i]=n[4]===undefined?new ctor(buffer,n[3]):new ctor(buffer,n[3],n[4]);
      }
      // ImageData uses a reference to the same decoded typed view, so graph
      // aliases (including its backing buffer) retain their identity.
      for(let i=0;i<nodes.length;i++)if(nodes[i][0]==='imagedata'){
        const n=nodes[i];
        if(!canvasHooks||n.length!==4)throw bad('ImageData support unavailable or invalid clone node');
        out[i]=canvasHooks.adoptImageData(n[1],n[2],val(n[3]));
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
      const {buffers,ports,handles,canvases,hidden,bitmaps}=transfers(option);
      const graph=encode(value,ports,canvases,hidden);
      // User getters during graph serialization may have changed or
      // transferred a canvas. Revalidate before any native detachment.
      for(const c of canvases){const current=canvasHooks.prepare(c.value);if(current.width!==c.width||current.height!==c.height||(c.portIndex<0?null:ports[c.portIndex])!==current.port)throw bad('Canvas changed during structured clone');}
      for(const b of bitmaps){const current=canvasHooks.readBitmap(b.value);if(current.pixels!==b.pixels)throw bad('ImageBitmap changed during structured clone');}
      let result;try{result=native(...args,graph,buffers,handles);}catch(e){
        const message=String(e?.message||e);
        if(e instanceof RangeError&&message.startsWith('MessagePort '))throw new ERROR(message,'QuotaExceededError');
        throw bad(message);
      }
      afterTransfer(ports);for(const c of canvases)canvasHooks.detach(c.value);for(const b of bitmaps)canvasHooks.closeBitmap(b.value);return result;
    }
    function readPacket(packet){
      if(!packet||!Array.isArray(packet.ports)||packet.ports.length>64)throw bad('Invalid structured-clone packet');
      const ports=packet.ports.map(adoptPort),data=decode(packet.graph,ports);
      const hidden=packet.graph[2]||[];
      return {data,ports:Object.freeze(ports.filter((_,index)=>!hidden.includes(index)))};
    }
    function clone(value,option){return readPacket(send(cloneNative,[],value,option)).data;}
    return {encode,decode,readPacket,send,clone,bad,addRejectedBrand(reject){const previous=rejectObjects;rejectObjects=value=>previous(value)||reject(value);},installPorts(reject,lookup,adopt,transferred){rejectObjects=reject;portHandle=lookup;adoptPort=adopt;afterTransfer=transferred;},configureCanvasChannels(){canvasHooks?.configureChannels();}};
  }

  // Native capabilities carry sole ownership of endpoints; every receiving
  // wrapper and event is created in its own context. Pending message bytes,
  // including in-flight ports, live in snapshotable guest-native queues.
  function installMessageChannels(codec) {
    const wrappers=new WeakMap(),secret={};let stateOf=()=>null,isChannel=()=>false;
    const pair=globalThis.__stasisNativePortPair, closeNative=globalThis.__stasisNativePortClose;
    const peek=globalThis.__stasisNativePortPeek,info=globalThis.__stasisNativePortInfo,take=globalThis.__stasisNativePortTake,post=globalThis.__stasisNativePortPost;
    const base=globalThis.EventTarget,Message=globalThis.MessageEvent,Exception=globalThis.DOMException;
    const add=base.prototype.addEventListener,remove=base.prototype.removeEventListener,dispatch=base.prototype.dispatchEvent;
    // Local wrappers retain each other, but the registry itself is weak:
    // abandoned local pairs can be reclaimed even if both are started.
    // A started receiver whose peer is remote/in-flight remains rooted
    // until the native endpoint disconnects, transfers or closes.
    const started=new Set(),remoteRoots=new Set(),readyRoots=new Set(),byId=new Map();
    const collected=new FinalizationRegistry(({id,ref})=>{
      started.delete(ref);if(byId.get(id)===ref)byId.delete(id);
    });
    let preferPort=true;
    function state(port){const s=stateOf(port);if(!s)throw new TypeError('Illegal invocation');return s;}
    function detach(port){
      const s=state(port),peer=s.peer;s.peer=null;
      started.delete(s.ref);remoteRoots.delete(port);readyRoots.delete(port);
      if(byId.get(s.id)===s.ref)byId.delete(s.id);
      if(peer&&state(peer).peer===port){state(peer).peer=null;refresh(peer);}
    }
    function refresh(port){
      const s=state(port),meta=info(s.handle);
      if(!meta){detach(port);return;}
      const [id,peerId]=meta;
      let peer=peerId?byId.get(peerId)?.deref():null;
      if(peer&&!info(state(peer).handle))peer=null;
      if(s.peer&&s.peer!==peer&&state(s.peer).peer===port)state(s.peer).peer=null;
      s.peer=peer;
      if(peer){state(peer).peer=port;remoteRoots.delete(peer);remoteRoots.delete(port);}
      else if(s.started&&peek(s.handle)>=0)remoteRoots.add(port);
      else remoteRoots.delete(port);
      if(s.started&&peek(s.handle)>0)readyRoots.add(port);else readyRoots.delete(port);
    }
    function enable(port){const s=state(port);if(!s.started){s.started=true;if(peek(s.handle)>=0){started.add(s.ref);refresh(port);}}}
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
      if(type==='message')enable(port);
    }
    class MessagePort extends base {
      #state;
      static {stateOf=value=>value!==null&&typeof value==='object'&&#state in value?value.#state:null;}
      constructor(token,handle){
        super();if(token!==secret)throw new TypeError('Illegal constructor');
        // Native validates the actual opaque class, not a user-provided ID.
        const meta=info(handle);if(!meta)throw new TypeError('Invalid or detached port capability');
        const id=meta[0],ref=new WeakRef(this);
        this.#state={handle,id,ref,peer:null,started:false,handlers:Object.create(null)};
        byId.set(id,ref);collected.register(this,{id,ref});wrappers.set(handle,ref);
        refresh(this);
      }
      postMessage(message,option=undefined){
        if(arguments.length===0)throw new TypeError('MessagePort.postMessage requires a message');
        const s=state(this);codec.send(post,[s.handle],message,option);
        if(s.peer)refresh(s.peer);
      }
      start(){enable(this);}
      close(){closeNative(state(this).handle);detach(this);}
      get onmessage(){return state(this).handlers.message?.callback||null;}
      set onmessage(fn){setHandler(this,'message',fn);}
      get onmessageerror(){return state(this).handlers.messageerror?.callback||null;}
      set onmessageerror(fn){setHandler(this,'messageerror',fn);}
    }
    function adopt(handle){return wrappers.get(handle)?.deref()||new MessagePort(secret,handle);}
    codec.installPorts(value=>isChannel(value),value=>stateOf(value)?.handle||null,adopt,transferred=>{for(const port of transferred)if(!info(state(port).handle))detach(port);});
    class MessageChannel {
      #pair;
      static {isChannel=value=>value!==null&&typeof value==='object'&&#pair in value;}
      constructor(){
        let handles;try{handles=pair();}catch(error){if(error instanceof RangeError)throw new Exception(error.message,'QuotaExceededError');throw error;}
        this.#pair={port1:adopt(handles[0]),port2:adopt(handles[1])};
      }
      get port1(){return this.#pair.port1;}
      get port2(){return this.#pair.port2;}
    }
    for(const [proto,keys] of [[MessagePort.prototype,['onmessage','onmessageerror']],[MessageChannel.prototype,['port1','port2']]])
      for(const key of keys)Object.defineProperty(proto,key,{enumerable:true});
    Object.defineProperty(MessagePort.prototype,Symbol.toStringTag,{value:'MessagePort',configurable:true});
    Object.defineProperty(MessageChannel.prototype,Symbol.toStringTag,{value:'MessageChannel',configurable:true});
    globalThis.MessagePort=MessagePort;globalThis.MessageChannel=MessageChannel;codec.configureCanvasChannels();
    function next(){
      let port=null,minimum=Infinity;
      for(const ref of started){
        const receiver=ref.deref();if(!receiver){started.delete(ref);continue;}
        const sequence=peek(state(receiver).handle);
        if(sequence<0){started.delete(ref);remoteRoots.delete(receiver);readyRoots.delete(receiver);}
        else {refresh(receiver);if(sequence>0&&sequence<minimum){port=receiver;minimum=sequence;}}
      }
      return port;
    }
    function pumpOne(port){
      const packet=take(state(port).handle);if(!packet)return 0;
      let data,ports,type='message';
      try{({data,ports}=codec.readPacket(packet));}catch(_){type='messageerror';data=null;ports=Object.freeze([]);}
      const event=new Message(type,{data,origin:'',source:null});
      Object.defineProperty(event,'ports',{value:ports,enumerable:true,writable:false,configurable:false});
      try{dispatch.call(port,event);}finally{refresh(port);}
      return 1;
    }
    // The host samples the same port-vs-other choice before executing its
    // separate timer tasks. Consume that reservation exactly once when
    // running the ordinary pump chain; timer counts affect fairness but
    // are added to the returned work count by the host only.
    function allowMainTimers(){return !(next()&&preferPort);}
    function run(other,turn){
      const reserved=turn?.skipTimers===true&&turn.forceOther===true;
      const prior=reserved?turn.priorTimerCount:0;
      const pending=next();
      if(pending&&preferPort&&!reserved){preferPort=false;return pumpOne(pending);}
      const worked=other();
      if(worked||prior){preferPort=true;return worked;}
      if(pending){preferPort=false;return pumpOne(pending);}
      return 0;
    }
    return {run,allowMainTimers};
  }

  // This function runs in a newly created native JSContext. Its own function
  // declarations/prototypes/closures are distinct from the page's realm.
  function workerRealmBootstrap(makeCodec,URLCtor,URLSearchParamsCtor,installNetwork,installWasm,installChannels,installBase64,installCanvas,installFonts,installCrypto,installConsole) {
    const now=globalThis.__stasisNow, read=globalThis.__stasisWorkerRead, resolve=globalThis.__stasisWorkerResolve;
    const classicRead=globalThis.__stasisWorkerClassicRead, classicResolve=globalThis.__stasisWorkerClassicResolve;
    const classicEval=globalThis.__stasisEvalClassic, post=globalThis.__stasisWorkerPost;
    const ready=globalThis.__stasisWorkerReady, closeNative=globalThis.__stasisWorkerClose;
    const report=globalThis.__stasisWorkerFail, unhandled=globalThis.__stasisTakeUnhandledRejections;
    const entry=globalThis.__stasisWorkerEntryURL, isModule=globalThis.__stasisWorkerIsModule;
    class DOMException extends Error {constructor(message='',name='Error'){super(String(message));this.name=String(name);}}
    globalThis.DOMException=DOMException;
    installBase64();
    globalThis.URL=URLCtor;globalThis.URLSearchParams=URLSearchParamsCtor;
    let codec;
    class Event {
      constructor(type,opts={}){this.type=String(type);this.cancelable=!!opts.cancelable;this.bubbles=false;this.defaultPrevented=false;this.target=null;this.currentTarget=null;this.timeStamp=now();this.isTrusted=false;}
      preventDefault(){if(this.cancelable)this.defaultPrevented=true;}
      stopPropagation(){}
      stopImmediatePropagation(){this._stopped=true;}
    }
    class MessageEvent extends Event {
      constructor(type,opts={}){super(type,opts);this.data=Object.prototype.hasOwnProperty.call(opts,'data')?opts.data:null;this.origin=opts.origin||'';this.lastEventId='';this.source=null;this.ports=opts.ports||Object.freeze([]);}
    }
    Object.defineProperty(MessageEvent.prototype,Symbol.toStringTag,{value:'MessageEvent',configurable:true});
    class ErrorEvent extends Event {
      constructor(type,opts={}){super(type,opts);this.message=String(opts.message||'');this.filename=String(opts.filename||'');this.lineno=0;this.colno=0;this.error=opts.error??null;}
    }
    let eventStateOf=()=>null,globalEventState=null;
    function eventState(receiver){const state=receiver===globalThis?globalEventState:eventStateOf(receiver);if(!state)throw new TypeError('Illegal invocation');return state;}
    class EventTarget {
      #state={listeners:new Map(),handlers:new Map()};
      static {eventStateOf=receiver=>receiver!==null&&typeof receiver==='object'&&#state in receiver?receiver.#state:null;}
      addEventListener(type,fn,opts={}){const {listeners}=eventState(this);if(typeof fn!=='function'&&typeof fn?.handleEvent!=='function')return;const k=String(type),list=listeners.get(k)||[];const capture=typeof opts==='boolean'?opts:!!opts.capture;if(!list.some(e=>e.fn===fn&&e.capture===capture))list.push({fn,capture,once:!!opts?.once});listeners.set(k,list);}
      removeEventListener(type,fn,opts={}){const list=eventState(this).listeners.get(String(type));const capture=typeof opts==='boolean'?opts:!!opts.capture;if(list){const i=list.findIndex(x=>x.fn===fn&&x.capture===capture);if(i>=0)list.splice(i,1);}}
      dispatchEvent(event){return this._dispatch(event,this);}
      _dispatch(event,receiver){const {listeners,handlers}=eventState(this);event.target=receiver;event.currentTarget=receiver;for(const x of (listeners.get(event.type)||[]).slice()){if(event._stopped)break;if(x.once)this.removeEventListener(event.type,x.fn,x.capture);if(typeof x.fn==='function')x.fn.call(receiver,event);else x.fn.handleEvent(event);}if(!event._stopped){const handler=handlers.get(event.type);if(typeof handler==='function'&&handler.call(receiver,event)===false)event.preventDefault();}event.currentTarget=null;return !event.defaultPrevented;}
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
    codec=makeCodec(installCanvas());globalThis.structuredClone=codec.clone;
    Object.setPrototypeOf(globalThis,DedicatedWorkerGlobalScope.prototype);
    Object.defineProperty(globalThis,Symbol.toStringTag,{value:'DedicatedWorkerGlobalScope',configurable:true});
    const target=new EventTarget(),targetState=eventState(target);
    globalEventState=targetState;
    globalThis.addEventListener=(...args)=>target.addEventListener(...args);
    globalThis.removeEventListener=(...args)=>target.removeEventListener(...args);
    globalThis.dispatchEvent=e=>target._dispatch(e,globalThis);
    for(const type of ['message','messageerror','error','unhandledrejection'])Object.defineProperty(globalThis,'on'+type,{configurable:true,enumerable:true,get(){return targetState.handlers.get(type)||null;},set(fn){targetState.handlers.set(type,fn!==null&&(typeof fn==='function'||typeof fn==='object')?fn:null);}});
    globalThis.self=globalThis;
    globalThis.name='';
    const url=new URLCtor(entry);
    globalThis.location=Object.freeze({href:entry,protocol:url.protocol,host:url.host,hostname:url.hostname,port:url.port,pathname:url.pathname,search:url.search,hash:url.hash,origin:entry.startsWith('blob:null/')?'null':entry.startsWith('blob:')?new URLCtor(entry.slice(5)).origin:url.origin,toString(){return entry;}});
    globalThis.navigator={userAgent:'StasisEngine (QuickJS; dedicated worker)',language:'en',languages:['en'],onLine:true,hardwareConcurrency:1};
    installConsole();
    const start=now();let latest=0;
    const relativeNow=()=>{latest=Math.max(latest,now()-start);return latest;};
    globalThis.performance={timeOrigin:start,now:relativeNow};
    const NativePromise=globalThis.Promise;
    const microtaskAnchor=NativePromise.resolve(),nativeThen=NativePromise.prototype.then,nativeApply=Reflect.apply;
    Object.defineProperty(microtaskAnchor,'constructor',{value:Object.freeze({[Symbol.species]:NativePromise})});
    globalThis.queueMicrotask=fn=>{
      if(typeof fn!=='function')throw new TypeError('queueMicrotask callback must be a function');
      nativeApply(nativeThen,microtaskAnchor,[()=>fn()]);
    };
    let closed=false, seq=0;const timers=[];
    function schedule(fn,delay,interval,args,kind='timer'){
      if(typeof fn!=='function')throw new TypeError('worker timers require a callback');
      if(closed)return 0;
      if(timers.length>=4096)throw new DOMException('Worker timer capacity exceeded','QuotaExceededError');
      const ms=Math.max(0,Math.min(2147483647,Number(delay)||0));
      const id=++seq;timers.push({id,fn,args,due:now()+ms,interval:interval?Math.max(ms,1):0,kind});return id;
    }
    globalThis.setTimeout=(fn,ms,...args)=>schedule(fn,ms,false,args);
    globalThis.setInterval=(fn,ms,...args)=>schedule(fn,ms,true,args);
    globalThis.clearTimeout=globalThis.clearInterval=id=>{const i=timers.findIndex(t=>t.id===Number(id)&&t.kind!=='raf');if(i>=0)timers.splice(i,1);};
    // Dedicated worker frame callbacks are genuine cooperative timers at
    // the next host-clock frame boundary, with worker-relative timestamps.
    // There is no physical compositor/vsync; a queued callback and its
    // cancellation remain guest-owned across snapshots.
    globalThis.requestAnimationFrame=fn=>{if(typeof fn!=='function')throw new TypeError('worker frame callback required');const t=relativeNow(),period=1000/60,due=(Math.floor(t/period)+1)*period;return schedule(()=>fn(relativeNow()),Math.max(0,due-t),false,[],'raf');};
    globalThis.cancelAnimationFrame=id=>{const i=timers.findIndex(t=>t.id===Number(id)&&t.kind==='raf');if(i>=0)timers.splice(i,1);};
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
    // Same real realm-local crypto installer as the owning document.
    // Its immutable trust decision was passed at the native worker creation.
    const cryptoRealm=installCrypto(globalThis.__stasisWorkerCryptoSecure===true);
    delete globalThis.__stasisWorkerCryptoSecure;
    // Worker fetch/XHR use the owning page's policy-bound lease broker.
    // No other implicit I/O: socket/nested worker/port APIs refuse explicitly.
    function unsupported(){throw new DOMException('This worker I/O API is not implemented','NotSupportedError');}
    installNetwork(true,typeof globalThis.__stasisWorkerNetworkSubmit!=='function');
    installFonts();
    installWasm();
    for(const key of ['WebSocket','EventSource','Worker','SharedWorker','BroadcastChannel'])globalThis[key]=class {constructor(){unsupported();}};
    const channels=installChannels(codec,true);
    globalThis.importScripts=(...urls)=>{
      if(isModule)throw new TypeError('importScripts is not available in module workers');
      for(let spec of urls){spec=String(spec);if(!/^[A-Za-z][A-Za-z0-9+.-]*:|^(\/|\.\.?\/|\?|#)/.test(spec))spec='./'+spec;
        const u=classicResolve(entry,spec), source=classicRead(u);classicEval(source,u);}
    };
    // Native module loader hooks live in this realm and use only the trusted
    // source gateway. Relative imports use the immutable worker entry URL,
    // not the main document's import-map or mutable base.
    Object.defineProperties(globalThis,{
      __stasisModuleNormalize:{value:resolve},
      __stasisModuleSource:{value:read},
      __stasisModuleMetadataUrl:{value:url=>url},
      __stasisWorkerStartModule:{value:()=>{import(entry).then(ready,error=>report(formatError(error),true));}},
      __stasisWorkerDeliver:{value:graph=>{if(closed)return;let received;try{received=codec.readPacket(graph);}catch(error){globalThis.dispatchEvent(new MessageEvent('messageerror'));return;}globalThis.dispatchEvent(new MessageEvent('message',received));}},
      __stasisWorkerTick:{value:()=>{
        if(closed)return false;
        const diagnostics=unhandled();for(const x of diagnostics.rejections) {
          const event=new Event('unhandledrejection',{cancelable:true});event.promise=x.promise;event.reason=x.reason;
          if(globalThis.dispatchEvent(event))report(formatError(x.reason),false);
        }
        return channels.run(()=>{
        if(cryptoRealm.pump())return 1;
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

  const codec=makeCloneCodec(globalThis.__stasisTakeCanvasTransferHooks?.());
  const source=globalThis.__stasisModuleSource;
  const create=globalThis.__stasisNativeWorkerCreate, send=globalThis.__stasisNativeWorkerSend;
  const step=globalThis.__stasisNativeWorkerStep, take=globalThis.__stasisNativeWorkerTake;
  const terminate=globalThis.__stasisNativeWorkerTerminate, exists=globalThis.__stasisNativeWorkerExists;
  const URLCtor=globalThis.URL;
  const normalizeModule=__stasisModuleURL, addressModule=__stasisModuleAddress;
  const bootstrapCode='(()=>{'+StasisURLSearchParams.toString()+';'+StasisURL.toString()+';('+workerRealmBootstrap.toString()+')('+makeCloneCodec.toString()+',StasisURL,StasisURLSearchParams,'+__stasisInstallNetworkRealm.toString()+','+__stasisInstallNestedWasmRealm.toString()+','+installMessageChannels.toString()+','+__stasisInstallBase64.toString()+','+StasisInstallCanvasRealm.toString()+','+__stasisInstallFontsRealm.toString()+','+__stasisInstallCryptoRealm.toString()+','+__stasisInstallConsoleRealm.toString()+');})()';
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
  // Classic importScripts uses URL references, not the page's import map.
  // An external HTTPS address is only a candidate; its source must come
  // from the dedicated trusted host callback, on every actual read.
  function classicNormalizeGateway(entry,_referrer,spec){
    if(getOrigin(entry)!==getOrigin(docAddress()))throw new DOMException('Cross-origin worker resource denied','SecurityError');
    if(entry.startsWith('blob:')&&!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(spec))throw new TypeError('Relative imports from blob workers are unsupported');
    if(String(spec).startsWith('blob:'))throw new TypeError('Only the captured entry blob is supported');
    const url=addressModule(spec,entry);
    if(getOrigin(url)!==getOrigin(entry)&&!url.startsWith('https://'))throw new DOMException('External classic worker scripts require HTTPS','SecurityError');
    return url;
  }
  function classicSourceGateway(entry,url){
    if(classicNormalizeGateway(entry,entry,url)!==url)throw new TypeError('Invalid classic worker script URL');
    if(getOrigin(entry)===getOrigin(url))return source(url);
    // A null marker is interpreted by the native worker resolver only.
    // The host capability itself is hidden from every JS realm; direct
    // main-page calls to the gateway cannot retrieve external source.
    // Never fall back to the ordinary module registry or CORS permission.
    return null;
  }
  Object.defineProperties(globalThis,{
    __stasisWorkerNormalizeGateway:{value:normalizeGateway},
    __stasisWorkerSourceGateway:{value:sourceGateway},
    __stasisWorkerClassicNormalizeGateway:{value:classicNormalizeGateway},
    __stasisWorkerClassicSourceGateway:{value:classicSourceGateway}
  });
  class MessageEvent extends Event {
    constructor(type,opts={}){super(type,opts);this.data=Object.prototype.hasOwnProperty.call(opts,'data')?opts.data:null;this.origin=opts.origin||'';this.source=null;this.ports=opts.ports||Object.freeze([]);this.lastEventId='';}
  }
  Object.defineProperty(MessageEvent.prototype,Symbol.toStringTag,{value:'MessageEvent',configurable:true});
  class ErrorEvent extends Event {
    constructor(type,opts={}){super(type,opts);this.message=String(opts.message||'');this.filename=String(opts.filename||'');this.lineno=0;this.colno=0;this.error=opts.error??null;}
  }
  if(typeof globalThis.MessageEvent!=='function')globalThis.MessageEvent=MessageEvent;
  if(typeof globalThis.ErrorEvent!=='function')globalThis.ErrorEvent=ErrorEvent;
  const channels=installMessageChannels(codec);

  // BroadcastChannel within the page's own realm. No ambient transport,
  // shared host registry, or cross-instance/channel authority is implied.
  // Membership is fixed at post time, and each receiver gets a separate
  // clone. Native serialization bounds each payload at 8 MiB, and at
  // most eight messages are retained in the guest-owned pending queue.
  const broadcastState=new WeakMap(),broadcastRefs=new Set(),broadcastRoots=new Set(),broadcastQueue=[];
  const broadcastCollected=new FinalizationRegistry(ref=>broadcastRefs.delete(ref));
  const broadcastOrigin=()=>String(globalThis.location?.origin||'null');
  const broadcastDispatch=EventTarget.prototype.dispatchEvent;
  function broadcastBrand(channel){
    const meta=broadcastState.get(channel);
    if(!meta)throw new TypeError('Illegal invocation');
    return meta;
  }
  function refreshBroadcast(channel){
    const meta=broadcastBrand(channel);
    if(!meta.closed&&((channel._listeners?.message?.length||0)+(channel._listeners?.messageerror?.length||0)))broadcastRoots.add(channel);
    else broadcastRoots.delete(channel);
  }
  class BroadcastChannel extends EventTarget {
    constructor(name){
      super();
      if(arguments.length===0)throw new TypeError('BroadcastChannel name is required');
      name=String(name);
      const origin=broadcastOrigin();
      if(origin==='null'||!/^https?:\/\//.test(origin))throw new DOMException('BroadcastChannel requires a tuple document origin','SecurityError');
      if(name.length>1024)throw new DOMException('BroadcastChannel name exceeds limit','QuotaExceededError');
      for(const ref of broadcastRefs)if(!ref.deref())broadcastRefs.delete(ref);
      if(broadcastRefs.size>=128)throw new DOMException('BroadcastChannel membership limit exceeded','QuotaExceededError');
      const ref=new WeakRef(this);
      broadcastState.set(this,{name,origin,ref,closed:false});
      broadcastRefs.add(ref);broadcastCollected.register(this,ref,this);
    }
    get name(){return broadcastBrand(this).name;}
    addEventListener(type,fn,options){broadcastBrand(this);super.addEventListener(type,fn,options);refreshBroadcast(this);}
    removeEventListener(type,fn,options){broadcastBrand(this);super.removeEventListener(type,fn,options);refreshBroadcast(this);}
    postMessage(message){
      const meta=broadcastBrand(this);
      if(arguments.length===0)throw new TypeError('BroadcastChannel message is required');
      if(meta.closed)throw new DOMException('BroadcastChannel is closed','InvalidStateError');
      if(meta.origin!==broadcastOrigin())throw new DOMException('BroadcastChannel document origin changed','SecurityError');
      const recipients=[];
      for(const ref of broadcastRefs){
        const receiver=ref.deref();
        if(!receiver){broadcastRefs.delete(ref);continue;}
        const other=broadcastBrand(receiver);
        if(receiver!==this&&!other.closed&&other.origin===meta.origin&&other.name===meta.name)recipients.push(receiver);
      }
      if(recipients.length&&broadcastQueue.length>=8)throw new DOMException('BroadcastChannel pending queue limit exceeded','QuotaExceededError');
      // One clone at send time invokes sender getters only once, even
      // when there are no recipients. No transfer list is supported.
      const data=codec.clone(message);
      // Getters may close channels or recursively post during serialization.
      // Recheck capacity on the final append; an outer post cannot exceed it.
      const live=recipients.filter(receiver=>!broadcastBrand(receiver).closed);
      if(live.length){
        if(broadcastQueue.length>=8)throw new DOMException('BroadcastChannel pending queue limit exceeded','QuotaExceededError');
        broadcastQueue.push({data,origin:meta.origin,recipients:live});
      }
    }
    close(){
      const meta=broadcastBrand(this);
      if(meta.closed)return;
      meta.closed=true;
      broadcastRefs.delete(meta.ref);broadcastRoots.delete(this);broadcastCollected.unregister(this);
      for(let i=broadcastQueue.length-1;i>=0;i--){
        const item=broadcastQueue[i];item.recipients=item.recipients.filter(receiver=>receiver!==this);
        if(!item.recipients.length)broadcastQueue.splice(i,1);
      }
    }
  }
  for(const type of ['message','messageerror'])Object.defineProperty(BroadcastChannel.prototype,'on'+type,{configurable:true,enumerable:true,
    get(){broadcastBrand(this);return this._onHandlers?.[type]||null;},
    set(fn){broadcastBrand(this);setHandlerImpl(this,type,fn);refreshBroadcast(this);}});
  Object.defineProperty(BroadcastChannel.prototype,Symbol.toStringTag,{value:'BroadcastChannel',configurable:true});
  globalThis.BroadcastChannel=BroadcastChannel;
  codec.addRejectedBrand(value=>broadcastState.has(value));
  function pumpBroadcast(){
    const item=broadcastQueue.shift();
    if(!item)return 0;
    let delivered=0;
    for(const receiver of item.recipients){
      const meta=broadcastBrand(receiver);
      if(meta.closed||meta.origin!==broadcastOrigin())continue;
      let event;
      try{event=new MessageEvent('message',{data:codec.clone(item.data),origin:item.origin});}
      catch(_){event=new MessageEvent('messageerror',{origin:item.origin});}
      try{broadcastDispatch.call(receiver,event);}catch(error){console.error('BroadcastChannel listener failed:',String(error));}
      finally{refreshBroadcast(receiver);}
      delivered++;
    }
    return delivered;
  }

  function installDedicatedWorkers(codec,bootstrapCode,canonical,docAddress,verifyEntry,sourceGateway,allowed=()=>true,diagnostic=false,ownerTrusted=()=>false) {
    const create=globalThis.__stasisNativeWorkerCreate,send=globalThis.__stasisNativeWorkerSend;
    const step=globalThis.__stasisNativeWorkerStep,take=globalThis.__stasisNativeWorkerTake;
    const counts=globalThis.__stasisNativeWorkerQueueCounts;
    const terminate=globalThis.__stasisNativeWorkerTerminate,exists=globalThis.__stasisNativeWorkerExists;
    const workerList=new Map(),brands=new WeakMap();
      class Worker extends EventTarget {
    constructor(scriptURL,options={}){
      super();
      const type=options?.type??'classic';
      if(type!=='classic'&&type!=='module')throw new TypeError('Invalid worker type');
      if(options?.credentials&&options.credentials!=='same-origin'&&options.credentials!=='omit')throw new DOMException('Worker credentials mode unsupported','NotSupportedError');
      if(!allowed())throw new DOMException('Worker creation disabled in this frame','SecurityError');
      const url=canonical(scriptURL,docAddress());
      verifyEntry(url);
      let text;
      if(url.startsWith('blob:')){
        const read=globalThis.__stasisReadBlobWorker;if(typeof read!=='function')throw new DOMException('Blob worker URLs are unavailable','NetworkError');
        text=read(url);
      }else{try{text=sourceGateway(url,url);}catch(error){throw new DOMException(String(error?.message||error),'NetworkError');}}
      if(typeof text!=='string')throw new DOMException('Worker script unavailable','NetworkError');
      const name=String(options?.name??'');if(name.length>1024)throw new DOMException('Worker name exceeds limit','QuotaExceededError');
      const id=create(url,text,'globalThis.__stasisWorkerCryptoSecure='+JSON.stringify(ownerTrusted()===true)+';'+bootstrapCode+';globalThis.name='+JSON.stringify(name)+';',type==='module');
      brands.set(this,{id,url});workerList.set(id,this);
    }
    postMessage(value,options){const state=brands.get(this);if(!state)throw new TypeError('Illegal invocation');if(exists(state.id))codec.send(send,[state.id],value,options);}
    terminate(){const state=brands.get(this);if(!state)throw new TypeError('Illegal invocation');terminate(state.id);workerList.delete(state.id);}
  }
  for(const type of ['message','messageerror','error'])Object.defineProperty(Worker.prototype,'on'+type,{configurable:true,enumerable:true,get(){return this._onHandlers?.[type]||null;},set(fn){setHandlerImpl(this,type,fn);}});
  Object.defineProperty(globalThis,'Worker',{value:Worker,writable:true,configurable:true});
  if(typeof globalThis.structuredClone!=='function')globalThis.structuredClone=codec.clone;
  let pumping=false;
  function pump(pressure=false){
    if(pumping)throw new DOMException('Worker pump is already active','InvalidStateError');
    pumping=true;let fired=0;
    try{
      for(const [id,worker] of [...workerList]) {
        if(!exists(id)){workerList.delete(id);continue;}
        // Pressure checkpoints drain already-produced messages first,
        // without an unrelated timer task in the worker or owner frame.
        const packed=pressure?counts(id):0;
        const inbox=packed&255,outbox=packed>>>8;
        // A full input queue must gain room *before* an owner message
        // callback can enqueue still more input. Do not deliver outgoing
        // callbacks during this particular high-inbox pressure step.
        if(pressure&&inbox>=32&&outbox<96){
          fired+=step(id,true);
          continue;
        }
        let item=pressure?take(id):null;
        if(!item){fired+=step(id,pressure);item=take(id);}
        if(item){
          fired++;
          if(item.kind===1)worker.dispatchEvent(new ErrorEvent('error',{message:item.data,filename:brands.get(worker)?.url,cancelable:true}));
          else {
            let received;try{received=codec.readPacket(item.data);}catch(error){}
            if(diagnostic&&received?.data?.__stasisGraphicsTrace){if(globalThis.__stasisGraphicsTraceLog.length<200)globalThis.__stasisGraphicsTraceLog.push(received.data.__stasisGraphicsTrace);}else worker.dispatchEvent(received?new MessageEvent('message',received):new MessageEvent('messageerror'));
          }
        }
        if(!exists(id))workerList.delete(id);
      }
    }finally{pumping=false;}
    return fired;
  }
  return pump;
  }
  const pump=installDedicatedWorkers(codec,bootstrapCode,canonical,docAddress,url=>sameOrigin(url,docAddress()),sourceGateway,()=>true,traceGraphics,__stasisCryptoRealm.isTrusted);
  Object.defineProperty(globalThis,'__stasisPumpWorkers',{value:()=>pump()});
  // No timer flood and no concurrent callbacks: host only invokes this
  // through a fresh eval/checkpoint when native queues are under pressure.
  let drainPressure=()=>pump(true);
  Object.defineProperty(globalThis,'__stasisDrainWorkerPressure',{value:()=>drainPressure()});
  const runTimers=globalThis.__stasisRunTimers;
  const runWithoutChannels=turn=>runTimers(turn)+pump()+pumpBroadcast();
  Object.defineProperty(globalThis,'__stasisMainTimerAdmission',{value:()=>channels.allowMainTimers()});
  globalThis.__stasisRunTimers=turn=>channels.run(()=>runWithoutChannels(turn),turn);
  // Sandboxed inline browsing contexts. They deliberately use the same
  // bounded native data-only queues as dedicated workers, but the native
  // frame constructor supplies an independent DOM realm, not worker I/O.
  function installFrames(frameDOMSource) {
    if(typeof frameDOMSource!=='string'||globalThis.__stasisFrameWindow)throw new TypeError('invalid iframe bootstrap');
    const frameCreate=globalThis.__stasisNativeFrameCreate,counts=globalThis.__stasisNativeWorkerQueueCounts;
    const frames=new Map(),navigationOverrides=new Map();
    // Embedding callback is a bootstrap-only capability: page scripts
    // cannot call it directly to bypass the snapshot-owned navigation cap.
    const suppliedResolver=globalThis.__stasisResolveFrameDocument;
    const resolveDocument=typeof suppliedResolver==='function'&&Reflect.deleteProperty(globalThis,'__stasisResolveFrameDocument')?suppliedResolver:null;
    const suppliedInlineResolver=globalThis.__stasisResolveInlineFrameResources;
    const resolveInline=typeof suppliedInlineResolver==='function'&&Reflect.deleteProperty(globalThis,'__stasisResolveInlineFrameResources')?suppliedInlineResolver:null;
    const maxFrames=8,maxExternalNavigations=128;
    let externalNavigations=0;
    const origin=()=>{try{return new URL(location.href).origin;}catch(_){return 'null';}};
    function sandbox(el){return el.hasAttributeNS(null,'sandbox')?el.getAttributeNS(null,'sandbox').toLowerCase().split(/\s+/):null;}
    function supported(el) {
      if(!el.isConnected||el.ownerDocument!==document||navigationOverrides.get(el)?.blank)return false;
      if(el.hasAttributeNS(null,'srcdoc'))return el.hasAttributeNS(null,'sandbox')&&(!sandbox(el).includes('allow-same-origin')||!!resolveInline);
      return typeof resolveDocument==='function'&&el.hasAttributeNS(null,'src')&&!!el.getAttributeNS(null,'src').trim();
    }
    function signature(el) {return JSON.stringify([el.getAttributeNS(null,'srcdoc'),el.getAttributeNS(null,'sandbox'),el.getAttributeNS(null,'src')]);}
    function retire(el,keepNavigation=false) {
      const f=frames.get(el);if(f){frames.delete(el);if(f.id)terminate(f.id);}
      if(!keepNavigation)navigationOverrides.delete(el);
    }
    function externalURL(value,base) {
      const text=String(value);if(!text||text.length>8192||/[\x00-\x20\x7f\\]/.test(text))throw new DOMException('Invalid iframe URL','SecurityError');
      const address=__stasisModuleAddress(text,base);
      const u=new URLCtor(address);if(u.protocol!=='https:'||!u.host||u.host.includes('@'))throw new DOMException('Only explicitly approved HTTPS iframe URLs are supported','SecurityError');
      return address;
    }
    function targetMatches(value,target,defaultOrigin) {
      if(value&&typeof value==='object')value=value.targetOrigin??'/';
      const t=String(value??'/');
      if(t==='*')return true;
      if(t==='/')return defaultOrigin!=='null'&&defaultOrigin===target;
      let u;try{u=new URLCtor(t);if(u.origin==='null')throw new Error();}catch(_){throw new DOMException('Invalid target origin','SyntaxError');}
      return u.origin===target&&target!=='null';
    }
    function frameRealmBootstrap(makeCodec,scriptAllowed,parentOrigin,installChannels,frameURL,frameOrigin,viewport,installWorkers,workerSource,installNetwork,installBlob,parentTrusted) {
      // Ordinary document source is captured data, not trusted executable
      // enrollment. It shares the already-bounded native capture table.
      const extraCapture=globalThis.__stasisFrameWorkerResources;
      if(!extraCapture||typeof extraCapture.html!=='string')throw new TypeError('invalid frame document data');
      const {html,capture}=extraCapture;
      // Frame inherits the top-level creation context, not a misleading
      // opaque frame-origin string; no new network or storage authority.
      __stasisCryptoRealm.setOwnerTrust(parentTrusted===true);
      const codec=makeCodec(globalThis.__stasisTakeCanvasTransferHooks?.()), post=globalThis.__stasisWorkerPost;
      const report=globalThis.__stasisWorkerFail, unhandled=globalThis.__stasisTakeUnhandledRejections;
      // No native resolver, broker or host functions (other than pure layout
      // and entropy) are installed in a frame. This proxy is realm-local.
      function accepts(value) {
        if(value&&typeof value==='object')value=value.targetOrigin??'/';
        const t=String(value??'/');
        if(t==='*')return true;
        if(t==='/')return frameOrigin!=='null'&&frameOrigin===parentOrigin;
        let u;try{u=new URL(t);if(u.origin==='null')throw new Error();}catch(_){throw new DOMException('Invalid target origin','SyntaxError');}
        return parentOrigin!=='null'&&u.origin===parentOrigin;
      }
      const parentProxy=Object.assign(Object.create(null),{
        postMessage(value,target='/',transfer=undefined) {
          if(accepts(target))codec.send(post,[],capture?{kind:'message',data:value}:value,typeof target==='object'?target:transfer);
        }
      });
      // Self aliases preserve the restricted WindowProxy identity; they
      // never expose the parent's realm, document or host capabilities.
      for(const key of ['window','self','frames'])parentProxy[key]=parentProxy;
      Object.freeze(parentProxy);
      Object.defineProperties(globalThis,{
        parent:{value:parentProxy},top:{value:parentProxy},frameElement:{value:null},origin:{value:frameOrigin}
      });
      const inlineBase=capture?.inlineBase||null,moduleBase=inlineBase||frameURL;
      if(capture&&!inlineBase){
        const u=new URL(frameURL);
        Object.assign(location,{href:frameURL,protocol:u.protocol,host:u.host,hostname:u.hostname,port:u.port,pathname:u.pathname,search:u.search,origin:u.origin});
      }else Object.assign(location,{href:'about:srcdoc',protocol:'about:',pathname:'srcdoc',origin:'null'});
      if(inlineBase)Object.defineProperty(document,'_stasisInheritedBaseURL',{value:inlineBase});
      const deny=()=>{throw new DOMException('This isolated frame has no ambient external I/O','SecurityError');};
      location.assign=location.replace=location.reload=deny;
      // A distinct, opaque-origin storage namespace must not accidentally
      // grant same-origin storage (even within its own isolated DOM).
      Object.defineProperties(globalThis,{
        localStorage:{get:deny,configurable:false},sessionStorage:{get:deny,configurable:false},
        SharedWorker:{value:class{constructor(){deny();}}},WebSocket:{value:class{constructor(){deny();}}}
      });
      Object.defineProperty(document,'cookie',{get:deny,set:deny});
      // Pure JS data constructors and object URLs. The isolated initializer
      // has no broker endpoints, and Blob's HTTP fallback remains denied.
      installNetwork(false,true,lookupDataResponse);installBlob(true);
      function selfTarget(target){
        if(target&&typeof target==='object')target=target.targetOrigin??'/';
        const t=String(target??'/');
        if(t==='*')return true;if(t==='/')return frameOrigin!=='null';
        let u;try{u=new URL(t);if(u.origin==='null')throw new Error();}catch(_){throw new DOMException('Invalid target origin','SyntaxError');}
        return frameOrigin!=='null'&&u.origin===frameOrigin;
      }
      const selfDelivery=received=>globalThis.dispatchEvent(new MessageEvent('message',{...received,origin:frameOrigin,source:globalThis}));
      globalThis.postMessage=(value,target='/',transfer=undefined)=>{
        if(selfTarget(target)){const copy=codec.readPacket(codec.send(globalThis.__stasisNativeClone,[],value,typeof target==='object'?target:transfer));setTimeout(()=>selfDelivery(copy),0);}
      };
      globalThis.structuredClone=codec.clone;
      class MessageEvent extends Event {
        constructor(type,options={}){super(type,options);this.data=Object.prototype.hasOwnProperty.call(options,'data')?options.data:null;this.origin=options.origin||'';this.source=options.source||null;this.ports=options.ports||Object.freeze([]);this.lastEventId='';}
      }
      globalThis.MessageEvent=MessageEvent;
      Object.defineProperty(MessageEvent.prototype,Symbol.toStringTag,{value:'MessageEvent',configurable:true});
      class ErrorEvent extends Event {
        constructor(type,options={}){super(type,options);this.message=String(options.message||'');this.filename=String(options.filename||'');this.lineno=0;this.colno=0;this.error=options.error??null;}
      }
      globalThis.ErrorEvent=ErrorEvent;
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
      // Captured external documents receive only approved bytes. A resolver
      // closure is local to this context; no user host callback is copied.
      let parserResults=null,immediateResults=[],finished=false,allowContentScript=scriptAllowed,startupTurns=0;
      Object.defineProperty(globalThis,'__stasisFrameScriptAllowed',{get:()=>allowContentScript});
      // extraCapture is the original data-only native enrollment.
      const assets=Object.freeze(Object.assign(Object.create(null),capture?.resources||{},inlineBase?extraCapture.modules||{}:{}));
      const workerAssets=Object.freeze(Object.assign(Object.create(null),extraCapture.workers||{}));
      const dataAssets=Object.freeze(Object.assign(Object.create(null),extraCapture.data||{}));
      if(!Reflect.deleteProperty(globalThis,'__stasisFrameWorkerResources'))throw new Error('frame worker source initialization failed');
      const responseHeaders=new Set(['cache-control','content-language','content-type','expires','last-modified','pragma']);
      let dataReads=0,dataBytes=0;
      function lookupDataResponse(raw,mode){
        if(!capture||!allowContentScript||++dataReads>128)return null;
        let address;
        try {
          if(typeof raw!=='string'||!raw.startsWith('https:'))return null;
          address=__stasisModuleAddress(raw,frameURL);
          if(new URL(address).protocol!=='https:')return null;
        }catch(_){return null;}
        if(!Object.prototype.hasOwnProperty.call(dataAssets,address))return null;
        const item=dataAssets[address],same=frameOrigin!=='null'&&new URL(address).origin===frameOrigin;
        if(!same&&(mode==='same-origin'||(item.allowOrigin!=='*'&&item.allowOrigin!==frameOrigin)))return null;
        // Per-frame cumulative serialized response-byte budget and attempt
        // count are in the snapshot; no fresh host query is authorized.
        if(dataBytes+item.bodyBase64.length>32*1024*1024)return null;
        dataBytes+=item.bodyBase64.length;
        return {url:address,type:same?'basic':'cors',headers:same?item.headers:item.headers.filter(([key])=>responseHeaders.has(key)),bodyBase64:item.bodyBase64};
      }
      function approvedWorkerSource(url){
        return Object.prototype.hasOwnProperty.call(workerAssets,url)?workerAssets[url]:
               !inlineBase&&Object.prototype.hasOwnProperty.call(assets,url)?assets[url]:null;
      }
      const frameCanonical=(value,base)=>String(value).startsWith('blob:')?String(value):__stasisModuleAddress(value,base);
      const tupleOrigin=capture?new URL(frameURL).origin:'null';
      function verifyEntry(url) {
        if(url.startsWith('blob:')){
          if(!url.startsWith('blob:'+frameOrigin+'/'))deny();
          return;
        }
        if(!capture||new URL(url).origin!==tupleOrigin)deny();
      }
      function capturedSource(entry,url){
        verifyEntry(entry);
        if(url.startsWith('blob:'))return null;
        return approvedWorkerSource(url);
      }
      function normalizeWorker(entry,referrer,spec,classic){
        verifyEntry(entry);
        if(String(spec)===entry)return entry;
        const base=classic?entry:referrer;
        if(base.startsWith('blob:')&&!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(spec))throw new TypeError('Relative imports from blob workers are unsupported');
        const url=classic?__stasisModuleAddress(spec,base):__stasisModuleURL(spec,base);
        if(!classic&&new URL(url).origin!==tupleOrigin)deny();
        if(typeof approvedWorkerSource(url)!=='string')deny();
        return url;
      }
      Object.defineProperties(globalThis,{
        __stasisWorkerNormalizeGateway:{value:(entry,referrer,spec)=>normalizeWorker(entry,referrer,spec,false)},
        __stasisWorkerSourceGateway:{value:capturedSource},
        __stasisWorkerClassicNormalizeGateway:{value:(entry,referrer,spec)=>normalizeWorker(entry,referrer,spec,true)},
        __stasisWorkerClassicSourceGateway:{value:capturedSource}
      });
      const pumpWorkers=installWorkers(codec,workerSource,frameCanonical,()=>capture?document.baseURI:frameURL,verifyEntry,capturedSource,()=>allowContentScript,false,__stasisCryptoRealm.isTrusted);
      function control(kind,data){codec.send(post,[],{kind,data},undefined);}
      function finishExternal(){
        if(finished||!parserResults)return;
        if(parserResults.some(x=>x.status==='pending')){if(++startupTurns<256)return;finished=true;report('iframe parser module startup exceeded turn limit',true);return;}
        finished=true;
        for(const result of immediateResults.concat(parserResults)){
          const script=document.scripts[result.index];
          if(result.status==='error'){
            if(script)script.dispatchEvent(new Event('error'));
            report('iframe script failed: '+String(result.error||result.src),false);
          }else if(result.status==='ok'&&result.src&&script)script.dispatchEvent(new Event('load'));
        }
        document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));
        document.readyState='complete';dispatchEvent(new Event('load'));
        control('loaded',null);
      }
      function installExternalLocation(){
        // Only self-navigation is modeled. A control packet can retire
        // this frame, never another context or the parent browsing surface.
        const current=location.href;
        function navigate(value){
          if(!allowContentScript)deny();
          const address=__stasisModuleAddress(String(value),current),u=new URL(address);
          if(u.protocol!=='https:'||!u.host||u.host.includes('@'))deny();
          control('navigate',address);
        }
        location.assign=navigate;location.replace=navigate;location.reload=()=>navigate(current);
        Object.defineProperty(location,'href',{get:()=>current,set:navigate,enumerable:true,configurable:false});
        // No same-document history stack or ancestor navigation is implied.
        history.pushState=history.replaceState=history.go=history.back=history.forward=deny;
      }
      function startExternal(){
        // Native layout/parser operates on host-approved HTML/CSS bytes only.
        // Refuse CSP meta execution rather than silently implementing a subset.
        const inertTree=globalThis.__stasisNativeLayout(html,null,{inertHTML:true});
        const hasCsp=(function has(n){return n.kind==='element'&&n.name.toLowerCase()==='meta'&&(n.attributes||[]).some(([k,v])=>k.toLowerCase()==='http-equiv'&&v.toLowerCase()==='content-security-policy')||(n.children||[]).some(has);})(inertTree);
        allowContentScript=scriptAllowed&&!hasCsp;
        const styles=Object.freeze(Object.assign(Object.create(null),capture.stylesheets||{}));
        function source(url){return Object.prototype.hasOwnProperty.call(assets,url)?assets[url]:null;}
        Object.defineProperty(globalThis,'__stasisResolveModuleSource',{value:source});
        // Initial CSS URLs are resolved against the document base rather
        // than relying on the parent realm's resource cache.
        const stylesheetSources=Object.assign(Object.create(null),styles);
        const elements=[];(function walk(n){if(n.kind==='element')elements.push(n);for(const c of n.children||[])walk(c);})(inertTree);
        let base=moduleBase;
        const baseNode=elements.find(n=>n.name.toLowerCase()==='base'&&(n.attributes||[]).some(([k])=>k.toLowerCase()==='href'));
        if(baseNode)try{base=__stasisModuleAddress(baseNode.attributes.find(([k])=>k.toLowerCase()==='href')[1],moduleBase);}catch(_){}
        const blockedStyles=new Set(),links=[];
        for(const node of elements)if(node.name.toLowerCase()==='link'){
          const attrs=Object.fromEntries((node.attributes||[]).map(([k,v])=>[k.toLowerCase(),v]));
          if(!(attrs.rel||'').toLowerCase().split(/\s+/).includes('stylesheet')||!attrs.href)continue;
          let address;try{address=__stasisModuleAddress(attrs.href,base);}catch(_){continue;}
          if(attrs.integrity)blockedStyles.add(address);
          links.push([attrs.href,address]);
        }
        for(const address of blockedStyles)delete stylesheetSources[address];
        for(const [raw,address] of links)if(!blockedStyles.has(address)&&Object.prototype.hasOwnProperty.call(styles,address))stylesheetSources[raw]=styles[address];
        const tree=globalThis.__stasisNativeLayout(html,viewport,{stylesheets:stylesheetSources,nativeTransferred:false});
        document.readyState='loading';globalThis.__stasisLoadTransfer(tree);
        // Marking a parser script prevents on-connect rerun; initialize
        // document base/import map before installing the href setter.
        globalThis.__stasisRunScripts([],moduleBase);
        if(!inlineBase)installExternalLocation();
        if(!allowContentScript){parserResults=[];finishExternal();return;}
        globalThis.__stasisRegisterModules(assets,moduleBase);
        const immediate=[],deferred=[];
        for(const [index,script] of Array.from(document.scripts).entries()){
          const type=(script.getAttributeNS(null,'type')||'').trim().toLowerCase(),module=type==='module';
          if(!module&&!['','text/javascript','application/javascript','text/ecmascript','application/ecmascript'].includes(type))continue;
          if(!module&&script.noModule)continue;
          const raw=script.getAttributeNS(null,'src');
          let src=null,code=script.textContent;
          if(raw!==null){
            try{src=__stasisModuleAddress(raw,script.baseURI);code=script.hasAttributeNS(null,'integrity')?null:source(src);}catch(_){code=null;}
            if(typeof code!=='string'){script.dispatchEvent(new Event('error'));report('iframe external script not captured: '+String(raw),false);continue;}
          }
          (module||script.hasAttributeNS(null,'defer')?deferred:immediate).push({index,kind:module?'module':'classic',src,code});
        }
        immediateResults=globalThis.__stasisRunScripts(immediate);
        document.readyState='interactive';parserResults=globalThis.__stasisRunScripts(deferred);finishExternal();
      }
      Object.defineProperties(globalThis,{
        __stasisWorkerDeliver:{value:graph=>{
          let received;try{received=codec.readPacket(graph);}catch(_){dispatchEvent(new MessageEvent('messageerror'));return;}
          if(capture?.parentRootClass){
            const packet=received.data;
            // Parent facade writes are data-only control packets, not
            // alias JS objects. Normal author messages are wrapped on send.
            if(packet?.kind==='rootClass'){
              if(typeof packet.value==='string'&&packet.value.length<=4096&&document.documentElement)
                document.documentElement.className=packet.value;
              return;
            }
            if(packet?.kind!=='message')return;
            received.data=packet.data;
          }
          dispatchEvent(new MessageEvent('message',{...received,origin:parentOrigin,source:parentProxy}));
        }},
        __stasisWorkerPressureTick:{value:()=>pumpWorkers(true)>0},
        __stasisWorkerTick:{value:()=>{
          for(const item of unhandled().rejections){
            const e=new Event('unhandledrejection',{cancelable:true});e.reason=item.reason;e.promise=item.promise;
            if(dispatchEvent(e))report(String(item.reason),false);
          }
          const did=channels.run(()=>__stasisRunTimers()+pumpWorkers())>0;if(capture)finishExternal();return did;
        }},
        __stasisFrameStart:{value:()=>{
          // Parser-produced scripts do not execute on arbitrary DOM insert;
          // initial inline classic scripts run only when sandbox permits.
          if(capture){startExternal();return;}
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
          const hasCsp=Array.from(document.querySelectorAll('meta[http-equiv]')).some(n=>(n.getAttributeNS(null,'http-equiv')||'').toLowerCase()==='content-security-policy');
          allowContentScript=scriptAllowed&&!hasCsp;
          if(!allowContentScript)for(const el of document.querySelectorAll('*'))for(const name of el.getAttributeNames())if(name.startsWith('on'))setHandlerImpl(el,name.slice(2),null);
          if(allowContentScript)for(const script of Array.from(document.scripts)){
            const type=(script.getAttributeNS(null,'type')||'').trim().toLowerCase();
            if(script.hasAttributeNS(null,'src')||!['','text/javascript','application/javascript'].includes(type))continue;
            try{__stasisEvalClassicSource(script.textContent,'about:srcdoc',script);}
            catch(error){report(String(error?.stack||error),false);}
          }
          document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';
          dispatchEvent(new Event('load'));
        }}
      });
    }
    function start(el) {
      const inline=el.hasAttributeNS(null,'srcdoc'),tokens=sandbox(el);
      let html=el.getAttributeNS(null,'srcdoc'),capture=null,workerResources={workers:{},data:{}} ,frameURL='about:srcdoc',frameOrigin='null',viewport=null;
      let hasScript=tokens===null||tokens.includes('allow-scripts');
      if(inline){
        if(html.length>512*1024)throw new DOMException('Inline frame exceeds source limit','QuotaExceededError');
        const sameOrigin=tokens.includes('allow-same-origin');
        if(resolveInline&&hasScript){
          if(++externalNavigations>maxExternalNavigations)throw new DOMException('Inline frame capture limit exceeded','QuotaExceededError');
          const parentURL=externalURL(location.href,document.baseURI).replace(/#.*$/,'');
          const approved=resolveInline(parentURL);
          if(approved){
            if(approved.parentUrl!==parentURL||sameOrigin&&approved.allowSameOriginAsIsolated!==true)
              throw new DOMException('Inline frame capture not approved','SecurityError');
            const modules=approved.resources||{},stylesheets=approved.stylesheets||{};
            workerResources={workers:{},data:{},modules};
            if(JSON.stringify(workerResources).length>8*1024*1024+1024||JSON.stringify(stylesheets).length>512*1024)
              throw new DOMException('Inline frame capture exceeds source capacity','QuotaExceededError');
            capture={inlineBase:parentURL,resources:{},stylesheets,parentRootClass:sameOrigin&&approved.allowParentRootClass===true};
            hasScript=hasScript&&approved.allowScripts===true;
            const width=Number(el.offsetWidth)||Number(el.getAttributeNS(null,'width'))||300,height=Number(el.offsetHeight)||Number(el.getAttributeNS(null,'height'))||150;
            viewport={width:Math.min(4096,Math.max(1,width)),height:Math.min(4096,Math.max(1,height))};
          }
        }
        if(sameOrigin&&!capture)throw new DOMException('Same-origin srcdoc isolation not explicitly approved','SecurityError');
      }else{
        if(++externalNavigations>maxExternalNavigations)throw new DOMException('External iframe navigation limit exceeded','QuotaExceededError');
        const override=navigationOverrides.get(el);
        const url=externalURL(override?.url||el.getAttributeNS(null,'src'),document.baseURI);
        const parsed=new URLCtor(url),fragment=parsed.hash;
        capture=resolveDocument(url);
        if(!capture||typeof capture.html!=='string'||typeof capture.url!=='string'||typeof capture.origin!=='string'||capture.url!==url.replace(/#.*$/,'')||capture.origin!==new URLCtor(capture.url).origin)throw new DOMException('Iframe document not approved','SecurityError');
        const {workerResources:approvedWorkers,responseResources:approvedData,...ordinaryCapture}=capture;
        if(JSON.stringify(ordinaryCapture).length>512*1024)throw new DOMException('External iframe capture exceeds limit','QuotaExceededError');
        workerResources={workers:approvedWorkers||{},data:approvedData||{}};
        // The host helper returns the canonical no-fragment document URL
        // and tuple origin after validating the exact authorized response.
        frameURL=capture.url+fragment;frameOrigin=tokens!==null&&!tokens.includes('allow-same-origin')?'null':capture.origin;
        html=capture.html;hasScript=hasScript&&capture.allowScripts===true;
        const width=Number(el.offsetWidth)||Number(el.getAttributeNS(null,'width'))||300,height=Number(el.offsetHeight)||Number(el.getAttributeNS(null,'height'))||150;
        viewport={width:Math.min(4096,Math.max(1,width)),height:Math.min(4096,Math.max(1,height))};
        // Do not duplicate HTML bytes in the bootstrap source.
        capture={resources:capture.resources||{},stylesheets:capture.stylesheets||{}};
      }
      const boot=';('+frameRealmBootstrap.toString()+')('+makeCloneCodec.toString()+','+JSON.stringify(hasScript)+','+JSON.stringify(origin())+','+installMessageChannels.toString()+','+JSON.stringify(frameURL)+','+JSON.stringify(frameOrigin)+','+JSON.stringify(viewport)+','+installDedicatedWorkers.toString()+','+JSON.stringify(bootstrapCode)+','+__stasisInstallNetworkRealm.toString()+','+__stasisInstallBlobRealm.toString()+','+JSON.stringify(__stasisCryptoRealm.isTrusted())+');';
      const id=frameCreate(frameURL,'__stasisFrameStart()',frameDOMSource,false,JSON.stringify({...workerResources,html,capture}),boot);
      const frame={id,sig:signature(el),loaded:false,external:!inline,captured:!!capture,origin:frameOrigin,url:frameURL};
      const proxy=Object.assign(Object.create(null),{
        postMessage(value,target='/',transfer=undefined) {
          if(frames.get(el)!==frame||!supported(el)||frame.sig!==signature(el))return;
          if(targetMatches(target,frame.origin,origin()))codec.send(send,[id],capture?.parentRootClass?{kind:'message',data:value}:value,typeof target==='object'?target:transfer);
        }
      });
      // Optional, intentionally partial same-origin parent write facade.
      // Only the root class is writable; no child DOM or JS value is read
      // or shared. The native frame owns the real root, which applies this
      // bounded queued operation in its own realm.
      if(capture?.parentRootClass){
        const element=Object.create(null);
        Object.defineProperty(element,'className',{enumerable:true,set(value){
          if(frames.get(el)!==frame||!supported(el)||frame.sig!==signature(el))return;
          const text=String(value);
          if(text.length>4096)throw new DOMException('Frame root class exceeds limit','QuotaExceededError');
          codec.send(send,[id],{kind:'rootClass',value:text},undefined);
        }});
        frame.documentProxy=Object.freeze(Object.assign(Object.create(null),{documentElement:Object.freeze(element)}));
      }
      if(frame.external){
        // Cross-origin WindowProxy exposes a write-only replace operation.
        // It never discloses the child's address, DOM or arbitrary methods.
        // about:blank is an inert retirement (no new realm/I/O); all HTTPS
        // destinations pass through the existing exact host capture policy.
        proxy.location=Object.freeze(Object.assign(Object.create(null),{
          replace(value){
            if(frames.get(el)!==frame||!supported(el)||frame.sig!==signature(el))return;
            const text=String(value);
            if(text==='about:blank')navigationOverrides.set(el,{blank:true});
            else navigationOverrides.set(el,{url:externalURL(text,document.baseURI)});
            retire(el,true);
          }
        }));
      }
      for(const key of ['window','self','frames'])proxy[key]=proxy;
      frame.proxy=Object.freeze(proxy);
      frames.set(el,frame);
      return frame;
    }
    // An approved connected iframe exposes its message endpoint as soon as
    // author code reads contentWindow, even between assigning src and the
    // first frame task. Libraries retain this exact proxy to compare
    // MessageEvent.source. Only trusted bootstrap runs now; author scripts,
    // messages and load/error events are still delivered by the frame pump.
    const starting=new Set(),IFrame=globalThis.HTMLIFrameElement;
    function ensureFrame(el) {
      if(!(el instanceof IFrame)||!supported(el))return null;
      let frame=frames.get(el);
      if(frame&&frame.sig!==signature(el)){retire(el);frame=null;}
      if(frame)return frame;
      if(frames.size+starting.size>=maxFrames||starting.has(el))return null;
      starting.add(el);
      try{return start(el);}
      catch(error){
        frame={id:0,sig:signature(el),proxy:null,loaded:false,bootstrapError:String(error)};
        frames.set(el,frame);return frame;
      }finally{starting.delete(el);}
    }
    Object.defineProperties(globalThis,{
      __stasisFrameWindow:{value:el=>ensureFrame(el)?.proxy||null},
      __stasisFrameDocument:{value:el=>ensureFrame(el)?.documentProxy||null},
      // IDs, not content or a general realm evaluator. Trusted host
      // embedders can inspect/evaluate a live frame through a WASM export.
      __stasisFrameIds:{value:()=>Array.from(frames,([el,f])=>({id:f.id,title:el.getAttributeNS(null,'title'),loaded:f.loaded})).filter(f=>f.id)},
      __stasisFrameMutation:{value:record=>{
        if(record.type==='attributes'&&(frames.has(record.target)||navigationOverrides.has(record.target))&&['srcdoc','sandbox','src'].includes(record.attributeName))retire(record.target);
        if(record.type==='childList'&&record.removedNodes.length&&(frames.size||navigationOverrides.size))
          for(const el of new Set([...frames.keys(),...navigationOverrides.keys()]))if(record.removedNodes.some(n=>n===el||n.contains?.(el)))retire(el);
      }}
    });
    function pumpFrames(pressure=false){
      let fired=0;
      for(const el of navigationOverrides.keys())if(!el.isConnected||el.ownerDocument!==document)navigationOverrides.delete(el);
      for(const [el,f] of frames){
        if(!supported(el)||f.sig!==signature(el)){retire(el);continue;}
        if(f.id&&!exists(f.id)){if(f.captured){f.id=0;f.proxy=null;f.loaded=false;el.dispatchEvent(new Event('error'));}else retire(el);}
      }
      if(!pressure)for(const el of document.querySelectorAll('iframe')){
        if(!supported(el)||frames.has(el)||frames.size>=maxFrames)continue;
        ensureFrame(el);
      }
      for(const [el,f] of [...frames]){
        if(frames.get(el)!==f)continue;
        if(!pressure&&f.bootstrapError!==undefined){
          const error=f.bootstrapError;delete f.bootstrapError;fired++;
          el.dispatchEvent(new Event('error'));console.error('iframe bootstrap failed:',error);
          continue;
        }
        if(!f.id)continue;
        const packed=pressure?counts(f.id):0;
        const inbox=packed&255,outbox=packed>>>8;
        if(pressure&&inbox>=32&&outbox<96){
          const didStep=step(f.id,true);fired+=didStep;
          if(!f.captured&&!f.loaded&&exists(f.id)&&didStep){f.loaded=true;el.dispatchEvent(new Event('load'));}
          continue;
        }
        let item=pressure?take(f.id):null;
        if(!item){
          const didStep=step(f.id,pressure);fired+=didStep;
          if(!f.captured&&!f.loaded&&exists(f.id)&&(!pressure||didStep)){f.loaded=true;el.dispatchEvent(new Event('load'));}
          if(frames.get(el)!==f)continue;
          item=take(f.id);
        }
        if(item){fired++;
          if(item.kind===1){el.dispatchEvent(new Event('error'));console.error('iframe execution failed:',item.data);}
          else{
            let received;try{received=codec.readPacket(item.data);}catch(_){globalThis.dispatchEvent(new MessageEvent('messageerror'));continue;}
            if(f.captured){
              const packet=received.data;
              if(packet?.kind==='loaded'){
                if(!f.loaded){f.loaded=true;el.dispatchEvent(new Event('load'));}
                continue;
              }
              if(packet?.kind==='navigate'){
                try{navigationOverrides.set(el,{url:externalURL(packet.data,f.url)});retire(el,true);}
                catch(error){retire(el);el.dispatchEvent(new Event('error'));}
                continue;
              }
              if(packet?.kind!=='message')continue;
              received.data=packet.data;
            }
            const ev=new MessageEvent('message',{...received,origin:f.origin});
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
    globalThis.__stasisRunTimers=turn=>run(turn)+pumpFrames();
    const drain=drainPressure;
    drainPressure=()=>drain()+pumpFrames(true);
  }
  Object.defineProperty(globalThis,'__stasisInstallFrames',{value:installFrames});
})();
