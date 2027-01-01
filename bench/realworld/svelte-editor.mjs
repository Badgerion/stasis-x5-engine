// Model-level editor resumption on the real deployed Svelte playground.
// First capture with prepare.py + probe.mjs svelte freeze on the same build.
// Model checks always run; optional caret checks also exercise the original
// CodeMirror view. The compiled iframe preview is not asserted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {restoreEngine,moduleResolverHostEntry} from '../../src/index.js';
const dir=path.resolve('realworld-results/svelte'),phase=process.argv[2];
assert.ok(['freeze','restore'].includes(phase),'Usage: svelte-editor.mjs freeze|restore');
const manifest=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const origin=new URL(manifest.url).origin;
const sources=new Map(manifest.entries.filter(x=>x.src&&x.code).map(x=>[x.src,x.code]));
const host=moduleResolverHostEntry(url=>{
 if(new URL(url).origin!==origin)return null;
 if(sources.has(url))return sources.get(url);
 const file=path.join(dir,createHash('sha256').update(url).digest('hex'));
 return fs.existsSync(file)?fs.readFileSync(file,'utf8'):null;
});
const e=await restoreEngine(fs.readFileSync(path.join(dir,phase==='freeze'?'snapshot.bin':'editor.bin')),{host,pool:false});
const model=()=>e.eval("document.querySelector('.cm-content')?.cmTile?.view?.state?.doc?.toString()||null");
const errors=[];
const verifyCaret=process.env.STASIS_VERIFY_EDITOR_CARET==='1';
function caretProof(word){
 const value=e.eval(`(()=>{const c=document.querySelector('.cm-content');
   const span=[...c.querySelectorAll('span')].find(x=>x.textContent===${JSON.stringify("'"+word+"'")});
   const n=span?.firstChild;if(!n||n.nodeType!==3)return null;
   const rect=r=>({left:r.left,top:r.top,width:r.width,height:r.height,right:r.right,bottom:r.bottom});
   const range=document.createRange();range.setStart(n,1);range.setEnd(n,n.length-1);
   const boxes=Array.from(range.getClientRects(),rect),bounds=rect(range.getBoundingClientRect());
   range.collapse(false);const collapsed=Array.from(range.getClientRects(),rect);
   const v=c.cmTile.view,pos=v.state.doc.toString().indexOf(${JSON.stringify("'"+word+"'")})+1;
   const cm=v.coordsAtPos(pos);
   return {boxes,bounds,collapsed,cm:cm?{left:cm.left,right:cm.right,top:cm.top,bottom:cm.bottom}:null};
 })()`);
 assert.ok(value?.boxes.length>0,'Live selection has no native text rectangles');
 assert.ok(value.boxes.every(b=>Number.isFinite(b.left)&&Number.isFinite(b.top)&&b.width>0&&b.height>0),'Invalid live selection rectangles');
 assert.ok(value.bounds.width>=5&&value.bounds.height>=5,'Live text range is implausibly small');
 assert.ok(value.collapsed.length>0&&value.collapsed.every(b=>Math.abs(b.width)<0.01&&b.height>0),'Collapsed caret has no native height');
 assert.ok(value.cm&&Object.values(value.cm).every(Number.isFinite)&&value.cm.bottom-value.cm.top>=5,'CodeMirror coordsAtPos did not return a plausible caret');
 return {...value,plausibleTextScale:value.bounds.height>=5&&value.bounds.width>=5};
}
async function showInput(){
 // The deployed responsive playground may select its output pane by
 // default. Use the original input/output checkbox, not injected CSS.
 const switched=e.eval(`(()=>{const t=document.querySelector('.input-output-toggle input');
   if(t?.checked){t.click();return true;}return false;
 })()`);
 if(switched){
   for(let i=0;i<5;i++){await new Promise(r=>setTimeout(r,15));try{e.tick()}catch(_){/* separate unsupported animation callbacks */}}
 }
 const view=e.eval("document.querySelector('.cm-content')?.getBoundingClientRect()?.left");
 assert.ok(Number.isFinite(view)&&view>=-1,'Actual source pane is not visible');
}
async function edit(from,to){
 const attempt=e.eval(`(()=>{
   const c=document.querySelector('.cm-content');
   const span=[...c.querySelectorAll('span')].find(x=>x.textContent===${JSON.stringify("'"+from+"'")});
   if(!span||span.firstChild.nodeType!==3)return {found:false};
   const n=span.firstChild;c.focus();let sel=document.getSelection();sel.collapse(n,Math.max(0,n.length-1));
   const ok=c.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertText',data:${JSON.stringify(to)},bubbles:true,cancelable:true}));
   if(ok){
    // Emulate the browser's native contenteditable edit; CodeMirror's
    // original mutation observer and input handlers update its model.
    n.data=${JSON.stringify("'"+to+"'")};
    sel.collapse(n,Math.max(0,n.length-1));
    c.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:${JSON.stringify(to)},bubbles:true}));
   }
   return {found:true,accepted:ok};
 })()`);
 assert.deepEqual(attempt,{found:true,accepted:true});
 for(let i=0;i<20;i++){
  await new Promise(r=>setTimeout(r,10));
  try{e.tick()}catch(err){errors.push(String(err))}
  if(model()?.includes("$state('"+to+"')"))return;
 }
 assert.ok(model()?.includes("$state('"+to+"')"),'Original editor model did not accept input');
}
try{
 if(phase==='freeze'){
  if(verifyCaret)await showInput();
  const before=model();
  assert.ok(before?.includes("$state('world')"),'Live editor did not initialize');
  e.eval("globalThis.__editorProofView=document.querySelector('.cm-content').cmTile.view");
  await edit('world','snapshot');
  const after=model();assert.notEqual(before,after);
  const caret=verifyCaret?caretProof('snapshot'):null;
  const bytes=e.snapshotFull();fs.writeFileSync(path.join(dir,'editor.bin'),bytes);
  fs.writeFileSync(path.join(dir,'editor-meta.json'),JSON.stringify({pid:process.pid,model:after,caret}));
  console.log(JSON.stringify({phase,pid:process.pid,modelChanged:true,bytes:bytes.length,caret,errors}));
 }else{
  const prior=JSON.parse(fs.readFileSync(path.join(dir,'editor-meta.json')));
  assert.notEqual(process.pid,prior.pid);
  assert.equal(model(),prior.model);
  assert.equal(e.eval("document.querySelector('.cm-content').cmTile.view===__editorProofView"),true);
  const restoredCaret=verifyCaret?caretProof('snapshot'):null;
  if(verifyCaret)assert.deepEqual(restoredCaret,prior.caret,'Caret geometry changed across the cold boundary');
  await edit('snapshot','restored');
  assert.ok(model().includes("$state('restored')"));
  const nextCaret=verifyCaret?caretProof('restored'):null;
  if(verifyCaret)assert.ok(!errors.some(error=>/getClientRects|getBoundingClientRect|coordsIn/.test(error)),'Range API failed in editor tick');
  console.log(JSON.stringify({phase,pid:process.pid,priorModelPreserved:true,sameEditorView:true,newEditCommitted:true,restoredCaret,nextCaret,errors,result:verifyCaret?'EDITOR_RANGE_API_PASS':'EDITOR_MODEL_PASS'}));
 }
}finally{e.dispose()}
