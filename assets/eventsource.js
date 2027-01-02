// Snapshot-owned EventSource identities and delivery cursors. Host owns I/O.
(() => {
  const CONNECTING=0,OPEN=1,CLOSED=2,MAX_SOURCES=8;
  const brand=new WeakMap(), live=new Map();
  let documentURL=null,scope=null,authority=null,next=1;
  const dispatch=EventTarget.prototype.dispatchEvent, apply=Reflect.apply, later=setTimeout;
  const validId=n=>Number.isSafeInteger(n)&&n>0;
  function state(object){const s=brand.get(object);if(!s)throw new TypeError('Illegal invocation');return s;}
  function emit(s,event){try{apply(dispatch,s.object,[event]);}catch(err){try{console.error('EventSource listener error:',String(err));}catch(_){}}}
  function terminal(s){if(s.readyState===CLOSED)return false;s.readyState=CLOSED;s.lease='none';live.delete(s.id);emit(s,new Event('error'));return true;}
  function address(value){
    if(typeof value==='symbol')throw new TypeError('Cannot convert Symbol to string');
    let text=String(value).trim(),url;
    if(text.length>8192||/[\x00-\x20\x7f\\]/.test(text))throw new DOMException('Invalid EventSource URL','SyntaxError');
    const base=globalThis.document?.baseURI;
    try{url=new URL(text,/^https?:\/\//i.test(base||'')?base:documentURL||location.href);}catch(_){throw new DOMException('Invalid EventSource URL','SyntaxError');}
    if(!['http:','https:'].includes(url.protocol)||!url.host||url.host.includes('@')||url.username||url.password)throw new DOMException('Invalid EventSource URL','SyntaxError');
    const host=url.host.toLowerCase().replace(url.protocol==='http:'?/:80$/:/:443$/,'');
    return url.protocol+'//'+host+(url.pathname||'/')+url.search;
  }
  class EventSource extends EventTarget {
    constructor(url,options={}){
      if(arguments.length===0)throw new TypeError('EventSource URL required');
      super();
      if(options!==null&&typeof options!=='object'&&typeof options!=='function')throw new TypeError('EventSourceInit must be a dictionary');
      const href=address(url),withCredentials=Boolean(options?.withCredentials);
      if(!validId(next))throw new DOMException('EventSource ID exhausted','QuotaExceededError');
      const s={object:this,id:next++,url:href,withCredentials,generation:1,lastSequence:0,lastEventId:'',retry:3000,lease:'queued',readyState:CONNECTING};
      brand.set(this,s);
      if(!scope||live.size>=MAX_SOURCES){later(()=>terminal(s),0);return;}
      live.set(s.id,s);
    }
    get url(){return state(this).url;}
    get withCredentials(){return state(this).withCredentials;}
    get readyState(){return state(this).readyState;}
    close(){const s=state(this);s.readyState=CLOSED;s.lease='none';live.delete(s.id);}
  }
  Object.defineProperty(EventSource.prototype,Symbol.toStringTag,{value:'EventSource',configurable:true});
  for(const [name,n] of Object.entries({CONNECTING,OPEN,CLOSED}))for(const target of [EventSource,EventSource.prototype])Object.defineProperty(target,name,{value:n,enumerable:true});
  for(const name of ['url','withCredentials','readyState','close'])Object.defineProperty(EventSource.prototype,name,{...Object.getOwnPropertyDescriptor(EventSource.prototype,name),enumerable:true});
  for(const type of ['open','message','error'])Object.defineProperty(EventSource.prototype,'on'+type,{enumerable:true,configurable:true,get(){state(this);return this._onHandlers?.[type]||null;},set(fn){state(this);setHandlerImpl(this,type,fn);}});
  const describe=s=>({id:s.id,url:s.url,withCredentials:s.withCredentials,generation:s.generation,lastSequence:s.lastSequence,lastEventId:s.lastEventId,retry:s.retry,lease:s.lease,readyState:s.readyState,document:documentURL,scope});
  Object.defineProperties(globalThis,{
    EventSource:{value:EventSource,writable:true,configurable:true},
    __stasisEventSourceConfigure:{value:(doc,tab,fingerprint)=>{if(scope!==null||live.size)throw new DOMException('EventSource already configured','InvalidStateError');documentURL=String(doc);scope=String(tab);authority=String(fingerprint);return true;}},
    __stasisEventSourceContext:{value:()=>({document:documentURL,scope,authority})},
    __stasisEventSourcePending:{value:()=>[...live.values()].map(describe)},
    __stasisEventSourceLease:{value:(id,generation)=>{const s=live.get(id);if(!s||s.generation!==generation||s.lease!=='queued'||s.readyState!==CONNECTING)return false;s.lease='leased';return true;}},
    __stasisEventSourceInterrupt:{value:id=>{const s=live.get(id);return s?terminal(s):false;}},
    __stasisEventSourceDeliver:{value:(id,e)=>{
      const s=live.get(id);if(!s||!e||s.generation!==e.generation||s.lastSequence+1!==e.sequence||s.lease==='queued')return false;
      if(e.type==='open'){
        if(s.readyState!==CONNECTING||s.lease!=='leased')return false;
      }else if(e.type==='message'||e.type==='id'||e.type==='retry'){
        if(s.readyState!==OPEN)return false;
        if(e.type==='message'&&(typeof e.data!=='string'||typeof e.event!=='string'||typeof e.lastEventId!=='string'||e.lastEventId!==s.lastEventId))return false;
        if(e.type==='id'&&typeof e.lastEventId!=='string')return false;
        if(e.type==='retry'&&(!Number.isSafeInteger(e.retry)||e.retry<0))return false;
      }else if(e.type==='disconnect'||e.type==='failure'){
        if(![CONNECTING,OPEN].includes(s.readyState))return false;
        if(e.type==='disconnect'&&!validId(s.generation+1))return false;
      }else return false;
      // Commit cursor before running application callbacks.
      s.lastSequence=e.sequence;
      if(e.type==='open'){s.readyState=OPEN;s.lease='none';emit(s,new Event('open'));}
      else if(e.type==='id')s.lastEventId=e.lastEventId;
      else if(e.type==='retry')s.retry=e.retry;
      else if(e.type==='message'){
        const ev=new MessageEvent(e.event||'message',{data:e.data,origin:e.origin});
        Object.defineProperty(ev,'lastEventId',{value:e.lastEventId,writable:false,enumerable:true,configurable:true});
        emit(s,ev);
      }else if(e.type==='disconnect'){s.readyState=CONNECTING;s.generation++;s.lease='queued';emit(s,new Event('error'));}
      else terminal(s);
      return true;
    }}
  });
})();
