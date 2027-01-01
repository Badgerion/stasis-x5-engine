// Model-level editor resumption on the real deployed Svelte playground.
// First capture with prepare.py + probe.mjs svelte freeze on the same build.
// This intentionally does NOT assert the compiled iframe preview or browser-
// accurate caret geometry; those require additional browser capabilities.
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
  const before=model();
  assert.ok(before?.includes("$state('world')"),'Live editor did not initialize');
  e.eval("globalThis.__editorProofView=document.querySelector('.cm-content').cmTile.view");
  await edit('world','snapshot');
  const after=model();assert.notEqual(before,after);
  const bytes=e.snapshotFull();fs.writeFileSync(path.join(dir,'editor.bin'),bytes);
  fs.writeFileSync(path.join(dir,'editor-meta.json'),JSON.stringify({pid:process.pid,model:after}));
  console.log(JSON.stringify({phase,pid:process.pid,modelChanged:true,bytes:bytes.length,errors}));
 }else{
  const prior=JSON.parse(fs.readFileSync(path.join(dir,'editor-meta.json')));
  assert.notEqual(process.pid,prior.pid);
  assert.equal(model(),prior.model);
  assert.equal(e.eval("document.querySelector('.cm-content').cmTile.view===__editorProofView"),true);
  await edit('snapshot','restored');
  assert.ok(model().includes("$state('restored')"));
  console.log(JSON.stringify({phase,pid:process.pid,priorModelPreserved:true,sameEditorView:true,newEditCommitted:true,errors,result:'EDITOR_MODEL_PASS'}));
 }
}finally{e.dispose()}
