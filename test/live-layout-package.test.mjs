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
