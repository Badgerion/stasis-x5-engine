// Exact publicly captured original variable font, explicitly normalized by
// trusted FontTools. No original app mutation or implicit/font URL substitution.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createEngine,restoreEngine,installNormalizedFontCapture,verifyNormalizedFontCapture} from '../../src/index.js';
const root=path.resolve('realworld-results/fonts'),mode=process.argv[2];
if(mode==='roundtrip'){for(const phase of ['freeze','restore']){const r=spawnSync(process.execPath,[fileURLToPath(import.meta.url),phase],{encoding:'utf8',timeout:120000});if(r.status!==0)throw Error(r.stderr||String(r.error));process.stdout.write(r.stdout);}process.exit(0);}
if(!['freeze','restore'].includes(mode))throw Error('freeze, restore or roundtrip required');
const processNonce=randomUUID();
const capture={source:fs.readFileSync(path.join(root,'rubik.woff2')),normalized:fs.readFileSync(path.join(root,'rubik-600.ttf')),manifest:JSON.parse(fs.readFileSync(path.join(root,'rubik-600.ttf.json'),'utf8'))};
const verified=verifyNormalizedFontCapture(capture);
assert.equal(verified.url,'https://play2048.co/Rubik-VariableWeight.woff2');assert.equal(verified.weight,600);
const options={pool:false},snap=path.join(root,'rubik-instance.bin'),record=path.join(root,'rubik-instance.json');
const e=mode==='freeze'?await createEngine(options):await restoreEngine(fs.readFileSync(snap),options);
const hash=x=>createHash('sha256').update(x).digest('hex');
const expected=text=>Array.from(text).reduce((n,c)=>n+capture.manifest.digitMetrics[c][0],0)*48/capture.manifest.unitsPerEm;
function state(text) {
 const metrics=e.eval(`[ctx.measureText(${JSON.stringify(text)}).width,FontFace!==undefined,document.fonts.check('600 48px Rubik'),__rubikFace.status,__rubikFace.weight]`);
 const rgba=Buffer.from(e.eval('Array.from(ctx.getImageData(0,0,256,96).data)'));
 let painted=0;for(let i=3;i<rgba.length;i+=4)if(rgba[i])painted++;
 assert.ok(Math.abs(metrics[0]-expected(text))<1e-8);assert.deepEqual(metrics.slice(1),[true,true,'loaded','600']);
 return {text,width:metrics[0],painted,hash:hash(rgba)};
}
try{
 if(mode==='freeze'){
   e.runScripts([],'https://play2048.co/');
   installNormalizedFontCapture(e,capture,{family:'Rubik',handle:'__rubikFace'});
   for(let i=0;i<4;i++)e.tick();
   const status=e.eval('__rubikFace.status');if(status!=='loaded')throw Error('Static normalized face failed: '+status);
   e.eval("globalThis.c=document.createElement('canvas');c.width=256;c.height=96;globalThis.ctx=c.getContext('2d');ctx.font='600 48px Rubik';ctx.fillText('2048',5,65)");
   const first=state('2048');assert.ok(first.painted>500);
   // Explicit data-only transfer to an independent diagnostic worker; no
   // changes to actual Pixi modules and no shared JS font object.
   e.registerModules({'https://play2048.co/__font_instance_diagnostic__.js':`let face;function report(text){const run=__stasisFontGlyphRun('600 48px Rubik',text);postMessage([text,face.status,face.weight,fonts.check('600 48px Rubik'),typeof document,run.glyphs.reduce((n,g)=>n+g.advance,0)*48/run.units]);}onmessage=async e=>{if(e.data instanceof ArrayBuffer){face=new FontFace('Rubik',e.data,{weight:'600'});fonts.add(face);await face.load();report('2048')}else report(e.data);}`},'https://play2048.co/');
   e.eval(`globalThis.fontWorkerEvents=[];globalThis.fontWorker=new Worker('/__font_instance_diagnostic__.js',{type:'module'});fontWorker.onmessage=e=>fontWorkerEvents.push(e.data);const s=atob(${JSON.stringify(Buffer.from(verified.normalized).toString('base64'))}),b=Uint8Array.from(s,c=>c.charCodeAt(0));fontWorker.postMessage(b.buffer,[b.buffer]);`);
   for(let i=0;i<8;i++)e.tick();
   const worker=e.eval('fontWorkerEvents');assert.deepEqual(worker,[['2048','loaded','600',true,'undefined',expected('2048')]]);
   e.eval("fontWorker.postMessage('8192')");
   assert.equal(e.eval("document.fonts.check('400 48px Rubik')"),false);
   const image=e.snapshotFull();fs.writeFileSync(snap,image);
   fs.writeFileSync(record,JSON.stringify({first,weight:verified.weight,sourceHash:verified.sourceSha256,normalizedHash:verified.normalizedSha256,worker,pid:process.pid,processNonce}));
   console.log(JSON.stringify({status:'FROZEN',first,snapshotBytes:image.length,weight:verified.weight}));
 } else {
   const prior=JSON.parse(fs.readFileSync(record,'utf8'));assert.notEqual(prior.processNonce,processNonce); // PID namespaces may reuse PID 2 across separate executions.
   assert.equal(prior.sourceHash,verified.sourceSha256);assert.equal(prior.normalizedHash,verified.normalizedSha256);
   assert.deepEqual(state('2048'),prior.first);assert.deepEqual(e.eval('fontWorkerEvents'),prior.worker);for(let i=0;i<6;i++)e.tick();assert.deepEqual(e.eval('fontWorkerEvents'),[...prior.worker,['8192','loaded','600',true,'undefined',expected('8192')]]);
   e.eval("ctx.clearRect(0,0,256,96);ctx.fillText('8192',5,65)");
   const second=state('8192');assert.ok(second.painted>500);assert.notEqual(second.hash,prior.first.hash);
   console.log(JSON.stringify({status:'RUBIK_EXPLICIT_NORMALIZED_INSTANCE_COLD_PASS',weight:verified.weight,first:prior.first,second,worker:e.eval('fontWorkerEvents')}));
 }
}finally{e.dispose()}
