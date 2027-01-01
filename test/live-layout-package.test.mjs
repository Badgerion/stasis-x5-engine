import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, restoreEngine, nativeLayout } from '../src/index.js';

const html = '<!doctype html><style>body{margin:0} #row{display:flex;align-items:start}</style><div id=row><button id=a style="width:100px;height:40px">A</button><button id=b style="width:80px;height:40px">B</button></div>';
test('Node package uses standalone native layout by default and preserves live node identity on restore', async () => {
  const e = await createEngine();
  e.loadNativeDocument(html, {viewport:{width:800,height:500}});
  e.eval(`
    globalThis.a=document.getElementById('a');
    globalThis.b=document.getElementById('b');
    globalThis.sizes=[]; globalThis.hits=0;
    a.onclick=()=>{hits++; a.style.width='30vw'};
    globalThis.ro=new ResizeObserver(entries=>sizes.push(entries[0].contentRect.width));
    ro.observe(a);
  `);
  assert.deepEqual(e.eval('[a.getBoundingClientRect().width,b.getBoundingClientRect().x]'),[100,100]);
  const bytes=e.snapshotFull();e.dispose();
  const r=await restoreEngine(bytes);
  assert.deepEqual(r.eval("a.click(); [a.getBoundingClientRect().width,b.getBoundingClientRect().x,a===document.getElementById('a'),hits]"),[240,240,true,1]);
  assert.ok(r.eval('sizes.length')>=2);
  assert.equal(r.eval('Number.parseFloat(getComputedStyle(a).width)'),240);
  r.dispose();
});

test('optional provider is a host capability and failure for transferred geometry is explicit',async()=>{
  let calls=0;
  const e=await createEngine({layoutProvider:(...args)=>{ calls++; return nativeLayout(...args); }});
  e.loadNativeDocument(html,{viewport:{width:800,height:500}});
  const loaded = calls;
  assert.deepEqual(e.eval("[document.getElementById('a').offsetWidth,document.getElementById('b').offsetWidth]"),[100,80]);
  assert.equal(calls,loaded,"clean geometry reads must reuse the cached layout");
  e.eval("document.getElementById('a').style.width='150px'; document.getElementById('a').style.height='50px'");
  assert.equal(calls,loaded,"writes should only invalidate until a read/observer checkpoint");
  assert.deepEqual(e.eval("[document.getElementById('a').getBoundingClientRect().width,document.getElementById('a').offsetHeight]"),[150,50]);
  assert.equal(calls,loaded+1,"one flush should satisfy both geometry reads");
  const bytes=e.snapshotFull();e.dispose();
  const r=await restoreEngine(bytes,{layoutProvider:()=>null});
  r.eval("document.getElementById('a').style.width='180px'");
  assert.throws(()=>r.eval("document.getElementById('a').getBoundingClientRect().width"),/Native layout provider required/i);
  r.dispose();
});

test('layout skips detached and same-value writes without skipping MutationObservers or connected dependencies',async()=>{
  let calls=0;
  const provider=(...args)=>{calls++;return nativeLayout(...args)};
  const e=await createEngine({layoutProvider:provider,pool:false});
  let r;
  try{
    e.loadNativeDocument('<style>.container{display:flex;color:red}.container.blue{color:blue}.container>.first + .second{width:40px}.second{height:20px;width:10px}</style><div id=row class=container><div id=a class=first></div><div id=b class=second></div></div><template id=tpl></template>');
    e.eval(`globalThis.a=document.getElementById('a');globalThis.b=document.getElementById('b');globalThis.row=document.getElementById('row');
      globalThis.events=[]; globalThis.obs=new MutationObserver(xs=>events.push(...xs.map(x=>[x.attributeName,x.oldValue])));
      obs.observe(row,{attributes:true,attributeOldValue:true,subtree:true});
      globalThis.detached=document.createElement('div');globalThis.detachedEvents=[];
      globalThis.detachedObs=new MutationObserver(xs=>detachedEvents.push(...xs.map(x=>x.attributeName)));
      detachedObs.observe(detached,{attributes:true});
      a.style.width='60px';`);
    assert.deepEqual(e.eval('[a.offsetWidth,b.offsetWidth]'),[60,40]);
    const loaded=calls;
    e.eval(`row.setAttribute('class','container');a.style.width='60px';detached.className='fixture';detached.appendChild(document.createElement('span'));
      detached.attachShadow({mode:'open'}).appendChild(document.createElement('span'));`);
    assert.deepEqual(e.eval('[a.offsetWidth,b.offsetWidth,getComputedStyle(b).color,detached.offsetWidth]'),[60,40,'rgb(255, 0, 0)',0]);
    assert.equal(calls,loaded,'same attributes and unconnected DOM do not invalidate native layout');
    assert.deepEqual(e.eval('events.slice(-2)'),[['class','container'],['style','width: 60px;']]);
    assert.deepEqual(e.eval('detachedEvents'),['class']);
    e.eval("document.getElementById('tpl').content.appendChild(document.createElement('span'))");
    e.eval('b.offsetWidth');
    assert.equal(calls,loaded+1,'serialized template content remains conservatively invalidated');
    const bytes=e.snapshotFull();e.dispose();r=await restoreEngine(bytes,{layoutProvider:provider,pool:false});
    const restoredCalls=calls;
    assert.deepEqual(r.eval("row.setAttribute('class','container');detached.setAttribute('class','fixture');[b.offsetWidth,getComputedStyle(b).color]"),[40,'rgb(255, 0, 0)']);
    assert.equal(calls,restoredCalls,'invalidation behavior survives restore');
    assert.deepEqual(r.eval("row.className='container blue';a.className='not-first';[b.offsetWidth,getComputedStyle(b).color]"),[10,'rgb(0, 0, 255)']);
    assert.equal(calls,restoredCalls+1,'connected ancestor/sibling changes still cascade and reflow together');
    r.eval("row.appendChild(detached);b.offsetWidth");
    assert.equal(calls,restoredCalls+2,'insertion of formerly detached content invalidates');
  }finally{if(r)r.dispose();else e.dispose()}
});

test('compact live layout supports legacy providers and preserves independent CSSOM declarations after restore',async()=>{
  const calls=[];
  const provider=(tree,viewport,extras)=>{
    calls.push(extras.compactStyles);
    return nativeLayout(tree,viewport,extras);
  };
  const e=await createEngine({layoutProvider:provider,pool:false});
  let r;
  try{
    e.loadNativeDocument('<style>body{--theme:dodgerblue;color:red} span{display:inline-block;width:40px}</style><span id=a>one</span><span id=b>two</span>',{viewport:{width:800,height:500}});
    e.eval("globalThis.a=document.getElementById('a');globalThis.b=document.getElementById('b')");
    assert.equal(e.eval("a._computedStyle===b._computedStyle&&Object.isFrozen(a._computedStyle)&&getComputedStyle(a)!==getComputedStyle(b)"),true);
    assert.deepEqual(e.eval("[getComputedStyle(a).getPropertyValue('--theme'),getComputedStyle(b).color,a.offsetWidth]"),['dodgerblue','rgb(255, 0, 0)',40]);
    e.eval("a.style.width='60px'");
    assert.deepEqual(e.eval("[a.offsetWidth,b.offsetWidth]"),[60,40]);
    assert.deepEqual(calls,[true,true]);
    const bytes=e.snapshotFull();
    e.dispose();
    r=await restoreEngine(bytes,{layoutProvider:(tree,viewport,extras)=>nativeLayout(tree,viewport,{...extras,compactStyles:false}),pool:false});
    assert.equal(r.eval("a===document.getElementById('a')&&getComputedStyle(a)!==getComputedStyle(b)"),true);
    r.eval("document.body.style.setProperty('--theme','coral')");
    assert.deepEqual(r.eval("[getComputedStyle(a).getPropertyValue('--theme'),getComputedStyle(b).getPropertyValue('--theme'),a.offsetWidth,b.offsetWidth]"),['coral','coral',60,40]);
  }finally{if(r)r.dispose();else if(!e.poisoned)e.dispose()}
});

test('Window identity and typed ResizeObserver records preserve native dimensions and live restoration',async()=>{
  const e=await createEngine({pool:false});
  e.loadNativeDocument('<div id=a style="width:100px;height:40px"></div>');
  assert.deepEqual(e.eval('[window instanceof Window,document.defaultView instanceof Window,({}) instanceof Window]'),[true,true,false]);
  assert.throws(()=>e.eval('new Window()'),/Illegal constructor/);
  assert.throws(()=>e.eval('new ResizeObserverEntry()'),/Illegal constructor/);
  assert.throws(()=>e.eval('new ResizeObserverSize()'),/Illegal constructor/);
  e.eval(`globalThis.a=document.getElementById('a');
    globalThis.records=[];globalThis.ro=new ResizeObserver(entries=>records.push(entries[0]));
    ro.observe(a)`);
  const read='records.map(x=>[x instanceof ResizeObserverEntry,x.target===a,x.contentRect.width,x.contentBoxSize[0] instanceof ResizeObserverSize,x.contentBoxSize[0].inlineSize,x.borderBoxSize[0].inlineSize,Object.isFrozen(x.contentBoxSize)])';
  assert.deepEqual(e.eval(read),[[true,true,100,true,100,100,true]]);
  const snap=e.snapshotFull();e.dispose();
  const r=await restoreEngine(snap,{pool:false});
  assert.equal(r.eval('window instanceof Window'),true);
  assert.deepEqual(r.eval(read),[[true,true,100,true,100,100,true]]);
  r.eval("a.style.width='160px';a.getBoundingClientRect()");
  assert.deepEqual(r.eval(read),[[true,true,100,true,100,100,true],[true,true,160,true,160,160,true]]);
  r.dispose();
});

test('one automatic layout-observer batch per host checkpoint; later promise writes stay pending across cold restore',async()=>{
 let now=1000,calls=0;
 const provider=(...args)=>{calls++;return nativeLayout(...args)};
 const e=await createEngine({pool:false,clock:()=>now,layoutProvider:provider});
 let r;
 try{
  e.loadNativeDocument('<div id=a style="width:100px;height:20px"></div>');
  e.eval(`globalThis.a=document.querySelector('#a');globalThis.widths=[];globalThis.mutations=[];globalThis.reads=[];
    new ResizeObserver(entries=>widths.push(entries[0].contentRect.width)).observe(a);
    new MutationObserver(entries=>mutations.push(...entries.map(x=>x.oldValue))).observe(a,{attributes:true,attributeOldValue:true});`);
  assert.deepEqual(e.eval('widths'),[100]);const before=calls;
  e.eval(`a.style.width='120px';
    queueMicrotask(()=>{a.style.width='140px';queueMicrotask(()=>{a.style.width='160px';reads.push(a.offsetWidth);});});`);
  assert.deepEqual(e.eval('[widths,reads,mutations.length]'),[[100,120],[160],3]);
  assert.equal(calls,before+2,'initial observer batch and explicit geometry read only');
  const snap=e.snapshotFull();e.dispose();
  r=await restoreEngine(snap,{pool:false,clock:()=>now,layoutProvider:provider});
  assert.deepEqual(r.eval('[widths,reads,mutations.length,a.offsetWidth,a===document.querySelector("#a")]'),[[100,120],[160],3,160,true]);
  now+=20;r.tick();
  assert.deepEqual(r.eval('[widths,reads,mutations.length]'),[[100,120,160],[160],3]);
  r.eval("a.style.width='180px'");
  assert.deepEqual(r.eval('[widths,a.offsetWidth]'),[[100,120,160,180],180]);
 }finally{if(r)r.dispose();e.dispose()}
});
