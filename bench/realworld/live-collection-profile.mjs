// Actual guest DOM API traversal, not application source rewrite.
// Reuse exact same fixture on baseline and candidate artifact.
import assert from 'node:assert/strict';
import {createEngine} from '../../src/index.js';
const count=Number(process.argv[2]||512);
assert.ok(Number.isInteger(count)&&count>=16&&count<=2048);
const e=await createEngine({pool:false,maxGuestMemoryBytes:128*1024*1024});
try {
 e.eval(`globalThis.root=document.createElement('div');for(let i=0;i<${count};i++){const x=document.createElement('span');x.className=i%2?'row selected':'row';x.id='node-'+i;root.append(x)}globalThis.live=root.getElementsByClassName('row selected');globalThis.all=root.getElementsByTagName('span');`);
 const t=performance.now();
 const got=e.eval(`(()=>{let out=0;for(let i=0;i<live.length;i++)out+=+(live.item(i).id.slice(5));const ids=Array.from(live,x=>x.id);const tagCount=Array.from(all).length;const selected=root.querySelectorAll('.row.selected').length;return {out,total:ids.length,first:ids[0],last:ids[ids.length-1],tagCount,selected}})()`);
 const selected=Math.floor(count/2);
 assert.deepEqual(got,{out:selected*selected,total:selected,first:'node-1',last:'node-'+(selected*2-1),tagCount:count,selected});
 console.log(JSON.stringify({count,ms:Math.round(performance.now()-t),result:got,guestBytes:e._inst.memory.buffer.byteLength}));
} finally {e.dispose()}
