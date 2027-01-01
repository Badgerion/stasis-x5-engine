import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createEngine,restoreEngine} from '../src/index.js';
import {sourcePositionFixture,positionUrl,positionState,runPositionFixture} from './source-position-fixture.mjs';

// Frozen oracle: exact upstream stage1 guest ed43358e... before the
// checkpoint optimization, on the same synthetic source (420,065 UTF-8
// bytes). QuickJS counts UTF-8 codepoints and LF for its debug columns;
// the independent V8 oracle below uses UTF-16 and recognizes additional
// line separators. The optimization must not change upstream semantics.
const expected=[
 {error:'inner',frames:[
   '    at inner (https://positions.example/oracle.js:2:36060)',
   '    at outer (https://positions.example/oracle.js:2:36082)',
   '    at <anonymous> (https://positions.example/oracle.js:3:38)'
 ],string:'()=>outer(true)'},
 {error:'across',frames:[
   '    at a (https://positions.example/oracle.js:4:90564)',
   '    at across (https://positions.example/oracle.js:4:90576)'
 ],string:'function across(){const a=()=>{throw new Error("across")};return a();}'},
 {error:'mixed',frames:[
   '    at nested (https://positions.example/oracle.js:7:16)',
   '    at mixed (https://positions.example/oracle.js:6:14066)'
 ],string:'function mixed(){ return (function nested(){\nthrow new Error("mixed");})(); }'},
 {error:'far',frames:[
   '    at far (https://positions.example/oracle.js:10:16)'
 ],string:'function far(){if(true){\nthrow new Error("far");\n}}'}
];

test('sparse positions preserve native bytecode stack lines and UTF-8 codepoint columns across cold restore',async()=>{
 const source=sourcePositionFixture();
 assert.equal(Buffer.byteLength(source),420065);
 let e=await createEngine({pool:false});
 try {
   const actual=runPositionFixture(e);
   assert.deepEqual(actual,expected);
   // Independent codepoint oracle for QuickJS's Error call-site "(". Each
   // prefix may contain BMP, astral, CRLF, lone CR, LS, PS and many sparse
   // checkpoint boundaries; no UTF-16 code-unit arithmetic.
   for(const result of actual){
     const prefix=source.slice(0,source.indexOf('new Error("'+result.error+'")')+9);
     const lines=prefix.split('\n');
     assert.ok(result.frames[0].endsWith(':'+lines.length+':'+(Array.from(lines.at(-1)).length+1)+')'));
   }
   const snapshot=e.snapshotFull();e.dispose();
   e=await restoreEngine(snapshot,{pool:false});
   assert.deepEqual(positionState(e),expected);
   // A subsequent early syntax error uses the existing parse-error path,
   // and then a short compile still works (checkpoint storage is temporary).
   const badUrl='https://positions.example/bad.js';
   e.registerModules({[badUrl]:'/*'+'猫😀'.repeat(30000)+'*/\r\nexport const bad=;'},'https://positions.example/');
   e.eval('import("https://positions.example/bad.js").catch(e=>globalThis.badStack=e.name+"|"+e.stack)');
   assert.equal(e.eval('badStack'),'SyntaxError|    at https://positions.example/bad.js:2:18\n');
   assert.equal(e.eval('6*7'),42);
 }finally{e.dispose();}
});

test('independent native V8 oracle sees the same throws and standard CRLF line positions',()=>{
 const ctx=vm.createContext({});
 new vm.Script(sourcePositionFixture(),{filename:positionUrl}).runInContext(ctx);
 const native=new vm.Script(`positionFns.map(fn=>{try{fn()}catch(err){return {message:err.message,frame:err.stack.split("\\n").find(s=>s.includes("positions.example/oracle.js"))}}})`).runInContext(ctx);
 assert.deepEqual(JSON.parse(JSON.stringify(native.map(x=>x.message))),expected.map(x=>x.error));
 assert.match(native[0].frame,/oracle\.js:2:/);
 assert.match(native[1].frame,/oracle\.js:4:/);
 // V8 recognizes lone CR, U+2028/U+2029 as lines and counts astral
 // characters as two UTF-16 units. Existing QuickJS debug metadata uses
 // the upstream LF/UTF-8 codepoint contract; do not conflate the engines.
 assert.match(native[2].frame,/oracle\.js:10:/);
 assert.match(native[3].frame,/oracle\.js:13:/);
});
