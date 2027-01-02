import test from 'node:test';
import assert from 'node:assert/strict';
import {inventory,classification,summarize} from '../bench/conformance/wpt-inventory.mjs';
const manifest={version:9,items:{testharness:{dom:{'case.any.js':['abc',[null,{}],['dom/case.any.worker.html',{}]]}},reftest:{css:{'layout.html':['abc',[null,[['css/ref.html','==']],{}]]}},support:{resources:{'testharness.js':['abc']}}}};
test('official nested manifest keeps generated URLs, type and support outside denominator',()=>{
 const inv=inventory(manifest);assert.equal(inv.cases.length,3);assert.equal(inv.support.files,1);
 assert.ok(inv.cases.some(c=>c.url==='dom/case.any.worker.html'));
 assert.ok(inv.cases.some(c=>c.type==='reftest'));
 const report=summarize(inv.cases,[{id:inv.cases[0].id,status:'timeout'}]);
 assert.deepEqual(report.counts,{total:3,pass:0,fail:0,timeout:1,unsupported:0,error:0,unrun:2});
 assert.throws(()=>summarize(inv.cases,[{id:'unknown',status:'pass'}]));
 assert.throws(()=>summarize(inv.cases,[{id:inv.cases[0].id,status:'pass'},{id:inv.cases[0].id,status:'pass'}]));
});
test('explicit unsupported dependencies and generated worker classification',()=>{
 const c={type:'testharness',source:'dom/ref.any.js',url:'dom/ref.any.worker.html'};
 assert.equal(classification(c,'test(()=>{}, "x")').mode,'worker');
 assert.match(classification(c,'// META: script=/resources/x.js').reason,/META/);
 assert.match(classification({...c,url:c.url+'?x'},'').reason,/variant/);
 assert.match(classification({...c,type:'reftest'},'').reason,/reftest/);
 assert.match(classification({type:'testharness',source:'x.html',url:'x.html'},'<script src="/resources/testharness.js"></script><script src="unknown.js"></script>').reason,/script loading/);
});
test('fingerprints include names/content and are independent of entry order',async()=>{
 const {fingerprint}=await import('../bench/conformance/wpt-inventory.mjs');
 const root=new URL('../',import.meta.url).pathname;
 const a=fingerprint(root,['package.json','package-lock.json']);
 assert.equal(a,fingerprint(root,['package-lock.json','package.json']));
 assert.notEqual(a,fingerprint(root,['package.json']));
 assert.match(a,/^[a-f0-9]{64}$/);
});
test('inert requirement link does not block document assertions; resource loading does',()=>{
 const c={type:'testharness',source:'x.html',url:'x.html'};
 const source='<link rel="help" href="https://example.invalid/spec"><script src="/resources/testharness.js"></script><script>test(()=>{}, "x")</script>';
 assert.equal(classification(c,source).mode,'html');
 assert.match(classification(c,source.replace('rel="help"','rel="stylesheet"')).reason,/subresource/);
 assert.match(classification(c,source.replace('test(()=>{}, "x")','fetch("/fixture")')).reason,/network/);
});
