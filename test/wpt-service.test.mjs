import test from 'node:test';
import assert from 'node:assert/strict';
import {serviceURL,serviceDocumentURL,serviceClassification,requestService,workerImportReferences,Prerequisite} from '../bench/conformance/wpt-service.mjs';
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
 }finally{rmSync(d,{recursive:true,force:true})}
});

test('worker graph admits only bounded literal import references',()=>{
 assert.deepEqual(workerImportReferences(`importScripts("/resources/testharness.js"); importScripts("./a.js", 'b.js');`),['/resources/testharness.js','./a.js','b.js']);
 assert.deepEqual(workerImportReferences('test(() => {}, "actual test");'),[]);
 for(const code of ['importScripts(name)','importScripts("a.js" + "b.js")','const f=importScripts; f("a.js")','importScripts("a\\u002ejs")'])
  assert.throws(()=>workerImportReferences(code),Prerequisite,code);
});
