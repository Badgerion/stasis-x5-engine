// Public upstream Monaco 0.55.1 editor, actual AMD loader and syntax renderer.
// A bounded explicit host viewport; no application-internal mocks or patches.
import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';
import {createHash} from 'node:crypto';import{spawnSync}from'node:child_process';
import {createEngine,restoreEngine,moduleResolverHostEntry,classicWorkerImportHostEntry,NetworkPolicy}from '../../src/index.js';
const phase=process.argv[2];assert.ok(['freeze','restore'].includes(phase));
const dir=path.resolve('realworld-results','markdown');fs.mkdirSync(dir,{recursive:true});
const base='https://cdn.jsdelivr.net/npm/monaco-editor@0.55.1/min/vs/';
const externalMode=process.argv.includes('--external-worker'),prefix=externalMode?'monaco-external':'monaco';
const page=externalMode?'https://monaco-fixture.example/editor.html':base+'virtual-editor-fixture.html';
const policy=new NetworkPolicy(page,prefix+'-fixture').allowWorkerNetwork();
const result={phase,pid:process.pid,externalMode,modules:[],workerImports:[],result:'NOT_PROVEN'};
const workerScript=base+'assets/editor.worker-Be8ye1pW.js';
function publicSource(u){
 if(!u.startsWith(base)||result.modules.length>=96)return null;
 const file=path.join(dir,createHash('sha256').update(u).digest('hex'));
 let data=fs.existsSync(file)?fs.readFileSync(file):null;
 if(!data){
  const p=spawnSync('curl',['--proto','=https','--max-time','15','--max-filesize','8388608','-fsS',u],{maxBuffer:8400000,timeout:18000});
  if(p.status===0&&p.stdout.length){data=p.stdout;fs.writeFileSync(file,data)}
 }
 result.modules.push({url:u,bytes:data?.length||0,status:data?'ok':'unavailable'});
 return data?.toString()||null;
}
const host={...moduleResolverHostEntry(publicSource)};
if(externalMode)Object.assign(host,classicWorkerImportHostEntry(page,[workerScript],u=>{
 const text=publicSource(u);result.workerImports.push({url:u,bytes:text==null?0:Buffer.byteLength(text)});return text;
}));
let e;
function state(){
 return e.eval(`(()=>{const ed=monaco?.editor?.getEditors?.()[0],model=ed?.getModel(),node=ed?.getDomNode();return {value:model?.getValue()||null,selection:ed?.getSelection()||null,language:model?.getLanguageId()||null,width:ed?.getLayoutInfo().width||0,height:ed?.getLayoutInfo().height||0,lines:Array.from(node?.querySelectorAll('.view-line')||[]).map(n=>n.textContent)}})()`);
}
function pump(){
 Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30);e.tick();
 const batch=e.drainNetwork(policy);for(const r of batch.requests||[])e.completeNetwork(policy,r.sequence,'denied');
}
function until(check,label){for(let i=0;i<=60;i++){const s=state();if(check(s))return s;if(i===60)throw new Error(label+' not observed: '+JSON.stringify(s));pump();}}
function edit(value){
 assert.equal(e.eval(`(()=>{const ed=monaco.editor.getEditors()[0],m=ed.getModel();ed.setSelection(m.getFullModelRange());ed.trigger('keyboard','type',{text:${JSON.stringify(value)}});return m.getValue()})()`),value);
 const s=until(s=>s.value===value&&s.lines.some(l=>l.replace(/\u00a0/g,' ').includes(value.split('\n')[0])), 'actual rendered editor text');
 for(let i=0;i<3;i++)pump();
 return state();
}
try{
 if(phase==='freeze'){
  e=await createEngine({host,pool:false});
  e.loadNativeDocument('<!doctype html><style>body{margin:0}#editor{width:500px;height:260px}</style><div id=editor></div>',{viewport:{width:800,height:500}});
  e.configureNetwork(policy);
  e.eval(`globalThis.__editorLogs=[];console.warn=console.error=(...a)=>__editorLogs.push(a.map(v=>String(v)).join(' '));`);
  const loader=path.join(dir,createHash('sha256').update(base+'loader.js').digest('hex'));
  if(!fs.existsSync(loader)){const p=spawnSync('curl',['--proto','=https','--max-time','15','-fsS',base+'loader.js'],{maxBuffer:1e6});if(p.status!==0)throw new Error('Loader unavailable');fs.writeFileSync(loader,p.stdout);}
  e.runScripts([{index:0,kind:'classic',src:base+'loader.js',code:fs.readFileSync(loader,'utf8')}],page);
  e.eval(`globalThis.monaco=null;require.config({paths:{vs:${JSON.stringify(base.slice(0,-1))}}});require(['vs/editor/editor.main'],()=>{globalThis.__ed=monaco.editor.create(document.getElementById('editor'),{value:'# Original',language:'markdown',automaticLayout:true,minimap:{enabled:false},wordWrap:'on'});globalThis.__model=__ed.getModel();globalThis.__node=__ed.getDomNode()},err=>{__editorLogs.push(String(err))});`);
  result.initial=until(s=>s.value==='# Original'&&s.width===500&&s.height===260&&s.lines.length>0,'actual upstream editor mounted');
  result.edited=edit('# First edit\n\n**bold**');
  if(externalMode)assert.ok(result.workerImports.some(x=>x.url===workerScript&&x.bytes>0),'actual external editor worker imported');
  const bytes=e.snapshotFull();fs.writeFileSync(path.join(dir,prefix+'-snapshot.bin'),bytes);
  result.snapshotBytes=bytes.length;result.result='MONACO_EDITOR_FROZEN';
 }else{
  const before=JSON.parse(fs.readFileSync(path.join(dir,prefix+'-freeze.json'),'utf8'));assert.notEqual(result.pid,before.pid);
  const bytes=fs.readFileSync(path.join(dir,prefix+'-snapshot.bin')),started=performance.now();
  e=await restoreEngine(bytes,{host,pool:false});result.restoreMs=Math.round(performance.now()-started);result.snapshotBytes=bytes.length;
  result.restored=state();assert.deepEqual(result.restored,before.edited);
  assert.equal(e.eval('__ed===monaco.editor.getEditors()[0]&&__model===__ed.getModel()&&__node===__ed.getDomNode()'),true);
  result.identity=true;result.edited=edit('# Restored edit\n\n**again**');result.result=externalMode?'MONACO_EXTERNAL_WORKER_EDITOR_PASS':'MONACO_RENDERED_EDITOR_PASS';
 }
}catch(err){result.error=String(err);process.exitCode=1}
finally{
 if(e){try{result.logs=e.eval('__editorLogs');result.rejections=e.eval('__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason))');if(result.rejections.length){result.result='NOT_PROVEN';process.exitCode=1}}catch{}e.dispose();}
 fs.writeFileSync(path.join(dir,prefix+'-'+phase+'.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}
