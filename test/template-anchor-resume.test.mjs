import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';

test('HTML bogus comments preserve real fragment anchors and sibling order across restore',async()=>{
 const e=await createEngine({pool:false});
 try{
  const got=e.eval(`globalThis.template=document.createElement('template');
  template.innerHTML='<!> <input class="field"/> <div><button><!></button> <?task></div>';
  globalThis.fragment=document.importNode(template.content,true);
  Array.from(fragment.childNodes).map(n=>[n.nodeType,n.nodeName,n.nodeType===8?n.data:null])`);
  assert.deepEqual(got,[[8,'#comment',''],[3,'#text',null],[1,'INPUT',null],[3,'#text',null],[1,'DIV',null]]);
  assert.deepEqual(e.eval("Array.from(fragment.lastChild.childNodes).map(n=>[n.nodeType,n.nodeName,n.nodeType===8?n.data:null])"),[[1,'BUTTON',null],[3,'#text',null],[8,'#comment','?task']]);
  assert.equal(e.eval("fragment.lastChild.firstChild.firstChild.nodeType"),8);
  assert.deepEqual(e.eval("[fragment.firstChild.nodeValue,fragment.lastChild.nodeValue,fragment.lastChild.lastChild.nodeValue]"),['',null,'?task']);
  e.eval("fragment.firstChild.nodeValue='anchor';fragment.firstChild.nodeValue=null");assert.equal(e.eval('fragment.firstChild.data'),'');
  const bytes=e.snapshotFull();e.dispose();const r=await restoreEngine(bytes,{pool:false});
  try{
   assert.equal(r.eval("fragment.firstChild.nextSibling.nextSibling.className"),'field');
   r.eval("document.body.appendChild(fragment)");
   assert.equal(r.eval("document.querySelector('button').firstChild.nodeType"),8);
  }finally{r.dispose()}
 }finally{e.dispose()}
});

test('virtual document focus reports explicit embedder state and restores listeners',async()=>{
 const e=await createEngine({pool:false});
 try{
  assert.equal(e.eval('document.hasFocus()'),true);
  e.eval("globalThis.focusChanges=[];window.addEventListener('blur',()=>focusChanges.push(document.hasFocus()));window.addEventListener('focus',()=>focusChanges.push(document.hasFocus()));__stasisSetDocumentFocus(false)");
  assert.deepEqual(e.eval('[document.hasFocus(),focusChanges]'),[false,[false]]);
  const snap=e.snapshotFull();e.dispose();const r=await restoreEngine(snap,{pool:false});
  try{
   assert.equal(r.eval('document.hasFocus()'),false);
   assert.deepEqual(r.eval("__stasisSetDocumentFocus(true);[document.hasFocus(),focusChanges]"),[true,[false,true]]);
  }finally{r.dispose()}
 }finally{e.dispose()}
});

test('native CSS clamp uses minimum when split-pane bounds invert, without WASM panic',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.loadNativeDocument('<style>body{margin:0}#a{width:clamp(160px,30px,80px);height:20px}</style><div id=a></div>',{viewport:{width:500,height:300}});
  assert.equal(e.eval("document.getElementById('a').getBoundingClientRect().width"),160);
  e.eval("document.getElementById('a').style.width='clamp(10px,30px,80px)'");
  assert.equal(e.eval("document.getElementById('a').getBoundingClientRect().width"),30);
 }finally{e.dispose()}
});
