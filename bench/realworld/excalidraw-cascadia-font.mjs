// Actual deployed Cascadia originals from the exact first Excalidraw
// FontFace CSS source list. No vendor edits or normalized substitutions.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {createEngine,restoreEngine,NetworkPolicy} from '../../src/index.js';
const mode=process.argv[2],root=path.resolve('realworld-results/fonts'),nonce=randomUUID();
if(mode==='roundtrip'){for(const p of ['freeze','restore']){const r=spawnSync(process.execPath,[fileURLToPath(import.meta.url),p],{encoding:'utf8',timeout:120000});if(r.status!==0)throw Error(r.stderr||String(r.error));process.stdout.write(r.stdout)}process.exit(0)}
if(!['freeze','restore'].includes(mode))throw Error('freeze, restore or roundtrip required');
const base='https://excalidraw.com/',cdnOrigin='https://excalidraw.nyc3.cdn.digitaloceanspaces.com',cdn=cdnOrigin+'/oss/fonts/CascadiaCode/CascadiaCode-Regular.woff2',local=base+'fonts/CascadiaCode/CascadiaCode-Regular.woff2',third='https://esm.sh/@excalidraw/excalidraw/dist/prod/fonts/CascadiaCode/CascadiaCode-Regular.woff2';
const spec=[cdn,local,third].map(u=>`url(${u}) format('woff2')`).join(', ');
const hash=x=>createHash('sha256').update(x).digest('hex');
const cdnBytes=fs.readFileSync(path.join(root,'cascadia.woff2')),localBytes=fs.readFileSync(path.join(root,'cascadia-local.woff2')),sha=hash(cdnBytes);
assert.equal(sha,'5bce041e0fcce617e35efbc335b1372d27a84acb65fb464c65ff80ab3424a885');assert.equal(hash(localBytes),sha);
const oracle=JSON.parse(fs.readFileSync(path.join(root,'cascadia-oracle.json'),'utf8'));assert.equal(oracle.sha256,sha);assert.equal(oracle.weight,400);
const expected=text=>Array.from(text).reduce((n,c)=>n+oracle.metrics[c],0)*32/oracle.units;
const policy=new NetworkPolicy(base,'actual-excalidraw-cascadia');policy.allowCorsOrigin(cdnOrigin);
const snap=path.join(root,'cascadia-native.bin'),record=path.join(root,'cascadia-native.json'),options={pool:false};
const e=mode==='freeze'?await createEngine(options):await restoreEngine(fs.readFileSync(snap),options);
let phase='first';const requests=[];
function pump(){e.tick();for(const req of e.drainNetwork(policy).requests||[]){
  assert.ok(req.url===cdn||req.url===local,'unexpected ambient source request');assert.equal(req.credentials,'omit');assert.equal(req.method,'GET');
  if(phase==='fallback'&&req.url===cdn){requests.push({url:req.url,outcome:'denied'});e.completeNetwork(policy,req.sequence,'denied');continue;}
  requests.push({url:req.url,outcome:'captured'});
  e.completeNetwork(policy,req.sequence,{status:200,statusText:'OK',headers:[['content-type','font/woff2'],['access-control-allow-origin',req.url===cdn?'*':'https://excalidraw.com']],body:req.url===cdn?cdnBytes:localBytes,url:req.url,redirected:false});
}}
function load(family,handle){
 e.eval(`globalThis[${JSON.stringify(handle)}]=new FontFace(${JSON.stringify(family)},${JSON.stringify(spec)},{display:'swap',style:'normal',weight:'400'});document.fonts.add(globalThis[${JSON.stringify(handle)}]);globalThis[${JSON.stringify(handle)}].load().catch(e=>globalThis.fontError=String(e));`);
 for(let i=0;i<20;i++){pump();if(e.eval(`globalThis[${JSON.stringify(handle)}].status!=='loading'`))break;}
 const state=e.eval(`[globalThis[${JSON.stringify(handle)}].status,globalThis.fontError||null]`);assert.deepEqual(state,['loaded',null]);
}
function state(text){
 const actual=e.eval(`[ctx.measureText(${JSON.stringify(text)}).width,document.fonts.check('400 32px Cascadia Fallback'),firstFace.status,fallbackFace.status,fallbackFace.weight]`);
 assert.ok(Math.abs(actual[0]-expected(text))<1e-8);assert.deepEqual(actual.slice(1),[true,'loaded','loaded','400']);
 const rgba=Buffer.from(e.eval('Array.from(ctx.getImageData(0,0,320,96).data)'));let painted=0;for(let i=3;i<rgba.length;i+=4)if(rgba[i])painted++;
 return {text,width:actual[0],painted,hash:hash(rgba)};
}
try{
 if(mode==='freeze'){
  e.runScripts([],base);e.configureNetwork(policy);
  load('Cascadia','firstFace');
  phase='fallback';load('Cascadia Fallback','fallbackFace');
  assert.deepEqual(requests,[{url:cdn,outcome:'captured'},{url:cdn,outcome:'denied'},{url:local,outcome:'captured'}]);
  e.eval("globalThis.c=document.createElement('canvas');c.width=320;c.height=96;globalThis.ctx=c.getContext('2d');ctx.font='400 32px Cascadia Fallback';ctx.fillText('Canvas',8,65)");
  const first=state('Canvas');assert.ok(first.painted>100);
  const image=e.snapshotFull();fs.writeFileSync(snap,image);fs.writeFileSync(record,JSON.stringify({nonce,sha,first,requests,snapshotBytes:image.length}));
  console.log(JSON.stringify({status:'FROZEN_NATIVE_STATIC_WOFF2_CSS_LIST',sha,first,requests,snapshotBytes:image.length}));
 }else{
  const prior=JSON.parse(fs.readFileSync(record,'utf8'));assert.notEqual(prior.nonce,nonce);assert.equal(prior.sha,sha);
  assert.deepEqual(state('Canvas'),prior.first);
  for(let i=0;i<4;i++)pump();assert.deepEqual(requests,[]);
  e.eval("ctx.clearRect(0,0,320,96);ctx.fillText('Excalidraw',8,65)");
  const second=state('Excalidraw');assert.ok(second.painted>100);assert.notEqual(second.hash,prior.first.hash);
  console.log(JSON.stringify({status:'EXCALIDRAW_CASCADIA_NATIVE_STATIC_COLD_PASS',sourceHash:sha,first:prior.first,second,requests:prior.requests,restoreRequests:requests.length,snapshotBytes:prior.snapshotBytes}));
 }
}finally{e.dispose()}
