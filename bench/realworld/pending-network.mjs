import fs from 'node:fs';import {spawnSync} from 'node:child_process';import {createEngine,restoreEngine,NetworkPolicy,moduleResolverHostEntry} from '../../src/index.js';
const [phase]=process.argv.slice(2),dir='realworld-results/todo/',m=JSON.parse(fs.readFileSync(dir+'input.json')),policy=new NetworkPolicy(m.url,'actual-todomvc-learn'),host=moduleResolverHostEntry(()=>null);
const state=e=>e.eval("({sidebar:!!document.querySelector('aside.learn'),text:document.querySelector('aside.learn')?.textContent.slice(0,160)||null,bodyClass:document.body.className})");
if(phase==='freeze'){
 const e=await createEngine({host});e.loadNativeDocument(fs.readFileSync(m.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:m.styles});e.configureNetwork(policy);e.runScripts(m.entries,m.url);
 let batch=e.drainNetwork(policy),r=batch.requests.find(x=>x.url==='https://todomvc.com/learn.json');if(!r)throw Error('learn request absent');
 let t=performance.now(),snap=e.snapshotFull(),ms=performance.now()-t;fs.writeFileSync(dir+'leased.bin',snap);fs.writeFileSync(dir+'leased.json',JSON.stringify(r));console.log(JSON.stringify({phase,pid:process.pid,request:r.url,sequence:r.sequence,lease:e.pendingNetwork(),before:state(e),bytes:snap.length,freezeMs:ms}));e.dispose();
}else{
 const r=JSON.parse(fs.readFileSync(dir+'leased.json')),snap=fs.readFileSync(dir+'leased.bin');let t=performance.now();const e=await restoreEngine(snap,{host});let restoreMs=performance.now()-t,before=state(e),leased=e.pendingNetwork(),drained=e.drainNetwork(policy);
 // Only this known public GET is dispatched. No other destinations or mutations.
 const p=spawnSync('curl',['--proto','=https','--max-time','15','--max-filesize','4194304','-fsS',r.url],{maxBuffer:4205000});if(p.status!==0)throw Error('live HTTP failed');
 let accepted=e.completeNetwork(policy,r.sequence,{status:200,statusText:'OK',headers:[['content-type','application/json']],body:p.stdout,url:r.url,redirected:false});
 console.log(JSON.stringify({phase,pid:process.pid,restoreMs,leased,redrained:drained.requests.length,before,bytes:p.stdout.length,accepted,after:state(e),secondCompletion:e.completeNetwork(policy,r.sequence,'interrupted')})); e.dispose();
}
