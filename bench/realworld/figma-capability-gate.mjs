// Actual public Figma design/prototype entrypoints. No credentials, no edits,
// no capability spoofing. Stop at Figma's own unsupported-browser gate.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createEngine,NetworkPolicy} from '../../src/index.js';
const root=path.resolve('realworld-results/figma');
fs.mkdirSync(root,{recursive:true});
const pages=[
 ['design','https://www.figma.com/design/nrPSsILSYjesyc5UHjYYa4/Embed-Kit-2.0-examples'],
 ['direct-proto','https://www.figma.com/proto/nrPSsILSYjesyc5UHjYYa4/Embed-Kit-2.0-examples?node-id=5-3']
];
const sha=b=>createHash('sha256').update(b).digest('hex');
const reports=[];
for(const [name,url] of pages){
 const file=path.join(root,name+'.html');
 if(!fs.existsSync(file)||process.env.STASIS_REALWORLD_REUSE_CACHE!=='1'){
  const p=spawnSync('curl',['--proto','=https','--max-time','25','--max-filesize','8388608','-fsS',url,'-o',file],{encoding:'utf8',timeout:30_000});
  if(p.status!==0)throw Error(name+' public HTML capture failed: '+p.stderr);
 }
 const bytes=fs.readFileSync(file);if(bytes.length>8*1024*1024)throw Error('HTML byte limit');
 for(const experimentalSoftwareWebGL2 of [false,true]){
  const t=performance.now(),e=await createEngine({pool:false,experimentalSoftwareWebGL2});
  try{
   const l=performance.now();
   e.loadNativeDocument(bytes.toString('utf8'),{viewport:{width:1280,height:800}});
   const parseMs=Math.round(performance.now()-l);
   e.configureNetwork(new NetworkPolicy(url,'figma-public-gate'));
   const initial=e.eval(`(()=>{const b=new ArrayBuffer(4,{maxByteLength:8});const v=new Uint8Array(b);return {title:document.title,entrypoint:document.querySelector('[data-entrypoint]')?.getAttribute('data-entrypoint'),scripts:document.scripts.length,dataInitialBytes:document.querySelector('[data-initial]')?.textContent.length,canvas:document.querySelectorAll('canvas').length,capabilities:{resize:typeof ArrayBuffer.prototype.resize,withResolvers:typeof Promise.withResolvers,union:typeof Set.prototype.union,webgl2:typeof WebGL2RenderingContext,weakRef:typeof WeakRef},buffer:{byteLength:b.byteLength,resizableType:typeof b.resizable,maxByteLengthType:typeof b.maxByteLength,typedArrayLength:v.length}}})()`);
   // Read the original executable inline script element, not a rewritten
   // test function. Guard against changed public HTML before execution.
   const entries=e.eval(`[0,1,2].map(index=>({index,kind:'classic',code:document.scripts[index].textContent}))`);
   const gate=entries[1]?.code||'';
   if(!gate.includes('isSupportedBrowser')||!gate.includes('ArrayBuffer.prototype.resize')||!gate.includes('Set.prototype.union')||!gate.includes('unsupported_browser'))throw Error('Original capability gate changed; recapture and review');
   const gateStart=performance.now();
   const scriptResults=e.runScripts(entries,url);
   const gateMs=Math.round(performance.now()-gateStart);
   const state=e.eval(`({unsupported:globalThis.isUnsupportedBrowser,supported:typeof isSupportedBrowser==='function'?isSupportedBrowser():null,location:location.href,canvas:document.querySelectorAll('canvas').length})`);
   const report={name,url,mode:experimentalSoftwareWebGL2?'experimental-webgl2':'default',htmlBytes:bytes.length,htmlSha256:sha(bytes),gateSha256:sha(gate),parseMs,gateMs,totalMs:Math.round(performance.now()-t),initial,scriptResults,state,result:state.unsupported&&state.supported===false?'ACTUAL_FIGMA_UNSUPPORTED_BROWSER_GATE':'GATE_NOT_BLOCKED_EDITOR_UNVERIFIED'};
   reports.push(report);console.log(JSON.stringify(report));
  }finally{e.dispose()}
 }
}
fs.writeFileSync(path.join(root,'gate-results.json'),JSON.stringify(reports,null,2));
