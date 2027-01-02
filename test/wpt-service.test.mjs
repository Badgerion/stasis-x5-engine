import test from 'node:test';
import assert from 'node:assert/strict';
import {serviceURL,serviceDocumentURL,serviceClassification,requestService,workerImportReferences,windowWorkerReferences,staticFramePlan,Prerequisite} from '../bench/conformance/wpt-service.mjs';
test('WPT service transport accepts only named test domains and fixed HTTP(S) ports',async()=>{
 assert.equal(serviceURL('https://www1.not-web-platform.test:8443/a?b=1#x').href,'https://www1.not-web-platform.test:8443/a?b=1');
 for(const url of ['http://127.0.0.1:8000/','https://web-platform.test.evil.example:8443/','http://web-platform.test:80/','https://user@web-platform.test:8443/','file:///etc/passwd','http://web-platform.test:8443/']){
  assert.throws(()=>serviceURL(url),Prerequisite,url);
 }
 assert.throws(()=>requestService('http://web-platform.test:8000/',{headers:[['Host','other']]}),Prerequisite);
});
test('service admits window and classic dedicated-worker wrappers but not other realms or HTTP/2',()=>{
 const c=(source,url=source,type='testharness')=>({source,url,type});
 assert.equal(serviceClassification(c('fetch/a.sub.any.js','fetch/a.sub.any.html?x=y')).mode,'service-window');
 assert.equal(serviceDocumentURL(c('fetch/a.https.any.js','fetch/a.https.any.html')),'https://web-platform.test:8443/fetch/a.https.any.html');
 assert.equal(serviceClassification(c('a.any.js','a.any.worker.html?variant')).mode,'service-worker');
 assert.equal(serviceClassification(c('a.worker.js','a.worker.html')).mode,'service-worker');
 for(const x of [c('a.any.js','a.any.worker-module.html'),c('a.any.js','a.any.sharedworker.html'),c('a.h2.any.js','a.h2.any.html'),c('a.html','a.html?pipe=header(foo,bar)'),c('a.html','a.html','reftest')])assert.ok(serviceClassification(x).reason);
});

test('merger refuses reports with mixed adapter profiles even if fingerprints match',async()=>{
 const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {spawnSync}=await import('node:child_process');
 const d=mkdtempSync(join(tmpdir(),'stasis-wpt-profile-'));
 try{
  const f='a'.repeat(64),inv={upstream:'p',manifestSha256:'m',cases:[{id:'1',source:'x',type:'testharness'}]};
  const common={upstream:'p',manifestSha256:'m',runtimeFingerprint:f,runnerFingerprint:f,guestSha256:f,guestBootstrapSha256:f,node:process.version,platform:process.platform,arch:process.arch,manifestVersion:9,counts:{total:1},results:[]};
  for(const [n,v] of [['inv',inv],['a',{...common,profile:'bounded-source-v1'}],['b',{...common,profile:'local-wpt-service-v1'}]])writeFileSync(join(d,n),JSON.stringify(v));
  const p=spawnSync(process.execPath,['bench/conformance/wpt-merge.mjs',join(d,'inv'),join(d,'out'),join(d,'a'),join(d,'b')],{encoding:'utf8'});
  assert.notEqual(p.status,0);assert.match(p.stderr,/Mixed runtime\/report identity: profile/);
  writeFileSync(join(d,'a'),JSON.stringify({...common,profile:'local-wpt-service-v4',harnessOutput:'default'}));
  writeFileSync(join(d,'b'),JSON.stringify({...common,profile:'local-wpt-service-v4-headless-output-v1',harnessOutput:'off'}));
  const mixed=spawnSync(process.execPath,['bench/conformance/wpt-merge.mjs',join(d,'inv'),join(d,'out'),join(d,'a'),join(d,'b')],{encoding:'utf8'});
  assert.notEqual(mixed.status,0);assert.match(mixed.stderr,/Mixed runtime\/report identity: profile/);
  writeFileSync(join(d,'a'),JSON.stringify({...common,profile:'local-wpt-service-v4-headless-output-v1'}));
  const missing=spawnSync(process.execPath,['bench/conformance/wpt-merge.mjs',join(d,'inv'),join(d,'out'),join(d,'a')],{encoding:'utf8'});
  assert.notEqual(missing.status,0);assert.match(missing.stderr,/Invalid harness output\/profile identity/);
  writeFileSync(join(d,'a'),JSON.stringify({...common,profile:'local-wpt-service-v4-headless-output-v1',harnessOutput:'off'}));
  const valid=spawnSync(process.execPath,['bench/conformance/wpt-merge.mjs',join(d,'inv'),join(d,'out'),join(d,'a')],{encoding:'utf8'});
  assert.equal(valid.status,0,valid.stderr);assert.equal(JSON.parse((await import('node:fs')).readFileSync(join(d,'out'),'utf8')).harnessOutput,'off');
 }finally{rmSync(d,{recursive:true,force:true})}
});

test('worker graph admits only bounded literal import references',()=>{
 assert.deepEqual(workerImportReferences(`importScripts("/resources/testharness.js"); importScripts("./a.js", 'b.js');`),['/resources/testharness.js','./a.js','b.js']);
 assert.deepEqual(workerImportReferences('test(() => {}, "actual test");'),[]);
 for(const code of ['importScripts(name)','importScripts("a.js" + "b.js")','const f=importScripts; f("a.js")','importScripts("a\\u002ejs")'])
  assert.throws(()=>workerImportReferences(code),Prerequisite,code);
});

test('static frame plans admit only HTTPS cross-origin or opaque frames without new authority',()=>{
 const base='https://web-platform.test:8443/test.html';
 assert.deepEqual(staticFramePlan('<iframe sandbox="allow-scripts" src="child.html"></iframe><iframe src="https://www.web-platform.test:8443/frame.html"></iframe><iframe sandbox srcdoc="&lt;p&gt;hello&lt;/p&gt;"></iframe>',base),
 [{inline:false,url:'https://web-platform.test:8443/child.html'},{inline:false,url:'https://www.web-platform.test:8443/frame.html'},{inline:true,html:'<p>hello</p>'}]);
 for(const html of ['<iframe src="child.html"></iframe>','<iframe srcdoc="x"></iframe>','<iframe sandbox="allow-scripts allow-same-origin" srcdoc="x"></iframe>','<iframe src="https://outside.example/"></iframe>','<iframe sandbox src="http://web-platform.test:8000/a"></iframe>','<iframe sandbox src="child.html?pipe=header(X,yes)"></iframe>','<iframe sandbox="allow-popups" src="child.html"></iframe>','<base href="https://web-platform.test:8443/"><iframe sandbox src="child.html"></iframe>'])
  assert.throws(()=>staticFramePlan(html,base),Prerequisite,html);
});

 test('window worker capture accepts explicit classic launches but refuses dynamic references',()=>{
 assert.deepEqual(windowWorkerReferences(`/* new Worker(ignored) */ const x=new Worker("a.js"); const y=new Worker('b.js');`),['a.js','b.js']);
 assert.deepEqual(windowWorkerReferences('const description="new Worker(ignored)";'),[]);
 for(const code of ['new Worker(name)','new Worker("a.js", {type:"module"})','new window.Worker("a.js")','const W=Worker;new W("a.js")','new self["Worker"]("a.js")','new Worker("a\\u002ejs")','new Worker(`a.js`)'])assert.throws(()=>windowWorkerReferences(code),Prerequisite,code);
 assert.deepEqual(workerImportReferences('/* importScripts(variable) */ importScripts("a.js", "b.js")'),['a.js','b.js']);
 });

test('output comparison preserves failures, compares only equal case identities, and keeps call records separate',async()=>{
 const {compareOutputModes}=await import('../bench/conformance/wpt-output-comparison.mjs');
 const f='a'.repeat(64),identity={upstream:'p',manifestSha256:'m',manifestVersion:9,runtimeFingerprint:f,runnerFingerprint:f,guestSha256:f,guestBootstrapSha256:f,node:process.version,platform:process.platform,arch:process.arch,counts:{total:10}};
 const test={name:'intentional failure',status:1,message:'failed'};
 const full={...identity,profile:'local-wpt-service-v4',harnessOutput:'default',results:[{id:'one',status:'fail',report:{status:0,tests:[test],harnessAssertRecordCount:50}},{id:'two',status:'timeout'}]};
 const off={...identity,profile:'local-wpt-service-v4-headless-output-v1',harnessOutput:'off',results:[{id:'one',status:'fail',report:{status:0,tests:[test],harnessAssertRecordCount:0}},{id:'two',status:'pass',report:{status:0,tests:[{name:'done',status:0}]}}]};
 const report=compareOutputModes(full,off);
 assert.equal(report.manifestCaseTotal,10);assert.equal(report.comparedCases,2);assert.equal(report.identicalCaseAndNamedVerdicts,1);assert.equal(report.identicalCaseAndNamedStatuses,1);
 assert.equal(report.changes[0].id,'two');assert.deepEqual(report.recordCounts,{comparableRecordCases:1,default:50,headless:0});
 assert.throws(()=>compareOutputModes(full,{...off,results:off.results.slice(0,1)}),/case IDs differ/);
 assert.throws(()=>compareOutputModes(full,{...off,runtimeFingerprint:'b'.repeat(64)}),/identity mismatch/);
 assert.throws(()=>compareOutputModes(full,full),/paired explicit/);
});
