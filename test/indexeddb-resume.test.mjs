import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine,restoreEngine} from '../src/index.js';

const base='https://database.example/app/';
const clock=()=>0;
async function tab(){const e=await createEngine({clock,pool:false});e.runScripts([],base);return e;}
function tick(e,n=1){for(let i=0;i<n;i++)e.tick();}
function setup(e){
 e.eval(`{globalThis.events=[];globalThis.opened=indexedDB.open('db',1);
 opened.onupgradeneeded=()=>opened.result.createObjectStore('records');
 opened.onsuccess=()=>{globalThis.db=opened.result;events.push('opened')};}`);
 tick(e,2);assert.deepEqual(e.eval('events'),['opened']);
}
test('idb-keyval-style Promise chains and pending upgrade continue in a fresh process',async()=>{
 const e=await tab(),dir=mkdtempSync(join(tmpdir(),'stasis-idb-'));
 try{
  e.eval(`{
    globalThis.events=[];
    const asPromise=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
    function createStore(dbName,storeName){
      const request=indexedDB.open(dbName);
      request.onupgradeneeded=()=>request.result.createObjectStore(storeName);
      const dbp=asPromise(request);
      return (mode,cb)=>dbp.then(db=>cb(db.transaction(storeName,mode).objectStore(storeName)));
    }
    const useStore=createStore('keyval-store','keyval');
    globalThis.readKey=key=>useStore('readonly',store=>asPromise(store.get(key)));
    globalThis.writeKey=(key,value)=>useStore('readwrite',store=>{store.put(value,key);return new Promise((resolve,reject)=>{store.transaction.oncomplete=resolve;store.transaction.onabort=store.transaction.onerror=()=>reject(store.transaction.error)});});
    const graph={value:7,binary:new Uint8Array([1,2,3]),m:new Map([['a',9]])};graph.self=graph;
    writeKey('library',graph).then(()=>{events.push('stored');return readKey('library')}).then(v=>events.push([v.value,...v.binary,v.m.get('a'),v.self===v]));
    }`);
  assert.deepEqual(e.eval('events'),[]);
  const file=join(dir,'before.bin');writeFileSync(file,e.snapshotFull());e.dispose();
  const code=`
    import {restoreEngine} from './src/index.js';
    import {readFileSync} from 'node:fs';
    import assert from 'node:assert/strict';
    const e=await restoreEngine(readFileSync(process.argv[1]),{clock:()=>0,pool:false});
    for(let i=0;i<12;i++)e.tick();
    assert.deepEqual(e.eval('events'),['stored',[7,1,2,3,9,true]]);
    e.eval("writeKey('next',42).then(()=>readKey('next')).then(v=>events.push(v))");
    for(let i=0;i<8;i++)e.tick();
    assert.equal(e.eval('events.at(-1)'),42);
    e.dispose();
    console.log('fresh process restored pending open, queued transaction, and promise continuations');
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',code,file],{cwd:process.cwd(),encoding:'utf8',timeout:30000});
  assert.equal(result.status,0,result.stderr||result.error?.message);assert.match(result.stdout,/fresh process restored/);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('staged transaction rollback, queued isolation, abort and error cancellation across snapshots',async()=>{
 const e=await tab();
 try{
  setup(e);
  e.eval(`{globalThis.seed=db.transaction('records','readwrite');seed.objectStore('records').put('original','key');}`);tick(e,3);
  e.eval(`{
    globalThis.tx=db.transaction('records','readwrite');globalThis.store=tx.objectStore('records');
    globalThis.first=store.put('changed','key');first.onsuccess=()=>events.push('staged');
    globalThis.bad=store.add('duplicate','key');bad.onerror=ev=>events.push(ev.target.error.name);
    tx.onabort=()=>events.push('aborted:'+tx.error.name);
    let r=db.transaction('records').objectStore('records').get('key');r.onsuccess=()=>events.push(r.result);
  }`);
  tick(e,1);assert.deepEqual(e.eval('events'),['opened','staged']);
  const snap=e.snapshotFull();e.dispose();const r=await restoreEngine(snap,{clock,pool:false});
  try{
   assert.equal(r.eval('bad.readyState'),'pending');
   assert.equal(r.eval("(()=>{try{return bad.result}catch(e){return e.name}})()"),'InvalidStateError');
   tick(r,6);assert.deepEqual(r.eval('events'),['opened','staged','ConstraintError','aborted:ConstraintError','original']);
   r.eval(`{
     let t=db.transaction('records','readwrite'),s=t.objectStore('records');
     let err=s.add(9,'key');err.onerror=e=>{e.preventDefault();events.push('prevented')};
     s.put('committed','key');t.oncomplete=()=>events.push('committed');
   }`);tick(r,4);assert.deepEqual(r.eval('events.slice(-2)'),['prevented','committed']);
   r.eval(`{let t=db.transaction('records'),s=t.objectStore('records'),r=s.get('key');r.onsuccess=()=>events.push(r.result);try{s.put(3,'x')}catch(e){events.push(e.name)}}`);
   tick(r,3);assert.deepEqual(r.eval('events.slice(-2)'),['ReadOnlyError','committed']);
   r.eval(`{let t=db.transaction('records','readwrite'),s=t.objectStore('records');s.put('discard','key');t.abort();t.onabort=()=>events.push('explicit')}`);
   tick(r,3);assert.equal(r.eval('events.at(-1)'),'explicit');
  }finally{r.dispose();}
 }finally{e.dispose();}
});

test('blocked version upgrades, aborted schema changes and database deletion survive restore',async()=>{
 const e=await tab();try{
  setup(e);
  e.eval(`{db.onversionchange=e=>events.push(['versionchange',e.oldVersion,e.newVersion]);
  globalThis.up=indexedDB.open('db',2);up.onblocked=e=>events.push(['blocked',e.oldVersion,e.newVersion]);
  up.onupgradeneeded=e=>{events.push(['upgrade',e.oldVersion,e.newVersion]);up.result.createObjectStore('second');};
  up.onsuccess=()=>{globalThis.newDB=up.result;events.push(['version',newDB.version,...newDB.objectStoreNames])};}`);
  tick(e,2);assert.deepEqual(e.eval('events.slice(-2)'),[['versionchange',1,2],['blocked',1,2]]);
  const snap=e.snapshotFull();e.dispose();const r=await restoreEngine(snap,{clock,pool:false});
  try{
   r.eval('db.close()');tick(r,4);assert.deepEqual(r.eval('events.slice(-2)'),[['upgrade',1,2],['version',2,'records','second']]);
   r.eval(`{newDB.close();let o=indexedDB.open('db',3);o.onupgradeneeded=()=>{o.result.deleteObjectStore('records');o.transaction.abort()};o.onerror=()=>events.push(o.error.name)}`);
   tick(r,5);assert.equal(r.eval('events.at(-1)'),'AbortError');
   r.eval(`{let o=indexedDB.open('db');o.onsuccess=()=>{globalThis.lastDB=o.result;events.push([lastDB.version,...lastDB.objectStoreNames])}}`);
   tick(r,3);assert.deepEqual(r.eval('events.at(-1)'),[2,'records','second']);
   r.eval(`{let d=indexedDB.deleteDatabase('db');d.onblocked=()=>events.push('delete-blocked');d.onsuccess=()=>events.push('deleted')}`);tick(r,2);assert.equal(r.eval('events.at(-1)'),'delete-blocked');
   r.eval('lastDB.close()');tick(r,2);assert.equal(r.eval('events.at(-1)'),'deleted');
   r.eval("indexedDB.databases().then(a=>events.push(a))");assert.deepEqual(r.eval('events.at(-1)'),[]);
  }finally{r.dispose();}
 }finally{e.dispose();}
});

test('key ordering, auto-increment, unique/multiEntry indexes, real cursor update and delete',async()=>{
 const e=await tab();try{
  e.eval(`{
    globalThis.events=[];let o=indexedDB.open('catalog',1);
    o.onupgradeneeded=()=>{
      const s=o.result.createObjectStore('items',{keyPath:'meta.id',autoIncrement:true});
      s.createIndex('name','name',{unique:true});s.createIndex('tags','tags',{multiEntry:true});
      s.add({name:'one',tags:['x','y','x']});s.add({meta:{id:5},name:'five',tags:['x']});s.add({name:'six',tags:['z']});
    };
    o.onsuccess=()=>globalThis.db=o.result;
    }`);tick(e,8);
  e.eval(`{
    let t=db.transaction('items','readonly'),s=t.objectStore('items'),q=s.getAllKeys(IDBKeyRange.bound(1,6));
    q.onsuccess=()=>events.push(q.result);
    let r=s.index('tags').getAllKeys('x');r.onsuccess=()=>events.push(r.result);
    }`);tick(e,4);assert.deepEqual(e.eval('events'),[[1,5,6],[1,5]]);
  e.eval(`{
    let t=db.transaction('items','readwrite'),s=t.objectStore('items');
    let duplicate=s.add({name:'five',tags:[]});duplicate.onerror=e=>{e.preventDefault();events.push(duplicate.error.name)};
    let r=s.index('name').openCursor(null,'next');
    r.onsuccess=()=>{const c=r.result;if(!c)return;events.push([c.key,c.primaryKey]);if(c.key==='five'){c.value.updated=true;const u=c.update(c.value);u.onsuccess=()=>events.push(u.source===c);}if(c.key==='one')c.delete();c.continue()};
    t.oncomplete=()=>events.push('done');
    }`);tick(e,16);
  assert.deepEqual(e.eval('events.slice(2)'),['ConstraintError',['five',5],true,['one',1],['six',6],'done']);
  e.eval(`{let t=db.transaction('items','readwrite'),s=t.objectStore('items');let a=s.add({name:'seven',tags:[]});a.onsuccess=()=>events.push(a.result);let g=s.getAll();g.onsuccess=()=>events.push(g.result.map(x=>[x.meta.id,x.name,!!x.updated]));}`);tick(e,5);
  assert.deepEqual(e.eval('events.slice(-2)'),[7,[[5,'five',true],[6,'six',false],[7,'seven',false]]]);
  assert.deepEqual(e.eval(`[indexedDB.cmp(-Infinity,3),indexedDB.cmp(5,new Date(0)),indexedDB.cmp('z',new Uint8Array([1])),indexedDB.cmp([1],[1,0]),IDBKeyRange.bound([1],[2],false,true).includes([1,9])]`),[-1,-1,-1,-1,true]);
  assert.equal(e.eval("(()=>{try{indexedDB.cmp(NaN,0)}catch(e){return e.name}})()"),'DataError');
 }finally{e.dispose();}
});

test('structured clone copies bytes and cyclic graphs; readonly scope and origin separation',async()=>{
 const e=await tab();try{
  setup(e);
  e.eval(`{
    let val={bytes:new Uint8Array([8,9]),nested:{a:1}};val.self=val;
    let t=db.transaction('records','readwrite'),s=t.objectStore('records');s.put(val,'v');
    val.bytes[0]=0;val.nested.a=0;
    try{s.put(()=>123,'bad')}catch(e){events.push(e.name)}
    }`);tick(e,4);assert.equal(e.eval('events.at(-1)'),'DataCloneError');
  e.eval(`{let t=db.transaction('records'),s=t.objectStore('records'),a=s.get('v'),b=s.get('v');
  a.onsuccess=()=>{let v=a.result;events.push([v.bytes[0],v.nested.a,v===v.self]);v.bytes[0]=22;};b.onsuccess=()=>events.push(b.result.bytes[0]);}`);tick(e,4);
  assert.deepEqual(e.eval('events.slice(-2)'),[[8,1,true],8]);
  e.runScripts([],'https://separate.example/');
  e.eval("indexedDB.databases().then(a=>events.push(a))");
  assert.deepEqual(e.eval('events.at(-1)'),[]);
  e.runScripts([],base);
  e.eval("indexedDB.databases().then(a=>events.push(a))");
  assert.deepEqual(e.eval('events.at(-1)'),[{name:'db',version:1}]);
 }finally{e.dispose();}
});
