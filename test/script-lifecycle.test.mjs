import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,NetworkPolicy,moduleResolverHostEntry} from '../src/index.js';

test('parser classic cleanup drains chained microtasks with currentScript before the next script',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.loadNativeDocument('<!doctype html><script id="one" src="/a.js"></script><script id="two" src="/b.js"></script><script id="three" type="module"></script>');
  const entries=[
   {index:0,kind:'classic',src:'https://app.example/a.js',code:`globalThis.trace=['one:'+document.currentScript.id];Promise.resolve().then(()=>{trace.push('micro:'+document.currentScript.id);Promise.resolve().then(()=>trace.push('chain:'+document.currentScript.id));});const child=document.createElement('script');child.id='child';child.text="trace.push('inline:'+document.currentScript.id);Promise.resolve().then(()=>trace.push('nested micro:'+document.currentScript.id))";document.head.append(child);trace.push('outer:'+document.currentScript.id);setTimeout(()=>trace.push('timer:'+document.currentScript),0);`},
   {index:1,kind:'classic',src:'https://app.example/b.js',code:`trace.push('two:'+document.currentScript.id);Promise.resolve().then(()=>trace.push('two micro:'+document.currentScript.id));`},
   {index:2,kind:'module',code:`trace.push('module:'+document.currentScript);`},
  ];
  const r=e.runScripts(entries,'https://app.example/index.html');
  assert.deepEqual(r.map(s=>s.status),['ok','ok','ok']);
  assert.deepEqual(e.eval('trace'),['one:one','inline:child','outer:one','micro:one','nested micro:one','chain:one','two:two','two micro:two','module:null']);
  assert.equal(e.eval('document.currentScript'),null);
  const snap=e.snapshotFull();e.dispose();
  const restored=await restoreEngine(snap,{pool:false});
  try{restored.tick();assert.deepEqual(restored.eval('trace.slice(-2)'),['module:null','timer:null']);assert.equal(restored.eval('document.currentScript'),null);}
  finally{restored.dispose()}
 }finally{e.dispose()}
});

test('external classic task retains its script for cleanup but not later timer callbacks',async()=>{
 const host=moduleResolverHostEntry(url=>url==='https://app.example/dynamic.js'?`trace.push(document.currentScript.id);Promise.resolve().then(()=>trace.push(document.currentScript.id));setTimeout(()=>trace.push(document.currentScript),0);`:null);
 const e=await createEngine({pool:false,host});
 try{
  e.configureNetwork(new NetworkPolicy('https://app.example/index.html','classic-task'));
  e.eval(`globalThis.trace=[];const s=document.createElement('script');s.id='external';s.src='/dynamic.js';s.onload=()=>trace.push(document.currentScript);document.head.appendChild(s);`);
  e.tick();assert.deepEqual(e.eval('trace'),['external','external',null]);
  const snap=e.snapshotFull();e.dispose();
  const restored=await restoreEngine(snap,{pool:false,host});try{restored.tick();assert.deepEqual(restored.eval('trace'),['external','external',null,null]);}
  finally{restored.dispose()}
 }finally{e.dispose()}
});

test('microtask allowance remains shared and recoverable at a script checkpoint',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.loadNativeDocument('<script id="loop"></script>');
  assert.throws(()=>e.runScripts([{index:0,kind:'classic',code:'globalThis.spinOn=true;globalThis.jobs=0;function spin(){jobs++;if(spinOn)Promise.resolve().then(spin)};spin()'}],'https://app.example/'),/microtask checkpoint limit/);
  assert.deepEqual(e.eval('spinOn=false;[document.currentScript,jobs>=25000]'),[null,true]);
  assert.equal(e.poisoned,false);
 }finally{e.dispose()}
});

test('legacy navigationStart measures from the actual injected navigation origin; unavailable phases stay unavailable',async()=>{
 let now=1000;
 const e=await createEngine({clock:()=>now,pool:false});
 try{
  e.loadNativeDocument('<p>timing</p>');
  now=1040;
  assert.deepEqual(e.eval(`(()=>{performance.mark('beforeRender');return [performance.measure('hydration','navigationStart','beforeRender').duration,performance.timing.navigationStart,performance.timing.responseEnd,performance.getEntriesByName('navigationStart').length]})()`),[40,1000,0,0]);
  assert.throws(()=>e.eval("performance.mark('navigationStart')"),/SyntaxError/);
  assert.throws(()=>e.eval("performance.measure('m','responseEnd')"),/InvalidAccessError/);
  assert.throws(()=>e.eval("performance.measure('m','missing')"),/SyntaxError/);
  const snap=e.snapshotFull();e.dispose();now=1080;
  const restored=await restoreEngine(snap,{pool:false,clock:()=>now});
  try{assert.deepEqual(restored.eval("[performance.measure('sinceNavigation','navigationStart').duration,performance.timing.navigationStart]"),[80,1000]);}
  finally{restored.dispose()}
 }finally{e.dispose()}
});

test('live attribute nodes and NamedNodeMap survive mutation, removal, and cold restoration',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.loadNativeDocument('<html lang="en" data-theme="dark"><body><div id="one"></div></body></html>');
  assert.deepEqual(e.eval(`(()=>{
   const h=document.documentElement;globalThis.attrs=h.attributes;globalThis.lang=h.getAttributeNode('lang');
   const before=[attrs instanceof NamedNodeMap,lang instanceof Attr,attrs[0]===lang,attrs.lang===lang,lang.ownerElement===h,lang.ownerDocument===document];
   lang.value='fr';const retained=attrs[0]===lang&&h.getAttribute('lang')==='fr';
   const attr=document.createAttribute('data-new');attr.value='yes';h.setAttributeNode(attr);
   return [before,retained,attrs.length,attrs.getNamedItem('data-new')===attr]
  })()`),[[true,true,true,true,true,true],true,3,true]);
  const snap=e.snapshotFull();e.dispose();
  const r=await restoreEngine(snap,{pool:false});
  try{
   assert.deepEqual(r.eval(`(()=>{const h=document.documentElement;let removed=[];while(attrs.length)removed.push(h.removeAttributeNode(attrs[0]).name);return [attrs===h.attributes,removed,lang.value,lang.ownerElement,attrs.length]})()`),[true,['lang','data-theme','data-new'],'fr',null,0]);
   assert.deepEqual(r.eval(`(()=>{const h=document.documentElement;h.setAttribute('lang','de');let a=h.getAttributeNode('lang');let err;try{document.querySelector('#one').setAttributeNode(a)}catch(e){err=e.name}return [a!==lang,a.value,err]})()`),[true,'de','InUseAttributeError']);
   assert.deepEqual(r.eval(`(()=>{const h=document.documentElement,a=h.getAttributeNode('lang'),inert=document.implementation.createHTMLDocument();inert.adoptNode(a);let err;try{inert.body.appendChild(a)}catch(e){err=e.name}return [a.ownerDocument===inert,a.ownerElement,h.hasAttribute('lang'),a.value,err]})()`),[true,null,false,'de','HierarchyRequestError']);
  }finally{r.dispose()}
 }finally{e.dispose()}
});
