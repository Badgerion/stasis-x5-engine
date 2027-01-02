// Optional trusted host transport; no ambient egress in the guest.
import http from 'node:http';
import https from 'node:https';
import {randomBytes,createHash} from 'node:crypto';
import {createParser} from './vendor/eventsource-parser.js';
const fail=m=>{throw new Error('eventsource-policy: '+m);};
const goodId=n=>Number.isSafeInteger(n)&&n>0;
const count=(n,def,max)=>{if(n===undefined)return def;if(!goodId(n)||n>max)fail('invalid bound');return n;};
const size=s=>Buffer.byteLength(s);
const str=(s,n)=>typeof s==='string'&&size(s)<=n;
const canonical=value=>{
  if(!str(value,8192)||/[\x00-\x20\x7f\\#]/.test(value))fail('invalid URL');
  let u;try{u=new URL(value);}catch{fail('invalid URL');}
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.hash)fail('invalid scheme or credentials');
  return u;
};
function route(value,origin){if(typeof value!=='string'||!value.startsWith('/')||value.startsWith('//'))fail('exact route required');const u=canonical(origin+value);if(u.origin!==origin||u.pathname+u.search!==value)fail('canonical exact route required');return u.href;}
const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export class EventSourceTransport {
  #document;#scope;#authority;#allow;#settings;#records=new Map();#highWater=0;#busy=false;#revoked=false;
  constructor(options){
    if(!options||options.anonymousEventSource!==true)fail('explicit anonymous EventSource admission required');
    this.#document=canonical(options.documentUrl);
    if(this.#document.protocol!=='https:'&&!(options.allowLoopbackHttpForTests===true&&['127.0.0.1','[::1]'].includes(this.#document.hostname)))fail('HTTPS required outside explicit numeric loopback test');
    if(!Array.isArray(options.routes)||!options.routes.length||options.routes.length>128)fail('route allowlist required');
    this.#allow=new Set(options.routes.map(p=>route(p,this.#document.origin)));
    const scope=options.scope??'eventsource-'+randomBytes(16).toString('hex');
    if(typeof scope!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(scope))fail('invalid scope');this.#scope=scope;
    this.#settings=Object.freeze({
      reconnect:options.allowReconnect===true,
      maxConnections:count(options.maxConnections,64,512),
      maxPending:count(options.maxPending,4,8),
      maxAttempts:count(options.maxAttempts,4,32),
      maxQueueEvents:count(options.maxQueueEvents,64,256),
      maxQueueBytes:count(options.maxQueueBytes,262144,4194304),
      maxEventBytes:count(options.maxEventBytes,65536,1048576),
      maxStreamBytes:count(options.maxStreamBytes,16777216,67108864),
      maxStreamMs:count(options.maxStreamMs,120000,600000),
      minRetryMs:count(options.minRetryMs,1000,30000),
      maxRetryMs:count(options.maxRetryMs,30000,120000)
    });
    if(this.#settings.minRetryMs>this.#settings.maxRetryMs)fail('retry bounds reversed');
    // A fresh host authority cannot silently reconnect an old scope/lease.
    this.#authority=fingerprint([this.#document.href,this.#scope,[...this.#allow].sort(),this.#settings,randomBytes(32).toString('hex')]);
  }
  get scope(){return this.#scope;}
  get revoked(){return this.#revoked;}
  stats(){return {records:this.#records.size,streams:[...this.#records.values()].filter(r=>r.active).length,queuedEvents:[...this.#records.values()].reduce((n,r)=>n+r.queue.length,0),queuedBytes:[...this.#records.values()].reduce((n,r)=>n+r.queueBytes,0),revoked:this.#revoked};}
  async configure(engine){
    if(this.#revoked)fail('revoked');
    const net=await engine.eval('globalThis.__stasisNetworkContext()');
    if(net?.scope!=null&&(net.scope!==this.#scope||net.document!==this.#document.href))fail('network document/scope differs');
    return await engine.eval(`globalThis.__stasisEventSourceConfigure(${JSON.stringify(this.#document.href)},${JSON.stringify(this.#scope)},${JSON.stringify(this.#authority)})`);
  }
  async #check(engine){
    const c=await engine.eval('globalThis.__stasisEventSourceContext()');
    if(c?.document!==this.#document.href||c?.scope!==this.#scope||c?.authority!==this.#authority)fail('restored guest authority mismatch');
    const net=await engine.eval('globalThis.__stasisNetworkContext()');
    if(net?.scope!=null&&(net.scope!==this.#scope||net.document!==this.#document.href))fail('network document/scope differs');
  }
  #validate(s){
    if(!s||!goodId(s.id)||!goodId(s.generation)||s.generation>this.#settings.maxAttempts+1||
      s.document!==this.#document.href||s.scope!==this.#scope||!Number.isSafeInteger(s.lastSequence)||s.lastSequence<0||
      !str(s.lastEventId,1024)||!Number.isSafeInteger(s.retry)||s.retry<0||!['queued','leased','none'].includes(s.lease)||![0,1].includes(s.readyState)||s.withCredentials!==false)fail('invalid stream state');
    const u=canonical(s.url);if(!this.#allow.has(u.href)||u.origin!==this.#document.origin)fail('route not admitted');
    if((s.readyState===1)!==(s.lease==='none'))fail('invalid ready state/lease');
    return s;
  }
  #clear(r){r.queue=[];r.queueBytes=0;}
  #stop(r){r.active=false;clearTimeout(r.timer);r.response?.destroy();r.request?.destroy();r.response=null;r.request=null;}
  #retire(r){if(!r)return;r.closed=true;this.#stop(r);this.#clear(r);}
  #fatal(r){r.fatal=true;this.#stop(r);this.#clear(r);}
  #push(r,event){
    if(r.closed||r.fatal||this.#revoked)return false;
    const n=size(JSON.stringify(event))+128;
    if(r.queue.length>=this.#settings.maxQueueEvents||r.queueBytes+n>this.#settings.maxQueueBytes||!goodId(r.sequence+1)){this.#fatal(r);return false;}
    r.queue.push({sequence:++r.sequence,generation:r.generation,...event,_bytes:n});r.queueBytes+=n;return true;
  }
  #end(r,generation,reconnect){
    if(r.generation!==generation||!r.active||r.closed||r.fatal)return;
    this.#stop(r);
    const allowed=reconnect&&this.#settings.reconnect&&r.generation<this.#settings.maxAttempts;
    r.reconnectAfter=allowed?Date.now()+Math.max(this.#settings.minRetryMs,Math.min(this.#settings.maxRetryMs,r.retry)):Infinity;
    r.awaitReconnect=allowed;
    this.#push(r,{type:allowed?'disconnect':'failure'});
  }
  #start(r,s){
    r.generation=s.generation;r.active=true;r.awaitReconnect=false;r.reconnectAfter=Infinity;
    const generation=r.generation, u=canonical(r.url),headers={accept:'text/event-stream','cache-control':'no-cache'};
    if(s.generation>1&&s.lastEventId){
      if(/[\x00-\x1f\x7f]/.test(s.lastEventId)){this.#end(r,generation,false);return;}
      // HTTP header carries UTF-8 bytes; Node string is isomorphic Latin-1.
      headers['last-event-id']=Buffer.from(s.lastEventId,'utf8').toString('latin1');
    }
    const decoder=new TextDecoder('utf-8');
    let previousCR=false,receivedBytes=0;
    const parser=createParser({
      maxBufferSize:this.#settings.maxEventBytes,
      onId(id){
        if(r.idBuffer===id)return;
        if(!str(id,1024)){r.invalid=true;return;}
        r.idBuffer=id;
        r.push({type:'id',lastEventId:id});
      },
      onEvent(event){
        const type=event.event||'message';
        if(!str(event.data,r.maxEventBytes)||!str(type,1024)){r.invalid=true;return;}
        r.push({type:'message',lastEventId:r.idBuffer,event:type,data:event.data,origin:u.origin});
      },
      onRetry(retry){if(Number.isSafeInteger(retry)&&retry>=0){r.retry=retry;r.push({type:'retry',retry});}},
      onError(error){if(error.type==='max-buffer-size-exceeded')r.invalid=true;}
    });
    // These closures are host-only and survive guest restore with the record.
    r.push=event=>this.#push(r,event);r.invalid=false;r.maxEventBytes=this.#settings.maxEventBytes;
    const feed=text=>{
      if(!text||!r.active)return;
      previousCR=text.endsWith('\r');
      try{parser.feed(text);}catch{r.invalid=true;}
      if(r.invalid)this.#fatal(r);
    };
    r.timer=setTimeout(()=>this.#end(r,generation,true),this.#settings.maxStreamMs);
    try{
      r.request=(u.protocol==='https:'?https:http).request(u,{method:'GET',headers,agent:false,maxHeaderSize:16384},res=>{
        if(r.generation!==generation||!r.active){res.destroy();return;}
        r.response=res;
        if(res.statusCode!==200||!/^text\/event-stream\s*(?:;|$)/i.test(res.headers['content-type']??'')||
          res.headers['content-encoding']&&res.headers['content-encoding']!=='identity'){this.#end(r,generation,false);return;}
        this.#push(r,{type:'open'});
        res.on('data',chunk=>{
          if(r.generation!==generation||!r.active)return;
          receivedBytes+=chunk.length;
          if(receivedBytes>this.#settings.maxStreamBytes){this.#fatal(r);return;}
          feed(decoder.decode(chunk,{stream:true}));
        });
        res.on('end',()=>{
          if(r.generation!==generation||!r.active)return;
          feed(decoder.decode());
          // CR is a valid final line terminator; discard incomplete event/data at EOF.
          if(previousCR)feed('\n');
          this.#end(r,generation,true);
        });
        res.on('aborted',()=>this.#end(r,generation,true));
        res.on('error',()=>this.#end(r,generation,true));
      });
      r.request.on('error',()=>this.#end(r,generation,true));r.request.end();
    }catch{this.#end(r,generation,false);}
  }
  async #interrupt(engine,id,r){this.#retire(r);return await engine.eval(`globalThis.__stasisEventSourceInterrupt(${id})`);}
  async service(engine){
    if(this.#busy)fail('concurrent service');this.#busy=true;
    try{
      await this.#check(engine);
      const raw=await engine.eval('globalThis.__stasisEventSourcePending()');
      if(!Array.isArray(raw)||raw.length>8||raw.some(s=>!goodId(s?.id))||new Set(raw.map(s=>s.id)).size!==raw.length)fail('malformed stream registry');
      const present=new Set(raw.map(s=>s.id));
      // Explicit close (or replaced guest with missing source) cancels transport.
      for(const [id,r] of this.#records)if(!present.has(id)&&!r.closed)this.#retire(r);
      for(const value of raw){
        let r=this.#records.get(value.id),s;
        try{s=this.#validate(value);}catch{await this.#interrupt(engine,value.id,r);continue;}
        if(this.#revoked||r?.fatal||r?.closed){await this.#interrupt(engine,s.id,r);continue;}
        if(!r){
          if(s.id<=this.#highWater||s.generation!==1||s.lastSequence!==0||s.lastEventId!==''||s.lease!=='queued'||this.#records.size>=this.#settings.maxConnections){await this.#interrupt(engine,s.id,r);continue;}
          this.#highWater=s.id;
          if([...this.#records.values()].filter(x=>!x.closed&&!x.fatal).length>=this.#settings.maxPending){await this.#interrupt(engine,s.id,r);continue;}
          r={url:s.url,generation:0,active:false,closed:false,fatal:false,queue:[],queueBytes:0,sequence:0,delivered:0,deliveredId:'',idBuffer:'',retry:3000,deliveredRetry:3000,awaitReconnect:false};
          this.#records.set(s.id,r);
        }
        // Do not replay delivered callbacks from a stale/uncertain checkpoint.
        if(r.url!==s.url||r.delivered!==s.lastSequence||r.deliveredId!==s.lastEventId||r.deliveredRetry!==s.retry){await this.#interrupt(engine,s.id,r);continue;}
        if(s.lease==='queued'){
          // First connect or a reconnect that was explicitly scheduled by the host.
          const initial=r.generation===0&&s.generation===1;
          const reconnect=r.awaitReconnect&&s.generation===r.generation+1&&r.queue.length===0;
          if(!initial&&!reconnect){await this.#interrupt(engine,s.id,r);continue;}
          if(reconnect&&Date.now()<r.reconnectAfter)continue;
          // Retain admission and socket generation before any actual request.
          if(!await engine.eval(`globalThis.__stasisEventSourceLease(${s.id},${s.generation})`)){await this.#interrupt(engine,s.id,r);continue;}
          if(this.#revoked||r.closed||r.fatal){await this.#interrupt(engine,s.id,r);continue;}
          this.#start(r,s);
        }else if(r.generation!==s.generation||r.generation===0){await this.#interrupt(engine,s.id,r);continue;}
        // Deliver a bounded ordered batch. Commit host cursor before IPC so a
        // lost acknowledgment cannot cause a second callback.
        for(let i=0;i<16&&r.queue.length&&!r.closed&&!r.fatal&&!this.#revoked;i++){
          const event=r.queue.shift(),{_bytes,...payload}=event;r.queueBytes-=_bytes;
          r.delivered=event.sequence;
          if(event.type==='id')r.deliveredId=event.lastEventId;
          if(event.type==='retry')r.deliveredRetry=event.retry;
          let delivered=false;
          try{delivered=await engine.eval(`globalThis.__stasisEventSourceDeliver(${s.id},${JSON.stringify(payload)})`);}catch(err){this.#retire(r);throw err;}
          if(!delivered){await this.#interrupt(engine,s.id,r);break;}
          if(event.type==='failure'){this.#retire(r);break;}
          if(event.type==='disconnect')break;
        }
        if(r.fatal)await this.#interrupt(engine,s.id,r);
      }
      return this.stats();
    }finally{this.#busy=false;}
  }
  revoke(){this.#revoked=true;for(const r of this.#records.values())this.#retire(r);}
}
export const createEventSourceTransport=options=>new EventSourceTransport(options);
