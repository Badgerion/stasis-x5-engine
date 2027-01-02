// Diagnostic only: original local WPT scripts and harness, not the HTTP
// service runner. Observe guest memory without modifying harness or test.
import fs from 'node:fs';
import {createEngine} from '../src/index.js';
const root=process.argv[2],cap=Number(process.argv[3]??128);
if(!root||![128,512].includes(cap))throw Error('Usage: node test/wpt-image-data-resource-probe.mjs /path/to/pinned/wpt [128|512]');
const path='workers/interfaces/DedicatedWorkerGlobalScope/postMessage/imagedata-cloned-canvas-in-array';
const url='http://web-platform.test:8000/'+path+'.html';
const html=fs.readFileSync(root+'/'+path+'.html','utf8');
const harness=fs.readFileSync(root+'/resources/testharness.js','utf8');
const reporter=fs.readFileSync(root+'/resources/testharnessreport.js','utf8');
const source=fs.readFileSync(root+'/'+path+'.js','utf8');
const e=await createEngine({pool:false,maxGuestMemoryBytes:cap*1024*1024}),start=Date.now();
try{
 e.loadNativeDocument(html,{viewport:{width:800,height:600}});e.runScripts([],url);
 const scripts=e.eval("Array.from(document.scripts).map(s=>({src:s.getAttribute('src'),code:s.textContent}))");
 e.registerModules({[url.replace('.html','.js')]:source},url);
 for(const s of scripts){
  const code=s.src?.endsWith('testharness.js')?harness:s.src?.endsWith('testharnessreport.js')?reporter:s.code;
  const res=e.runScripts([{kind:'classic',src:s.src?new URL(s.src,url).href:url+'#inline',code}],url);
  if(res[0].status!=='ok')throw Error(JSON.stringify(res));
  console.log('script',s.src,res[0].status);
  if(s.src?.endsWith('testharness.js'))e.eval("globalThis.__diagnostic=null;add_completion_callback((tests,status)=>{__diagnostic={tests:tests.map(t=>({name:t.name,status:t.status,message:t.message})),status:status.status}});true");
 }
 e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'));true");
 let terminal=false;
 for(let i=0;i<12;i++){
  console.log('before',i,e._inst.memory.buffer.byteLength,Date.now()-start);
  try{e.tick()}catch(err){
   console.log('tick error',String(err),e._inst?.memory?.buffer?.byteLength,Date.now()-start);
   terminal=true;break;
  }
  console.log('after',i,e._inst.memory.buffer.byteLength,Date.now()-start);
  const report=e.eval('__diagnostic');if(report){console.log(JSON.stringify(report));terminal=true;break}
 }
 if(!terminal)console.log('no harness completion within diagnostic tick bound');
}finally{e.dispose()}
