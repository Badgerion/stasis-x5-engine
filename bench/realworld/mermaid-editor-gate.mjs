// Real deployed Mermaid Live editor/diagram checkpoint. Requires the
// original page snapshot from the bounded live app diagnostic on this
// exact guest build. No app source/model or rendering substitution.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const phase=process.argv[2]||'freeze',editorOnly=process.argv.includes('--editor-only'),prefix=editorOnly?'editor-only':'editor';
const dir=path.resolve('realworld-results/mermaid');
const site='https://mermaid.live/';
const policy=new NetworkPolicy(site,'realworld-mermaid');
const editorModule='https://mermaid.live/_app/immutable/chunks/DH0tSlBt.js';
const requested=[],network=[];
function allowed(u){try{let x=new URL(u);return x.origin===new URL(site).origin&&x.protocol==='https:'&&!x.username&&!x.password&&!x.hash}catch{return false}}
const host=moduleResolverHostEntry(u=>{
  if(!allowed(u)||new URL(u).pathname.indexOf('/_app/immutable/')!==0||requested.length>=256)return null;
  const cache=path.join(dir,createHash('sha256').update(u).digest('hex'));
  if(!fs.existsSync(cache)){
    const p=spawnSync('curl',['--proto','=https','--max-time','12','--max-filesize','8388608','-fsS',u],{maxBuffer:8400000,timeout:15000});
    if(p.status!==0||!p.stdout.length){requested.push({url:u,status:'unavailable'});return null;}
    fs.writeFileSync(cache,p.stdout);
  }
  requested.push({url:u,status:'captured'});return fs.readFileSync(cache,'utf8');
});
const helper=process.env.STASIS_REALWORLD_NATIVE_LAYOUT_HELPER;
const layoutProvider=helper?((tree,viewport,extras)=>{
  const r=spawnSync(helper,[],{input:JSON.stringify([tree,viewport,extras]),maxBuffer:64*1024*1024,timeout:90000});
  if(r.status!==0)throw new Error('native layout helper failed: '+String(r.error||r.stderr));
  const x=JSON.parse(r.stdout);if(x.e)throw new Error(x.e);return x.v;
}):undefined;
const e=await restoreEngine(fs.readFileSync(path.join(dir,phase==='freeze'?'snapshot.bin':prefix+'-snapshot.bin')),{host,layoutProvider,pool:false});
const output={phase,editorOnly,pid:process.pid,requested,network,result:'NOT_PROVEN'};
function state(){return e.eval(`(()=>{
 const api=globalThis.__mermaidEditorApi,ed=api?.getEditors().find(e=>e.getDomNode()?.isConnected&&String(e.getModel()?.uri||'').includes('mermaid.mmd')),model=ed?.getModel();
 const svgs=Array.from(document.querySelectorAll('svg')).filter(s=>s.textContent?.includes('Christmas')||s.textContent?.includes('Stasis checkpoint')||s.textContent?.includes('Stasis restored'));
 return {editor:!!ed,model:!!model,uri:model?String(model.uri):null,value:model?.getValue()||null,
   lines:ed?.getDomNode()?.querySelectorAll('.view-lines .view-line').length||0,rendered:Array.from(ed?.getDomNode()?.querySelectorAll('.view-lines .view-line')||[]).map(n=>n.textContent.replace(/\\s+/g,' ')),
   width:ed?.getDomNode()?.getBoundingClientRect().width||0,
   graph:svgs.map(s=>({text:s.textContent.trim().slice(-1000),labels:['Christmas','Stasis checkpoint','Stasis restored','Snapshot retained','Cold continuation'].filter(label=>s.textContent.includes(label)),paths:s.querySelectorAll('path').length,groups:s.querySelectorAll('g').length})),
   editorIdentity:!!ed&&ed===globalThis.__mermaidOriginalEditor&&model===globalThis.__mermaidOriginalModel&&ed.getDomNode()===globalThis.__mermaidOriginalNode,
   stay:!!Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Stay in mermaid.live')
 }
})()`)}
function pump(){
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,40);
  e.tick();
  const batch=e.drainNetwork(policy);
  for(const r of batch.requests){
    if(r.method!=='GET'||!allowed(r.url)||network.length>=32){e.completeNetwork(policy,r.sequence,'denied');continue}
    network.push(r.url);
    const h=path.join(dir,'editor-net-headers.tmp');
    const p=spawnSync('curl',['--proto','=https','--max-time','12','--max-filesize','4194304','-fsS','-H','Origin: https://mermaid.live','-D',h,r.url],{maxBuffer:4205000,timeout:15000});
    if(p.status!==0){e.completeNetwork(policy,r.sequence,'transport-error');continue}
    const lines=fs.readFileSync(h,'utf8').trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/),status=lines.shift()?.match(/^HTTP\/\S+\s+(\d+)\s*(.*)/);
    if(!status){e.completeNetwork(policy,r.sequence,'transport-error');continue}
    const headers=lines.map(l=>{let i=l.indexOf(':');return i<0?null:[l.slice(0,i).trim(),l.slice(i+1).trim()]}).filter(Boolean);
    e.completeNetwork(policy,r.sequence,{status:+status[1],statusText:status[2],headers,body:p.stdout,url:r.url,redirected:false});
  }
}
function until(predicate,label,turns=60){
  for(let i=0;i<=turns;i++){const s=state();if(predicate(s))return s;if(i%10===0)console.error(label,i,JSON.stringify(s));if(i<turns)pump()}
  throw new Error('real app failed gate '+label);
}
function edit(code,label,other){
  assert.equal(e.eval(`(()=>{
    const ed=__mermaidOriginalEditor,m=ed.getModel();
    ed.focus();ed.setSelection(m.getFullModelRange());ed.trigger('keyboard','type',{text:${JSON.stringify(code)}});return m.getValue()
  })()`),code);
  const s=until(s=>s.editorIdentity&&s.value===code&&s.lines>0&&s.rendered.join(' ').includes(label)&&s.rendered.join(' ').includes(other)&&(editorOnly||s.graph.some(g=>g.labels.includes(label)&&g.labels.includes(other)&&g.paths>0&&g.groups>0)),(editorOnly?'actual editor ':'actual graph ')+label);
  assert.ok(s.width>0);return s;
}
try{
 if(phase==='freeze'){
  e.eval(`import(${JSON.stringify(editorModule)}).then(m=>globalThis.__mermaidEditorApi=m.p)`);
  output.initial=until(s=>s.editor&&s.model&&s.lines>0&&s.width>0,'mounted real editor');
  if(output.initial.stay){
    assert.equal(e.eval("(()=>{const b=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()==='Stay in mermaid.live');b.click();return true})()"),true);
    until(s=>!s.stay,'dismiss actual welcome overlay');
  }
  e.eval(`globalThis.__mermaidOriginalEditor=__mermaidEditorApi.getEditors().find(e=>e.getDomNode()?.isConnected&&String(e.getModel()?.uri||'').includes('mermaid.mmd'));
    globalThis.__mermaidOriginalModel=__mermaidOriginalEditor.getModel();globalThis.__mermaidOriginalNode=__mermaidOriginalEditor.getDomNode()`);
  output.first=edit('flowchart TD\n A[Stasis checkpoint] --> B[Snapshot retained]','Stasis checkpoint','Snapshot retained');
  fs.writeFileSync(path.join(dir,prefix+'-snapshot.bin'),e.snapshotFull());
  output.snapshotBytes=fs.statSync(path.join(dir,prefix+'-snapshot.bin')).size;output.result=editorOnly?'MERMAID_EDITOR_ONLY_FROZEN':'MERMAID_EDITOR_FROZEN';
 }else{
  output.restored=state();
  assert.equal(output.restored.editorIdentity,true);
  assert.equal(output.restored.value,'flowchart TD\n A[Stasis checkpoint] --> B[Snapshot retained]');
  assert.ok(output.restored.rendered.join(' ').includes('Stasis checkpoint')&&output.restored.rendered.join(' ').includes('Snapshot retained'));
  assert.ok(editorOnly||output.restored.graph.some(g=>g.labels.includes('Stasis checkpoint')&&g.labels.includes('Snapshot retained')&&g.paths>0&&g.groups>0));
  output.second=edit('flowchart TD\n A[Stasis restored] --> B[Cold continuation]','Stasis restored','Cold continuation');
  output.result=editorOnly?'MERMAID_EDITOR_ONLY_COLD_PASS':'MERMAID_EDITOR_COLD_PASS';
 }
}catch(err){output.error=String(err?.stack||err);process.exitCode=1;}
finally{
  try{output.logs=e.eval('__probeLogs||[]');output.rejections=e.eval("__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason))");output.final=state()}catch{}
  e.dispose();fs.writeFileSync(path.join(dir,prefix+'-'+phase+'.json'),JSON.stringify(output,null,2));console.log(JSON.stringify(output))
}
