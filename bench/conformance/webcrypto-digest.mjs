// Unmodified official WPT digest.https.any.js, both window and dedicated worker.
// Pass a local directory of pinned upstream sources; no remote requests.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createEngine} from '../../src/index.js';
const files=[
 ['resources/testharness.js','7a108d7cfa98ac413ddb38f82fd509fb2037dfcc25ccf466567520cbb6bdf1fa'],
 ['WebCryptoAPI/util/helpers.js','9dfd282f2bb5255ece417b7815a36ad4b16a91c67bc194a052ae58756843d11a'],
 ['WebCryptoAPI/digest/digest_test_data.js','1f35502231a757e70ff3eab3dde74e557a2551cc4a013a9c82cfc40cde2fd1c3'],
 ['WebCryptoAPI/digest/digest.js','5cceef9267744cd461d6002cc20a9bb375e8cb169bbf71ca5dc8b88560fd367d'],
 ['WebCryptoAPI/digest/digest.https.any.js','2d5cbf35749acf7ce96542c2d09303d06249611c803807319da3a29e05e54312']
];
const upstream='2aa891eb3024f058cba64dd21b947b49320ecafd',dir=process.argv[2];
if(!dir)throw Error('Usage: node bench/conformance/webcrypto-digest.mjs <pinned WPT tree>');
const codes=files.map(([name,digest])=>{
 const bytes=fs.readFileSync(path.join(dir,name));if(createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('Pinned WPT mismatch: '+name);return bytes.toString('utf8');
});
const base='https://wpt.test/',url=base+files.at(-1)[0];
let exit=0;
for(const mode of ['window','worker']){
 const e=await createEngine({pool:false});let result=null;
 try {
  e.runScripts([],url);
  if(mode==='window'){
   e.loadNativeDocument('<!doctype html><html><head></head><body></body></html>',{viewport:{width:800,height:600}});
   for(let i=0;i<files.length;i++){
    const r=e.runScripts([{kind:'classic',code:codes[i],src:base+files[i][0]}],url);
    if(r.length!==1||r[0].status!=='ok')throw Error('Script failure '+JSON.stringify(r));
    if(i===0)e.eval("setup({explicit_done:true});globalThis.__wptResult=null;add_completion_callback((tests,status)=>{__wptResult={tests:tests.map(t=>({name:t.name,status:t.status,message:t.message})),status:status.status,message:status.message};});true");
   }
   e.eval("document.readyState='complete';window.dispatchEvent(new Event('load'));true");
  } else {
   const worker=new URL('stasis-probe.js',url).href;
   e.registerModules({[worker]:codes.join('\n')},url);
   e.eval("globalThis.__wptMessages=[];globalThis.__wptWorker=new Worker("+JSON.stringify(worker)+");__wptWorker.onmessage=e=>__wptMessages.push(e.data);__wptWorker.onerror=e=>__wptMessages.push({type:'error',message:e.message});true");
  }
  for(let i=0;i<512;i++){
   e.tick();
   if(mode==='window')result=e.eval('__wptResult');
   else {
    const messages=e.eval('__wptMessages'),error=messages.find(x=>x.type==='error');
    if(error)throw Error(error.message);
    const complete=messages.find(x=>x.type==='complete');
    if(complete)result={tests:complete.tests.map(t=>({name:t.name,status:t.status,message:t.message})),status:complete.status.status,message:complete.status.message};
   }
   if(result)break;
  }
  if(!result||result.tests.length!==116)throw Error('Missing or unexpected subtest count: '+result?.tests?.length);
  const failures=result.tests.filter(x=>x.status!==0);
  if(failures.length||result.status!==0)exit=1;
  console.log(JSON.stringify({upstream,mode,passed:116-failures.length,failed:failures.length,harnessStatus:result.status,message:result.message,failures}));
 }catch(error){exit=1;console.log(JSON.stringify({upstream,mode,error:String(error)}));}finally{e.dispose();}
}
process.exitCode=exit;
