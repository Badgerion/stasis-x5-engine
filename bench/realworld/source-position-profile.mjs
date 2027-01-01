// Deterministic dense long/multiline source-position jumps. No app source
// rewriting; actual nested functions and value assertions. Invoke using
// the baseline or candidate repo with its own exact compiled guest.
import assert from 'node:assert/strict';
import {createEngine} from '../../src/index.js';
const shape=process.argv[2]||'long',mib=Number(process.argv[3]||4),depth=Number(process.argv[4]||48);
if(!['long','multi'].includes(shape)||!Number.isInteger(mib)||mib<1||mib>16||!Number.isInteger(depth)||depth<1||depth>96)throw Error('bad profile args');
const groups=shape==='long'?1:4,prefixBytes=mib*1024*1024/groups;
let source='';
for(let g=0;g<groups;g++){
 let chain='function n'+depth+'(){\nreturn 42;\n}';
 for(let i=depth-1;i>=1;i--)chain='function n'+i+'(){const child='+chain+';return child();}';
 source+='/*'+'x'.repeat(prefixBytes)+'*/function root'+g+'(){const child='+chain+';return child();}\n';
}
source+='globalThis.answer=['+Array.from({length:groups},(_,i)=>'root'+i+'()').join(',')+'];';
const e=await createEngine({pool:false,maxGuestMemoryBytes:512*1024*1024});
try{
 const start=performance.now();e.eval(source);
 assert.deepEqual(e.eval('answer'),Array(groups).fill(42));
 console.log(JSON.stringify({shape,depth,sourceBytes:Buffer.byteLength(source),compileAndEvalMs:Math.round(performance.now()-start),guestBytes:e.memoryImage().length}));
}finally{e.dispose();}
