import {cooperativeClock} from './cooperative-clock.mjs';
// Real deployed playground, including its own Wasm-bindgen parser and
// compiler/bundler. Never posts a fabricated compiled bundle to the frame.
import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const phase=process.argv[2];assert.ok(['freeze','restore'].includes(phase));
const dir=path.resolve('realworld-results/svelte'),m=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const url=new URL(m.url),orig=url.origin;
const origins=['https://data.jsdelivr.com','https://registry.npmjs.org','https://pkg.svelte.dev'];
const policy=new NetworkPolicy(url.href,'realworld-svelte').allowWorkerNetwork();for(const o of origins)policy.allowCorsOrigin(o);
const sources=new Map(m.entries.filter(x=>x.src&&x.code).map(x=>[x.src,x.code]));
const host=moduleResolverHostEntry(u=>{if(new URL(u).origin!==orig)return null;if(sources.has(u))return sources.get(u);let f=path.join(dir,createHash('sha256').update(u).digest('hex'));if(fs.existsSync(f))return fs.readFileSync(f,'utf8');return null;});
const priorMeta=JSON.parse(fs.readFileSync(path.join(dir,phase==='freeze'?'freeze.json':'compiled-preview-meta.json'),'utf8'));
const turnClock=cooperativeClock(priorMeta.cooperativeClock,{restoring:true});
const start=performance.now(),snapshot=path.join(dir,phase==='freeze'?'snapshot.bin':'compiled-preview.bin');
const helper=process.env.STASIS_REALWORLD_NATIVE_LAYOUT_HELPER;
const layoutProvider=helper?((tree,viewport,extras)=>{const q=spawnSync(helper,[],{input:JSON.stringify([tree,viewport,extras]),maxBuffer:64*1024*1024,timeout:20000});if(q.status!==0)throw new Error('native layout helper failed: '+String(q.stderr));const d=JSON.parse(q.stdout);if(d.e)throw new Error(d.e);return d.v;}):undefined;
const e=await restoreEngine(fs.readFileSync(snapshot),{host,clock:turnClock.clock,pool:false,layoutProvider});const restoreMs=Math.round(performance.now()-start),network=[],checkpointErrors=[];
function allowed(raw){try{const u=new URL(raw);if(u.protocol!=='https:'||u.username||u.password)return false;
 if(u.origin===orig)return u.pathname!=='/content.json';
 return(u.origin===origins[0]&&u.pathname.startsWith('/v1/packages/npm/')&&u.pathname.endsWith('/resolved'))||
 (u.origin===origins[1]&&u.pathname.includes('/-/')&&u.pathname.endsWith('.tgz'))||
 (u.origin===origins[2]&&u.pathname.startsWith('/svelte/'));
}catch{return false;}}
async function pump(){
 if(turnClock.clock)turnClock.turn();else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15);
 try{e.tick();}catch(err){checkpointErrors.push(String(err));if(!/microtask checkpoint limit exceeded/.test(String(err)))throw err;}
 const batch=e.drainNetwork(policy);
 for(const r of batch.requests){
  if(r.method!=='GET'||!allowed(r.url)||network.length>=96){e.completeNetwork(policy,r.sequence,'denied');continue;}
  const cache=path.join(dir,'network-'+createHash('sha256').update(r.url).digest('hex'));let hs,body;
  if(process.env.STASIS_REALWORLD_REUSE_CACHE==='1'&&fs.existsSync(cache+'.body')&&fs.existsSync(cache+'.headers')){body=fs.readFileSync(cache+'.body');hs=fs.readFileSync(cache+'.headers','utf8');}
  else{
   const hdr=path.join(dir,'compiled-headers.tmp'),p=spawnSync('curl',['--proto','=https','--max-time','15','--max-filesize','4194304','-sS','-H','Origin: '+orig,'-D',hdr,r.url],{maxBuffer:4205000,timeout:18000});
   if(p.status!==0){e.completeNetwork(policy,r.sequence,'transport-error');continue;}
   hs=fs.readFileSync(hdr,'utf8');body=p.stdout;fs.writeFileSync(cache+'.body',body);fs.writeFileSync(cache+'.headers',hs);
  }
  const last=hs.trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/),status=last.shift()?.match(/^HTTP\/\S+\s+(\d+)\s*(.*)/);
  if(!status){e.completeNetwork(policy,r.sequence,'transport-error');continue;}
  const headers=last.map(l=>{const j=l.indexOf(':');return j>0?[l.slice(0,j).trim(),l.slice(j+1).trim()]:null}).filter(Boolean);
  try{e.completeNetwork(policy,r.sequence,{status:+status[1],statusText:status[2],headers,body,url:r.url,redirected:false});}
  catch(err){checkpointErrors.push(String(err));if(!/microtask checkpoint limit exceeded/.test(String(err)))throw err;}
  network.push({url:r.url,status:+status[1],bytes:body.length});
 }
}
function frameState(){
 const f=e.eval("__stasisFrameIds().find(f=>f.title==='Result')");
 if(!f?.loaded)return {frame:f,heading:null};
 const content=e.evalFrame(f.id,`({heading:document.querySelector('h1')?.textContent||null,button:document.querySelector('button')?.textContent||null,input:document.querySelector('input')?.value??null,body:document.body.textContent.slice(0,200)})`);
 return {frame:f,...content};
}
const editorModel=()=>e.eval("document.querySelector('.cm-content')?.cmTile?.view?.state?.doc?.toString()||null");
const overlay=()=>e.eval("document.querySelector('.iframe-container')?.textContent?.trim().slice(0,400)||''");
async function waitFor(label,predicate,max=100){
 for(let i=0;i<=max;i++){
  const s=frameState();if(predicate(s))return {state:s,turns:i};
  if(i%5===0)console.error(label,i,JSON.stringify({s,overlay:overlay(),pending:e.pendingNetwork().length}));
  if(i<max)await pump();
 }
 throw Error(label+' unproven: '+JSON.stringify({state:frameState(),overlay:overlay(),editor:editorModel()?.slice(0,250),diagnostics:e.eval('__probeLogs||[]'),network,checkpointErrors}));
}
function click(s){e.evalFrame(s.frame.id,"document.querySelector('button').click();true");}
async function sourceEdit(from,to){
 const result=e.eval(`(()=>{const c=document.querySelector('.cm-content');const span=[...c.querySelectorAll('span')].find(x=>x.textContent===${JSON.stringify("'"+from+"'")});if(!span||span.firstChild.nodeType!==3)return false;const n=span.firstChild;c.focus();const sel=document.getSelection();sel.collapse(n,Math.max(0,n.length-1));const ok=c.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertText',data:${JSON.stringify(to)},bubbles:true,cancelable:true}));if(ok){n.data=${JSON.stringify("'"+to+"'")};sel.collapse(n,Math.max(0,n.length-1));c.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:${JSON.stringify(to)},bubbles:true}));}return ok})()`);
 assert.equal(result,true);
 for(let i=0;i<20&&!editorModel()?.includes("'"+to+"'");i++)await pump();
 assert.ok(editorModel()?.includes("'"+to+"'"));
}
try{
 if(phase==='freeze'){
  const initial=await waitFor('actual deployed Hello world preview',s=>s.heading==='Hello world!'&&/clicks:\s*0/i.test(s.button||''),120);
  const f=initial.state.frame.id;e.evalFrame(f,"globalThis.__proofButton=document.querySelector('button');true");
  click(initial.state);const after=await waitFor('real preview click',s=>s.heading==='Hello world!'&&/clicks:\s*1/i.test(s.button||''),10);
  const bytes=e.snapshotFull();fs.writeFileSync(path.join(dir,'compiled-preview.bin'),bytes);
  const meta={phase,pid:process.pid,initial,after,bytes:bytes.length,restoreMs,network,checkpointErrors,cooperativeClock:turnClock.state()};fs.writeFileSync(path.join(dir,'compiled-preview-meta.json'),JSON.stringify(meta));console.log(JSON.stringify(meta));
 }else{
  const previous=JSON.parse(fs.readFileSync(path.join(dir,'compiled-preview-meta.json'),'utf8'));assert.notEqual(previous.pid,process.pid);
  const restored=frameState();assert.deepEqual(restored,previous.after.state);assert.equal(e.evalFrame(restored.frame.id,"__proofButton===document.querySelector('button')"),true);
  click(restored);const next=await waitFor('new click after cold restore',s=>s.heading==='Hello world!'&&/clicks:\s*2/i.test(s.button||''),12);
  await sourceEdit('world','restored');const changed=await waitFor('real editor-triggered recompilation',s=>s.heading==='Hello restored!'&&s.input==='restored',120);
  click(changed.state);const after=await waitFor('new compiled component click',s=>s.heading==='Hello restored!'&&/clicks:\s*1/i.test(s.button||''),12);
  console.log(JSON.stringify({phase,pid:process.pid,restoreMs,restored,next,changed,after,network,checkpointErrors,cooperativeClock:turnClock.state(),result:'DEPLOYED_COMPILED_PREVIEW_PASS'}));
 }
}finally{e.dispose();}
