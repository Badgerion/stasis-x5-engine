// Actual deployed React documentation Next.js client, autonomous Sandpack
// compile of the working second gallery, real child interaction and cold
// state continuation. No manual compile message or substituted app code.
// Capture via prepare.py react first.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,moduleResolverHostEntry,frameResolverHostEntry,NetworkPolicy} from '../../src/index.js';

const phase=process.argv[2]||'freeze',sandpackDiagnostic=false,sandpackHydration=true,sandpackMode=true;
if(!['freeze','restore'].includes(phase)||sandpackDiagnostic&&phase!=='freeze'||sandpackDiagnostic&&sandpackHydration)
 throw new Error('Expected freeze or restore (diagnostic freeze only)');
const dir=path.resolve('realworld-results','react');
const manifest=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const page=new URL(manifest.url),policy=new NetworkPolicy(page.href,'react-next-hydration');
const result={phase,pid:process.pid,url:page.href,modules:[],network:[],result:'NOT_PROVEN',checkpointErrors:[]};
const sources=new Map(manifest.entries.filter(e=>e.src&&e.code).map(e=>[e.src,e.code]));
const hash=u=>createHash('sha256').update(u).digest('hex');
function allowed(url){try{const u=new URL(url);return u.protocol==='https:'&&u.origin===page.origin&&!u.username&&!u.password}catch{return false}}
const moduleHost=moduleResolverHostEntry(url=>{
 if(!allowed(url)||result.modules.length>=96)return null;
 if(sources.has(url))return sources.get(url);
 const file=path.join(dir,hash(url));
 let data=fs.existsSync(file)?fs.readFileSync(file):null;
 if(!data&&phase==='freeze'){
  const p=spawnSync('curl',['--proto','=https','--max-time','10','--max-filesize','8388608','-fsS',url],{maxBuffer:8400000,timeout:12000});
  if(p.status===0&&p.stdout.length){data=p.stdout;fs.writeFileSync(file,data)}
 }
 result.modules.push({url,bytes:data?.length||0,status:data?'ok':'unavailable'});
 if(!data)return null;
 const text=data.toString();sources.set(url,text);return text;
});
const bundler='https://786946de.sandpack-bundler-4bw.pages.dev/',bundlerOrigin=new URL(bundler).origin;
const frameCalls=[];
function bundlerHost(){
 const dir=path.resolve('realworld-results/sandpack-bundler-frame');
 fs.mkdirSync(dir,{recursive:true});
 const read=(url,limit=524288)=>{
   const u=new URL(url);assert.equal(u.origin,bundlerOrigin);assert.equal(u.username,'');assert.equal(u.password,'');
   const file=path.join(dir,hash(url)),headers=file+'.headers';
   if(!fs.existsSync(file)||!fs.existsSync(headers)){
     assert.equal(phase,'freeze','restore must reuse the captured public frame resources');
     const q=spawnSync('curl',['--proto','=https','--max-time','20','--max-filesize',String(limit),'-fsS','-D',headers,url],
       {maxBuffer:limit+1024,timeout:25000});
     assert.equal(q.status,0,url);fs.writeFileSync(file,q.stdout);
   }
   assert(fs.statSync(file).size<=limit);
   const lines=fs.readFileSync(headers,'utf8').trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
   assert.equal(Number(lines.shift()?.match(/^HTTP\/\S+\s+(\d+)/)?.[1]),200,url);
   return {text:fs.readFileSync(file,'utf8'),headers:lines.map(l=>{const i=l.indexOf(':');assert.ok(i>0);return [l.slice(0,i),l.slice(i+1).trim()]})};
 };
 const doc=read(bundler);
 const urls=[...doc.text.matchAll(/<script\s[^>]*src=["']([^"']+)["']/gi)].map(m=>new URL(m[1],bundler).href);
 assert.ok(urls.length>=2);
 const resources=Object.fromEntries(urls.map(url=>[url,read(url).text]));
 const workerResources=Object.fromEntries(['babel-worker.2693c117.js','babel-worker.runtime.018031fb.js','babel.c9f0a191.js','babel.1255bdd3.js'].map(n=>{const url=new URL(n,bundler).href;return [url,read(url,8*1024*1024).text]}));
 const key=s=>Buffer.from('5('+s+')').toString('base64'),registry='https://sandpack-cdn-staging.blazingly.io/',canary='19.3.0-canary-f1f7ed2a-20260904';
 const dataUrls=[registry+'dep_tree/'+key(JSON.stringify({'core-js':'3.22.7',react:canary,'react-dom':canary,'react-refresh':'^0.11.0'})),...['react-dom@'+canary,'react@'+canary,'scheduler@0.28.0-canary-f1f7ed2a-20260904','core-js@3.22.7','react-refresh@0.11.0'].map(n=>registry+'package/'+key(n))];
 const responseResources=Object.fromEntries(dataUrls.map(url=>{
  const u=new URL(url);assert.equal(u.origin,'https://sandpack-cdn-staging.blazingly.io');assert(!u.username&&!u.password);assert(/^\/(?:dep_tree|package)\/[A-Za-z0-9+\/=]+$/.test(u.pathname));
  const f=path.join(dir,hash(url));
  if(!fs.existsSync(f)||!fs.existsSync(f+'.headers')){
   assert.equal(phase,'freeze','restore must not fetch public package captures');
   const q=spawnSync('curl',['--proto','=https','--max-time','25','--max-filesize',String(4*1024*1024),'-H','Origin: '+bundlerOrigin,'-fsS','-D',f+'.headers',url],{maxBuffer:4*1024*1024+1024,timeout:30000});
   assert.equal(q.status,0,url);fs.writeFileSync(f,q.stdout);
  }
  assert(fs.statSync(f).size<=4*1024*1024);
  const lines=fs.readFileSync(f+'.headers','utf8').trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
  assert.equal(Number(lines.shift()?.match(/^HTTP\/\S+\s+(\d+)/)?.[1]),200);
  const headers=lines.map(l=>{const i=l.indexOf(':');assert(i>0);return [l.slice(0,i),l.slice(i+1).trim()]});
  const bytes=fs.readFileSync(f);assert(bytes.length<=4*1024*1024);
  return [url,{url,status:200,headers,bodyBase64:bytes.toString('base64')}];
 }));
 result.frameCaptures=Object.fromEntries([[bundler,hash(doc.text)],...Object.entries(resources).map(([url,code])=>[url,hash(code)]),...Object.entries(workerResources).map(([u,c])=>[u,hash(c)]),...Object.entries(responseResources).map(([u,v])=>[u,hash(Buffer.from(v.bodyBase64,'base64'))])]);
 return frameResolverHostEntry([bundler],url=>{frameCalls.push(url);return {url,status:200,headers:doc.headers,html:doc.text,resources,allowScripts:true,...(frameCalls.length<=2?{workerResources,responseResources}:{})};});
}
const host={...moduleHost,...(sandpackHydration?bundlerHost():{})};
const helper=process.env.STASIS_REALWORLD_NATIVE_LAYOUT_HELPER;
const layoutTimeout=Number(process.env.STASIS_REALWORLD_LAYOUT_TIMEOUT_MS||20000);
assert.ok(Number.isSafeInteger(layoutTimeout)&&layoutTimeout>=1000&&layoutTimeout<=120000,'invalid optional native helper timeout');
const layoutProvider=helper?((tree,viewport,extras)=>{
 const q=spawnSync(helper,[],{input:JSON.stringify([tree,viewport,extras]),maxBuffer:64*1024*1024,timeout:layoutTimeout});
 if(q.status!==0)throw new Error('native layout helper failed: '+String(q.error||q.stderr));
 const d=JSON.parse(q.stdout);if(d.e)throw new Error(d.e);return d.v;
}):undefined;
result.layoutProvider=helper?'same-source-native-helper':'portable-native-wasm';
// Explicit cooperative host clock is useful when a heavily instrumented
// capture takes minutes of wall time to deliver five browser tasks. It
// advances by 30ms per tick, retains its epoch across the snapshot, and
// does not modify React/Sandpack source or invoke application callbacks.
const cooperativeClock=sandpackHydration&&process.env.STASIS_REALWORLD_COOPERATIVE_CLOCK==='1';
let logicalNow=Date.now();
const clock=cooperativeClock?()=>logicalNow:undefined;
result.clockMode=cooperativeClock?'cooperative-30ms-per-turn':'wall';
let engine;
function boundedError(err){if(!/microtask checkpoint limit exceeded/.test(String(err)))throw err;result.checkpointErrors.push(String(err));return null;}
function pump(){
 if(cooperativeClock)logicalNow+=30;
 else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30);
 try{engine.tick();}catch(err){boundedError(err);return false;}
 let batch;try{batch=engine.drainNetwork(policy);}catch(err){boundedError(err);return false;}
 for(const r of batch.requests||[]){
  const observed={url:r.url,sequence:r.sequence,method:r.method};
  try{
   // The Sandpack gate is scoped to the current article. Optional Next
   // route-data prefetch must not monopolize its cooperative task turns.
   if(!['GET','HEAD'].includes(r.method)||!allowed(r.url)||result.network.length>=64||
      sandpackMode&&new URL(r.url).pathname.includes('/_next/data/')&&!new URL(r.url).pathname.includes('/state-a-components-memory')){
    observed.status='denied';engine.completeNetwork(policy,r.sequence,'denied');continue;
   }
   // Only anonymous public reads. No cookies, authorization headers, or
   // cross-origin requests are forwarded to the actual site.
   const file=path.join(dir,'next-net-'+hash(r.method==='GET'?r.url:r.method+' '+r.url));
   const headers=file+'.headers';let body,hs;
   if(process.env.STASIS_REALWORLD_REUSE_CACHE==='1'&&fs.existsSync(file)&&fs.existsSync(headers)){
    body=fs.readFileSync(file);hs=fs.readFileSync(headers,'utf8');
   }else{
    const p=spawnSync('curl',['--proto','=https','--max-time','15','--max-filesize','4194304','-sS',...(r.method==='HEAD'?['-I']:[]),'-H','Origin: '+page.origin,'-D',headers+'.partial',r.url],{maxBuffer:4205000,timeout:18000});
    if(p.status!==0){observed.status='transport-error';engine.completeNetwork(policy,r.sequence,'transport-error');continue;}
    body=r.method==='HEAD'?Buffer.alloc(0):p.stdout;hs=fs.readFileSync(headers+'.partial','utf8');fs.writeFileSync(file,body);fs.writeFileSync(headers,hs);fs.rmSync(headers+'.partial',{force:true});
   }
   const last=hs.trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
   const match=last.shift()?.match(/^HTTP\/\S+\s+(\d+)\s*(.*)/);
   if(!match)throw new Error('No HTTP response status');
   const h=last.map(l=>{const i=l.indexOf(':');return i>0?[l.slice(0,i).trim(),l.slice(i+1).trim()]:null}).filter(Boolean);
   observed.status=+match[1];observed.bytes=body.length;
   engine.completeNetwork(policy,r.sequence,{status:+match[1],statusText:match[2],headers:h,body,url:r.url,redirected:false});
  }catch(error){observed.error=String(error);try{engine.completeNetwork(policy,r.sequence,'transport-error')}catch{}}
  finally{result.network.push(observed)}
 }
}
function state(){
 return engine.eval(`(()=>{
  const root=document.getElementById('__next'),dark=document.querySelector('button[aria-label="Use Dark Mode"]'),light=document.querySelector('button[aria-label="Use Light Mode"]');
  const details=Array.from(document.querySelectorAll('button')).find(b=>/^(Show|Hide) Details$/.test(b.textContent.trim()));
  const heading=Array.from(document.querySelectorAll('h1')).map(h=>h.textContent.trim()).find(Boolean);
  return {heading,title:document.title,href:location.href,routerPath:window.next?.router?.asPath||null,
   dark:document.documentElement.classList.contains('dark'),theme:localStorage.getItem('theme'),
   rootHydrated:!!root&&Object.keys(root).some(k=>k.startsWith('__reactContainer$')),
   darkHydrated:!!dark&&Object.keys(dark).some(k=>k.startsWith('__reactFiber$')||k.startsWith('__reactProps$')),
   themeButtons:!!dark&&!!light,detailLabel:details?.textContent.trim()||null,previewFrames:document.querySelectorAll('iframe[title="Sandbox Preview"]').length};
 })()`);
}
function until(predicate,limit,label){
 for(let i=0;i<=limit;i++){
  const current=state();if(predicate(current))return current;
  if(i===limit)throw new Error(label+' not observed: '+JSON.stringify(current));
  pump();
 }
}

// No framework state is changed by host evaluation. The only UI
// actions are an actual nested Sandpack expand control and scrollIntoView.
function sandboxState(){
 return engine.eval(`(()=>{
   const root=document.getElementById('__next'),key=Object.keys(root).find(k=>k.startsWith('__reactContainer'));
   const node=root[key],fiber=node?.stateNode?.current||node,tags={},stack=[fiber];let count=0,dehydrated=0;
   while(stack.length&&count<100000){const f=stack.pop();if(!f)continue;count++;tags[f.tag]=(tags[f.tag]||0)+1;if(f.memoizedState?.dehydrated)dehydrated++;if(f.sibling)stack.push(f.sibling);if(f.child)stack.push(f.child)}
   return {count,dehydrated,pending:fiber?.stateNode?.pendingLanes??null,suspended:fiber?.stateNode?.suspendedLanes??null,
    frameInfo:Array.from(document.querySelectorAll('iframe[title="Sandbox Preview"]')).map(f=>({src:f.getAttribute('src'),sandbox:f.getAttribute('sandbox'),hydrated:Object.keys(f).some(k=>k.startsWith('__reactFiber$'))})),
    visibleObserverCount:__stasisLayoutObservers.filter(o=>o instanceof IntersectionObserver&&o.rootMargin.includes('1400px')).length};
 })()`);
}
function sandpackMessages(){
 return engine.eval('__sandpackMessages||[]');
}
function sandpackTarget(){
 return engine.eval(`(()=>{const f=globalThis.__sandpackSSRFrame||document.querySelectorAll('iframe[title="Sandbox Preview"]')[1];return {
     hydrated:!!f&&Object.keys(f).some(k=>k.startsWith('__reactFiber$')),
     src:f?.getAttribute('src')||null,
     sandbox:f?.getAttribute('sandbox')||null};})()`);
}
function startSandpack(){
 const before=sandboxState();
 engine.eval(`globalThis.__sandpackSSRFrame=document.querySelectorAll('iframe[title="Sandbox Preview"]')[1];
  globalThis.__sandpackMessages=[];
  addEventListener('message',ev=>{
    const data=ev.data, f=__sandpackSSRFrame;
    if(ev.origin===${JSON.stringify(bundlerOrigin)}&&ev.source===f?.contentWindow&&data?.codesandbox===true&&__sandpackMessages.length<128)
      __sandpackMessages.push({type:data.type,id:data.$id??null,origin:ev.origin,status:data.status??null,error:data.error??null,log:data.type==='log'?data.log?.filter(l=>l.method==='error').map(l=>l.data).slice(0,5):null});
  });`);
 const click=engine.eval(`(()=>{const b=document.querySelectorAll('button.sandpack-expand')[1];if(!b)return false;b.click();return true})()`);
 assert.equal(click,true,'actual nested Sandpack expand control');
 let scrolled=false,turns=0,previous=null;
 for(;turns<120;turns++){
   pump();
   const target=sandpackTarget(),messages=sandpackMessages();
   if(process.env.STASIS_REALWORLD_PROGRESS==='1'){
     const current=JSON.stringify({target,messages});
     if(current!==previous){console.error('Sandpack turn',turns+1,current);previous=current;}
   }
   if(sandpackHydration?messages.some(m=>m.type==='initialized'):target.hydrated&&target.src){
     return {before,after:sandboxState(),clicked:click,turns:turns+1,scrolled,messages};
   }
   // Once the actual lazy component is hydrated, bring its original preview
   // into the viewport so that its own user-visible observer may initialize.
   if(target.hydrated&&!target.src&&!scrolled){
     engine.eval(`document.querySelectorAll('iframe[title="Sandbox Preview"]')[1]?.scrollIntoView()`);scrolled=true;
   }
 }
 return {before,after:sandboxState(),clicked:click,turns,scrolled,messages:sandpackMessages()};
}

function frameStates(){
 let ids;try{ids=engine.eval('__stasisFrameIds()')}catch(err){boundedError(err);return [];}
 return ids.map(f=>{
  let s;try{s=engine.evalFrame(f.id,`({title:document.title,heading:document.querySelector('#root h2')?.textContent||null,count:document.querySelector('#root h3')?.textContent||null,buttons:Array.from(document.querySelectorAll('#root button')).map(b=>b.textContent.trim()),body:document.querySelector('#root')?.textContent.slice(0,300)||'',requests:globalThis.__galleryRequests||[],received:globalThis.__galleryMessages||[]})`);}catch(error){s={error:String(error)}}
  return {...f,...s};
 });
}
function attachDiagnostics(){
 let ids;try{ids=engine.eval('__stasisFrameIds()')}catch(err){boundedError(err);return;}
 for(const f of ids){
  try{engine.evalFrame(f.id,`(()=>{if(globalThis.__galleryRequests)return true;globalThis.__galleryRequests=[];globalThis.__galleryMessages=[];const originalFetch=fetch;globalThis.fetch=function(input,options){const url=String(input?.url||input);if(__galleryRequests.length<100&&!__galleryRequests.includes(url))__galleryRequests.push(url);return originalFetch(input,options)};addEventListener('message',event=>{const data=event.data;if(data?.codesandbox===true&&__galleryMessages.length<30)__galleryMessages.push({type:data.type,id:data.id??data.$id??null,modules:data.type==='compile'?Object.entries(data.modules||{}).map(([key,m])=>({key,path:m.path,package:m.path==='/package.json'?m.code:null,usesState:m.path?.endsWith('/App.js')&&m.code?.includes('const [index, setIndex] = useState(0)')})):null})});return true})()`);}catch(error){console.error('diagnostic frame binding',f.id,String(error))}
 }
}
function galleryCandidates(){
 return frameStates().filter(f=>f.heading&&/\(\d+ of \d+\)/.test(f.count||'')&&f.buttons.includes('Next')&&f.received?.some(m=>m.type==='compile'&&m.modules?.some(x=>x.usesState)));
}
function waitGallery(){
 let current;
 for(let i=0;i<220;i++){
  attachDiagnostics();current=frameStates();let msg=[];try{msg=sandpackMessages()}catch(err){boundedError(err);}if(i%5===0)console.error('Gallery compiler turn',i,JSON.stringify({frames:current,messages:msg.slice(-5)}));
  const candidates=galleryCandidates();
  for(const candidate of candidates){
   if(candidate.count!=='(1 of 12)'||candidate.buttons.length!==1||!candidate.heading.includes('Homenaje a la Neurocirugía'))continue;
   const channel=candidate.received.find(m=>m.type==='compile'&&m.modules?.some(x=>x.usesState))?.id;
   if(!channel||!msg.some(m=>m.id===channel&&m.origin===bundlerOrigin))continue;
   // Actual user click exactly once. Retry only observation if a checkpoint
   // is bounded, not the click itself.
   try{engine.evalFrame(candidate.id,`(()=>{const b=document.querySelector('#root button');globalThis.__galleryOriginalButton=b;b.click();true})()`)}catch(error){boundedError(error);}
   let after=frameStates().find(f=>f.id===candidate.id);
   for(let j=0;j<15&&after?.count!=='(2 of 12)';j++){pump();after=frameStates().find(f=>f.id===candidate.id);}
   assert.equal(after?.count,'(2 of 12)');assert.notEqual(after.heading,candidate.heading);
   return {id:candidate.id,channel,turns:i,before:candidate,after};
  }
  pump();
 }
 throw Error('Original working gallery not compiled: '+JSON.stringify({states:current,messages:sandpackMessages().slice(-10)}).slice(0,5000));
}
const expectedHeading="State: A Component's Memory";
try{
 if(phase==='freeze'){
  engine=await createEngine({host,pool:false,layoutProvider,clock});
  if(process.env.STASIS_REALWORLD_PROGRESS==='1')console.error('Loading captured article');
  engine.loadNativeDocument(fs.readFileSync(manifest.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:manifest.styles});
  if(process.env.STASIS_REALWORLD_PROGRESS==='1')console.error('Captured article loaded');
  engine.configureNetwork(policy);
  engine.eval(`globalThis.__nextProofLogs=[];for(const k of ['error','warn'])console[k]=(...a)=>{if(__nextProofLogs.length<20)__nextProofLogs.push(k+': '+a.map(v=>String(v)+(v?.stack?' '+String(v.stack):'')).join(' ').slice(0,1500))};document.readyState='loading'`);
  result.scripts=engine.runScripts(manifest.entries,page.href);
  if(process.env.STASIS_REALWORLD_PROGRESS==='1')console.error('Captured Next.js scripts executed');
  engine.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
  result.ready=until(s=>s.rootHydrated&&s.darkHydrated&&s.heading===expectedHeading&&s.themeButtons,18,'React hydration');
  if(process.env.STASIS_REALWORLD_PROGRESS==='1')console.error('Outer React shell hydrated');
  assert.equal(result.ready.dark,false,'fresh anonymous default theme');
  if(sandpackMode){
    result.sandpack=startSandpack();
    result.selected=sandpackTarget();
    result.originalSSRFrame=engine.eval(`document.contains(__sandpackSSRFrame)`);
    if(sandpackHydration){
      assert.ok(result.selected.hydrated,'first real preview selectively hydrated');
      assert.equal(new URL(result.selected.src).href,bundler,'real Sandpack client assigned its own frame URL');
      assert.ok(result.sandpack.messages.some(m=>m.type==='initialized'&&m.id===null),'actual bundler initialization with correct source');
      engine.eval(`globalThis.__sandpackFrame=__sandpackSSRFrame;
        globalThis.__sandpackProxy=__sandpackFrame.contentWindow;globalThis.__sandpackButton=document.querySelectorAll('button.sandpack-expand')[1]`);
      assert.ok(engine.eval('__sandpackProxy!==null'));
      result.gallery=waitGallery();
      const bytes=engine.snapshotFull();fs.writeFileSync(path.join(dir,'gallery-snapshot.bin'),bytes);
      result.snapshotBytes=bytes.length;result.clockMs=cooperativeClock?logicalNow:null;result.result='REACT_GALLERY_FROZEN';
    }else result.result=result.selected.hydrated&&result.selected.src?'SANDPACK_SELECTIVE_HYDRATION_OBSERVED':'SANDPACK_DIAGNOSTIC_NOT_PROVEN';
  }else{
  engine.eval(`globalThis.__nextProofRoot=document.getElementById('__next');globalThis.__nextProofRouter=window.next.router;
    globalThis.__nextProofDark=document.querySelector('button[aria-label="Use Dark Mode"]');globalThis.__nextProofLight=document.querySelector('button[aria-label="Use Light Mode"]');
    __nextProofDark.click()`);
  result.dark=until(s=>s.dark&&s.theme==='dark',5,'actual Dark Mode click');
  // The outer docs interaction is the gate. Sandpack's separate iframe
  // runtime is not required or purported to mount during this gate.
  const bytes=engine.snapshotFull();fs.writeFileSync(path.join(dir,'next-snapshot.bin'),bytes);
  result.snapshotBytes=bytes.length;result.result='NEXT_DARK_THEME_FROZEN';
  }
 }else{
  const bytes=fs.readFileSync(path.join(dir,sandpackHydration?'gallery-snapshot.bin':'next-snapshot.bin'));
  const before=JSON.parse(fs.readFileSync(path.join(dir,sandpackHydration?'gallery-freeze.json':'next-freeze.json'),'utf8'));
  assert.notEqual(before.pid,process.pid);
  if(sandpackHydration){
    assert.equal(result.clockMode,before.clockMode,'same host clock policy for restoration');
    if(cooperativeClock){assert.ok(Number.isSafeInteger(before.clockMs));logicalNow=before.clockMs;}
  }
  const started=performance.now();
  engine=await restoreEngine(bytes,{host,pool:false,layoutProvider,clock});result.restoreMs=Math.round(performance.now()-started);result.snapshotBytes=bytes.length;
  if(sandpackHydration){
    assert.deepEqual(result.frameCaptures,before.frameCaptures);
    // The genuine client changes iframe titles while compiling; the
    // original object's identity is stronger than a fresh dynamic query.
    const readOnly=fn=>{for(let i=0;i<12;i++){try{return fn()}catch(err){boundedError(err);}}throw Error('bounded cold read not completed')};
    assert.deepEqual(frameCalls,[],'restored initialized frame was not recaptured');
    result.identity=readOnly(()=>engine.eval(`[__sandpackFrame===__sandpackSSRFrame&&document.contains(__sandpackFrame),
      __sandpackProxy===__sandpackFrame.contentWindow,document.contains(__sandpackButton)]`));
    assert.deepEqual(result.identity,[true,true,true]);
    const saved=before.gallery;
    const readPreview=()=>readOnly(()=>engine.evalFrame(saved.id,`({heading:document.querySelector('#root h2')?.textContent,count:document.querySelector('#root h3')?.textContent,button:__galleryOriginalButton?.textContent.trim(),identity:__galleryOriginalButton===document.querySelector('#root button'),requests:__galleryRequests})`));
    const restored=readPreview();assert.equal(restored.heading,saved.after.heading);assert.equal(restored.count,'(2 of 12)');assert.equal(restored.identity,true);assert.deepEqual(restored.requests,saved.after.requests);
    assert.deepEqual(frameCalls,[]);
    // Never replay the actual user click if its outer checkpoint is bounded.
    try{engine.evalFrame(saved.id,"__galleryOriginalButton.click();true")}catch(err){boundedError(err);}
    let after=readPreview();for(let i=0;i<15&&after.count==='(2 of 12)';i++){pump();after=readPreview();}
    assert.equal(after.count,'(3 of 12)');assert.notEqual(after.heading,restored.heading);assert.deepEqual(after.requests,restored.requests);
    result.gallery={restored,after};result.result='REACT_DOCS_REAL_GALLERY_COLD_PASS';
  }else{
  result.restored=state();assert.deepEqual(result.restored,before.dark);
  result.identity=engine.eval(`[__nextProofRoot===document.getElementById('__next'),__nextProofRouter===window.next.router,
    __nextProofDark===document.querySelector('button[aria-label="Use Dark Mode"]'),__nextProofLight===document.querySelector('button[aria-label="Use Light Mode"]')]`);
  assert.deepEqual(result.identity,[true,true,true,true]);
  engine.eval('__nextProofLight.click()');
  result.light=until(s=>!s.dark&&s.theme==='light'&&s.rootHydrated,5,'actual Light Mode click');
  result.result='NEXT_DOCS_HYDRATION_PASS';
  // Optional real same-origin client transition. Failure to establish it
  // is recorded separately rather than claiming the theme gate covers it.
  try{
   const found=engine.eval(`(()=>{const a=document.querySelector('a[href="/learn/responding-to-events"]');if(!a)return false;a.click();return true})()`);
   assert.equal(found,true,'actual documentation link present');
   result.navigation=until(s=>s.routerPath==='/learn/responding-to-events'&&s.heading==='Responding to Events'&&new URL(s.href).pathname==='/learn/responding-to-events',60,'Next client navigation');
   result.navigationIdentity=engine.eval('__nextProofRoot===document.getElementById("__next")&&__nextProofRouter===window.next.router');
   assert.equal(result.navigationIdentity,true,'client route retained Next root and router');
   result.navigationResult='NEXT_CLIENT_NAVIGATION_PASS';
  }catch(error){result.navigationResult='NOT_PROVEN';result.navigationError=String(error)}
  }
 }
}catch(error){
 result.error=String(error);if(result.result==='NOT_PROVEN')process.exitCode=1;
}finally{
 if(engine){
  try{result.logs=engine.eval('__nextProofLogs||[]');result.rejections=engine.eval("__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason))")}catch{}
  engine.dispose();
 }
 result.frameCalls=frameCalls;
 fs.writeFileSync(path.join(dir,sandpackDiagnostic?'sandpack-diagnostic.json':sandpackHydration?'gallery-'+phase+'.json':'next-'+phase+'.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify(result));
}
