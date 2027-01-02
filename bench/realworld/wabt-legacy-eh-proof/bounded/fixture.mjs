import fs from 'node:fs';import assert from 'node:assert/strict';
const leb=n=>{const out=[];do{let b=n%128;n=Math.floor(n/128);out.push(b|(n?128:0))}while(n);return out};const named=s=>[...leb(s.length),...Buffer.from(s)];const vec=xs=>[...leb(xs.length),...xs.flat()];const sec=(n,v)=>[n,...leb(v.length),...v];const body=x=>[...leb(x.length),...x];
function fixture(startSpin=false){
 const types=vec([[0x60,1,0x7f,1,0x7f],[0x60,1,0x7f,0],[0x60,0,0]]);
 const imports=vec([[...named('env'),...named('f'),0,0],[...named('env'),...named('memory'),2,1,1,...leb(65536)]]);
 const fn=[0,0,2,0,0]; // run, catch-all, spin, trap, grow
 const exports=vec([[...named('run'),0,1],[...named('host'),0,2],[...named('spin'),0,3],[...named('trap'),0,4],[...named('grow'),0,5],[...named('memory'),2,0]]);
 const code=[...body([0,0x41,0,0x20,0,0x10,0,0x36,2,0,0x06,0x7f,0x20,0,0x08,0,0x07,0,0x41,1,0x6a,0x0b,0x0b]),...body([0,0x06,0x7f,0x20,0,0x10,0,0x19,0x41,0xe3,0x00,0x0b,0x0b]),...body([0,0x03,0x40,0x0c,0,0x0b,0x0b]),...body([0,0x06,0x7f,0x00,0x19,0x41,0xe3,0x00,0x0b,0x0b]),...body([0,0x20,0,0x40,0,0x0b])];
 return Buffer.from([0,97,115,109,1,0,0,0,...sec(1,types),...sec(2,imports),...sec(3,[fn.length,...fn]),...sec(13,[1,0,1]),...sec(7,exports),...(startSpin?sec(8,[3]):[]),...sec(10,[fn.length,...code])]);
}
const p=fixture(),trap=fixture(true),m=new WebAssembly.Memory({initial:1,maximum:65536});const i=new WebAssembly.Instance(new WebAssembly.Module(p),{env:{f(n){if(n<0)throw Error('actual callback exception');return n*2},memory:m}});assert.equal(i.exports.run(17),18);assert.equal(new Int32Array(m.buffer)[0],34);assert.equal(i.exports.host(-1),99);assert.equal(i.exports.host(4),8);assert.throws(()=>i.exports.trap(0),WebAssembly.RuntimeError);assert.ok(WebAssembly.validate(trap));
console.log('native oracle tagged EH, real JS host throw catch_all, uncatchable Wasm trap',p.length);for(const [name,b] of [['bounded-fixture',p],['start-spin-fixture',trap]]){fs.writeFileSync(new URL(name+'.inc',import.meta.url),[...b].join(','));fs.writeFileSync(new URL(name+'.wasm',import.meta.url),b)}
