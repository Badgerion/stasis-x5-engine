// Actual deployed VS Code Web entrypoint stress/negative gate. Never redirects
// or authenticates; only anonymous exact public URL captures; no edits to app.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {createEngine,moduleResolverHostEntry,largeModuleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const dir=path.resolve('realworld-results/vscode'),url='https://vscode.dev/';
const cdn='https://main.vscode-cdn.net/stable/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/out/vs/workbench/',workbench=cdn+'workbench.web.main.internal.js',cssUrl=cdn+'workbench.web.main.internal.css';
const mode=process.argv[2]||'released';if(!['released','large-source-diagnostic','raw-source','raw-startup','raw-startup-static'].includes(mode))throw Error('Unknown mode');
const html=fs.readFileSync(path.join(dir,'main.html'),'utf8'),entryPath=path.join(dir,'entries.json');
if(fs.statSync(entryPath).size>4*1024*1024)throw Error('Captured script manifest exceeds bound');
const entryBytes=fs.readFileSync(entryPath);
if(createHash('sha256').update(entryBytes).digest('hex')!=='c9ccb02f309197b565fdbe6537b79a5e0afe80deecfcc4aaf1e76f709c2cc3cf')throw Error('Original derived script manifest hash mismatch');
const entries=JSON.parse(entryBytes);
const css=fs.readFileSync(path.join(dir,'workbench.decoded.css'),'utf8'),source=fs.readFileSync(path.join(dir,'workbench.decoded.js'),'utf8');
if(Buffer.byteLength(source)>32*1024*1024)throw Error('diagnostic source exceeds 32 MiB');
const exactSha='397bb01437179c43f3bf930eb158c07cb38877afe9a42014a0a0ecccd19a0d4d';if(createHash('sha256').update(source).digest('hex')!==exactSha)throw Error('Original workbench capture hash mismatch');
if(createHash('sha256').update(css).digest('hex')!=='1adff738b69c9b309172c09af4c67006a816ea6e1c1ea84308d80f1f43f61bd4'||createHash('sha256').update(html).digest('hex')!=='66c2b390f5ab48c495322268b0046ae743b97ab6af20deb249603f751f5fafed')throw Error('Original HTML/CSS hash mismatch');
const observed=[],network=[],steps=[];
const startup=mode==='raw-startup'||mode==='raw-startup-static',rawMode=mode==='raw-source'||startup;
const staticSources=new Map([[cssUrl,css]]);
if(mode==='raw-startup-static'){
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
const inspect=()=>e.eval(`({title:document.title,nodeCount:document.querySelectorAll('*').length,workbench:!!document.querySelector('.monaco-workbench'),editors:document.querySelectorAll('.monaco-editor').length,scripts:__stasisScriptResults||[],bootstrap:!!globalThis._VSCODE_WEB_BOOTSTRAP_,meta:[...document.querySelectorAll('meta')].filter(x=>x.getAttribute('name')?.startsWith('vscode:')).map(x=>({name:x.getAttribute('name'),contentType:typeof x.content,attributeLength:x.getAttribute('content')?.length||0})),visible:document.querySelector('.message-container .message')?.textContent?.slice(0,400)||'',bootMarks:['web/willCallMain','web/didCallMain','web/didBootstrap'].map(name=>({name,count:globalThis.performance?.getEntriesByName?.(name)?.length||0})),logs:__probeLogs,rejections:__stasisTakeUnhandledRejections().rejections.map(x=>({reason:String(x.reason),stack:String(x.reason?.stack||'').slice(0,2000)}))})`);
try{const t=performance.now();e=await createEngine({host,pool:false,maxGuestMemoryBytes:512*1024*1024,clock:()=>clock});steps.push({label:'engine create',ms:Math.round(performance.now()-t)});
 step('native HTML/CSS',()=>e.loadNativeDocument(html,{viewport:{width:1280,height:800},stylesheets:{[cssUrl]:css}}));e.configureNetwork(policy);
 e.eval(`globalThis.__probeLogs=[];for(const k of ['error','warn','log'])console[k]=(...a)=>{if(__probeLogs.length<64)__probeLogs.push([k,...a.map(x=>{try{return (String(x)+(typeof x?.stack==='string'?' '+x.stack:'')).slice(0,3000)}catch{return '[unprintable]'}})]);};document.readyState='loading';`);
 if(rawMode){
  e.eval("globalThis.__stasisRawReserveOriginal=__stasisReserveRawModuleSource;globalThis.__stasisReserveRawModuleSource=(name,bytes)=>{const admitted=__stasisRawReserveOriginal(name,bytes);__stasisRawProfileStage(name,bytes);return admitted;};globalThis.__stasisRawMetaOriginal=__stasisModuleMetadataUrl;globalThis.__stasisModuleMetadataUrl=name=>{const url=__stasisRawMetaOriginal(name);__stasisRawProfileCompiled(name);return url;}");
  rawStageStarted=performance.now();
 }
 step('actual original page scripts',()=>e.runScripts(entries,url));
 step('browser lifecycle',()=>e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))"));
 let workbenchTicks=0;
 const tickLimit=startup?120:10;
 for(let i=0;i<tickLimit;i++){
  clock+=startup?50:30;
  step('tick '+i,()=>e.tick());
  const batch=e.drainNetwork(policy);
  for(const r of batch.requests){
    network.push({method:r.method,url:r.url,credentials:r.credentials,mode:r.mode,status:'explicitly denied'});
    e.completeNetwork(policy,r.sequence,'denied');
  }
  // Every tick runs genuine guest tasks. Inspect at each checkpoint but
  // only log every tenth state or a material change to avoid huge output.
  const s=step('inspect '+i,inspect);
  if(s&&(i===0||i%10===9||s.workbench||s.visible||s.logs.length))console.error('state',JSON.stringify(s));
  if(!startup&&s?.scripts?.every(x=>x.status!=='pending')&&!s?.workbench)break;
  if(startup&&s?.workbench&&++workbenchTicks>=10)break;
  if(startup&&s?.scripts?.some(x=>x.status==='error')&&s.scripts.every(x=>x.status!=='pending'))break;
  if(startup&&s?.visible&&i>=10)break; // original application's error UI
 }
 console.log(JSON.stringify({mode,pid:process.pid,sourceBytes:Buffer.byteLength(source),sourceSha256:createHash('sha256').update(source).digest('hex'),steps,observed,network,final:step('final',inspect),guestBytes:e.memoryImage().length}));
}finally{e?.dispose()}
