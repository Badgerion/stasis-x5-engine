// Real RFC6455 traffic through maintained Node/Undici WebSocket and the
// loopback-only Python websockets fixture. The retained host connection is
// outside the guest process, and an independent restore has no transport.
import assert from 'node:assert/strict';
import {fork,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const childPath=fileURLToPath(new URL('./websocket-loopback-guest.mjs',import.meta.url));
const serverPath=fileURLToPath(new URL('./websocket-loopback-server.py',import.meta.url));
if(typeof globalThis.WebSocket!=='function')throw new Error('Run on Node 22+ with maintained global WebSocket');
const notes=[],waiters=[];
function push(record){notes.push(record);for(let i=waiters.length-1;i>=0;i--)if(waiters[i].match(record)){const w=waiters.splice(i,1)[0];clearTimeout(w.t);w.resolve(record);}}
function untilNote(match){const found=notes.find(match);if(found)return Promise.resolve(found);return new Promise((resolve,reject)=>{const w={match,resolve,t:setTimeout(()=>reject(new Error('Fixture report timeout')),15000)};waiters.push(w);});}
function guest(){
 const child=fork(childPath,[],{execArgv:[],stdio:['ignore','ignore','inherit','ipc']});let seq=0;const pending=new Map();
 child.on('message',result=>{const p=pending.get(result.request);if(!p)return;pending.delete(result.request);clearTimeout(p.t);if(result.error)p.reject(new Error(result.error+'\n'+result.stack));else p.resolve(result.value);});
 child.on('exit',(code,signal)=>{for(const p of pending.values()){clearTimeout(p.t);p.reject(new Error(`Guest exited ${code}/${signal}`));}pending.clear();});
 return {pid:child.pid,call(kind,...args){return new Promise((resolve,reject)=>{const request=++seq,t=setTimeout(()=>{pending.delete(request);reject(new Error('Guest request timeout: '+kind));},45000);pending.set(request,{resolve,reject,t});child.send({request,kind,args});});},async stop(){if(child.exitCode!==null||child.signalCode!==null)return;await this.call('dispose');const exited=new Promise(resolve=>child.once('exit',resolve));child.disconnect();await exited;},kill(){child.kill('SIGKILL');}};
}
let server,ws,a,b,lost;const tmp=mkdtempSync(join(tmpdir(),'stasis-websocket-loopback-'));
const received=[],actual=[];let sequence=0;
function enqueue(value){actual.push({...value,sequence:++sequence});}
async function take(type){const deadline=Date.now()+15000;while(!actual.length){if(Date.now()>deadline)throw new Error('WebSocket event timeout: '+type);await new Promise(r=>setTimeout(r,10));}const event=actual.shift();assert.equal(event.type,type);return event;}
async function send(op){assert.equal(op.kind,'send');received.push(op.operationId);ws.send(op.encoding==='base64'?Buffer.from(op.payload,'base64'):op.payload);}
try{
 server=spawn('python3',['-u',serverPath],{stdio:['ignore','pipe','inherit']});
 createInterface({input:server.stdout}).on('line',line=>push(JSON.parse(line)));
 const info=await untilNote(x=>x.ready),doc=info.origin+'/app',url='ws://127.0.0.1:'+info.ready+'/echo';
 const snapshot=join(tmp,'tab.bin');a=guest();const pid1=await a.call('init',doc,url);
 await a.call('eval',`globalThis.ws=new WebSocket(${JSON.stringify(url)},'stasis.test');globalThis.same=ws;globalThis.events=[];ws.binaryType='arraybuffer';ws.onopen=()=>{events.push('open');ws.send('first')};ws.onmessage=e=>{if(typeof e.data==='string'){events.push(e.data);ws.send(new Uint8Array([0,42,255]))}else{const bytes=Array.from(new Uint8Array(e.data));events.push(bytes);if(bytes.length===3)ws.send(new Blob(['third']));else ws.close(1000,'done')}};ws.onerror=()=>events.push('error');ws.onclose=e=>events.push([e.code,e.reason,e.wasClean]);`);
 const initial=await a.call('drain');assert.equal(initial.length,1);const connect=initial[0];assert.equal(connect.kind,'open');
 // Only this exact authorized local operation constructs the real socket.
 ws=new WebSocket(connect.url,{protocols:connect.protocols,headers:{origin:connect.origin}});ws.binaryType='arraybuffer';
 ws.addEventListener('open',()=>enqueue({type:'open',protocol:ws.protocol,extensions:ws.extensions}));
 ws.addEventListener('message',e=>enqueue(typeof e.data==='string'?{type:'message',encoding:'text',payload:e.data}:{type:'message',encoding:'base64',payload:Buffer.from(e.data).toString('base64')}));
 ws.addEventListener('error',()=>enqueue({type:'failure'}));ws.addEventListener('close',e=>enqueue({type:'close',code:e.code,reason:e.reason,wasClean:e.wasClean}));
 assert.equal(await a.call('event',1,await take('open')),true);
 const first=(await a.call('drain'))[0];assert.equal(first.payload,'first');await send(first);const firstEcho=await take('message');assert.equal(firstEcho.payload,'first');
 // The peer accepted a message, but its acknowledgement and response are
 // not yet delivered into the guest. Freeze with the send still leased.
 assert.equal((await a.call('pending')).operations[0].state,'leased');assert.equal(await a.call('eval','ws.bufferedAmount'),5);
 const frozen=await a.call('snapshot',snapshot);await a.stop();
 b=guest();const pid2=await b.call('restore',doc,url,snapshot);assert.notEqual(pid1,pid2);assert.equal(await b.call('eval','same===ws&&ws.readyState===1'),true);
 assert.deepEqual(await b.call('eval','events'),['open']);assert.deepEqual(await b.call('drain'),[]);assert.equal((await b.call('pending')).operations[0].operationId,first.operationId);
 assert.equal(await b.call('ack',first.id),true);assert.equal(await b.call('event',1,firstEcho),true);assert.equal(await b.call('event',1,firstEcho),false);
 const second=(await b.call('drain'))[0];assert.equal(second.payload,'ACr/');await send(second);const binaryEcho=await take('message');assert.equal(binaryEcho.payload,'ACr/');assert.equal(await b.call('ack',second.id),true);assert.equal(await b.call('event',1,binaryEcho),true);
 const third=(await b.call('drain'))[0];assert.equal(third.payload,'dGhpcmQ=');await send(third);const blobEcho=await take('message');assert.equal(blobEcho.payload,'dGhpcmQ=');assert.equal(await b.call('ack',third.id),true);assert.equal(await b.call('event',1,blobEcho),true);
 const final=(await b.call('drain'))[0];assert.equal(final.kind,'close');ws.close(final.code,final.reason);assert.equal(await b.call('ack',final.id),true);assert.equal(await b.call('event',1,await take('close')),true);
 assert.deepEqual(await b.call('eval','events'),['open','first',[0,42,255],[116,104,105,114,100],[1000,'done',true]]);await untilNote(x=>x.closed===1);assert.equal(notes.filter(x=>x.connect).length,1);assert.deepEqual(notes.filter(x=>x.message).map(x=>x.text??x.binary),['first','ACr/','dGhpcmQ=']);assert.equal(new Set(received).size,3);
 // A separate cold branch without retained host connection must explicitly
 // fail; it may never re-dispatch the leased first message or open afresh.
 lost=guest();const pid3=await lost.call('restore',doc,url,snapshot);assert.notEqual(pid3,pid2);assert.deepEqual(await lost.call('drain'),[]);assert.equal(await lost.call('interrupt',1),true);assert.deepEqual(await lost.call('eval','events'),['open','error',[1006,'',false]]);assert.deepEqual(await lost.call('pending'),{sockets:[],operations:[]});
 assert.equal(notes.filter(x=>x.connect).length,1);
 console.log(JSON.stringify({result:'ACTUAL_WEBSOCKET_LOOPBACK_COLD_CONTINUATION_PASS',pid1,pid2,pid3,...frozen,connectionCount:1,actualMessages:notes.filter(x=>x.message).length,leasedOperationRetained:true,lostTransportExplicit:true,originVerified:notes.find(x=>x.connect).origin===info.origin}));
 await b.stop();await lost.stop();
}finally{a?.kill();b?.kill();lost?.kill();try{ws?.close();}catch{}server?.kill('SIGTERM');rmSync(tmp,{recursive:true,force:true});}
