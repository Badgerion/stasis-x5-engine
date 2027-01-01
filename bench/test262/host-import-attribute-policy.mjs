// Stasis-owned embedding-policy gate; NOT an upstream Test262 test.
// An arbitrary Test262-specific import attribute is intentionally unsupported.
// Exercised through the packaged guest, native module loader and authorized
// local host resolver (no HTTP). Run: node ... [candidate checkout].
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
const root=path.resolve(process.argv[2]||path.join(path.dirname(fileURLToPath(import.meta.url)),'../..'));
const {createEngine,moduleResolverHostEntry}=await import(pathToFileURL(path.join(root,'src/index.js')).href);
const base='https://attribute-policy.invalid/';
const scripts={
 'entry.js':"import x from './never.js' with {test262:'x'}; globalThis.unauthorizedExecuted=true;",
 'never.js':"globalThis.unauthorizedExecuted=true;export default -1;",
 'value.js':"globalThis.validExecutions=(globalThis.validExecutions||0)+1;export default 21;",
 'data.json':'{"value":42}',
};
const resolutions=[];
const host=moduleResolverHostEntry(url=>{
 resolutions.push(url);
 if(!url.startsWith(base))return null;
 return scripts[url.slice(base.length)]??null;
});
let e;
try{
 e=await createEngine({host,pool:false});
 e.eval('globalThis.__attributePolicyResult=null;globalThis.unauthorizedExecuted=false;');
 function ordinaryImport(url,options=''){
  e.eval(`__attributePolicyResult=null;import(${JSON.stringify(base+url)}${options}).then(m=>{__attributePolicyResult={ok:true,value:m.default}},err=>{__attributePolicyResult={ok:false,typeError:err.constructor===TypeError,message:String(err)}});void 0`);
  let r=e.eval('__attributePolicyResult');
  for(let i=0;i<10&&r===null;i++){e.tick();r=e.eval('__attributePolicyResult')}
  assert.notEqual(r,null,'actual native import settled');
  return r;
 }
 function expectDenied(r){assert.equal(r.ok,false);assert.equal(r.typeError,true);assert.match(r.message,/unsupported module import attributes/)}
 const none=ordinaryImport('value.js');
 assert.deepEqual(none,{ok:true,value:21});
 const json=ordinaryImport('data.json',", {with:{type:'json'}}");
 assert.deepEqual(json,{ok:true,value:{value:42}});
 const staticUnknown=ordinaryImport('entry.js');
 expectDenied(staticUnknown);
 assert.equal(resolutions.includes(base+'never.js'),false,'static arbitrary attribute rejected before dependent resource resolution');
 const before=resolutions.length;
 expectDenied(ordinaryImport('value.js',", {with:{test262:'x'}}"));
 expectDenied(ordinaryImport('data.json',", {with:{type:'json',test262:'x'}}"));
 expectDenied(ordinaryImport('never.js',", {with:{type:'other'}}"));
 assert.equal(resolutions.length,before,'unknown attributes rejected even against cached modules');
 assert.equal(e.eval('validExecutions'),1);
 assert.equal(e.eval('unauthorizedExecuted'),false);
 const rejected=e.eval('__stasisTakeUnhandledRejections().rejections.map(x=>String(x.reason))');
 assert.deepEqual(rejected,[]);
 console.log(JSON.stringify({result:'PASS_REAL_HOST_IMPORT_ATTRIBUTE_POLICY',guestSha256:createHash('sha256').update(fs.readFileSync(path.join(root,'assets/guest.wasm'))).digest('hex'),resolutions,validExecutions:1,unknownAttributesRejected:4,unauthorizedExecuted:false,rejected}));
}finally{e?.dispose()}
