// Read-only diagnostic of actual original FontFace constructor arguments.
// The wrapper forwards each call unchanged to the real constructor and
// rethrows its actual error. No font status is forged or source replaced.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {createEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const dir=path.resolve('realworld-results/excalidraw'),m=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8')),url=new URL(m.url);
const src=new Map(m.entries.filter(s=>s.src&&s.code).map(s=>[s.src,s.code]));
const host=moduleResolverHostEntry(u=>{if(new URL(u).origin!==url.origin)return null;if(src.has(u))return src.get(u);const f=path.join(dir,createHash('sha256').update(u).digest('hex'));return fs.existsSync(f)?fs.readFileSync(f,'utf8'):null;});
const policy=new NetworkPolicy(url.href,'excalidraw-font-observe');
const e=await createEngine({pool:false,host});
try{
 e.loadNativeDocument(fs.readFileSync(m.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:m.styles});e.configureNetwork(policy);
 e.eval(`globalThis.fontRequests=[];const original=FontFace;
 globalThis.FontFace=new Proxy(original,{construct(target,args,newTarget){
  const record={family:String(args[0]),source:typeof args[1]==='string'?args[1]:'[bytes]',descriptors:args[2]??{},error:null};fontRequests.push(record);
  try{return Reflect.construct(target,args,newTarget);}catch(error){record.error=String(error);throw error;}
 }});document.readyState='loading';`);
 e.runScripts(m.entries,url.href);
 e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
 for(let i=0;i<8;i++){
  const seen=e.eval('fontRequests.some(x=>x.error)');if(seen)break;e.tick();
  for(const request of e.drainNetwork(policy).requests)e.completeNetwork(policy,request.sequence,'denied');
 }
 console.log(JSON.stringify({assetPath:e.eval('window.EXCALIDRAW_ASSET_PATH'),requests:e.eval('fontRequests'),rejections:e.eval('__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason))')}));
}finally{e.dispose();}
