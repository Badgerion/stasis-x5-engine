import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine,restoreEngine,NetworkPolicy} from '../src/index.js';

const base='https://worker.example/app/index.html';
const url=new URL(base);
const fixture=(request,text='{}',headers=[['content-type','application/json'],['set-cookie','private=1']])=>({status:200,statusText:'OK',headers,body:Buffer.from(text),url:request.url,redirected:false});
async function setup(policy,options={}){
  const e=await createEngine({clock:()=>0,...options});e.configureNetwork(policy);return e;
}
function register(e,sources,document=base){
  e.registerModules(Object.fromEntries(Object.entries(sources).map(([k,v])=>[new URL(k,document).href,v])),document);
}
function tick(e,n=3){for(let i=0;i<n;i++)e.tick();}
function child(script,args,timeout=25000){
  return new Promise((resolve,reject)=>{
    const proc=spawn(process.execPath,['--input-type=module','-e',script,...args],{stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';proc.stdout.setEncoding('utf8').on('data',s=>stdout+=s);proc.stderr.setEncoding('utf8').on('data',s=>stderr+=s);
    const timer=setTimeout(()=>{proc.kill('SIGKILL');reject(new Error('child timed out'))},timeout);
    proc.once('error',e=>{clearTimeout(timer);reject(e)});
    proc.once('close',code=>{clearTimeout(timer);if(code!==0)reject(new Error('child failed: '+stderr));else resolve(stdout.trim());});
  });
}

test('real HTTP across process restore: page and multiple native worker promises share one durable lease namespace',async()=>{
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push(req.url);
    res.writeHead(200,{'content-type':'application/json','set-cookie':'hidden=1'});
    res.end(JSON.stringify({path:req.url}));
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  const origin='http://127.0.0.1:'+server.address().port,doc=origin+'/app/index.html',scope='worker-real-http';
  const policy=new NetworkPolicy(doc,scope).allowWorkerNetwork();
  const e=await setup(policy);
  const dir=mkdtempSync(join(tmpdir(),'stasis-worker-net-')),snap=join(dir,'snap.bin'),ledger=join(dir,'ledger.json');
  try{
    register(e,{
      'sub/w.js':"let n=0;onmessage=async e=>{const id=++n;const r=await fetch('./data?i='+e.data);postMessage([id,(await r.json()).path,r.headers.get('set-cookie')])}",
      'sub/module.js':"const r=await fetch('./startup');postMessage([(await r.json()).path,typeof document]);"
    },doc);
    e.eval("globalThis.events=[];globalThis.page='pending';fetch('/page').then(r=>r.json()).then(x=>page=x.path);globalThis.a=new Worker('sub/w.js');globalThis.b=new Worker('sub/module.js',{type:'module'});a.onmessage=e=>events.push(e.data);b.onmessage=e=>events.push(e.data);a.postMessage(1)");
    tick(e,4);
    assert.deepEqual(e.eval('[page,events]'),['pending',[]]);
    assert.equal(seen.length,0,'WASM guest has no network transport');
    const batch=e.drainNetwork(policy);
    assert.equal(batch.requests.length,3);
    assert.deepEqual(batch.requests.map(r=>r.operationId),[scope+':1',scope+':2',scope+':3']);
    assert.equal(batch.requests[0].worker,undefined);
    const workers=batch.requests.filter(r=>r.worker);
    assert.equal(new Set(workers.map(r=>r.worker.id)).size,2);
    assert.deepEqual(workers.map(r=>new URL(r.url).pathname).sort(),['/app/sub/data','/app/sub/startup']);
    writeFileSync(snap,e.snapshotFull());writeFileSync(ledger,JSON.stringify(batch.requests));e.dispose();
    const script=`
      import {restoreEngine,NetworkPolicy} from './src/index.js';
      import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const [snap,ledger,doc,scope]=process.argv.slice(1);const policy=new NetworkPolicy(doc,scope).allowWorkerNetwork();
      let e=await restoreEngine(readFileSync(snap),{clock:()=>0});
      assert.equal(e.drainNetwork(policy).requests.length,0,'leases are not redispatched after cold restore');
      assert.equal(e.pendingNetwork().length,3);
      for(const request of JSON.parse(readFileSync(ledger,'utf8')).reverse()){
        const response=await fetch(request.url,{method:request.method,redirect:'manual'});
        const completion={status:response.status,statusText:response.statusText,headers:Array.from(response.headers),body:new Uint8Array(await response.arrayBuffer()),url:response.url,redirected:response.redirected};
        assert.ok(e.completeNetwork(policy,request.sequence,completion));assert.equal(e.completeNetwork(policy,request.sequence,completion),false);
      }
      // Snapshot again before delivering the worker outbox; response data and
      // listener tasks must be actual retained heap, not refetched scripts.
      const delivered=e.snapshotFull();e.dispose();e=await restoreEngine(delivered,{clock:()=>0});
      for(let i=0;i<6;i++)e.tick();
      console.log(JSON.stringify({pid:process.pid,result:e.eval('[page,events]'),pending:e.pendingNetwork()}));e.dispose();
    `;
    const out=JSON.parse(await child(script,[snap,ledger,doc,scope]));
    assert.notEqual(out.pid,process.pid);assert.equal(out.result[0],'/page');
    assert.deepEqual(out.result[1].sort((a,b)=>String(a[0]).localeCompare(String(b[0]))),[['/app/sub/startup','undefined'],[1,'/app/sub/data?i=1',null]].sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
    assert.deepEqual(out.pending,[]);
    assert.deepEqual(seen.sort(),['/app/sub/data?i=1','/app/sub/startup','/page']);
  }finally{e.dispose();rmSync(dir,{recursive:true,force:true});await new Promise(resolve=>server.close(resolve));}
});

test('worker network is opt-in and guest policy changes do not authorize the host',async()=>{
  const policy=new NetworkPolicy(base,'deny');
  const e=await setup(policy);
  try{
    register(e,{'w.js':"onmessage=()=>fetch('/data').then(r=>postMessage('OK'),error=>postMessage(error.name+':'+error.message))"});
    e.eval("globalThis.events=[];globalThis.w=new Worker('./w.js');w.onmessage=e=>events.push(e.data);w.postMessage(1)");
    tick(e,4);
    assert.deepEqual(e.pendingNetwork(),[]);
    assert.match(e.eval('events[0]'),/^NotSupportedError:/);
    // A guest can mutate its visible configuration, but cannot opt the host in.
    e.eval("__stasisNetworkConfigure("+JSON.stringify(policy.documentUrl)+",'deny',true);w.postMessage(2)");
    tick(e,3);
    assert.equal(e.pendingNetwork().length,1);
    assert.deepEqual(e.drainNetwork(policy).requests,[]);
    tick(e,3);
    assert.match(e.eval('events[1]'),/TypeError:Network request failed: denied/);
  }finally{e.dispose();}
});

test('worker-origin routes enforce existing mutation/CORS/credential rules and strip response cookies',async()=>{
  const policy=new NetworkPolicy(base,'cors').allowWorkerNetwork().allowCorsOrigin('https://api.example');
  const e=await setup(policy);
  try {
    register(e,{'w.js':`
      onmessage=({data:[label,address,options]})=>fetch(address,options).then(async r=>postMessage([label,r.type,await r.text(),r.headers.get('x-public'),r.headers.get('set-cookie')]),err=>postMessage([label,err.name]));
    `});
    e.eval(`globalThis.events=[];globalThis.w=new Worker('w.js');w.onmessage=e=>events.push(e.data);
      for(const args of [
        ['foreign','https://unapproved.example/',{}],
        ['mutation','/write',{method:'POST',body:'x'}],
        ['credential','https://api.example/credential',{credentials:'include'}],
        ['preflight','https://api.example/preflight',{headers:{'x-custom':'x'}}],
        ['allowed','https://api.example/data',{}],
        ['responseDenied','https://api.example/other',{}]
      ])w.postMessage(args);`);
    tick(e,9);
    const batch=e.drainNetwork(policy);
    assert.equal(batch.requests.length,2);
    assert.ok(batch.requests.every(r=>r.worker&&r.crossOrigin&&r.credentials==='omit'&&r.origin===url.origin));
    const good=batch.requests.find(r=>r.url.endsWith('/data')),bad=batch.requests.find(r=>r.url.endsWith('/other'));
    assert.ok(e.completeNetwork(policy,good.sequence,fixture(good,'ok',[['access-control-allow-origin',url.origin],['access-control-expose-headers','x-public'],['x-public','visible'],['set-cookie','private']])));
    assert.ok(e.completeNetwork(policy,bad.sequence,fixture(bad,'not allowed',[['access-control-allow-origin','https://other.example']])));
    tick(e,12);
    const got=Object.fromEntries(e.eval('events').map(([k,...v])=>[k,v]));
    assert.deepEqual(got,{foreign:['TypeError'],mutation:['TypeError'],credential:['TypeError'],preflight:['TypeError'],allowed:['cors','ok','visible',null],responseDenied:['TypeError']});
  }finally{e.dispose();}
});

test('worker abort, close and terminate reconcile leased routes and do not cancel unrelated page requests',async()=>{
  const policy=new NetworkPolicy(base,'cancel').allowWorkerNetwork();
  let e=await setup(policy);
  try{
    register(e,{'w.js':`let c;onmessage=({data})=>{if(data==='abort')c.abort();else if(data==='close')close();else{c=new AbortController();fetch('/'+data,{signal:c.signal}).then(()=>postMessage('done'),err=>postMessage(err.name));}}`});
    e.eval("globalThis.events=[];globalThis.w=new Worker('w.js');w.onmessage=e=>events.push(e.data);w.postMessage('queued');w.postMessage('abort')");
    tick(e,5);assert.deepEqual(e.pendingNetwork(),[]);assert.deepEqual(e.drainNetwork(policy),{requests:[],cancellations:[]});
    assert.deepEqual(e.eval('events'),['AbortError']);
    e.eval("w.postMessage('leased');fetch('/page').then(r=>r.text()).then(t=>events.push(t))");tick(e,3);
    let batch=e.drainNetwork(policy);assert.equal(batch.requests.length,2);
    const page=batch.requests.find(r=>!r.worker),first=batch.requests.find(r=>r.worker);
    e.eval("w.postMessage('abort')");tick(e,3);
    let snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap,{clock:()=>0});
    let canceled=e.drainNetwork(policy);assert.deepEqual(canceled.cancellations,[{sequence:first.sequence,operationId:first.operationId}]);
    assert.deepEqual(e.drainNetwork(policy).cancellations,[]);
    assert.equal(e.completeNetwork(policy,first.sequence,fixture(first)),false);
    assert.ok(e.completeNetwork(policy,page.sequence,fixture(page,'page-ok')));
    assert.deepEqual(e.eval('events'),['AbortError','AbortError','page-ok']);
    e.eval("w.postMessage('close-leased')");tick(e,3);
    const closeReq=e.drainNetwork(policy).requests[0];
    e.eval("w.postMessage('close')");tick(e,3);
    assert.equal(e.completeNetwork(policy,closeReq.sequence,fixture(closeReq)),false);
    assert.deepEqual(e.drainNetwork(policy).cancellations,[{sequence:closeReq.sequence,operationId:closeReq.operationId}]);
    e.eval("globalThis.w2=new Worker('w.js');w2.postMessage('terminate-leased')");tick(e,3);
    const termReq=e.drainNetwork(policy).requests[0];
    e.eval('w2.terminate()');snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap,{clock:()=>0});
    assert.deepEqual(e.drainNetwork(policy).cancellations,[{sequence:termReq.sequence,operationId:termReq.operationId}]);
    assert.equal(e.completeNetwork(policy,termReq.sequence,fixture(termReq)),false);
    assert.notEqual(termReq.worker.id,closeReq.worker.id);assert.ok(termReq.sequence>closeReq.sequence);
    assert.deepEqual(e.pendingNetwork(),[]);
  }finally{e.dispose();}
});

test('worker XHR callbacks and timeout cancellation resume across checkpoints',async()=>{
  const policy=new NetworkPolicy(base,'xhr').allowWorkerNetwork().allowMutations();
  let now=0,e=await setup(policy,{clock:()=>now});
  try{
    register(e,{'xhr.js':`onmessage=({data})=>{const x=new XMLHttpRequest(),states=[];x.onreadystatechange=()=>states.push(x.readyState);
      x.open('POST','./xhr');x.responseType='json';x.setRequestHeader('content-type','application/json');x.timeout=data;
      x.onload=()=>postMessage([states,x.status,x.response,x.getResponseHeader('set-cookie')]);
      x.ontimeout=()=>postMessage(['timeout',states]);x.send('{"hello":1}');}`});
    e.eval("globalThis.events=[];globalThis.w=new Worker('xhr.js');w.onmessage=e=>events.push(e.data);w.postMessage(0)");tick(e,3);
    const req=e.drainNetwork(policy).requests[0];assert.equal(req.method,'POST');assert.equal(Buffer.from(req.body).toString(),'{"hello":1}');
    let snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap,{clock:()=>now});
    assert.equal(e.drainNetwork(policy).requests.length,0);
    assert.ok(e.completeNetwork(policy,req.sequence,fixture(req,'{"answer":42}')));tick(e,3);
    assert.deepEqual(e.eval('events'),[[[1,2,3,4],200,{answer:42},null]]);
    e.eval("w.postMessage(10)");tick(e,3);const timed=e.drainNetwork(policy).requests[0];
    snap=e.snapshotFull();e.dispose();now=20;e=await restoreEngine(snap,{clock:()=>now});tick(e,5);
    assert.deepEqual(e.eval('events.at(-1)'),['timeout',[1,4]]);
    assert.deepEqual(e.drainNetwork(policy).cancellations,[{sequence:timed.sequence,operationId:timed.operationId}]);
    assert.equal(e.completeNetwork(policy,timed.sequence,fixture(timed)),false);
  }finally{e.dispose();}
});

test('page and workers share queue reservations, including canceled leased routes',async()=>{
  const policy=new NetworkPolicy(base,'limits').allowWorkerNetwork();
  const e=await setup(policy);
  try{
    register(e,{'w.js':"onmessage=({data})=>{for(let i=0;i<data;i++)fetch('/worker/'+i).catch(()=>{});}"});
    e.eval("globalThis.w=new Worker('w.js');w.postMessage(20);for(let i=0;i<16;i++)fetch('/page/'+i).catch(()=>{})");
    tick(e,3);assert.equal(e.pendingNetwork().length,32);
    const first=e.drainNetwork(policy).requests;assert.equal(first.length,32);
    const leasedWorkers=first.filter(r=>r.worker);assert.equal(leasedWorkers.length,16);
    e.eval("w.terminate();for(let i=0;i<20;i++)fetch('/after/'+i).catch(()=>{})");
    const batch=e.drainNetwork(policy);
    assert.deepEqual(batch.requests,[],'16 active page leases + 16 reserved cancellation records fill global capacity');
    assert.equal(batch.cancellations.length,16);
    assert.equal(e.pendingNetwork().length,16);
    e.eval("for(let i=0;i<20;i++)fetch('/later/'+i).catch(()=>{})");assert.equal(e.drainNetwork(policy).requests.length,16);
  }finally{e.dispose();}
});

test('revoked entry Blob worker retains its authorized origin for absolute fetch, not a new network scope',async()=>{
  const policy=new NetworkPolicy(base,'blob-worker').allowWorkerNetwork();
  const e=await setup(policy);
  try{
    e.eval(`
      globalThis.events=[];
      globalThis.workerURL=URL.createObjectURL(new Blob(["onmessage=()=>fetch('https://worker.example/blob-data').then(r=>r.text()).then(t=>postMessage(t))"],{type:'text/javascript'}));
      globalThis.w=new Worker(workerURL);w.onmessage=e=>events.push(e.data);URL.revokeObjectURL(workerURL);w.postMessage(1);
    `);
    tick(e,4);
    const req=e.drainNetwork(policy).requests[0];
    assert.ok(req.worker.url.startsWith('blob:https://worker.example/'));
    assert.equal(req.url,'https://worker.example/blob-data');
    assert.equal(req.operationId,'blob-worker:1');
    const snap=e.snapshotFull();e.dispose();
    const restored=await restoreEngine(snap,{clock:()=>0});
    try {
      assert.ok(restored.completeNetwork(policy,req.sequence,fixture(req,'blob ok')));tick(restored,3);
      assert.deepEqual(restored.eval('events'),['blob ok']);
      assert.throws(()=>restored.eval('new Worker(workerURL)'),/Worker script unavailable/);
    }finally{restored.dispose();}
  }finally{e.dispose();}
});
