import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine} from '../src/index.js';

const ids=(e,x,y)=>e.eval(`document.elementsFromPoint(${x},${y}).map(el=>el.id||el.localName)`);
const pick=(e,x,y)=>e.eval(`document.elementFromPoint(${x},${y})?.id||null`);
test('native hit-tests use stacking contexts, stable order, pointer-events and visibility',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.loadNativeDocument(`<!doctype html><style>
  body{margin:0}
  .box{position:absolute;left:10px;top:10px;width:100px;height:100px}
  #low{z-index:1}
  #nested{position:absolute;left:0;top:0;width:100px;height:100px;z-index:999}
  #high{z-index:2}
  #later{z-index:2}
  #hidden{visibility:hidden;z-index:10}
  #visible{visibility:visible;position:absolute;left:0;top:0;width:10px;height:10px}
  #none{display:none;z-index:30}
  #transparent{opacity:0;z-index:20;left:150px}
  #pointer{pointer-events:none;z-index:50;left:150px}
  #override{pointer-events:auto;position:absolute;left:0;top:0;width:20px;height:20px}
  #inherited{position:absolute;left:40px;top:40px;width:20px;height:20px}
  </style><div id="low" class="box"><div id="nested"></div></div>
  <div id="high" class="box"></div><div id="later" class="box"></div>
  <div id="hidden" class="box"><div id="visible"></div></div>
  <div id="none" class="box"></div>
  <div id="transparent" class="box"></div><div id="pointer" class="box"><div id="override"></div><div id="inherited"></div></div>`,
  {viewport:{width:320,height:240}});
  assert.deepEqual(ids(e,45,45).slice(0,4),['later','high','nested','low']);
  assert.equal(pick(e,14,14),'visible','visibility may be restored by a child');
  assert.equal(pick(e,154,14),'override','explicit pointer-events:auto overrides inherited none');
  assert.equal(pick(e,195,55),'transparent','pointer-events:none is inherited; opacity zero still receives hits');
  assert.ok(!ids(e,195,55).includes('inherited'));
  assert.ok(!ids(e,195,55).includes('pointer'));
  e.eval("document.getElementById('later').style.pointerEvents='none'");
  assert.equal(pick(e,45,45),'high','dirty native relayout is observed');
  assert.equal(pick(e,-1,4),null);
  assert.deepEqual(ids(e,320,4),[]);
  assert.deepEqual(e.eval("document.elementsFromPoint(NaN,10)"),[]);
  assert.equal(e.eval("document.implementation.createHTMLDocument('inert').elementFromPoint(10,10)"),null);
 }finally{e.dispose();}
});

test('native hit-test scroll offsets, axis clipping, child overflow, transforms and fixed elements',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.loadNativeDocument(`<!doctype html><style>
   body{margin:0;height:650px}
   #sc{position:absolute;left:20px;top:20px;width:90px;height:65px;overflow:auto;border-left-style:solid;border-left-width:4px;border-top-style:solid;border-top-width:4px;border-right-style:solid;border-right-width:4px;border-bottom-style:solid;border-bottom-width:4px;z-index:2}
   #wide{position:relative;width:190px;height:180px}
   #mark{position:absolute;left:35px;top:50px;width:130px;height:25px}
   #under{position:absolute;left:0;top:0;width:250px;height:200px;z-index:1}
   #visibleOverflow{position:absolute;left:135px;top:120px;width:35px;height:25px;overflow:visible;z-index:5}
   #outside{position:absolute;left:40px;top:5px;width:30px;height:15px}
   #rot{position:absolute;left:240px;top:80px;width:40px;height:40px;transform:rotate(45deg);z-index:9}
   #fix{position:fixed;left:250px;top:8px;width:25px;height:20px;z-index:12}
   #clipx{position:absolute;left:30px;top:175px;width:40px;height:20px;overflow-x:clip;overflow-y:visible;z-index:8}
   #vertical{position:absolute;left:5px;top:25px;width:20px;height:20px}
   #horizontal{position:absolute;left:50px;top:0;width:20px;height:20px}
  </style><div id="under"></div><div id="sc"><div id="wide"><div id="mark"></div></div><div id="fix"></div></div><div id="visibleOverflow"><div id="outside"></div></div><div id="rot"></div><div id="clipx"><div id="vertical"></div><div id="horizontal"></div></div>`,{viewport:{width:340,height:240}});
  const sc=e.eval("document.getElementById('sc').getBoundingClientRect().toJSON()");
  assert.ok(sc.width>90&&sc.height>65);
  const mark0=e.eval("document.getElementById('mark').getBoundingClientRect().toJSON()");
  e.eval("globalThis.sc=document.getElementById('sc');sc.scrollLeft=15;sc.scrollTop=30");
  const mark=e.eval("document.getElementById('mark').getBoundingClientRect().toJSON()");
  assert.equal(mark.x,mark0.x-15);assert.equal(mark.y,mark0.y-30);
  assert.equal(pick(e,mark.x+3,mark.y+3),'mark');
  assert.equal(pick(e,sc.right+4,mark.y+3),'under','overflowing scrolled child must not hit outside padding clip');
  assert.equal(pick(e,180,130),'outside','visible overflow child may hit outside its parent');
  assert.equal(pick(e,260,15),'fix','viewport fixed element is not clipped by a non-containing scroller');
  assert.deepEqual(e.eval("(()=>{let r=document.getElementById('fix').getBoundingClientRect();return [r.x,r.y]})()"),[250,8]);
  const rot=e.eval("document.getElementById('rot').getBoundingClientRect().toJSON()");
  assert.equal(pick(e,rot.x+rot.width/2,rot.y+rot.height/2),'rot');
  assert.ok(!ids(e,rot.x+1,rot.y+1).includes('rot'),'affine transform corner outside quad is not selected');
  assert.equal(pick(e,40,207),'vertical','clip x only must not clip y overflow');
  assert.ok(!ids(e,85,180).includes('horizontal'),'clip x must exclude horizontal overflow');
  e.eval('window.scrollTo(0,40)');
  assert.equal(pick(e,260,15),'fix');
 }finally{e.dispose();}
});

test('document hit-test retargets shadow internals and preserves real slotted nodes, then cold restores',async()=>{
 const e=await createEngine({pool:false}),dir=mkdtempSync(join(tmpdir(),'stasis-hit-test-'));
 try{
  e.loadNativeDocument(`<!doctype html><style>
    body {margin:0} #host{display:block;position:absolute;left:20px;top:20px;width:120px;height:120px}
    #light{display:block;width:35px;height:25px}
  </style><div id="host"><div slot="visible" id="light"></div><div id="unassigned">never painted</div></div>`,{viewport:{width:240,height:180}});
  e.eval(`globalThis.host=document.getElementById('host');globalThis.shadow=host.attachShadow({mode:'closed'});
    shadow.innerHTML='<style>#inner {position:absolute;left:50px;top:50px;width:40px;height:40px}</style><slot name="visible"></slot><div id="inner"></div>';
    globalThis.light=document.getElementById('light');
    globalThis.inner=shadow.querySelector('#inner');`);
  const inner=e.eval('inner.getBoundingClientRect().toJSON()'),light=e.eval('light.getBoundingClientRect().toJSON()');
  assert.ok(inner.width>0&&light.width>0);
  assert.equal(e.eval(`document.elementFromPoint(${inner.x+2},${inner.y+2})===host`),true);
  assert.equal(e.eval(`document.elementFromPoint(${light.x+2},${light.y+2})===light`),true);
  assert.ok(!ids(e,inner.x+2,inner.y+2).includes('inner'));
  assert.ok(!ids(e,inner.x+2,inner.y+2).includes('unassigned'));
  const file=join(dir,'tab.bin');writeFileSync(file,e.snapshotFull());
  const child=`
    import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
    const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false});
    assert.equal(e.eval('document.elementFromPoint(${inner.x+2},${inner.y+2})===host'),true);
    assert.equal(e.eval('document.elementFromPoint(${light.x+2},${light.y+2})===light'),true);
    e.eval("light.style.pointerEvents='none'");
    assert.equal(e.eval('document.elementFromPoint(${light.x+2},${light.y+2})===host'),true);
    e.dispose();
  `;
  const run=spawnSync(process.execPath,['--input-type=module','-e',child],{encoding:'utf8',timeout:60000});
  assert.equal(run.status,0,run.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});
