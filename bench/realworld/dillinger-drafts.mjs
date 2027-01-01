// Actual Dillinger App Router local document manager. This is specifically
// a draft-metadata UI gate, not a Monaco editing or rendered-preview claim.
// Capture via prepare.py markdown first.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';

const phase=process.argv[2]||'freeze';
if(!['freeze','restore'].includes(phase))throw new Error('Expected freeze or restore');
const dir=path.resolve('realworld-results','markdown');
const manifest=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const page=new URL(manifest.url),policy=new NetworkPolicy(page.href,'dillinger-drafts');
policy.allowWorkerNetwork();policy.allowCorsOrigin('https://cdn.jsdelivr.net');
const result={phase,pid:process.pid,url:page.href,modules:[],network:[],result:'NOT_PROVEN'};
const sources=new Map(manifest.entries.filter(e=>e.src&&e.code).map(e=>[e.src,e.code]));
const hash=u=>createHash('sha256').update(u).digest('hex');
function allowed(url){try{const u=new URL(url);return u.protocol==='https:'&&(u.origin===page.origin||(u.origin==='https://cdn.jsdelivr.net'&&u.pathname.startsWith('/npm/monaco-editor@0.55.1/min/vs/')))&&!u.username&&!u.password}catch{return false}}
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
   if(r.method!=='GET'||!allowed(r.url)||result.network.length>=48){
    observed.status='denied';engine.completeNetwork(policy,r.sequence,'denied');continue;
   }
   // Only anonymous public reads. No cookies, authorization headers, or
   // cross-origin requests are forwarded to the actual site.
   const file=path.join(dir,'draft-net-'+hash(r.url));
   const headers=file+'.headers';let body,hs;
   if(process.env.STASIS_REALWORLD_REUSE_CACHE==='1'&&fs.existsSync(file)&&fs.existsSync(headers)){
    body=fs.readFileSync(file);hs=fs.readFileSync(headers,'utf8');
   }else{
    const p=spawnSync('curl',['--proto','=https','--max-time','15','--max-filesize','4194304','-sS','-H','Origin: '+page.origin,'-D',headers+'.partial',r.url],{maxBuffer:4205000,timeout:18000});
    if(p.status!==0){observed.status='transport-error';engine.completeNetwork(policy,r.sequence,'transport-error');continue;}
    body=p.stdout;hs=fs.readFileSync(headers+'.partial','utf8');fs.writeFileSync(file,body);fs.writeFileSync(headers,hs);fs.rmSync(headers+'.partial',{force:true});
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
  const b=Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='New Document');
  const files=JSON.parse(localStorage.getItem('files')||'[]'),current=JSON.parse(localStorage.getItem('currentDocument')||'null');
  const field=Array.from(document.querySelectorAll('input')).find(n=>n.type==='text');
  return {names:Array.from(document.querySelectorAll('button')).map(b=>b.textContent.trim()).filter(t=>t.endsWith('.md')),
    files:files.map(f=>({id:f.id,title:f.title,length:f.body?.length||0})),current:current?{id:current.id,title:current.title}:null,
    editor:document.querySelectorAll('.monaco-editor').length,newButtonHydrated:!!b&&Object.keys(b).some(k=>k.startsWith('__reactFiber$')||k.startsWith('__reactProps$')),
    editTitle:!!document.querySelector('button[aria-label="Edit title"]'),titleField:field?{value:field.value,start:field.selectionStart,end:field.selectionEnd}:null}
 })()`);
}
function until(predicate,limit,label){
 for(let i=0;i<=limit;i++){
  const current=state();if(predicate(current))return current;
  if(i===limit)throw new Error(label+' not observed: '+JSON.stringify(current));
  pump();
 }
}
function clickText(text){
 return engine.eval(`(()=>{const b=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()===${JSON.stringify(text)});if(!b)return false;b.click();return true})()`);
}
function draft(title,count){
 assert.equal(clickText('New Document'),true);
 until(s=>s.names.length===count&&s.editTitle,10,'new document listed');
 engine.eval(`document.querySelector('button[aria-label="Edit title"]').click()`);
 const editing=until(s=>s.titleField&&s.titleField.start===0&&s.titleField.end===s.titleField.value.length,8,'actual selected title field');
 engine.eval(`(()=>{
   const input=Array.from(document.querySelectorAll('input')).find(n=>n.type==='text');
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(title)});
   input.dispatchEvent(new InputEvent('input',{bubbles:true,data:${JSON.stringify(title)}}));
   input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true,keyCode:13,which:13}));
 })()`);
 const renamed=until(s=>s.names.includes(title)&&!s.titleField,10,'actual title rename');
 assert.equal(clickText('Save Session'),true);
 const saved=until(s=>s.files.length===count&&new Set(s.files.map(f=>f.id)).size===count&&s.files.some(f=>f.title===title),10,'actual local session saved');
 return {editing,renamed,saved};
}
try{
 if(phase==='freeze'){
  engine=await createEngine({host,pool:false});
  engine.loadNativeDocument(fs.readFileSync(manifest.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:manifest.styles});
  engine.configureNetwork(policy);
  engine.eval(`globalThis.__draftLogs=[];for(const k of ['error','warn'])console[k]=(...a)=>{if(__draftLogs.length<20)__draftLogs.push(k+': '+a.map(v=>String(v)+(v?.stack?' '+String(v.stack):'')).join(' ').slice(0,1500))};document.readyState='loading'`);
  result.scripts=engine.runScripts(manifest.entries,page.href);
  engine.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
  result.ready=until(s=>s.newButtonHydrated&&s.names.length===1&&s.editTitle,25,'Dillinger hydrated document manager');
  engine.eval("globalThis.__draftNew=Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='New Document')");
  result.draft=draft('Stasis first draft.md',2);
  const bytes=engine.snapshotFull();fs.writeFileSync(path.join(dir,'draft-snapshot.bin'),bytes);
  result.snapshotBytes=bytes.length;result.result='DILLINGER_DRAFT_FROZEN';
 }else{
  const bytes=fs.readFileSync(path.join(dir,'draft-snapshot.bin'));
  const before=JSON.parse(fs.readFileSync(path.join(dir,'draft-freeze.json'),'utf8'));
  assert.notEqual(before.pid,process.pid);
  const started=performance.now();engine=await restoreEngine(bytes,{host,pool:false});
  result.restoreMs=Math.round(performance.now()-started);result.snapshotBytes=bytes.length;
  result.restored=state();assert.deepEqual(result.restored,before.draft.saved);
  result.identity=engine.eval("__draftNew===Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='New Document')");
  assert.equal(result.identity,true);
  result.draft=draft('Stasis second draft.md',3);
  assert.ok(result.draft.saved.files.some(f=>f.title==='Stasis first draft.md'));
  result.result='DILLINGER_DRAFT_UI_PASS';
 }
}catch(error){result.error=String(error);process.exitCode=1}
finally{
 if(engine){
  try{result.logs=engine.eval('__draftLogs||[]');result.rejections=engine.eval("__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason))");result.final=state()}catch{}
  engine.dispose();
 }
 fs.writeFileSync(path.join(dir,'draft-'+phase+'.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify(result));
}
