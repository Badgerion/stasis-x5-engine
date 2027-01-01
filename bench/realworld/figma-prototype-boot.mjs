// Actual anonymous official prototype app: bounded original assets, no access bypass.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const {createEngine,NetworkPolicy,moduleResolverHostEntry}=await import(process.env.STASIS_ENGINE_ROOT?pathToFileURL(path.join(process.env.STASIS_ENGINE_ROOT,'src/index.js')).href:'../../src/index.js');
const d=path.resolve('realworld-results/figma-proto'),m=JSON.parse(fs.readFileSync(path.join(d,'manifest.json'),'utf8'));
const sha=b=>createHash('sha256').update(b).digest('hex'),url='https://www.figma.com/proto/nrPSsILSYjesyc5UHjYYa4/Embed-Kit-2.0-examples?node-id=5-3';
if(m.url!==url)throw Error('Unapproved prototype URL');
const html=fs.readFileSync(path.join(d,'page.html'));if(sha(html)!==m.htmlSha)throw Error('HTML capture mismatch');
function source(u){const a=m.assets[u];if(!a)return null;const p=new URL(u);if(p.origin!=='https://www.figma.com'||!p.pathname.startsWith('/webpack-artifacts/assets/')||p.search||p.hash)throw Error('Unapproved asset');const bytes=fs.readFileSync(path.join(d,a.file+'.decoded'));if(bytes.length!==a.bytes||sha(bytes)!==a.sha256)throw Error('Capture hash mismatch');return bytes.toString('utf8')}
const report={engine:'actual packaged WASM',url,pid:process.pid,steps:[],scripts:[],moduleRequests:[],network:[],outcome:'NOT_PROVEN'};
const host=moduleResolverHostEntry(u=>{const s=source(u);report.moduleRequests.push({url:new URL(u).origin+new URL(u).pathname,served:s!==null,bytes:s?Buffer.byteLength(s):0});return s});
let e;const policy=new NetworkPolicy(url,'figma-proto-public');
const inspect=()=>e.eval(`({title:document.title,nodes:document.querySelectorAll('*').length,canvas:Array.from(document.querySelectorAll('canvas')).map(c=>({width:c.width,height:c.height,className:String(c.className).slice(0,100)})),unsupported:globalThis.isUnsupportedBrowser,supported:typeof isSupportedBrowser==='function'?isSupportedBrowser():null,location:location.href,readyState:document.readyState,text:document.body?.innerText?.slice(0,300),logs:globalThis.__figmaProbeLogs?.slice(-20)||[],rejections:__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason).slice(0,400))})`);
function step(name,fn){const t=performance.now();try{const v=fn();report.steps.push({name,ms:Math.round(performance.now()-t)});return v}catch(x){report.steps.push({name,ms:Math.round(performance.now()-t),error:String(x).slice(0,500)});return null}}
function run(es){const entries=es.map(({index,kind,src,code})=>({index,kind,src,code:src?source(src):code}));const r=step('scripts '+entries.map(x=>x.index).join(','),()=>e.runScripts(entries,url));if(r)report.scripts.push(...r);console.error('scripts',entries.map(x=>x.index),JSON.stringify(r)?.slice(0,1200));return r}
function pump(n){for(let i=0;i<n;i++){step('tick',()=>e.tick());const batch=step('drain',()=>e.drainNetwork(policy));for(const r of batch?.requests||[]){const u=new URL(r.url);report.network.push({method:r.method,origin:u.origin,path:u.pathname.replace(/\/[A-Za-z0-9_-]{22,}(?=\/|$)/g,'/[id]'),credentials:r.credentials});e.completeNetwork(policy,r.sequence,'denied')}}}
try{
 e=await createEngine({host,pool:false,experimentalSoftwareWebGL2:true,maxGuestMemoryBytes:512*1024*1024});
 const styles=Object.fromEntries(Object.keys(m.styles).map(u=>[u,source(u)]));
 if(!step('native document/styles',()=>{e.loadNativeDocument(html.toString('utf8'),{viewport:{width:1280,height:800},stylesheets:styles});return true}))throw Error('native document load failed');
 e.configureNetwork(policy);e.eval(`globalThis.__figmaProbeLogs=[];for(const k of ['error','warn'])console[k]=(...v)=>{if(__figmaProbeLogs.length<100)__figmaProbeLogs.push([k,...v.map(x=>String(x).slice(0,300))])};document.readyState='loading'`);
 const gate=m.entries.filter(x=>x.index<=2);run(gate);report.gate=inspect();console.error('gate',JSON.stringify(report.gate));if(report.gate?.unsupported===true||report.gate?.supported!==true){report.outcome='ACTUAL_FIGMA_GATE_BLOCKED';}
 else {
  report.outcome='ACTUAL_FIGMA_GATE_PASSED_BOOT_UNVERIFIED';
  const inline=m.entries.filter(x=>x.index>2&&!x.deferred);run(inline);
  e.eval("document.readyState='interactive'");
  const deferred=m.entries.filter(x=>x.deferred);
  for(const entry of deferred){run([entry]);pump(1)}
  e.eval("document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
  pump(20);report.after=inspect();
 }
}catch(x){report.fatal=String(x).slice(0,1000);process.exitCode=1}
finally{try{report.final=inspect();report.guestBytes=e.memoryImage().length}catch{}e?.dispose();fs.writeFileSync(path.join(d,'boot.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report))}
