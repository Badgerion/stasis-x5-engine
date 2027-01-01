import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const phase=process.argv[2]||'freeze',dir=path.resolve('realworld-results/gdocs');
const m=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
if(m.url!=='https://docs.google.com/document/d/195j9eDD3ccgjQRttHhJPymLJUCOUjs-jmwTrekvdjFE/edit')throw Error('Only the official public sample is supported');
if(!['freeze','restore'].includes(phase))throw Error('Expected freeze or restore');
const policy=new NetworkPolicy(m.url,'public-google-docs-readonly');
const out={phase,runId:randomUUID(),pid:process.pid,url:m.url,steps:[],requests:[]};
const dynamicURL='https://docs.google.com/_/docs/_/js/k=docs.client_js_prod_integrated.en_CA.9zuXv2R47WU.es5.O/am=AAEAAIABwA/d=0/wt=0/rs=AGWKN8martEUC2wMnvNldxUVAVmiN9C59Q/m=kix_nestedsketchycore';
const dynamicFile=path.join(dir,'nested-sketch.js');
const dynamic=fs.existsSync(dynamicFile)?fs.readFileSync(dynamicFile):null;
if(dynamic&&createHash('sha256').update(dynamic).digest('hex')!=='05be6accaf8f31236e47154b644f660de8fc87800ff47a465221cbc6e55323f6')throw Error('Original dynamic asset mismatch');
const appURL=dynamicURL.replace('/m=kix_nestedsketchycore','/m=kix_app');
const appFile=path.join(dir,'kix-app.js');
const app=fs.existsSync(appFile)?fs.readFileSync(appFile):null;
if(app&&createHash('sha256').update(app).digest('hex')!=='a3a0cc59703ec767cb0662ae2b641fd2b432bbe2e7430a412f31d9a7c4f61619')throw Error('Original app asset mismatch');
out.moduleRequests=[];
const host=moduleResolverHostEntry(u=>{const b=u===dynamicURL?dynamic:u===appURL?app:null;let route;try{const x=new URL(u);route=x.origin+x.pathname;}catch{route='invalid-url';}out.moduleRequests.push({url:route,served:!!b});return b?b.toString():null;});
let e;
function step(name,fn){let t=performance.now();console.error(name,'start');try{const result=fn();out.steps.push({name,ms:Math.round(performance.now()-t)});console.error(name,'ok',Math.round(performance.now()-t));return result;}catch(err){out.steps.push({name,ms:Math.round(performance.now()-t),error:String(err).slice(0,800)});console.error(name,'error',String(err).slice(0,800));return null;}}
function pump(n){for(let i=0;i<n;i++){step('tick',()=>e.tick());let b=step('drain',()=>e.drainNetwork(policy));for(const r of b?.requests||[]){out.requests.push({method:r.method,origin:new URL(r.url).origin,credentials:r.credentials});e.completeNetwork(policy,r.sequence,'denied');}}}
const inspect=()=>e.eval(`({title:document.title,nodes:document.querySelectorAll('*').length,bodyTextLength:document.body.textContent.length,canvasCount:document.querySelectorAll('canvas').length,editorCount:document.querySelectorAll('.kix-appview-editor').length,pageCount:document.querySelectorAll('.kix-page').length,menuCount:document.querySelectorAll('[role=menuitem]').length,viewOnlyCount:document.querySelectorAll('[aria-label*=View],[aria-label*=view]').length,scriptResults:globalThis.__stasisScriptResults?.map(x=>({status:x.status,error:x.error,index:x.index,src:x.src}))||[],canvasInfo:Array.from(document.querySelectorAll('canvas')).map(c=>({className:c.className,width:c.width,height:c.height})),menuItems:Array.from(document.querySelectorAll('[role=menuitem]')).map(x=>({id:x.id,aria:x.getAttribute('aria-label'),text:x.textContent.trim().slice(0,100)})),editorClasses:Array.from(document.querySelectorAll('.kix-appview-editor *')).slice(0,30).map(x=>({tag:x.tagName,className:String(x.className).slice(0,100)})),bodyClass:document.body.className,logs:globalThis.__docsProbeLogs||[]})`);
const pixels=()=>e.eval(`(()=>{const c=document.querySelector('canvas.kix-canvas-tile-content');if(!c)return null;const g=c.getContext('2d');if(!g)return null;const d=g.getImageData(0,0,c.width,c.height).data;let hash=2166136261,opaque=0,ink=0,black=0;for(let i=0;i<d.length;i+=4){if(d[i+3]){opaque++;if(d[i]<240||d[i+1]<240||d[i+2]<240)ink++;if(d[i]<64&&d[i+1]<64&&d[i+2]<64)black++;}for(let j=0;j<4;j++)hash=Math.imul(hash^d[i+j],16777619);}return {width:c.width,height:c.height,opaque,ink,black,fnv:hash>>>0}})()`);
try{
if(phase==='freeze'){
 const t=performance.now();e=await createEngine({host});out.createMs=Math.round(performance.now()-t);
 const load=step('native HTML+CSS',()=>{e.loadNativeDocument(fs.readFileSync(m.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:m.styles});return true});
 if(!load)throw Error('native page load failed');
 e.configureNetwork(policy);
 e.eval("globalThis.__docsProbeLogs=[]; for(const k of ['error','warn'])console[k]=(...a)=>{if(__docsProbeLogs.length<20)__docsProbeLogs.push(k+': '+a.map(v=>String(v)+(v?.stack?' '+String(v.stack):'')).join(' ').slice(0,1200))}; document.readyState='loading'");
 if(process.env.STASIS_GDOCS_TRACE_SCRIPTS==='1'){out.entries=[];for(const entry of m.entries){const result=step('original script '+entry.index+' bytes '+entry.code.length,()=>e.runScripts([entry],m.url));out.entries.push(result);console.error('result',JSON.stringify(result));}}else step('original scripts',()=>e.runScripts(m.entries,m.url));
 step('browser lifecycle',()=>e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))"));
 pump(20);out.before=step('inspect',inspect);out.canvas=step('original canvas pixel probe',pixels);
 e.eval("globalThis.__docsOriginal=document.querySelector('.kix-appview-editor')||document.body");
 const start=performance.now();const snap=e.snapshotFull();out.freezeMs=Math.round(performance.now()-start);out.snapshotBytes=snap.length;out.sha256=createHash('sha256').update(snap).digest('hex');fs.writeFileSync(path.join(dir,'snapshot.bin'),snap);
}else{
 const snap=fs.readFileSync(path.join(dir,'snapshot.bin'));const start=performance.now();e=await restoreEngine(snap,{host});out.restoreMs=Math.round(performance.now()-start);out.snapshotBytes=snap.length;
 out.before=step('inspect restored',inspect);out.canvas=step('restored original canvas pixels',pixels);out.identity=step('same original object',()=>e.eval("__docsOriginal===(document.querySelector('.kix-appview-editor')||document.body)"));pump(3);out.after=step('inspect after restored ticks',inspect);out.menu=step('original View menu',()=>e.eval("(()=>{let el=document.getElementById('docs-view-menu');if(!el)return null;for(let type of ['mousedown','mouseup','click'])el.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,button:0,buttons:type==='mousedown'?1:0}));return Array.from(document.querySelectorAll('[role=menu]')).map(m=>({aria:m.getAttribute('aria-hidden'),className:m.className,text:m.textContent.trim().slice(0,180)}))})()"));pump(3);out.menuAfter=step('menu after ticks',()=>e.eval("Array.from(document.querySelectorAll('[role=menu]')).map(m=>({aria:m.getAttribute('aria-hidden'),className:m.className,text:m.textContent.trim().slice(0,180)}))"));
}
}catch(err){out.fatal=String(err).slice(0,1200);process.exitCode=1;}finally{if(e){try{out.rejections=e.eval("(()=>{let r=__stasisTakeUnhandledRejections();return {dropped:r.dropped,rejections:r.rejections.map(x=>({reason:String(x.reason).slice(0,500),stack:String(x.reason?.stack||'').slice(0,800)}))}})()")}catch{}e.dispose();}fs.writeFileSync(path.join(dir,phase+'.json'),JSON.stringify(out,null,2));console.log(JSON.stringify(out))}
