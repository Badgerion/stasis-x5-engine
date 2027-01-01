import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine} from '../src/index.js';

// Exercise real native built-ins, not bootstrap polyfills or feature flags.
test('upstream Set operations and resizable buffers follow real operation and guard semantics',async()=>{
  const e=await createEngine({pool:false});
  try{
    assert.deepEqual(e.eval(`(()=>{const a=new Set([3,2,1]),b=new Set([2,4]);
      const u=new Set([1,2]).union({size:2,has(v){return v===2||v===5},keys(){return [2,5][Symbol.iterator]();}});
      return [[...a.union(b)],[...a.intersection(b)],[...a.difference(b)],[...a.symmetricDifference(b)],a.isSupersetOf(new Set([2])),b.isSubsetOf(a),a.isDisjointFrom(b),[...u]]})()`),
      [[3,2,1,4],[2],[3,1],[3,1,4],true,false,false,[1,2,5]]);
    assert.deepEqual(e.eval(`(()=>{const b=new ArrayBuffer(6,{maxByteLength:10}),track=new Uint8Array(b,2),fixed=new Uint8Array(b,2,4),d=new DataView(b,2);
      track.set([1,2,3,4]);b.resize(3);const shrunk=[track.length,fixed.length,d.byteLength,track[0],fixed[0]===undefined];
      let oob=false;try{fixed.at(0)}catch(ex){oob=ex instanceof TypeError}b.resize(8);const grown=[track.length,fixed.length,d.byteLength,...track];
      let guard=false;try{b.resize(11)}catch(ex){guard=ex instanceof RangeError};const c=b.transferToFixedLength(7);
      return [shrunk,grown,oob,guard,b.detached,b.byteLength,c.resizable,c.byteLength,[...new Uint8Array(c)]]})()`),
      [[1,0,1,1,true],[6,4,6,1,0,0,0,0,0],true,true,true,0,false,7,[0,0,1,0,0,0,0]]);
    // Reentrant coercion can resize the backing store while an operation runs.
    // Native upstream post-release fixes must reject OOB instead of using stale pointers.
    assert.deepEqual(e.eval(`(()=>{const b=new ArrayBuffer(8,{maxByteLength:16}),a=new Uint8Array(b,0,8);let error=false;
      try{a.set({length:1,get 0(){b.resize(0);return 5;}})}catch(ex){error=ex instanceof TypeError||ex instanceof RangeError}
      b.resize(8);return [b.byteLength,...a]})()`),[8,0,0,0,0,0,0,0,0]);
  }finally{e.dispose()}
});

test('resizable buffers preserve clone/transfer ownership, tracking and invalid-graph atomicity',async()=>{
  const e=await createEngine({pool:false});
  try {
    assert.deepEqual(e.eval(`(()=>{const b=new ArrayBuffer(4,{maxByteLength:12});const t=new Uint8Array(b,1),f=new Uint8Array(b,1,3),d=new DataView(b,1),df=new DataView(b,1,3);t.set([9,8,7]);
      const c=structuredClone({b,t,f,d,df});c.b.resize(10);
      const clone=[c.b.resizable,c.b.maxByteLength,c.t.buffer===c.b,c.d.buffer===c.b,c.t.length,c.f.length,c.d.byteLength,c.df.byteLength,c.t[0],b.byteLength];
      const moved=structuredClone({b,t,d},{transfer:[b]});moved.b.resize(9);
      return [clone,b.detached,t.length,moved.b.resizable,moved.b.maxByteLength,moved.t.length,moved.d.byteLength,moved.t[0]]})()`),
      [[true,12,true,true,9,3,9,3,9,4],true,0,true,12,8,8,9]);
    assert.equal(e.eval(`(()=>{const b=new ArrayBuffer(4,{maxByteLength:8}),t=new Uint8Array(b,2,2);b.resize(1);
      try{structuredClone({b,t},{transfer:[b]});return false}catch(ex){return ex.name==='DataCloneError'&&!b.detached&&b.byteLength===1}})()`),true);
    assert.equal(e.eval(`(()=>{const b=new ArrayBuffer(4,{maxByteLength:8}),t=new Uint8Array(b,2,2);
      try{structuredClone({b,t,get end(){b.resize(1);return 0}},{transfer:[b]});return false}catch(ex){return ex.name==='DataCloneError'&&!b.detached&&b.byteLength===1}})()`),true);
  }finally{e.dispose()}
});

test('live RAB, views, Set and queued worker transfer survive a fresh process',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'stasis-upstream-rab-')),path=join(dir,'snapshot.bin');
  const e=await createEngine({pool:false,clock:()=>0});
  try {
    const base='https://rab.example/app/';e.runScripts([],base);
    e.registerModules({[base+'rab.js']:`let state=null;onmessage=e=>{if(!state){state=e.data;state.t[0]=8;postMessage([state.b.resizable,state.b.maxByteLength,state.t.buffer===state.b,state.f.length,state.t.length,state.d.byteLength]);return}state.b.resize(e.data);postMessage([state.b.byteLength,state.t.length,state.f.length,state.d.byteLength,state.t[0]]);};`},base);
    e.eval(`globalThis.b=new ArrayBuffer(6,{maxByteLength:12});globalThis.t=new Uint8Array(b,2);globalThis.f=new Uint8Array(b,2,4);globalThis.d=new DataView(b,2);t.set([2,4,6,8]);globalThis.s=new Set([1,2]);b.resize(3);
      globalThis.events=[];globalThis.w=new Worker('rab.js');w.onmessage=e=>events.push(e.data);
      globalThis.wb=new ArrayBuffer(6,{maxByteLength:12});const wt=new Uint8Array(wb,2),wf=new Uint8Array(wb,2,4),wd=new DataView(wb,2);wt[0]=5;w.postMessage({b:wb,t:wt,f:wf,d:wd},[wb]);`);
    assert.deepEqual(e.eval('[b.resizable,b.byteLength,t.length,f.length,d.byteLength,t[0],wb.detached]'),[true,3,1,0,1,2,true]);
    // Freeze before the worker consumes the queued transferred graph.
    writeFileSync(path,e.snapshotFull());e.dispose();
    const code=`import {restoreEngine} from './src/index.js';import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const r=await restoreEngine(readFileSync(process.argv[1]),{pool:false,clock:()=>0});
      assert.deepEqual(r.eval('[b.resizable,b.byteLength,t.length,f.length,d.byteLength,t[0],wb.detached]'),[true,3,1,0,1,2,true]);
      assert.deepEqual(r.eval('b.resize(8);[t.buffer===b,f.buffer===b,d.buffer===b,t.length,f.length,d.byteLength,...t,...s.union(new Set([3]))]'),[true,true,true,6,4,6,2,0,0,0,0,0,1,2,3]);
      for(let i=0;i<5;i++)r.tick();assert.deepEqual(r.eval('events'),[[true,12,true,4,4,4]]);
      r.eval('w.postMessage(10)');for(let i=0;i<5;i++)r.tick();assert.deepEqual(r.eval('events[1]'),[10,8,4,8,8]);
      console.log(JSON.stringify({pid:process.pid}));r.dispose();`;
    const child=spawnSync(process.execPath,['--input-type=module','-e',code,path],{encoding:'utf8',timeout:30_000});
    assert.equal(child.status,0,child.stderr||String(child.error));assert.notEqual(JSON.parse(child.stdout).pid,process.pid);
  }finally{e.dispose();rmSync(dir,{recursive:true,force:true})}
});

// ClassElement early errors: test the accepted instance field against the
// same standards oracle used by the host, without weakening forbidden names.
test('instance prototype class fields are legal; static and constructor restrictions remain',async()=>{
 const e=await createEngine({pool:false});
 try {
  const accepted=["class C { prototype = 1; }", "class C { 'prototype'=2 }", "class C { ['prototype']=3 }", "class C { #prototype=4; get p(){return this.#prototype} }", "class C { ['constructor']=5 }"];
  for(const body of accepted){
   const code=`(()=>{${body};const c=new C;return [c.prototype??null,c.p??null,typeof c.constructor==='function'?null:c.constructor,typeof C.prototype,Object.hasOwn(c,'prototype')]})()`;
   assert.deepEqual(e.eval(code),Function('return '+code)());
  }
  for(const body of ["class C { static prototype=1 }", "class C { static 'prototype'=1 }", "class C { constructor=1 }", "class C { static constructor=1 }", "class C { 'constructor'=1 }", "class C { #constructor=1 }"]){
   assert.throws(()=>Function(body),SyntaxError);assert.throws(()=>e.eval(body),/SyntaxError/);
  }
  const computed="(()=>{class C {static ['prototype']=1};return C.prototype})()";
  assert.throws(()=>Function('return '+computed)(),TypeError);assert.throws(()=>e.eval(computed),/TypeError/);
 }finally{e.dispose()}
});

// Native algebraic rejections remain visible only for the actually
// unhandled external promise, not the consumed module-body internal result.
test('consumed module body rejection is not a second unhandled rejection',async()=>{
 const e=await createEngine({pool:false});
 try {
  const base='https://rejections.example/app/';e.runScripts([],base);
  e.registerModules({[base+'handled.js']:'throw new Error("handled module")',[base+'unhandled.js']:'throw new Error("unhandled module")'},base);
  e.eval('globalThis.moduleCatch=null;import("./handled.js").then(()=>{moduleCatch="wrong"},err=>{moduleCatch=err.message})');
  for(let i=0;i<3;i++)e.tick();
  assert.equal(e.eval('moduleCatch'),'handled module');
  assert.deepEqual(e.eval('__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason))'),[]);
  e.eval('import("./unhandled.js"); void 0');for(let i=0;i<3;i++)e.tick();
  assert.deepEqual(e.eval('__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason))'),['Error: unhandled module']);
 }finally{e.dispose()}
});
