// Exact previously captured public static renderer body; no live I/O and no
// module compilation/instantiation. This diagnostic isolates actual transport.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const {createEngine,NetworkPolicy}=await import(process.env.STASIS_ENGINE_ROOT?pathToFileURL(path.join(process.env.STASIS_ENGINE_ROOT,'src/index.js')).href:'../../src/index.js');
const d=path.resolve('realworld-results/figma-proto');
const body=readFileSync(path.join(d,'prototype-wasm.decoded'));
const sha=createHash('sha256').update(body).digest('hex');
const url='https://static.figma.com/fullscreen/e3338e0f8200840f25d8a19296c2c008ddfb5127/prototype-lib/compiled_wasm.wasm';
assert.equal(body.length,30411604);
assert.equal(sha,'825d70ac2362a4942c6cb2dea7c4eda1bc0df2b46f2f01702f51b5fccfcc9e7d');
const cors=readFileSync(path.join(d,'prototype-wasm.cors-head'),'utf8').toLowerCase();
assert.ok(cors.includes('http/2 200')&&cors.includes('access-control-allow-origin: https://www.figma.com')&&cors.includes('content-type: application/wasm')&&cors.includes('etag: "083bb83c608e636b8324547bd52b62f1"'));
const p=new NetworkPolicy('https://www.figma.com/proto/raw-transport-diagnostic','figma-immutable-binary').allowLargeBinaryResource(url,body.length,sha);
const e=await createEngine({pool:false,maxGuestMemoryBytes:128*1024*1024});
try{
 e.configureNetwork(p);
 e.eval("globalThis.result=null;fetch("+JSON.stringify(url)+").then(async r=>{const bytes=new Uint8Array(await r.arrayBuffer());result=[r.status,r.type,r.bodyUsed,r.headers.get('content-type'),bytes.length,Array.from(bytes.slice(0,16)),Array.from(bytes.slice(-16))]})");
 const req=e.drainNetwork(p).requests[0];assert.equal(req.credentials,'omit');
 const before=e._inst.memory.buffer.byteLength,start=performance.now();
 assert.equal(e.completeLargeBinaryNetwork(p,req.sequence,{status:200,statusText:'OK',headers:[['content-type','application/wasm'],['access-control-allow-origin','https://www.figma.com']],body,url,redirected:false}),true);
 const measured=e.eval('result');assert.deepEqual(measured,[200,'cors',true,'application/wasm',body.length,[...body.subarray(0,16)],[...body.subarray(-16)]]);
 console.log(JSON.stringify({sha256:sha,bytes:body.length,accepted:true,ms:Math.round(performance.now()-start),guestBefore:before,guestAfter:e._inst.memory.buffer.byteLength,bodyUsed:true,firstLastByteSamplesMatch:true,network:'local capture only',compiler:'not invoked'}));
}finally{e.dispose();}
