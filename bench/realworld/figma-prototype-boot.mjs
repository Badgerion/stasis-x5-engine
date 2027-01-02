// Actual anonymous official prototype app: bounded original assets, no access bypass.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const {createEngine,NetworkPolicy,moduleResolverHostEntry,WebSocketPolicy}=await import(process.env.STASIS_ENGINE_ROOT?pathToFileURL(path.join(process.env.STASIS_ENGINE_ROOT,'src/index.js')).href:'../../src/index.js');
const d=path.resolve('realworld-results/figma-proto'),m=JSON.parse(fs.readFileSync(path.join(d,'manifest.json'),'utf8'));
const sha=b=>createHash('sha256').update(b).digest('hex'),url='https://www.figma.com/proto/nrPSsILSYjesyc5UHjYYa4/Embed-Kit-2.0-examples?node-id=5-3';
if(m.url!==url)throw Error('Unapproved prototype URL');
const html=fs.readFileSync(path.join(d,'page.html'));if(sha(html)!==m.htmlSha)throw Error('HTML capture mismatch');
function source(u){const a=m.assets[u];if(!a)return null;const p=new URL(u);if(p.origin!=='https://www.figma.com'||!p.pathname.startsWith('/webpack-artifacts/assets/')||p.search||p.hash)throw Error('Unapproved asset');const bytes=fs.readFileSync(path.join(d,a.file+'.decoded'));if(bytes.length!==a.bytes||sha(bytes)!==a.sha256)throw Error('Capture hash mismatch');return bytes.toString('utf8')}
const socketDiagnostic=process.env.STASIS_FIGMA_WS_DIAGNOSTIC==='1';
const traceActual=process.env.STASIS_FIGMA_TRACE_ACTUAL==='1',inlineOnly=process.env.STASIS_FIGMA_INLINE_ONLY==='1';
if((traceActual||inlineOnly)&&!socketDiagnostic)throw Error('Trace diagnostics require redacted empty socket policy mode');
const dictionaryReplay=process.env.STASIS_FIGMA_DICTIONARY_REPLAY==='1';
const dictionaryURL='https://www.figma.com/webpack-artifacts/assets/prototype_app-ce236c81f5c12ed7.min.en.json';
const dictionarySha='5cdda81b0a419bb81a17b20d1be26e23bcbf7237343d3d64376fa0b595a996ad';
let dictionaryBytes=null;
if(dictionaryReplay){
 if(!traceActual||!socketDiagnostic||inlineOnly||!html.toString('utf8').match(/<link\b[^>]*\bid="englishDictionaryUrl"[^>]*>/)?.[0]?.includes('href="'+dictionaryURL.replaceAll('/','&#47;')+'"'))throw Error('Dictionary replay requires exact captured document and redacted diagnostic mode');
 dictionaryBytes=fs.readFileSync(path.join(d,'english-dictionary.decoded'));
 if(dictionaryBytes.length!==2687443||sha(dictionaryBytes)!==dictionarySha)throw Error('Immutable dictionary capture digest or size mismatch');
}

const publicWasmCandidates=[...new Set(html.toString('utf8').match(/https:\/\/static\.figma\.com\/fullscreen\/[a-f0-9]{40}\/(?:prototype-lib|fullscreen-wasm|render-worker-wasm)\/compiled_wasm\.wasm/g)||[])];
const publicGlueCandidates=[...new Set(html.toString('utf8').match(/https:\/\/static\.figma\.com\/fullscreen\/[a-f0-9]{40}\/(?:prototype-lib|fullscreen-wasm|render-worker-wasm)\/compiled_wasm\.js/g)||[])];
const glueReplay=process.env.STASIS_FIGMA_GLUE_REPLAY==='1';
const glueURL='https://static.figma.com/fullscreen/e3338e0f8200840f25d8a19296c2c008ddfb5127/prototype-lib/compiled_wasm.js';
const glueSha='ed7a69e3f17be2eabd47a49153bf8f0085e727d3e8b0b92026b546f8b70e76de';
let glueSource=null;
if(glueReplay){
 if(!traceActual||!socketDiagnostic||inlineOnly||!publicGlueCandidates.includes(glueURL))throw Error('Renderer glue replay requires exact captured literal and redacted diagnostic mode');
 const bytes=fs.readFileSync(path.join(d,'prototype-glue.decoded.js'));
 if(bytes.length!==1362998||sha(bytes)!==glueSha)throw Error('Renderer glue capture digest or size mismatch');
 glueSource=bytes.toString('utf8');
}
const chunksReplay=process.env.STASIS_FIGMA_CHUNKS_REPLAY==='1';
const approvedChunkCaptures=[
 ['20849-5ffb1a33cdffba9a.min.js',1783,'9569989979641104756302cd55b819e7151b2d9cbb145e7a9bd679b3f5b39ec3'],
 ['29348-f35020fb80fe8e59.min.js',92290,'acc1b9d7dae38ec50be75e1a0ea8792311bc895e623d9886e74ffb48c00f44d6']
];
const chunkSources=new Map();
if(chunksReplay){
 if(!traceActual||!socketDiagnostic||inlineOnly||!dictionaryReplay||!glueReplay)throw Error('Captured chunk replay requires all redacted prerequisite modes');
 for(const [name,length,digest] of approvedChunkCaptures){
   const bytes=fs.readFileSync(path.join(d,name+'.decoded'));
   if(bytes.length!==length||sha(bytes)!==digest)throw Error('Static chunk capture digest or size mismatch');
   chunkSources.set('https://www.figma.com/webpack-artifacts/assets/'+name,{source:bytes.toString('utf8'),sha256:digest});
 }
}
const importShimReplay=process.env.STASIS_FIGMA_IMPORT_SHIM_REPLAY==='1';
const importShimURL='https://static.figma.com/fullscreen/5f1fc19880ac1cdc3828da08f977f93e36abfac8/import/import.shim.js';
if(importShimReplay){
 if(!chunksReplay)throw Error('Import shim replay requires all immutable prerequisites');
 const bytes=fs.readFileSync(path.join(d,'import-shim.decoded'));
 const digest='e98943125c1c341297ae743bd37374fa3d679294e28774c7bf49119aa00accdd';
 if(bytes.length!==3983||sha(bytes)!==digest)throw Error('Immutable import shim capture mismatch');
 chunkSources.set(importShimURL,{source:bytes.toString('utf8'),sha256:digest});
}
const rendererReplay=process.env.STASIS_FIGMA_RENDERER_WASM_REPLAY==='1';
const rendererURL='https://static.figma.com/fullscreen/e3338e0f8200840f25d8a19296c2c008ddfb5127/prototype-lib/compiled_wasm.wasm';
const rendererSha='825d70ac2362a4942c6cb2dea7c4eda1bc0df2b46f2f01702f51b5fccfcc9e7d';
let rendererBytes=null,rendererMemoryMiB=512;
if(rendererReplay){
 if(!traceActual||!socketDiagnostic||inlineOnly||!chunksReplay||!publicWasmCandidates.includes(rendererURL))throw Error('Renderer replay requires exact captured document and all prerequisite modes');
 rendererBytes=fs.readFileSync(path.join(d,'prototype-wasm.decoded'));
 if(rendererBytes.length!==30411604||sha(rendererBytes)!==rendererSha)throw Error('Original renderer capture digest or size mismatch');
 const cors=fs.readFileSync(path.join(d,'prototype-wasm.cors-head'),'utf8').toLowerCase();
 const capturedHeaders=fs.readFileSync(path.join(d,'prototype-wasm.headers'),'utf8').toLowerCase();
 if(!cors.includes('http/2 200')||!cors.includes('content-type: application/wasm')||
    !cors.includes('access-control-allow-origin: https://www.figma.com')||
    !cors.includes('etag: "083bb83c608e636b8324547bd52b62f1"')||!capturedHeaders.includes('etag: "083bb83c608e636b8324547bd52b62f1"'))throw Error('Actual renderer CORS/head capture does not match binary');
 rendererMemoryMiB=Number(process.env.STASIS_FIGMA_RENDERER_MAX_MEMORY_MIB);
 if(!Number.isInteger(rendererMemoryMiB)||rendererMemoryMiB<768||rendererMemoryMiB>1536)throw Error('Renderer replay requires explicit 768–1536 MiB outer guest admission');
}
function publicStaticModule(u){
 if(publicGlueCandidates.includes(u)||(importShimReplay&&u===importShimURL))return u;
 if(/^https:\/\/www\.figma\.com\/webpack-artifacts\/assets\/[A-Za-z0-9_-]+-[a-f0-9]{16}\.min\.js$/.test(u))return u;
 return null;
}

// The diagnostic grants no external socket authority. Report attempts
// using only protocol, known public parent domain, route shape and counts.
function classifyAttempt(value){
 try{const u=new URL(value),domain=u.hostname==='figma.com'||u.hostname.endsWith('.figma.com')?'figma.com':u.hostname==='figma.net'||u.hostname.endsWith('.figma.net')?'figma.net':'[other-host]',known=new Set(['ws','websocket','socket','multiplayer','api','sync','connect','webpack-artifacts','assets','fullscreen','prototype-lib','fullscreen-wasm','render-worker-wasm','compiled_wasm.js','compiled_wasm.wasm','proto','prototype','file','files','design','document','session','token','user','users','embed','preview','bootstrap','render','shapes','file_data','file-data','file_version','file-version','logging','analytics','goals','flags','datadog','statsig','launchdarkly','font','fonts','static','cdn','wasm']);return {scheme:u.protocol,domain,route:u.pathname.split('/').map(p=>!p?'':known.has(p.toLowerCase())?p.toLowerCase():'[segment]').join('/'),queryCount:[...u.searchParams].length,publicImmutableFullscreen: /^https:\/\/static\.figma\.com\/fullscreen\/[a-f0-9]{40}\/[A-Za-z0-9_-]{1,50}\/[A-Za-z0-9_.-]{1,80}\.js$/.test(value)?value:null,publicImmutableChunk: /^https:\/\/www\.figma\.com\/webpack-artifacts\/assets\/[A-Za-z0-9_-]+-[a-f0-9]{16}\.min\.js$/.test(value)?value:null,staticFileType:/\.(js|wasm|json|png|svg|woff2?)$/.exec(u.pathname)?.[1]||null};}catch{return {scheme:'invalid',domain:'[redacted]',route:'[redacted]',queryCount:0};}
}
function protect(value){return socketDiagnostic?String(value).replace(/(?:wss?|https?):\/\/[^\s'"<>]+/gi,raw=>{if(m.assets[raw]||raw===url)return raw;const stackFrame=/^(https:\/\/www\.figma\.com\/webpack-artifacts\/assets\/[A-Za-z0-9._-]+\.js)(?::[0-9]+){1,2}[),;]?$/.exec(raw);if(stackFrame&&m.assets[stackFrame[1]])return raw;const u=classifyAttempt(raw);return `${u.scheme}//${u.domain}${u.route}[query-count:${u.queryCount}]`; }):String(value);}
const report={engine:'actual packaged WASM',url,pid:process.pid,steps:[],scripts:[],moduleRequests:[],network:[],sockets:[],socketDiagnostic,traceActual,inlineOnly,dictionaryReplay,glueReplay,chunksReplay,rendererReplay,rendererMemoryMiB,capturedRendererCompletions:[],capturedDictionaryCompletions:[],outcome:'NOT_PROVEN'};
const host=moduleResolverHostEntry(u=>{const capturedGlue=glueSource!==null&&u===glueURL;const chunk=chunkSources.get(u);const s=capturedGlue?glueSource:chunk?chunk.source:source(u);report.moduleRequests.push({...(socketDiagnostic&&!m.assets[u]?{attempt:classifyAttempt(u),...(publicStaticModule(u)?{verifiedStaticURLShape:publicStaticModule(u)}:{})}:{url:new URL(u).origin+new URL(u).pathname}),served:s!==null,bytes:s?Buffer.byteLength(s):0,...(capturedGlue?{sha256:glueSha}:chunk?{sha256:chunk.sha256}:{})});return s});
let e;const policy=new NetworkPolicy(url,'figma-proto-public');
if(rendererBytes)policy.allowLargeBinaryResource(rendererURL,rendererBytes.length,rendererSha);
const wsPolicy=socketDiagnostic?new WebSocketPolicy(url,'figma-proto-public'):null,seenSockets=new Set();
function progress(){if(socketDiagnostic){if(traceActual)readTrace();fs.writeFileSync(path.join(d,rendererReplay?'renderer-progress.json':chunksReplay?'chunks-progress.json':glueReplay?'glue-progress.json':dictionaryReplay?'dictionary-progress.json':inlineOnly?'ws-inline-progress.json':traceActual?'ws-stack-progress.json':'ws-boot-progress.json'),JSON.stringify(report,null,2));}}
const inspect=()=>{const result=e.eval(`({title:document.title,nodes:document.querySelectorAll('*').length,canvas:Array.from(document.querySelectorAll('canvas')).map(c=>({width:c.width,height:c.height,className:String(c.className).slice(0,100)})),unsupported:globalThis.isUnsupportedBrowser,supported:typeof isSupportedBrowser==='function'?isSupportedBrowser():null,location:location.href,readyState:document.readyState,text:document.body?.innerText?.slice(0,300),logs:globalThis.__figmaProbeLogs?.slice(-20)||[],rejections:__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason).slice(0,400))})`);if(socketDiagnostic){result.logs=result.logs.map(v=>v.map(protect));result.rejections=result.rejections.map(protect);result.text=protect(result.text||'');result.location=protect(result.location||'');}return result;};
function step(name,fn){const t=performance.now();try{const v=fn();report.steps.push({name,ms:Math.round(performance.now()-t)});return v}catch(x){report.steps.push({name,ms:Math.round(performance.now()-t),error:protect(x).slice(0,500)});return null}}
function run(es){const entries=es.map(({index,kind,src,code})=>({index,kind,src,code:src?source(src):code}));const r=step('scripts '+entries.map(x=>x.index).join(','),()=>e.runScripts(entries,url));if(r){for(const item of r)if(item.error)item.error=protect(item.error);report.scripts.push(...r);}console.error('scripts',entries.map(x=>x.index),JSON.stringify(r)?.slice(0,1200));progress();return r}
function installTrace(){
 if(!traceActual)return;
 // Observe but never alter the real classic script and fetch outcomes. Only
 // exact literal anonymous static WASM artifacts in the original HTML may
 // enter a local capture candidate list. No other full URL or session data.
 e.eval(`(()=>{const candidates=new Set(${JSON.stringify(publicWasmCandidates)});globalThis.__figmaClassicErrors=[];globalThis.__figmaStaticWasmAttempts=[];globalThis.__figmaWasmCalls=[];globalThis.__figmaWasmSettled=[];
 const wasm=globalThis.WebAssembly;
 for(const key of ['compile','compileStreaming','instantiate','instantiateStreaming']){
  const d=Object.getOwnPropertyDescriptor(wasm,key);
  if(!d||typeof d.value!=='function'||!d.writable)continue;
  const original=d.value;
  Object.defineProperty(wasm,key,{...d,value:new Proxy(original,{apply(target,self,args){
    if(__figmaWasmCalls.length<32){
      let importNamespaceCount=null,namespaceAEntryCount=null;
      try{const imports=args[1];if(imports&&typeof imports==='object'&&Object.getPrototypeOf(imports)===Object.prototype){
        importNamespaceCount=Object.keys(imports).length;
        const a=Object.getOwnPropertyDescriptor(imports,'a')?.value;
        if(a&&typeof a==='object'&&Object.getPrototypeOf(a)===Object.prototype)namespaceAEntryCount=Object.keys(a).length;
      }}catch(_){}
      __figmaWasmCalls.push({method:key,argc:args.length,inputType:typeof args[0],importNamespaceCount,namespaceAEntryCount});
    }
    const result=Reflect.apply(target,self,args);
    if(result&&typeof result.then==='function')Promise.prototype.then.call(result,value=>{try{__figmaWasmSettled.push({method:key,state:"fulfilled",exportCount:value instanceof WebAssembly.Module?WebAssembly.Module.exports(value).length:value instanceof WebAssembly.Instance?Object.keys(value.exports).length:value?.instance instanceof WebAssembly.Instance?Object.keys(value.instance.exports).length:null});}catch(err){__figmaWasmSettled.push({method:key,state:"observer-error",reason:String(err)});}},error=>{__figmaWasmSettled.push({method:key,state:"rejected",reason:String(error).slice(0,300)});});
    return result;
  }})});
 }
 const originalClassic=__stasisEvalClassicSource,originalFetch=globalThis.fetch;globalThis.__stasisEvalClassicSource=function(...args){try{return Reflect.apply(originalClassic,this,args)}catch(err){if(__figmaClassicErrors.length<30)__figmaClassicErrors.push({filename:String(args[1]||''),error:String(err),stack:String(err.stack||'').slice(0,3000)});throw err}};globalThis.fetch=function(...args){const arg=args[0];try{const u=typeof arg==='string'?arg:arg instanceof URL?arg.href:arg instanceof Request?arg.url:null;if(candidates.has(u)&&__figmaStaticWasmAttempts.length<8)__figmaStaticWasmAttempts.push(u)}catch(_){}return Reflect.apply(originalFetch,this,args)};})()`);
}
function readTrace(){if(traceActual&&e){report.classicErrors=e.eval('globalThis.__figmaClassicErrors||[]').map(x=>({filename:protect(x.filename),error:protect(x.error),stack:protect(x.stack)}));report.staticWasmAttempts=e.eval('globalThis.__figmaStaticWasmAttempts||[]').filter(u=>publicWasmCandidates.includes(u));report.rendererBoundary=e.eval(`(()=>{const p=globalThis.FULLSCREEN_PRELOADS,keys=['compiledWasm','wasmResponse','compileWasmStart','compileWasmEndPromise','js'];return {glueFactory:typeof globalThis.executeFullscreenEmscriptenCode,preloadFields:keys.filter(k=>p&&Object.prototype.hasOwnProperty.call(p,k)),wasmCalls:globalThis.__figmaWasmCalls||[],wasmSettled:globalThis.__figmaWasmSettled||[]}})()`);}}
function drainSockets(){
 if(!wsPolicy)return;
 const raw=e.eval('globalThis.__stasisWebSocketPending()');
 for(const socket of raw?.sockets||[]){if(seenSockets.has(socket.id))continue;seenSockets.add(socket.id);report.sockets.push({id:socket.id,...classifyAttempt(socket.url),protocolCount:socket.protocols?.length||0,readyState:socket.readyState,disposition:'denied by empty exact URL allowlist'});}
 const ops=e.drainWebSocket(wsPolicy);if(ops.length)throw Error('Unexpected authorised WebSocket operation');
 progress();
}
function pump(n){for(let i=0;i<n;i++){step('tick',()=>e.tick());drainSockets();const batch=step('drain',()=>e.drainNetwork(policy));for(const r of batch?.requests||[]){const u=new URL(r.url);report.network.push({method:r.method,...(socketDiagnostic?{attempt:classifyAttempt(r.url)}:{origin:u.origin,path:u.pathname.replace(/\/[A-Za-z0-9_-]{22,}(?=\/|$)/g,'/[id]')}),credentials:r.credentials});
 if(rendererBytes&&r.method==='GET'&&r.url===rendererURL&&!report.capturedRendererCompletions.length){
   const start=performance.now();
   const result=step('immutable original renderer binary completion',()=>e.completeLargeBinaryNetwork(policy,r.sequence,{status:200,statusText:'OK',headers:[['content-type','application/wasm'],['cache-control','max-age=31536000'],['access-control-allow-origin','https://www.figma.com']],body:rendererBytes,url:rendererURL,redirected:false}));
   report.capturedRendererCompletions.push({url:rendererURL,sha256:rendererSha,bytes:rendererBytes.length,accepted:result===true,ms:Math.round(performance.now()-start)});
 }else if(dictionaryBytes&&r.method==='GET'&&r.url===dictionaryURL&&report.capturedDictionaryCompletions.length<3){
   const start=performance.now();
   const result=step('immutable dictionary completion',()=>e.completeNetwork(policy,r.sequence,{status:200,statusText:'OK',headers:[['content-type','application/json; charset=utf-8'],['cache-control','max-age=31536000']],body:new Uint8Array(dictionaryBytes.buffer,dictionaryBytes.byteOffset,dictionaryBytes.length),url:dictionaryURL,redirected:false}));
   report.capturedDictionaryCompletions.push({url:dictionaryURL,sha256:dictionarySha,bytes:dictionaryBytes.length,accepted:result===true,ms:Math.round(performance.now()-start)});
 }else e.completeNetwork(policy,r.sequence,'denied')}progress();}}

try{
 e=await createEngine({host,pool:false,experimentalSoftwareWebGL2:true,maxGuestMemoryBytes:rendererMemoryMiB*1024*1024,...rendererReplay?{experimentalLargeNestedWasm:true,experimentalLegacyNestedWasm:true,experimentalLegacyNestedWasmExecution:true}:{}});
 const styles=Object.fromEntries(Object.keys(m.styles).map(u=>[u,source(u)]));
 if(!step('native document/styles',()=>{e.loadNativeDocument(html.toString('utf8'),{viewport:{width:1280,height:800},stylesheets:styles});return true}))throw Error('native document load failed');
 e.configureNetwork(policy);if(wsPolicy)e.configureWebSocket(wsPolicy);installTrace();e.eval(`globalThis.__figmaProbeLogs=[];for(const k of ['error','warn'])console[k]=(...v)=>{if(__figmaProbeLogs.length<100)__figmaProbeLogs.push([k,...v.map(x=>String(x).slice(0,300))])};document.readyState='loading'`);
 const gate=m.entries.filter(x=>x.index<=2);run(gate);report.gate=inspect();console.error('gate',JSON.stringify(report.gate));if(report.gate?.unsupported===true||report.gate?.supported!==true){report.outcome='ACTUAL_FIGMA_GATE_BLOCKED';}
 else {
  report.outcome='ACTUAL_FIGMA_GATE_PASSED_BOOT_UNVERIFIED';
  const inline=m.entries.filter(x=>x.index>2&&!x.deferred);run(inline);drainSockets();
  if(inlineOnly){pump(2);report.after=inspect();report.outcome='ACTUAL_FIGMA_INLINE_TRACE_ONLY';}
  else {e.eval("document.readyState='interactive'");
  const deferred=m.entries.filter(x=>x.deferred);
  for(const entry of deferred){run([entry]);pump(1)}
  e.eval("document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
  pump(40);report.after=inspect();}
 }
}catch(x){report.fatal=protect(x).slice(0,1000);process.exitCode=1}
finally{try{report.final=inspect();readTrace();report.guestBytes=e._inst?.memory?.buffer?.byteLength??null}catch{}e?.dispose();fs.writeFileSync(path.join(d,socketDiagnostic?(rendererReplay?'renderer-replay.json':chunksReplay?'chunks-replay.json':glueReplay?'glue-replay.json':dictionaryReplay?'dictionary-replay.json':inlineOnly?'ws-inline.json':traceActual?'ws-stack.json':'ws-boot.json'):'boot.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report))}
