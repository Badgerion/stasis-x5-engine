// Cooperative, snapshot-owned IndexedDB. No ambient disk, network, or host DB.
// A guest heap owns this origin-keyed registry, transaction log, and task queue.
(() => {
'use strict';
const clone = globalThis.structuredClone, networkContext=globalThis.__stasisNetworkContext, URLCtor=globalThis.URL;
const fail=(name,message)=>new DOMException(message||name,name);
const MAX_ORIGINS=16, MAX_DATABASES=32, MAX_STORES=128, MAX_INDEXES=32;
const MAX_RECORDS=8192, MAX_BYTES=32*1024*1024, MAX_VALUE=4*1024*1024;
const MAX_KEY=64*1024, MAX_QUEUED=512, MAX_PENDING_BYTES=32*1024*1024;
const MAX_CONNECTIONS=128, MAX_NAME=1024;
const origins=new Map(), factoryQueue=[], txQueue=[];
const reqState=new WeakMap(), dbState=new WeakMap(), txState=new WeakMap(), storeState=new WeakMap(), idxState=new WeakMap(), rangeState=new WeakMap(), cursorState=new WeakMap();
let active=null, committedBytes=0, committedRecords=0, queuedCount=0, pendingBytes=0, connectionCount=0, pumping=false;
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const asName=v=>{let n=String(v);if(n.length>MAX_NAME)throw fail('QuotaExceededError','Name limit exceeded');return n;};
function origin() {
  // Use the configured document origin, rather than any worker source URL.
  const context=typeof networkContext==='function'?networkContext():null;
  const s=String(context?.scope?new URLCtor(context.document).origin:globalThis.location?.origin||'null');
  if(s.length>MAX_NAME)throw fail('SecurityError','Invalid document origin');
  if(s==='null')return 'opaque-guest'; // isolated to this guest/snapshot, never shared.
  return s;
}
function registry(o,create=false) {
  let m=origins.get(o);
  if(!m&&create){if(origins.size>=MAX_ORIGINS)throw fail('QuotaExceededError');m=new Map();origins.set(o,m);}
  return m;
}
function dbRecord(o,n,create=false) {
  const m=registry(o,create);let d=m?.get(n);
  if(!d&&create){if(m.size>=MAX_DATABASES)throw fail('QuotaExceededError');d={origin:o,name:n,version:0,stores:new Map(),bytes:0,count:0,connections:new Set(),pending:0};m.set(n,d);}
  return d;
}
function dropDB(d){if(!d)return;const m=registry(d.origin);if(m?.get(d.name)===d){m.delete(d.name);if(!m.size)origins.delete(d.origin);committedBytes-=d.bytes;committedRecords-=d.count;}}
function list(names){const a=Array.from(names).sort();Object.defineProperties(a,{contains:{value:n=>a.includes(String(n))},item:{value:i=>a[Number(i)]??null}});return Object.freeze(a);}
function key(v,depth=0,seen=new Set(),budget={n:0,bytes:0}){
  if(depth>24)throw fail('DataError','Key nesting exceeds limit');
  if(++budget.n>4096)throw fail('DataError','Key complexity exceeds limit');
  if(typeof v==='number'&&!Number.isNaN(v))return [1,v===0?0:String(v)];
  if(v instanceof Date&&!Number.isNaN(v.getTime()))return [2,v.getTime()];
  if(typeof v==='string'){budget.bytes+=v.length;if(budget.bytes>MAX_KEY)throw fail('DataError','Key too large');return [3,v];}
  if(v instanceof ArrayBuffer||ArrayBuffer.isView(v)){
    let a;try{a=v instanceof ArrayBuffer?new Uint8Array(v):new Uint8Array(v.buffer,v.byteOffset,v.byteLength);}catch(_){throw fail('DataError','Detached key');}
    budget.bytes+=a.length;if(budget.bytes>MAX_KEY)throw fail('DataError','Key too large');
    let s='';for(let i=0;i<a.length;i++)s+=String.fromCharCode(a[i]);return [4,s];
  }
  if(Array.isArray(v)){
    if(seen.has(v)||v.length>4096)throw fail('DataError','Invalid array key');
    seen.add(v);const a=[];for(let i=0;i<v.length;i++){if(!own(v,i))throw fail('DataError','Sparse array key');a.push(key(v[i],depth+1,seen,budget));}seen.delete(v);return [5,a];
  }
  throw fail('DataError','Invalid IndexedDB key');
}
function materialize(k){switch(k[0]){case 1:return Number(k[1]);case 2:return new Date(k[1]);case 3:return k[1];case 4:return Uint8Array.from(k[1],x=>x.charCodeAt(0)).buffer;case 5:return k[1].map(materialize);}}
function cmp(a,b){
  if(a[0]!==b[0])return a[0]<b[0]?-1:1;
  if(a[0]===5){let x=a[1],y=b[1];for(let i=0;i<Math.min(x.length,y.length);i++){const c=cmp(x[i],y[i]);if(c)return c;}return Math.sign(x.length-y.length);}
  let x=a[0]===1?Number(a[1]):a[1],y=b[0]===1?Number(b[1]):b[1];return x===y?0:x<y?-1:1;
}
const token=k=>JSON.stringify(k);
const tryKey=v=>{try{return key(v);}catch(e){if(e.name!=='DataError')throw e;return null;}};
class IDBKeyRange {
  constructor(secret,lo,hi,loOpen,hiOpen){if(secret!==rangeState)throw new TypeError('Illegal constructor');rangeState.set(this,{lo,hi,loOpen,hiOpen});}
  get lower(){const r=rangeState.get(this);return r.lo?materialize(r.lo):undefined;}
  get upper(){const r=rangeState.get(this);return r.hi?materialize(r.hi):undefined;}
  get lowerOpen(){return rangeState.get(this).loOpen;}
  get upperOpen(){return rangeState.get(this).hiOpen;}
  includes(v){return inRange(key(v),rangeState.get(this));}
  static only(v){const k=key(v);return new IDBKeyRange(rangeState,k,k,false,false);}
  static lowerBound(v,open=false){return new IDBKeyRange(rangeState,key(v),null,!!open,true);}
  static upperBound(v,open=false){return new IDBKeyRange(rangeState,null,key(v),true,!!open);}
  static bound(a,b,ao=false,bo=false){a=key(a);b=key(b);const c=cmp(a,b);if(c>0||(c===0&&(ao||bo)))throw fail('DataError','Empty or reversed range');return new IDBKeyRange(rangeState,a,b,!!ao,!!bo);}
}
function query(v,required=false){
  if(v===undefined||v===null){if(required)throw fail('DataError','Key or range required');return null;}
  if(rangeState.has(v))return rangeState.get(v);
  const k=key(v);return {lo:k,hi:k,loOpen:false,hiOpen:false};
}
function inRange(k,r){if(!r)return true;let c;if(r.lo&&((c=cmp(k,r.lo))<0||(c===0&&r.loOpen)))return false;if(r.hi&&((c=cmp(k,r.hi))>0||(c===0&&r.hiOpen)))return false;return true;}
function keyPath(v) {
  if(Array.isArray(v)){if(!v.length||v.length>32)throw fail('SyntaxError','Invalid compound key path');return v.map(x=>keyPathString(x));}
  return keyPathString(v);
}
function keyPathString(v){v=String(v);if(v!==''&&(!v.split('.').every(x=>/^[$A-Z_a-z][$\w]*$/.test(x))||v.length>MAX_NAME))throw fail('SyntaxError','Unsupported key path');return v;}
const MISSING={};
function atPath(v,p){
  if(p==='')return v;
  for(const n of p.split('.')){
    if(v===null||(typeof v!=='object'&&typeof v!=='string')||!own(Object(v),n))return MISSING;
    v=v[n];
  }
  return v;
}
function extract(v,p){if(Array.isArray(p)){const a=p.map(x=>atPath(v,x));return a.includes(MISSING)?MISSING:a;}return atPath(v,p);}
function inject(v,p,k){
  if(typeof v!=='object'||v===null||Array.isArray(p)||p==='')throw fail('DataError','Cannot inject generated key');
  let o=v,parts=p.split('.');for(const n of parts.slice(0,-1)){
    if(!own(o,n))Object.defineProperty(o,n,{value:{},writable:true,enumerable:true,configurable:true});
    o=o[n];if(!o||typeof o!=='object')throw fail('DataError','Cannot inject generated key');
  }
  try{Object.defineProperty(o,parts[parts.length-1],{value:k,writable:true,enumerable:true,configurable:true});}catch(_){throw fail('DataError','Cannot inject generated key');}
}
function estimate(v){
  let size=0, todo=[v],seen=new Set(),nodes=0;
  while(todo.length){
    const x=todo.pop();size+=16;
    if(typeof x==='string')size+=x.length*2;
    else if(typeof x==='bigint')size+=String(x).length*2;
    else if(x&&typeof x==='object'&&!seen.has(x)){
      seen.add(x);if(++nodes>16000)throw fail('QuotaExceededError','Value graph too large');
      if(x instanceof ArrayBuffer)size+=x.byteLength;
      else if(Array.isArray(x)){size+=x.length;if(size>MAX_VALUE)throw fail('QuotaExceededError');for(const k of Object.keys(x)){size+=k.length*2;todo.push(x[k]);}}
      else if(ArrayBuffer.isView(x))todo.push(x.buffer);
      else if(x instanceof Map){for(const [k,v] of x)todo.push(k,v);}
      else if(x instanceof Set){for(const v of x)todo.push(v);}
      else if(x instanceof RegExp)size+=x.source.length*2;
      else if(x instanceof Error)size+=(String(x.message).length+String(x.stack||'').length)*2;
      else {for(const k of Object.keys(x)){size+=k.length*2;todo.push(x[k]);}}
    }
    if(size>MAX_VALUE||todo.length>131072)throw fail('QuotaExceededError','IndexedDB value exceeds limit');
  }
  return size;
}
function cloneValue(v){if(typeof clone!=='function')throw fail('NotSupportedError','Native structuredClone is required');return clone(v);}
function copyStore(s){return {...s,records:new Map(s.records),indexes:new Map(s.indexes),keyPath:Array.isArray(s.keyPath)?s.keyPath.slice():s.keyPath};}
function emit(t,type,{bubbles=false,cancelable=false,oldVersion,newVersion}={}){
  const event=oldVersion!==undefined?new IDBVersionChangeEvent(type,{oldVersion,newVersion}):new Event(type,{bubbles,cancelable});
  return t.dispatchEvent(event);
}
function handlers(proto,types){for(const type of types)Object.defineProperty(proto,'on'+type,{configurable:true,enumerable:true,get(){return this._onHandlers?.[type]||null;},set(fn){setHandlerImpl(this,type,fn);}});}
class IDBVersionChangeEvent extends Event {
  constructor(type,init={}){super(type,init);this.oldVersion=Number(init.oldVersion)||0;this.newVersion=init.newVersion==null?null:Number(init.newVersion);}
}
class IDBRequest extends EventTarget {
  constructor(secret,source=null,tx=null){if(secret!==reqState)throw new TypeError('Illegal constructor');super();reqState.set(this,{source,tx,ready:'pending',result:undefined,error:null,expose:false});}
  get source(){return reqState.get(this).source;}
  get transaction(){return reqState.get(this).tx;}
  get readyState(){return reqState.get(this).ready;}
  get result(){const s=reqState.get(this);if(s.ready!=='done'&&!s.expose)throw fail('InvalidStateError','Request pending');return s.result;}
  get error(){const s=reqState.get(this);if(s.ready!=='done'&&!s.expose)throw fail('InvalidStateError','Request pending');return s.error;}
  get parentNode(){return reqState.get(this).tx;}
}
handlers(IDBRequest.prototype,['success','error']);
class IDBOpenDBRequest extends IDBRequest {}
handlers(IDBOpenDBRequest.prototype,['upgradeneeded','blocked']);
function finishReq(r,value,error=null,versionEvent=null){
  const s=reqState.get(r);s.ready='done';s.expose=false;s.result=error?undefined:value;s.error=error;
  return emit(r,error?'error':'success',error?{bubbles:true,cancelable:true}:versionEvent||{});
}
function enqueue(tx,source,op,bytes=0,reuse=null){
  const t=txState.get(tx);ensureActive(t);
  if(queuedCount>=MAX_QUEUED||pendingBytes+bytes>MAX_PENDING_BYTES)throw fail('QuotaExceededError','Request queue limit exceeded');
  const r=reuse||new IDBRequest(reqState,source,tx),state=reqState.get(r);state.ready='pending';state.result=undefined;state.error=null;
  t.jobs.push({r,op,bytes});queuedCount++;pendingBytes+=bytes;return r;
}
function unqueue(job){queuedCount--;pendingBytes-=job.bytes;}
function ensureActive(t){if(!t||!t.accept||t.commit||!['queued','running'].includes(t.status))throw fail('TransactionInactiveError');}
function ensureWrite(t){ensureActive(t);if(t.mode==='readonly')throw fail('ReadOnlyError');}
function ensureVersion(t){ensureActive(t);if(t.mode!=='versionchange'||t.status!=='running')throw fail('InvalidStateError','Versionchange transaction required');}
function storeFor(t,name){const s=(t.working||t.d.stores).get(name);if(!s)throw fail('InvalidStateError','Store deleted');return s;}
function storeNames(t){return t.mode==='versionchange'?(t.working||t.d.stores).keys():t.scope;}
function wrapStore(tx,name){const t=txState.get(tx);if(!t.handles.has(name))t.handles.set(name,new IDBObjectStore(storeState,tx,name));return t.handles.get(name);}
function checkTotals(t,bytes,count){if(bytes<0||count<0||committedBytes-t.d.bytes+bytes>MAX_BYTES||committedRecords-t.d.count+count>MAX_RECORDS)throw fail('QuotaExceededError','IndexedDB storage limit exceeded');}
function setRecord(t,s,k,v,size,add=false){
  const id=token(k),prior=s.records.get(id);
  if(add&&prior)throw fail('ConstraintError','Key already exists');
  for(const i of s.indexes.values())if(i.unique){
    const vals=indexKeys(v,i);
    for(const rec of s.records.values())if(token(rec.k)!==id){
      const other=indexKeys(rec.v,i);
      if(vals.some(x=>other.some(y=>cmp(x,y)===0)))throw fail('ConstraintError','Unique index conflict');
    }
  }
  size+=id.length*2+64;
  const bytes=t.bytes+size-(prior?.size||0),count=t.count+(prior?0:1);checkTotals(t,bytes,count);
  t.bytes=bytes;t.count=count;s.records.set(id,{k,v,size});
}
function removeRecord(t,s,id){const prior=s.records.get(id);if(prior){s.records.delete(id);t.bytes-=prior.size;t.count--;}}
function indexKeys(v,i){
  const x=extract(v,i.keyPath);if(x===MISSING)return [];
  if(i.multiEntry&&Array.isArray(x)){
    const a=[];for(const item of x){const k=tryKey(item);if(k&&!a.some(y=>cmp(k,y)===0))a.push(k);}return a;
  }
  const k=tryKey(x);return k?[k]:[];
}
function rows(s,r,index=null,direction='next'){
  const a=[];for(const rec of s.records.values()){
    if(!index){if(inRange(rec.k,r))a.push({k:rec.k,pk:rec.k,v:rec.v});}
    else for(const k of indexKeys(rec.v,index))if(inRange(k,r))a.push({k,pk:rec.k,v:rec.v});
  }
  a.sort((x,y)=>cmp(x.k,y.k)||cmp(x.pk,y.pk));
  if(direction.startsWith('prev'))a.reverse();
  if(direction.endsWith('unique'))return a.filter((x,i)=>!i||cmp(a[i-1].k,x.k)!==0);
  return a;
}
function countArg(n){if(n===undefined)return Infinity;n=Number(n);if(!Number.isFinite(n)||n<0||n>0xffffffff)throw new TypeError('Invalid count');return n===0?Infinity:Math.trunc(n);}
function readRequest(source,kind,q,count){
  const con=storeState.get(source)||idxState.get(source),tx=con.tx,t=txState.get(tx);ensureActive(t);
  const required=kind==='get'||kind==='getKey',r=query(q,required),max=countArg(count);
  return enqueue(tx,source,()=>{
    const s=storeFor(t,con.name),index=idxState.has(source)?s.indexes.get(con.index):null;if(idxState.has(source)&&!index)throw fail('InvalidStateError','Index deleted');
    const a=rows(s,r,index);
    if(kind==='count')return a.length;
    if(kind==='get')return a.length?cloneValue(a[0].v):undefined;
    if(kind==='getKey')return a.length?materialize(a[0].pk):undefined;
    if(kind==='getAllKeys')return a.slice(0,max).map(x=>materialize(x.pk));
    return a.slice(0,max).map(x=>cloneValue(x.v));
  });
}
class IDBTransaction extends EventTarget {
  constructor(secret,db,scope,mode,upgrade=null){
    if(secret!==txState)throw new TypeError('Illegal constructor');super();const b=dbState.get(db),d=b.d;
    txState.set(this,{self:this,db,d,scope,mode,upgrade,status:'queued',accept:true,commit:false,error:null,jobs:[],handles:new Map(),abortError:null,working:null,bytes:0,count:0});
    d.pending++;b.pending++;
  }
  get db(){return txState.get(this).db;}
  get mode(){return txState.get(this).mode;}
  get durability(){return 'default';}
  get objectStoreNames(){return list(storeNames(txState.get(this)));}
  get error(){return txState.get(this).error;}
  get parentNode(){return this.db;}
  objectStore(name){
    const t=txState.get(this);if(t.status==='finished'||t.status==='aborting')throw fail('InvalidStateError');
    name=String(name);if(t.mode!=='versionchange'&&!t.scope.includes(name))throw fail('NotFoundError');if(!(t.working||t.d.stores).has(name))throw fail('NotFoundError');return wrapStore(this,name);
  }
  abort(){const t=txState.get(this);if(t.status==='finished'||t.status==='aborting'||t.commit)throw fail('InvalidStateError');abortTx(t,null);}
  commit(){const t=txState.get(this);ensureActive(t);if(t.mode==='versionchange')throw fail('InvalidStateError','Cannot explicitly commit versionchange');t.commit=true;t.accept=false;}
}
handlers(IDBTransaction.prototype,['complete','abort','error']);
class IDBObjectStore {
  constructor(secret,tx,name){if(secret!==storeState)throw new TypeError('Illegal constructor');storeState.set(this,{tx,name,indexHandles:new Map()});}
  get transaction(){return storeState.get(this).tx;}
  get name(){return storeState.get(this).name;}
  get keyPath(){const v=storeFor(txState.get(this.transaction),this.name).keyPath;return Array.isArray(v)?v.slice():v;}
  get autoIncrement(){return storeFor(txState.get(this.transaction),this.name).auto;}
  get indexNames(){return list(storeFor(txState.get(this.transaction),this.name).indexes.keys());}
  put(value,k){return write(this,value,k,false);}
  add(value,k){return write(this,value,k,true);}
  get(k){return readRequest(this,'get',k);}
  getKey(k){return readRequest(this,'getKey',k);}
  getAll(q,n){return readRequest(this,'getAll',q,n);}
  getAllKeys(q,n){return readRequest(this,'getAllKeys',q,n);}
  count(q){return readRequest(this,'count',q);}
  delete(q){
    const tx=this.transaction,t=txState.get(tx);ensureWrite(t);const r=query(q,true),name=this.name;
    return enqueue(tx,this,()=>{const s=storeFor(t,name);for(const [id,rec] of s.records)if(inRange(rec.k,r))removeRecord(t,s,id);});
  }
  clear(){
    const tx=this.transaction,t=txState.get(tx);ensureWrite(t);const name=this.name;
    return enqueue(tx,this,()=>{const s=storeFor(t,name);for(const id of s.records.keys())removeRecord(t,s,id);});
  }
  createIndex(name,path,options={}){
    const con=storeState.get(this),t=txState.get(con.tx);ensureVersion(t);const s=storeFor(t,con.name);name=asName(name);path=keyPath(path);
    if(s.indexes.has(name))throw fail('ConstraintError');if(s.indexes.size>=MAX_INDEXES)throw fail('QuotaExceededError');
    const i={name,keyPath:path,multiEntry:!!options?.multiEntry,unique:!!options?.unique};
    if(i.multiEntry&&Array.isArray(path))throw fail('InvalidAccessError');
    if(i.unique){const seen=new Set();for(const rec of s.records.values())for(const x of indexKeys(rec.v,i)){const id=token(x);if(seen.has(id))throw fail('ConstraintError','Unique index conflict');seen.add(id);}}
    s.indexes.set(name,i);return this.index(name);
  }
  index(name){
    const con=storeState.get(this),t=txState.get(con.tx);if(t.status==='finished'||t.status==='aborting')throw fail('InvalidStateError');
    name=String(name);if(!storeFor(t,con.name).indexes.has(name))throw fail('NotFoundError');
    if(!con.indexHandles.has(name))con.indexHandles.set(name,new IDBIndex(idxState,this,name));return con.indexHandles.get(name);
  }
  deleteIndex(name){const c=storeState.get(this),t=txState.get(c.tx);ensureVersion(t);name=String(name);if(!storeFor(t,c.name).indexes.delete(name))throw fail('NotFoundError');c.indexHandles.delete(name);}
  openCursor(q,d='next'){return openCursor(this,q,d,false);}
  openKeyCursor(q,d='next'){return openCursor(this,q,d,true);}
}
function write(store,value,supplied,add,forced=null,requestSource=store){
  const con=storeState.get(store),tx=con.tx,t=txState.get(tx);ensureWrite(t);
  const s=storeFor(t,con.name),v=cloneValue(value),size=estimate(v);
  let k=null;
  if(forced){k=forced;if(s.keyPath!==null){const e=extract(v,s.keyPath);if(e===MISSING||cmp(key(e),k)!==0)throw fail('DataError','Cursor update cannot change key');}}
  else if(s.keyPath!==null){
    if(supplied!==undefined)throw fail('DataError','Inline key store does not accept explicit key');
    const e=extract(v,s.keyPath);
    if(e!==MISSING)k=key(e);else if(!s.auto)throw fail('DataError','Value has no key at key path');
    else { // Check injectability without changing the cloned value permanently.
      const temp=cloneValue(v);inject(temp,s.keyPath,1);
    }
  }else if(supplied!==undefined)k=key(supplied);else if(!s.auto)throw fail('DataError','Explicit key required');
  const name=con.name;
  return enqueue(tx,requestSource,()=>{
    const target=storeFor(t,name);let actual=k,next=target.next;
    if(!actual){if(next>Number.MAX_SAFE_INTEGER+1)throw fail('ConstraintError','Key generator exhausted');actual=key(next);next=next>=Number.MAX_SAFE_INTEGER+1?Infinity:next+1;if(target.keyPath!==null)inject(v,target.keyPath,materialize(actual));}
    else if(target.auto&&actual[0]===1&&Number(actual[1])>=next)next=Number(actual[1])>=Number.MAX_SAFE_INTEGER+1?Infinity:Math.floor(Number(actual[1]))+1;
    // Generator changes only after a successful insertion.
    setRecord(t,target,actual,v,estimate(v),add);target.next=next;return materialize(actual);
  },size);
}
function indexInfo(index){const c=idxState.get(index),i=storeFor(txState.get(c.tx),c.name).indexes.get(c.index);if(!i)throw fail('InvalidStateError','Index deleted');return i;}
class IDBIndex {
  constructor(secret,store,name){if(secret!==idxState)throw new TypeError('Illegal constructor');const c=storeState.get(store);idxState.set(this,{store,tx:c.tx,name:c.name,index:name});}
  get objectStore(){return idxState.get(this).store;}
  get name(){return idxState.get(this).index;}
  get keyPath(){const v=indexInfo(this).keyPath;return Array.isArray(v)?v.slice():v;}
  get multiEntry(){return indexInfo(this).multiEntry;}
  get unique(){return indexInfo(this).unique;}
  get(q){return readRequest(this,'get',q);}
  getKey(q){return readRequest(this,'getKey',q);}
  getAll(q,n){return readRequest(this,'getAll',q,n);}
  getAllKeys(q,n){return readRequest(this,'getAllKeys',q,n);}
  count(q){return readRequest(this,'count',q);}
  openCursor(q,d='next'){return openCursor(this,q,d,false);}
  openKeyCursor(q,d='next'){return openCursor(this,q,d,true);}
}
function openCursor(source,q,d,keyOnly){
  const c=storeState.get(source)||idxState.get(source),tx=c.tx,t=txState.get(tx);ensureActive(t);
  d=String(d);if(!['next','nextunique','prev','prevunique'].includes(d))throw new TypeError('Invalid cursor direction');const r=query(q);
  let cursor=null;const req=enqueue(tx,source,()=>{cursor=keyOnly?new IDBCursor(cursorState,source,req,r,d,true):new IDBCursorWithValue(cursorState,source,req,r,d,false);return moveCursor(cursor,1,null);});return req;
}
function cursorRows(c){const con=storeState.get(c.source)||idxState.get(c.source),t=txState.get(con.tx),s=storeFor(t,con.name),i=idxState.has(c.source)?s.indexes.get(con.index):null;if(idxState.has(c.source)&&!i)throw fail('InvalidStateError','Index deleted');return rows(s,c.range,i,c.direction);}
function moveCursor(cursor,n,target){
  const c=cursorState.get(cursor),prev=c.direction.startsWith('prev'),unique=c.direction.endsWith('unique'),sign=prev?-1:1;
  let a=cursorRows(c);if(c.last)a=a.filter(x=>{const k=cmp(x.k,c.last.k);return k*sign>0||(!unique&&!k&&cmp(x.pk,c.last.pk)*sign>0);});
  if(target)a=a.filter(x=>cmp(x.k,target)*sign>=0);
  const row=a[n-1];if(!row){c.current=null;c.currentValue=undefined;return null;}
  c.last={k:row.k,pk:row.pk};c.current=row;c.currentValue=c.keyOnly?undefined:cloneValue(row.v);return cursor;
}
class IDBCursor {
  constructor(secret,source,req,range,direction,keyOnly){if(secret!==cursorState)throw new TypeError('Illegal constructor');cursorState.set(this,{source,req,range,direction,keyOnly,current:null,last:null});}
  get source(){return cursorState.get(this).source;}
  get direction(){return cursorState.get(this).direction;}
  get key(){const r=cursorState.get(this).current;return r?materialize(r.k):undefined;}
  get primaryKey(){const r=cursorState.get(this).current;return r?materialize(r.pk):undefined;}
  get request(){return cursorState.get(this).req;}
  continue(k){const c=cursorState.get(this);let target=k===undefined?null:key(k);if(target&&c.current&&cmp(target,c.current.k)*(c.direction.startsWith('prev')?-1:1)<=0)throw fail('DataError','Cursor must advance');this._advance(1,target);}
  advance(n){n=Number(n);if(!Number.isInteger(n)||n<=0||n>0xffffffff)throw new TypeError('Invalid count');this._advance(n,null);}
  _advance(n,target){const c=cursorState.get(this),t=txState.get(c.req.transaction);ensureActive(t);if(!c.current)throw fail('InvalidStateError','Cursor has no position');enqueue(c.req.transaction,c.source,()=>moveCursor(this,n,target),0,c.req);c.current=null;c.currentValue=undefined;}
  continuePrimaryKey(){throw fail('NotSupportedError','continuePrimaryKey is not implemented');}
  update(value){const c=cursorState.get(this);if(!c.current||c.keyOnly)throw fail('InvalidStateError');return write(idxState.has(c.source)?c.source.objectStore:c.source,value,undefined,false,c.current.pk,this);}
  delete(){const c=cursorState.get(this);if(!c.current||c.keyOnly)throw fail('InvalidStateError');const store=idxState.has(c.source)?c.source.objectStore:c.source,t=txState.get(store.transaction),pk=c.current.pk;ensureWrite(t);return enqueue(store.transaction,this,()=>removeRecord(t,storeFor(t,store.name),token(pk)));}
}
class IDBCursorWithValue extends IDBCursor {get value(){return cursorState.get(this).currentValue;}}
class IDBDatabase extends EventTarget {
  constructor(secret,d,v){if(secret!==dbState)throw new TypeError('Illegal constructor');super();dbState.set(this,{d,version:v,pending:0,closing:false,closed:false,upgrade:null});d.connections.add(this);connectionCount++;}
  get name(){return dbState.get(this).d.name;}
  get version(){return dbState.get(this).version;}
  get objectStoreNames(){const c=dbState.get(this);return list((c.upgrade?.working||c.d.stores).keys());}
  close(){const c=dbState.get(this);c.closing=true;maybeClose(this);}
  transaction(names,mode='readonly',options={}){
    const c=dbState.get(this);if(c.closing||c.closed||c.upgrade)throw fail('InvalidStateError','Connection unavailable');
    mode=String(mode);if(mode!=='readonly'&&mode!=='readwrite')throw new TypeError('Unsupported transaction mode');
    if(options?.durability&&options.durability!=='default')throw fail('NotSupportedError','Guest storage does not guarantee OS durability');
    const scope=typeof names==='string'?[names]:Array.from(names,String);if(!scope.length)throw fail('InvalidAccessError');if(scope.some(n=>!c.d.stores.has(n)))throw fail('NotFoundError');
    if(txQueue.length>=MAX_QUEUED)throw fail('QuotaExceededError');
    const tx=new IDBTransaction(txState,this,[...new Set(scope)],mode);txQueue.push(txState.get(tx));return tx;
  }
  createObjectStore(name,options={}){
    const c=dbState.get(this),t=c.upgrade;ensureVersion(t);name=asName(name);
    const p=options?.keyPath==null?null:keyPath(options.keyPath),auto=!!options?.autoIncrement;
    if(auto&&(p===''||Array.isArray(p)))throw fail('InvalidAccessError');
    if(t.working.has(name))throw fail('ConstraintError');if(t.working.size>=MAX_STORES)throw fail('QuotaExceededError');
    t.working.set(name,{name,keyPath:p,auto,next:1,records:new Map(),indexes:new Map()});return wrapStore(t.self,name);
  }
  deleteObjectStore(name){
    const c=dbState.get(this),t=c.upgrade;ensureVersion(t);name=String(name);const s=t.working.get(name);if(!s)throw fail('NotFoundError');
    for(const id of s.records.keys())removeRecord(t,s,id);t.working.delete(name);t.handles.delete(name);
  }
}
handlers(IDBDatabase.prototype,['abort','close','error','versionchange']);
function maybeClose(db){const c=dbState.get(db);if(c.closing&&!c.pending&&!c.closed){c.closed=true;c.d.connections.delete(db);connectionCount--;}}
function abortTx(t,error){if(t.status==='finished'||t.status==='aborting')return;t.status='aborting';t.accept=false;t.error=error;}
function startTx(t){active=t;t.status='running';t.working=new Map(t.d.stores);for(const name of storeNames(t)){const s=t.working.get(name);if(s)t.working.set(name,copyStore(s));}t.bytes=t.d.bytes;t.count=t.d.count;}
function removeFactory(f){const i=factoryQueue.indexOf(f);if(i>=0)factoryQueue.splice(i,1);}
function endTx(t,ok){
  t.status='finished';t.accept=false;
  if(ok&&t.mode!=='readonly'){committedBytes+=t.bytes-t.d.bytes;committedRecords+=t.count-t.d.count;t.d.bytes=t.bytes;t.d.count=t.count;t.d.stores=t.working;if(t.upgrade)t.d.version=t.upgrade.version;}
  t.working=null;active=null;t.d.pending--;const c=dbState.get(t.db);c.pending--;c.upgrade=null;
  // Completion/abort notification precedes the open request's final event.
  try{emit(t.self,ok?'complete':'abort',ok?{}:{bubbles:true});}catch(_){}
  if(t.upgrade){const f=t.upgrade;reqState.get(f.r).tx=null;
    if(!ok){c.closing=true;c.version=t.d.version;maybeClose(t.db);if(!t.d.version&&!t.d.pending)dropDB(t.d);try{finishReq(f.r,undefined,fail('AbortError','Upgrade aborted'));}catch(_){}}
    else {try{finishReq(f.r,t.db);}catch(_){}}
    removeFactory(f);
  }
  maybeClose(t.db);
}
function pumpTx(t){
  if(t.status==='aborting'){
    if(t.jobs.length){const j=t.jobs.shift();unqueue(j);try{finishReq(j.r,undefined,fail('AbortError'));}catch(_){}return 1;}
    endTx(t,false);return 1;
  }
  if(t.jobs.length){
    const j=t.jobs.shift();unqueue(j);let value,error=null;try{value=j.op();}catch(e){error=e instanceof Error?e:fail('UnknownError',String(e));}
    t.accept=!t.commit;
    try{const unhandled=finishReq(j.r,value,error);if(error&&unhandled)abortTx(t,error);}catch(e){abortTx(t,fail('AbortError','Unhandled request listener exception'));}
    return 1;
  }
  endTx(t,true);return 1;
}
function factoryTask(f){
  let d=dbRecord(f.origin,f.name),old=d?.version||0;
  if(d?.pending)return 0;
  if(f.kind==='databases'){return 0;}
  if(f.kind==='open'&&f.version!==undefined&&f.version<old){removeFactory(f);try{finishReq(f.r,undefined,fail('VersionError'));}catch(_){}return 1;}
  const version=f.kind==='delete'?null:(f.version??(old||1)),needsChange=f.kind==='delete'||version!==old;
  if(needsChange&&d?.connections.size){
    if(!f.notified){f.notified=true;for(const db of [...d.connections])try{emit(db,'versionchange',{oldVersion:old,newVersion:version});}catch(_){}if(d.connections.size&&!f.blocked){f.blocked=true;try{emit(f.r,'blocked',{oldVersion:old,newVersion:version});}catch(_){}}return 1;}
    if(d.connections.size)return 0;
  }
  if(f.kind==='delete'){dropDB(d);removeFactory(f);try{finishReq(f.r,undefined,null,{oldVersion:old,newVersion:null});}catch(_){}return 1;}
  if(connectionCount>=MAX_CONNECTIONS){removeFactory(f);try{finishReq(f.r,undefined,fail('QuotaExceededError','Open connection limit'));}catch(_){}return 1;}
  if(!d){try{d=dbRecord(f.origin,f.name,true);}catch(e){removeFactory(f);try{finishReq(f.r,undefined,e);}catch(_){}return 1;}}
  const db=new IDBDatabase(dbState,d,version);
  if(needsChange){
    const tx=new IDBTransaction(txState,db,[],'versionchange',f),t=txState.get(tx);dbState.get(db).upgrade=t;
    const r=reqState.get(f.r);r.tx=tx;r.result=db;r.expose=true;startTx(t);t.accept=true;
    try{emit(f.r,'upgradeneeded',{oldVersion:old,newVersion:version});}catch(e){abortTx(t,fail('AbortError','Unhandled upgrade listener exception'));}
  }else{removeFactory(f);try{finishReq(f.r,db);}catch(_){}}
  return 1;
}
function pump(){
  if(pumping)return 0;pumping=true;
  try{
    // A previously dispatched request's JS microtask checkpoint has elapsed.
    if(active){active.accept=false;return pumpTx(active);}
    if(txQueue.length){const t=txQueue.shift();active=t;if(t.status!=='aborting'){startTx(t);return pumpTx(t);}return pumpTx(t);}
    const seen=new Set();
    for(const f of [...factoryQueue]){
      const id=f.origin+'\u0000'+f.name;if(seen.has(id))continue;seen.add(id);
      const fired=factoryTask(f);if(fired)return fired;
    }
    return 0;
  }finally{pumping=false;}
}
class IDBFactory {
  constructor(secret){if(secret!==origins)throw new TypeError('Illegal constructor');}
  cmp(a,b){return cmp(key(a),key(b));}
  open(name,version){
    if(arguments.length===0)throw new TypeError('Database name required');
    name=asName(name);if(version!==undefined){version=Number(version);if(!Number.isSafeInteger(version)||version<=0)throw new TypeError('Invalid database version');}
    if(factoryQueue.length>=MAX_QUEUED)throw fail('QuotaExceededError');
    const r=new IDBOpenDBRequest(reqState);factoryQueue.push({r,origin:origin(),name,version,kind:'open'});return r;
  }
  deleteDatabase(name){if(arguments.length===0)throw new TypeError('Database name required');if(factoryQueue.length>=MAX_QUEUED)throw fail('QuotaExceededError');
    const r=new IDBOpenDBRequest(reqState);factoryQueue.push({r,origin:origin(),name:asName(name),kind:'delete'});return r;}
  databases(){const o=origin();return Promise.resolve().then(()=>Array.from(registry(o)?.values()||[]).filter(d=>d.version).map(d=>({name:d.name,version:d.version})));}
}
Object.assign(globalThis,{IDBFactory,IDBOpenDBRequest,IDBRequest,IDBVersionChangeEvent,IDBDatabase,IDBTransaction,IDBObjectStore,IDBIndex,IDBKeyRange,IDBCursor,IDBCursorWithValue});
Object.defineProperty(globalThis,'indexedDB',{value:new IDBFactory(origins),writable:false,configurable:true,enumerable:true});
const tick=globalThis.__stasisRunTimers;
function beforeTimerTasks(){
  // Do not extend a previous request's active window into unrelated timers.
  if(active)active.accept=false;
}
Object.defineProperty(globalThis,'__stasisBeforeTimerTasks',{value:beforeTimerTasks});
globalThis.__stasisRunTimers=function(turn){
  beforeTimerTasks();
  return tick(turn)+pump();
};
})();
