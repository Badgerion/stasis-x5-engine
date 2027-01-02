import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine, restoreEngine, moduleResolverHostEntry, classicWorkerImportHostEntry, NetworkPolicy, createPool, createBaseImage } from '../src/index.js';

const base='https://worker.example/app/';
async function tab(options={}) {
  const e=await createEngine(options);
  e.runScripts([],base);
  return e;
}
function register(e, sources) {
  e.registerModules(Object.fromEntries(Object.entries(sources).map(([k,v])=>[new URL(k,base).href,v])),base);
}
function tick(e,n=1){for(let i=0;i<n;i++)e.tick();}
const diagnostics=e=>e.eval("globalThis.events");

test('dedicated worker is an isolated realm, not main-document eval',async()=>{
  const e=await tab({host:{secretHost:()=>99},clock:()=>0});
  try{
    register(e,{'worker.js':`
      let count=0;
      postMessage({type:typeof document,window:typeof window,host:typeof secretHost,parent:typeof mainSecret,
        self:self===globalThis,name,href:location.href});
      onmessage=e=>{count++;postMessage([count,e.data,typeof mainSecret]);};
    `});
    e.eval("globalThis.events=[];globalThis.mainSecret=42;globalThis.count='main'; globalThis.worker=new Worker('worker.js',{name:'fixture'});worker.onmessage=e=>events.push(e.data);worker.postMessage('one');worker.postMessage('two')");
    assert.deepEqual(diagnostics(e),[],'constructor must not evaluate worker source synchronously');
    tick(e,4);
    assert.deepEqual(diagnostics(e),[
      {type:'undefined',window:'undefined',host:'undefined',parent:'undefined',self:true,name:'fixture',href:base+'worker.js'},
      [1,'one','undefined'],[2,'two','undefined']
    ]);
    assert.equal(e.eval('count'),'main');
    assert.equal(e.eval("typeof self.onmessage"),'undefined');
    assert.equal(e.eval('worker instanceof EventTarget'),true);
  }finally{e.dispose();}
});

test('structured clone preserves graph identity, sparse keys and binary ownership across workers',async()=>{
  const e=await tab({clock:()=>0});
  try {
    register(e,{'clone.js':`
      onmessage=({data:x})=>{
        const before=x.bytes[0];x.bytes[0]=42;
        postMessage({before,cycle:x===x.self,aliases:x.bytes.buffer===x.buf&&x.dv.buffer===x.buf,
          dataView:x.dv.getUint8(0),typed:x.bytes instanceof Uint8Array,workerPrototype:Object.getPrototypeOf(x)===Object.prototype,
          sparse:!(0 in x.sparse)&&x.sparse[1]===x&&x.sparse.length===3&&x.sparse.extra===2,
          backref:x.map.get(x)===x.set&&x.set.has(x),date:x.date.getTime(),regexp:x.re.source,regexpIndex:x.re.lastIndex,
          big:x.big===12345678901234567890n,nan:Number.isNaN(x.nan),minusZero:Object.is(x.neg,-0)});
        postMessage(x.buf,[x.buf]);postMessage(x.buf.byteLength);
      };
    `});
    e.eval(`globalThis.events=[];globalThis.worker=new Worker('clone.js');worker.onmessage=e=>events.push(e.data);
      globalThis.buf=new ArrayBuffer(4);globalThis.view=new Uint8Array(buf);view[0]=7;
      const x={buf,bytes:view,dv:new DataView(buf),sparse:new Array(3),map:new Map(),set:new Set(),date:new Date(123),
        re:/hello/gi,big:12345678901234567890n,nan:NaN,neg:-0};
      x.self=x;x.sparse[1]=x;x.sparse.extra=2;x.map.set(x,x.set);x.set.add(x);x.re.lastIndex=5;
      worker.postMessage(x,[buf]);`);
    assert.deepEqual(e.eval('[buf.byteLength,view.byteLength]'),[0,0],'successful transfer detaches sender and every view');
    let snap=e.snapshotFull();e.dispose();const r=await restoreEngine(snap,{clock:()=>0});
    try {
      tick(r,6);
      assert.deepEqual(r.eval('events[0]'),{before:7,cycle:true,aliases:true,dataView:42,typed:true,workerPrototype:true,sparse:true,backref:true,date:123,regexp:'hello',regexpIndex:0,big:true,nan:true,minusZero:true});
      assert.deepEqual(r.eval('[events[1] instanceof ArrayBuffer,...new Uint8Array(events[1]),events[2]]'),[true,42,0,0,0,0]);
      assert.equal(r.eval("(function(){const a=[];a[2]=a;a.extra=3;const b=structuredClone(a);return b!==a&&b[2]===b&&!(0 in b)&&b.extra===3})()"),true);
      assert.equal(r.eval("(function(){const b=new ArrayBuffer(1);try{worker.postMessage({bad:()=>{}},[b]);}catch(e){return e.name==='DataCloneError'&&b.byteLength===1}})()"),true,
        'invalid payload does not detach transfer');
      assert.equal(r.eval("(function(){const b=new ArrayBuffer(1);try{worker.postMessage(b,[b,b]);}catch(e){return e.name==='DataCloneError'&&b.byteLength===1}})()"),true);
      assert.equal(r.eval("(function(){try{worker.postMessage(new Proxy({},{}));}catch(e){return e.name==='DataCloneError'}})()"),true);
      assert.equal(r.eval("(function(){const b=new ArrayBuffer(0);const c=structuredClone(b,{transfer:[b]});try{new Uint8Array(b);return false}catch(e){return c.byteLength===0}})()"),true);
    }finally{r.dispose();}
  }finally{e.dispose();}
});

test('module worker resolves real dependency URLs and classic importScripts stays isolated',async()=>{
  const hits=[];
  const host=moduleResolverHostEntry(url=>{
    hits.push(url);
    return ({
      [base+'entry.js']:"import {n} from './dep.js';let total=n; onmessage=e=>{total+=e.data;postMessage([total,import.meta.url]);};",
      [base+'dep.js']:"export const n=7;",
      [base+'classic.js']:"importScripts('./legacy.js'); onmessage=()=>postMessage([helper(),typeof document]);",
      [base+'legacy.js']:"function helper(){return 19;}",
      [base+'wrong.js']:"import('https://other.example/escape.js').catch(e=>postMessage('blocked'));"
    })[url]??null;
  });
  const e=await tab({host,clock:()=>0});
  try {
    e.eval("globalThis.events=[];globalThis.worker=new Worker(new URL('entry.js',location.href),{type:'module'});worker.addEventListener('message',e=>events.push(e.data));worker.postMessage(3)");
    tick(e,5);
    assert.deepEqual(diagnostics(e),[[10,base+'entry.js']]);
    e.eval("globalThis.legacy=new Worker('classic.js');legacy.onmessage=e=>events.push(e.data);legacy.postMessage(null)");
    tick(e,3);
    assert.deepEqual(diagnostics(e),[[10,base+'entry.js'],[19,'undefined']]);
    e.eval("globalThis.wrong=new Worker('wrong.js');wrong.onmessage=e=>events.push(e.data)");
    tick(e,3);
    assert.equal(e.eval('events.at(-1)'),'blocked');
    assert.equal(hits.includes('https://other.example/escape.js'),false,'cross-origin import must not reach resolver');
    assert.equal(e.eval("typeof helper"),'undefined');
    assert.throws(()=>e.eval("new Worker('https://other.example/escape.js')"),/Cross-origin worker resource denied/);
  }finally{e.dispose();}
});

test('worker queues, closures, timers and listeners resume in a fresh OS process',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'stasis-worker-'));
  const path=join(dir,'checkpoint.bin');
  const e=await tab({clock:()=>100});
  try {
    register(e,{'worker.js':`
      let counter=40;postMessage('first');postMessage('queued outbound');
      onmessage=({data})=>{const n=++counter;setTimeout(()=>postMessage([n,data]),25);};
    `});
    e.eval("globalThis.events=[];globalThis.w=new Worker('./worker.js');w.onmessage=e=>events.push(e.data);w.postMessage('timer 1')");
    tick(e); // boot, first outbound delivered; second still in queue
    assert.deepEqual(diagnostics(e),['first']);
    tick(e); // first inbound consumed, timer pending; second outbound delivered
    e.eval("w.postMessage('queued inbound');w.postMessage('third')");
    assert.deepEqual(diagnostics(e),['first','queued outbound']);
    writeFileSync(path,e.snapshotFull());e.dispose();
    const script=`
      import {restoreEngine} from './src/index.js';
      import {readFileSync} from 'node:fs';
      import assert from 'node:assert/strict';
      let time=100;const e=await restoreEngine(readFileSync(process.argv[1]),{clock:()=>time});
      for(let n=0;n<4;n++)e.tick();
      assert.deepEqual(e.eval('events'),['first','queued outbound']);
      time=130;for(let n=0;n<8;n++)e.tick();
      e.eval("w.postMessage('after')");for(let n=0;n<3;n++)e.tick();
      time=160;for(let n=0;n<4;n++)e.tick();
      console.log(JSON.stringify({pid:process.pid,results:e.eval('events')}));e.dispose();
    `;
    const child=spawnSync(process.execPath,['--input-type=module','-e',script,path],{encoding:'utf8',timeout:20000});
    assert.equal(child.status,0,child.stderr||String(child.error));
    const result=JSON.parse(child.stdout.trim());assert.notEqual(result.pid,process.pid);
    assert.deepEqual(result.results,['first','queued outbound',[41,'timer 1'],[42,'queued inbound'],[43,'third'],[44,'after']]);
  }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('worker close/terminate discard pending work and propagate errors without exposing main host',async()=>{
  const hits=[];
  const host=moduleResolverHostEntry(url=>{
    hits.push(url);
    return ({
      [base+'close.js']:"onmessage=()=>{postMessage('before close');Promise.resolve().then(()=>import('./late.js'));close();setTimeout(()=>postMessage('late'),0);}",
      [base+'late.js']:"postMessage('late module');",
      [base+'error.js']:"throw new Error('worker boot failure')",
      [base+'unsupported.js']:"onmessage=async()=>{try{await fetch('/should-not-call')}catch(e){postMessage(e.name)};try{new Worker('x.js')}catch(e){postMessage(e.name)}}"
    })[url]??null;
  });
  const e=await tab({host,clock:()=>0});
  try{
    e.eval("globalThis.events=[];globalThis.w=new Worker('close.js');w.onmessage=e=>events.push(e.data);w.postMessage(0)");
    tick(e,6);
    assert.deepEqual(diagnostics(e),['before close']);
    assert.equal(hits.includes(base+'late.js'),false,'termination prevents subsequent native promise job/import');
    e.eval("globalThis.closedBeforeStart=new Worker('error.js');closedBeforeStart.onerror=e=>events.push(e.message);closedBeforeStart.terminate()");
    tick(e,2);assert.deepEqual(diagnostics(e),['before close']);
    e.eval("globalThis.bad=new Worker('error.js');bad.onerror=e=>events.push(e.message)");
    tick(e,2);assert.match(e.eval('events.at(-1)'),/worker boot failure/);
    e.eval("globalThis.noio=new Worker('unsupported.js');noio.onmessage=e=>events.push(e.data);noio.postMessage(1)");
    tick(e,5);
    assert.deepEqual(e.eval('events.slice(-2)'),['NotSupportedError','NotSupportedError']);
    assert.equal(hits.includes(base+'should-not-call'),false);
    assert.deepEqual(e.eval('__stasisTakeUnhandledRejections().rejections'),[]);
  }finally{e.dispose();}
});

test('worker state is isolated when a pooled runtime is restored for another tenant',async()=>{
  const pool=createPool({size:1}),baseImage=await createBaseImage({clock:()=>0});
  const one=await pool.fork({base:baseImage,clock:()=>0});
  try{
    one.runScripts([],base);
    register(one,{'worker.js':"let total=1;onmessage=e=>postMessage(total+=e.data);"});
    one.eval("globalThis.events=[];globalThis.w=new Worker('./worker.js');w.onmessage=e=>events.push(e.data);w.postMessage(9)");
    tick(one,2);assert.deepEqual(diagnostics(one),[10]);
    const frozen=one.snapshotFull();one.dispose();
    const clean=await pool.fork({base:baseImage,clock:()=>0});
    assert.equal(clean.eval('typeof w'),'undefined'); assert.equal(clean.tick(),0); clean.dispose();
    const restored=await restoreEngine(frozen,{pool,clock:()=>0});
    restored.eval('w.postMessage(20)');tick(restored,2);
    assert.deepEqual(diagnostics(restored),[10,30]);restored.dispose();
  }finally{one.dispose();pool.dispose();}
});

test('dedicated WorkerGlobalScope has realm-local identity and EventTarget semantics across restore',async()=>{
 let e=await tab({pool:false});
 try{
  register(e,{'scope.js':`let count=0;const isIllegal=ctor=>{try{new ctor();return false}catch(e){return e instanceof TypeError}};
   EventTarget.prototype.addEventListener.call(self,'probe',e=>{if(e.target===self&&e.currentTarget===self)count++});
   onmessage=()=>{EventTarget.prototype.dispatchEvent.call(self,new Event('probe'));postMessage({
    worker:self instanceof WorkerGlobalScope, dedicated:self instanceof DedicatedWorkerGlobalScope,
    eventTarget:self instanceof EventTarget,tag:Object.prototype.toString.call(self),
    constructors:[isIllegal(WorkerGlobalScope),isIllegal(DedicatedWorkerGlobalScope)],
    privileges:[typeof window,typeof document,typeof parent,typeof __stasisNativeLayout],count
   })};`});
  assert.equal(e.eval('typeof WorkerGlobalScope'),'undefined');
  e.eval("globalThis.scopeMessages=[];globalThis.scopeWorker=new Worker('scope.js');scopeWorker.onmessage=e=>scopeMessages.push(e.data);scopeWorker.postMessage(null)");
  for(let i=0;i<8;i++)e.tick();
  const expected={worker:true,dedicated:true,eventTarget:true,tag:'[object DedicatedWorkerGlobalScope]',constructors:[true,true],privileges:['undefined','undefined','undefined','undefined'],count:1};
  assert.deepEqual(e.eval('scopeMessages'),[expected]);
  let snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap,{pool:false});
  e.eval('scopeWorker.postMessage(null)');for(let i=0;i<8;i++)e.tick();
  assert.deepEqual(e.eval('scopeMessages'),[expected,{...expected,count:2}]);
  assert.equal(e.eval('typeof WorkerGlobalScope'),'undefined');
 }finally{e.dispose()}
});

test('cross-origin classic worker imports require narrow host permission independent of module registry and CORS',async()=>{
 const script='https://cdn.example/pinned/worker.js',other='https://cdn.example/pinned/other.js';
 const source="globalThis.count=(globalThis.count||0)+1;";
 const hits=[],ordinary=[];
 const host={...moduleResolverHostEntry(u=>{ordinary.push(u);return source}),
  ...classicWorkerImportHostEntry(base,[script],u=>{hits.push(u);return source})};
 const e=await tab({host,clock:()=>0,pool:false});
 try{
  e.configureNetwork(new NetworkPolicy(base,'classic-host').allowWorkerNetwork().allowCorsOrigin('https://cdn.example'));
  e.registerModules({[other]:"globalThis.forbidden=true;"},base);
  const workerCode=`onmessage=async({data:x})=>{
   if(x==='esm'){try{await import(${JSON.stringify(script)});postMessage('esm leaked')}catch(err){postMessage('esm denied')}return}
   if(x==='fetch'){fetch(${JSON.stringify(script)}).then(()=>postMessage('fetch allowed'),()=>postMessage('fetch denied'));return}
   try{importScripts(x);postMessage(['ok',count,typeof forbidden,typeof document,typeof __stasisResolveClassicWorkerImport]);}
   catch(err){postMessage(['denied',err.name]);}
  }`;
  e.eval(`globalThis.events=[];globalThis.w=new Worker(URL.createObjectURL(new Blob([${JSON.stringify(workerCode)}])));w.onmessage=e=>events.push(e.data)`);
  for(const address of [script,other,script+'?x=1',script+'#hash','http://cdn.example/pinned/worker.js','https://cdn.example.evil/pinned/worker.js','esm']){
   e.eval('w.postMessage('+JSON.stringify(address)+')');tick(e,4);
  }
  assert.deepEqual(e.eval('events'),[['ok',1,'undefined','undefined','undefined'],...Array(5).fill(['denied','TypeError']),'esm denied']);
  assert.deepEqual(hits,[script]);assert.deepEqual(ordinary,[]);
  assert.deepEqual(e.pendingNetwork(),[],'script capability does not create network leases');
  assert.equal(e.eval('typeof __stasisResolveClassicWorkerImport'),'undefined');
  assert.equal(e.eval(`__stasisWorkerClassicSourceGateway(${JSON.stringify(base)},${JSON.stringify(script)})`),null);
  // Prototype poisoning cannot forge native callback argument serialization.
  e.eval("Array.prototype.toJSON=function(){return ['https://other.example/', 'https://evil.example/']}");
  e.eval('w.postMessage('+JSON.stringify(script)+')');tick(e,4);
  e.eval('delete Array.prototype.toJSON');
  assert.deepEqual(e.eval('events.at(-1)'),['ok',2,'undefined','undefined','undefined']);
  assert.deepEqual(hits,[script,script]);
  assert.throws(()=>e.eval('new Worker('+JSON.stringify(script)+')'),/Cross-origin worker resource denied/);
  assert.throws(()=>host.__stasisResolveClassicWorkerImport(base,'https://user:password@cdn.example/pinned/worker.js'));
  assert.throws(()=>host.__stasisResolveClassicWorkerImport(base,script+'#not-exact'));
  assert.equal(host.__stasisResolveClassicWorkerImport('https://different.example/w.js',script),null);
 }finally{e.dispose();}
 const noHost=await tab({host:moduleResolverHostEntry(()=>source),pool:false,clock:()=>0});
 try{
  noHost.configureNetwork(new NetworkPolicy(base,'deny').allowCorsOrigin('https://cdn.example'));
  noHost.registerModules({[script]:source},base);
  noHost.eval(`globalThis.events=[];const b=new Blob([${JSON.stringify(`try{importScripts(${JSON.stringify(script)});postMessage('leak')}catch(e){postMessage(e.name)}`)}]);const w=new Worker(URL.createObjectURL(b));w.onmessage=e=>events.push(e.data)`);
  tick(noHost,4);assert.deepEqual(noHost.eval('events'),['TypeError']);
 }finally{noHost.dispose();}
});

test('worker import permission is rechecked after cold restore, including already imported external URLs',async()=>{
 const script='https://cdn.example/pinned/worker.js',next='https://cdn.example/pinned/next.js';
 const host=classicWorkerImportHostEntry(base,[script],()=> 'globalThis.imported=(globalThis.imported||0)+1;');
 let e=await tab({host,clock:()=>0,pool:false});
 try{
  const workerCode=`importScripts(${JSON.stringify(script)});onmessage=({data:x})=>{
    if(x==='state'){postMessage(imported);return}
    try{importScripts(x);postMessage(imported)}catch(err){postMessage(err.name)}
  }`;
  e.eval(`globalThis.events=[];globalThis.w=new Worker(URL.createObjectURL(new Blob([${JSON.stringify(workerCode)}])));w.onmessage=e=>events.push(e.data);w.postMessage('state')`);
  tick(e,4);assert.deepEqual(e.eval('events'),[1]);
  const snap=e.snapshotFull();e.dispose();
  let resolverCalls=0;
  // Same host binding identity, new narrow policy. The already-executed
  // script state is retained, but a future import cannot use stale grants.
  e=await restoreEngine(snap,{host:classicWorkerImportHostEntry(base,[next],()=>{resolverCalls++;return 'globalThis.imported+=10;'}),clock:()=>0,pool:false});
  for(const address of ['state',script,next]){
   e.eval('w.postMessage('+JSON.stringify(address)+')');tick(e,4);
  }
  assert.deepEqual(e.eval('events'),[1,1,'TypeError',11]);
  assert.equal(resolverCalls,1);
 }finally{e.dispose();}
});

test('classic worker import attempt limit survives snapshots and module workers have no classic capability',async()=>{
 const script='https://cdn.example/pinned/worker.js';let hits=0;
 const host=classicWorkerImportHostEntry(base,[script],()=>{hits++;return 'globalThis.ran=(globalThis.ran||0)+1;'});
 let e=await tab({host,pool:false,clock:()=>0});
 try{
  const work=`onmessage=({data:n})=>{let ok=0,error=null;for(let i=0;i<n;i++){try{importScripts(${JSON.stringify(script)});ok++;}catch(e){error=e.name;break;}}postMessage([ok,error,globalThis.ran||0]);}`;
  e.eval(`globalThis.events=[];globalThis.w=new Worker(URL.createObjectURL(new Blob([${JSON.stringify(work)}])));w.onmessage=e=>events.push(e.data);w.postMessage(250)`);
  tick(e,4);assert.deepEqual(e.eval('events'),[[250,null,250]]);
  const snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap,{host,clock:()=>0,pool:false});
  e.eval('w.postMessage(10)');tick(e,4);
  assert.deepEqual(e.eval('events'),[[250,null,250],[6,'RangeError',256]]);assert.equal(hits,256);
  register(e,{'mod.js':"postMessage([typeof __stasisWorkerClassicRead,typeof __stasisWorkerClassicResolve]);try{importScripts('https://cdn.example/pinned/worker.js')}catch(e){postMessage(e.name)};"});
  e.eval("const mw=new Worker('mod.js',{type:'module'});mw.onmessage=e=>events.push(e.data)");tick(e,5);
  assert.deepEqual(e.eval('events.slice(-2)'),[['undefined','undefined'],'TypeError']);
  assert.equal(hits,256);
 }finally{e.dispose();}
});

test('bounded worker pressure relief preserves FIFO and microtask checkpoints across restore',async()=>{
 let e=await tab({clock:()=>0,pool:false});
 try{
  register(e,{'pressure.js':"onmessage=({data})=>{postMessage([data,'direct']);Promise.resolve().then(()=>postMessage([data,'microtask']));}"});
  e.eval("globalThis.events=[];globalThis.w=new Worker('pressure.js');w.onmessage=e=>events.push(e.data);for(let i=0;i<80;i++)w.postMessage(i)");
  assert.equal(e.eval('events.length'),0,'worker callback is never reentrant in postMessage');
  const bytes=e.snapshotFull();e.dispose();e=await restoreEngine(bytes,{clock:()=>0,pool:false});
  assert.equal(e._inst.ex.stasis_worker_pressure(),80);
  const work=e.tick();
  assert.ok(work>1&&work<=18,'bounded extra separate checkpoints, not unbounded draining');
  assert.ok(e._inst.ex.stasis_worker_pressure()<80);
  for(let i=0;i<220&&e.eval('events.length')<160;i++)e.tick();
  const expected=Array.from({length:80},(_,i)=>[[i,'direct'],[i,'microtask']]).flat();
  assert.deepEqual(e.eval('events'),expected);
  assert.equal(e._inst.ex.stasis_worker_pressure(),0);
  assert.equal(e.eval('typeof stasis_worker_pressure'),'undefined','trusted pressure export is not a page capability');
 }finally{e.dispose()}
});

test('cooperative pressure relief catches up with recurring main-page producer bursts without raising caps',async()=>{
 let time=0,e=await tab({clock:()=>time,pool:false});
 try{
  register(e,{'echo.js':"onmessage=({data})=>postMessage(data);"});
  e.eval("globalThis.events=[];globalThis.w=new Worker('echo.js');w.onmessage=e=>events.push(e.data);globalThis.sent=0;globalThis.producer=setInterval(()=>{for(let n=0;n<8;n++)w.postMessage(sent++)},1)");
  for(let i=0;i<180&&e.eval('sent')<360;i++){time++;e.tick();}
  const sent=e.eval("clearInterval(producer);sent");
  assert.equal(sent,360);
  for(let i=0;i<200&&e.eval('events.length')<sent;i++)e.tick();
  assert.deepEqual(e.eval('events'),Array.from({length:sent},(_,i)=>i));
  assert.equal(e._inst.ex.stasis_worker_pressure(),0);
  assert.throws(()=>e.eval("for(let i=0;i<129;i++)w.postMessage(i)"),/worker message queue limit exceeded/,'single-task over-quota burst still fails');
 }finally{e.dispose()}
});

test('full inbox gets headroom before outgoing callbacks and due main timer producers',async()=>{
 let time=0,e=await tab({clock:()=>time,pool:false});
 try{
  register(e,{'burst.js':"postMessage('ready');onmessage=({data})=>postMessage(data);"});
  e.eval("globalThis.events=[];globalThis.w=new Worker('burst.js');w.onmessage=e=>{events.push(e.data);if(e.data==='ready'){for(let n=0;n<12;n++)w.postMessage(128+n)}};for(let i=0;i<128;i++)w.postMessage(i);globalThis.fired=false;setTimeout(()=>{fired=true;for(let n=0;n<12;n++)w.postMessage(140+n)},1)");
  assert.equal(e._inst.ex.stasis_worker_pressure(),128);
  time=5;
  const work=e.tick();
  assert.ok(work>0&&work<=18);
  assert.equal(e.eval('fired'),false,'a normal timer is deferred while pressure relief needs headroom');
  assert.ok(e._inst.ex.stasis_worker_pressure()<128);
  for(let i=0;i<250&&e.eval('events.length')<153;i++)e.tick();
  const actual=e.eval('events');
  assert.equal(actual[0],'ready');
  assert.deepEqual(actual.slice(1,129),Array.from({length:128},(_,i)=>i));
  assert.equal(new Set(actual.slice(1)).size,152);
  assert.deepEqual(actual.slice(1).sort((a,b)=>a-b),Array.from({length:152},(_,i)=>i));
  assert.equal(e.eval('fired'),true);
  assert.equal(e._inst.ex.stasis_worker_pressure(),0);
 }finally{e.dispose()}
});

test('worker microtask scheduling remains native after replacing its public Promise',async()=>{
  const e=await tab({clock:()=>0,pool:false});
  register(e,{'microtask.js':`
    const Native=Promise;
    Native.prototype.then=function(){throw Error('public then replaced')};
    globalThis.Promise=class Replacement{static resolve(){throw Error('public Promise replaced')}};
    queueMicrotask(()=>postMessage('initial'));
    onmessage=e=>queueMicrotask(()=>postMessage('resumed:'+e.data));
  `});
  e.eval("globalThis.events=[];globalThis.w=new Worker('microtask.js');w.onmessage=e=>events.push(e.data)");
  tick(e,3);
  assert.deepEqual(diagnostics(e),['initial']);
  const snap=e.snapshotFull();e.dispose();
  const r=await restoreEngine(snap,{clock:()=>0,pool:false});
  r.eval("w.postMessage('next')");tick(r,3);
  assert.deepEqual(diagnostics(r),['initial','resumed:next']);
  r.dispose();
});

test('heavy Promise producer checkpoints service independent worker inbox without parent callback reentry',async()=>{
 let e=await tab({clock:()=>0,pool:false});
 try{
  register(e,{'jobs.js':"onmessage=({data:x,ports})=>{postMessage([x.i,'direct',x.b[0],typeof mainSecret]);Promise.resolve().then(()=>postMessage([x.i,'microtask']));if(ports.length)ports[0].postMessage('owned');}"});
  e.eval("globalThis.mainSecret=99;globalThis.events=[];globalThis.jobs=[];globalThis.ports=[];globalThis.buffers=[];globalThis.w=new Worker('jobs.js');w.onmessage=e=>events.push(e.data);globalThis.channel=new MessageChannel;channel.port1.onmessage=e=>ports.push(e.data)");
  e.tick();
  // Each message is sent by a different main Promise job. An independently
  // progressing browser worker can consume while the producer continues.
  // No main worker event may run inside this outer eval checkpoint.
  e.eval("for(let i=0;i<140;i++){const b=new Uint8Array([i]);buffers.push(b);Promise.resolve().then(()=>{jobs.push(i);w.postMessage({i,b},i===0?[b.buffer,channel.port2]:[b.buffer]);});}");
  assert.deepEqual(e.eval('jobs'),Array.from({length:140},(_,i)=>i));
  assert.equal(e.eval('buffers.every(b=>b.byteLength===0)'),true);
  assert.equal(e.eval('events.length'),0,'outgoing parent callbacks never execute in producer microtask checkpoint');
  assert.equal(e.eval('ports.length'),0,'transferred port callback remains a later main task');
  assert.ok(e._inst.ex.stasis_worker_pressure()<=128);
  const image=e.snapshotFull();e.dispose();e=await restoreEngine(image,{clock:()=>0,pool:false});
  for(let i=0;i<350&&e.eval('events.length')<280;i++)e.tick();
  const expected=Array.from({length:140},(_,i)=>[[i,'direct',i,'undefined'],[i,'microtask']]).flat();
  assert.deepEqual(e.eval('events'),expected);
  for(let i=0;i<4&&e.eval('ports.length')===0;i++)e.tick();
  assert.deepEqual(e.eval('ports'),['owned']);
  assert.equal(e._inst.ex.stasis_worker_pressure(),0);
  assert.throws(()=>e.eval("for(let i=0;i<129;i++)w.postMessage(null)"),/worker message queue limit exceeded/,'single synchronous over-quota burst remains denied');
 }finally{e.dispose()}
});

test('not-ready worker pressure cannot start a child callback inside a parent Promise burst',async()=>{
 const e=await tab({clock:()=>0,pool:false});
 try{
  register(e,{'wait.js':"onmessage=({data})=>postMessage(data);"});
  e.eval("globalThis.events=[];globalThis.errors=[];globalThis.w=new Worker('wait.js');w.onmessage=e=>events.push(e.data);for(let i=0;i<129;i++)Promise.resolve().then(()=>{try{w.postMessage(i)}catch(e){errors.push(e.name)}});");
  assert.deepEqual(e.eval('errors'),['DataCloneError']);
  assert.equal(e.eval('events.length'),0);
  for(let i=0;i<180&&e.eval('events.length')<128;i++)e.tick();
  assert.deepEqual(e.eval('events'),Array.from({length:128},(_,i)=>i));
  assert.equal(e._inst.ex.stasis_worker_pressure(),0);
 }finally{e.dispose()}
});

test('worker exception during producer-pressure relief is a later owned error event, not a main job failure',async()=>{
 const e=await tab({clock:()=>0,pool:false});
 try{
  register(e,{'error-pressure.js':"onmessage=({data:i})=>{if(i===2)throw Error('pressure fixture');postMessage(i);}"});
  e.eval("globalThis.events=[];globalThis.jobs=[];globalThis.w=new Worker('error-pressure.js');w.onmessage=e=>events.push(e.data);w.onerror=e=>events.push(e.message)");
  e.tick();
  e.eval("for(let i=0;i<140;i++)Promise.resolve().then(()=>{jobs.push(i);w.postMessage(i)})");
  assert.equal(e.eval('jobs.length'),140);
  assert.equal(e.eval('events.length'),0);
  for(let i=0;i<300&&e.eval('events.length')<140;i++)e.tick();
  const events=e.eval('events');
  assert.match(events[2],/pressure fixture/);
  assert.deepEqual(events.filter(x=>typeof x==='number'),Array.from({length:140},(_,i)=>i).filter(i=>i!==2));
  assert.deepEqual(e.eval('__stasisTakeUnhandledRejections().rejections'),[]);
 }finally{e.dispose()}
});

test('bounded browser base64 codec works in page and isolated worker across cold restore',async()=>{
 const e=await tab({pool:false,clock:()=>0});
 try{
  const expression=`(()=>{const malformed=x=>{try{x();return false}catch(e){return e.name}};
     return [atob(' c2VyaWFs\\naXplcg== '),btoa(String.fromCharCode(0,255,128)),atob('YQ'),atob(''),
       malformed(()=>atob('a')),malformed(()=>atob('YQ=')),malformed(()=>atob('YQ=!')),malformed(()=>btoa('é€'))]})()`;
  const expected=['serializer','AP+A','a','','InvalidCharacterError','InvalidCharacterError','InvalidCharacterError','InvalidCharacterError'];
  assert.deepEqual(e.eval(expression),expected);
  register(e,{'base64.js':`const decode=atob;onmessage=e=>postMessage([decode===atob,${expression}]);`});
  e.eval("globalThis.events=[];globalThis.w=new Worker('base64.js');w.onmessage=e=>events.push(e.data);w.postMessage(1)");
  tick(e,3);assert.deepEqual(diagnostics(e),[[true,expected]]);
  // A queued message exercises the same realm-local decoder after cold restore.
  e.eval('w.postMessage(2)');const snapshot=e.snapshotFull();const r=await restoreEngine(snapshot,{pool:false,clock:()=>0});
  try{tick(r,3);assert.deepEqual(diagnostics(r),[[true,expected],[true,expected]]);}finally{r.dispose();}
 }finally{e.dispose();}
});

test('worker event handler objects and abort dependencies survive fresh-process restore',async()=>{
  const e=await tab({pool:false,clock:()=>0}),dir=mkdtempSync(join(tmpdir(),'stasis-worker-abort-'));
  try{
    register(e,{'abort.js':`
      let calls=0;
      const handler={handleEvent(){throw Error('handler attribute object is not a listener')}};
      onmessage=handler;
      dispatchEvent(new Event('message'));
      const a=new AbortController(),b=new AbortController();
      const first=AbortSignal.any([a.signal,b.signal]);
      const second=AbortSignal.any([first]);
      const order=[];
      a.signal.addEventListener('abort',()=>{
        order.push('source');
        if(!first.aborted||!second.aborted)throw Error('dependent state not propagated');
        b.abort('reentrant');
      });
      first.onabort=()=>order.push('first');
      second.addEventListener('abort',()=>order.push('second'));
      addEventListener('message',()=>{
        const retained=onmessage===handler;
        onmessage=1;
        const primitive=onmessage===null;
        a.abort();
        postMessage({retained,primitive,order,brand:first.reason instanceof DOMException,
          same:first.reason===second.reason&&first.reason===a.signal.reason,name:first.reason.name});
        onmessage=()=>postMessage(++calls);
      },{once:true});
      postMessage('ready');
    `});
    e.eval("globalThis.events=[];globalThis.w=new Worker('abort.js');w.onmessage=e=>events.push(e.data)");
    tick(e,3);assert.deepEqual(diagnostics(e),['ready']);
    const file=join(dir,'worker.bin');writeFileSync(file,e.snapshotFull());e.dispose();
    const script=`import {restoreEngine} from './src/index.js';
      import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const e=await restoreEngine(readFileSync(process.argv[1]),{clock:()=>0,pool:false});
      e.eval("w.postMessage('abort')");for(let i=0;i<5;i++)e.tick();
      assert.deepEqual(e.eval('events')[1],{retained:true,primitive:true,order:['source','first','second'],brand:true,same:true,name:'AbortError'});
      e.eval("w.postMessage('next')");for(let i=0;i<5;i++)e.tick();
      assert.equal(e.eval('events').at(-1),2);e.dispose();`;
    const child=spawnSync(process.execPath,['--input-type=module','-e',script,file],{encoding:'utf8',timeout:30000});
    assert.equal(child.status,0,child.stderr||String(child.error));
  }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('genuine ImageData and MessageEvent survive queued worker messages and process restore',async()=>{
  const e=await tab({clock:()=>0,pool:false}),dir=mkdtempSync(join(tmpdir(),'stasis-image-data-'));
  try{
    register(e,{'pixels.js':`
      onmessage=ev=>{
        const {image,view,buf,alias}=ev.data;
        const before=image.data[0];
        const transfer=new ArrayBuffer(4);let typeError=false;
        try{postMessage('unexpected',[transfer,null]);}catch(error){typeError=error instanceof TypeError&&transfer.byteLength===4}
        const facts=[Object.prototype.toString.call(ev),ev instanceof MessageEvent,
          image instanceof ImageData,Object.prototype.toString.call(image),image===alias,
          image.data===view,view.buffer===buf,before,image.width,image.height,image.colorSpace,image.pixelFormat,typeError];
        image.data[0]=128;
        postMessage({image,view,buf,alias,facts});
      };
    `});
    e.eval(`globalThis.events=[];globalThis.worker=new Worker('pixels.js');
      worker.onmessage=ev=>events.push({classString:Object.prototype.toString.call(ev),event:ev instanceof MessageEvent,value:ev.data});
      worker.onerror=ev=>events.push({error:ev.message});
      globalThis.image=document.createElement('canvas').getContext('2d').getImageData(0,0,300,150);
      image.data[0]=17;
      worker.postMessage({image,view:image.data,buf:image.data.buffer,alias:image});
      image.data[0]=99;`);
    const file=join(dir,'image.bin');writeFileSync(file,e.snapshotFull());e.dispose();
    const script=`import {restoreEngine} from './src/index.js';import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const e=await restoreEngine(readFileSync(process.argv[1]),{clock:()=>0,pool:false});
      for(let i=0;i<10;i++)e.tick();
      assert.deepEqual(e.eval("events[0].value.facts"),['[object MessageEvent]',true,true,'[object ImageData]',true,true,true,17,300,150,'srgb','rgba-unorm8',true]);
      assert.deepEqual(e.eval("(()=>{const {classString,event,value:x}=events[0];return [classString,event,x.image instanceof ImageData,x.image===x.alias,x.image.data===x.view,x.view.buffer===x.buf,x.image.data[0],x.image.data.length,image.data[0],image.data.length]})()"),['[object MessageEvent]',true,true,true,true,true,128,180000,99,180000]);
      e.eval("worker.postMessage({image,view:image.data,buf:image.data.buffer,alias:image})");for(let i=0;i<10;i++)e.tick();
      assert.equal(e.eval("events[1].value.facts[7]"),99);e.dispose();`;
    const child=spawnSync(process.execPath,['--input-type=module','-e',script,file],{encoding:'utf8',timeout:30000});
    assert.equal(child.status,0,child.stderr||String(child.error));
  }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('ImageData clone preserves view identity, private brand and atomic transfer validation',async()=>{
  const e=await tab({pool:false});
  try{
    assert.deepEqual(e.eval(`(()=>{
      const source=new Uint8ClampedArray([1,2,3,4,5,6,7,8]),image=new ImageData(source,2,1);
      const copy=structuredClone({image,source,buffer:source.buffer});
      copy.image.data[0]=88;
      const b=new ArrayBuffer(4);let primitive=false,object=false,duplicate=false;
      try{structuredClone(b,{transfer:[b,null]})}catch(e){primitive=e instanceof TypeError&&b.byteLength===4}
      try{structuredClone(b,{transfer:[b,{}]})}catch(e){object=e.name==='DataCloneError'&&b.byteLength===4}
      try{structuredClone(b,{transfer:[b,b]})}catch(e){duplicate=e.name==='DataCloneError'&&b.byteLength===4}
      const fake=Object.create(ImageData.prototype);let fakeRejected=false;
      try{Object.getOwnPropertyDescriptor(ImageData.prototype,'data').get.call(fake)}catch(e){fakeRejected=e instanceof TypeError}
      const fakeCopy=structuredClone(fake);
      let transferImageRejected=false;try{structuredClone(image,{transfer:[image]})}catch(e){transferImageRejected=e.name==='DataCloneError'&&source.byteLength===8}
      const moved=structuredClone({image,source},{transfer:[source.buffer]});
      let detachedRejected=false;try{structuredClone(image)}catch(e){detachedRejected=e.name==='DataCloneError'}
      return [copy.image instanceof ImageData,copy.image.data===copy.source,copy.source.buffer===copy.buffer,
        copy.image.data[0],moved.image.data===moved.source,moved.source[0],source.byteLength,
        primitive,object,duplicate,fakeRejected,fakeCopy instanceof ImageData,transferImageRejected,detachedRejected];
    })()`),[true,true,true,88,true,1,0,true,true,true,true,false,true,true]);
    e.eval(`globalThis.imageChannel=new MessageChannel();globalThis.received=null;
      imageChannel.port2.onmessage=e=>received=[String(e),String(e.data),e.data instanceof ImageData,e.data.data[0]];
      imageChannel.port1.postMessage(new ImageData(new Uint8ClampedArray([7,8,9,10]),1,1));`);
    tick(e,4);assert.deepEqual(e.eval('received'),['[object MessageEvent]','[object ImageData]',true,7]);
  }finally{e.dispose()}
});
