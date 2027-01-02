import test from 'node:test';
import assert from 'node:assert/strict';
import{createHash}from'node:crypto';
import{createEngine,NetworkPolicy}from'../src/index.js';

// A deliberately authored valid Wasm module with a >4 MiB custom section,
// not recovered application data. Its real exported function returns 7.
function leb(n){const out=[];do{let b=n&127;n>>>=7;out.push(b|(n?128:0));}while(n);return out;}
function section(id,body){return Uint8Array.from([id,...leb(body.length),...body]);}
function moduleBytes(){
 const customLength=4*1024*1024+2;
 const customHead=Uint8Array.from([0,...leb(customLength),1,120]);
 const standard=Uint8Array.from([
  0,97,115,109,1,0,0,0,
  ...section(1,[1,0x60,0,1,0x7f]),
  ...section(3,[1,0]),
  ...section(7,[1,3,114,117,110,0,0]),
  ...section(10,[1,4,0,0x41,7,0x0b])
 ]);
 const out=new Uint8Array(standard.length+customHead.length+customLength-2);
 out.set(standard);out.set(customHead,standard.length);return out;
}
test('real raw >4MiB fetch Response compiles through opted-in large Wasm profile',async()=>{
 const bytes=moduleBytes();assert.ok(bytes.byteLength>4*1024*1024);
 assert.equal(new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.run(),7);
 const url='https://static.test/large-fixture.wasm';
 const p=new NetworkPolicy('https://page.test/app','raw-stream').allowLargeBinaryResource(url,bytes.byteLength,createHash('sha256').update(bytes).digest('hex'));
 const e=await createEngine({pool:false,experimentalLargeNestedWasm:true,maxGuestMemoryBytes:512*1024*1024});
 try{
   e.configureNetwork(p);
   e.eval(`globalThis.progress='pending';WebAssembly.compileStreaming(fetch(${JSON.stringify(url)}).then(r=>{globalThis.response=r;return r;})).then(m=>{globalThis.module=m;globalThis.instance=new WebAssembly.Instance(m);progress=instance.exports.run();},e=>{progress=e.name+': '+e.message;});`);
   const req=e.drainNetwork(p).requests[0];assert.equal(req.credentials,'omit');
   assert.equal(e.completeLargeBinaryNetwork(p,req.sequence,{status:200,statusText:'OK',headers:[['content-type','application/wasm'],['access-control-allow-origin','https://page.test']],body:bytes,url,redirected:false}),true);
   assert.deepEqual(e.eval("[progress,response.bodyUsed,WebAssembly.Module.exports(module).map(x=>x.name)]"),[7,true,['run']]);
 }finally{e.dispose();}
});
