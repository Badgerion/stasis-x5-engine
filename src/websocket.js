// Trusted, explicit WebSocket operation/event lease. This is a transport
// contract, not an implicit network client; the embedding owns real sockets,
// durable operation reconciliation and egress controls outside guest memory.
import {StasisSnapshotError} from './format.js';
import {createHash} from 'node:crypto';
const MAX=1024*1024,MAX_SOCKETS=8,MAX_ALLOWED=128;
const fail=message=>{throw new StasisSnapshotError('websocket-policy',message);};
const id=n=>Number.isSafeInteger(n)&&n>0;
const token=/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const text=(s,n)=>typeof s==='string'&&Buffer.byteLength(s)<=n;
function canonical(value,schemes){
  if(!text(value,8192)||!value||/[\x00-\x20\x7f\\#]/.test(value))fail('invalid socket/document URL');
  let u;try{u=new URL(value);}catch{fail('invalid socket/document URL');}
  if(!schemes.includes(u.protocol)||!u.hostname||u.username||u.password||u.hash)fail('unsupported socket/document URL');
  return u;
}
function subprotocols(p){if(!Array.isArray(p)||p.length>16||new Set(p).size!==p.length||p.some(x=>!text(x,256)||!token.test(x)))fail('invalid WebSocket subprotocols');return [...p];}
function data(encoding,payload){
  if(encoding==='text'){if(!text(payload,MAX))fail('invalid WebSocket text payload');return Buffer.byteLength(payload);}
  if(encoding!=='base64'||typeof payload!=='string'||payload.length>Math.ceil(MAX/3)*4||!(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload)))fail('invalid WebSocket binary payload');
  const bytes=Buffer.from(payload,'base64');if(bytes.length>MAX||bytes.toString('base64')!==payload)fail('invalid WebSocket binary payload');return bytes.length;
}
const closeCode=n=>Number.isInteger(n)&&(n===1000||n>=3000&&n<=4999);
const observedCode=n=>Number.isInteger(n)&&(n>=1000&&n<=1015&&![1004,1015].includes(n)||n>=3000&&n<=4999);
export class WebSocketPolicy{
  #document;#scope;#urls=new Set();
  constructor(documentUrl,durableTabScope){
    this.#document=canonical(documentUrl,['http:','https:']);
    if(typeof durableTabScope!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(durableTabScope))fail('invalid durable WebSocket scope');
    this.#scope=durableTabScope;
  }
  get documentUrl(){return this.#document.href;}
  get scope(){return this.#scope;}
  get origin(){return this.#document.origin;}
  get fingerprint(){return createHash('sha256').update('stasis:websocket-policy:v1\n'+JSON.stringify([this.documentUrl,this.scope,[...this.#urls].sort()])).digest('hex');}
  allowURL(value){
    const u=canonical(value,['ws:','wss:']);
    if(this.#document.protocol==='https:'&&u.protocol==='ws:')fail('mixed content WebSocket denied');
    if(!this.#urls.has(u.href)&&this.#urls.size>=MAX_ALLOWED)fail('too many allowed WebSocket URLs');
    this.#urls.add(u.href);return this;
  }
  operationId(n){if(!id(n))fail('invalid WebSocket operation ID');return `${this.#scope}:ws:op:${n}`;}
  connectionId(n){if(!id(n))fail('invalid WebSocket connection ID');return `${this.#scope}:ws:socket:${n}`;}
  #authoritativeURL(value){const u=canonical(value,['ws:','wss:']);if(!this.#urls.has(u.href))fail('WebSocket URL is not authorized');return u.href;}
  #scopeCheck(value){if(!value||value.scope!==this.#scope||value.document!==this.#document.href)fail('WebSocket policy scope/document mismatch');}
  authorizeSocket(raw){
    this.#scopeCheck(raw);
    if(!id(raw.id)||!Number.isInteger(raw.readyState)||raw.readyState<0||raw.readyState>2||!Number.isSafeInteger(raw.lastEvent)||raw.lastEvent<0||typeof raw.opened!=='boolean')fail('invalid WebSocket state');
    return {socketId:raw.id,connectionId:this.connectionId(raw.id),url:this.#authoritativeURL(raw.url),origin:this.origin,protocols:subprotocols(raw.protocols),readyState:raw.readyState,lastEvent:raw.lastEvent,opened:raw.opened};
  }
  authorizeOperation(raw){
    this.#scopeCheck(raw);
    if(!id(raw.id)||!id(raw.socketId)||raw.state!=='leased'||raw.ready!==true)fail('invalid WebSocket operation');
    const common={id:raw.id,socketId:raw.socketId,operationId:this.operationId(raw.id),connectionId:this.connectionId(raw.socketId),url:this.#authoritativeURL(raw.url),origin:this.origin,kind:raw.kind};
    if(raw.kind==='open')return {...common,protocols:subprotocols(raw.protocols)};
    if(raw.kind==='send'){if(!Number.isSafeInteger(raw.bytes)||raw.bytes!==data(raw.encoding,raw.payload))fail('invalid WebSocket message extent');return {...common,encoding:raw.encoding,payload:raw.payload,bytes:raw.bytes};}
    if(raw.kind==='close'){if(raw.code!==null&&!closeCode(raw.code)||!text(raw.reason,123))fail('invalid WebSocket close operation');return {...common,code:raw.code,reason:raw.reason};}
    fail('unknown WebSocket operation');
  }
  authorizeEvent(socket,value){
    if(!value||!id(value.sequence)||value.sequence!==socket.lastEvent+1)fail('WebSocket event sequence mismatch');
    const seq={sequence:value.sequence,type:value.type};
    if(value.type==='open'){
      if(socket.readyState!==0||!text(value.protocol,256)||value.protocol&&!socket.protocols.includes(value.protocol)||!text(value.extensions,1024))fail('invalid WebSocket open event');
      return {...seq,protocol:value.protocol,extensions:value.extensions};
    }
    if(value.type==='message'){
      if(socket.readyState!==1)fail('WebSocket is not open');data(value.encoding,value.payload);return {...seq,encoding:value.encoding,payload:value.payload};
    }
    if(value.type==='close'){
      if(!observedCode(value.code)||!text(value.reason,123)||typeof value.wasClean!=='boolean'||value.code===1006&&value.wasClean)fail('invalid WebSocket close event');
      return {...seq,code:value.code,reason:value.reason,wasClean:value.wasClean};
    }
    if(value.type==='failure')return seq;
    fail('unknown WebSocket event');
  }
}
function check(engine,policy,allowRevocation=false){
  if(!(policy instanceof WebSocketPolicy))fail('trusted WebSocketPolicy required');
  const c=engine.eval('globalThis.__stasisWebSocketContext()');
  if(c?.document!==policy.documentUrl||c?.scope!==policy.scope)fail('WebSocket policy scope/document does not match restored tab');
  const net=engine.eval('globalThis.__stasisNetworkContext()');
  const authorised=c.authority===policy.fingerprint&&(net?.scope==null||net.scope===policy.scope&&net.document===policy.documentUrl);
  if(!authorised&&!allowRevocation)fail('WebSocket policy configuration does not match restored tab');
  return authorised;
}

function socket(engine,n){if(!id(n))fail('invalid WebSocket connection ID');return engine.eval(`globalThis.__stasisWebSocketSocket(${n})`);}
export const websocketMethods={
  configureWebSocket(policy){
    if(!(policy instanceof WebSocketPolicy))fail('trusted WebSocketPolicy required');
    const context=this.eval('globalThis.__stasisNetworkContext()');
    if(context?.scope!=null&&(context.document!==policy.documentUrl||context.scope!==policy.scope))fail('WebSocket document or scope differs from configured network document');
    this.eval(`globalThis.__stasisWebSocketConfigure(${JSON.stringify(policy.documentUrl)},${JSON.stringify(policy.scope)},${JSON.stringify(policy.fingerprint)})`);
  },
  drainWebSocket(policy){
    check(this,policy);const raw=this.eval('globalThis.__stasisWebSocketDrain()');
    if(!Array.isArray(raw)||raw.length>16)fail('malformed WebSocket queue');
    const result=[];
    for(const op of raw){
      if(!id(op?.socketId)||!id(op?.id))fail('malformed WebSocket operation');
      try{
        const validated=policy.authorizeOperation(op);
        const s=socket(this,op.socketId);if(!s||policy.authorizeSocket(s).url!==validated.url)fail('stale WebSocket connection');
        result.push(validated);
      }catch(_){this.eval(`globalThis.__stasisWebSocketInterrupt(${op.socketId})`);for(let i=result.length-1;i>=0;i--)if(result[i].socketId===op.socketId)result.splice(i,1);}
    }
    return result;
  },
  pendingWebSocket(policy){
    const authorised=check(this,policy,true);const state=this.eval('globalThis.__stasisWebSocketPending()');
    if(!Array.isArray(state?.sockets)||state.sockets.length>MAX_SOCKETS||!Array.isArray(state?.operations)||state.operations.length>80)fail('malformed WebSocket pending state');
    // An expired/revoked URL is reported solely as an unauthorised opaque
    // socket ID, so the embedder can interrupt rather than reconnect it.
    const sockets=state.sockets.map(s=>{if(!id(s?.id))fail('invalid WebSocket pending socket ID');try{if(!authorised)fail('WebSocket policy configuration revoked');return {...policy.authorizeSocket(s),authorized:true};}catch(_){return {socketId:s.id,connectionId:policy.connectionId(s.id),authorized:false};}});
    const ids=new Set(sockets.map(s=>s.socketId));
    const operations=state.operations.map(op=>{if(!id(op?.id)||!ids.has(op.socketId)||!['open','send','close'].includes(op.kind)||!['queued','leased'].includes(op.state)||typeof op.ready!=='boolean')fail('invalid WebSocket pending operation');return {id:op.id,socketId:op.socketId,operationId:policy.operationId(op.id),kind:op.kind,state:op.state,ready:op.ready};});
    return {sockets,operations};
  },
  acknowledgeWebSocket(policy,operationId){
    check(this,policy);if(!id(operationId))fail('invalid WebSocket acknowledgement ID');
    const raw=this.eval(`globalThis.__stasisWebSocketOperation(${operationId})`);if(!raw)return false;
    const op=policy.authorizeOperation(raw);if(op.kind==='open')return false;
    const s=socket(this,op.socketId);if(!s||policy.authorizeSocket(s).url!==op.url)fail('stale WebSocket connection');
    return this.eval(`globalThis.__stasisWebSocketAck(${operationId})`)===true;
  },
  deliverWebSocket(policy,socketId,event){
    check(this,policy);const s=socket(this,socketId);if(!s)return false;
    const validated=policy.authorizeSocket(s);
    if(!event||!id(event.sequence))fail('invalid WebSocket event sequence');
    // Old/repeated deliveries are idempotent, while gaps are errors.
    if(event.sequence<=validated.lastEvent)return false;
    const value=policy.authorizeEvent(validated,event);
    return this.eval(`globalThis.__stasisWebSocketEvent(${socketId},${JSON.stringify(value)})`)===true;
  },
  interruptWebSocket(policy,socketId){check(this,policy,true);if(!id(socketId))fail('invalid WebSocket connection ID');return this.eval(`globalThis.__stasisWebSocketInterrupt(${socketId})`)===true;}
};
