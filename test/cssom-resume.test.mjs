import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,NetworkPolicy} from '../src/index.js';

test('owner CSSRuleList, style declarations and native geometry survive restore without editing DOM source',async()=>{
 const e=await createEngine({pool:false});let r;
 try{
  e.loadNativeDocument('<!doctype html><style id=s>#box{display:block;width:100px;height:20px;color:blue}</style><div id=box></div>');
  assert.deepEqual(e.eval(`globalThis.box=document.querySelector('#box');globalThis.owner=document.querySelector('#s');
    globalThis.sheet=owner.sheet;globalThis.rules=sheet.cssRules;globalThis.rule=rules[0];
    [sheet instanceof CSSStyleSheet,owner instanceof HTMLStyleElement,document.styleSheets instanceof StyleSheetList,document.styleSheets[0]===sheet,rules instanceof CSSRuleList,
    rule instanceof CSSStyleRule,rule.style instanceof CSSStyleDeclaration,box.offsetWidth]`),[true,true,true,true,true,true,true,100]);
  assert.deepEqual(e.eval(`sheet.insertRule('#box{width:140px;color:red}',1);[rules.length,box.offsetWidth,getComputedStyle(box).color,owner.textContent]`),[2,140,'rgb(255, 0, 0)','#box{display:block;width:100px;height:20px;color:blue}']);
  assert.equal(e.eval(`rule.style.setProperty('width','110px','important');box.offsetWidth`),110);
  assert.equal(e.eval("rule.style.getPropertyPriority('width')"),'important');
  assert.throws(()=>e.eval("sheet.replaceSync('body{}')"),/Only constructed stylesheets/);
  assert.throws(()=>e.eval("sheet.deleteRule(2)"),/index outside/);
  assert.throws(()=>e.eval("sheet.insertRule('a{} b{}',0)"),/Exactly one/);
  const snapshot=e.snapshotFull();e.dispose();r=await restoreEngine(snapshot,{pool:false});
  assert.deepEqual(r.eval(`[owner===document.querySelector('#s'),sheet===owner.sheet,rules===sheet.cssRules,rule===rules[0],box.offsetWidth]`),[true,true,true,true,110]);
  assert.deepEqual(r.eval(`rule.style.removeProperty('width');[box.offsetWidth,getComputedStyle(box).color]`),[140,'rgb(255, 0, 0)']);
  assert.deepEqual(r.eval(`sheet.deleteRule(1);[box.offsetWidth,getComputedStyle(box).color,rules.length]`),[1024,'rgb(0, 0, 255)',1]);
  assert.equal(r.eval(`sheet.disabled=true;box.offsetWidth`),1024);
  assert.equal(r.eval(`sheet.disabled=false;owner.textContent='#box{display:block;width:75px}';box.offsetWidth`),75);
 }finally{if(r)r.dispose();else e.dispose();}
});

test('constructable sheets adopt into distinct shadow scopes, follow normal sheets and mutate jointly after restore',async()=>{
 const e=await createEngine({pool:false});let r;
 try{
  e.loadNativeDocument('<!doctype html><style>body{margin:0}.box{width:25px;display:block}</style><section id=a></section><section id=b></section><div class=box></div>');
  assert.deepEqual(e.eval(`globalThis.a=document.querySelector('#a').attachShadow({mode:'open'});
    globalThis.b=document.querySelector('#b').attachShadow({mode:'open'});
    a.innerHTML=b.innerHTML='<style>.box{display:block;width:48px;height:12px}</style><div class=box></div>';
    globalThis.shared=new CSSStyleSheet();shared.replaceSync('@import "omitted.css"; .box{display:block;width:72px}');
    a.adoptedStyleSheets=[shared];b.adoptedStyleSheets.push(shared);
    globalThis.ax=a.querySelector('.box');globalThis.bx=b.querySelector('.box');
    [shared.cssRules.length,a.adoptedStyleSheets[0]===shared,b.adoptedStyleSheets[0]===shared,a.styleSheets.length,ax.offsetWidth,bx.offsetWidth,document.querySelector('.box').offsetWidth]`),[1,true,true,1,72,72,25]);
  assert.throws(()=>e.eval("a.adoptedStyleSheets=[a.querySelector('style').sheet]"),/not constructed/);
  assert.throws(()=>e.eval("a.adoptedStyleSheets.push({})"),/Expected a CSSStyleSheet/);
  assert.equal(e.eval("a.adoptedStyleSheets.length"),1);
  const snapshot=e.snapshotFull();e.dispose();r=await restoreEngine(snapshot,{pool:false});
  assert.deepEqual(r.eval(`[ax.offsetWidth,bx.offsetWidth,ax===a.querySelector('.box'),shared===b.adoptedStyleSheets[0]]`),[72,72,true,true]);
  assert.deepEqual(r.eval(`shared.cssRules[0].style.width='90px';[ax.offsetWidth,bx.offsetWidth]`),[90,90]);
  assert.deepEqual(r.eval(`a.adoptedStyleSheets.splice(0,1);[ax.offsetWidth,bx.offsetWidth]`),[48,90]);
  assert.deepEqual(r.eval(`b.adoptedStyleSheets=[];document.adoptedStyleSheets=[shared];[ax.offsetWidth,bx.offsetWidth,document.querySelector('.box').offsetWidth]`),[48,48,90]);
  assert.equal(r.eval(`CSS.escape('0 a#b')`),'\\30 \\ a\\#b');
  assert.deepEqual(r.eval(`[CSS.supports('display','grid'),CSS.supports('(width: 100px)'),CSS.supports('height','100svh'),CSS.supports('unknown-foo','bar')]`),[true,true,false,false]);
 }finally{if(r)r.dispose();else e.dispose();}
});

test('late custom element initialization and template TreeWalker / EventListener objects are real heap state',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.loadNativeDocument('<!doctype html><x-box id=existing></x-box>');
  assert.deepEqual(e.eval(`globalThis.box=document.querySelector('#existing');
    globalThis.calls=[];globalThis.callback={handleEvent(ev){calls.push([ev.type,this===callback])}};
    class Box extends HTMLElement{#n=4;constructor(){super();this.attachShadow({mode:'open'}).innerHTML='<button>go</button>';}
      connectedCallback(){this.shadowRoot.firstChild.addEventListener('click',callback);calls.push(['ctor',this.#n])}}
    customElements.define('x-box',Box);box.shadowRoot.firstChild.click();
    const t=document.createElement('template');t.innerHTML='<div><b>child</b></div><!--marker-->';
    const w=document.createTreeWalker(document,129);w.currentNode=t.content;
    [box===document.querySelector('#existing'),box instanceof Box,w.nextNode().tagName,w.nextNode().tagName,w.nextNode().nodeType,w.nextNode()===null,calls]`),[true,true,'DIV','B',8,true,[['ctor',4],['click',true]]]);
  assert.deepEqual(e.eval(`box.shadowRoot.firstChild.removeEventListener('click',callback);box.shadowRoot.firstChild.click();calls`),[['ctor',4],['click',true]]);
 }finally{e.dispose();}
});

test('stylesheet rule edits do not expose cross-origin resource text and preserve per-link source isolation',async()=>{
 const e=await createEngine({pool:false});
 try{
  e.loadNativeDocument('<!doctype html><link id=one rel=stylesheet href="a.css"><link id=two rel=stylesheet href="a.css"><link id=cross rel=stylesheet href="https://other.example/b.css"><div id=box></div>',{stylesheets:{'a.css':'#box{width:50px}','https://other.example/b.css':'#box{height:20px}'}});
  e.configureNetwork(new NetworkPolicy('https://app.example/index.html','cssom-test'));
  assert.deepEqual(e.eval(`globalThis.one=document.querySelector('#one');globalThis.two=document.querySelector('#two');globalThis.box=document.querySelector('#box');[one.sheet.cssRules.length,two.sheet.cssRules.length,box.offsetWidth,box.offsetHeight]`),[1,1,50,20]);
  assert.throws(()=>e.eval("document.querySelector('#cross').sheet.cssRules.length"),/Cross-origin stylesheet/);
  assert.deepEqual(e.eval(`one.sheet.cssRules[0].style.setProperty('width','80px','important');[one.sheet.cssRules[0].style.width,two.sheet.cssRules[0].style.width,box.offsetWidth]`),['80px','50px',80]);
  assert.equal(e.eval("one.sheet.disabled=true;box.offsetWidth"),50);
 }finally{e.dispose();}
});

test('single-color background shorthand expands in native cascade and attribute-selector changes survive restore',async()=>{
 const e=await createEngine({pool:false});let r;
 try{
  e.loadNativeDocument('<!doctype html><style>[style="background: red;"]{background:white !important}</style><div id=box style="background:red"></div>');
  assert.deepEqual(e.eval(`globalThis.bgBox=document.querySelector('#box');globalThis.bgStyle=bgBox.style;
      [getComputedStyle(bgBox).backgroundColor,bgBox.matches('[style="background:red"]')]`),['rgb(255, 0, 0)',true]);
  e.eval("bgStyle.cssText='background:red'");
  assert.deepEqual(e.eval(`[getComputedStyle(bgBox).backgroundColor,bgBox.matches('[style="background: red;"]')]`),['rgb(255, 255, 255)',true]);
  const snapshot=e.snapshotFull();e.dispose();r=await restoreEngine(snapshot,{pool:false});
  assert.deepEqual(r.eval(`[bgBox===document.querySelector('#box'),bgStyle===bgBox.style,getComputedStyle(bgBox).backgroundColor]`),[true,true,'rgb(255, 255, 255)']);
  assert.deepEqual(r.eval(`bgBox.setAttribute('style','color:blue; background:currentColor');[getComputedStyle(bgBox).backgroundColor,getComputedStyle(bgBox).backgroundImage,getComputedStyle(bgBox).backgroundRepeat]`),['rgb(0, 0, 255)','none','repeat']);
  assert.equal(r.eval("bgStyle.background='none';getComputedStyle(bgBox).backgroundColor"),'rgba(0, 0, 0, 0)');
 }finally{if(r)r.dispose();else e.dispose();}
});
