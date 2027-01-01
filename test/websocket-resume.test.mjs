import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,WebSocketPolicy,NetworkPolicy} from '../src/index.js';
const doc='https://example.test/app',url='wss://example.test/echo';
const policy=(scope='tab')=>new WebSocketPolicy(doc,scope).allowURL(url);
const open=(sequence=1,protocol='chat')=>({sequence,type:'open',protocol,extensions:''});
const close=(sequence,code=1000,reason='done',wasClean=true)=>({sequence,type:'close',code,reason,wasClean});
const event=(sequence,payload,encoding='text')=>({sequence,type:'message',encoding,payload});

test('WebSocket main API rejects invalid URL/protocol, denies unconfigured sockets asynchronously, and uses real EventTarget semantics',async()=>{
 const e=await createEngine();
 try{
   assert.deepEqual(e.eval(`(()=>{const bad=[];for(const args of [[],['ftp://example.test/x'],['wss://example.test/x#'],['wss://u:p@example.test/'],['wss://example.test/',['bad protocol']],['wss://example.test/',['chat','chat']]])try{new WebSocket(...args);bad.push('unexpected')}catch(e){bad.push(e.name)}return bad})()`),['TypeError','SyntaxError','SyntaxError','SyntaxError','SyntaxError','SyntaxError']);
   e.eval(`globalThis.ws=new WebSocket('https://example.test:443/echo');globalThis.seen=[];ws.addEventListener('error',e=>seen.push(e.target===ws?'error':'wrong'));ws.onclose=e=>seen.push([e instanceof CloseEvent,e.code,e.wasClean,ws.readyState]);`);
   assert.equal(e.eval('ws.url'),url);assert.equal(e.eval('ws.readyState'),0);
   assert.equal(e.eval(`try{ws.send('hello')}catch(e){e.name}`),'InvalidStateError');assert.equal(e.eval(`try{ws.close(1006)}catch(e){e.name}`),'InvalidAccessError');
   assert.equal(e.eval(`try{ws.close(1000,'é'.repeat(62))}catch(e){e.name}`),'SyntaxError');
   assert.deepEqual(e.eval('seen'),[]);e.tick();assert.deepEqual(e.eval('seen'),['error',[true,1006,false,3]]);
   assert.equal(e.eval('ws instanceof EventTarget'),true);assert.equal(e.eval('ws.CLOSED'),3);
 }finally{e.dispose();}
});

test('WebSocket trusted exact URL and scope gate, mixed content, worker denial and revoked restore authorization',async()=>{
 assert.throws(()=>new WebSocketPolicy(doc,'tab').allowURL('ws://example.test/echo'),/mixed content/);
 const e=await createEngine(),p=policy();let restored;
 try{
   e.configureNetwork(new NetworkPolicy(doc,'tab'));e.configureWebSocket(p);
   assert.throws(()=>e.configureWebSocket(new WebSocketPolicy('https://other.test/','tab')),/differs/);
   e.eval(`globalThis.denied=new WebSocket('wss://example.test/other');globalThis.deniedEvents=[];denied.onerror=()=>deniedEvents.push('error');denied.onclose=e=>deniedEvents.push(e.code);`);
   assert.deepEqual(e.drainWebSocket(p),[]);assert.deepEqual(e.eval('deniedEvents'),['error',1006]);
   e.eval(`globalThis.ws=new WebSocket('/echo',['chat']);globalThis.seen=[];ws.onclose=e=>seen.push(e.code);`);
   const op=e.drainWebSocket(p);assert.equal(op.length,1);assert.equal(op[0].url,url);assert.equal(op[0].id,2);
   assert.throws(()=>e.drainWebSocket(policy('other')),/scope\/document/);assert.throws(()=>e.deliverWebSocket(p,2,open(2)),/sequence mismatch/);
   assert.throws(()=>e.deliverWebSocket(p,2,open(1,'not-offered')),/invalid WebSocket open/);
   const snapshot=e.snapshotFull();restored=await restoreEngine(snapshot);assert.deepEqual(restored.drainWebSocket(p),[]);
   const revoked=new WebSocketPolicy(doc,'tab');assert.deepEqual(restored.pendingWebSocket(revoked).sockets,[{socketId:2,connectionId:'tab:ws:socket:2',authorized:false}]);
   assert.throws(()=>restored.deliverWebSocket(revoked,2,open()),/configuration does not match/);assert.throws(()=>restored.drainWebSocket(revoked),/configuration does not match/);assert.equal(restored.interruptWebSocket(revoked,2),true);assert.deepEqual(restored.eval('seen'),[1006]);
   e.eval(`globalThis.workerResult=null;globalThis.w=new Worker(URL.createObjectURL(new Blob([\"try{new WebSocket('wss://example.test/echo');postMessage('unexpected')}catch(e){postMessage('denied:'+e.name)}\"])));w.onmessage=e=>workerResult=e.data;`);
   for(let i=0;i<8;i++)e.tick();assert.match(e.eval('workerResult'),/^denied:/);assert.equal(e.pendingWebSocket(p).sockets.length,1);
 }finally{restored?.dispose();e.dispose();}
});

test('WebSocket text, bytes, Blob, event order and operation lease survive restore without replay',async()=>{
 const p=policy();let e=await createEngine();
 try{
   e.configureWebSocket(p);
   e.eval(`globalThis.ws=new WebSocket('wss://example.test/echo','chat');globalThis.same=ws;globalThis.events=[];ws.onopen=()=>{events.push('open');ws.send('hé');const a=new Uint8Array([9,1,2,3]);ws.send(a.subarray(1,3));a[1]=99;ws.send(new Blob([new Uint8Array([4,5])]))};ws.onmessage=e=>{if(typeof e.data==='string')events.push(e.data);else if(e.data instanceof ArrayBuffer)events.push(Array.from(new Uint8Array(e.data)));else e.data.arrayBuffer().then(v=>events.push(Array.from(new Uint8Array(v))))};ws.onclose=e=>events.push([e.code,e.reason,e.wasClean]);`);
   assert.equal(e.deliverWebSocket(p,1,open()),false,'cannot open without a claimed connection');
   const connection=e.drainWebSocket(p);assert.equal(connection[0].kind,'open');assert.equal(e.deliverWebSocket(p,1,open()),true);
   assert.equal(e.deliverWebSocket(p,1,open()),false);assert.equal(e.eval('ws.protocol'),'chat');assert.equal(e.eval('ws.bufferedAmount'),7);
   const ops=e.drainWebSocket(p);assert.deepEqual(ops.map(o=>[o.kind,o.encoding,o.payload,o.bytes]),[['send','text','hé',3],['send','base64','AQI=',2],['send','base64','BAU=',2]]);
   assert.equal(e.acknowledgeWebSocket(p,ops[0].id),true);assert.equal(e.acknowledgeWebSocket(p,ops[0].id),false);assert.equal(e.eval('ws.bufferedAmount'),4);
   assert.equal(e.deliverWebSocket(p,1,event(2,'echo')),true);
   const snapshot=e.snapshotFull();e.dispose();e=await restoreEngine(snapshot);
   assert.equal(e.eval('ws===same'),true);assert.equal(e.eval('ws.bufferedAmount'),4);assert.deepEqual(e.eval('events'),['open','echo']);assert.deepEqual(e.drainWebSocket(p),[]);
   assert.deepEqual(e.pendingWebSocket(p).operations.map(o=>[o.id,o.state]),[[ops[1].id,'leased'],[ops[2].id,'leased']]);
   assert.throws(()=>e.deliverWebSocket(p,1,event(4,'gap')),/sequence mismatch/);assert.equal(e.deliverWebSocket(p,1,event(2,'replay')),false);
   assert.throws(()=>e.deliverWebSocket(p,1,event(3,'A===','base64')),/binary payload/);assert.throws(()=>e.deliverWebSocket(p,1,event(3,'AR==','base64')),/binary payload/);
   assert.equal(e.deliverWebSocket(p,1,event(3,'AQI=','base64')),true);assert.deepEqual(e.eval('events'),['open','echo',[1,2]]);
   e.eval(`ws.binaryType='arraybuffer';ws.binaryType='bogus'`);assert.equal(e.eval('ws.binaryType'),'arraybuffer');assert.equal(e.deliverWebSocket(p,1,event(4,'BAU=','base64')),true);assert.deepEqual(e.eval('events'),['open','echo',[1,2],[4,5]]);
   assert.equal(e.acknowledgeWebSocket(p,ops[1].id),true);assert.equal(e.acknowledgeWebSocket(p,ops[2].id),true);assert.equal(e.eval('ws.bufferedAmount'),0);
   e.eval(`ws.send('continued');ws.close(1000,'done');ws.send('discarded');`);assert.equal(e.eval('ws.readyState'),2);
   const after=e.drainWebSocket(p);assert.deepEqual(after.map(x=>x.kind),['send','close']);assert.equal(after[0].payload,'continued');assert.equal(after[1].code,1000);
   assert.equal(e.acknowledgeWebSocket(p,after[0].id),true);assert.equal(e.acknowledgeWebSocket(p,after[1].id),true);assert.equal(e.deliverWebSocket(p,1,close(5)),true);assert.deepEqual(e.eval('events').at(-1),[1000,'done',true]);assert.equal(e.eval('ws.readyState'),3);assert.equal(e.deliverWebSocket(p,1,close(5)),false);assert.deepEqual(e.pendingWebSocket(p),{sockets:[],operations:[]});
 }finally{e.dispose();}
});

test('WebSocket bounded queues and explicit lost transport interruption do not replay mutations',async()=>{
 const p=policy();let e=await createEngine();
 try{
   e.configureWebSocket(p);e.eval(`globalThis.ws=new WebSocket('wss://example.test/echo');globalThis.events=[];ws.onerror=()=>events.push('error');ws.onclose=e=>events.push(e.code);`);
   e.drainWebSocket(p);e.deliverWebSocket(p,1,open(1,''));
   assert.equal(e.eval(`try{ws.send('x'.repeat(1048577))}catch(e){e.name}`),'QuotaExceededError');
   e.eval(`for(let i=0;i<64;i++)ws.send('x')`);assert.equal(e.eval(`try{ws.send('x')}catch(e){e.name}`),'QuotaExceededError');
   let leased=0;for(let i=0;i<4;i++)leased+=e.drainWebSocket(p).length;assert.equal(leased,64);assert.equal(e.eval('ws.bufferedAmount'),64);
   let snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap);assert.deepEqual(e.drainWebSocket(p),[]);assert.equal(e.pendingWebSocket(p).operations.length,64);
   assert.equal(e.interruptWebSocket(p,1),true);assert.equal(e.interruptWebSocket(p,1),false);assert.deepEqual(e.eval('events'),['error',1006]);assert.deepEqual(e.pendingWebSocket(p),{sockets:[],operations:[]});assert.equal(e.eval('ws.readyState'),3);
   e.eval(`globalThis.more=Array.from({length:8},()=>new WebSocket('wss://example.test/echo'));`);assert.equal(e.eval(`try{new WebSocket('wss://example.test/echo')}catch(e){e.name}`),'QuotaExceededError');
   e.eval('more[0].close()');e.tick();assert.equal(e.eval('more[0].readyState'),3);assert.equal(e.drainWebSocket(p).length,7);
 }finally{e.dispose();}
});

test('isolated iframe cannot acquire or leak the main realm WebSocket connection capability',async()=>{
 const e=await createEngine(),p=policy();
 try{
   e.configureNetwork(new NetworkPolicy(doc,'tab'));e.configureWebSocket(p);
   e.eval(`globalThis.frameMessages=[];addEventListener('message',e=>frameMessages.push(e.data));const f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts');f.srcdoc=\"<script>try{new WebSocket('wss://example.test/echo');parent.postMessage('unexpected','*')}catch(e){parent.postMessage(['denied',e.name,typeof __stasisWebSocketDrain],'*')}</script>\";document.body.append(f);`);
   for(let i=0;i<8;i++)e.tick();assert.deepEqual(e.eval('frameMessages'),[['denied','SecurityError','undefined']]);assert.deepEqual(e.drainWebSocket(p),[]);
 }finally{e.dispose();}
});
