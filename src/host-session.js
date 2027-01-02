import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {isAbsolute} from 'node:path';
import {performance} from 'node:perf_hooks';
import {StasisSnapshotError} from './format.js';
import {encodeHostFrame,writeHostFrame,HostFrameReader,validateMessageLimit} from './host-session-protocol.js';

const error=(code,msg)=>new StasisSnapshotError(code,msg);
const workerPath=fileURLToPath(new URL('./host-session-worker.js',import.meta.url));
const liveChildren=new Set();
const onExit=()=>{for(const child of liveChildren){try{child.kill('SIGKILL')}catch{}}};
function observeChild(child){
  if(!liveChildren.size)process.once('exit',onExit);
  liveChildren.add(child);
}
function forgetChild(child){
  liveChildren.delete(child);
  if(!liveChildren.size)process.removeListener('exit',onExit);
}
function checkedInt(name,value,min,max){
  if(!Number.isSafeInteger(value)||value<min||value>max)throw new RangeError(name+' must be an integer from '+min+' to '+max);
  return value;
}
function hostModuleUrl(value){
  if(value===undefined||value===null)return null;
  let u;
  if(value instanceof URL)u=value;
  else if(typeof value==='string'){
    if(isAbsolute(value))u=pathToFileURL(value);
    else u=new URL(value);
  }else throw new TypeError('hostModule must be an absolute path or local file URL');
  if(u.protocol!=='file:'||u.search||u.hash||u.username||u.password)throw new TypeError('hostModule must be an absolute path or local file URL');
  return u.href;
}
function sessionConfig(options,restore,snapshot){
  if(!options||typeof options!=='object'||Object.keys(options).some(k=>!['engineOptions','hostModule','hostConfig'].includes(k)))
    throw new TypeError('isolated options must use engineOptions, hostModule and hostConfig');
  const engineOptions=options.engineOptions??{};
  if(!engineOptions||typeof engineOptions!=='object'||Object.keys(engineOptions).some(k=>!['base','maxGuestMemoryBytes','nestedWasmMemoryBytes','experimentalLargeNestedWasm','experimentalLegacyNestedWasm','experimentalLegacyNestedWasmExecution','wasmBytes','wasmPath'].includes(k)))
    throw new TypeError('isolated engineOptions accepts only serializable guest resource/image options; use hostModule for callbacks');
  if(restore&&!(Buffer.isBuffer(snapshot)||snapshot instanceof Uint8Array||Array.isArray(snapshot)&&snapshot.length>0&&snapshot.every(b=>b instanceof Uint8Array)))
    throw new TypeError('restore requires snapshot bytes or a snapshot chain');
  return {engineOptions,hostModule:hostModuleUrl(options.hostModule),hostConfig:options.hostConfig,restore,snapshot};
}

class HostSession{
  #child;#settings;#state='starting';#poisoned=false;#pending=null;#serializing=false;#id=0;#exited;#exitResolve;#release;
  constructor(settings,release){
    this.#settings=settings;this.#release=release;
    this.#exited=new Promise(resolve=>{this.#exitResolve=resolve;});
    // Explicitly avoid inherited --inspect/--input-type flags and separate
    // protocol fds from logging. This is a process supervisor, not a sandbox:
    // the child runs the caller's trusted local host module and environment.
    this.#child=spawn(process.execPath,[workerPath,String(settings.maxMessageBytes)],{stdio:['ignore','ignore','ignore','pipe','pipe']});
    observeChild(this.#child);
    this.#child.once('exit',(code,signal)=>this.#finish(code,signal));
    this.#child.once('error',()=>{
      this.#abort(error('host-process','unable to execute isolated host process'));
      if(!this.#child.pid)this.#finish(null,null);
    });
    // 'close' also follows spawn failure, where 'exit' might not fire.
    this.#child.once('close',(code,signal)=>this.#finish(code,signal));
    const reader=new HostFrameReader(settings.maxMessageBytes,reply=>this.#receive(reply));
    const channel=this.#child.stdio[4],request=this.#child.stdio[3];
    channel.on('data',chunk=>{
      if(this.#state==='terminating'||this.#state==='closed')return;
      try{reader.push(chunk);}catch(err){this.#abort(error(err.code||'host-protocol',err.message));}
    });
    channel.on('error',()=>this.#abort(error('host-protocol','isolated host response channel failed')));
    request.on('error',()=>this.#abort(error('host-protocol','isolated host request channel failed')));
  }
  get state(){return this.#state;}
  get poisoned(){return this.#poisoned;}
  get pid(){return this.#child.pid??null;}
  waitForExit(){return this.#exited;}
  async start(config){
    try{await this.#request('init',[config],this.#settings.startupDeadlineMs);if(this.#state!=='starting')throw error('host-process-exited','isolated host exited during startup');this.#state='active';return this;}
    catch(err){this.#abort(err);throw err;}
  }
  #settle(ok,value){
    const pending=this.#pending;if(!pending)return;
    this.#pending=null;clearTimeout(pending.timer);
    if(ok)pending.resolve(value);else pending.reject(value);
  }
  #finish(code,signal){
    if(this.#state==='closed')return;
    if(this.#state!=='terminating')this.#poisoned=true;
    this.#state='closed';
    this.#settle(false,error('host-process-exited','isolated host exited before operation completed'));
    forgetChild(this.#child);
    this.#release();
    this.#exitResolve({code,signal});
  }
  #abort(reason,poison=true){
    if(this.#state==='closed'||this.#state==='terminating')return;
    this.#poisoned=poison;
    this.#state='terminating';
    this.#settle(false,reason);
    // Keep admission reserved until 'exit' (or spawn-failure close), not
    // until kill was merely requested. Never re-use this process/heap.
    try{this.#child.kill('SIGKILL')}catch{}
  }
  close(){
    this.#abort(error('host-session-closed','isolated host session closed'),false);
    return this.#exited;
  }
  #deadline(pending){
    if(this.#pending!==pending)return;
    const err=error('host-deadline',`isolated host operation ${pending.op} exceeded ${pending.ms} ms; process discarded`);
    err.operation=pending.op;err.deadlineMs=pending.ms;
    this.#abort(err);
  }
  #receive(reply){
    if(this.#state==='closed'||this.#state==='terminating')return;
    const pending=this.#pending;
    if(!pending||!reply||reply.id!==pending.id||typeof reply.ok!=='boolean')
      return this.#abort(error('host-protocol','unexpected isolated host reply'));
    // A delayed timer callback must not turn a late response into success.
    if(performance.now()>=pending.deadline){this.#deadline(pending);return;}
    if(reply.ok){this.#settle(true,reply.value);return;}
    const record=reply.error;
    if(!record||typeof record.message!=='string'||typeof reply.poisoned!=='boolean')
      return this.#abort(error('host-protocol','malformed isolated host error'));
    const err=record.code?error(record.code,record.message):Object.assign(new Error(record.message),{name:record.name||'Error'});
    if(reply.poisoned)this.#abort(err);
    else this.#settle(false,err);
  }
  #request(op,args,ms=this.#settings.deadlineMs){
    if(this.#state!=='active'&&!(this.#state==='starting'&&op==='init'))
      return Promise.reject(error('host-session-closed','isolated host unavailable; restore a previous checkpoint in a new session'));
    if(this.#pending||this.#serializing)return Promise.reject(error('host-session-busy','one operation per isolated session; await it before issuing another'));
    // Prepare a bounded transport frame in the trusted caller process.
    // The elapsed child operation is measured after serialization, since
    // arbitrary caller-defined getters cannot be preempted in this process.
    let frame;
    // V8 serialization may execute enumerable getters on trusted caller
    // objects. Reserve the operation while encoding as well as while it
    // is in flight: a reentrant request must not reuse the same wire ID.
    this.#serializing=true;
    try{frame=encodeHostFrame({id:this.#id+1,op,args},this.#settings.maxMessageBytes);}
    catch(err){return Promise.reject(err);}
    finally{this.#serializing=false;}
    // A getter may have explicitly closed the session or manager.
    if(this.#state!=='active'&&!(this.#state==='starting'&&op==='init'))
      return Promise.reject(error('host-session-closed','isolated host unavailable; restore a previous checkpoint in a new session'));
    return new Promise((resolve,reject)=>{
      const pending={id:++this.#id,op,ms,deadline:performance.now()+ms,resolve,reject,timer:null};
      this.#pending=pending;
      pending.timer=setTimeout(()=>this.#deadline(pending),ms);
      try{writeHostFrame(this.#child.stdio[3],frame,err=>{
        if(err&&this.#pending===pending)this.#abort(error('host-protocol','isolated host write failed'));
      });}catch{this.#abort(error('host-protocol','isolated host write failed'));}
    });
  }
  eval(code){return this.#request('eval',[code]);}
  evalFrame(id,code){return this.#request('evalFrame',[id,code]);}
  tick(){return this.#request('tick',[]);}
  loadNativeDocument(html,options){return this.#request('loadNativeDocument',[html,options]);}
  registerModules(sources,base){return this.#request('registerModules',[sources,base]);}
  runScripts(entries,documentUrl){return this.#request('runScripts',[entries,documentUrl]);}
  configureNetwork(policy){return this.#request('configureNetwork',[policy]);}
  drainNetwork(policy){return this.#request('drainNetwork',[policy]);}
  pendingNetwork(){return this.#request('pendingNetwork',[]);}
  completeNetwork(policy,sequence,response){return this.#request('completeNetwork',[policy,sequence,response]);}
  snapshot(options){return this.#request('snapshot',[options]);}
  snapshotFull(options){return this.#request('snapshotFull',[options]);}
  snapshotIncremental(base){return this.#request('snapshotIncremental',[base]);}
  dirtyPages(){return this.#request('dirtyPages',[]);}
  memoryImage(){return this.#request('memoryImage',[]);}
  freezeStats(){return this.#request('freezeStats',[]);}
}

export class StasisHostSessionManager{
  #settings;#sessions=new Set();#closing=false;
  constructor({maxActiveSessions=4,deadlineMs=5000,startupDeadlineMs=30000,maxMessageBytes=128*1024*1024}={}){
    this.#settings=Object.freeze({
      maxActiveSessions:checkedInt('maxActiveSessions',maxActiveSessions,1,64),
      deadlineMs:checkedInt('deadlineMs',deadlineMs,1,600000),
      startupDeadlineMs:checkedInt('startupDeadlineMs',startupDeadlineMs,1,600000),
      maxMessageBytes:validateMessageLimit(maxMessageBytes)
    });
  }
  stats(){
    let starting=0,running=0,terminating=0;
    for(const s of this.#sessions){if(s.state==='starting')starting++;else if(s.state==='active')running++;else if(s.state==='terminating')terminating++;}
    return {maxActiveSessions:this.#settings.maxActiveSessions,active:this.#sessions.size,starting,running,terminating};
  }
  async #open(config){
    if(this.#closing)throw error('host-manager-closed','isolated host session manager is closed');
    if(this.#sessions.size>=this.#settings.maxActiveSessions)throw error('host-admission-limit','active isolated host session limit reached');
    let session;
    session=new HostSession(this.#settings,()=>this.#sessions.delete(session));
    // Reserve synchronously before any asynchronous init can run.
    this.#sessions.add(session);
    return session.start(config);
  }
  async create(options={}){return this.#open(sessionConfig(options,false,undefined));}
  async restore(snapshot,options={}){return this.#open(sessionConfig(options,true,snapshot));}
  async close(){this.#closing=true;await Promise.all([...this.#sessions].map(s=>s.close()));}
}
export function createHostSessionManager(options){return new StasisHostSessionManager(options);}
