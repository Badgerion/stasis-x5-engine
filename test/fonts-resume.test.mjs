import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {spawnSync} from 'node:child_process';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createEngine} from '../src/index.js';
const bytes=[...fs.readFileSync(new URL('./fixtures/original-triangle.ttf',import.meta.url))];
test('original TrueType outlines and advance metrics load, rasterize, and resume with isolated worker registry',async()=>{
 const e=await createEngine({pool:false}),dir=fs.mkdtempSync(join(tmpdir(),'font-fixture-')),file=join(dir,'image.bin');
 try{
  e.runScripts([],'https://font.example/');
  e.eval(`globalThis.face=new FontFace('Triangle',new Uint8Array(${JSON.stringify(bytes)}));document.fonts.add(face);face.load();globalThis.bad=new FontFace('Bad',new Uint8Array([119,79,70,50,0,0,0,0]));bad.load().catch(()=>{});`);
  e.registerModules({'https://font.example/w.js':`const face=new FontFace('Triangle',new Uint8Array(${JSON.stringify(bytes)}));fonts.add(face);face.load().then(()=>postMessage([face.status,fonts.check('20px Triangle'),typeof document]));onmessage=()=>postMessage([face.status,fonts.size]);`},'https://font.example/');
  e.eval("globalThis.events=[];globalThis.w=new Worker('w.js');w.onmessage=e=>events.push(e.data)");
  for(let i=0;i<6;i++)e.tick();
  assert.deepEqual(e.eval('[face.status,document.fonts.check("20px Triangle"),bad.status,events]'),['loaded',true,'error',[['loaded',true,'undefined']]]);
  const result=e.eval(`globalThis.c=document.createElement('canvas');c.width=40;c.height=40;globalThis.ctx=c.getContext('2d');ctx.font='20px Triangle';ctx.fillText('A',0,30);globalThis.metrics=()=>[Math.round(ctx.measureText('A').width*10),Array.from(ctx.getImageData(0,0,40,40).data).filter((v,i)=>i%4===3&&v).length];metrics()`);
  assert.deepEqual(result,[152,56]);e.eval('w.postMessage(1)');fs.writeFileSync(file,e.snapshotFull());
  const child=spawnSync(process.execPath,['--input-type=module','-e',`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};let e=await restoreEngine(fs.readFileSync(process.argv[1]),{pool:false});assert.deepEqual(e.eval('metrics()'),[152,56]);e.eval("ctx.fillText('A',20,30)");assert.deepEqual(e.eval('metrics()'),[152,112]);for(let i=0;i<4;i++)e.tick();assert.deepEqual(e.eval('events'),[['loaded',true,'undefined'],['loaded',1]]);e.dispose();`,file],{encoding:'utf8',timeout:60000});
  assert.equal(child.status,0,child.stderr);
 }finally{e.dispose();fs.rmSync(dir,{recursive:true,force:true})}
});

test('explicit normalized variable font capture validates original+instance byte/weight binding, renders real weight, and agrees with native WOFF2',async()=>{
 const {verifyNormalizedFontCapture,installNormalizedFontCapture}=await import('../src/index.js');
 const source=fs.readFileSync(new URL('./fixtures/original-variable-triangle.woff2',import.meta.url)),
 normalized=fs.readFileSync(new URL('./fixtures/original-variable-triangle-600.ttf',import.meta.url)),
 manifest=JSON.parse(fs.readFileSync(new URL('./fixtures/original-variable-triangle-600.ttf.json',import.meta.url),'utf8'));
 const capture={source,normalized,manifest};
 assert.equal(verifyNormalizedFontCapture(capture).weight,600);
 const corrupted=Buffer.from(source);corrupted[corrupted.length-1]^=1;
 assert.throws(()=>verifyNormalizedFontCapture({...capture,source:corrupted}),/hash mismatch/);
 assert.throws(()=>verifyNormalizedFontCapture({...capture,manifest:{...manifest,weight:400}}),/weight mismatch/);
 assert.throws(()=>verifyNormalizedFontCapture({...capture,manifest:{...manifest,url:'http://font.example/triangle.woff2'}}),/HTTPS/);
 const damaged=Buffer.from(normalized);damaged[damaged.length-1]^=1;
 assert.throws(()=>verifyNormalizedFontCapture({...capture,normalized:damaged}),/hash mismatch/);
 const e=await createEngine({pool:false});
 try{
  e.runScripts([],'https://font.example/');
  installNormalizedFontCapture(e,capture,{family:'Triangle',handle:'verifiedFace'});
  e.eval(`globalThis.rawFace=new FontFace('Raw',new Uint8Array(${JSON.stringify([...source])}),{weight:'600'});document.fonts.add(rawFace);rawFace.load().catch(()=>{});
  globalThis.wrongWeightFace=new FontFace('Wrong',new Uint8Array(${JSON.stringify([...normalized])}),{weight:'400'});wrongWeightFace.load().catch(()=>{});`);
  for(let i=0;i<4;i++)e.tick();
  assert.deepEqual(e.eval('[verifiedFace.status,verifiedFace.weight,rawFace.status,wrongWeightFace.status,document.fonts.check("600 20px Triangle"),document.fonts.check("400 20px Triangle")]'),['loaded','600','loaded','error',true,false]);
  const metrics=e.eval(`(()=>{const c=document.createElement('canvas');c.width=30;c.height=30;const g=c.getContext('2d');g.font='600 20px Triangle';g.fillText('A',0,25);const width=g.measureText('A').width,painted=[...g.getImageData(0,0,30,30).data].filter((v,i)=>i%4===3&&v).length;
  g.font='600 20px Raw';const nativeWidth=g.measureText('A').width;g.clearRect(0,0,30,30);g.fillText('A',0,25);const nativePainted=[...g.getImageData(0,0,30,30).data].filter((v,i)=>i%4===3&&v).length;g.font='400 20px Triangle';return [width,painted,g.measureText('A').width,nativeWidth,nativePainted]})()`);
  assert.equal(Math.round(metrics[0]*10),172);assert.ok(metrics[1]>56);assert.equal(metrics[2],12);assert.equal(metrics[3],metrics[0]);assert.equal(metrics[4],metrics[1]);
 }finally{e.dispose()}
});

test('native portable WOFF2 rejects malformed bounded inputs without poisoning the guest',async()=>{
 const source=fs.readFileSync(new URL('./fixtures/original-variable-triangle.woff2',import.meta.url));
 const cases=[Buffer.from(source.subarray(0,20)),Buffer.from(source),Buffer.from(source),Buffer.from(source),Buffer.from(source)];
 cases[1].writeUInt32BE(0xffffffff,16);cases[2].writeUInt16BE(65,12);cases[3].writeUInt32BE(0xffffffff,20);cases[4][48]=0xff;
 const e=await createEngine({pool:false});
 try{
  const inputs=cases.map(b=>[...b]);
  e.eval(`globalThis.invalidFaces=${JSON.stringify(inputs)}.map((b,i)=>{const f=new FontFace('Invalid '+i,new Uint8Array(b),{weight:'600'});f.load().catch(()=>{});return f});`);
  for(let i=0;i<5;i++)e.tick();
  assert.deepEqual(e.eval('invalidFaces.map(f=>f.status)'),Array(cases.length).fill('error'));
  assert.equal(e.eval('typeof __stasisNativeFontInstance'), 'undefined');
  assert.equal(e.eval('6*7'),42);
  const valid=e.eval(`globalThis.known=new FontFace('Known',new Uint8Array(${JSON.stringify([...source])}),{weight:'600'});known.load().catch(()=>{});known.status`);
  assert.equal(valid,'loading');for(let i=0;i<3;i++)e.tick();assert.equal(e.eval('known.status'),'loaded');
  // Repeat the exact reject→valid sequence on the same live guest after
  // changing allocator reuse history. Every valid decoder result must have
  // an owned NUL terminator, irrespective of adjacent memory contents.
  for(let round=0;round<4;round++){
    e.eval(`globalThis.invalidFaces=${JSON.stringify(inputs)}.map((b,i)=>{const f=new FontFace('Invalid '+i,new Uint8Array(b),{weight:'600'});f.load().catch(()=>{});return f});`);
    for(let i=0;i<5;i++)e.tick();
    assert.deepEqual(e.eval('invalidFaces.map(f=>f.status)'),Array(cases.length).fill('error'));
    e.eval(`globalThis.known=new FontFace('Known',new Uint8Array(${JSON.stringify([...source])}),{weight:'600'});known.load().catch(()=>{});known.status`);
    for(let i=0;i<3;i++)e.tick();assert.equal(e.eval('known.status'),'loaded');
  }
 }finally{e.dispose()}
});

test('bounded CSS font URL list tries only policy-authorized candidates in order and native static WOFF2 is real',async()=>{
 const {NetworkPolicy}=await import('../src/index.js');
 const source=fs.readFileSync(new URL('./fixtures/original-static-triangle.woff2',import.meta.url));
 const base='https://font.example/',cdn='https://cdn.font.example',first=cdn+'/triangle.woff2',local=base+'triangle.woff2',third='https://third.font.example/triangle.woff2';
 const spec=`url(${first}) format('woff2'), url(${local}) format("woff2"), url(${third}) format(woff2)`;
 async function run(permit,denyFirst){
  const e=await createEngine({pool:false,clock:()=>0}),policy=new NetworkPolicy(base,'font-list-fixture');if(permit)policy.allowCorsOrigin(cdn);
  try{
   e.runScripts([],base);e.configureNetwork(policy);
   const status=e.eval(`globalThis.font=new FontFace('Triangle',${JSON.stringify(spec)},{display:'swap',style:'normal',weight:'400'});document.fonts.add(font);font.load().catch(()=>{});font.status`);
   assert.equal(status,'loading');const seen=[];
   for(let i=0;i<15;i++){e.tick();for(const r of e.drainNetwork(policy).requests){
     seen.push(r.url);assert.equal(r.credentials,'omit');assert.equal(r.method,'GET');
     if(denyFirst&&r.url===first){e.completeNetwork(policy,r.sequence,'denied');continue}
     assert.ok(r.url===first||r.url===local);e.completeNetwork(policy,r.sequence,{status:200,statusText:'OK',headers:[['content-type','font/woff2'],['access-control-allow-origin','*']],body:source,url:r.url,redirected:false});
   }if(e.eval("font.status!=='loading'"))break;}
   assert.deepEqual(seen,permit?(denyFirst?[first,local]:[first]):[local]);
   assert.deepEqual(e.eval('[font.status,document.fonts.check("20px Triangle")]'),['loaded',true]);
   const metrics=e.eval(`(()=>{const c=document.createElement('canvas');c.width=30;c.height=30;const g=c.getContext('2d');g.font='20px Triangle';g.fillText('A',0,25);return [Math.round(g.measureText('A').width*10),[...g.getImageData(0,0,30,30).data].filter((v,i)=>i%4===3&&v).length]})()`);
   assert.equal(metrics[0],152);assert.equal(metrics[1],56);
  }finally{e.dispose()}
 }
 await run(true,false);await run(true,true);await run(false,false);
});

test('static-only native WOFF2 glyph-count cap rejects an original oversized static fixture',async()=>{
 const source=fs.readFileSync(new URL('./fixtures/original-static-oversized.woff2',import.meta.url));
 const e=await createEngine({pool:false});try{
  e.eval(`globalThis.face=new FontFace('Oversized',new Uint8Array(${JSON.stringify([...source])}),{weight:'400'});globalThis.reason=null;face.load().catch(e=>reason=String(e));`);
  for(let i=0;i<4;i++)e.tick();
  assert.equal(e.eval('face.status'),'error');assert.equal(e.eval('6*7'),42);
  assert.match(e.eval('reason'),/native.*rejected|Portable WOFF2 instance rejected/i);
 }finally{e.dispose()}
});

test('CSS font source-list syntax and network authority remain bounded',async()=>{
 const e=await createEngine({pool:false});try{
  e.runScripts([],'https://font.example/');
  const result=e.eval(`(()=>{const samples=["local('Arial')","url(http://font.example/a.woff2) format('woff2')","url(https://user@font.example/a.woff2)","url(https://font.example/a.woff2#x)","url(/a.woff2),",Array.from({length:9},(_,i)=>'url(/'+i+'.woff2)').join(', ')];return samples.map(x=>{try{new FontFace('x',x);return false}catch(e){return e.name}})})()`);
  assert.deepEqual(result,['NotSupportedError','NotSupportedError','NotSupportedError','NotSupportedError','NotSupportedError','QuotaExceededError']);
  assert.equal(e.eval("new FontFace('x',\"url('/skipped.woff') format('woff'), url('/valid.woff2') format('woff2')\").status"),'unloaded');
 }finally{e.dispose()}
});

test('font declaration count is independent of actual load budget; failed declarations remain charged',async()=>{
 const e=await createEngine({pool:false});try{
  e.runScripts([],'https://font.example/');
  assert.deepEqual(e.eval(`(()=>{globalThis.declared=[];for(let i=0;i<255;i++)declared.push(new FontFace('Declared '+i,'url(/font'+i+'.woff2) format("woff2")'));
    let bad=null,over=null;try{new FontFace('Invalid','local("system")')}catch(e){bad=e.name}
    try{new FontFace('Overflow','url(/ok.woff2)')}catch(e){over=e.name}
    return [declared.length,declared.every(f=>f.status==='unloaded'),bad,over]})()`),[255,true,'NotSupportedError','QuotaExceededError']);
  assert.equal(e.eval('document.fonts.size'),0);
 }finally{e.dispose()}
});

test('canonical source descriptor text ceiling is cumulative and not controlled by page TextEncoder',async()=>{
 const e=await createEngine({pool:false});try{
  e.runScripts([],'https://font.example/');
  const values=e.eval(`(()=>{globalThis.TextEncoder=function(){this.encode=()=>new Uint8Array(0)};
    let n=0,error=null;for(let i=0;i<100;i++){try{const list=[0,1,2].map(j=>'url(https://font.example/'+i+'/'+j+'/'+'a'.repeat(3900)+'.woff2)').join(', ');new FontFace('Face '+i,list);n++;}catch(e){error=e.name;break;}}return [n,error]})()`);
  assert.ok(values[0]>=20&&values[0]<=23,JSON.stringify(values));assert.equal(values[1],'QuotaExceededError');
 }finally{e.dispose()}
});

test('64 actual failed font load attempts exhaust authority and remain exhausted after restore',async()=>{
 const {restoreEngine,NetworkPolicy}=await import('../src/index.js');
 const e=await createEngine({pool:false,clock:()=>0}),base='https://font.example/',policy=new NetworkPolicy(base,'font-load-quota');
 try{
  e.runScripts([],base);e.configureNetwork(policy);
  let count=0;
  for(let i=0;i<64;i++){
    e.eval(`globalThis.f=new FontFace('Attempt'+${i},'url(/font'+${i}+'.woff2)');f.load().catch(()=>{});`);
    for(let j=0;j<4;j++){e.tick();for(const r of e.drainNetwork(policy).requests){count++;e.completeNetwork(policy,r.sequence,'denied');}}
    assert.equal(e.eval('f.status'),'error');
  }
  assert.equal(count,64);
  const image=e.snapshotFull(),r=await restoreEngine(image,{pool:false,clock:()=>0});
  try{
    r.eval("globalThis.limitError=null;globalThis.over=new FontFace('Over','url(/never.woff2)');over.load().catch(e=>limitError=e.name)");
    for(let i=0;i<4;i++)r.tick();assert.deepEqual(r.eval('[over.status,limitError]'),['error','QuotaExceededError']);
    assert.deepEqual(r.drainNetwork(policy).requests,[]);
  }finally{r.dispose()}
 }finally{e.dispose()}
});
