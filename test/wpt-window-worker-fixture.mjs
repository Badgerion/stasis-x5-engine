// Controlled fixture using original pinned testharness, not official WPT cases.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import {windowServiceTests,Prerequisite} from '../bench/conformance/wpt-service.mjs';
const root=process.argv[2];
if(!root)throw Error('Usage: node test/wpt-window-worker-fixture.mjs /path/to/pinned/wpt');
const parent=`<!doctype html><script src="/resources/testharness.js"></script>
<script src="/pages/parent.js"></script>`;
const parentJS=`async_test(t=>{
 const a=new Worker('left/entry.js'), b=new Worker('right/entry.js');
 const values=[];
 for(const w of [a,b])w.onmessage=t.step_func(e=>{
  values.push(e.data);if(values.length===2){assert_array_equals(values.sort(),['left','right']);t.done();}
 });
},'entry-relative shared classic dependency');`;
const script="importScripts('/common.js'); postMessage(value);";
const content=new Map([
 ['/fixture.html',['text/html',parent]],
 ['/pages/parent.js',['application/javascript',parentJS]],
 ['/left/entry.js',['application/javascript',script]],
 ['/right/entry.js',['application/javascript',script]],
 ['/common.js',['application/javascript',"importScripts('relative.js');"]],
 ['/left/relative.js',['application/javascript',"var value='left';"]],
 ['/right/relative.js',['application/javascript',"var value='right';"]],
 ['/dynamic.html',['text/html',parent.replace('/pages/parent.js','/dynamic.js')]],
 ['/dynamic.js',['application/javascript',"const x='left/entry.js'; new Worker(x);"]],
 ['/cross.html',['text/html',parent.replace('/pages/parent.js','/cross.js')]],
 ['/cross.js',['application/javascript',"new Worker('http://www.web-platform.test:8000/outside.js');"]],
 ['/policy.html',['text/html',parent.replace('/pages/parent.js','/policy.js')]],
 ['/policy.js',['application/javascript',"new Worker('/denied.js');"]],
 ['/denied.js',['application/javascript',"postMessage('not executed');"]],
 ['/resources/testharness.js',['application/javascript',fs.readFileSync(root+'/resources/testharness.js')]]
]);
let requests=[];
const server=http.createServer((req,res)=>{
 requests.push([req.headers.host,req.url]);
 const item=content.get(req.url);if(!item){res.writeHead(404);res.end();return;}
 if(req.url==='/denied.js')res.setHeader('Cross-Origin-Resource-Policy','same-site');
 res.setHeader('Content-Type',item[0]);res.end(item[1]);
});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(8000,'127.0.0.1',resolve);});
try{
 const c=source=>({url:source,source,type:'testharness'});
 const outcome=await windowServiceTests(c('fixture.html'),root,parent);
 assert.equal(outcome.report.status,0);
 assert.deepEqual(outcome.report.tests.map(t=>t.status),[0]);
 assert.equal(outcome.workerGraph.entries.length,2);
 for(const dir of ['left','right']){
  const graph=outcome.workerGraph.graphs.find(g=>g.entry.endsWith('/'+dir+'/entry.js'));
  assert.deepEqual(graph.resources.map(u=>new URL(u).pathname),['/'+dir+'/entry.js','/common.js','/'+dir+'/relative.js']);
 }
 assert.equal(requests.filter(x=>x[1]==='/common.js').length,1);
 assert.ok(!requests.some(x=>x[1]==='/pages/left/entry.js'));
 const before=requests.length;
 await assert.rejects(windowServiceTests(c('dynamic.html'),root,content.get('/dynamic.html')[1]),Prerequisite);
 await assert.rejects(windowServiceTests(c('cross.html'),root,content.get('/cross.html')[1]),Prerequisite);
 await assert.rejects(windowServiceTests(c('policy.html'),root,content.get('/policy.html')[1]),Prerequisite);
 assert.ok(!requests.slice(before).some(x=>x[1]==='/left/entry.js'||x[1]==='/outside.js'));
 assert.equal(requests.filter(x=>x[1]==='/denied.js').length,1);
 console.log(JSON.stringify(outcome));
 console.log('Controlled worker fixture PASS; dynamic and cross-origin launch refused before resource request, policy-bearing source refused.');
}finally{await new Promise(resolve=>server.close(resolve));}
