// Actual deployed VS Code Web entrypoint stress/negative gate. Never redirects
// or authenticates; only anonymous exact public URL captures; no edits to app.
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {createEngine,restoreEngine,decodeHeader,moduleResolverHostEntry,largeModuleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const dir=path.resolve('realworld-results/vscode'),url='https://vscode.dev/';
const cdn='https://main.vscode-cdn.net/stable/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/out/vs/workbench/',workbench=cdn+'workbench.web.main.internal.js',cssUrl=cdn+'workbench.web.main.internal.css';
const mode=process.argv[2]||'released';const everyDiagnostic=process.env.STASIS_VSCODE_EVERY_DIAGNOSTIC==='1';if(!['released','large-source-diagnostic','raw-source','raw-startup','raw-startup-static','scratch-freeze','scratch-restore'].includes(mode))throw Error('Unknown mode');
const html=fs.readFileSync(path.join(dir,'main.html'),'utf8'),entryPath=path.join(dir,'entries.json');
if(fs.statSync(entryPath).size>4*1024*1024)throw Error('Captured script manifest exceeds bound');
const entryBytes=fs.readFileSync(entryPath);
if(createHash('sha256').update(entryBytes).digest('hex')!=='c9ccb02f309197b565fdbe6537b79a5e0afe80deecfcc4aaf1e76f709c2cc3cf')throw Error('Original derived script manifest hash mismatch');
const entries=JSON.parse(entryBytes);
const css=fs.readFileSync(path.join(dir,'workbench.decoded.css'),'utf8'),source=fs.readFileSync(path.join(dir,'workbench.decoded.js'),'utf8');
if(Buffer.byteLength(source)>32*1024*1024)throw Error('diagnostic source exceeds 32 MiB');
const exactSha='397bb01437179c43f3bf930eb158c07cb38877afe9a42014a0a0ecccd19a0d4d';if(createHash('sha256').update(source).digest('hex')!==exactSha)throw Error('Original workbench capture hash mismatch');
if(createHash('sha256').update(css).digest('hex')!=='1adff738b69c9b309172c09af4c67006a816ea6e1c1ea84308d80f1f43f61bd4'||createHash('sha256').update(html).digest('hex')!=='66c2b390f5ab48c495322268b0046ae743b97ab6af20deb249603f751f5fafed')throw Error('Original HTML/CSS hash mismatch');
const observed=[],network=[],steps=[],unhandled=[],everySamples=new Map();
const scratch=mode==='scratch-freeze'||mode==='scratch-restore',startup=mode==='raw-startup'||mode==='raw-startup-static'||scratch,rawMode=mode==='raw-source'||startup;
const staticSources=new Map([[cssUrl,css]]);
if(mode==='raw-startup-static'||scratch){
  for(const [u,file,sha] of [
    [cdn+'services/keybinding/browser/keyboardLayouts/layout.contribution.linux.js','keyboard.decoded.js','804fd42682ce91291869c9f99f1ced9a503ecc7dae6b507f898d2bad31e56f8f'],
    ['https://main.vscode-cdn.net/stable/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/node_modules/tas-client/dist/tas-client.min.js','tas-client.decoded.js','ac0d34976a8a94bc86cb8c082e881eb587e5396b705e3e53fd462fa9cd99ca63']
  ]){
    const p=path.join(dir,file);
    if(fs.statSync(p).size>2*1024*1024)throw Error('Static source exceeds capture bound: '+file);
    const bytes=fs.readFileSync(p);
    if(createHash('sha256').update(bytes).digest('hex')!==sha)throw Error('Static exact capture hash mismatch: '+file);
    staticSources.set(u,new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  }
}
// Exact existing public CSS is already captured by vscode-capture.py. For
// startup diagnostics, record unresolved additional sources; no ambient
// network, no credentials, no redirect or fallback to third-party text.
const legacyStartup=u=>{
  const text=staticSources.get(u)??null;
  observed.push({url:u,bytes:text==null?0:Buffer.byteLength(text),kind:'ordinary'});
  console.error('ordinary startup source',u,observed.at(-1).bytes);
  return text;
};
const resolver=u=>{observed.push({url:u,bytes:u===workbench?Buffer.byteLength(source):0});console.error('resolve',u,observed.at(-1).bytes);return u===workbench?source:null;};
// The explicit diagnostic bypasses only the helper's 8MiB per-module check at
// the trusted host. Engine's 64MiB JSON bridge and 512MiB guest hard limit stay.
// Not intended to be a release change or general public source admission API.
const host=mode==='released'?moduleResolverHostEntry(resolver):rawMode?{
  ...largeModuleResolverHostEntry([workbench],resolver),
  ...(startup?moduleResolverHostEntry(legacyStartup):{}),
  ...(everyDiagnostic?{__stasisEverySample(length,stack){
    const key=String(stack).slice(0,1400);const count=everySamples.get(key)||0;
    if(!count&&everySamples.size>=128)return;
    everySamples.set(key,count+1);
    if(count===0||count%10===0)console.error('every sample',JSON.stringify({length,count:count+1,stack:key}));
  }}:{}),
  __stasisRawProfileStage(name,bytes){
    // Trusted diagnostic only: observe linear memory size without copying
    // memoryImage() or re-entering the active evaluator.
    console.error(JSON.stringify({stage:'raw UTF-8 admitted; compiler not yet entered',name,bytes,guestBytes:e._inst.memory.buffer.byteLength,ms:Math.round(performance.now()-rawStageStarted)}));
  },
  __stasisRawProfileCompiled(name){
    if(name===workbench)console.error(JSON.stringify({stage:'native compiler returned module; evaluation not yet proven',name,guestBytes:e._inst.memory.buffer.byteLength,ms:Math.round(performance.now()-rawStageStarted)}));
  }
}:{__stasisResolveModuleSource:resolver};
let rawStageStarted=0;
const policy=new NetworkPolicy(url,'vscode-public-stress');let clock=Date.now(),e;
const step=(label,fn)=>{let start=performance.now();console.error('begin',label);try{let result=fn();steps.push({label,ms:Math.round(performance.now()-start)});console.error('end',label,steps.at(-1).ms);return result}catch(err){steps.push({label,ms:Math.round(performance.now()-start),error:String(err)});console.error('error',label,String(err));return null}};
const inspect=()=>e.eval(`({title:document.title,nodeCount:document.querySelectorAll('*').length,workbench:!!document.querySelector('.monaco-workbench'),editors:document.querySelectorAll('.monaco-editor').length,scripts:__stasisScriptResults||[],bootstrap:!!globalThis._VSCODE_WEB_BOOTSTRAP_,meta:[...document.querySelectorAll('meta')].filter(x=>x.getAttribute('name')?.startsWith('vscode:')).map(x=>({name:x.getAttribute('name'),contentType:typeof x.content,attributeLength:x.getAttribute('content')?.length||0})),visible:document.querySelector('.message-container .message')?.textContent?.slice(0,400)||'',bootMarks:['web/willCallMain','web/didCallMain','web/didBootstrap','code/didStartWorkbench','code/didRestoreEditors','code/didCreateTextFileEditorControl'].map(name=>({name,count:globalThis.performance?.getEntriesByName?.(name)?.length||0})),logs:__probeLogs,rejections:__stasisTakeUnhandledRejections().rejections.map(x=>({reason:String(x.reason),stack:String(x.reason?.stack||'').slice(0,2000)}))})`);
// The proof invokes the original deployed workbench's own exported command
// API; no app globals, editor models, DOM content or storage are fabricated.
// Only an untitled in-memory scratch file is touched. Network remains denied.
const firstText='stasis first edit',secondText=' + cold';
const scratchState=()=>e.eval(`(()=>{const editors=[...document.querySelectorAll('.monaco-editor')];const editor=editors.find(x=>x.querySelector('.view-lines .view-line')),view=editor?.querySelector('.view-lines');return {status:globalThis.__scratchStatus||null,editors:editors.length,title:document.title,tabs:[...document.querySelectorAll('.tabs-container .tab .label-name')].map(x=>x.textContent),lines:[...(editor?.querySelectorAll('.view-lines .view-line')||[])].map(x=>x.textContent.replace(/\u00a0/g,' ')),nodeIdentity:!!editor&&globalThis.__scratchNode===editor,editorGeometry:editor?._geometry||null,viewGeometry:view?._geometry||null}})()`);
function scratchCommand(first){
 const text=first?firstText:secondText;
 const action=first?`import(${JSON.stringify(workbench)}).then(async m=>{globalThis.__scratchCommands=m.commands;await m.commands.executeCommand('workbench.action.files.newUntitledFile');await m.commands.executeCommand('type',{text:${JSON.stringify(text)}})})`:`__scratchCommands.executeCommand('type',{text:${JSON.stringify(text)}})`;
 e.eval(`globalThis.__scratchStatus={state:'pending'};Promise.resolve(${action}).then(()=>{__scratchStatus={state:'ok'}},err=>{__scratchStatus={state:'error',reason:String(err),stack:String(err?.stack||'').slice(0,2000)}})`);
}
const scratchDiagnostics=()=>e.eval(`(()=>{const editor=[...document.querySelectorAll('.monaco-editor')][0],view=editor?.querySelector('.view-lines');return {editorGeometry:editor?._geometry||null,viewGeometry:view?._geometry||null,viewChildren:view?._childNodes?.length||0,active:document.activeElement?.className||null,timers:__stasisTimers.length,nextTimer:__stasisTimers.reduce((min,t)=>Math.min(min,t.due),Infinity),now:__stasisNow()}})()`);
function scratchVisible(s,expected){
 return s?.status?.state==='ok'&&s.editors>0&&s.lines.length===1&&s.lines[0]===expected&&
   s.tabs.some(t=>t===expected)&&
   s.editorGeometry?.width>0&&s.editorGeometry?.height>0&&s.viewGeometry?.width>0&&s.viewGeometry?.height>0;
}
// Deliver a test-owned clipboard event to the genuine focused editor. Only the
// original Monaco copy handler writes data (through its view model); the harness
// does not copy DOM text, synthesize the result, or access a host clipboard.
function modelCopy(expected){
 e.eval(`globalThis.__scratchModelCopy={state:'pending'};Promise.resolve(__scratchCommands.executeCommand('editor.action.selectAll')).then(async()=>{
  const data=Object.create(null), clipboard={setData(type,value){data[String(type)]=String(value)},getData(type){return data[String(type)]||''},get types(){return Object.keys(data)},files:[]};
  const element=document.activeElement;if(!element||!element.className.includes('inputarea'))throw Error('actual editor input not focused');
  const event=new Event('copy',{bubbles:true,cancelable:true});Object.defineProperty(event,'clipboardData',{value:clipboard});element.dispatchEvent(event);
  await __scratchCommands.executeCommand('cursorEnd');
  __scratchModelCopy={state:'ok',text:data['text/plain']??data.text??null,prevented:event.defaultPrevented,types:Object.keys(data)};
 }).catch(err=>__scratchModelCopy={state:'error',reason:String(err),stack:String(err.stack||'')})`);
 let result=e.eval('__scratchModelCopy');
 for(let i=0;i<5&&result.state==='pending';i++){pumpOne(1000+i);result=e.eval('__scratchModelCopy');}
 console.error('independent original model copy',JSON.stringify(result));
 assert.equal(result.state,'ok',JSON.stringify(result));assert.equal(result.prevented,true);assert.equal(result.text,expected);
 return result;
}
const takeRejections=()=>e.eval("__stasisTakeUnhandledRejections().rejections.map(x=>({reason:String(x.reason),stack:String(x.reason?.stack||'').slice(0,2000)}))");
let everyInstalled=false;
function installEveryProbe(){
 if(!everyDiagnostic||everyInstalled)return;everyInstalled=true;
 // Diagnostic only: observe real JS callers after original workbench
 // mounts. This wrapper is never used to claim a successful app gate.
 e.eval(`(()=>{const original=Array.prototype.every,apply=Reflect.apply;
   let calls=0,sampled=0;Object.defineProperty(Array.prototype,'every',{value:function every(callback,thisArg){
     const n=Array.isArray(this)?this.length:-1;calls++;
     if(sampled<256&&(calls%128===0||n>=256)){sampled++;__stasisEverySample(n,String(new Error().stack||'').slice(0,1400));}
     return apply(original,this,arguments);
   },writable:true,configurable:true});})()`);
}
function pumpOne(i){clock+=startup?50:30;
  if(everyInstalled)console.error('timer diagnostic before',JSON.stringify(e.eval(`({now:__stasisNow(),due:__stasisTimers.filter(t=>t.due<=__stasisNow()).map(t=>({id:t.id,name:t.fn.name,due:t.due})).slice(0,40)})`)));
  step('tick '+i,()=>e.tick());
  for(const r of e.drainNetwork(policy).requests){network.push({method:r.method,url:r.url,credentials:r.credentials,mode:r.mode,status:'explicitly denied'});e.completeNetwork(policy,r.sequence,'denied');}}
// Optional diagnostic wrapper observes the release provider's genuine calls,
// never replaces its result, layout input, rules or geometry.
let layoutCalls=0,layoutMs=0;
function observeLayout(){
 if(process.env.STASIS_VSCODE_LAYOUT_PROFILE!=='1')return;
 const provider=e._slot.defaultLayoutProvider;assert.equal(typeof provider,'function');
 e._slot.defaultLayoutProvider=(...args)=>{
   const start=performance.now();try{return provider(...args)}finally{
     const ms=performance.now()-start;layoutCalls++;layoutMs+=ms;
     if(ms>500||layoutCalls%20===0)console.error('layout provider',JSON.stringify({calls:layoutCalls,ms:Math.round(ms),totalMs:Math.round(layoutMs),cache:provider.cacheStats?.()}));
   }
 }
}
const snapshotPath=path.join(dir,'vscode-scratch.bin'),proofPath=path.join(dir,'vscode-scratch-freeze.json');
try{
 if(mode==='scratch-restore'){
  const before=JSON.parse(fs.readFileSync(proofPath,'utf8'));assert.equal(before.result,'ORIGINAL_VSCODE_UNTITLED_SCRATCH_FROZEN');assert.equal(before.clean,true);assert.notEqual(process.pid,before.pid);
  clock=before.clock;
  const bytes=fs.readFileSync(snapshotPath);assert.equal(createHash('sha256').update(bytes).digest('hex'),before.snapshotSha256);assert.equal(decodeHeader(bytes).guestImageSha256,before.guestImageSha256);
  const t=performance.now();e=await restoreEngine(bytes,{host,pool:false,maxGuestMemoryBytes:512*1024*1024,clock:()=>clock});
  const restoreMs=Math.round(performance.now()-t);observeLayout();const initial=scratchState();
  assert.deepEqual(initial,before.edited);assert.ok(initial.nodeIdentity);assert.equal(observed.length,0);
  const initialModel=modelCopy(firstText);assert.deepEqual(initialModel,before.model);
  scratchCommand(false);
  let changed;
  for(let i=0;i<120;i++){pumpOne(i);changed=scratchState();unhandled.push(...takeRejections());console.error('scratch restore state',JSON.stringify(changed));if(i%10===0&&!scratchVisible(changed,firstText+secondText))console.error('scratch diagnostics',JSON.stringify(scratchDiagnostics()));if(scratchVisible(changed,firstText+secondText))break;if(changed.status?.state==='error')break;}
  assert.ok(scratchVisible(changed,firstText+secondText),JSON.stringify(changed));assert.ok(!steps.some(s=>s.error),'guest task interrupted during cold continuation');assert.equal(unhandled.length,0,JSON.stringify(unhandled));
  const changedModel=modelCopy(firstText+secondText);changed=scratchState();assert.ok(changed.nodeIdentity);assert.equal(observed.filter(x=>x.url===workbench).length,0);
  console.log(JSON.stringify({mode,pid:process.pid,restoreMs,restored:initial,initialModel,edited:changed,changedModel,observed,network,unhandled,result:'ORIGINAL_VSCODE_UNTITLED_SCRATCH_COLD_RESTORE_PASS'}));
 }else{
 if(mode==='scratch-freeze'){fs.rmSync(proofPath,{force:true});fs.rmSync(snapshotPath,{force:true});}
 const t=performance.now();e=await createEngine({host,pool:false,maxGuestMemoryBytes:512*1024*1024,clock:()=>clock});steps.push({label:'engine create',ms:Math.round(performance.now()-t)});observeLayout();
 step('native HTML/CSS',()=>e.loadNativeDocument(html,{viewport:{width:1280,height:800},stylesheets:{[cssUrl]:css}}));e.configureNetwork(policy);
 e.eval(`globalThis.__probeLogs=[];for(const k of ['error','warn','log'])console[k]=(...a)=>{if(__probeLogs.length<64)__probeLogs.push([k,...a.map(x=>{try{return (String(x)+(typeof x?.stack==='string'?' '+x.stack:'')).slice(0,3000)}catch{return '[unprintable]'}})]);};document.readyState='loading';`);
 if(rawMode){
  e.eval("globalThis.__stasisRawReserveOriginal=__stasisReserveRawModuleSource;globalThis.__stasisReserveRawModuleSource=(name,bytes)=>{const admitted=__stasisRawReserveOriginal(name,bytes);__stasisRawProfileStage(name,bytes);return admitted;};globalThis.__stasisRawMetaOriginal=__stasisModuleMetadataUrl;globalThis.__stasisModuleMetadataUrl=name=>{const url=__stasisRawMetaOriginal(name);__stasisRawProfileCompiled(name);return url;}");
  rawStageStarted=performance.now();
 }
 step('actual original page scripts',()=>e.runScripts(entries,url));
 step('browser lifecycle',()=>e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))"));
 let workbenchTicks=0,scratchStarted=false,scratchPassed=false;
 const tickLimit=startup?120:10;
 for(let i=0;i<tickLimit;i++){
  pumpOne(i);
  // Every tick runs genuine guest tasks. Inspect at each checkpoint but
  // only log every tenth state or a material change to avoid huge output.
  const s=step('inspect '+i,inspect);if(s)unhandled.push(...s.rejections);
  if(s&&(i===0||i%10===9||s.workbench||s.visible||s.logs.length))console.error('state',JSON.stringify(s));
  if(!startup&&s?.scripts?.every(x=>x.status!=='pending')&&!s?.workbench)break;
  if(mode==='scratch-freeze'&&s?.workbench&&!scratchStarted){
    scratchStarted=true;assert.ok(s.scripts.length===6&&s.scripts.every(x=>x.status==='ok'),'all six original script entries must execute');
    try{scratchCommand(true)}catch(err){console.error('original untitled command failed',String(err));break}
  }
  if(mode==='scratch-freeze'&&scratchStarted){
    let edited=step('inspect scratch '+i,scratchState);console.error('scratch state',JSON.stringify(edited));
    if(edited?.status?.state==='error')break;
    if(!scratchVisible(edited,firstText)&&i%5===0)console.error('scratch diagnostics',JSON.stringify(scratchDiagnostics()));
    if(everyDiagnostic){installEveryProbe();if(scratchVisible(edited,firstText)||steps.some(s=>s.error)){console.error('diagnostic result only',JSON.stringify({edited,details:scratchDiagnostics(),samples:[...everySamples.entries()]}));break;}}
    if(scratchVisible(edited,firstText)){
      assert.ok(!steps.some(s=>s.error),'guest task interrupted before freeze: not a clean scratch gate');assert.equal(unhandled.length,0,JSON.stringify(unhandled));
      e.eval(`globalThis.__scratchNode=[...document.querySelectorAll('.monaco-editor')].find(x=>x.querySelector('.view-lines .view-line'));true`);
      edited=scratchState();assert.ok(edited.nodeIdentity);
      assert.equal(observed.filter(x=>x.url===workbench).length,1,'original cached workbench must not recompile');
      const model=modelCopy(firstText);edited=scratchState();assert.ok(edited.nodeIdentity);
      const bytes=e.snapshotFull();fs.writeFileSync(snapshotPath,bytes);
      const proof={pid:process.pid,clock,clean:true,edited,model,guestBytes:e._inst.memory.buffer.byteLength,freezeStats:e.lastFreezeStats,guestImageSha256:decodeHeader(bytes).guestImageSha256,snapshotBytes:bytes.length,snapshotSha256:createHash('sha256').update(bytes).digest('hex'),result:'ORIGINAL_VSCODE_UNTITLED_SCRATCH_FROZEN'};
      fs.writeFileSync(proofPath,JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));scratchPassed=true;break;
    }
  }
  if(!scratch&&startup&&s?.workbench&&++workbenchTicks>=10)break;
  if(startup&&s?.scripts?.some(x=>x.status==='error')&&s.scripts.every(x=>x.status!=='pending'))break;
  if(startup&&s?.visible&&i>=10)break; // original application's error UI
 }
 console.log(JSON.stringify({mode,pid:process.pid,sourceBytes:Buffer.byteLength(source),sourceSha256:createHash('sha256').update(source).digest('hex'),steps,observed,network,final:step('final',inspect),guestBytes:e._inst.memory.buffer.byteLength}));
 if(everyDiagnostic)console.error('bounded every caller samples',JSON.stringify([...everySamples.entries()]));
 if(mode==='scratch-freeze'&&!scratchPassed)process.exitCode=1;
 }
}finally{e?.dispose()}
