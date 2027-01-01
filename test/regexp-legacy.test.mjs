import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';
test('legacy RegExp static captures reflect native match results and persist after restore',async()=>{
  const e=await createEngine({pool:false});
  try{
    let actual=e.eval(`(()=>{/(a)(b)?/.exec('xxabZZ');return [RegExp.$1,RegExp.$2,RegExp.$3,RegExp.lastMatch,RegExp.lastParen,RegExp.input,RegExp.leftContext,RegExp.rightContext]})()`);
    assert.deepEqual(actual,['a','b','','ab','b','xxabZZ','xx','ZZ']);
    assert.equal(e.eval("RegExp.$1='ignored';RegExp.$1"),'a');
    assert.equal(e.eval("/(z)/.exec('missing');RegExp.$1"),'a');
    assert.deepEqual(e.eval("RegExp.input='new';[RegExp.$_,RegExp.leftContext,RegExp.rightContext]"),['new','xx','ZZ']);
    assert.deepEqual(e.eval("'xy ab cd'.match(/([a-z])([a-z])/g);[RegExp.$1,RegExp.$2,RegExp['$&'],RegExp['$+'],RegExp.leftContext,RegExp.rightContext]"),['c','d','cd','d','xy ab ','']);
    assert.deepEqual(e.eval("/(x)(y)?/.test('xx');[RegExp.$1,RegExp.$2,RegExp.lastParen]"),['x','','']);
    assert.deepEqual(e.eval("'abc'.replace(/(b)/,'B');[RegExp.$1,RegExp.lastMatch]"),['b','b']);
    const snap=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snap,{pool:false});
    try{
      assert.deepEqual(r.eval('[RegExp.$1,RegExp.lastMatch,RegExp.input]'),['b','b','abc']);
      assert.deepEqual(r.eval("'  M10'.match(/^( +)/);[RegExp.$1,RegExp.$1.length]"),['  ',2]);
    }finally{r.dispose()}
  }finally{e.dispose()}
});

test('SVG anchor interface reflects animated href/target and persists actual node identity',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.loadNativeDocument('<svg><a id="a" xlink:href="/original"><rect width="10" height="10"/></a></svg><a id="html" href="/html">link</a>',{viewport:{width:100,height:100}});
  assert.deepEqual(e.eval("globalThis.a=document.getElementById('a');[a instanceof SVGAElement,a instanceof SVGElement,document.getElementById('html') instanceof SVGAElement,a.href.baseVal,a.href===a.href]"),[true,true,false,'/original',true]);
  e.eval("a.href.baseVal='/changed';a.target.baseVal='_blank'");
  const snap=e.snapshotFull();e.dispose();const r=await restoreEngine(snap,{pool:false});
  try{assert.deepEqual(r.eval("[a===document.getElementById('a'),a.href.animVal,a.target.animVal,a instanceof SVGAElement]"),[true,'/changed','_blank',true])}finally{r.dispose()}
 }finally{e.dispose()}
});

test('UnicodeSets restrictions are scoped to character classes, including real JSONPath punctuation',async()=>{
  const e=await createEngine({pool:false});
  const cases=String.raw`(()=>{
    const slice=/^(-?\d*):(-?\d*):?(-?\d*)$/v;
    const delimiters=/;;;|;;/gv;
    const a=slice.exec('-3:8:2');
    return [a?.slice(1), ';a;;;b;;'.match(delimiters), /[a-z]/v.test('m'), /[a&&[a-b]]/v.test('a'), /[a&&[a-b]]/v.test('b')]
  })()`;
  const expected=Function('return '+cases)();
  assert.deepEqual(e.eval(cases),expected);
  for(const invalid of ['[;;]','[a-]','[()]','[!!]']){
    assert.throws(()=>new RegExp(invalid,'v'),SyntaxError);
    assert.throws(()=>e.eval('new RegExp('+JSON.stringify(invalid)+',"v")'),/SyntaxError/);
  }
  e.eval('globalThis.re=/;;;|;;/gv;re.lastIndex=2');
  const snap=e.snapshotFull();e.dispose();
  const r=await restoreEngine(snap,{pool:false});
  assert.deepEqual(r.eval("[re.lastIndex,re.exec(';;a;;;')?.[0],re.lastIndex]"),[2,';;;',6]);
  assert.deepEqual(r.eval(cases),expected);r.dispose();
});
