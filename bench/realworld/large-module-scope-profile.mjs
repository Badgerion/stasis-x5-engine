// Deterministic many-top-level-lexical-binding workload, small source bytes.
// Module evaluation is trivial; timing highlights parser/compiler scaling.
import assert from 'node:assert/strict';
import {createEngine,largeModuleResolverHostEntry} from '../../src/index.js';
const n=Number(process.argv[2]||20000);
if(!Number.isInteger(n)||n<1||n>60000)throw Error('invalid binding count');
const url='https://profile.example/wide.js';
const source=Array.from({length:n},(_,i)=>'let v'+i+'='+i+';').join('\n')+'\nexport const answer=v0+v'+(n-1)+';';
const e=await createEngine({pool:false,host:largeModuleResolverHostEntry([url],()=>source),maxGuestMemoryBytes:512*1024*1024});
try{
 const t=performance.now();
 e.eval('import('+JSON.stringify(url)+').then(m=>globalThis.answer=m.answer,e=>globalThis.error=String(e))');
 assert.equal(e.eval('typeof error'), 'undefined');
 assert.equal(e.eval('answer'),n-1);
 console.log(JSON.stringify({bindings:n,sourceBytes:Buffer.byteLength(source),compileAndEvalMs:Math.round(performance.now()-t),guestBytes:e.memoryImage().length}));
}finally{e.dispose();}
