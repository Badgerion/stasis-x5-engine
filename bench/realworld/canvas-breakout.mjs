// Genuine public Breakout game: keep game variables, animation callbacks,
// rendered pixel buffer, and held keyboard state across a process restart.
// No app code injection or replay. Test only reads actual app state and sends
// normal keyboard events to the existing document handlers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createEngine,restoreEngine,NetworkPolicy} from '../../src/index.js';
const url='https://breakout.enclavegames.com/lesson10.html';
const dir=path.resolve('realworld-results/breakout'),file=path.join(dir,'breakout.enclavegames.com.html');
const phase=process.argv[2];
if(!['freeze','restore'].includes(phase))throw new Error('Usage: canvas-breakout.mjs freeze|restore');
fs.mkdirSync(dir,{recursive:true});
if(phase==='freeze'&&process.env.STASIS_REALWORLD_REUSE_CACHE!=='1'){
 const r=spawnSync('curl',['--proto','=https','--max-time','15','--max-filesize','1048576','-fsS',url],{maxBuffer:1050000,timeout:18000});
 assert.equal(r.status,0,'Public Breakout HTML failed');fs.writeFileSync(file,r.stdout);
}
const html=fs.readFileSync(file,'utf8'),hash=createHash('sha256').update(html).digest('hex');
const scripts=[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
assert.equal(scripts.length,1,'Live asset graph changed; update test explicitly');
assert.ok(!/\bsrc\s*=/.test(scripts[0][1]),'Unexpected external script');
let clock=1000;
const policy=new NetworkPolicy(url,'canvas-breakout');
function state(e){
 return e.eval(`(()=>{
 const img=ctx.getImageData(0,0,canvas.width,canvas.height).data;
 let h=2166136261,painted=0;
 for(let i=0;i<img.length;i++){h=Math.imul(h^img[i],16777619);if(i%4===3&&img[i])painted++}
 return {x,y,paddleX,score,lives,rightPressed,leftPressed,width:canvas.width,height:canvas.height,bitmapHash:h>>>0,painted,contextIdentity:ctx===canvas.getContext('2d')};
 })()`);
}
function frame(e,count=1){for(let i=0;i<count;i++){clock+=16;e.tick();}}
function key(e,type,code){e.eval(`document.dispatchEvent(new KeyboardEvent('${type}',{code:'${code}',key:'${code}',bubbles:true}))`);}
if(phase==='freeze'){
 const e=await createEngine({clock:()=>clock,pool:false});
 try {
  e.loadNativeDocument(html,{viewport:{width:800,height:500}});
  e.configureNetwork(policy);
  e.runScripts([{index:0,kind:'classic',code:scripts[0][2]}],url);
  const initial=state(e);
  assert.equal(initial.width,480);assert.equal(initial.height,320);
  assert.ok(initial.painted>1000,'Canvas must contain real pixels');
  assert.equal(initial.contextIdentity,true);
  key(e,'keydown','ArrowRight');frame(e,3);
  const before=state(e);
  assert.equal(before.paddleX,initial.paddleX+21);
  assert.equal(before.rightPressed,true);assert.notEqual(before.bitmapHash,initial.bitmapHash);
  const t=performance.now(),snap=e.snapshotFull();
  fs.writeFileSync(path.join(dir,'canvas.bin'),snap);
  fs.writeFileSync(path.join(dir,'canvas-meta.json'),JSON.stringify({pid:process.pid,hash,clock,state:before}));
  console.log(JSON.stringify({phase,pid:process.pid,initial,before,bytes:snap.length,freezeMs:Math.round(performance.now()-t)}));
 }finally{e.dispose()}
}else{
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'canvas-meta.json')));
 assert.notEqual(process.pid,meta.pid);assert.equal(hash,meta.hash);
 clock=meta.clock;
 const t=performance.now(),e=await restoreEngine(fs.readFileSync(path.join(dir,'canvas.bin')),{pool:false,clock:()=>clock});
 const restoreMs=Math.round(performance.now()-t);
 try{
  const restored=state(e);assert.deepEqual(restored,meta.state);
  // Already-held key and queued animation frame must continue after a cold start.
  frame(e,2);const advanced=state(e);
  assert.equal(advanced.paddleX,restored.paddleX+14);
  assert.notEqual(advanced.x,restored.x);assert.notEqual(advanced.bitmapHash,restored.bitmapHash);
  key(e,'keyup','ArrowRight');key(e,'keydown','ArrowLeft');frame(e,2);key(e,'keyup','ArrowLeft');
  const resumed=state(e);assert.equal(resumed.paddleX,advanced.paddleX-14);
  assert.equal(resumed.lives,restored.lives);assert.equal(resumed.score,restored.score);
  assert.notEqual(resumed.bitmapHash,advanced.bitmapHash);
  assert.deepEqual(e.drainNetwork(policy).requests,[]);
  console.log(JSON.stringify({phase,pid:process.pid,restoreMs,restored,advanced,resumed,result:'FEATURE_PASS'}));
 }finally{e.dispose();}
}
