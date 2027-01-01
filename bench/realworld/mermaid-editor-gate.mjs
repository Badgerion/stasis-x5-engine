// Real deployed Mermaid Live editor/diagram checkpoint. Requires the
// original page snapshot from the bounded live app diagnostic on this
// exact guest build. No app source/model or rendering substitution.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
import {createNativeLayoutProvider} from '../../src/native-layout.js';
const phase=process.argv[2]||'freeze',editorOnly=process.argv.includes('--editor-only'),singleLine=process.argv.includes('--single-line'),prefix=(editorOnly?'editor-only':'editor')+(singleLine?'-single-line':''),ready=phase==='freeze'&&process.argv.includes('--ready');
const normalize=s=>String(s??'').replace(/\r\n/g,'\n');
const codeFor=(label,other)=>singleLine?'flowchart TD; A['+label+'] --> B['+other+']':'flowchart TD\n A['+label+'] --> B['+other+']';
const dir=path.resolve('realworld-results/mermaid');
const site='https://mermaid.live/';
const policy=new NetworkPolicy(site,'realworld-mermaid');
const editorModule='https://mermaid.live/_app/immutable/chunks/DH0tSlBt.js';
const requested=[],network=[],trace=process.env.STASIS_REALWORLD_TRACE==='1';
let layoutCalls=0;
// The scoped editor checkpoint intentionally preserves its original
// captured-source authorization; do not turn a diagram/worker denial
// into new ambient module imports during the editor-only continuation.
const initialSources=new Map(JSON.parse(fs.readFileSync(path.join(dir,'freeze.json'),'utf8')).modules
  .filter(m=>m.status==='ok').map(m=>[m.url,m.bytes]));
const permitted=editorOnly?new Set(initialSources.keys()):null;
const maxSourceBytes=8*1024*1024,maxCaptureBytes=64*1024*1024,maxURLs=384;
const knownSources=new Map(initialSources);
if(phase==='restore'||ready){
  const prior=JSON.parse(fs.readFileSync(path.join(dir,prefix+(ready?'-ready.json':'-freeze.json')),'utf8'));
  for(const r of prior.requested??[])if(r.status==='captured')knownSources.set(r.url,r.bytes);
}
let capturedBytes=Array.from(knownSources.values()).reduce((a,b)=>a+(Number(b)||0),0);
function allowed(u){try{let x=new URL(u);return x.origin===new URL(site).origin&&x.protocol==='https:'&&!x.username&&!x.password&&!x.hash}catch{return false}}
const host=moduleResolverHostEntry(u=>{
  if(!allowed(u)||new URL(u).pathname.indexOf('/_app/immutable/')!==0||requested.length>=384||(!knownSources.has(u)&&knownSources.size>=maxURLs)||(permitted&&!permitted.has(u)))return null;
  if(trace)console.error('module',u);
  const cache=path.join(dir,createHash('sha256').update(u).digest('hex'));
  if(!fs.existsSync(cache)){
    const p=spawnSync('curl',['--proto','=https','--max-time','12','--max-filesize','8388608','-fsS',u],{maxBuffer:8400000,timeout:15000});
    if(p.status!==0||!p.stdout.length){requested.push({url:u,status:'unavailable'});return null;}
    fs.writeFileSync(cache,p.stdout);
  }
  const bytes=fs.statSync(cache).size,previous=Number(knownSources.get(u)||0);
  if(bytes>maxSourceBytes||capturedBytes-previous+bytes>maxCaptureBytes){requested.push({url:u,status:'byte-budget'});return null;}
  capturedBytes+=bytes-previous;knownSources.set(u,bytes);requested.push({url:u,status:'captured',bytes});return fs.readFileSync(cache,'utf8');
});
const helper=process.env.STASIS_REALWORLD_NATIVE_LAYOUT_HELPER;
const tracePortable=process.env.STASIS_REALWORLD_TRACE_LAYOUT==='1'&&!helper?createNativeLayoutProvider():null;
const layoutProvider=(helper||tracePortable)?((tree,viewport,extras)=>{
  const call=++layoutCalls,start=performance.now();if(trace)console.error('native layout begin',call);
  try{
    if(tracePortable)return tracePortable(tree,viewport,extras);
    const r=spawnSync(helper,[],{input:JSON.stringify([tree,viewport,extras]),maxBuffer:64*1024*1024,timeout:90000});
    if(r.status!==0)throw new Error('native layout helper failed: '+String(r.error||r.stderr));
    const x=JSON.parse(r.stdout);if(x.e)throw new Error(x.e);return x.v;
  }finally{
    if(trace)console.error('native layout end',call,Math.round(performance.now()-start)+'ms',tracePortable?.cacheStats?.());
  }
}):undefined;
const restoreAt=performance.now();console.error('restore initial app checkpoint',phase);
const e=await restoreEngine(fs.readFileSync(path.join(dir,phase==='freeze'?(ready?prefix+'-ready.bin':'snapshot.bin'):prefix+'-snapshot.bin')),{host,layoutProvider,pool:false});
const restoreMs=Math.round(performance.now()-restoreAt);console.error('restored app checkpoint',restoreMs+'ms');
const output={phase,editorOnly,singleLine,pid:process.pid,requested,network,restoreMs,result:'NOT_PROVEN'};
if(ready)for(const [url,bytes] of knownSources)if(!initialSources.has(url))requested.push({url,status:'captured',bytes});
function state(withGeometry=true){return e.eval(`(()=>{
 const api=globalThis.__mermaidEditorApi,ed=api?.getEditors().find(e=>e.getDomNode()?.isConnected&&String(e.getModel()?.uri||'').includes('mermaid.mmd')),model=ed?.getModel();
 const svgs=Array.from(document.querySelectorAll('svg')).filter(s=>s.id?.startsWith('graph-'));
 const normalizeLabel=value=>String(value??'').replace(/\\s+/g,' ').trim();
 // SVG textContent concatenates tspans with no implied space. Reconstruct
 // each real text element independently from its direct tspan line groups;
 // never concatenate unrelated labels or derive labels from editor text.
 function labelNodes(svg){return [...svg.querySelectorAll('text,foreignObject')].map(el=>{
   const directLines=[...el.children].filter(n=>n.localName==='tspan'),lines=(directLines.length?directLines.map(n=>normalizeLabel(n.textContent)):[normalizeLabel(el.textContent)]).filter(Boolean);
   return {tag:el.localName,raw:el.textContent,lines,label:lines.join(' '),spans:[...el.querySelectorAll('tspan')].map(n=>({text:n.textContent,x:n.getAttribute('x'),y:n.getAttribute('y'),dy:n.getAttribute('dy'),class:n.getAttribute('class')}))};
 }).filter(n=>n.label)}
 function graphState(svg){const elements=labelNodes(svg),seen=new Set(elements.map(n=>n.label)),paths=[...svg.querySelectorAll('path')];
   return {id:svg.id,text:svg.textContent.trim().slice(-1000),labelNodes:elements,labels:['Christmas','Stasis checkpoint','Stasis restored','Snapshot retained','Cold continuation'].filter(label=>seen.has(label)),paths:paths.length,pathData:paths.map(path=>path.getAttribute('d')),groups:svg.querySelectorAll('g').length};}
 return {editor:!!ed,model:!!model,uri:model?String(model.uri):null,value:model?.getValue()||null,eol:model?.getEOL()||null,
   lines:ed?.getDomNode()?.querySelectorAll('.view-lines .view-line').length||0,rendered:Array.from(ed?.getDomNode()?.querySelectorAll('.view-lines .view-line')||[]).map(n=>n.textContent.replace(/\\s+/g,' ')),
   width:${withGeometry}?ed?.getDomNode()?.getBoundingClientRect().width||0:null,layoutHeight:ed?.getLayoutInfo()?.height||0,visible:ed?.getVisibleRanges()||[],
   graph:svgs.map(graphState),previewGraphIds:svgs.filter(svg=>svg.parentElement?.id==="container").map(svg=>svg.id),
   firstGraphIdentity:!!globalThis.__mermaidFirstGraph&&__mermaidFirstGraph.isConnected&&document.getElementById(__mermaidFirstGraph.id)===__mermaidFirstGraph&&[...__mermaidFirstGraph.querySelectorAll('path')].every((p,i)=>p===__mermaidFirstGraphPaths[i])&&__mermaidFirstGraph.querySelectorAll('path').length===__mermaidFirstGraphPaths.length,
   editorIdentity:!!ed&&ed===globalThis.__mermaidOriginalEditor&&model===globalThis.__mermaidOriginalModel&&ed.getDomNode()===globalThis.__mermaidOriginalNode,
   stay:!!Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Stay in mermaid.live')
 }
})()`)}
function pump(){
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,40);
  const started=performance.now();if(trace)console.error('guest tick begin');
  const timerError=e.eval(`(()=>{try{__stasisRunTimers();return null}catch(error){return String(error)+" "+String(error.stack)}})()`);
  if(trace)console.error('guest tick end',Math.round(performance.now()-started)+'ms');
  if(timerError)throw new Error(timerError);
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
function until(predicate,label,turns=60,geometry=false){
  for(let i=0;i<=turns;i++){const s=state(geometry);if(predicate(s))return geometry?s:state(true);if(trace||i%10===0)console.error(label,i,JSON.stringify(s));if(i<turns)pump()}
  throw new Error('real app failed gate '+label);
}
function editorViewReady(s,label,other){return s.lines>0&&s.rendered.join(' ').includes(label)&&s.rendered.join(' ').includes(other)&&s.layoutHeight>0&&(singleLine||(s.lines>=2&&s.visible.some(r=>r.startLineNumber<=1&&r.endLineNumber>=2)));}
function matchingGraph(s,label,other){return s.graph.find(g=>g.labels.includes(label)&&g.labels.includes(other)&&g.paths>0&&g.pathData.length===g.paths&&g.pathData.every(d=>typeof d==='string'&&d.length>0)&&g.groups>0);}
function edit(code,label,other){
  console.error('real keyboard edit',label);
  const raw=e.eval(`(()=>{
    const ed=__mermaidOriginalEditor,m=ed.getModel();
    ed.focus();ed.setSelection(m.getFullModelRange());ed.trigger('keyboard','type',{text:${JSON.stringify(code)}});ed.revealLine(${singleLine?1:2});return m.getValue()
  })()`);
  assert.equal(normalize(raw),code);
  console.error('actual model changed, waiting for rendered lines');
  const s=until(s=>s.editorIdentity&&s.value===raw&&editorViewReady(s,label,other)&&(editorOnly||matchingGraph(s,label,other)),(editorOnly?'actual editor ':'actual graph ')+label);
  assert.ok(s.width>0);return s;
}
try{
 if(phase==='freeze'){
  console.error('load actual already-captured Monaco public API');
  e.eval(`import(${JSON.stringify(editorModule)}).then(m=>globalThis.__mermaidEditorApi=m.p)`);
  console.error('Monaco API imported, inspecting mounted editor');
  output.initial=until(s=>s.editor&&s.model&&s.lines>0&&s.width>0,'mounted real editor',60,true);
  console.error('actual editor mounted',JSON.stringify(output.initial));
  if(output.initial.stay){
    console.error("dismiss actual stay-in-mermaid overlay");
    assert.equal(e.eval("(()=>{const b=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()==='Stay in mermaid.live');b.click();return true})()"),true);
    until(s=>!s.stay,'dismiss actual welcome overlay');
  }
  e.eval(`globalThis.__mermaidOriginalEditor=__mermaidEditorApi.getEditors().find(e=>e.getDomNode()?.isConnected&&String(e.getModel()?.uri||'').includes('mermaid.mmd'));
    globalThis.__mermaidOriginalModel=__mermaidOriginalEditor.getModel();globalThis.__mermaidOriginalNode=__mermaidOriginalEditor.getDomNode()`);
  if(!ready){console.error('save actual dismissed editor-ready checkpoint');fs.writeFileSync(path.join(dir,prefix+'-ready.bin'),e.snapshotFull());fs.writeFileSync(path.join(dir,prefix+'-ready.json'),JSON.stringify({requested},null,2));}
  output.first=edit(codeFor('Stasis checkpoint','Snapshot retained'),'Stasis checkpoint','Snapshot retained');
  if(!editorOnly){
    const graph=matchingGraph(output.first,'Stasis checkpoint','Snapshot retained');assert.ok(graph&&output.first.previewGraphIds.includes(graph.id),'actual SVG is placed in Mermaid preview container');
    e.eval(`globalThis.__mermaidFirstGraph=document.getElementById(${JSON.stringify(graph.id)});globalThis.__mermaidFirstGraphPaths=[...__mermaidFirstGraph.querySelectorAll('path')]`);
    assert.equal(state(false).firstGraphIdentity,true);
  }
  console.error('checkpoint edited editor and view');
  fs.writeFileSync(path.join(dir,prefix+'-snapshot.bin'),e.snapshotFull());
  output.snapshotBytes=fs.statSync(path.join(dir,prefix+'-snapshot.bin')).size;output.result=(editorOnly?'MERMAID_EDITOR_ONLY':'MERMAID_EDITOR')+(singleLine?'_SINGLE_LINE':'')+'_FROZEN';
 }else{
  output.restored=state();
  assert.equal(output.restored.editorIdentity,true);
  const previous=JSON.parse(fs.readFileSync(path.join(dir,prefix+'-freeze.json'),'utf8'));
  assert.equal(previous.result,(editorOnly?'MERMAID_EDITOR_ONLY':'MERMAID_EDITOR')+(singleLine?'_SINGLE_LINE':'')+'_FROZEN');
  assert.equal(output.restored.value,previous.first.value);assert.equal(output.restored.eol,previous.first.eol);
  assert.equal(normalize(output.restored.value),codeFor('Stasis checkpoint','Snapshot retained'));
  assert.ok(editorViewReady(output.restored,'Stasis checkpoint','Snapshot retained'));
  if(!editorOnly){
    assert.equal(output.restored.firstGraphIdentity,true);
    const previousGraph=matchingGraph(previous.first,'Stasis checkpoint','Snapshot retained');
    const restoredGraph=matchingGraph(output.restored,'Stasis checkpoint','Snapshot retained');
    assert.ok(previousGraph&&restoredGraph&&output.restored.previewGraphIds.includes(restoredGraph.id),'actual first SVG remains in Mermaid preview container');
    assert.deepEqual(restoredGraph,previousGraph,'actual SVG label elements and path data survive exactly');
  }
  output.second=edit(codeFor('Stasis restored','Cold continuation'),'Stasis restored','Cold continuation');
  if(!editorOnly){
    const first=matchingGraph(output.restored,'Stasis checkpoint','Snapshot retained');
    const second=matchingGraph(output.second,'Stasis restored','Cold continuation');
    assert.ok(second&&first&&second.id!==first.id&&output.second.previewGraphIds.includes(second.id),'real second render places a distinct SVG in Mermaid preview container');
    assert.ok(!second.labels.includes('Stasis checkpoint')&&!second.labels.includes('Snapshot retained'));
    assert.equal(e.eval(`document.getElementById(${JSON.stringify(second.id)})!==__mermaidFirstGraph`),true);
  }
  output.result=(editorOnly?'MERMAID_EDITOR_ONLY':'MERMAID_EDITOR')+(singleLine?'_SINGLE_LINE':'')+'_COLD_PASS';
 }
}catch(err){output.error=String(err?.stack||err);process.exitCode=1;}
finally{
  try{output.logs=e.eval('__probeLogs||[]');output.rejections=e.eval("__stasisTakeUnhandledRejections().rejections.map(x=>({reason:String(x.reason),stack:String(x.reason?.stack||'').slice(0,2000)}))");output.final=state()}catch{}
  if(tracePortable)output.layoutCache=tracePortable.cacheStats();
  e.dispose();fs.writeFileSync(path.join(dir,prefix+'-'+phase+'.json'),JSON.stringify(output,null,2));console.log(JSON.stringify(output))
}
