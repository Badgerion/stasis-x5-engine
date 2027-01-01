import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {createHostSessionManager,StasisSnapshotError} from '../src/index.js';
import {HostFrameReader,encodeHostFrame} from '../src/host-session-protocol.js';

const code=expected=>err=>err instanceof StasisSnapshotError&&err.code===expected;
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'stasis-host-session-'));
  const path=join(dir,'host.mjs');
  writeFileSync(path,`
    export function createHostOptions(config){
      if(config?.stallStartup)while(true){}
      let counter=config?.seed??10,trapClock=false;
      return {clock:()=>{if(trapClock)throw new Error('clock trap fixture');return 123},host:{
        bump:()=>++counter,
        slow:ms=>{const end=Date.now()+ms;while(Date.now()<end){}return counter;},
        stall:()=>{while(true){}},
        wasmStall:()=>{
          const bytes=Uint8Array.from([0,97,115,109,1,0,0,0,1,4,1,96,0,0,3,2,1,0,7,9,1,5,115,116,97,108,108,0,0,10,9,1,7,0,3,64,12,0,11,11]);
          new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.stall();
        },
        armClockTrap:()=>{trapClock=true;return true;},
        crash:()=>process.exit(17)
      }};
    }
  `);
  return {path,cleanup:()=>rmSync(dir,{recursive:true,force:true})};
}

test('one active admission slot covers startup, busy operation, shutdown and new isolated child',async()=>{
  const {path,cleanup}=fixture(),m=createHostSessionManager({maxActiveSessions:1,deadlineMs:10000});
  try{
    const starting=m.create({hostModule:path,hostConfig:{seed:20}});
    assert.equal(m.stats().active,1);
    await assert.rejects(m.create(),code('host-admission-limit'));
    const e=await starting;assert.equal(e.state,'active');
    assert.deepEqual(m.stats(),{maxActiveSessions:1,active:1,starting:0,running:1,terminating:0});
    assert.equal(await e.eval('bump()'),21);
    const running=e.eval('slow(150)');
    await assert.rejects(e.tick(),code('host-session-busy'));
    assert.equal(await running,21);
    await assert.rejects(e.eval("throw new Error('recoverable')"),/recoverable/);
    assert.equal(e.poisoned,false);assert.equal(await e.eval('bump()'),22);
    const closing=e.close();
    assert.equal(m.stats().active,1,'kill request alone does not release admission');
    assert.equal(m.stats().terminating,1);
    await assert.rejects(m.create(),code('host-admission-limit'));
    await closing;assert.equal(m.stats().active,0);assert.equal(e.state,'closed');
    await assert.rejects(e.eval('1'),code('host-session-closed'));
    const other=await m.create({hostModule:path,hostConfig:{seed:40}});
    assert.equal(await other.eval('bump()'),41,'new host factory and guest process');
  }finally{await m.close();cleanup();}
  await assert.rejects(m.create(),code('host-manager-closed'));
});

test('noncooperative synchronous host callback is killed on wall deadline, previous checkpoint restores in fresh process',async()=>{
  const {path,cleanup}=fixture();
  const prepare=createHostSessionManager({deadlineMs:15000,maxActiveSessions:1});
  const supervisor=createHostSessionManager({deadlineMs:2000,startupDeadlineMs:30000,maxActiveSessions:1});
  try{
    const before=await prepare.create({hostModule:path,hostConfig:{seed:50}});
    await before.eval('globalThis.savedCounter=41;globalThis.next=()=>++savedCounter;');
    assert.equal(await before.eval('bump()'),51);
    const checkpoint=await before.snapshotFull();
    assert.ok(Buffer.isBuffer(checkpoint));
    await prepare.close();

    const e=await supervisor.restore(checkpoint,{hostModule:path,hostConfig:{seed:50}});
    const pid=e.pid,start=performance.now();
    // This callback is host JS and cannot be interrupted by the guest's
    // QuickJS instruction poll; only an external supervisor can stop it.
    await assert.rejects(e.eval('stall()'),err=>code('host-deadline')(err)&&err.operation==='eval'&&err.deadlineMs===2000);
    const elapsed=performance.now()-start;
    assert.ok(elapsed>=1800&&elapsed<12000,`host deadline result took ${elapsed} ms`);
    assert.equal(e.poisoned,true);
    await assert.rejects(e.tick(),code('host-session-closed'));
    const exit=await e.waitForExit();
    if(process.platform!=='win32')assert.equal(exit.signal,'SIGKILL');
    assert.equal(e.state,'closed');assert.equal(supervisor.stats().active,0);
    const r=await supervisor.restore(checkpoint,{hostModule:path,hostConfig:{seed:50}});
    assert.notEqual(r.pid,pid);
    assert.equal(await r.eval('next()'),42);
    // Guest state is restored; host callback state belongs to freshly
    // constructed trusted host table, as on ordinary restoreEngine.
    assert.equal(await r.eval('bump()'),51);
    assert.equal(await r.eval('next()'),43);
  }finally{await prepare.close();await supervisor.close();cleanup();}
});

test('startup noncooperative host factory observes separate deadline and releases only after exit',async()=>{
  const {path,cleanup}=fixture(),m=createHostSessionManager({maxActiveSessions:1,startupDeadlineMs:800,deadlineMs:10000});
  try{
    const t=performance.now();
    const pending=m.create({hostModule:path,hostConfig:{stallStartup:true}});
    assert.equal(m.stats().starting,1);
    await assert.rejects(m.create(),code('host-admission-limit'));
    await assert.rejects(pending,err=>code('host-deadline')(err)&&err.operation==='init'&&err.deadlineMs===800);
    assert.ok(performance.now()-t>=700);
  }finally{await m.close();cleanup();}
  assert.equal(m.stats().active,0);
});

test('child process crash poisons session and does not reuse it',async()=>{
  const {path,cleanup}=fixture(),m=createHostSessionManager({maxActiveSessions:1,deadlineMs:10000});
  try{
    const e=await m.create({hostModule:path});
    await assert.rejects(e.eval('crash()'),err=>['host-process-exited','host-protocol'].includes(err.code));
    assert.deepEqual(await e.waitForExit(),{code:17,signal:null});
    assert.equal(e.poisoned,true);assert.equal(m.stats().active,0);
    const r=await m.create();assert.equal(await r.eval('1+2'),3);
  }finally{await m.close();cleanup();}
});

test('actual guest trap also retires child, and native Wasm host loop cannot keep supervisor alive past deadline',async()=>{
  const {path,cleanup}=fixture(),m=createHostSessionManager({maxActiveSessions:1,deadlineMs:2000});
  try{
    const e=await m.create({hostModule:path});
    await assert.rejects(e.eval("armClockTrap();__stasisNow()"),code('guest-trap'));
    assert.equal(e.poisoned,true);await e.waitForExit();assert.equal(m.stats().active,0);
    const other=await m.create({hostModule:path});
    const start=performance.now();
    // A native Wasm loop in the trusted host callback does not use the
    // guest's QuickJS poll budget either.
    await assert.rejects(other.eval('wasmStall()'),code('host-deadline'));
    assert.ok(performance.now()-start>=1800);
    const exit=await other.waitForExit();
    if(process.platform!=='win32')assert.equal(exit.signal,'SIGKILL');
    assert.equal(other.poisoned,true);assert.equal(m.stats().active,0);
  }finally{await m.close();cleanup();}
});

test('protocol byte limit rejects oversized request before execution and oversized response retires uncertain state',async()=>{
  const m=createHostSessionManager({maxActiveSessions:1,deadlineMs:15000,maxMessageBytes:1024*1024});
  try{
    const e=await m.create();
    await assert.rejects(e.eval('x'.repeat(2*1024*1024)),code('host-message-limit'));
    assert.equal(e.poisoned,false);assert.equal(await e.eval('2+3'),5);
    await assert.rejects(e.eval("'x'.repeat(2*1024*1024)"),code('host-message-limit'));
    await e.waitForExit();assert.equal(e.poisoned,true);assert.equal(m.stats().active,0);
  }finally{await m.close();}
});

test('trusted network descriptor rebuilds the existing NetworkPolicy, no implicit I/O',async()=>{
  const m=createHostSessionManager({deadlineMs:10000});
  try{
    const e=await m.create(),policy={documentUrl:'https://example.test/app/',scope:'isolated-gate'};
    await e.runScripts([],policy.documentUrl);
    await e.configureNetwork(policy);
    await e.eval("globalThis.answer=null;fetch('/payload').then(r=>r.text()).then(v=>answer=v)");
    const batch=await e.drainNetwork(policy);assert.equal(batch.requests.length,1);
    assert.equal(batch.requests[0].url,'https://example.test/payload');
    assert.equal(await e.completeNetwork(policy,batch.requests[0].sequence,{status:200,statusText:'OK',headers:[],body:Buffer.from('payload'),url:'https://example.test/payload',redirected:false}),true);
    assert.equal(await e.eval('answer'),'payload');
    await e.eval("fetch('https://other.test/secret').catch(e=>globalThis.denied=true)");
    const denied=await e.drainNetwork(policy);assert.equal(denied.requests.length,0);
    assert.equal(await e.eval('denied'),true);
  }finally{await m.close();}
});

test('length-framed pipe parser bounds allocation and handles partial frames in order',()=>{
  const limit=1024*1024,seen=[];
  const r=new HostFrameReader(limit,x=>seen.push(x));
  const a=encodeHostFrame({a:Buffer.from([1,2])},limit),b=encodeHostFrame({b:9},limit);
  const wire=Buffer.concat([a.header,a.body,b.header,b.body]);
  for(let i=0;i<wire.length;i+=3)r.push(wire.subarray(i,i+3));
  assert.deepEqual(seen,[{a:Buffer.from([1,2])},{b:9}]);
  const bad=Buffer.alloc(4);bad.writeUInt32BE(limit+1);
  assert.throws(()=>r.push(bad),code('host-message-limit'));
});
