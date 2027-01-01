// Genuine portable native WOFF2 gate. Exact original bytes returned to actual
// FontFace URL fetch for both page and worker; no normalized replacement.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {createEngine,restoreEngine,NetworkPolicy} from '../../src/index.js';
const mode=process.argv[2],root=path.resolve('realworld-results/fonts');
if(mode==='roundtrip'){for(const p of ['freeze','restore']){const r=spawnSync(process.execPath,[fileURLToPath(import.meta.url),p],{encoding:'utf8',timeout:120000});if(r.status!==0)throw Error(r.stderr||String(r.error));process.stdout.write(r.stdout)}process.exit(0)}
if(!['freeze','restore'].includes(mode))throw Error('freeze, restore or roundtrip required');
const nonce=randomUUID(),url='https://play2048.co/Rubik-VariableWeight.woff2';
const bytes=fs.readFileSync(path.join(root,'rubik.woff2')),hash=x=>createHash('sha256').update(x).digest('hex'),sha=hash(bytes);
assert.equal(sha,'db82ea6d8b5cd9fbca37666ef84bf695255c20b3add8506a549e69fafd580558');
const oracle=JSON.parse(fs.readFileSync(path.join(root,'rubik-600.ttf.json'),'utf8'));assert.equal(oracle.sourceSha256,sha);assert.equal(oracle.weight,600);
const expected=text=>Array.from(text).reduce((n,c)=>n+oracle.digitMetrics[c][0],0)*48/oracle.unitsPerEm;
const policy=new NetworkPolicy('https://play2048.co/','rubik-native-font');policy.allowWorkerNetwork();
const snap=path.join(root,'rubik-native.bin'),record=path.join(root,'rubik-native.json'),options={pool:false};
const e=mode==='freeze'?await createEngine(options):await restoreEngine(fs.readFileSync(snap),options);
const requests=[];
const fixture=fs.readFileSync(new URL('../../test/fixtures/original-variable-triangle.woff2',import.meta.url));
const malformed=[Buffer.from(fixture.subarray(0,20)),Buffer.from(fixture),Buffer.from(fixture),Buffer.from(fixture),Buffer.from(fixture)];
malformed[1].writeUInt32BE(0xffffffff,16);malformed[2].writeUInt16BE(65,12);malformed[3].writeUInt32BE(0xffffffff,20);malformed[4][48]=0xff;
const malformedData=JSON.stringify(malformed.map(b=>[...b]));
const rejectionCount=malformed.length;
function pump(){e.tick();for(const req of e.drainNetwork(policy).requests||[]){
  assert.equal(req.url,url);assert.equal(req.method,'GET');requests.push({url:req.url,worker:!!req.worker});
  e.completeNetwork(policy,req.sequence,{status:200,statusText:'OK',headers:[['content-type','font/woff2']],body:bytes,url,redirected:false});
}}
function state(text){
  const metrics=e.eval(`[ctx.measureText(${JSON.stringify(text)}).width,document.fonts.check('600 48px Rubik'),face.status,face.weight]`);
  const rgba=Buffer.from(e.eval('Array.from(ctx.getImageData(0,0,256,96).data)'));let painted=0;
  for(let i=3;i<rgba.length;i+=4)if(rgba[i])painted++;
  assert.ok(Math.abs(metrics[0]-expected(text))<1e-8,JSON.stringify({actual:metrics[0],expected:expected(text)}));assert.deepEqual(metrics.slice(1),[true,'loaded','600']);
  return {text,width:metrics[0],painted,hash:hash(rgba)};
}
try {
 if(mode==='freeze'){
  e.runScripts([],'https://play2048.co/');e.configureNetwork(policy);
  e.eval(`globalThis.badFaces=${malformedData}.map((b,i)=>{const f=new FontFace('Bad '+i,new Uint8Array(b),{weight:'600'});f.load().catch(()=>{});return f});`);
  for(let i=0;i<5;i++)pump();
  assert.deepEqual(e.eval('badFaces.map(f=>f.status)'),Array(rejectionCount).fill('error'));
  e.eval(`globalThis.face=new FontFace('Rubik','url(/Rubik-VariableWeight.woff2)',{weight:'600'});document.fonts.add(face);globalThis.fontError=null;face.load().catch(e=>fontError=String(e));`);
  e.registerModules({'https://play2048.co/__native_font_probe__.js':`const face=new FontFace('Rubik','url(/Rubik-VariableWeight.woff2)',{weight:'600'});fonts.add(face);
  const bad=${malformedData}.map((b,i)=>new FontFace('Bad '+i,new Uint8Array(b),{weight:'600'}));
  let rejects=0;function report(text){const run=__stasisFontGlyphRun('600 48px Rubik',text);postMessage([text,face.status,face.weight,fonts.check('600 48px Rubik'),typeof document,run.glyphs.reduce((n,g)=>n+g.advance,0)*48/run.units,rejects]);}
  Promise.allSettled(bad.map(f=>f.load())).then(results=>{rejects=results.filter(r=>r.status==='rejected').length;return face.load()}).then(()=>report('2048'),e=>postMessage(['fontError',String(e)]));onmessage=e=>report(e.data);`},'https://play2048.co/');
  e.eval("globalThis.workerEvents=[];globalThis.w=new Worker('/__native_font_probe__.js',{type:'module'});w.onmessage=e=>workerEvents.push(e.data)");
  for(let i=0;i<20;i++){pump();if(e.eval("face.status==='loaded'&&workerEvents.length===1"))break;}
  const actual=e.eval('[face.status,fontError,workerEvents]');assert.deepEqual(actual,['loaded',null,[['2048','loaded','600',true,'undefined',expected('2048'),rejectionCount]]]);
  assert.deepEqual(requests.map(x=>x.worker).sort(),[false,true]);
  e.eval("globalThis.c=document.createElement('canvas');c.width=256;c.height=96;globalThis.ctx=c.getContext('2d');ctx.font='600 48px Rubik';ctx.fillText('2048',5,65)");
  const first=state('2048');assert.ok(first.painted>500);
  e.eval("w.postMessage('8192')");const image=e.snapshotFull();fs.writeFileSync(snap,image);
  fs.writeFileSync(record,JSON.stringify({nonce,sourceHash:sha,first,workerEvents:actual[2],requests,snapshotBytes:image.length}));
  console.log(JSON.stringify({status:'FROZEN_NATIVE_WOFF2',first,requests,rejectedBeforeLoad:{main:rejectionCount,worker:rejectionCount},snapshotBytes:image.length}));
 } else {
  const prior=JSON.parse(fs.readFileSync(record,'utf8'));assert.notEqual(prior.nonce,nonce);assert.equal(prior.sourceHash,sha);
  assert.deepEqual(state('2048'),prior.first);assert.deepEqual(e.eval('workerEvents'),prior.workerEvents);
  for(let i=0;i<8;i++)pump();
  assert.deepEqual(requests,[]);assert.deepEqual(e.eval('workerEvents'),[...prior.workerEvents,['8192','loaded','600',true,'undefined',expected('8192'),rejectionCount]]);
  e.eval("ctx.clearRect(0,0,256,96);ctx.fillText('8192',5,65)");const second=state('8192');assert.ok(second.painted>500);assert.notEqual(second.hash,prior.first.hash);
  console.log(JSON.stringify({status:'RUBIK_NATIVE_WOFF2_COLD_PASS',sourceHash:sha,first:prior.first,second,worker:e.eval('workerEvents'),rejectedBeforeLoad:{main:rejectionCount,worker:rejectionCount},snapshotBytes:prior.snapshotBytes,restoreRequests:requests.length}));
 }
}finally{e.dispose()}
