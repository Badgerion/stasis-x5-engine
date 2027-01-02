import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createEngine,createHostSessionManager} from '../src/index.js';
import {createEventSourceTransport} from '../src/eventsource.js';

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,why,ms=16000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await sleep(25);}throw new Error('timed out '+why);}
async function fixture(){
  const attempts=[],streams=[];
  const server=http.createServer((req,res)=>{
    attempts.push({url:req.url,last:req.headers['last-event-id']??'',cookie:req.headers.cookie??'',auth:req.headers.authorization??''});
    if(req.url==='/redirect'){res.writeHead(302,{location:'/not-authorized'});res.end();return;}
    if(req.url==='/stop'){res.writeHead(204);res.end();return;}
    res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8'});res.flushHeaders();streams.push({url:req.url,res});
    if(req.url==='/events'){
      if(attempts.filter(x=>x.url==='/events').length===1)res.write(Buffer.concat([Buffer.from([239,187,191]),Buffer.from('id: 7\r\nevent: custom\r\ndata: first\r\n\r\n')]));
      else res.write('data: reconnected\n\nid: bad\0id\n\ndata: ignored invalid id\n\nid:\n\ndata: reset id\n\n: comment\nunknown: field\ndata:\n\n');
    }else if(req.url==='/overflow')res.write('data: 1\n\ndata: 2\n\ndata: 3\n\ndata: 4\n\n');
    else if(req.url==='/oversize')res.write('data: '+'a'.repeat(1000)+'\n\n');
    else if(req.url==='/active')res.write('data: live\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return {origin:'http://127.0.0.1:'+server.address().port,attempts,streams,close:async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));}};
}
const opts=(f,extra={})=>({documentUrl:f.origin+'/scratch',routes:['/events','/redirect','/stop','/overflow','/oversize','/active'],anonymousEventSource:true,allowLoopbackHttpForTests:true,maxStreamMs:30000,...extra});
const init=(url,extra='')=>`globalThis.events=[];globalThis.source=new EventSource(${JSON.stringify(url)}${extra});globalThis.original=source;source.onopen=()=>events.push(['open',source.readyState]);source.onmessage=e=>events.push(['message',e.data,e.lastEventId,e.origin,e instanceof MessageEvent]);source.addEventListener('custom',e=>events.push(['custom',e.data,e.lastEventId,e.origin]));source.onerror=()=>events.push(['error',source.readyState]);`;
async function consume(t,e,predicate,label){await until(async()=>{await t.service(e);return predicate(await e.eval('events'));},label);return await e.eval('events');}

test('real UTF8 SSE stream and callback cursor survive cold restore; explicit reconnect uses Last-Event-ID',async()=>{
  const f=await fixture(),t=createEventSourceTransport(opts(f,{allowReconnect:true,minRetryMs:10,maxRetryMs:1000}));
  const dir=mkdtempSync(join(tmpdir(),'stasis-eventsource-')),module=join(dir,'host.mjs');
  writeFileSync(module,'export function createHostOptions(){return {host:{actualHostPID:()=>process.pid}}}');
  const mgr=createHostSessionManager({maxActiveSessions:1,deadlineMs:15000,startupDeadlineMs:30000});let e;
  try{
    e=await mgr.create({hostModule:module});const pid1=await e.eval('actualHostPID()');
    await t.configure(e);
    await e.eval(init('/events'));
    assert.deepEqual(await e.eval('[source.readyState,source.withCredentials,source.CONNECTING,source.OPEN,source.CLOSED,source.url]'),[0,false,0,1,2,f.origin+'/events']);
    const first=await consume(t,e,ev=>ev.length===2,'first actual SSE');
    assert.deepEqual(first,[['open',1],['custom','first','7',f.origin]]);
    const snapshot=await e.snapshotFull();await e.close();e=null;
    const res=f.streams[0].res;
    res.write('id: 8\r\n\r\n');
    const utf=Buffer.from('data: cold 🌎\r\ndata: line2\r\n\r\n');
    const emoji=utf.indexOf(Buffer.from('🌎'));
    res.write(utf.subarray(0,emoji+2));await sleep(50);
    res.write(utf.subarray(emoji+2));await sleep(50);
    assert.equal(f.attempts.length,1);
    e=await mgr.restore(snapshot,{hostModule:module});const pid2=await e.eval('actualHostPID()');assert.notEqual(pid1,pid2);
    assert.deepEqual(await e.eval('[source===original,source.readyState,events]'),[true,1,first]);
    const after=await consume(t,e,ev=>ev.length===3,'cold split unicode');
    assert.deepEqual(after[2],['message','cold 🌎\nline2','8',f.origin,true]);
    assert.equal(after.filter(x=>x[0]==='custom').length,1);
    // A committed id-only block changes reconnect header without a message.
    res.write('retry: 12\r\nid: resume-9\r\n\r\ndata: unfinished');res.end();
    const again=await consume(t,e,ev=>ev.some(x=>x[0]==='message'&&x[1]===''),'explicit actual reconnect');
    assert.deepEqual(again.slice(3),[
      ['error',0],['open',1],
      ['message','reconnected','resume-9',f.origin,true],
      ['message','ignored invalid id','resume-9',f.origin,true],
      ['message','reset id','',f.origin,true],
      ['message','','',f.origin,true]
    ]);
    assert.deepEqual(f.attempts.map(x=>[x.url,x.last,x.cookie,x.auth]),[['/events','','',''],['/events','resume-9','','']]);
    assert.equal(await e.eval('source===original'),true);
    const second=await e.snapshotFull();
    await e.close();e=null;
    // Old cursor cannot replay delivered application callbacks or recreate a live socket.
    e=await mgr.restore(snapshot,{hostModule:module});const pid3=await e.eval('actualHostPID()');assert.notEqual(pid3,pid2);
    await t.service(e);
    assert.equal(await e.eval('source.readyState'),2);
    assert.equal((await e.eval('events')).filter(x=>x[0]==='custom').length,1);
    assert.equal(f.attempts.length,2);
    await e.close();e=null;
    e=await mgr.restore(second,{hostModule:module});t.revoke();await t.service(e);
    assert.equal(await e.eval('source.readyState'),2);
    assert.equal(t.stats().queuedBytes,0);
    console.log(JSON.stringify({result:'EVENTSOURCE_REAL_COLD_CONTINUATION_PASS',pids:[pid1,pid2,pid3],snapshotBytes:snapshot.length,secondBytes:second.length,connections:f.attempts.length,callbacks:again.length,lastEventIdHeader:f.attempts[1].last,revoked:true,stats:t.stats()}));
  }finally{t.revoke();if(e)await e.close();await mgr.close();await f.close();rmSync(dir,{recursive:true,force:true});}
});

test('no ambient EventSource I/O; exact route, credential, redirect, terminal status and queue limits',async()=>{
  const f=await fixture(),e=await createEngine(),t=createEventSourceTransport(opts(f,{maxQueueEvents:2,maxEventBytes:256}));
  try{
    await e.eval(init(f.origin+'/active'));await e.tick();
    assert.equal(await e.eval('source.readyState'),2);assert.equal(f.attempts.length,0);
    await t.configure(e);
    for(const [url,extra] of [['/not-authorized',''],['/active?different=1',''],[f.origin.replace('127.0.0.1','localhost')+'/active',''],['/active',',{withCredentials:true}']]){
      await e.eval(init(url,extra));await t.service(e);
      assert.equal(await e.eval('source.readyState'),2);
    }
    assert.equal(f.attempts.length,0);
    for(const url of ['/redirect','/stop','/overflow','/oversize']){
      await e.eval(init(url));await t.service(e);
      await consume(t,e,ev=>ev.some(x=>x[0]==='error'),url);
      assert.equal(await e.eval('source.readyState'),2);
    }
    assert.deepEqual(f.attempts.map(x=>x.url),['/redirect','/stop','/overflow','/oversize']);
    // Close cancels a genuine live stream without a fabricated error callback.
    await e.eval(init('/active'));
    await consume(t,e,ev=>ev.length===2,'live');
    const last=f.streams.at(-1).res;await e.eval('source.close()');await t.service(e);
    await until(()=>last.destroyed,'closed transport');
    assert.deepEqual(await e.eval('events.map(x=>x[0])'),['open','message']);
    assert.equal(await e.eval('source.readyState'),2);
    const replacement=createEventSourceTransport(opts(f,{scope:t.scope}));
    await assert.rejects(replacement.service(e),/authority mismatch/);replacement.revoke();
    t.revoke();
    await e.eval(init('/active'));await t.service(e);
    assert.equal(await e.eval('source.readyState'),2);
    assert.equal(f.attempts.filter(x=>x.url==='/active').length,1);
    console.log(JSON.stringify({result:'EVENTSOURCE_BOUNDED_POLICY_PASS',attempts:f.attempts.map(x=>x.url),stats:t.stats()}));
  }finally{t.revoke();e.dispose();await f.close();}
});

test('revocation between lease reservation and physical connect prevents egress',async()=>{
  const f=await fixture(),e=await createEngine(),t=createEventSourceTransport(opts(f));
  try{
    await t.configure(e);await e.eval(init('/active'));
    const wrapped={eval:async code=>{const result=e.eval(code);if(code.startsWith('globalThis.__stasisEventSourceLease('))t.revoke();return result;}};
    await t.service(wrapped);
    assert.equal(f.attempts.length,0);assert.equal(e.eval('source.readyState'),2);
  }finally{t.revoke();e.dispose();await f.close();}
});
