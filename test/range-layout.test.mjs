import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, restoreEngine, nativeLayout } from '../src/index.js';

const css = '<!doctype html><style>body{margin:0} p{margin:0;font-family:monospace;font-size:20px;line-height:24px;font-variant-ligatures:none}</style>';
const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-6, `${a} != ${b}`);

test('native UTF-16 range geometry follows wrapped text and survives cold restore', async () => {
  let calls=0;
  const e=await createEngine({layoutProvider:(...args)=>{calls++;return nativeLayout(...args)}});
  e.loadNativeDocument(css+'<p id=a style="width:60px">abcd efgh</p>',{viewport:{width:200,height:150}});
  const loaded=calls;
  const [rects,caret,item] = e.eval(`
    globalThis.a=document.getElementById('a');globalThis.t=a.firstChild;
    globalThis.r=document.createRange();r.selectNodeContents(t);
    const boxes=r.getClientRects();
    r.setStart(t,5);r.collapse(true);
    [boxes,r.getBoundingClientRect(),boxes.item(5)===null]
  `);
  assert.equal(calls,loaded,'clean ranges use native cached geometry');
  assert.equal(rects.length,2);
  close(rects[0].width,48);close(rects[1].width,48);
  close(rects[1].top-rects[0].top,24);
  close(caret.width,0);close(caret.x,0);close(caret.y,24);close(caret.height,24);
  assert.equal(item,true);
  const bytes=e.snapshotFull();e.dispose();
  const revived=await restoreEngine(bytes);
  assert.deepEqual(revived.eval('r.getBoundingClientRect()'),caret);
  assert.equal(revived.eval('r.startContainer===t&&document.getElementById("a").firstChild===t'),true);
  const [updated,same] = revived.eval('a.style.width="200px";[r.getBoundingClientRect(),r.startContainer===a.firstChild]');
  close(updated.x,60);close(updated.y,0);assert.equal(same,true);
  const [grown,hidden] = revived.eval('t.data="abcdefghi";r.selectNodeContents(t);const g=r.getBoundingClientRect();a.style.display="none";[g,r.getClientRects().length]');
  close(grown.width,108);assert.equal(hidden,0);
  assert.equal(revived.eval('a.remove();r.getClientRects().length'),0);
  revived.dispose();
});

test('nested text, cross-parent selections, surrogate pairs, preserved whitespace and newline',async()=>{
  const e=await createEngine();
  e.loadNativeDocument(css+'<p id=a>ab<span>c😀d</span>ef</p><p id=b style="white-space:pre">  x\ny  </p>',{viewport:{width:200,height:150}});
  const [unit,half,other,cross,spaces,breakBox] = e.eval(`
    const a=document.getElementById('a'),t=a.children[0].firstChild,b=document.getElementById('b').firstChild;
    const r=document.createRange();r.setStart(t,1);r.setEnd(t,3);const emoji=r.getBoundingClientRect();
    r.setEnd(t,2);const leftHalf=r.getBoundingClientRect();
    r.setStart(t,2);r.setEnd(t,3);const rightHalf=r.getBoundingClientRect();
    r.setStart(a.firstChild,1);r.setEnd(a.lastChild,1);const cross=r.getBoundingClientRect();
    r.selectNodeContents(b);const preserved=r.getClientRects();
    r.setStart(b,3);r.setEnd(b,4);const newline=r.getBoundingClientRect();
    [emoji,leftHalf,rightHalf,cross,preserved,newline]
  `);
  assert.deepEqual(unit,half);assert.deepEqual(unit,other);
  close(unit.left,36);close(unit.width,12);
  close(cross.left,12);close(cross.width,60);
  // 3 chars (including leading spaces), hard-break box, then trailing spaces.
  assert.ok(spaces.some(r=>r.width===36&&r.top===24));
  assert.ok(spaces.some(r=>r.width===36&&r.top===48));
  close(breakBox.width,0);close(breakBox.left,36);close(breakBox.top,24);close(breakBox.height,24);
  assert.equal(e.eval('(()=>{try{r.setStart(t,100)}catch(e){return /IndexSizeError/.test(String(e))}})()'),true);
  e.dispose();
});

test('text geometry shares native transformed and scrolled coordinates',async()=>{
  const e=await createEngine();
  e.loadNativeDocument(css+'<div id=sc style="width:150px;height:48px;overflow:auto"><p style="height:72px"></p><p id=a style="transform:translateX(10px)">abcd</p></div>',{viewport:{width:200,height:150}});
  const [pre,post] = e.eval(`
    const sc=document.getElementById('sc'),a=document.getElementById('a'),t=a.firstChild,r=document.createRange();
    r.setStart(t,1);r.setEnd(t,2);const before=r.getBoundingClientRect();
    sc.scrollTop=36;[before,r.getBoundingClientRect()]
  `);
  close(pre.left,22);close(pre.top,72);close(pre.width,12);
  close(post.left,22);close(post.top,36);close(post.width,12);
  e.dispose();
});

test('relative computed font sizes inherit once, with root rem and viewport sizing',async()=>{
  const e=await createEngine();
  const nesting='<div>'.repeat(30)+'<span id=t>ab</span>'+'</div>'.repeat(30);
  e.loadNativeDocument('<!doctype html><style>html{font-size:62.5%;font-family:monospace;line-height:140%;font-variant-ligatures:none}body{margin:0}#rem{font-size:2rem;width:3rem}#em{font-size:1.5em}#child{font-size:inherit}#vw{font-size:5vw}</style>'+nesting+'<p id=rem><span id=em><span id=child>cd</span></span></p><p id=vw>ef</p>',{viewport:{width:400,height:200}});
  const [sizes,coords,width] = e.eval(`
    globalThis.t=document.getElementById('t');globalThis.r=document.createRange();r.selectNodeContents(t.firstChild);
    [['t','rem','em','child','vw'].map(id=>getComputedStyle(document.getElementById(id)).fontSize),
     r.getBoundingClientRect(),document.getElementById('rem').offsetWidth]
  `);
  assert.deepEqual(sizes,['10px','20px','30px','30px','20px']);
  close(coords.width,12);close(coords.height,14);assert.equal(width,30);
  const bytes=e.snapshotFull();e.dispose();
  const revived=await restoreEngine(bytes);
  assert.deepEqual(revived.eval('r.getBoundingClientRect()'),coords);
  const [newSizes,newCoords,newWidth]=revived.eval(`
    document.documentElement.style.fontSize='125%';
    [['t','rem','em','child','vw'].map(id=>getComputedStyle(document.getElementById(id)).fontSize),
      r.getBoundingClientRect(),document.getElementById('rem').offsetWidth]
  `);
  assert.deepEqual(newSizes,['20px','40px','60px','60px','20px']);
  close(newCoords.width,24);close(newCoords.height,28);assert.equal(newWidth,60);
  revived.dispose();
});
