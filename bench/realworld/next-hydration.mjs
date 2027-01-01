// Actual React documentation Next.js client: preserve hydrated state and
// interact with original controls in a new OS process. Does not claim the
// separate Sandpack iframe previews. Capture via prepare.py react first.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';

const phase=process.argv[2]||'freeze',sandpackDiagnostic=process.argv.includes('--sandpack-diagnostic');
if(!['freeze','restore'].includes(phase)||sandpackDiagnostic&&phase!=='freeze')throw new Error('Expected freeze or restore (diagnostic freeze only)');
const dir=path.resolve('realworld-results','react');
const manifest=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const page=new URL(manifest.url),policy=new NetworkPolicy(page.href,'react-next-hydration');
const result={phase,pid:process.pid,url:page.href,modules:[],network:[],result:'NOT_PROVEN'};
const sources=new Map(manifest.entries.filter(e=>e.src&&e.code).map(e=>[e.src,e.code]));
const hash=u=>createHash('sha256').update(u).digest('hex');
function allowed(url){try{const u=new URL(url);return u.protocol==='https:'&&u.origin===page.origin&&!u.username&&!u.password}catch{return false}}
const host=moduleResolverHostEntry(url=>{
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
let engine;
function pump(){
 Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30);
 engine.tick();
 const batch=engine.drainNetwork(policy);
 for(const r of batch.requests||[]){
  const observed={url:r.url,sequence:r.sequence,method:r.method};
  try{
   if(!['GET','HEAD'].includes(r.method)||!allowed(r.url)||result.network.length>=64){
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

// This records the upstream hydration boundary, not a successful Sandpack
// execution. No framework state is changed by host evaluation: the only
// interactions are scrollIntoView and the actual Show Details button.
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
function diagnoseSandpack(){
 const before=sandboxState();
 engine.eval(`document.querySelector('iframe[title="Sandbox Preview"]')?.scrollIntoView()`);
 const click=engine.eval(`(()=>{const b=Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Show Details');if(!b)return false;b.click();return true})()`);
 for(let i=0;i<20;i++)pump();
 result.sandpack={before,after:sandboxState(),clicked:click};
 result.result='SANDPACK_DIAGNOSTIC_NOT_PROVEN';
}

const expectedHeading="State: A Component's Memory";
try{
 if(phase==='freeze'){
  engine=await createEngine({host,pool:false});
  engine.loadNativeDocument(fs.readFileSync(manifest.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:manifest.styles});
  engine.configureNetwork(policy);
  engine.eval(`globalThis.__nextProofLogs=[];for(const k of ['error','warn'])console[k]=(...a)=>{if(__nextProofLogs.length<20)__nextProofLogs.push(k+': '+a.map(v=>String(v)+(v?.stack?' '+String(v.stack):'')).join(' ').slice(0,1500))};document.readyState='loading'`);
  result.scripts=engine.runScripts(manifest.entries,page.href);
  engine.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
  result.ready=until(s=>s.rootHydrated&&s.darkHydrated&&s.heading===expectedHeading&&s.themeButtons,18,'React hydration');
  assert.equal(result.ready.dark,false,'fresh anonymous default theme');
  if(sandpackDiagnostic){diagnoseSandpack();}else{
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
  const bytes=fs.readFileSync(path.join(dir,'next-snapshot.bin'));
  const before=JSON.parse(fs.readFileSync(path.join(dir,'next-freeze.json'),'utf8'));
  assert.notEqual(before.pid,process.pid);
  const started=performance.now();
  engine=await restoreEngine(bytes,{host,pool:false});result.restoreMs=Math.round(performance.now()-started);result.snapshotBytes=bytes.length;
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
}catch(error){
 result.error=String(error);if(result.result==='NOT_PROVEN')process.exitCode=1;
}finally{
 if(engine){
  try{result.logs=engine.eval('__nextProofLogs||[]');result.rejections=engine.eval("__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason))")}catch{}
  engine.dispose();
 }
 fs.writeFileSync(path.join(dir,sandpackDiagnostic?'sandpack-diagnostic.json':'next-'+phase+'.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify(result));
}
