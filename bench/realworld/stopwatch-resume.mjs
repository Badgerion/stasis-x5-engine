/* Actual Timeanddate stopwatch running/paused/elapsed state and cold restore.
 * Use capture: python3 bench/realworld/prepare.py stopwatch
 * Separate processes: node bench/realworld/stopwatch-resume.mjs freeze|restore
 * A trusted deterministic host clock advances elapsed time; no application
 * state, timing methods, Vue component or DOM event handlers are replaced.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const [phase='freeze']=process.argv.slice(2);
assert(['freeze','restore'].includes(phase));
const dir=path.resolve('realworld-results/stopwatch');
const capture=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const page=new URL(capture.url);assert.equal(page.origin,'https://www.timeanddate.com');
// Use only the public page's explicitly captured original script sources.
const host=moduleResolverHostEntry(url=>capture.entries.find(e=>e.src===url)?.code??null);
const policy=new NetworkPolicy(page.href,'public-stopwatch');
const nativeHelper=process.env.STASIS_REALWORLD_NATIVE_LAYOUT_HELPER;
const layoutProvider=nativeHelper?((tree,viewport,extras)=>{
 const p=spawnSync(nativeHelper,[],{input:JSON.stringify([tree,viewport,extras]),maxBuffer:64*1024*1024,timeout:90000});
 if(p.error||p.status!==0)throw Error('layout helper failed: '+String(p.error||p.stderr));const result=JSON.parse(p.stdout);if(result.e)throw Error(result.e);return result.v;
}):undefined;
const tag=process.env.STASIS_STOPWATCH_GATE_TAG||'default';
assert(/^[a-z0-9-]{1,32}$/.test(tag),'invalid artifact tag');
const artifact=p=>path.join(dir,'actual-stopwatch-'+tag+'-'+p);
let e,now,syncCalls=0;
function network(allowSync=false){
 for(const r of e.drainNetwork(policy).requests){
  const u=new URL(r.url);
  // The real same-origin time synchronization GET can calibrate the
  // stopwatch before Start. Do not forward ads, logging, writes, or
  // subsequent clock sync while the deterministic test advances time.
  if(!allowSync||syncCalls>=1||r.method!=='GET'||u.origin!==page.origin||u.pathname!=='/scripts/ts.php'||u.username||u.password||u.href.length>2048||[...u.searchParams].some(([k,v])=>!['ut','cb','r'].includes(k)||!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(v))||!u.searchParams.has('ut')||!u.searchParams.has('cb')){
    e.completeNetwork(policy,r.sequence,'denied');continue;
  }
  syncCalls++;
  const key=artifact('sync-'+createHash('sha256').update(r.url).digest('hex'));
  const h=key+'.headers',b=key+'.body';
  let headers,body;
  if(fs.existsSync(h)&&fs.existsSync(b)){headers=fs.readFileSync(h,'utf8');body=fs.readFileSync(b);}
  else{
    const p=spawnSync('curl',['--proto','=https','--max-time','10','--max-filesize','1024','-fsS','-D',h,r.url],{maxBuffer:4096,timeout:12000});
    if(p.status!==0||!fs.existsSync(h)){e.completeNetwork(policy,r.sequence,'transport-error');continue;}
    headers=fs.readFileSync(h,'utf8');body=p.stdout;fs.writeFileSync(b,body);
  }
  const lines=headers.trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
  const stat=lines.shift()?.match(/^HTTP\/\S+\s+(\d+)\s*(.*)/);
  if(!stat||+stat[1]!==200){e.completeNetwork(policy,r.sequence,'invalid-response');continue;}
  const pairs=lines.map(l=>{const i=l.indexOf(':');return i>0?[l.slice(0,i).trim(),l.slice(i+1).trim()]:null}).filter(Boolean);
  e.completeNetwork(policy,r.sequence,{status:200,statusText:stat[2],headers:pairs,body,url:r.url,redirected:false});
 }
}
function tick(ms=20,allowSync=false){now+=ms;e.tick();network(allowSync);}
function state(){
 return e.eval(`(()=>{
   const form=document.querySelector('form.stopwatch');
   const root=form?.__vue__;const v=root?.$options?.name==="Stopwatch"?root:root?.$children?.find(x=>x.$options?.name==="Stopwatch");
   const button=form?.querySelector('button.stopwatch__action--start');
   const display=form?.querySelector('.stopwatch__duration');
   return {mounted:!!(v&&button&&display),label:button?.querySelector('.stopwatch__label--action')?.textContent??null,
     display:display?.textContent.trim()??null,elapsed:v?.durationTotal??null,active:v?.isActive??null,paused:v?.isPaused??null,
     splits:v?.splits?.length??null,clock:window.TO?.dt?.()??null,logs:globalThis.__stopwatchGateLogs||[]};
 })()`);
}
function check(s,expected,label){
 console.error(label,JSON.stringify(s));
 assert(s.mounted,'actual stopwatch Vue form not mounted');
 assert.equal(s.elapsed,expected,'elapsed model differs at '+label);
 assert.equal(s.display,`0:00:00:${String(Math.floor(expected/1000)).padStart(2,'0')}.${String(expected%1000).padStart(3,'0')}`,'rendered duration differs at '+label);
}
function button(){e.eval("document.querySelector('form.stopwatch button.stopwatch__action--start').click()")}
function verifyStopwatch(s){
  assert.deepEqual(s.logs,[],'unexpected stopwatch console error or warning');
  const rejected=e.eval(`(()=>{const r=__stasisTakeUnhandledRejections();return {dropped:r.dropped,rejections:r.rejections.map(x=>({reason:String(x.reason),stack:String(x.reason?.stack||'')}))}})()`);
  assert.equal(rejected.dropped,0);
  const unrelatedAds=rejected.rejections.filter(x=>/^\s*at .*\(https:\/\/c\.tadst\.com\/com\/common\/pb\/prebid_[^/]+\.js:/.test(x.stack));
  assert.equal(rejected.rejections.length,unrelatedAds.length,'unexpected application rejection');
  return unrelatedAds.length;
}
try{
 if(phase==='freeze'){
   now=Date.now();
   e=await createEngine({host,clock:()=>now,pool:false,layoutProvider});
   e.loadNativeDocument(fs.readFileSync(capture.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:capture.styles});
   e.configureNetwork(policy);
   e.eval("globalThis.__stopwatchGateLogs=[];for(const k of ['error','warn'])console[k]=(...a)=>{if(__stopwatchGateLogs.length<30)__stopwatchGateLogs.push(k+': '+a.map(x=>String(x)+(x?.stack?' '+String(x.stack):'')).join(' ').slice(0,1200))};document.readyState='loading'");
   e.runScripts(capture.entries,page.href);
   assert(e.eval('__stasisScriptResults.every(x=>x.status==="ok")'),'captured original script failed');
   e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
   for(let i=0;i<12;i++)tick(20,true);
   const boot=state();check(boot,0,'initial');assert.equal(boot.label,'Start');
   e.eval("globalThis.__stopwatchGateForm=document.querySelector('form.stopwatch');globalThis.__stopwatchGateVue=__stopwatchGateForm.__vue__.$children.find(x=>x.$options?.name===\"Stopwatch\");globalThis.__stopwatchGateButton=__stopwatchGateForm.querySelector('button.stopwatch__action--start');globalThis.__stopwatchGateDisplay=__stopwatchGateForm.querySelector('.stopwatch__duration')");
   button();
   const started=state();console.error('start',JSON.stringify(started));
   assert(started.active&&!started.paused,'real Start did not activate application');
   assert.equal(started.label,'Pause');
   tick(1234);
   const first=state();check(first,1234,'running before freeze');
   assert(first.active&&!first.paused);
   const ignoredAds=verifyStopwatch(first);
   const bytes=e.snapshotFull();fs.writeFileSync(artifact('snapshot.bin'),bytes);
   const saved={state:first,now,pid:process.pid,bytes:bytes.length,syncCalls,ignoredAds};
   fs.writeFileSync(artifact('first.json'),JSON.stringify(saved));
   console.log('STOPWATCH_FREEZE_PASS',JSON.stringify(saved));
 }else{
   const saved=JSON.parse(fs.readFileSync(artifact('first.json'),'utf8'));
   // The stopwatch keeps running during suspended wall time. Before any
   // tick, the painted/model checkpoint is still exactly the old one.
   now=saved.now+2000;
   const t=performance.now();e=await restoreEngine(fs.readFileSync(artifact('snapshot.bin')),{host,clock:()=>now,pool:false,layoutProvider});
   const restoreMs=Math.round(performance.now()-t);
   const before=state();check(before,saved.state.elapsed,'cold checkpoint');
   assert(before.active&&!before.paused&&before.label==='Pause');
   const adsBefore=verifyStopwatch(before);
   assert.equal(e.eval("__stopwatchGateForm===document.querySelector('form.stopwatch')&&__stopwatchGateVue===(__stopwatchGateForm.__vue__.$options?.name==='Stopwatch'?__stopwatchGateForm.__vue__:__stopwatchGateForm.__vue__.$children.find(x=>x.$options?.name==='Stopwatch'))&&__stopwatchGateButton===__stopwatchGateForm.querySelector('button.stopwatch__action--start')&&__stopwatchGateDisplay===__stopwatchGateForm.querySelector('.stopwatch__duration')"),true);
   tick(0);
   const running=state();check(running,3234,'elapsed after suspended time');
   button();
   const paused=state();check(paused,3234,'actual Pause');
   assert(paused.active&&paused.paused);
   tick(1000);
   check(state(),3234,'paused elapsed remains fixed');
   button();
   const resumed=state();assert(resumed.active&&!resumed.paused,'real resume did not activate stopwatch');
   tick(1000);
   const second=state();check(second,4234,'runtime continues after resume');
   const adsAfter=verifyStopwatch(second);
   console.log('STOPWATCH_COLD_PASS',JSON.stringify({before,running,paused,after:second,restoreMs,originalPid:saved.pid,pid:process.pid,adsBefore,adsAfter}));
 }
}finally{if(e)e.dispose();}
