#!/usr/bin/env node
// Full pinned-inventory ledger, bounded native guest adapter. The existing
// finite run.mjs milestone behavior is intentionally untouched.
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {hash,fingerprint} from '../conformance/wpt-inventory.mjs';
import {classification,variants,summarize,featureProbes} from './production-policy.mjs';
const here=path.dirname(fileURLToPath(import.meta.url)),repo=path.resolve(here,'../..'),self=fileURLToPath(import.meta.url);
const pin=JSON.parse(fs.readFileSync(path.join(here,'milestone-manifest.json'))).upstreamCommit;
const base='https://test262.invalid/';
function sourceFile(root,relative,expected){
 if(!/^(test|harness)\/[a-zA-Z0-9_./-]+$/.test(relative)||relative.split('/').some(x=>x==='..'||x==='.'||x===''))throw Error('Invalid pinned file path '+relative);
 const target=path.join(root,relative),actual=fs.realpathSync(target);
 if(actual!==target||!actual.startsWith(root+path.sep)||!fs.statSync(actual).isFile())throw Error('Invalid pinned source');
 if(fs.statSync(actual).size>256*1024)throw Error('Source exceeds bound');
 const b=fs.readFileSync(actual);
 if(expected&&hash(b)!==expected)throw Error('Pinned source hash mismatch');
 return b.toString('utf8');
}
function prepare(root,t){
 const code=sourceFile(root,t.path,t.sha256);
 const includes=t.flags.includes('raw')?[]:[...new Set(['sta.js','assert.js',...t.includes,...(t.flags.includes('async')?['doneprintHandle.js']:[])])];
 const sources=includes.map(name=>({name,body:sourceFile(root,'harness/'+name)}));
 const cls=classification(t,code,sources.map(s=>s.body));
 return {...cls,code,sources};
}
async function execute(root,t){
 const result={id:t.id,path:t.path,variant:t.variant,features:t.features,negative:t.negative,status:'error'};
 let e;
 try{
  const prep=prepare(root,t);
  if(!prep.mode)return {...result,status:'unsupported',reason:prep.reason};
  const {createEngine,moduleResolverHostEntry}=await import('../../src/index.js');
  let fixtureCount=0,fixtureBytes=0;
  const refused=[];
  const host=moduleResolverHostEntry(url=>{
   let u;try{u=new URL(url)}catch{refused.push(String(url).slice(0,256));return null}
   if(u.origin!=='https://test262.invalid'||u.search||u.hash){refused.push(url);return null;}
   const relative=u.pathname.slice(1);
   if(relative===t.path)return prep.code;
   if(!relative.startsWith('test/')||!/_FIXTURE\.(js|json)$/.test(relative)||++fixtureCount>128){refused.push(url);return null}
   try{
    // Only checked-out, tracked local fixture source is eligible.
    const tracked=spawnSync('git',['-C',root,'ls-files','--error-unmatch','--',relative],{encoding:'utf8',timeout:5000});
    if(tracked.status!==0)throw Error('Untracked fixture');
    const body=sourceFile(root,relative);fixtureBytes+=Buffer.byteLength(body);
    if(fixtureBytes<=4*1024*1024)return body;
   }catch{}
   refused.push(url);return null;
  });
  e=await createEngine({pool:false,host,maxGuestMemoryBytes:128*1024*1024});
  // Trusted host hooks supported by actual Stasis operations, not emulation
  // of absent realms/agents/GC. Let the official harness own assertions.
  e.eval(`globalThis.__productionPrint=[];globalThis.print=(...xs)=>__productionPrint.push(xs.map(String).join(' '));
   globalThis.$262={global:globalThis,evalScript(source){return __stasisEvalClassic(String(source),'https://test262.invalid/harness/eval-script.js')},detachArrayBuffer(buffer){structuredClone(buffer,{transfer:[buffer]});let detached=false;try{buffer.slice()}catch(e){detached=e instanceof TypeError}if(!detached)throw Error('Host did not detach ArrayBuffer');}};
   globalThis.__productionState={state:'pending'};`);
  for(const s of prep.sources)e.eval(`__stasisEvalClassic(${JSON.stringify(s.body)},${JSON.stringify(base+'harness/'+s.name)});void 0`);
  const missingFeatures=[],unprobedFeatures=[];
  for(const f of t.features){if(!featureProbes[f]){unprobedFeatures.push(f);continue;}
   try{if(e.eval(featureProbes[f])!==true)missingFeatures.push(f)}catch{missingFeatures.push(f)}
  }
  result.missingFeatures=missingFeatures;result.unprobedFeatures=unprobedFeatures;
  const expected=t.negative?.type??'';
  e.eval(`function __productionError(err){return {state:'threw',name:err?.constructor?.name??typeof err,expected:${JSON.stringify(expected)}!==''&&err!==null&&typeof err==='object'&&err.constructor===globalThis[${JSON.stringify(expected)}],message:String(err).slice(0,1000)};}`);
  if(prep.mode==='module')e.eval(`import(${JSON.stringify(base+t.path)}).then(()=>{__productionState={state:'ok'}},err=>{__productionState=__productionError(err)});void 0`);
  else{
   const code=prep.mode==='strict'?'"use strict";\n'+prep.code:prep.code;
   e.eval(`try{__stasisEvalClassic(${JSON.stringify(code)},${JSON.stringify(base+t.path)});__productionState={state:'ok'}}catch(e){__productionState=__productionError(e)};void 0`);
  }
  const read=()=>e.eval('({state:__productionState,prints:__productionPrint})');
  const async=t.flags.includes('async')&&!t.negative;
  let current=read();
  const finished=()=>current.state.state!=='pending'&&(!async||current.state.state==='threw'||current.prints.some(s=>s.startsWith('Test262:AsyncTest')));
  for(let i=0;i<64&&!finished();i++){e.tick();current=read();}
  const markers=current.prints.filter(s=>s.startsWith('Test262:AsyncTest'));
  const rejections=e.eval('__stasisTakeUnhandledRejections().rejections.map(r=>({message:String(r.reason).slice(0,1000)}))');
  Object.assign(result,{observed:current.state,markers,rejections,fixtureCount,fixtureBytes,refused,mode:prep.mode});
  if(refused.length)return {...result,status:'unsupported',reason:'missing/out-of-policy local module fixture'};
  if(!finished())return {...result,status:'timeout',reason:'module/async checkpoints exhausted'};
  if(missingFeatures.length)return {...result,status:'fail',reason:'declared feature probe failed'};
  if(rejections.length)return {...result,status:'fail',reason:'unhandled guest rejection'};
  const pass=t.negative?current.state.state==='threw'&&current.state.expected&&markers.length===0:
   current.state.state==='ok'&&(!async||markers.length===1&&markers[0]==='Test262:AsyncTestComplete');
  return {...result,status:pass?'pass':'fail',reason:pass?null:'unexpected guest result or async completion'};
 }catch(error){return {...result,status:'error',reason:String(error).slice(0,2048)}}
 finally{e?.dispose()}
}
function isolated(root,t,timeout){
 return new Promise(resolve=>{
  const child=spawn(process.execPath,['--max-old-space-size=256',self,'--child',root,JSON.stringify(t)],{stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='',expired=false,overflow=false;
  const timer=setTimeout(()=>{expired=true;child.kill('SIGKILL')},timeout);
  const failure=(status,reason)=>({id:t.id,path:t.path,variant:t.variant,status,reason,negative:t.negative,features:t.features});
  for(const [pipe,isStdout] of [[child.stdout,true],[child.stderr,false]])pipe.on('data',b=>{
   if(isStdout)stdout+=b;else stderr+=b;
   if(stdout.length+stderr.length>256*1024){overflow=true;child.kill('SIGKILL')}
  });
  child.on('error',e=>{clearTimeout(timer);resolve(failure('error',String(e)))});
  child.on('close',(code,signal)=>{
   clearTimeout(timer);
   if(expired)return resolve(failure('timeout','hard process deadline'));
   if(overflow)return resolve(failure('error','output bound exceeded'));
   if(code!==0)return resolve(failure('error','child exit '+code+' '+signal+' '+stderr.slice(0,1000)));
   try{const r=JSON.parse(stdout);if(r.id!==t.id)throw Error('Wrong variant ID');resolve(r)}
   catch(error){resolve(failure('error',String(error)))}
  });
 });
}
if(process.argv[2]==='--child'){
 console.log(JSON.stringify(await execute(process.argv[3],JSON.parse(process.argv[4]))));
}else{
 const args=Object.fromEntries(process.argv.slice(2).map(x=>{const i=x.indexOf('=');return i<0?[x,true]:[x.slice(0,i),x.slice(i+1)]}));
 if(!args['--checkout']||!args['--inventory']||!args['--out'])throw Error('Usage: --checkout=/path/test262 --inventory=/path/inventory.json --out=report.json [--prefix=test/] [--shard=0/1] [--offset=0] [--limit=20] [--jobs=3] [--timeout-ms=20000]');
 const root=fs.realpathSync(args['--checkout']),bytes=fs.readFileSync(args['--inventory']),inventory=JSON.parse(bytes);
 if(inventory.upstreamCommit!==pin)throw Error('Mismatched Test262 inventory revision');
 const git=(...a)=>spawnSync('git',['-C',root,...a],{encoding:'utf8',maxBuffer:8*1024*1024});
 const rev=git('rev-parse','HEAD'),status=git('status','--porcelain','--untracked-files=all','--','test','harness');
 if(rev.status!==0||rev.stdout.trim()!==pin||status.status!==0||status.stdout.trim())throw Error('Test262 checkout not exact pristine revision');
 // Full denominator lock also prevents passing a pruned inventory as full.
 const lock=JSON.parse(fs.readFileSync(path.join(here,'production-lock.json')));
 if(hash(bytes)!==lock.inventorySha256||inventory.knownVariants!==lock.variants)throw Error('Full pinned Test262 inventory digest mismatch');
 const tasks=variants(inventory),prefix=args['--prefix']??'test/',limit=Number(args['--limit']??20),offset=Number(args['--offset']??0),jobs=Number(args['--jobs']??3),timeout=Number(args['--timeout-ms']??20000);
 const [shard,n]=String(args['--shard']??'0/1').split('/').map(Number);
 if(![shard,n,limit,offset,jobs,timeout].every(Number.isSafeInteger)||n<1||shard<0||shard>=n||limit<0||offset<0||jobs<1||jobs>6||timeout<1||timeout>120000)throw Error('Invalid bounded options');
 const selected=tasks.filter(t=>t.path.startsWith(prefix)&&parseInt(hash(t.id).slice(0,8),16)%n===shard).map(t=>({t,key:hash(t.id)})).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0).map(x=>x.t);
 const slice=selected.slice(offset,offset+limit),results=[];
 let cursor=0;
 async function worker(){
  while(cursor<slice.length){
   const t=slice[cursor++];
   let prep;
   try{prep=prepare(root,t)}catch(error){results.push({id:t.id,path:t.path,variant:t.variant,status:'error',reason:String(error)});continue;}
   if(!prep.mode){results.push({id:t.id,path:t.path,variant:t.variant,status:'unsupported',reason:prep.reason,features:t.features,negative:t.negative});continue;}
   results.push(await isolated(root,t,timeout));
  }
 }
 await Promise.all(Array.from({length:jobs},worker));
 results.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 const report={upstreamCommit:pin,inventorySha256:hash(bytes),runtimeFingerprint:fingerprint(repo,['src','assets','package.json','package-lock.json']),runnerFingerprint:fingerprint(repo,['bench/test262/production-suite.mjs','bench/test262/production-policy.mjs','bench/test262/inventory.py','bench/test262/production-merge.mjs','bench/conformance/wpt-inventory.mjs']),node:process.version,platform:process.platform,arch:process.arch,selection:{order:'sha256(id)',prefix,shard,n,offset,limit,jobs,timeout,eligible:selected.length},...summarize(tasks,results),results};
 fs.writeFileSync(args['--out'],JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({counts:report.counts,selection:report.selection}));
 if(results.some(r=>r.status!=='pass'))process.exitCode=1;
}
