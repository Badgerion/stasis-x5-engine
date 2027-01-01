import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';
const base='https://compiler.example/';
const fill=(n=200,prefix='v')=>Array.from({length:n},(_,i)=>'let '+prefix+i+'='+i+';').join('\n');
function load(e,name,source){
 const url=base+name+'.js';
 e.registerModules({[url]:source},base);
 e.eval('globalThis.stage="pending"; import('+JSON.stringify(url)+').then(m=>{globalThis.ns=m;stage="ok"},err=>{stage=err.name+":"+err.message})');
 return e.eval('stage');
}
test('many top-level module declarations preserve hoisting, duplicates, closure binding identity and cold resume',async()=>{
 let e=await createEngine({pool:false});
 try{
  assert.equal(load(e,'valid',fill()+'\nvar repeated=1;var repeated=5; export function bump(){return [++v0,v199,repeated]} export let n=v2+v198;'), 'ok');
  assert.deepEqual(e.eval('[ns.bump(),ns.n]'),[[1,199,5],200]);
  const snap=e.snapshotFull();e.dispose();e=await restoreEngine(snap,{pool:false});
  assert.deepEqual(e.eval('ns.bump()'),[2,199,5]);
  assert.match(load(e,'duplicate',fill(200,'a')+'\nlet a199=6;export const z=0;'),/^SyntaxError:/);
  assert.match(load(e,'functiondup',fill(200,'b')+'\nfunction dup(){return 1} function dup(){return 2}'),/^SyntaxError:/);
  assert.match(load(e,'lexvar',fill(200,'c')+'\nvar c199;'),/^SyntaxError:/);
  assert.equal(load(e,'nested',fill(200,'d')+'\nexport function local(){let d199=8;{let d199=9;if(d199!==9)throw Error("shadow")}return d199;} export const outer=d199;'),'ok');
  assert.deepEqual(e.eval('[ns.local(),ns.outer]'),[8,199]);
 }finally{e.dispose();}
});
test('wide sloppy globals and direct eval keep original duplicate and dynamic object semantics',async()=>{
 const e=await createEngine({pool:false});
 try{
   e.eval(fill(200,'slow')+'\nvar v=1;var v=2;function f(){return 1};function f(){return 3};globalThis.result=[v,f(),slow199]');
   assert.deepEqual(e.eval('result'),[2,3,199]);
   const declarations=Array.from({length:200},(_,i)=>'var z'+i+'='+i+';').join('\n')+'var r=1;var r=4;';
   assert.deepEqual(e.eval('(function(){let outer=9;eval('+JSON.stringify(declarations)+');return [outer,z199,r]})()'),[9,199,4]);
   // A failed duplicate lookup must tear down compiler scratch tables and
   // not corrupt later valid modules or global declarations.
   assert.throws(()=>e.eval(fill(200,'bad')+'\nlet bad199=10;'),/SyntaxError|redefinition/);
   assert.equal(e.eval('6*7'),42);
 }finally{e.dispose();}
});

test('module closure index preserves imported aliases, reexports and strict direct eval',async()=>{
 const e=await createEngine({pool:false});
 try{
   const dep=base+'many-dep.js';
   e.registerModules({[dep]:Array.from({length:60},(_,i)=>'export const k'+i+'='+i+';').join('\n')},base);
   const imports=Array.from({length:60},(_,i)=>'k'+i+' as i'+i).join(',');
   const code='import {'+imports+'} from "./many-dep.js";\n'+fill(300,'lex')+
     '\nexport {i59 as alias}; export const evalValue=eval("lex299+i58"); export function nested(){let lex299=2;return ()=>lex299+i57}';
   assert.equal(load(e,'imports',code),'ok');
   assert.deepEqual(e.eval('[ns.alias,ns.evalValue,ns.nested()()]'),[59,357,59]);
   assert.match(load(e,'dupimport','import {'+imports+',k1 as i59} from "./many-dep.js";'),/^SyntaxError:/);
   assert.equal(load(e,'afternested',fill(300,'fresh')+'\nexport const value=fresh299;'),'ok');
   assert.equal(e.eval('ns.value'),299);
 }finally{e.dispose();}
});
