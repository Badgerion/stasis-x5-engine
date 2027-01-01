import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,moduleResolverHostEntry} from '../src/index.js';

test('foreign namespace attribute names cannot choose script, base URI, stylesheet or iframe authority',async()=>{
  const url='https://app.example/root/page.html',requested=[];
  const host=moduleResolverHostEntry(u=>{requested.push(u);return u==='https://app.example/root/ok.js'?'globalThis.executed=(globalThis.executed||0)+1':null;});
  const e=await createEngine({pool:false,host});let r;
  try{
    e.loadNativeDocument('<!doctype html><html><head></head><body></body></html>');
    e.runScripts([],url);
    e.eval(`
      globalThis.executed=0;
      globalThis.msgs=[];addEventListener('message',e=>msgs.push(e.data));
      const foreign='urn:not-html';
      const base=document.createElement('base');base.setAttributeNS(foreign,'href','https://bad.example/');
      document.head.append(base);
      const badScript=document.createElement('script');badScript.setAttributeNS(foreign,'src','bad.js');document.head.append(badScript);
      const link=document.createElement('link');link.setAttributeNS(foreign,'href','bad.css');link.setAttribute('rel','stylesheet');document.head.append(link);
      const ok=document.createElement('script');ok.setAttributeNS(foreign,'src','wrong.js');
      ok.src='ok.js';document.head.append(ok);
      const badFrame=document.createElement('iframe');badFrame.setAttributeNS(foreign,'sandbox','allow-scripts');
      badFrame.srcdoc='<script>parent.postMessage("bad-frame","*")</script>';document.body.append(badFrame);
      const inert=document.createElement('iframe');inert.setAttributeNS(foreign,'sandbox','allow-scripts');
      inert.setAttributeNS(null,'sandbox','');inert.srcdoc='<script>parent.postMessage("inert-frame","*")</script>';document.body.append(inert);
      globalThis.badFrame=badFrame;
      globalThis.inert=inert;
      const valid=document.createElement('iframe');valid.setAttributeNS(foreign,'srcdoc','<script>parent.postMessage("spoof-srcdoc","*")</script>');
      valid.setAttributeNS(null,'sandbox','allow-scripts');valid.srcdoc='<script>parent.postMessage("valid-frame","*")</script>';
      document.body.append(valid);
      globalThis.valid=valid;
    `);
    assert.equal(e.eval('document.baseURI'),url);
    assert.equal(e.eval('badFrame.contentWindow'),null);
    for(let i=0;i<8;i++)e.tick();
    assert.deepEqual(requested,['https://app.example/root/ok.js']);
    assert.equal(e.eval('executed'),1);
    assert.deepEqual(e.eval('msgs'),['valid-frame']);
    const snapshot=e.snapshotFull();e.dispose();r=await restoreEngine(snapshot,{pool:false,host});
    assert.equal(r.eval('badFrame.contentWindow'),null);
    r.eval(`valid.setAttributeNS('urn:not-html','srcdoc','<script>parent.postMessage("second-spoof","*")</script>')`);
    for(let i=0;i<6;i++)r.tick();
    assert.deepEqual(r.eval('msgs'),['valid-frame']);
    assert.deepEqual(requested,['https://app.example/root/ok.js']);
  }finally{if(r)r.dispose();else e.dispose();}
});
