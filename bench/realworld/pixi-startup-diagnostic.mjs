// Read-only actual deployed application diagnostic. This does not force a
// renderer, modify vendor modules, advertise WebGL2, or fake capability.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createEngine,moduleResolverHostEntry,NetworkPolicy,enableExperimentalSoftwareWebGL1} from '../../src/index.js';
const dir=path.resolve('realworld-results/play2048'),m=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8')),page=new URL(m.url);
const allowed=u=>new URL(u).origin===page.origin;
const src=new Map(m.entries.filter(x=>x.src&&x.code).map(x=>[x.src,x.code]));
const calls=[];
const host=moduleResolverHostEntry(u=>{if(!allowed(u))return null;if(src.has(u))return src.get(u);const f=path.join(dir,createHash('sha256').update(u).digest('hex'));calls.push(u);return fs.existsSync(f)?fs.readFileSync(f,'utf8'):null});
const helper=process.env.STASIS_REALWORLD_NATIVE_LAYOUT_HELPER;
const layoutProvider=helper?((tree,viewport,extras)=>{const p=spawnSync(helper,[],{input:JSON.stringify([tree,viewport,extras]),maxBuffer:64*1024*1024,timeout:90000});if(p.status!==0)throw Error(String(p.stderr));return JSON.parse(p.stdout).v}):undefined;
let now=Date.now();
const e=await createEngine({pool:false,host,layoutProvider,clock:()=>now});
const policy=new NetworkPolicy(page.href,'actual-pixi-startup');
const capturedRubik=process.argv.includes('--captured-rubik')?fs.readFileSync(path.resolve('realworld-results/fonts/rubik.woff2')):null;
const capturedFontRequests=[];
if(capturedRubik){if(createHash('sha256').update(capturedRubik).digest('hex')!=='db82ea6d8b5cd9fbca37666ef84bf695255c20b3add8506a549e69fafd580558')throw Error('Original captured Rubik hash mismatch');policy.allowWorkerNetwork();}
function drain(){for(const r of e.drainNetwork(policy).requests||[]){
  if(capturedRubik&&r.url==='https://play2048.co/Rubik-VariableWeight.woff2'&&r.method==='GET'){
    capturedFontRequests.push({url:r.url,worker:!!r.worker,bytes:capturedRubik.length});
    e.completeNetwork(policy,r.sequence,{status:200,statusText:'OK',headers:[['content-type','font/woff2']],body:capturedRubik,url:r.url,redirected:false});
  }else e.completeNetwork(policy,r.sequence,'denied');
}}
try{
 if(process.argv.includes('--experimental-webgl1'))enableExperimentalSoftwareWebGL1(e);
 e.loadNativeDocument(fs.readFileSync(m.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:m.styles});e.configureNetwork(policy);
 e.eval(`globalThis.diag=[];for(const k of ['log','debug','error','warn','info'])console[k]=(...a)=>{if(diag.length<240)diag.push(k+': '+a.map(v=>String(v)+(v?.stack?' '+String(v.stack):'')).join(' ').slice(0,1800))};
 localStorage.setItem('debug','*');globalThis.surfaceCalls=[];
 const trace=x=>{if(surfaceCalls.length<120)surfaceCalls.push(x)};
 const get=HTMLCanvasElement.prototype.getContext;
 HTMLCanvasElement.prototype.getContext=function(...args){const v=get.apply(this,args);trace(['getContext',args[0],!!v,args[1]||null]);return v};
 const post=Worker.prototype.postMessage,seen=new WeakSet();
 Worker.prototype.postMessage=function(...args){if(!seen.has(this)){seen.add(this);this.addEventListener('message',e=>trace(['worker.message',e.data?.type,e.data?.call??e.data?.event??null]));this.addEventListener('error',e=>trace(['worker.error',e.message]));}trace(['worker.postMessage',args[0]?.type,args[0]?.call??args[0]?.event??null,args[1]?.length??0]);return post.apply(this,args)};
 const raf=requestAnimationFrame;
 globalThis.requestAnimationFrame=function(fn){trace(['requestAnimationFrame',String(fn).slice(0,120)]);return raf.call(this,t=>{trace(['animation frame',String(fn).slice(0,120)]);return fn(t)})};
 document.readyState='loading'`);
 console.log(JSON.stringify({scripts:e.runScripts(m.entries,page.href)}));
 e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
 for(let i=0;i<40;i++){now+=40;try{e.tick()}catch(err){console.error('tick',err)}
  drain();
 }
 // Import the same unchanged worker entry in a separately isolated
 // diagnostic worker so a rejected module import yields its real stack.
 const entry=calls.find(u=>/\/worker-[^/]+\.js$/.test(new URL(u).pathname)),diag=page.origin+'/__stasis_pixi_diagnostic__.js';
 if(!entry)throw Error('No actual renderer worker module was observed');
 e.registerModules({[diag]:'import('+JSON.stringify(entry)+').then(()=>postMessage({stasisDiagnostic:"module fulfilled"}),e=>postMessage({stasisDiagnostic:String(e),stack:String(e.stack)}))'},page.href);
 e.eval(`globalThis.workerImportDiagnostic=[];globalThis.diagWorker=new Worker(${JSON.stringify(diag)},{type:'module'});diagWorker.onmessage=e=>{if(e.data?.stasisDiagnostic)workerImportDiagnostic.push(e.data)}`);
 for(let i=0;i<8;i++){now+=40;e.tick();drain();}
 console.log(JSON.stringify({mode:process.argv.includes('--experimental-webgl1')?'opt-in':'default',calls,capturedFontRequests,state:e.eval(`(()=>{const c=document.querySelector('canvas');return {className:c?.className,width:c?.width,height:c?.height,transfer:typeof c?.transferControlToOffscreen,imageBitmap:typeof createImageBitmap,surfaceCalls,workerImportDiagnostic,logs:diag,rejections:__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason)+' '+String(x.reason?.stack||''))}})()`)}));
}finally{e.dispose()}
