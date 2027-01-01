// Bounded multi-session load: actual production Vue fixture, isolated leases,
// portable full checkpoints, differential checkpoints and isolated cold process.
// No external network requests; the authenticated host broker supplies test data.
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createEngine,createBaseImage,restoreEngine,createPool,NetworkPolicy,decodeHeader} from '../src/index.js';
const self=fileURLToPath(import.meta.url);
const html='<!doctype html><style>body{margin:0}button{display:block;height:30px}</style><main id="app"></main>';
// Same Vue application and interactions as test/framework-resume.test.mjs.
const source=`
import {createApp,ref,h} from 'vue';
createApp({setup(){
 const n=ref(0),status=ref('idle');
 function load(){status.value='loading';fetch('/items').then(r=>r.json()).then(v=>status.value=v.label);}
 return ()=>h('section',null,[
  h('button',{id:'count',style:{width:(100+n.value*10)+'px'},onClick:()=>n.value++},String(n.value)),
  h('button',{id:'load',onClick:load},'Load'),h('p',{id:'status'},status.value)]);
}}).mount('#app');`;
const scope=i=>'load-tenant-'+i, secret=i=>'tenant-private-'+i;
const url='https://app.example/items', host=i=>({identity:()=>scope(i)});
const policy=i=>new NetworkPolicy('https://app.example/',scope(i));
const read=tab=>tab.eval(`({count:document.querySelector('#count')?.textContent,
 status:document.querySelector('#status')?.textContent,
 width:document.querySelector('#count')?.getBoundingClientRect().width})`);
const response=i=>({status:200,statusText:'OK',headers:[['content-type','application/json']],body:Buffer.from(JSON.stringify({label:secret(i)})),url,redirected:false});
const count=i=>1+i%6;
const expected=(i,n,status)=>({count:String(n),status,width:100+n*10});
let peakRss=process.memoryUsage().rss;
function rss(){const bytes=process.memoryUsage().rss;peakRss=Math.max(peakRss,bytes);return bytes;}
function summary(values){assert(values.length);const a=values.slice().sort((a,b)=>a-b);const q=n=>Math.round(a[Math.ceil(a.length*n)-1]*100)/100;return {n:a.length,min:q(1/a.length),median:q(.5),p95:q(.95),max:q(1)};}
async function settle(tab,predicate){
 for(let i=0;i<50;i++){
  const s=read(tab);if(predicate(s))return s;
  await new Promise(r=>setTimeout(r,5));tab.tick();
 }
 assert.fail('Vue fixture did not settle '+JSON.stringify(read(tab)));
}
function checkIdentity(tab,i){assert.deepEqual(tab.eval('[identity(),globalThis.privateToken,localStorage.getItem("token"),__originalButton===document.querySelector("#count")]'),[scope(i),secret(i),secret(i),true]);}
async function interact(tab,i,sequence){
 // Resume existing leased operation without relaunching/replaying the
 // framework or reissuing the request. Different scope is rejected.
 assert.deepEqual(read(tab),expected(i,count(i),'loading'));checkIdentity(tab,i);
 assert.deepEqual(tab.pendingNetwork(),[{sequence,state:'leased'}]);
 assert.deepEqual(tab.drainNetwork(policy(i)).requests,[]);
 assert.throws(()=>tab.completeNetwork(policy((i+1)%1000),sequence,response((i+1)%1000)));
 assert.equal(tab.completeNetwork(policy(i),sequence,response(i)),true);
 await settle(tab,s=>s.status===secret(i));
 assert.equal(tab.completeNetwork(policy(i),sequence,response(i)),false);
 tab.eval('document.querySelector("#count").click()');await settle(tab,s=>s.count===String(count(i)+1));
 assert.deepEqual(read(tab),expected(i,count(i)+1,secret(i)));checkIdentity(tab,i);
 assert.deepEqual(tab.pendingNetwork(),[]);rss();
}
if(process.argv[2]==='child'){
 const [snapshot,iRaw,seqRaw]=process.argv.slice(3),i=+iRaw,sequence=+seqRaw;
 const bytes=readFileSync(snapshot);
 const t=performance.now();const tab=await restoreEngine(bytes,{host:host(i),pool:false});
 const restoreMs=performance.now()-t;rss();
 try{const action=performance.now();await interact(tab,i,sequence);console.log(JSON.stringify({pid:process.pid,restoreMs,actionMs:performance.now()-action,peakRssBytes:peakRss,maxRssKiB:process.resourceUsage().maxRSS}));}
 finally{tab.dispose();}
}else{
 const sessions=Number(process.env.STASIS_LOAD_SESSIONS||12),concurrency=Number(process.env.STASIS_LOAD_CONCURRENCY||3);
 assert(Number.isInteger(sessions)&&sessions>=3&&sessions<=24);
 assert(Number.isInteger(concurrency)&&concurrency>=1&&concurrency<=4&&concurrency<=sessions);
 const {build}=await import('esbuild');
 const code=(await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'js'},platform:'browser',format:'iife',bundle:true,write:false,minify:true,target:'es2022',define:{'process.env.NODE_ENV':'"production"'},conditions:['browser','production']})).outputFiles[0].text;
 const dir=mkdtempSync(join(tmpdir(),'stasis-load-'));
 const records=[],samples={forkMs:[],bootMs:[],diffFreezeMs:[],fullFreezeMs:[],diffBytes:[],fullBytes:[],warmRestoreMs:[],warmActionMs:[],coldRestoreMs:[],coldActionMs:[],coldEndToEndMs:[],coldRssBytes:[]};
 const memory={beforePool:rss()};
 const startBase=performance.now();const base=await createBaseImage({host:host(-1)});const baseMs=performance.now()-startBase;
 const pool=createPool({size:concurrency,host:host(-1),base});const startWarm=performance.now();await pool.warmup();const warmupMs=performance.now()-startWarm;memory.warmPool=rss();
 try{
  const freezeStart=performance.now();
  for(let k=0;k<sessions;k+=concurrency){
   const live=await Promise.all(Array.from({length:Math.min(concurrency,sessions-k)},async(_,j)=>{
    const i=k+j,t=performance.now(),tab=await pool.fork({host:host(i)});samples.forkMs.push(performance.now()-t);return {tab,i};
   }));rss();assert.equal(pool.stats().checkedOut,live.length);
   try{for(const {tab,i} of live){
    assert.deepEqual(tab.eval('[identity(),typeof privateToken,localStorage.getItem("token"),typeof __originalButton]'),[scope(i),'undefined',null,'undefined']);
    const t=performance.now();
    tab.loadNativeDocument(html,{viewport:{width:800,height:500}});tab.configureNetwork(policy(i));tab.eval(code);
    await settle(tab,s=>s.count==='0');
    tab.eval(`globalThis.privateToken=${JSON.stringify(secret(i))};localStorage.setItem('token',privateToken);globalThis.__originalButton=document.querySelector('#count')`);
    for(let j=0;j<count(i);j++){tab.eval('__originalButton.click()');await settle(tab,s=>s.count===String(j+1));}
    tab.eval('document.querySelector("#load").click()');await settle(tab,s=>s.status==='loading');
    samples.bootMs.push(performance.now()-t);checkIdentity(tab,i);assert.deepEqual(read(tab),expected(i,count(i),'loading'));
    const requests=tab.drainNetwork(policy(i)).requests;assert.equal(requests.length,1);assert.equal(requests[0].url,url);assert.equal(requests[0].operationId,scope(i)+':'+requests[0].sequence);
    let start=performance.now();const diff=tab.snapshot({rebase:false});samples.diffFreezeMs.push(performance.now()-start);samples.diffBytes.push(diff.length);
    start=performance.now();const full=tab.snapshotFull();samples.fullFreezeMs.push(performance.now()-start);samples.fullBytes.push(full.length);
    const file=join(dir,i+'.full');writeFileSync(file,full);
    const header=decodeHeader(diff);records.push({i,diff,file,sequence:requests[0].sequence,kind:header.kind,memorySize:header.memorySize});
    rss();
   }}finally{for(const {tab} of live)tab.dispose();}
   assert.equal(pool.stats().checkedOut,0);rss();
  }
  const freezeWallMs=performance.now()-freezeStart;
  memory.afterFreeze=rss();
  const restoreStart=performance.now(),rev=[...records].reverse();
  for(let k=0;k<rev.length;k+=concurrency){
   const live=await Promise.all(rev.slice(k,k+concurrency).map(async r=>{
    const start=performance.now(),tab=await pool.restore(r.diff,{host:host(r.i)});samples.warmRestoreMs.push(performance.now()-start);return {...r,tab};
   }));rss();
   try{for(const r of live){const t=performance.now();await interact(r.tab,r.i,r.sequence);samples.warmActionMs.push(performance.now()-t);}}finally{for(const r of live)r.tab.dispose();}
  }
  const warmRestoreWallMs=performance.now()-restoreStart;
  memory.afterWarmRestore=rss();
  const poolStats=pool.stats();assert.equal(poolStats.checkedOut,0);
  for(const r of records){
   const t=performance.now();const child=spawnSync(process.execPath,[self,'child',r.file,String(r.i),String(r.sequence)],{encoding:'utf8',timeout:30000});
   samples.coldEndToEndMs.push(performance.now()-t);assert.equal(child.status,0,child.stderr||child.stdout||String(child.error));
   const m=JSON.parse(child.stdout);assert.notEqual(m.pid,process.pid);
   samples.coldRestoreMs.push(m.restoreMs);samples.coldActionMs.push(m.actionMs);samples.coldRssBytes.push(m.peakRssBytes);
  }
  const browser=spawnSync(process.env.STASIS_CHROMIUM||'chromium',['--version'],{encoding:'utf8',timeout:5000});
  console.log(JSON.stringify({sessions,concurrency,bundleBytes:Buffer.byteLength(code),baseBytes:base.length,baseMs,warmupMs,freezeWallMs,warmRestoreWallMs,
   snapshotsByKind:Object.fromEntries([...new Set(records.map(r=>r.kind))].map(k=>[k,records.filter(r=>r.kind===k).length])),
   guestLinearMemoryBytes:[...new Set(records.map(r=>r.memorySize))],
   totalDiffBytes:samples.diffBytes.reduce((a,b)=>a+b,0),totalFullBytes:samples.fullBytes.reduce((a,b)=>a+b,0),
   samples:Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,summary(v)])),poolStats,
   rssBytes:{...memory,peakObserved:peakRss,processMaxRssKiB:process.resourceUsage().maxRSS},
   chromium:{version:browser.status===0?browser.stdout.trim():null,available:browser.status===0,reason:browser.status===0?null:(browser.error?.message||browser.stderr.trim()).slice(0,400)},
   checks:'all fresh tenants blank; own host/storage/DOM identity; pending scoped lease only; wrong tenant response blocked; exact reactive count/layout and completion after warm and cross-process cold restore; duplicate completion rejected',
   node:process.version,platform:process.platform,arch:process.arch},null,2));
 }finally{pool.dispose();rmSync(dir,{recursive:true,force:true});}
}
