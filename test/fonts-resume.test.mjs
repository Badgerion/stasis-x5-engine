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
