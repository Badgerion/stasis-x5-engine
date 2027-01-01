import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHostSessionManager,createEngine,restoreEngine,NetworkPolicy} from '../src/index.js';
import {createAnonymousSessionTransport} from '../src/session-transport.js';

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,why,ms=15000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await sleep(25);}throw new Error('timed out: '+why);}
function config(origin,extra={}) {
  return {documentUrl:origin+'/scratch',anonymousCookieSession:true,allowLoopbackHttpForTests:true,
    routes:[{path:'/bootstrap?doc=blank',methods:['GET']},{path:'/poll',methods:['GET']},{path:'/mutate',methods:['POST']},{path:'/inspect',methods:['GET']},{path:'/redirect',methods:['GET']},{path:'/overflow',methods:['GET']},{path:'/slow',methods:['GET']},{path:'/retention',methods:['GET']}],deadlineMs:20000,...extra};
}
async function fixture(){
  const received=[],held=[],secret='anonymous-scratch-secret-fixture';
  const server=http.createServer(async(req,res)=>{
    const chunks=[];for await(const b of req)chunks.push(b);
    const body=Buffer.concat(chunks).toString();
    received.push({url:req.url,method:req.method,cookie:req.headers.cookie??'',authorization:req.headers.authorization??'',body});
    if(req.url==='/bootstrap?doc=blank'){
      res.writeHead(200,{'content-type':'text/plain','set-cookie':[
        'sid='+secret+'; HttpOnly; Path=/; SameSite=Strict',
        'scope=bootstrap-only; Path=/bootstrap',
        'bad=wide; Domain=127.0.0.1; Path=/',
        'secure=forbidden-over-http; Secure; Path=/'
      ]});res.end('ready');
    }else if(req.url==='/poll'){held.push(res);}
    else if(req.url==='/mutate'){res.end('mutation applied');}
    else if(req.url==='/inspect'){res.end(req.headers.cookie?'cookie present':'no cookie');}
    else if(req.url==='/redirect'){res.writeHead(302,{location:'/not-admitted'});res.end('redirect');}
    else if(req.url==='/overflow'){res.writeHead(200,{'content-type':'text/plain'});res.write('x'.repeat(700));res.end('y'.repeat(700));}
    else if(req.url==='/slow'){held.push(res);}
    else if(req.url==='/retention'){res.end('z'.repeat(600));}
    else{res.end('unexpected endpoint');}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return {origin:'http://127.0.0.1:'+server.address().port,received,held,secret,close:async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));}};
}
const supervised={supervised:true};
const globalResult=(key,fetchExpression)=>'globalThis.'+key+'="pending"; '+fetchExpression+'.then(async r=>{globalThis.'+key+'={text:await r.text(),cookie:r.headers.get("set-cookie"),status:r.status,type:r.type}}).catch(e=>globalThis.'+key+'={error:String(e)});';
async function deliver(t,e,key,opts=supervised){
  await until(async()=>{await t.service(e,opts);await e.tick();return (await e.eval(key))!=='pending';},key);
  return await e.eval(key);
}

test('real anonymous session survives fresh supervised processes; queued and leased old images never resend a mutation',async()=>{
  const f=await fixture(),dir=mkdtempSync(join(tmpdir(),'stasis-anonymous-session-')),module=join(dir,'host.mjs');
  writeFileSync(module,'export function createHostOptions(){return {host:{actualHostPID:()=>process.pid}}}');
  const t=createAnonymousSessionTransport(config(f.origin)),manager=createHostSessionManager({maxActiveSessions:1,deadlineMs:15000,startupDeadlineMs:30000});
  let e;
  try {
    assert.equal(t.sessionKey.length,64);assert.notEqual(t.sessionKey,t.scope);
    e=await manager.create({hostModule:module});const pid1=await e.eval('actualHostPID()');
    await t.configure(e,supervised);
    await assert.rejects(t.configure(e,supervised),/already has/);
    await e.eval(globalResult('boot',"fetch('/bootstrap?doc=blank')"));
    assert.deepEqual(await deliver(t,e,'boot'),{text:'ready',cookie:null,status:200,type:'basic'});
    assert.equal(f.received[0].cookie,'');
    assert.equal(await e.eval('JSON.stringify([String(document.cookie),globalThis.__stasisNetworkContext()]).includes('+JSON.stringify(f.secret)+')'),false);
    await e.eval(globalResult('poll',"fetch('/poll')")+globalResult('mutation',"fetch('/mutate',{method:'POST',body:'new blank scratch note'})"));
    const queued=await e.snapshotFull();
    await t.service(e,supervised);
    await until(()=>f.received.some(x=>x.url==='/poll')&&f.received.some(x=>x.url==='/mutate'),'actual dispatch');
    const leased=await e.snapshotFull();
    await e.close();e=null;
    assert.equal(f.held.length,1);
    f.held[0].end('poll completed while guest stopped');
    await until(()=>t.status().pending===0,'retained host completion');
    e=await manager.restore(queued,{hostModule:module});const pid2=await e.eval('actualHostPID()');assert.notEqual(pid2,pid1);
    assert.equal((await deliver(t,e,'mutation')).text,'mutation applied');
    assert.equal((await deliver(t,e,'poll')).text,'poll completed while guest stopped');
    await e.close();e=null;
    e=await manager.restore(leased,{hostModule:module});const pid3=await e.eval('actualHostPID()');assert.notEqual(pid3,pid2);assert.notEqual(pid3,pid1);
    assert.equal((await deliver(t,e,'poll')).text,'poll completed while guest stopped');
    assert.equal((await deliver(t,e,'mutation')).text,'mutation applied');
    assert.equal(f.received.filter(x=>x.url==='/mutate').length,1);
    assert.equal(f.received.filter(x=>x.url==='/poll').length,1);
    for(const row of f.received.filter(x=>['/poll','/mutate'].includes(x.url)))assert.equal(row.cookie,'sid='+f.secret);
    assert.equal(f.received.find(x=>x.url==='/mutate').body,'new blank scratch note');
    assert.equal(queued.includes(Buffer.from(t.sessionKey)),false);assert.equal(leased.includes(Buffer.from(t.sessionKey)),false);
    // Continue with omit versus explicit same-origin cookie session.
    await e.eval(globalResult('omit',"fetch('/inspect',{credentials:'omit'})"));
    assert.equal((await deliver(t,e,'omit')).text,'no cookie');
    await e.eval(globalResult('same',"fetch('/inspect')"));
    assert.equal((await deliver(t,e,'same')).text,'cookie present');
    const newHost=createAnonymousSessionTransport(config(f.origin));
    await assert.rejects(newHost.service(e,supervised),/scope\/document/);
    const denied=[
      ['path',"fetch('/not-admitted')"],
      ['query',"fetch('/bootstrap?doc=other')"],
      ['method',"fetch('/inspect',{method:'POST',body:'bad'})"],
      ['include',"fetch('/inspect',{credentials:'include'})"],
      ['auth',"fetch('/inspect',{headers:{authorization:'Bearer forbidden'}})"],
      ['cross',"fetch('https://example.invalid/')"],
      ['redirect',"fetch('/redirect')"]
    ];
    for(const [key,expr] of denied){await e.eval(globalResult('denied'+key,expr));assert.ok((await deliver(t,e,'denied'+key)).error,key);}
    assert.equal(f.received.filter(x=>x.url==='/redirect').length,1);
    assert.equal(f.received.some(x=>x.url==='/not-admitted'||x.url==='/bootstrap?doc=other'||x.authorization),false);
    await e.eval(globalResult('manual',"fetch('/redirect',{redirect:'manual'})"));
    assert.equal((await deliver(t,e,'manual')).type,'opaqueredirect');
    // Revocation denies newly queued work and makes a previously held lease unusable.
    await e.eval(globalResult('revokedPoll',"fetch('/poll')")); await t.service(e,supervised);
    await until(()=>f.held.length===2,'second poll dispatched');
    t.revoke();
    assert.ok((await deliver(t,e,'revokedPoll')).error);
    await e.eval(globalResult('revokedGet',"fetch('/inspect')"));assert.ok((await deliver(t,e,'revokedGet')).error);
    assert.equal(f.received.filter(x=>x.url==='/inspect').length,2);
    // Evidence does not reveal cookie or host session key.
    console.log(JSON.stringify({result:'ANONYMOUS_SESSION_COLD_PASS',pids:[pid1,pid2,pid3],queuedBytes:queued.length,leasedBytes:leased.length,mutationSends:1,pollReplaySends:1,revoked:true,policyDenials:denied.length,status:t.status()}));
  } finally{t.revoke();if(e)await e.close();await manager.close();await f.close();rmSync(dir,{recursive:true,force:true});}
});

test('bounded response stream, time, missing lease and admission capacity fail without retry',async()=>{
  const f=await fixture();const t=createAnonymousSessionTransport(config(f.origin,{deadlineMs:300,maxResponseBytes:1024,maxPending:1,maxOperations:4,maxRetainedBytes:512}));
  const e=await createEngine();
  try{
    await t.configure(e);
    await e.eval(globalResult('overflow',"fetch('/overflow')"));
    assert.ok((await deliver(t,e,'overflow',{})).error);
    await e.eval(globalResult('slow',"fetch('/slow')"));
    await t.service(e);
    await until(()=>f.held.length===1,'slow dispatch');
    await e.eval(globalResult('capacity',"fetch('/inspect')"));
    const refused=e.snapshotFull();
    assert.ok((await deliver(t,e,'capacity',{})).error);
    assert.ok((await deliver(t,e,'slow',{})).error);
    const revived=await restoreEngine(refused);try{assert.ok((await deliver(t,revived,'capacity',{})).error);}finally{revived.dispose();}
    await e.eval(globalResult('missing',"fetch('/mutate',{method:'POST',body:'never sent'})"));
    const policy=new NetworkPolicy(f.origin+'/scratch',t.scope).allowMutations();
    const batch=e.drainNetwork(policy);assert.equal(batch.requests.length,1);
    assert.ok((await deliver(t,e,'missing',{})).error);
    assert.equal(f.received.filter(x=>x.url==='/mutate').length,0);
    await e.eval(globalResult('retention',"fetch('/retention')"));
    const retainedReplay=e.snapshotFull();assert.ok((await deliver(t,e,'retention',{})).error);
    const retainedAgain=await restoreEngine(retainedReplay);try{assert.ok((await deliver(t,retainedAgain,'retention',{})).error);}finally{retainedAgain.dispose();}
    assert.equal(f.received.filter(x=>x.url==='/retention').length,1);
    await e.eval(globalResult('last',"fetch('/inspect')"));
    assert.equal((await deliver(t,e,'last',{})).text,'no cookie');
    await e.eval(globalResult('exhausted',"fetch('/inspect')"));
    assert.ok((await deliver(t,e,'exhausted',{})).error);
    assert.equal(f.received.filter(x=>x.url==='/inspect').length,1);
    assert.equal(f.received.filter(x=>x.url==='/slow').length,1);
    console.log(JSON.stringify({result:'ANONYMOUS_SESSION_BOUNDS_PASS',status:t.status(),serverRequests:f.received.length}));
  }finally{t.revoke();e.dispose();await f.close();}
});
