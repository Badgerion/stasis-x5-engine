// Compare exactly the same deterministic long module on the ordinary JSON
// source resolver and the private raw UTF-8 source resolver. This measures
// transport and synchronous compile/evaluate combined; it is not a general
// parser-throughput benchmark for production applications.
import assert from 'node:assert/strict';
import {createEngine,moduleResolverHostEntry,largeModuleResolverHostEntry} from '../../src/index.js';
const url='https://large.example/profile.js',mode=process.argv[2]||'raw',mib=Number(process.argv[3]||7);
if(!['raw','ordinary'].includes(mode)||!Number.isInteger(mib)||mib<1||mib>30)throw Error('bad profile arguments');
const source='export let count=1;const payload="'+('x'.repeat(mib*1024*1024))+'";export function next(){return [++count,payload.length]}';
let calls=0;
const resolve=u=>{if(u!==url)return null;calls++;return source;};
const host=mode==='raw'?largeModuleResolverHostEntry([url],resolve):moduleResolverHostEntry(resolve);
const e=await createEngine({pool:false,host,maxGuestMemoryBytes:512*1024*1024});
try{
 const before=e.memoryImage().length,t=performance.now();
 e.eval('import('+JSON.stringify(url)+').then(m=>globalThis.profile=m)');
 assert.deepEqual(e.eval('profile.next()'),[2,mib*1024*1024]);
 console.log(JSON.stringify({mode,sourceBytes:Buffer.byteLength(source),calls,guestBytesBefore:before,guestBytesAfter:e.memoryImage().length,combinedMs:Math.round(performance.now()-t)}));
}finally{e.dispose();}
