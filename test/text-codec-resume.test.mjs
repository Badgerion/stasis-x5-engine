import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';

test('page TextDecoder UTF-16 endian labels, UTF-8 replacement, BOM and view offsets match native platform',async()=>{
 const e=await createEngine({pool:false});
 try{
  let seed=0x91d27;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed>>>24;};
  const vectors=[[0xff,0xfe,65,0,0x3d,0xd8,0x2b,0xdf],[0xfe,0xff,0,65,0xd8,0x3d,0xdf,0x2b],
   [0xef,0xbb,0xbf,65],[0xe0,0x80,0x80],[0x61,0xf0,0x9f,0x92],[0,0xd8,0],[0,0xd8,65,0],[0xed,0xa0,0x80],
   ...Array.from({length:120},(_,i)=>Array.from({length:i%11},()=>random()))];
  for(const label of ['utf-8','UTF-16LE','utf-16be','utf-16']){
   for(const ignoreBOM of [true,false]){
    const actual=e.eval(`(${JSON.stringify(vectors)}).map(a=>{const b=Uint8Array.from([99,...a,99]);return new TextDecoder(${JSON.stringify(label)},{ignoreBOM:${ignoreBOM}}).decode(new DataView(b.buffer,1,a.length))})`);
    assert.deepEqual(actual,vectors.map(a=>new TextDecoder(label,{ignoreBOM}).decode(Uint8Array.from(a))));
    for(let split=0;split<7;split++){
      const got=e.eval(`(${JSON.stringify(vectors.slice(0,8))}).map(a=>{const u=Uint8Array.from(a),d=new TextDecoder(${JSON.stringify(label)},{ignoreBOM:${ignoreBOM}});return d.decode(u.subarray(0,${split}),{stream:true})+d.decode(u.subarray(${split}),{stream:true})+d.decode()})`);
      assert.deepEqual(got,vectors.slice(0,8).map(a=>new TextDecoder(label,{ignoreBOM}).decode(Uint8Array.from(a))));
    }
   }
  }
  assert.deepEqual(e.eval(`(()=>{const a=new Uint16Array([60,100,105,118,62]),encoder=new TextEncoder(),dest=new Uint8Array(5);let fatal=false,unsupported=false;try{new TextDecoder('utf-16le',{fatal:true}).decode(new Uint8Array([0]))}catch(e){fatal=e instanceof TypeError}try{new TextDecoder('unknown')}catch(e){unsupported=e instanceof RangeError}return [new TextDecoder('UTF-16LE').decode(a),new TextDecoder('utf-16').encoding,fatal,unsupported,encoder.encoding,encoder.encodeInto('a💫b',dest),Array.from(dest)]})()`),['<div>','utf-16le',true,true,'utf-8',{read:3,written:5},Array.from(new TextEncoder().encode('a💫'))]);
 }finally{e.dispose()}
});

test('page and dedicated worker streaming decoders resume partial UTF-16 and UTF-8 sequences across a snapshot',async()=>{
 const e=await createEngine({pool:false,clock:()=>0});
 try{
  e.runScripts([],'https://codec.example/');
  e.registerModules({'https://codec.example/worker.js':`
    const d=new TextDecoder('UTF-16BE');
    postMessage([d.encoding,d.decode(new Uint8Array([0xfe]),{stream:true}),d.decode(new Uint8Array([0xff,0xd8,0x3d,0xdc]),{stream:true})]);
    onmessage=()=>postMessage(d.decode(new Uint8Array([0xab,0,0x21])));`},'https://codec.example/');
  assert.deepEqual(e.eval(`globalThis.a=new TextDecoder('utf-16le');globalThis.b=new TextDecoder('utf8');globalThis.events=[];globalThis.worker=new Worker('worker.js');worker.onmessage=e=>events.push(e.data);[a.decode(new Uint8Array([0xff]),{stream:true}),a.decode(new Uint8Array([0xfe,0x3d,0xd8,0xab]),{stream:true}),b.decode(new Uint8Array([0xef,0xbb]),{stream:true})]`),['','','']);
  for(let i=0;i<3;i++)e.tick();
  assert.deepEqual(e.eval('events'),[['utf-16be','','']]);
  const snapshot=e.snapshotFull();e.dispose();
  const r=await restoreEngine(snapshot,{pool:false,clock:()=>0});
  try{
   assert.deepEqual(r.eval(`[a.decode(new Uint8Array([0xdc,0x21,0])),b.decode(new Uint8Array([0xbf,0xf0,0x9f]),{stream:true}),b.decode(new Uint8Array([0x92,0xab]))]`),['💫!','','💫']);
   r.eval('worker.postMessage(1)');for(let i=0;i<5;i++)r.tick();
   assert.deepEqual(r.eval('events'),[['utf-16be','',''],'💫!']);
  }finally{r.dispose()}
 }finally{e.dispose()}
});
