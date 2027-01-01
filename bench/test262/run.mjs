#!/usr/bin/env node
// Run a finite upstream Test262 milestone against the actual Stasis guest.
// No JS engine substitution or test-body rewriting other than the standard
// strict script prefix. Each variant has a fresh guest and a process deadline.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn, spawnSync} from 'node:child_process';
const here=path.dirname(fileURLToPath(import.meta.url));
const repo=path.resolve(here,'../..');
const selection=process.env.STASIS_TEST262_SELECTION || 'milestone';
if(!['milestone','class-fields-v1','lexical-v1'].includes(selection))throw Error('Unknown Test262 selection');
const manifestPath=path.join(here,selection==='milestone'?'milestone-manifest.json':selection==='class-fields-v1'?'class-fields-manifest.json':'lexical-manifest.json');
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
const sha=b=>createHash('sha256').update(b).digest('hex');
const base='https://test262.invalid/';
const featureExpressions={
 'resizable-arraybuffer':"(()=>{const b=new ArrayBuffer(1,{maxByteLength:2});return b.resizable===true&&b.maxByteLength===2&&typeof b.resize==='function'})()",
 'arraybuffer-transfer':"typeof ArrayBuffer.prototype.transfer==='function'&&typeof ArrayBuffer.prototype.transferToFixedLength==='function'",
 'set-methods':"['union','difference','intersection','symmetricDifference','isDisjointFrom','isSubsetOf','isSupersetOf'].every(k=>typeof Set.prototype[k]==='function')",
 'promise-with-resolvers':"typeof Promise.withResolvers==='function'",
 'regexp-v-flag':"(()=>{try{return new RegExp('a','v').unicodeSets===true}catch(_){return false}})()",
 'TypedArray':"typeof Uint8Array==='function'",
 'ArrayBuffer':"typeof ArrayBuffer==='function'",
 'SharedArrayBuffer':"typeof SharedArrayBuffer==='function'",
 'BigInt':"typeof BigInt==='function'",
 'DataView':"typeof DataView==='function'",
 'Symbol':"typeof Symbol==='function'",
 'Reflect.construct':"typeof Reflect.construct==='function'",
 'Int8Array':"typeof Int8Array==='function'",
 'globalThis':"typeof globalThis==='object'",
};
function readBounded(root,relative,expected){
 if(!/^(?:test|harness)\/[a-zA-Z0-9_./-]+$/.test(relative)||relative.split('/').includes('..'))throw Error('invalid pinned path');
 const target=path.join(root,relative),actual=fs.realpathSync(target);
 if(!actual.startsWith(root+path.sep)||actual!==target||!fs.statSync(actual).isFile())throw Error('invalid pinned file');
 if(fs.statSync(actual).size>256*1024)throw Error('test source exceeds bound');
 const b=fs.readFileSync(actual);
 if(expected&&sha(b)!==expected)throw Error('pinned test source hash mismatch');
 return b.toString('utf8');
}
const variantModes=(t)=>t.flags.includes('module')?['module']:t.flags.includes('onlyStrict')?['strict']:t.flags.includes('noStrict')?['sloppy']:['sloppy','strict'];
async function execute(root,index,variant,engineRoot){
 const {createEngine,moduleResolverHostEntry}=await import(pathToFileURL(path.join(engineRoot,'src/index.js')).href);
 const t=manifest.tests[index], started=performance.now();
 const result={path:t.path,group:t.group,variant,features:t.features,negative:t.negative??null,missingFeatures:[],status:'fail'};
 let e;
 const source=readBounded(root,t.path,t.sha256);
 let fixtureCount=0,fixtureBytes=0;const refusedFixtures=[];
 const resolver=moduleResolverHostEntry(url=>{
  let u;try{u=new URL(url)}catch{refusedFixtures.push(String(url).slice(0,256));return null}
  if(u.origin!=='https://test262.invalid'||u.hash||u.search){refusedFixtures.push(url);return null}
  let relative=u.pathname.slice(1);
  if(relative===t.path)return source;
  const declaredFixture=t.fixtures?.[relative];
  if(!relative.startsWith('test/language/module-code/')||(!/_FIXTURE\.(?:js|json)$/.test(relative)&&!declaredFixture)||++fixtureCount>128){refusedFixtures.push(url);return null}
  try{
   const body=readBounded(root,relative,declaredFixture);
   fixtureBytes+=Buffer.byteLength(body);
   if(fixtureBytes<=4*1024*1024)return body;
   refusedFixtures.push(url);return null;
  }catch{refusedFixtures.push(url);return null}
 });
 try{
  e=await createEngine({pool:false,host:resolver,maxGuestMemoryBytes:128*1024*1024});
  const includes=['sta.js','assert.js',...t.includes,...(t.flags.includes('async')?['doneprintHandle.js']:[])];
  // Host detach uses Stasis' actual structuredClone transfer, not a fake
  // detach, and verifies the original ArrayBuffer is genuinely detached.
  e.eval(`globalThis.__test262Print=[];globalThis.print=(...xs)=>__test262Print.push(xs.map(String).join(' '));
   globalThis.$262={detachArrayBuffer(buffer){structuredClone(buffer,{transfer:[buffer]});let detached=false;try{buffer.slice()}catch(e){detached=e instanceof TypeError}if(!detached)throw Error('Host did not detach ArrayBuffer');}};
   globalThis.__test262State={state:'pending'};`);
  // The compiler binding addendum needs cross-script global declaration
  // instantiation. Use the actual native global script entry, not eval()
  // reinterpreting a local function scope.
  if(selection==='lexical-v1')e.eval("$262.evalScript=(source)=>__stasisEvalClassic(String(source),'https://test262.invalid/harness/eval-script.js');");
  for(const include of new Set(includes)){
   const text=readBounded(root,'harness/'+include);
   try{e.eval(`__stasisEvalClassic(${JSON.stringify(text)},${JSON.stringify(base+'harness/'+include)});void 0`)}
   catch(err){result.status='harness-error';throw err}
  }
  for(const name of t.features){
   if(!featureExpressions[name])continue;
   let supported=false;
   try{supported=e.eval(featureExpressions[name])===true}catch{}
   if(!supported)result.missingFeatures.push(name);
  }
  const expected=t.negative?.type??'';
  const errorCapture=`function __test262Error(err){return {state:'threw',name:err?.constructor?.name??typeof err,expected:${JSON.stringify(expected)}!==''&&err!==null&&typeof err==='object'&&err.constructor===globalThis[${JSON.stringify(expected)}],message:String(err).slice(0,1000)};}`;
  e.eval(errorCapture);
  const url=base+t.path;
  if(variant==='module'){
   // Actual packaged module resolver/native importer; source and fixtures are
   // bounded to the pinned local corpus, never fetched over the network.
   e.eval(`import(${JSON.stringify(url)}).then(()=>{__test262State={state:'ok'}},err=>{__test262State=__test262Error(err)});void 0`);
  }else{
   const script=(variant==='strict'?'"use strict";\n':'')+source;
   e.eval(`try{__stasisEvalClassic(${JSON.stringify(script)},${JSON.stringify(url)});__test262State={state:'ok'}}catch(err){__test262State=__test262Error(err)};void 0`);
  }
  const read=()=>e.eval('({state:__test262State,prints:__test262Print})');
  let state=read();
  const isAsync=t.flags.includes('async')&&!t.negative;
  const finished=()=>state.state.state!=='pending'&&(!isAsync||state.state.state==='threw'||state.prints.some(s=>s.startsWith('Test262:AsyncTest')));
  for(let i=0;i<16&&!finished();i++){e.tick();state=read()}
  result.observed=state.state;
  const markers=state.prints.filter(s=>s.startsWith('Test262:AsyncTest'));
  result.asyncMarkers=markers;
  result.rejections=e.eval(`__stasisTakeUnhandledRejections().rejections.map(r=>({message:String(r.reason).slice(0,1000)}))`);
  result.fixtureCount=fixtureCount;
  result.fixtureBytes=fixtureBytes;
  result.refusedFixtures=refusedFixtures;
  const testBodyPassed=t.negative
   ? state.state.state==='threw'&&state.state.expected&&markers.length===0
   : state.state.state==='ok'&&(!isAsync||markers.length===1&&markers[0]==='Test262:AsyncTestComplete');
  result.testBodyOutcome=finished()?(testBodyPassed?'pass':'fail'):'unsettled';
  if(refusedFixtures.length){result.status='harness-error';result.reason='module fixture missing or outside pinned local resolver authority';}
  else if(!finished()){result.status='pending-timeout';result.reason='module evaluation or async $DONE did not finish';}
  else if(result.missingFeatures.length){result.status='fail';result.reason='required advertised feature is absent or nonfunctional';}
  else if(result.rejections.length){result.status='fail';result.reason='unhandled promise rejection';}
  else if(t.negative){
   if(state.state.state==='threw'&&state.state.expected&&markers.length===0)result.status='pass';
   else result.reason='negative test did not throw its exact expected guest constructor';
  }else if(state.state.state==='ok'&&(!isAsync||markers.length===1&&markers[0]==='Test262:AsyncTestComplete'))result.status='pass';
  else result.reason='unexpected exception or missing/failed/duplicate async completion';
 }catch(err){result.reason=String(err?.stack||err).slice(0,2000)}
 finally{e?.dispose(); result.ms=Math.round(performance.now()-started)}
 return result;
}
function checkCheckout(root){
 const r=spawnSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8',timeout:10000});
 if(r.status!==0||r.stdout.trim()!==manifest.upstreamCommit)throw Error('Wrong Test262 checkout; use pinned upstream commit');
 const d=spawnSync('git',['-C',root,'status','--porcelain','--untracked-files=all','--','harness','test'],{encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
 if(d.status!==0||d.stdout.trim())throw Error('Test262 source/harness trees must be pristine');
}
function isolated(root,index,variant,timeout,engineRoot){
 return new Promise(resolve=>{
  const t=manifest.tests[index];
  const child=spawn(process.execPath,['--max-old-space-size=256',fileURLToPath(import.meta.url),'--child',root,String(index),variant,engineRoot],{stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='',expired=false,overflow=false;
  const timer=setTimeout(()=>{expired=true;child.kill('SIGKILL')},timeout);
  for(const [pipe,isStdout] of [[child.stdout,true],[child.stderr,false]])pipe.on('data',b=>{if(isStdout)stdout+=b;else stderr+=b;if(stdout.length+stderr.length>256*1024){overflow=true;child.kill('SIGKILL')}});
  const fail=(status,reason)=>({path:t.path,group:t.group,variant,features:t.features,status,reason});
  child.on('error',e=>{clearTimeout(timer);resolve(fail('harness-error',String(e)))});
  child.on('close',(code,signal)=>{clearTimeout(timer);
   if(expired)return resolve(fail('process-timeout','hard process deadline exceeded'));
   if(overflow)return resolve(fail('harness-error','child output exceeded bound'));
   if(code!==0)return resolve(fail('harness-error','child exit '+code+' '+signal+' '+stderr.slice(0,1500)));
   try{const r=JSON.parse(stdout);if(r.path!==t.path||r.variant!==variant)throw Error('wrong variant result');resolve(r)}
   catch(e){resolve(fail('harness-error','invalid child result '+String(e)+' '+stderr.slice(0,1500)))}
  });
 });
}
if(process.argv[2]==='--child'){
 const [, , , dir,index,variant,engineRoot]=process.argv;
 const result=await execute(fs.realpathSync(dir),Number(index),variant,engineRoot);
 console.log(JSON.stringify(result));
}else{
 const args=process.argv.slice(2), dir=args.shift();
 if(!dir)throw Error('Usage: node bench/test262/run.mjs /path/to/test262 [--group <name>] [--jobs 1..6] [--out file] [--timeout 1000..30000] [--engine-root candidate-checkout] [--report-only]');
 const options={jobs:3,timeout:15000,out:'realworld-results/test262-milestone.json',reportOnly:false,engineRoot:repo};
 while(args.length){let k=args.shift();if(k==='--report-only'){options.reportOnly=true;continue}const v=args.shift();if(k==='--jobs'||k==='--timeout')options[k.slice(2)]=Number(v);else if(k==='--out'||k==='--group')options[k.slice(2)]=v;else if(k==='--engine-root')options.engineRoot=fs.realpathSync(v);else throw Error('Unknown option '+k)}
 if(!Number.isInteger(options.jobs)||options.jobs<1||options.jobs>6||!Number.isInteger(options.timeout)||options.timeout<1000||options.timeout>30000)throw Error('Invalid bounded runner options');
 const root=fs.realpathSync(dir);checkCheckout(root);
 const tasks=[],results=[];
 for(const [index,t] of manifest.tests.entries())if(!options.group||t.group===options.group){
  for(const variant of variantModes(t)){
   if(t.skip){results.push({path:t.path,group:t.group,variant,features:t.features,status:'skip',reason:t.skip});continue}
   tasks.push({index,variant})
  }
 }
 if(!tasks.length)throw Error('Empty selection');
 const started=performance.now();let cursor=0;
 async function worker(){while(cursor<tasks.length){const task=tasks[cursor++],r=await isolated(root,task.index,task.variant,options.timeout,options.engineRoot);results.push(r);console.error(r.status+' '+r.variant+' '+r.path+(r.reason?' ('+r.reason+')':''))}}
 await Promise.all(Array.from({length:options.jobs},worker));
 results.sort((a,b)=>a.path.localeCompare(b.path)||a.variant.localeCompare(b.variant));
 const count=Object.create(null),groups=Object.create(null);
 for(const r of results){count[r.status]=(count[r.status]||0)+1;const g=groups[r.group]??=Object.create(null);g[r.status]=(g[r.status]||0)+1}
 const report={upstreamCommit:manifest.upstreamCommit,selection,manifestSha256:sha(fs.readFileSync(manifestPath)),guestSha256:sha(fs.readFileSync(path.join(options.engineRoot,'assets/guest.wasm'))),guestBootstrapSha256:sha(fs.readFileSync(path.join(options.engineRoot,'assets/guest.js'))),node:process.version,options,ms:Math.round(performance.now()-started),selected:results.length,counts:count,groups,results};
 fs.mkdirSync(path.dirname(options.out),{recursive:true});fs.writeFileSync(options.out,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({selected:report.selected,counts:count,groups,ms:report.ms,out:options.out}));
 if(!options.reportOnly&&results.some(r=>r.status!=='pass'&&r.status!=='skip'))process.exitCode=1;
}
