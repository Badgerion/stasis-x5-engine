// Actual Dillinger App Router local document manager. Default is the
// draft-metadata UI gate; --editor additionally exercises deployed Monaco
// keyboard edits, markdown renderer, DOMPurify and restored model identity.
// Capture via prepare.py markdown first.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,moduleResolverHostEntry,classicWorkerImportHostEntry,NetworkPolicy} from '../../src/index.js';
import {createNativeLayoutProvider} from '../../src/native-layout.js';

const phase=process.argv[2]||'freeze',fromDraft=process.argv.includes('--editor-from-draft'),editorMode=fromDraft||process.argv.includes('--editor'),prefix=fromDraft?'editor-after-draft':editorMode?'editor':'draft';
if(!['freeze','restore'].includes(phase))throw new Error('Expected freeze or restore');
const dir=path.resolve('realworld-results','markdown');
const manifest=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const page=new URL(manifest.url),policy=new NetworkPolicy(page.href,'dillinger-drafts');
policy.allowWorkerNetwork();policy.allowCorsOrigin('https://cdn.jsdelivr.net');
const result={phase,pid:process.pid,url:page.href,editorMode,modules:[],network:[],result:'NOT_PROVEN'};
const helper=process.env.STASIS_REALWORLD_NATIVE_LAYOUT_HELPER;
const layoutTimeout=Number(process.env.STASIS_REALWORLD_LAYOUT_TIMEOUT_MS||20000);
assert.ok(Number.isSafeInteger(layoutTimeout)&&layoutTimeout>=1000&&layoutTimeout<=120000,'invalid optional native helper timeout');
const suppliedLayout=helper?((tree,viewport,extras)=>{const q=spawnSync(helper,[],{input:JSON.stringify([tree,viewport,extras]),maxBuffer:64*1024*1024,timeout:layoutTimeout});if(q.status!==0)throw new Error('native layout helper failed: '+String(q.error||q.stderr));const d=JSON.parse(q.stdout);if(d.e)throw new Error(d.e);return d.v;}):undefined;
result.layoutProvider=helper?'same-source-native-helper':'portable-native-wasm';
// Optional measurements of the actual native transfer (not substituted
// layout). Retain aggregate counts/bytes only, not captured page contents.
const diagnostics=process.env.STASIS_REALWORLD_LAYOUT_DIAGNOSTIC==='1';
const stats={calls:0,maxInputBytes:0,maxOutputBytes:0,maxMs:0,totalMs:0,maxPairs:0,maxStyles:0};
const provider=diagnostics?(suppliedLayout||createNativeLayoutProvider()):suppliedLayout;
const layoutProvider=diagnostics?((tree,viewport,extras)=>{
  const start=performance.now();
  const output=provider(tree,viewport,extras);
  const ms=Math.round(performance.now()-start), input=Buffer.byteLength(JSON.stringify([tree,viewport,extras])), wire=Buffer.byteLength(JSON.stringify(output));
  stats.calls++;stats.maxInputBytes=Math.max(stats.maxInputBytes,input);stats.maxOutputBytes=Math.max(stats.maxOutputBytes,wire);
  stats.maxMs=Math.max(stats.maxMs,ms);stats.totalMs+=ms;
  stats.maxPairs=Math.max(stats.maxPairs,output.styleTable?.pairs.length||0);stats.maxStyles=Math.max(stats.maxStyles,output.styleTable?.styles.length||0);
  console.error('native layout',stats.calls,input,wire,ms);
  return output;
}):suppliedLayout;
if(diagnostics){result.layoutStats=stats;result.workerPressure={maxBefore:0,maxAfter:0,pressuredTurns:0};}
const sources=new Map(manifest.entries.filter(e=>e.src&&e.code).map(e=>[e.src,e.code]));
const hash=u=>createHash('sha256').update(u).digest('hex');
function allowed(url){try{const u=new URL(url);return u.protocol==='https:'&&(u.origin===page.origin||(u.origin==='https://cdn.jsdelivr.net'&&u.pathname.startsWith('/npm/monaco-editor@0.55.1/min/vs/')))&&!u.username&&!u.password}catch{return false}}
function capturedScriptSource(url){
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
}
const workerScript='https://cdn.jsdelivr.net/npm/monaco-editor@0.55.1/min/vs/assets/editor.worker-Be8ye1pW.js';
const host={
 ...moduleResolverHostEntry(capturedScriptSource),
 ...classicWorkerImportHostEntry(page.href,[workerScript],url=>capturedScriptSource(url))
};
let engine;
function pump(){
 Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30);
 const pressure=diagnostics&&engine._inst.ex.stasis_worker_pressure;
 if(typeof pressure==='function'){
  const before=pressure();result.workerPressure.maxBefore=Math.max(result.workerPressure.maxBefore,before);
  if(before>=32)result.workerPressure.pressuredTurns++;
  engine.tick();result.workerPressure.maxAfter=Math.max(result.workerPressure.maxAfter,pressure());
  if(before>=32)console.error('worker pressure relieved',before,pressure());
 }else engine.tick();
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
const firstMarkdown='# Stasis editor checkpoint\n\nActual **bold** text.\n\n<img src=x onerror="globalThis.__unsafeRan=true">\n\n<a href="javascript:bad()">unsafe</a>';
const secondMarkdown='# Stasis editor restored\n\nEdited **again** after restore.\n\n<img src=x onerror="globalThis.__unsafeRan=true">\n\n<a href="javascript:bad()">unsafe</a>';
function editorState(){
 return engine.eval(`(()=>{const api=globalThis.monaco?.editor,models=api?.getModels()||[],editors=api?.getEditors()||[],ed=editors[0],m=ed?.getModel(),p=document.querySelector('#preview'),stored=JSON.parse(localStorage.getItem('currentDocument')||'null'),files=JSON.parse(localStorage.getItem('files')||'[]');
  const content=ed?.getDomNode()?.querySelector('.view-lines');const unsafe=Array.from(p?.querySelectorAll('*')||[]).some(n=>Array.from(n.attributes).some(a=>/^on/i.test(a.name)||/^javascript:/i.test(a.value)));
  return {models:models.length,editors:editors.length,language:m?.getLanguageId()||null,value:m?.getValue()||null,selection:ed?.getSelection()||null,
  width:ed?.getLayoutInfo().width||0,height:ed?.getLayoutInfo().height||0,lines:content?.querySelectorAll('.view-line').length||0,
  heading:p?.querySelector('h1')?.textContent||null,strong:p?.querySelector('strong')?.textContent||null,
  preview:p?.innerHTML||'',scriptCount:p?.querySelectorAll('script').length||0,unsafe,
  ran:typeof globalThis.__unsafeRan!=='undefined',stored:stored?.body||null,saved:files.find(f=>f.id===stored?.id)?.body||null}
 })()`);
}
function untilEditor(predicate,limit,label){
 for(let i=0;i<=limit;i++){
  const current=editorState();if(predicate(current))return current;
  if(i===limit)throw new Error(label+' not observed: '+JSON.stringify({...current,value:current.value?.slice(0,160),preview:current.preview.slice(0,250)}));
  if(i%10===0)console.error('editor wait',label,i,current.width,current.height,current.lines,current.heading,JSON.stringify(editorSubscription()),'stored heading',current.stored?.split('\n')[0]);
  pump();
 }
}
// Monaco's mounted model/view can precede the actual wrapper's passive
// React subscription to content changes. Observe the real captured app
// callback without subscribing, firing, or mutating any app state.
function editorSubscription(){
 const listeners=engine.eval(`(()=>{const editor=globalThis.monaco?.editor.getEditors()[0],emitter=editor?._onDidChangeModelContent;
 const refs=Array.isArray(emitter?._listeners)?emitter._listeners:[emitter?._listeners];
 const appListener=refs.some(ref=>typeof ref?.value==='function'&&String(ref.value).includes('.current||')&&String(ref.value).includes('.current.getValue()'));
 const timers=globalThis.__stasisTimers||[];return {count:emitter?._size||0,appListener,timers:timers.length,due:timers.filter(t=>t.due<=__stasisNow()).length};})()`);
 return {...listeners,pressure:engine._inst.ex.stasis_worker_pressure?.()??0};
}
function awaitEditorSubscription(){
 const initial=editorSubscription();console.error('editor subscription at mounted gate',JSON.stringify(initial));
 for(let i=0;i<=30;i++){
  const observed=editorSubscription();if(observed.appListener){console.error('editor actual app subscription ready',i,JSON.stringify(observed));return {initial,observed,turns:i};}
  if(i===30)throw new Error('actual app Monaco change subscription not observed '+JSON.stringify(observed));
  if(i%5===0)console.error('editor awaiting passive subscription',i,JSON.stringify(observed));pump();
 }
}
function edit(markdown,heading,strong){
 // Use Monaco's public keyboard command against the actual mounted editor;
 // no direct app store edits, synthetic preview or library replacement.
 assert.equal(engine.eval(`(()=>{const editor=monaco.editor.getEditors()[0],model=editor.getModel();editor.setSelection(model.getFullModelRange());editor.trigger('keyboard','type',{text:${JSON.stringify(markdown)}});return model.getValue()})()`),markdown);
 const rendered=untilEditor(s=>s.value===markdown&&s.heading===heading&&s.strong===strong&&s.lines>0&&s.preview.includes('<img src="x">')&&s.preview.includes('<a>unsafe</a>')&&!s.unsafe&&s.scriptCount===0&&s.stored===markdown,60,'actual typed and sanitized preview');
 assert.equal(engine.eval("(()=>{document.querySelector('#preview img').dispatchEvent(new Event('error'));return typeof __unsafeRan})()"),'undefined');
 assert.equal(clickText('Save Session'),true);
 untilEditor(s=>s.saved===markdown,12,'actual editor session persisted');
 // Drain several genuine turns to require the editor's rendering work to
 // finish without unhandled render exceptions, rather than stopping on text.
 for(let i=0;i<5;i++)pump();
 const final=editorState();assert.equal(final.value,markdown);assert.equal(final.heading,heading);assert.equal(final.unsafe,false);assert.equal(final.ran,false);assert.ok(final.lines>0);assert.equal(final.saved,markdown);
 return final;
}
try{
 if(phase==='freeze'){
  if(fromDraft){
   const before=JSON.parse(fs.readFileSync(path.join(dir,'draft-freeze.json'),'utf8'));
   engine=await restoreEngine(fs.readFileSync(path.join(dir,'draft-snapshot.bin')),{host,pool:false,layoutProvider});
   assert.deepEqual(state(),before.draft.saved);
   assert.equal(engine.eval("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='New Document')===__draftNew"),true);
   result.initialDraftRestored=true;
  }else{
  engine=await createEngine({host,pool:false,layoutProvider});
  engine.loadNativeDocument(fs.readFileSync(manifest.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:manifest.styles});
  engine.configureNetwork(policy);
  engine.eval(`globalThis.__draftLogs=[];for(const k of ['error','warn'])console[k]=(...a)=>{if(__draftLogs.length<20)__draftLogs.push(k+': '+a.map(v=>String(v)+(v?.stack?' '+String(v.stack):'')).join(' ').slice(0,1500))};document.readyState='loading'`);
  result.scripts=engine.runScripts(manifest.entries,page.href);
  engine.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
  result.ready=until(s=>s.newButtonHydrated&&s.names.length===1&&s.editTitle,90,'Dillinger hydrated document manager');
  engine.eval("globalThis.__draftNew=Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='New Document')");
  result.draft=draft('Stasis first draft.md',2);
  }
  if(editorMode){
    result.editorReady=untilEditor(s=>s.models===1&&s.editors===1&&s.lines>0&&s.width>10&&s.heading==='Welcome to Dillinger',90,'mounted and rendered real Monaco and markdown preview');
    if(fromDraft)for(let i=0;i<5;i++)pump();
    result.editorSubscription=awaitEditorSubscription();
    engine.eval("globalThis.__dillEditor=monaco.editor.getEditors()[0];globalThis.__dillModel=__dillEditor.getModel();globalThis.__dillNode=__dillEditor.getDomNode();globalThis.__dillPreview=document.querySelector('#preview')");
    result.firstEdit=edit(firstMarkdown,'Stasis editor checkpoint','bold');
  }
  const bytes=engine.snapshotFull();fs.writeFileSync(path.join(dir,prefix+'-snapshot.bin'),bytes);
  result.snapshotBytes=bytes.length;result.result=editorMode?'DILLINGER_EDITOR_FROZEN':'DILLINGER_DRAFT_FROZEN';
 }else{
  const bytes=fs.readFileSync(path.join(dir,prefix+'-snapshot.bin'));
  const before=JSON.parse(fs.readFileSync(path.join(dir,prefix+'-freeze.json'),'utf8'));
  assert.notEqual(before.pid,process.pid);
  const started=performance.now();engine=await restoreEngine(bytes,{host,pool:false,layoutProvider});
  result.restoreMs=Math.round(performance.now()-started);result.snapshotBytes=bytes.length;
  result.restored=state();if(!editorMode)assert.deepEqual(result.restored,before.draft.saved);
  result.identity=engine.eval("__draftNew===Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='New Document')");
  assert.equal(result.identity,true);
  if(editorMode){
    result.restoredEditor=editorState();
    assert.deepEqual(result.restoredEditor,before.firstEdit);
    assert.equal(engine.eval("__dillEditor===monaco.editor.getEditors()[0]&&__dillModel===__dillEditor.getModel()&&__dillNode===__dillEditor.getDomNode()&&__dillPreview===document.querySelector('#preview')"),true);
    result.editorIdentity=true;
    result.secondEdit=edit(secondMarkdown,'Stasis editor restored','again');
    result.result='DILLINGER_EDITOR_PREVIEW_PASS';
  }else{
    result.draft=draft('Stasis second draft.md',3);
    assert.ok(result.draft.saved.files.some(f=>f.title==='Stasis first draft.md'));
    result.result='DILLINGER_DRAFT_UI_PASS';
  }
 }
}catch(error){result.error=String(error);process.exitCode=1}
finally{
 if(engine){
  try{result.logs=engine.eval('__draftLogs||[]');result.rejections=engine.eval("__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason))");result.final=state();if(editorMode&&result.rejections.length){result.error='Unhandled rejection during editor gate';result.result='NOT_PROVEN';process.exitCode=1}}catch{}
  engine.dispose();
 }
 fs.writeFileSync(path.join(dir,prefix+'-'+phase+'.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify(result));
}
