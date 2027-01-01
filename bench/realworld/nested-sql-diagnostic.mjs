// Structural/resource diagnostic for the SQL.js public Wasm asset.
// Deliberately NOT a SQL execution test: imports throw if invoked.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {createEngine} from '../../src/index.js';
const file=process.argv[2]||'realworld-results/sqljs/actual.wasm';
const bytes=fs.readFileSync(file);
if(bytes.length>2*1024*1024)throw new Error('diagnostic binary exceeds 2 MiB');
const module=new WebAssembly.Module(bytes);
const imports=WebAssembly.Module.imports(module);
function readU32(offset) {
 let value=0;
 for(let i=0;i<5;i++){
  if(offset>=bytes.length)throw new Error('truncated LEB');
  const byte=bytes[offset++];value+=(byte&127)*2**(7*i);
  if(!(byte&128)){if(value>0xffffffff)throw new Error('overflow');return [value,offset]}
 }
 throw new Error('invalid LEB');
}
const memory=[];
for(let pos=8;pos<bytes.length;){
 const type=bytes[pos++];let size;[size,pos]=readU32(pos);
 const end=pos+size;if(end>bytes.length)throw new Error('truncated section');
 if(type===5){
  let count;[count,pos]=readU32(pos);
  for(let i=0;i<count;i++){
   let flags,initial,maximum=null;[flags,pos]=readU32(pos);[initial,pos]=readU32(pos);
   if(flags&1)[maximum,pos]=readU32(pos);
   memory.push({initialPages:initial,maximumPages:maximum,initialBytes:initial*65536});
  }
 }
 pos=end;
}
const engine=await createEngine();
try{
 engine.eval('globalThis.__sqlDiagnosticBytes=new Uint8Array('+JSON.stringify(Array.from(bytes))+')');
 const diagnostic=engine.eval(`(()=>{
 const importInfo=${JSON.stringify(imports)};
 let compiled;
 try{compiled=new WebAssembly.Module(__sqlDiagnosticBytes)}
 catch(error){return {compiled:false,error:String(error)}}
 if(importInfo.some(i=>i.kind!=='function'))return {compiled:true,instantiation:'not attempted: non-function imports'};
 const host=Object.create(null);
 for(const {module,name} of importInfo){host[module]??=Object.create(null);host[module][name]=()=>{throw Error('diagnostic import invoked')}}
 try{new WebAssembly.Instance(compiled,host);return {compiled:true,instantiation:'allocated; SQL not executed'}}
 catch(error){return {compiled:true,instantiation:String(error)}}
 })()`);
 console.log(JSON.stringify({bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),memory,imports:imports.reduce((a,i)=>(a[i.kind]=(a[i.kind]||0)+1,a),{}),diagnostic},null,2));
}finally{engine.dispose()}
