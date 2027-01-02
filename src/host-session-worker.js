// Trusted local Node subprocess. All actual guest execution, native layout,
// snapshots, and explicitly supplied host callbacks run here, not in the
// supervising process. fd3/4 are dedicated protocol streams; stdout/stderr
// cannot accidentally corrupt IPC.
import {createReadStream,createWriteStream} from 'node:fs';
import {createEngine,restoreEngine,NetworkPolicy} from './wasm-engine.js';
import {encodeHostFrame,writeHostFrame,HostFrameReader,validateMessageLimit} from './host-session-protocol.js';

const limit=validateMessageLimit(Number(process.argv[2]));
const input=createReadStream(null,{fd:3,autoClose:false});
const output=createWriteStream(null,{fd:4,autoClose:false});
let engine=null,busy=false,failed=false,lastId=0;
function terminate(){if(failed)return;failed=true;try{engine?.dispose()}catch{}process.exit(1);}
input.on('error',terminate);output.on('error',terminate);input.on('end',terminate);
function policy(desc){
  if(!desc||typeof desc!=='object'||!Array.isArray(desc.corsOrigins??[])||(desc.corsOrigins??[]).length>128)
    throw new TypeError('invalid network policy descriptor');
  const p=new NetworkPolicy(desc.documentUrl,desc.scope);
  p.allowMutations(desc.allowMutations===true).allowWorkerNetwork(desc.allowWorkerNetwork===true);
  for(const origin of desc.corsOrigins??[])p.allowCorsOrigin(origin);
  return p;
}
async function init(config){
  if(engine)throw new Error('host session already initialized');
  const options=config.engineOptions;
  if(!options||typeof options!=='object'||Object.keys(options).some(k=>!['base','maxGuestMemoryBytes','nestedWasmMemoryBytes','experimentalLargeNestedWasm','experimentalLegacyNestedWasm','experimentalLegacyNestedWasmExecution','wasmBytes','wasmPath'].includes(k)))
    throw new TypeError('invalid isolated engine options');
  let callbacks={};
  if(config.hostModule){
    const u=new URL(config.hostModule);
    if(u.protocol!=='file:'||u.search||u.hash||u.username||u.password)throw new TypeError('host module must be a local file URL');
    const module=await import(u.href);
    if(typeof module.createHostOptions!=='function')throw new TypeError('host module must export createHostOptions(config)');
    callbacks=await module.createHostOptions(config.hostConfig);
    if(!callbacks||typeof callbacks!=='object'||Object.keys(callbacks).some(k=>!['host','clock','layoutProvider'].includes(k)))
      throw new TypeError('invalid host factory options');
    if(callbacks.host!==undefined&&(!callbacks.host||typeof callbacks.host!=='object'||Object.values(callbacks.host).some(fn=>typeof fn!=='function')))
      throw new TypeError('host factory must supply synchronous host functions');
    for(const k of ['clock','layoutProvider'])if(callbacks[k]!==undefined&&typeof callbacks[k]!=='function')throw new TypeError('invalid host callback: '+k);
  }
  const opts={...options,...callbacks,pool:false};
  engine=config.restore?await restoreEngine(config.snapshot,opts):await createEngine(opts);
  return true;
}
async function execute(op,args){
  if(op==='init')return init(args[0]);
  if(!engine)throw new Error('host session is not initialized');
  switch(op){
    case 'eval':return engine.eval(args[0]);
    case 'evalFrame':return engine.evalFrame(args[0],args[1]);
    case 'tick':return engine.tick();
    case 'loadNativeDocument':return engine.loadNativeDocument(args[0],args[1]);
    case 'registerModules':return engine.registerModules(args[0],args[1]);
    case 'runScripts':return engine.runScripts(args[0],args[1]);
    case 'configureNetwork':return engine.configureNetwork(policy(args[0]));
    case 'drainNetwork':return engine.drainNetwork(policy(args[0]));
    case 'pendingNetwork':return engine.pendingNetwork();
    case 'completeNetwork':return engine.completeNetwork(policy(args[0]),args[1],args[2]);
    case 'snapshot':return engine.snapshot(args[0]);
    case 'snapshotFull':return engine.snapshotFull(args[0]);
    case 'snapshotIncremental':return engine.snapshotIncremental(args[0]);
    case 'dirtyPages':return engine.dirtyPages();
    case 'memoryImage':return engine.memoryImage();
    case 'freezeStats':return engine.lastFreezeStats;
    default:throw new TypeError('unsupported host operation');
  }
}
function errorRecord(err){
  return {name:String(err?.name||'Error').slice(0,100),message:String(err?.message||err).slice(0,65536),
    code:typeof err?.code==='string'?err.code.slice(0,100):null};
}
function receive(req){
  if(failed)return;
  if(busy||!req||!Number.isSafeInteger(req.id)||req.id!==lastId+1||typeof req.op!=='string'||!Array.isArray(req.args))return terminate();
  busy=true;lastId=req.id;
  (async()=>{
    let reply;
    try{reply={id:req.id,ok:true,value:await execute(req.op,req.args)};}
    catch(err){reply={id:req.id,ok:false,error:errorRecord(err),poisoned:!!engine?.poisoned||req.op==='init'};}
    let frame;
    try{frame=encodeHostFrame(reply,limit);}
    catch(err){
      // The operation may have mutated guest state while the result cannot
      // be transmitted. Conservatively abandon this session rather than
      // leave the supervisor with uncertain state.
      frame=encodeHostFrame({id:req.id,ok:false,error:errorRecord(err),poisoned:true},limit);
    }
    // The operation is already complete. Set idle before the response
    // becomes observable in the parent; its next request may arrive
    // before Node invokes the write completion callback.
    busy=false;
    writeHostFrame(output,frame,err=>{if(err)terminate();});
  })().catch(terminate);
}
const reader=new HostFrameReader(limit,receive);
input.on('data',chunk=>{try{reader.push(chunk);}catch{terminate();}});
