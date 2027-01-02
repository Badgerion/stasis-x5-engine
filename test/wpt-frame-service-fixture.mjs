// Opt-in controlled integration fixture, NOT part of the official WPT denominator.
// Uses the real pinned testharness and test-only WPT CA; no system changes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import {windowServiceTests,Prerequisite} from '../bench/conformance/wpt-service.mjs';
const root=process.argv[2];
if(!root)throw Error('Usage: node test/wpt-frame-service-fixture.mjs /path/to/pinned/wpt');
const parent=`<!doctype html><script src="/resources/testharness.js"></script>
<iframe id="child" sandbox="allow-scripts" src="/child.html"></iframe>
<script>
async_test(t=>{
 const frame=document.getElementById('child');
 addEventListener('message',t.step_func(e=>{
  assert_equals(e.source,frame.contentWindow);
  assert_equals(e.origin,'null');
  assert_equals(e.data.origin,'null');
  assert_equals(e.data.count,1);
  assert_true(e.data.aliases);
  assert_true(e.data.restricted);
  assert_equals(e.data.value,'actual child resource');
  t.done();
 }));
 frame.addEventListener('load',()=>frame.contentWindow.postMessage('go','*'));
},'opaque captured child receives and returns a real message');
</script>`;
const child=`<!doctype html><p>child</p><script src="/child.js"></script>`;
const childScript=`let count=0;addEventListener('message',event=>{
 if(event.data==='go')parent.window.postMessage({origin:self.origin,count:++count,value:'actual child resource',aliases:parent.window===parent&&parent.self===parent&&parent.frames===parent,restricted:Object.isFrozen(parent)&&typeof parent.window.document==='undefined'},'*');
});`;
let requests=[];
const server=https.createServer({cert:fs.readFileSync(root+'/tools/certs/web-platform.test.pem'),key:fs.readFileSync(root+'/tools/certs/web-platform.test.key')},(req,res)=>{
 requests.push([req.headers.host,req.url]);
 const path=req.url;
 const served={
  '/fixture.https.html':['text/html',parent],
  '/policy.https.html':['text/html',parent.replace('/child.html','/denied.html')],
  '/cross.https.html':['text/html',parent.replace('sandbox="allow-scripts" src="/child.html"','src="https://www.web-platform.test:8443/child.html"').replaceAll("'null'","'https://www.web-platform.test:8443'").replace('opaque captured child','cross-origin captured child')],
  '/child.html':['text/html',child],
  '/denied.html':['text/html',child],
  '/child.js':['application/javascript',childScript],
  '/resources/testharness.js':['application/javascript',fs.readFileSync(root+'/resources/testharness.js')]
 }[path];
 if(!served){res.writeHead(404);res.end();return}
 if(path==='/denied.html')res.setHeader('X-Frame-Options','DENY');
 res.setHeader('Content-Type',served[0]);res.end(served[1]);
});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(8443,'127.0.0.1',resolve)});
try{
 const c={url:'fixture.https.html',source:'fixture.https.html',type:'testharness'};
 const outcome=await windowServiceTests(c,root,parent);
 assert.equal(outcome.report.status,0);
 assert.deepEqual(outcome.report.tests.map(t=>t.status),[0]);
 assert.equal(outcome.frameLifecycle.planned,1);
 assert.equal(outcome.frameLifecycle.loaded,1);
 assert.equal(outcome.frameLifecycle.parentLoadDispatched,true);
 assert.deepEqual(outcome.frameLifecycle.resolved,['https://web-platform.test:8443/child.html']);
 assert.equal(outcome.frameLifecycle.children[0].details.href,'https://web-platform.test:8443/child.html');
 assert.equal(outcome.frameLifecycle.children[0].details.origin,'null');
 assert.ok(requests.some(([host,path])=>host==='web-platform.test:8443'&&path==='/child.js'));
 console.log(JSON.stringify(outcome));
 const cross=await windowServiceTests({...c,url:'cross.https.html',source:'cross.https.html'},root,parent);
 assert.equal(cross.report.status,0);
 assert.deepEqual(cross.report.tests.map(t=>t.status),[0]);
 assert.equal(cross.frameLifecycle.loaded,1);
 assert.deepEqual(cross.frameLifecycle.resolved,['https://www.web-platform.test:8443/child.html']);
 assert.equal(cross.frameLifecycle.children[0].details.origin,'https://www.web-platform.test:8443');
 assert.ok(requests.some(([host,path])=>host==='www.web-platform.test:8443'&&path==='/child.js'));
 console.log(JSON.stringify(cross));
 await assert.rejects(windowServiceTests({...c,url:'policy.https.html',source:'policy.https.html'},root,parent),Prerequisite);
 assert.equal(requests.filter(([,path])=>path==='/child.js').length,2);
 console.log('Controlled local frame service PASS; embedding policy denied before child script capture.');
}finally{await new Promise(resolve=>server.close(resolve));}
