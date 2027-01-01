// Optional host-only anonymous cookie transport. No guest/runtime changes.
import http from 'node:http';
import https from 'node:https';
import {randomBytes,createHash} from 'node:crypto';
import {Cookie,CookieJar} from 'tough-cookie';
import {NetworkPolicy} from './network.js';

const methods = new Set(['GET','HEAD','OPTIONS','POST','PUT','PATCH','DELETE']);
const forbidden = /^(authorization|proxy-authorization|cookie2?|set-cookie2?|host|origin|referer|connection|content-length|expect|transfer-encoding|upgrade|accept-encoding|range|forwarded)$|^(proxy-|sec-|x-forwarded-)/i;
const fail = msg => { throw new Error('anonymous session transport: '+msg); };
function limit(n,def,max){if(n===undefined)return def;if(!Number.isSafeInteger(n)||n<=0||n>max)fail('invalid bound');return n;}
const newJar=()=>new CookieJar(undefined,{rejectPublicSuffixes:true,prefixSecurity:'strict',allowSecureOnLocal:false});
const digest = req => createHash('sha256').update(JSON.stringify([req.url,req.method,req.headers,req.credentials,req.mode,req.redirect,req.worker??null,req.body===null?null:Buffer.from(req.body).toString('base64')])).digest('hex');
const redirectStatus=new Set([301,302,303,307,308]);
function target(raw){let u;try{u=new URL(raw)}catch{fail('invalid URL')}if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.hash)fail('invalid URL');return u;}
function routePath(u){return u.pathname+u.search;}
function checkedRoute(path,origin){if(typeof path!=='string'||!path.startsWith('/')||path.startsWith('//')||path.length>8192||/[\x00-\x20\x7f\\#]/.test(path))fail('invalid exact path');const u=target(origin+path);if(u.origin!==origin||routePath(u)!==path)fail('path must be canonical');return path;}
function cookieBytes(serial){return Buffer.byteLength(JSON.stringify(serial));}

/**
 * A new admission creates a fresh, independent scope and host session key.
 * Retain this object OUTSIDE the guest across cold process restoration.
 * No import/export of cookies, no persistent credentials, no ambient fetch.
 */
export class AnonymousSessionTransport {
  #url; #scope; #sessionKey; #policy; #descriptor; #routes=new Map(); #headers; #jar=newJar();
  #ledger=new Map(); #highWater=0; #running=0; #busy=false; #revoked=false; #storedBytes=0; #limits;
  constructor(options){
    if(!options||options.anonymousCookieSession!==true)fail('explicit anonymous session opt-in required');
    this.#url=target(options.documentUrl);
    const loopback=['127.0.0.1','[::1]'].includes(this.#url.hostname);
    if(this.#url.protocol!=='https:'&&!(options.allowLoopbackHttpForTests===true&&loopback))fail('HTTPS required outside explicit loopback test');
    if(!Array.isArray(options.routes)||!options.routes.length||options.routes.length>128)fail('routes required');
    for(const entry of options.routes){
      const p=checkedRoute(entry?.path,this.#url.origin);
      if(!Array.isArray(entry.methods)||!entry.methods.length||entry.methods.some(m=>!methods.has(m)))fail('invalid method allowlist');
      if(this.#routes.has(p))fail('duplicate route');
      this.#routes.set(p,new Set(entry.methods));
    }
    const names=options.requestHeaders??['accept','content-type'];
    if(!Array.isArray(names)||names.length>32||names.some(n=>typeof n!=='string'||! /^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(n)||forbidden.test(n)))fail('invalid request header allowlist');
    this.#headers=new Set(names);
    this.#limits={
      operations:limit(options.maxOperations,128,1024),
      pending:limit(options.maxPending,4,32),
      response:limit(options.maxResponseBytes,1048576,4194304),
      retained:limit(options.maxRetainedBytes,8388608,67108864),
      cookie:limit(options.maxCookieBytes,16384,65536),
      cookieCount:limit(options.maxCookies,32,128),
      deadline:limit(options.deadlineMs,30000,120000)
    };
    // Scope appears in guest leases; the independent opaque key does not.
    this.#scope='anonymous-'+randomBytes(16).toString('hex');
    this.#sessionKey=randomBytes(32).toString('hex');
    const mutations=[...this.#routes.values()].some(ms=>[...ms].some(m=>!['GET','HEAD','OPTIONS'].includes(m)));
    this.#policy=new NetworkPolicy(this.#url.href,this.#scope).allowMutations(mutations);
    this.#descriptor=Object.freeze({documentUrl:this.#url.href,scope:this.#scope,allowMutations:mutations});
  }
  get sessionKey(){return this.#sessionKey;}
  get scope(){return this.#scope;}
  get revoked(){return this.#revoked;}
  status(){return {operations:this.#ledger.size,pending:this.#running,retainedBytes:this.#storedBytes,revoked:this.#revoked};}
  #provided(supervised){return supervised?this.#descriptor:this.#policy;}
  // New guest only. Restored guests already have a scope; never reset them.
  async configure(engine,{supervised=false}={}){
    if(this.#revoked)fail('revoked session');
    const context=await engine.eval('globalThis.__stasisNetworkContext()');
    if(context?.scope)fail('guest already has a network scope');
    return await engine.configureNetwork(this.#provided(supervised));
  }
  #allowed(req){
    const u=target(req.url);
    if(req.origin!==this.#url.origin||u.origin!==this.#url.origin||req.crossOrigin||req.worker||req.operationId!==this.#policy.operationId(req.sequence)||!this.#routes.get(routePath(u))?.has(req.method))return false;
    // include/omit cannot acquire ambient cookies. Explicit same-origin only.
    if(!['same-origin','omit'].includes(req.credentials)||!['same-origin','cors'].includes(req.mode))return false;
    return req.headers.every(([k])=>this.#headers.has(k.toLowerCase())&&!forbidden.test(k));
  }
  #setCookies(headers,url){
    // Transactional jar update: invalid, broad-domain, overflowing cookies do
    // not evict valid existing cookies, and cannot poison a later request.
    const trial=this.#jar.cloneSync();
    for(const text of headers??[]){
      if(typeof text!=='string'||Buffer.byteLength(text)>4096)continue;
      const cookie=Cookie.parse(text,{loose:false});
      if(!cookie||cookie.domain)continue; // host-only even on admitted origin
      if(cookie.secure&&new URL(url).protocol!=='https:')continue;
      try{trial.setCookieSync(cookie,url,{http:true,sameSiteContext:'strict'});}catch{continue;}
    }
    const serialized=trial.serializeSync();
    if(serialized.cookies.length<=this.#limits.cookieCount&&cookieBytes(serialized)<=this.#limits.cookie)this.#jar=trial;
  }
  #send(req,controller){
    const u=target(req.url), headers=Object.create(null);
    for(const [k,v] of req.headers){
      const key=k.toLowerCase();
      if(Object.hasOwn(headers,key))return Promise.resolve('denied');
      headers[key]=v;
    }
    if(req.credentials==='same-origin'){
      try{const cookie=this.#jar.getCookieStringSync(u.href,{http:true,sameSiteContext:'strict'});if(cookie)headers.cookie=cookie;}catch{return Promise.resolve('denied');}
    }
    const body=req.body===null?null:Buffer.from(req.body);
    if(body!==null)headers['content-length']=String(body.length);
    return new Promise(resolve=>{
      let request,response,done=false;
      let timeout;
      const finish=value=>{if(done)return;done=true;clearTimeout(timeout);resolve(value);};
      const stop=reason=>{finish(reason);response?.destroy();request?.destroy();};
      timeout=setTimeout(()=>stop('timeout'),this.#limits.deadline);
      try{
        // Fresh per-request connection, no proxy Agent, TLS default verification,
        // no redirects, no auth, no retries, no compression negotiation.
        request=(u.protocol==='https:'?https:http).request(u,{method:req.method,headers,agent:false,maxHeaderSize:16384,signal:controller.signal},res=>{
          response=res;
          if(redirectStatus.has(res.statusCode)){
            // No automatic redirect; preserve existing manual opaque semantics.
            if(req.redirect!=='manual'){stop('denied');return;}
            finish({status:res.statusCode,statusText:res.statusMessage??'',headers:[],body:new Uint8Array(),url:u.href,redirected:false});res.destroy();return;
          }
          if(res.headers['content-encoding']&&res.headers['content-encoding']!=='identity'){stop('invalid-response');return;}
          const declared=res.headers['content-length'];
          if(declared!==undefined&&(!/^\d+$/.test(declared)||Number(declared)>this.#limits.response)){stop('invalid-response');return;}
          let size=0;const chunks=[];
          res.on('data',chunk=>{size+=chunk.length;if(size>this.#limits.response){stop('invalid-response');return;}chunks.push(chunk);});
          res.on('aborted',()=>stop('transport-error'));
          res.on('error',()=>stop('transport-error'));
          res.on('end',()=>{
            if(done||controller.signal.aborted||this.#revoked){stop('interrupted');return;}
            if(!res.complete){stop('transport-error');return;}
            const body=Buffer.concat(chunks,size);
            const pairs=[];
            for(let i=0;i<res.rawHeaders.length;i+=2){
              const k=res.rawHeaders[i].toLowerCase(),v=res.rawHeaders[i+1];
              if(!/^set-cookie2?$/i.test(k))pairs.push([k,v]);
            }
            // Validate the original policy before retaining anything, including
            // cookies. Any denied completion becomes an error, never a retry.
            const result={status:res.statusCode,statusText:res.statusMessage??'',headers:pairs,body,url:u.href,redirected:false};
            try{this.#policy.response(req,result);}catch{stop('invalid-response');return;}
            if(req.credentials==='same-origin'){try{this.#setCookies(res.headers['set-cookie'],u.href);}catch{stop('invalid-response');return;}}
            finish(result);
          });
        });
        request.on('error',()=>finish(controller.signal.aborted?'interrupted':'transport-error'));
        request.end(body??undefined);
      }catch{stop('transport-error');}
    });
  }
  #reserve(req){
    // A replayed queued snapshot gets the same outcome only if all request
    // fields match. Never reissue an operation already recorded.
    const fingerprint=digest(req), old=this.#ledger.get(req.sequence);
    if(old)return old.fingerprint===fingerprint?'known':'denied';
    // Monotonic guest lease sequence: denied/unseen old IDs cannot later
    // become sends merely by restoring an earlier queued snapshot. No
    // unbounded tombstone list is needed.
    if(req.sequence<=this.#highWater)return 'denied';
    this.#highWater=req.sequence;
    if(this.#revoked||!this.#allowed(req))return 'denied';
    if(this.#ledger.size>=this.#limits.operations||this.#running>=this.#limits.pending)return 'denied';
    const controller=new AbortController(),entry={fingerprint,controller,outcome:undefined};
    this.#ledger.set(req.sequence,entry);this.#running++;
    this.#send(req,controller).then(result=>{
      if(this.#revoked||controller.signal.aborted)result='interrupted';
      if(typeof result!=='string'){
        // Count response headers + body + fixed metadata, not just payload.
        const size=result.body.byteLength+Buffer.byteLength(JSON.stringify([result.statusText,result.headers,result.url]))+128;
        if(size+this.#storedBytes>this.#limits.retained)result='interrupted';
        else this.#storedBytes+=size;
      }
      entry.outcome=result;entry.controller=null;this.#running--;
    },()=>{entry.outcome='transport-error';entry.controller=null;this.#running--;});
    return 'known';
  }
  /** Drain newly queued leases, start bounded requests and deliver already
   * completed outcomes. Does not await long-polls; call again after resume.
   */
  async service(engine,{supervised=false}={}){
    if(this.#busy)fail('concurrent service');
    this.#busy=true;
    const policy=this.#provided(supervised);
    try{
      const batch=await engine.drainNetwork(policy);
      for(const cancellation of batch.cancellations){
        const e=this.#ledger.get(cancellation.sequence);
        if(e?.controller)e.controller.abort();
      }
      for(const request of batch.requests){
        if(this.#reserve(request)==='denied')await engine.completeNetwork(policy,request.sequence,'denied');
      }
      const pending=await engine.pendingNetwork();
      for(const record of pending){
        if(record.state!=='leased')continue;
        let result,req;
        try{
          const raw=await engine.eval('globalThis.__stasisNetworkLeased('+record.sequence+')');
          if(raw===null)continue;
          req=this.#policy.authorize(raw);
          if(!this.#allowed(req))throw new Error('not admitted');
        }catch{await engine.completeNetwork(policy,record.sequence,'denied');continue;}
        const entry=this.#ledger.get(record.sequence);
        if(this.#revoked)result='denied';
        else if(!entry){this.#highWater=Math.max(this.#highWater,record.sequence);result='interrupted';} // cannot infer if externally sent
        else if(entry.fingerprint!==digest(req))result='denied';
        else result=entry.outcome;
        if(result!==undefined)await engine.completeNetwork(policy,record.sequence,result);
      }
      return this.status();
    }finally{this.#busy=false;}
  }
  revoke(){
    this.#revoked=true;this.#jar=newJar();
    for(const e of this.#ledger.values()){e.controller?.abort();e.outcome='interrupted';}
    this.#storedBytes=0;
  }
}

export const createAnonymousSessionTransport=options=>new AnonymousSessionTransport(options);
