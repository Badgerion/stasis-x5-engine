// The interpreter itself is linked into the snapshotable outer guest WASM.
// This realm-local JS binding never delegates execution to a host VM.
function __stasisInstallNestedWasmRealm() {
  const compileNative=globalThis.__stasisWasmCompile,metadataNative=globalThis.__stasisWasmMetadata,instantiateNative=globalThis.__stasisWasmInstantiate;
  const memoryNew=globalThis.__stasisWasmMemoryNew;
  const call=globalThis.__stasisWasmCall,buffer=globalThis.__stasisWasmBuffer,grow=globalThis.__stasisWasmGrow,globalValue=globalThis.__stasisWasmGlobal;
  const funcRef=globalThis.__stasisWasmFuncRef,funcArity=globalThis.__stasisWasmFuncArity,tableNative=globalThis.__stasisWasmTable;
  const adapterArity=globalThis.__stasisWasmAdapterArity,adapterCall=globalThis.__stasisWasmAdapterCall,bindAdapter=globalThis.__stasisWasmBindAdapter;
  if(typeof compileNative!=='function')return;
  const modules=new WeakMap(),instances=new WeakMap(),memoryHandles=new WeakMap(),globalHandles=new WeakMap(),tableHandles=new WeakMap(),functionHandles=new WeakMap(),functionCaches=new WeakMap(),standaloneMemories=new WeakSet(),token={};
  class CompileError extends Error {constructor(m){super(m);this.name='CompileError';}}
  class LinkError extends Error {constructor(m){super(m);this.name='LinkError';}}
  class RuntimeError extends Error {constructor(m){super(m);this.name='RuntimeError';}}
  const errorClass={CompileError,LinkError,RuntimeError};
  function translateError(e){const c=errorClass[e?.name];return c&&!(e instanceof c)?new c(String(e.message)):e;}
  // Pass the original bounded BufferSource range into synchronous Wasmi
  // validation. Wasmi owns its retained validated code; avoid a second full
  // guest byte copy for large buffers. Intrinsic getters cannot be shadowed by
  // an app or subclass when validating the exact visible range.
  const abLength=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'byteLength').get;
  const viewProto=Object.getPrototypeOf(Uint8Array.prototype),dvProto=DataView.prototype;
  const viewGetters=(p)=>['buffer','byteOffset','byteLength'].map(k=>Object.getOwnPropertyDescriptor(p,k).get);
  const typed=viewGetters(viewProto),dv=viewGetters(dvProto),apply=Reflect.apply;
  function bytes(input){
    if(input instanceof ArrayBuffer)return [input,0,apply(abLength,input,[])];
    if(ArrayBuffer.isView(input)){
      let g=typed, b;try{b=apply(g[0],input,[]);}catch{g=dv;b=apply(g[0],input,[]);}
      return [b,apply(g[1],input,[]),apply(g[2],input,[])];
    }
    throw new TypeError('Expected WebAssembly bytes');
  }
  function moduleState(m){const state=modules.get(m);if(!state)throw new TypeError('Expected WebAssembly.Module');return state;}
  class Module {
    constructor(source){try{const native=compileNative(...bytes(source)),meta=metadataNative(native);modules.set(this,{native,meta});}catch(e){throw translateError(e);}}
    static imports(m){return moduleState(m).meta.imports.map(x=>({...x}));}
    static exports(m){return moduleState(m).meta.exports.map(x=>({...x}));}
  }
  function memoryPageCount(value,name,max){
    const n=Number(value);if(!Number.isFinite(n)||n<0)throw new TypeError('Invalid Wasm '+name+' page count');
    if(n>max)throw new RangeError('Wasm '+name+' page count exceeds policy');return Math.trunc(n);
  }
  class Memory {
    constructor(descriptor,handle){
      if(descriptor===token){memoryHandles.set(this,handle);return;}
      if(descriptor===null||typeof descriptor!=='object')throw new TypeError('Wasm memory descriptor required');
      const min=memoryPageCount(descriptor.initial,'initial',65536);
      const rawMax=descriptor.maximum,max=rawMax===undefined?-1:memoryPageCount(rawMax,'maximum',65536);
      if(descriptor.shared)throw new TypeError('Shared Wasm memories are not supported');
      if(descriptor.address!==undefined&&descriptor.address!=='i32')throw new TypeError('Only memory32 is supported');
      if(max>=0&&min>max)throw new RangeError('Wasm memory initial exceeds maximum');
      memoryHandles.set(this,memoryNew(min,max));standaloneMemories.add(this);
    }
    get buffer(){const h=memoryHandles.get(this);if(!h)throw new TypeError('Illegal invocation');return buffer(h);}
    grow(pages){const h=memoryHandles.get(this);if(!h)throw new TypeError('Illegal invocation');return grow(h,memoryPageCount(pages,'grow',0xffffffff));}
  }
  class Global {
    constructor(secret,handle,index){if(secret!==token)throw new TypeError('Only exported globals are supported');globalHandles.set(this,{handle,index});}
    get value(){const s=globalHandles.get(this);if(!s)throw new TypeError('Illegal invocation');try{return globalValue(s.handle,s.index);}catch(e){throw translateError(e);}}
    set value(v){const s=globalHandles.get(this);if(!s)throw new TypeError('Illegal invocation');try{globalValue(s.handle,s.index,v);}catch(e){throw translateError(e);}}
    valueOf(){return this.value;}
  }
  function wrapFunc(handle,ref){
    let cache=functionCaches.get(handle);if(!cache)functionCaches.set(handle,cache=new Map());
    if(!cache.has(ref)){
      const index=0x80000000+ref;
      const fn=(...args)=>{try{return call(handle,index,args);}catch(err){throw translateError(err);}};
      Object.defineProperty(fn,'length',{value:funcArity(handle,index),configurable:true});
      functionHandles.set(fn,{handle,ref});cache.set(ref,fn);
    }
    return cache.get(ref);
  }
  function wrapAdapter(handle){
    const fn=(...args)=>{try{return adapterCall(handle,args);}catch(err){throw translateError(err);}};
    Object.defineProperty(fn,'length',{value:adapterArity(handle),configurable:true});
    functionHandles.set(fn,{adapter:handle});
    return fn;
  }
  function tableIndex(value){const n=Number(value);if(!Number.isInteger(n)||n<0||n>0xffffffff)throw new TypeError('Invalid Wasm table index');return n;}
  function tableValue(handle,value){
    if(value===null||value===undefined)return -1;
    const state=functionHandles.get(value);
    if(!state)throw new TypeError('Only same-instance WebAssembly function references or pure import adapters are supported');
    if(state.adapter){
      // Allocate a genuine typed Wasmi host function in the destination
      // store. The native adapter owns the imported callback and signature;
      // no Wasmi Func from a different store is ever inserted.
      const ref=bindAdapter(handle,state.adapter);
      let cache=functionCaches.get(handle);if(!cache)functionCaches.set(handle,cache=new Map());
      cache.set(ref,value);
      return ref;
    }
    if(state.handle!==handle)throw new TypeError('Only same-instance WebAssembly function references or pure import adapters are supported');
    return state.ref;
  }
  class Table {
    constructor(secret,handle,index){if(secret!==token)throw new TypeError('Only exported instance tables are supported');tableHandles.set(this,{handle,index});tableNative(handle,index);}
    get length(){const s=tableHandles.get(this);if(!s)throw new TypeError('Illegal invocation');return tableNative(s.handle,s.index);}
    get(index){const s=tableHandles.get(this);if(!s)throw new TypeError('Illegal invocation');let ref=tableNative(s.handle,s.index,tableIndex(index));return ref===null?null:wrapFunc(s.handle,ref);}
    set(index,value=null){const s=tableHandles.get(this);if(!s)throw new TypeError('Illegal invocation');tableNative(s.handle,s.index,tableIndex(index),tableValue(s.handle,value));}
    grow(delta,value=null){const s=tableHandles.get(this);if(!s)throw new TypeError('Illegal invocation');return tableNative(s.handle,s.index,tableIndex(delta),tableValue(s.handle,value),1);}
  }
  class Instance {
    constructor(module,imports={}){
      const s=moduleState(module),fns=[];let importedMemory,importedHandle;
      for(const desc of s.meta.imports){
        const f=imports?.[desc.module]?.[desc.name];
        if(desc.kind==='memory'){
          if(importedMemory||!memoryHandles.has(f))throw new LinkError('Missing or invalid Wasm memory import '+desc.module+'.'+desc.name);
          if(!standaloneMemories.has(f))throw new LinkError('Wasm memory already belongs to another interpreter store');
          importedMemory=f;importedHandle=memoryHandles.get(f);fns.push(undefined);continue;
        }
        if(desc.kind!=='function')throw new LinkError('Only numeric function and owned memory imports are supported');
        if(typeof f!=='function')throw new LinkError('Missing Wasm function import '+desc.module+'.'+desc.name);
        fns.push(f);
      }
      let handle;try{handle=instantiateNative(s.native,fns,importedHandle);}catch(e){throw translateError(e);}
      const exports=Object.create(null);let memoryObject=importedMemory;
      for(let i=0;i<s.meta.exports.length;i++){
        const e=s.meta.exports[i];let v;
        if(e.kind==='function')v=s.meta.functionAdapter?wrapAdapter(handle):wrapFunc(handle,funcRef(handle,i));
        else if(e.kind==='memory')v=memoryObject||(memoryObject=new Memory(token,handle));
        else if(e.kind==='global')v=new Global(token,handle,i);
        else if(e.kind==='table')v=new Table(token,handle,i);
        else throw new LinkError('Non-numeric references are not supported');
        Object.defineProperty(exports,e.name,{value:v,enumerable:true});
      }
      instances.set(this,Object.freeze(exports));
    }
    get exports(){const ex=instances.get(this);if(!ex)throw new TypeError('Illegal invocation');return ex;}
  }
  async function compile(source){return new Module(source);}
  async function instantiate(source,imports){if(modules.has(source))return new Instance(source,imports);const module=new Module(source);return {module,instance:new Instance(module,imports)};}
  async function responseBytes(response){
    const r=await response;if(!(r instanceof Response)||!r.ok)throw new TypeError('WebAssembly streaming requires a successful Response');
    // The standard streaming entry point is backed by the bounded buffered
    // Response implementation in this engine, not network access of its own.
    if((r.headers.get('content-type')||'').split(';')[0].trim().toLowerCase()!=='application/wasm')throw new TypeError('Expected application/wasm');
    return r.arrayBuffer();
  }
  async function compileStreaming(response){return compile(await responseBytes(response));}
  async function instantiateStreaming(response,imports){return instantiate(await responseBytes(response),imports);}
  function validate(source){try{new Module(source);return true;}catch(_){return false;}}
  const api={Module,Instance,Memory,Global,Table,CompileError,LinkError,RuntimeError,compile,instantiate,compileStreaming,instantiateStreaming,validate};
  Object.defineProperty(globalThis,'WebAssembly',{value:api,writable:true,configurable:true});
}
__stasisInstallNestedWasmRealm();
