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
import {windowTests,workerTests} from './wpt-harness.mjs';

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
const entries=manifest.files.filter(x=>!['harness','license'].includes(x.mode)&&(!supportedOnly||x.supported===true)&&(!selected.length||selected.includes(x.path)));
if(!entries.length)throw Error('Empty WPT subset');
let failures=0;
for(const entry of entries){
  const e=await createEngine({pool:false});
  let report;
  try{
    const source=capture(entry),url=base+entry.path;
    report=entry.mode==='worker'?workerTests(e,entry,source,url,harness):windowTests(e,entry,source,url,harness,base);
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
