import test from 'node:test';import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';
test('MutationObserver infers attribute/character-data flags; document lang/visibility survive restore',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.eval(`globalThis.records=[];globalThis.visibility=[];
    document.addEventListener('visibilitychange',()=>visibility.push(document.visibilityState));
    globalThis.obs=new MutationObserver(xs=>records.push(...xs.map(x=>[x.type,x.attributeName,x.oldValue])));
    obs.observe(document.documentElement,{attributeFilter:['lang'],attributeOldValue:true});
    document.documentElement.lang='en-GB';document.documentElement.setAttribute('class','not observed');
    globalThis.text=document.createTextNode('before');document.body.appendChild(text);
    globalThis.textObs=new MutationObserver(xs=>records.push(...xs.map(x=>[x.type,x.attributeName,x.oldValue])));
    textObs.observe(text,{characterDataOldValue:true});text.data='after';
    __stasisSetDocumentVisibility('hidden');`);
  assert.deepEqual(e.eval('[document.documentElement.lang,document.hidden,visibility]'),['en-GB',true,['hidden']]);
  assert.deepEqual(e.eval('records'),[['attributes','lang',null],['characterData',null,'before']]);
  assert.equal(e.eval("try{obs.observe(document.body,{attributes:false,attributeFilter:['id']})}catch(e){e.name}"),"TypeError");
  const bytes=e.snapshotFull();e.dispose();const r=await restoreEngine(bytes,{pool:false});try{
   assert.deepEqual(r.eval("[document.documentElement.lang,document.visibilityState,visibility]"),['en-GB','hidden',['hidden']]);
   r.eval("document.documentElement.lang='en-US';__stasisSetDocumentVisibility('visible')");
   assert.deepEqual(r.eval("[records.at(-1),visibility]"),[['attributes','lang','en-GB'],['hidden','visible']]);
  }finally{r.dispose()}
 }finally{e.dispose()}
});
