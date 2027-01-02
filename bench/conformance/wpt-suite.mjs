#!/usr/bin/env node
// Official manifest inventory + bounded, process-isolated Stasis execution.
// This is the first adapter, not a replacement for the WPT HTTP service.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {inventory,classification,summarize,hash,fingerprint} from './wpt-inventory.mjs';
import {windowTests,workerTests} from './wpt-harness.mjs';
import {serviceClassification,windowServiceTests,Prerequisite} from './wpt-service.mjs';
const here=path.dirname(fileURLToPath(import.meta.url));
const lockPath=process.argv.find(x=>x.startsWith('--lock='))?.slice(7)??path.join(here,'wpt-suite-lock.json');
const lock=JSON.parse(fs.readFileSync(lockPath));
if(!/^[a-f0-9]{40}$/.test(lock.upstream)||! /^[a-f0-9]{64}$/.test(lock.manifestSha256)||!Number.isSafeInteger(lock.manifestVersion))throw Error('Invalid WPT lock');
const pinned=lock.upstream;
function local(root,relative,expectedBlob){
 if(!relative||relative.split('/').some(x=>x==='..'||x===''||x==='.')||path.isAbsolute(relative))throw Error('Invalid source path');
 const target=path.resolve(root,relative);
 if(fs.realpathSync(target)!==target||!target.startsWith(root+path.sep)||!fs.statSync(target).isFile())throw Error('Invalid source file');
 if(fs.statSync(target).size>1024*1024)throw Error('Source exceeds 1 MiB bound');
 const bytes=fs.readFileSync(target);
 if(expectedBlob&&createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')!==expectedBlob)throw Error('Source does not match official manifest Git blob');
 return bytes.toString('utf8');
}
if(process.argv[2]==='--child'){
 const root=process.argv[3],c=JSON.parse(process.argv[4]),mode=process.argv[5],harnessOutput=process.argv[6]??'default';
 const {createEngine}=await import('../../src/index.js');
 const source=local(root,c.source,c.gitBlobSha),harness=local(root,'resources/testharness.js');
 const service=mode.startsWith('service-');
 if(!['default','off'].includes(harnessOutput)||!service&&harnessOutput!=='default')throw Error('Invalid harness output mode');
 const e=service?null:await createEngine({pool:false,maxGuestMemoryBytes:128*1024*1024});
 try{
  const base='https://wpt.test/',url=new URL(c.url,base).href;
  const outcome=service?await windowServiceTests(c,root,source,mode,{harnessOutput}):{report:mode==='worker'?workerTests(e,{mode},source,url,harness):windowTests(e,{mode},source,url,harness,base)};
  const {report,transport,frameLifecycle,workerGraph}=outcome;
  const status=report.status===2||report.tests?.some(t=>t.status===2)?'timeout':report.status===0&&report.tests?.length&&report.tests.every(t=>t.status===0)?'pass':'fail';
  console.log(JSON.stringify({id:c.id,status,report,...(transport?{transport}:{}),...(frameLifecycle?{frameLifecycle}:{}),...(workerGraph?{workerGraph}:{})}));
 }catch(error){console.log(JSON.stringify({id:c.id,status:error instanceof Prerequisite?'unsupported':/did not complete/.test(String(error))?'timeout':'error',message:String(error),...(error.transport?{transport:error.transport}:{}),...(error.frameLifecycle?{frameLifecycle:error.frameLifecycle}:{}),...(error.workerGraph?{workerGraph:error.workerGraph}:{})}));}
 finally{e?.dispose();}
}else{
 const args=Object.fromEntries(process.argv.slice(2).map(x=>{const i=x.indexOf('=');if(i<0)return [x,true];return [x.slice(0,i),x.slice(i+1)];}));
 if(!args['--checkout']||!args['--manifest']||!args['--out'])throw Error('Usage: --checkout=/path --manifest=/path/MANIFEST.json --out=/path/report.json [--lock=/path/lock.json] [--inventory-only] [--service] [--harness-output=off] [--prefix=dom/] [--offset=0] [--limit=20] [--shard=0/1] [--timeout-ms=20000]');
 const root=fs.realpathSync(args['--checkout']), manifestBytes=fs.readFileSync(args['--manifest']);
 const git=(...a)=>spawnSync('git',['-C',root,...a],{encoding:'utf8'});
 const rev=git('rev-parse','HEAD');if(rev.status!==0||rev.stdout.trim()!==pinned)throw Error('WPT checkout does not match pinned revision '+pinned);
 const dirty=git('status','--porcelain','--untracked-files=no');if(dirty.status!==0||dirty.stdout.trim())throw Error('WPT tracked files are modified');
 if(hash(manifestBytes)!==lock.manifestSha256)throw Error('Manifest SHA mismatch. Regenerate the complete pinned official WPT manifest as documented.');
 const {version,support,cases}=inventory(JSON.parse(manifestBytes));
 if(version!==lock.manifestVersion)throw Error('Manifest version mismatch');
 const prefix=args['--prefix']??'',limit=Number(args['--limit']??20),offset=Number(args['--offset']??0),timeout=Number(args['--timeout-ms']??20000);
 const [shard,n]=String(args['--shard']??'0/1').split('/').map(Number);
 if(![shard,n,limit,offset,timeout].every(Number.isSafeInteger)||n<1||shard<0||shard>=n||limit<0||offset<0||timeout<1||timeout>120000)throw Error('Invalid shard, limit or timeout');
 const selected=cases.filter(c=>c.source.startsWith(prefix)&&parseInt(hash(c.id).slice(0,8),16)%n===shard)
  .map(c=>({c,key:hash(c.id)})).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0).map(x=>x.c);
 const harnessOutput=args['--harness-output']??'default';
 if(!['default','off'].includes(harnessOutput)||!args['--service']&&harnessOutput!=='default')throw Error('Invalid harness output mode (off requires --service)');
 const profile=args['--service']?(harnessOutput==='off'?'local-wpt-service-v4-headless-output-v1':'local-wpt-service-v4'):'bounded-source-v1';
 const results=[];
 if(!args['--inventory-only']) for(const c of selected.slice(offset,offset+limit)){
  let cls;
  try{cls=args['--service']?serviceClassification(c):c.type==='testharness'?classification(c,local(root,c.source,c.gitBlobSha)):classification(c,'');}
  catch(error){results.push({id:c.id,status:'error',message:String(error)});continue;}
  if(!cls.mode){results.push({id:c.id,status:'unsupported',reason:cls.reason});continue;}
  const p=spawnSync(process.execPath,['--max-old-space-size=256',fileURLToPath(import.meta.url),'--child',root,JSON.stringify(c),cls.mode,harnessOutput],{encoding:'utf8',timeout,killSignal:'SIGKILL',maxBuffer:16*1024*1024});
  let result;
  if(p.error?.code==='ETIMEDOUT') result={id:c.id,status:'timeout',reason:'child wall deadline'};
  else if(p.status!==0)result={id:c.id,status:'error',message:(p.stderr??'').slice(0,4096),exit:p.status,signal:p.signal};
  else try{result=JSON.parse(p.stdout.trim().split('\n').at(-1));if(result.id!==c.id)throw Error('child case ID mismatch');}
  catch(error){result={id:c.id,status:'error',message:String(error)};}
  results.push(result);
 }
 const repo=path.resolve(here,'../..');
 const runtimeFingerprint=fingerprint(repo,['src','assets','package.json','package-lock.json']);
 const runnerFingerprint=fingerprint(repo,['bench/conformance/wpt-suite.mjs','bench/conformance/wpt-harness.mjs','bench/conformance/wpt-inventory.mjs','bench/conformance/wpt-merge.mjs','bench/conformance/wpt-service.mjs','bench/conformance/wpt-local-service.sh']);
 const report={profile,harnessOutput,runtimeFingerprint,runnerFingerprint,platform:process.platform,arch:process.arch,upstream:pinned,manifestSha256:hash(manifestBytes),manifestVersion:version,guestSha256:hash(fs.readFileSync(path.resolve(here,'../../assets/guest.wasm'))),guestBootstrapSha256:hash(fs.readFileSync(path.resolve(here,'../../assets/guest.js'))),node:process.version,support,selection:{order:'sha256(id)',prefix,shard,n,offset,limit,timeout,eligible:selected.length},...summarize(cases,results),results};
 // Inventory and report are separate machine-readable artifacts; every
 // unattempted manifest variant remains in the denominator.
 if(args['--inventory-only']||args['--inventory-out'])fs.writeFileSync(args['--inventory-out']??args['--out']+'.inventory.json',JSON.stringify({upstream:pinned,manifestSha256:report.manifestSha256,cases}));
 fs.writeFileSync(args['--out'],JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({...report,results:undefined},null,2));
 if(results.some(r=>r.status!=='pass'))process.exitCode=1;
}
