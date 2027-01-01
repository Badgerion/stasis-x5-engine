// Actual React documentation Next.js client: preserve hydrated state and
// interact with original controls in a new OS process. Separate Sandpack
// startup gate verifies real selective hydration and iframe protocol (not
// full preview compilation). Capture via prepare.py react first.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,moduleResolverHostEntry,frameResolverHostEntry,NetworkPolicy} from '../../src/index.js';

const phase=process.argv[2]||'freeze',sandpackDiagnostic=process.argv.includes('--sandpack-diagnostic'),
 sandpackHydration=process.argv.includes('--sandpack-hydration'),sandpackMode=sandpackDiagnostic||sandpackHydration;
if(!['freeze','restore'].includes(phase)||sandpackDiagnostic&&phase!=='freeze'||sandpackDiagnostic&&sandpackHydration)
 throw new Error('Expected freeze or restore (diagnostic freeze only)');
const dir=path.resolve('realworld-results','react');
const manifest=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const page=new URL(manifest.url),policy=new NetworkPolicy(page.href,'react-next-hydration');
const result={phase,pid:process.pid,url:page.href,modules:[],network:[],result:'NOT_PROVEN'};
const sources=new Map(manifest.entries.filter(e=>e.src&&e.code).map(e=>[e.src,e.code]));
const hash=u=>createHash('sha256').update(u).digest('hex');
function allowed(url){try{const u=new URL(url);return u.protocol==='https:'&&u.origin===page.origin&&!u.username&&!u.password}catch{return false}}
const moduleHost=moduleResolverHostEntry(url=>{
 if(!allowed(url)||result.modules.length>=96)return null;
 if(sources.has(url))return sources.get(url);
 const file=path.join(dir,hash(url));
 let data=fs.existsSync(file)?fs.readFileSync(file):null;
 if(!data){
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
 const read=url=>{
   const u=new URL(url);assert.equal(u.origin,bundlerOrigin);assert.equal(u.username,'');assert.equal(u.password,'');
   const file=path.join(dir,hash(url)),headers=file+'.headers';
   if(!fs.existsSync(file)||!fs.existsSync(headers)){
     assert.equal(phase,'freeze','restore must reuse the captured public frame resources');
     const q=spawnSync('curl',['--proto','=https','--max-time','20','--max-filesize','524288','-fsS','-D',headers,url],
       {maxBuffer:525000,timeout:25000});
     assert.equal(q.status,0,url);fs.writeFileSync(file,q.stdout);
   }
   const lines=fs.readFileSync(headers,'utf8').trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
   assert.equal(Number(lines.shift()?.match(/^HTTP\/\S+\s+(\d+)/)?.[1]),200,url);
   return {text:fs.readFileSync(file,'utf8'),headers:lines.map(l=>{const i=l.indexOf(':');assert.ok(i>0);return [l.slice(0,i),l.slice(i+1).trim()]})};
 };
 const doc=read(bundler);
 const urls=[...doc.text.matchAll(/<script\s[^>]*src=["']([^"']+)["']/gi)].map(m=>new URL(m[1],bundler).href);
 assert.ok(urls.length>=2);
 const resources=Object.fromEntries(urls.map(url=>[url,read(url).text]));
 result.frameCaptures=Object.fromEntries([[bundler,hash(doc.text)],...Object.entries(resources).map(([url,code])=>[url,hash(code)])]);
 return frameResolverHostEntry([bundler],url=>{frameCalls.push(url);return {url,status:200,headers:doc.headers,html:doc.text,resources,allowScripts:true};});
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
function pump(){
 if(cooperativeClock)logicalNow+=30;
 else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30);
 engine.tick();
 const batch=engine.drainNetwork(policy);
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
 return engine.eval(`(()=>{const f=document.querySelector('iframe[title="Sandbox Preview"]');return {
     hydrated:!!f&&Object.keys(f).some(k=>k.startsWith('__reactFiber$')),
     src:f?.getAttribute('src')||null,
     sandbox:f?.getAttribute('sandbox')||null};})()`);
}
function startSandpack(){
 const before=sandboxState();
 engine.eval(`globalThis.__sandpackSSRFrame=document.querySelector('iframe[title="Sandbox Preview"]');
  globalThis.__sandpackMessages=[];
  addEventListener('message',ev=>{
    const data=ev.data, f=document.querySelector('iframe[title="Sandbox Preview"]');
    if(ev.origin===${JSON.stringify(bundlerOrigin)}&&ev.source===f?.contentWindow&&data?.codesandbox===true&&__sandpackMessages.length<128)
      __sandpackMessages.push({type:data.type,id:data.$id??null,origin:ev.origin});
  });`);
 const click=engine.eval(`(()=>{const b=document.querySelector('button.sandpack-expand');if(!b)return false;b.click();return true})()`);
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
     engine.eval(`document.querySelector('iframe[title="Sandbox Preview"]')?.scrollIntoView()`);scrolled=true;
   }
 }
 return {before,after:sandboxState(),clicked:click,turns,scrolled,messages:sandpackMessages()};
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
    result.originalSSRFrame=engine.eval(`__sandpackSSRFrame===document.querySelector('iframe[title="Sandbox Preview"]')`);
    if(sandpackHydration){
      assert.ok(result.selected.hydrated,'first real preview selectively hydrated');
      assert.equal(new URL(result.selected.src).href,bundler,'real Sandpack client assigned its own frame URL');
      assert.ok(result.sandpack.messages.some(m=>m.type==='initialized'&&m.id===null),'actual bundler initialization with correct source');
      assert.ok(!result.sandpack.messages.some(m=>m.type==='start'&&m.id!==null),'freeze before queued app compile starts');
      engine.eval(`globalThis.__sandpackFrame=document.querySelector('iframe[title="Sandbox Preview"]');
        globalThis.__sandpackProxy=__sandpackFrame.contentWindow;globalThis.__sandpackButton=document.querySelector('button.sandpack-expand')`);
      assert.ok(engine.eval('__sandpackProxy!==null'));
      const bytes=engine.snapshotFull();fs.writeFileSync(path.join(dir,'sandpack-hydration-snapshot.bin'),bytes);
      result.snapshotBytes=bytes.length;result.clockMs=cooperativeClock?logicalNow:null;result.result='NEXT_SANDPACK_HYDRATION_FROZEN';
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
  const bytes=fs.readFileSync(path.join(dir,sandpackHydration?'sandpack-hydration-snapshot.bin':'next-snapshot.bin'));
  const before=JSON.parse(fs.readFileSync(path.join(dir,sandpackHydration?'sandpack-hydration-freeze.json':'next-freeze.json'),'utf8'));
  assert.notEqual(before.pid,process.pid);
  if(sandpackHydration){
    assert.equal(result.clockMode,before.clockMode,'same host clock policy for restoration');
    if(cooperativeClock){assert.ok(Number.isSafeInteger(before.clockMs));logicalNow=before.clockMs;}
  }
  const started=performance.now();
  engine=await restoreEngine(bytes,{host,pool:false,layoutProvider,clock});result.restoreMs=Math.round(performance.now()-started);result.snapshotBytes=bytes.length;
  if(sandpackHydration){
    assert.deepEqual(result.frameCaptures,before.frameCaptures);
    assert.deepEqual(sandpackTarget(),before.selected);
    assert.deepEqual(frameCalls,[],'restored initialized frame was not recaptured');
    result.identity=engine.eval(`[__sandpackFrame===document.querySelector('iframe[title="Sandbox Preview"]'),
      __sandpackProxy===__sandpackFrame.contentWindow,__sandpackButton===document.querySelector('button.sandpack-expand')]`);
    assert.deepEqual(result.identity,[true,true,true]);
    assert.deepEqual(sandpackMessages(),before.sandpack.messages);
    for(let i=0;i<40&&!sandpackMessages().some(m=>m.type==='start'&&m.id!==null);i++)pump();
    result.messages=sandpackMessages();
    assert.ok(result.messages.some(m=>m.type==='start'&&m.id!==null&&m.origin===bundlerOrigin),
      'actual queued parent compile reached the upstream bundler after restore');
    // Other still-dehydrated Sandpack examples may legitimately initialize
    // during a later pump. The retained first frame proxy cannot be replaced.
    assert.equal(engine.eval('__sandpackProxy===__sandpackFrame.contentWindow'),true);
    result.result='NEXT_SANDPACK_STARTUP_COLD_PASS';
    result.scope='Real selective hydration, frame startup, and registered compile protocol; not complete preview compilation';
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
 fs.writeFileSync(path.join(dir,sandpackDiagnostic?'sandpack-diagnostic.json':sandpackHydration?'sandpack-hydration-'+phase+'.json':'next-'+phase+'.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify(result));
}
