// Runs unmodified, pinned WPT source and the actual upstream testharness.js in
// the packaged Stasis engine. No assertion shim, no fake PASS, no redirects,
// no application JS or private network resources. A bounded portable runner,
// not the full WPT browser test service.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createEngine} from '../../src/index.js';

const manifest=JSON.parse(fs.readFileSync(new URL('wpt-subset.json',import.meta.url),'utf8'));
const root=fileURLToPath(new URL('../../realworld-results/wpt/',import.meta.url));
const base='https://wpt.test/';
const supportedOnly=process.argv.includes('--supported-only');
const selected=process.argv.filter(x=>x.startsWith('--test=')).map(x=>x.slice(7));
const sha=b=>createHash('sha256').update(b).digest('hex');
function capture(entry){
  if(!/^[A-Za-z0-9._/-]+$/.test(entry.path)||entry.path.split('/').some(x=>x==='..'||x===''))throw Error('Bad path');
  const f=path.join(root,entry.path);
  if(!fs.existsSync(f)){
    fs.mkdirSync(path.dirname(f),{recursive:true});
    const u='https://raw.githubusercontent.com/web-platform-tests/wpt/'+manifest.commit+'/'+entry.path;
    const r=spawnSync('curl',['-q','--proto','=https','--max-time','25','--max-filesize',String(entry.bytes),'-fsS',u,'-o',f],{encoding:'utf8',timeout:30_000});
    if(r.status!==0){fs.rmSync(f,{force:true});throw Error('Capture failed: '+entry.path+' '+r.stderr);}
  }
  const bytes=fs.readFileSync(f);
  if(bytes.length!==entry.bytes||sha(bytes)!==entry.sha256)throw Error('Pinned WPT source mismatch: '+entry.path);
  return bytes.toString('utf8');
}
const harness=capture(manifest.files.find(x=>x.mode==='harness'));
capture(manifest.files.find(x=>x.mode==='license'));
function runScript(e,code,src,url){
  const result=e.runScripts([{kind:'classic',code,src}],url);
  if(result.length!==1||result[0].status!=='ok')throw Error('Script execution failed: '+JSON.stringify(result));
}
function windowTests(e,entry,source,url){
  if(entry.mode==='html')e.loadNativeDocument(source,{viewport:{width:800,height:600}});
  else e.loadNativeDocument('<!doctype html><html><head></head><body></body></html>',{viewport:{width:800,height:600}});
  e.runScripts([],url);
  runScript(e,harness,base+'resources/testharness.js',url);
  e.eval("setup({explicit_done:true});globalThis.__wptResult=null;add_completion_callback((tests,status)=>{__wptResult={tests:tests.map(t=>({name:t.name,status:t.status,message:t.message})),status:status.status,message:status.message};});true");
  if(entry.mode==='html'){
    // The pinned subset contains only classic inline test bodies plus two
    // official harness script tags. report.js is only an HTML result UI.
    let scripts=0;
    for(const [,attributes,script] of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
      const m=attributes.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      if(m){
        if(!['/resources/testharness.js','/resources/testharnessreport.js'].includes(m[1]||m[2]||m[3]))throw Error('Unexpected WPT dependency');
        if(script.trim())throw Error('Unexpected external script body');
      }else{
        if(attributes.trim())throw Error('Unexpected inline script type');
        runScript(e,script,url+'#inline-'+(++scripts),url);
      }
    }
    if(!scripts)throw Error('No inline test script');
  }else runScript(e,source,url,url);
  e.eval("done();document.readyState='complete';window.dispatchEvent(new Event('load'));true");
  for(let i=0;i<128;i++){
    e.tick();
    const report=e.eval('__wptResult');
    if(report)return report;
  }
  throw Error('WPT window test did not complete within 128 ticks');
}
function workerTests(e,entry,source,url){
  // Use the genuine WPT dedicated worker harness's structured-cloned
  // messages. Scripts marked META: global=worker run in a native Stasis
  // dedicated worker context, not an emulated main-realm global.
  e.runScripts([],url);
  const runner=new URL('stasis-conformance-probe.js',url).href;
  e.registerModules({[runner]:harness+'\n'+source+'\n;done();'},url);
  e.eval("globalThis.__wptMessages=[];globalThis.__wptWorker=new Worker("+JSON.stringify(runner)+");__wptWorker.onmessage=e=>__wptMessages.push(e.data);__wptWorker.onerror=e=>__wptMessages.push({type:'error',message:e.message});true");
  for(let i=0;i<128;i++){
    e.tick();
    const messages=e.eval('__wptMessages');
    const error=messages.find(x=>x.type==='error');if(error)throw Error('WPT worker script failed: '+error.message);
    const complete=messages.find(x=>x.type==='complete');
    if(complete)return {tests:complete.tests.map(t=>({name:t.name,status:t.status,message:t.message})),status:complete.status.status,message:complete.status.message};
  }
  throw Error('WPT dedicated worker test did not complete within 128 ticks');
}
const entries=manifest.files.filter(x=>!['harness','license'].includes(x.mode)&&(!supportedOnly||x.supported===true)&&(!selected.length||selected.includes(x.path)));
if(!entries.length)throw Error('Empty WPT subset');
let failures=0;
for(const entry of entries){
  const e=await createEngine({pool:false});
  let report;
  try{
    const source=capture(entry),url=base+entry.path;
    report=entry.mode==='worker'?workerTests(e,entry,source,url):windowTests(e,entry,source,url);
    if(!report.tests?.length)throw Error('WPT test returned no assertions');
    if(entry.count!==undefined&&entry.count!==report.tests.length)throw Error('Unexpected WPT subtest count');
  }catch(error){report={status:1,message:String(error),tests:[]};}
  finally{e.dispose();}
  const failed=report.tests.filter(t=>t.status!==0);
  if(report.status!==0||failed.length)failures++;
  console.log(JSON.stringify({file:entry.path,mode:entry.mode,passed:report.tests.length-failed.length,failed:failed.length,harnessStatus:report.status,message:report.message,failures:failed}));
}
console.log(JSON.stringify({files:entries.length,filesFailed:failures,upstream:manifest.commit,supportedOnly}));
if(failures)process.exitCode=1;
