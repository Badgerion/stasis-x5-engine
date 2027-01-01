// Real public Desmos graphing calculator. Its own arithmetic worker produces
// the plotted curves, and its own Canvas 2D drawing code paints them.
// No boot-script replay, synthetic renderer, or writes to a remote service.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const phase=process.argv[2];
if(!['freeze','restore'].includes(phase))throw new Error('Usage: desmos-graph.mjs freeze|restore (capture with prepare.py desmos first)');
const dir=path.resolve('realworld-results/desmos');
const manifest=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const url=new URL(manifest.url);
assert.equal(url.origin,'https://www.desmos.com','Unexpected Desmos capture origin');
const html=fs.readFileSync(manifest.html,'utf8');
const hash=createHash('sha256').update(html).update(JSON.stringify(manifest.entries)).update(JSON.stringify(manifest.styles)).digest('hex');
const snapshot=path.join(dir,'graph.bin'), metaFile=path.join(dir,'graph-meta.json'), restoreFile=path.join(dir,'graph-restore.json');
// A failed direct run must not leave an older success report eligible.
fs.rmSync(restoreFile,{force:true});
if(phase==='freeze'){fs.rmSync(snapshot,{force:true});fs.rmSync(metaFile,{force:true});}
const policy=new NetworkPolicy(url.href,'desmos-graph');
policy.allowWorkerNetwork?.();
// Only resources already captured by prepare.py, within the exact page origin.
// No HTTP requests are made by this probe's host, including during restore.
let resolverReads=0,blockedRequests=0;
const sources=new Map(manifest.entries.filter(x=>x.src&&x.code).map(x=>[x.src,x.code]));
const host=moduleResolverHostEntry(href=>{
  resolverReads++;
  let resolved;try{resolved=new URL(href);}catch{return null;}
  if(resolved.origin!==url.origin||resolved.protocol!=='https:'||resolved.username||resolved.password)return null;
  if(sources.has(href))return sources.get(href);
  const local=path.join(dir,createHash('sha256').update(href).digest('hex'));
  return fs.existsSync(local)?fs.readFileSync(local,'utf8'):null;
});
const first={id:'stasis-first-expression',latex:'y=x^2',color:'#e10000'};
const second={id:'stasis-second-expression',latex:'y=x+1',color:'#00ab00'};
function state(e){
  return e.eval(`(()=>{
    const c=globalThis.Calc, canvas=document.querySelector('canvas.dcg-graph-inner');
    if(!c||!canvas||canvas.width<100||canvas.height<100)return null;
    const ctx=canvas.getContext('2d');
    const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
    let hash=2166136261,painted=0,red=0,green=0;
    const isRed=i=>data[i]>150&&data[i+1]<80&&data[i+2]<80&&data[i+3]>100;
    const isGreen=i=>data[i]<80&&data[i+1]>100&&data[i+2]<80&&data[i+3]>100;
    for(let i=0;i<data.length;i+=4){
      hash=Math.imul(hash^data[i],16777619);
      hash=Math.imul(hash^data[i+1],16777619);
      hash=Math.imul(hash^data[i+2],16777619);
      hash=Math.imul(hash^data[i+3],16777619);
      if(data[i+3])painted++;
      if(isRed(i))red++;
      if(isGreen(i))green++;
    }
    // Verify pixels around mathematically expected points in graphpaper
    // coordinates, not just a canvas checksum or any colored pixels.
    const b=c.graphpaperBounds.mathCoordinates;
    const hit=(x,y,color)=>{
      const px=Math.round((x-b.left)/(b.right-b.left)*canvas.width);
      const py=Math.round((b.top-y)/(b.top-b.bottom)*canvas.height);
      for(let row=Math.max(0,py-5);row<=Math.min(canvas.height-1,py+5);row++){
        for(let col=Math.max(0,px-5);col<=Math.min(canvas.width-1,px+5);col++){
          if(color((row*canvas.width+col)*4))return true;
        }
      }
      return false;
    };
    const redHits=[-2.5,-2,-1,0,1,2,2.5].map(x=>hit(x,x*x,isRed));
    const greenHits=[-8,-5,-3,0,3,5,7].map(x=>hit(x,x+1,isGreen));
    const analysis=id=>{const a=c.expressionAnalysis?.[id];return a?{graphable:a.isGraphable,error:a.isError}:null};
    return {width:canvas.width,height:canvas.height,hash:hash>>>0,painted,red,green,redHits,greenHits,
      bounds:{left:b.left,right:b.right,bottom:b.bottom,top:b.top},
      expressions:c.getExpressions().map(x=>({id:x.id,type:x.type,latex:x.latex,color:x.color})),
      firstAnalysis:analysis('stasis-first-expression'),secondAnalysis:analysis('stasis-second-expression')};
  })()`);
}
const matchesFirst=s=>s?.firstAnalysis?.graphable===true&&!s.firstAnalysis.error&&s.red>100&&s.redHits.filter(Boolean).length>=6;
const matchesSecond=s=>s?.secondAnalysis?.graphable===true&&!s.secondAnalysis.error&&s.green>100&&s.greenHits.filter(Boolean).length>=6;
const has=(s,expr)=>s.expressions.some(x=>x.id===expr.id&&x.latex===expr.latex&&String(x.color).toLowerCase()===expr.color);
function tick(e){
  // Workers process a bounded amount of work per cooperative host turn.
  // Do not mistake a posted expression for a completed plot or force
  // application-internal evaluator callbacks to run synchronously.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);
  e.tick();
  const batch=e.drainNetwork(policy);
  for(const r of batch.requests){blockedRequests++;e.completeNetwork(policy,r.sequence,'denied');}
}
function waitFor(e,label,ready,max=36){
  let s=state(e);
  for(let n=0;n<=max;n++){
    if(ready(s))return {state:s,ticks:n};
    if(n===max)break;
    tick(e);s=state(e);
    if(process.env.STASIS_REALWORLD_TRACE==='1')console.error(label,n+1,s&&{red:s.red,green:s.green,first:s.firstAnalysis,second:s.secondAnalysis,hash:s.hash});
  }
  throw new Error(label+' did not become ready: '+JSON.stringify(s));
}
function rejections(e){return e.eval(`(()=>{const r=__stasisTakeUnhandledRejections();return r.rejections.map(x=>String(x.reason).slice(0,300));})()`);}
if(phase==='freeze'){
  const e=await createEngine({host,pool:false});
  try{
    e.loadNativeDocument(html,{viewport:{width:1280,height:800},stylesheets:manifest.styles});
    e.configureNetwork(policy);
    e.eval("document.readyState='loading'");
    e.runScripts(manifest.entries,url.href);
    assert.ok(e.eval("(__stasisScriptResults||[]).every(x=>x.status==='ok')"),'Actual bundled calculator scripts must run');
    e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
    const initial=waitFor(e,'initial grid',s=>s?.painted>1000&&s.red===0&&s.green===0);
    e.eval('Calc.setExpression('+JSON.stringify(first)+')');
    const proof=waitFor(e,'worker-calculated parabola',matchesFirst);
    assert.ok(has(proof.state,first));
    assert.notEqual(proof.state.hash,initial.state.hash);
    assert.equal(proof.state.green,0);
    // Save actual object references in the guest for identity verification.
    e.eval("globalThis.__graphProofCalculator=Calc;globalThis.__graphProofCanvas=document.querySelector('canvas.dcg-graph-inner');globalThis.__graphProofContext=__graphProofCanvas.getContext('2d')");
    const diagnostics=rejections(e);
    const t=performance.now(),bytes=e.snapshotFull(),freezeMs=Math.round(performance.now()-t);
    fs.writeFileSync(snapshot,bytes);
    const meta={phase,pid:process.pid,hash,initial,proof,bytes:bytes.length,freezeMs,resolverReads,blockedRequests,diagnostics};
    fs.writeFileSync(metaFile,JSON.stringify(meta));
    console.log(JSON.stringify(meta));
  }finally{e.dispose();}
}else{
  const meta=JSON.parse(fs.readFileSync(metaFile,'utf8'));
  assert.equal(meta.hash,hash,'Captured assets changed between phases');
  assert.notEqual(process.pid,meta.pid,'Must restore in a different OS process');
  const t=performance.now(),e=await restoreEngine(fs.readFileSync(snapshot),{host,pool:false}),restoreMs=Math.round(performance.now()-t);
  try{
    // Read pixels, model and instance identities before any clock advance,
    // tick, script loading, or render-related action after restoration.
    const restored=state(e);
    assert.deepEqual(restored,meta.proof.state,'Cold graph bitmap/model differs');
    const identity=e.eval("Calc===__graphProofCalculator&&document.querySelector('canvas.dcg-graph-inner')===__graphProofCanvas&&__graphProofCanvas.getContext('2d')===__graphProofContext");
    assert.equal(identity,true);
    assert.equal(resolverReads,0,'Restore must not resolve any application source');
    e.eval('Calc.setExpression('+JSON.stringify(second)+')');
    const resumed=waitFor(e,'worker-calculated line',s=>matchesFirst(s)&&matchesSecond(s));
    assert.ok(has(resumed.state,first)&&has(resumed.state,second));
    assert.notEqual(resumed.state.hash,restored.hash);
    const diagnostics=rejections(e);
    const result={phase,pid:process.pid,restoreMs,restored,resumed,identity,resolverReads,blockedRequests,diagnostics,result:'GRAPH_RENDER_PASS'};
    fs.writeFileSync(restoreFile,JSON.stringify(result));
    console.log(JSON.stringify(result));
  }finally{e.dispose();}
}
