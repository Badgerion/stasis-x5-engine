import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,NetworkPolicy,moduleResolverHostEntry} from '../src/index.js';

test('browser API types, focus/form reflection, inline handlers and URL state persist',async()=>{
  const e=await createEngine({pool:false});
  e.loadNativeDocument(`<!doctype html><button id="counter" onclick="this.textContent=String(Number(this.textContent)+1); return false">0</button><input type=checkbox checked><iframe></iframe>`);
  e.configureNetwork(new NetworkPolicy('https://app.example/docs/current?x=1','compat-types'));
  try {
    assert.deepEqual(e.eval(`[
      document.defaultView===window,document.domain,document.URL,
      document.querySelector('iframe') instanceof HTMLIFrameElement,
      document.querySelector('iframe').contentWindow===null,
      document.querySelector('input') instanceof EventTarget,
      new DOMException('stopped','AbortError').code
    ]`),[true,'app.example','https://app.example/docs/current?x=1',true,true,true,20]);
    assert.deepEqual(e.eval(`(()=>{let ev=new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,bubbles:true,ctrlKey:true});
      return [ev instanceof UIEvent,ev.key,ev.code,ev.which,ev.getModifierState('Control')]})()`),[true,'Enter','Enter',13,true]);
    assert.deepEqual(e.eval(`(()=>{const a=document.querySelector('input');a.checked=false;a.defaultChecked=true;
      return [a.checked,a.defaultChecked,a.hasAttribute('checked')]})()`),[false,true,true]);
    assert.deepEqual(e.eval(`[new URL('..',location).href,new URL('#next',location).href]`),
      ['https://app.example/','https://app.example/docs/current?x=1#next']);
    assert.deepEqual(e.eval(`(()=>{const a=document.createElement('a');a.href='../guide?q=term#x';return [a.origin,a.pathname,a.search,a.hash]})()`),
      ['https://app.example','/guide','?q=term','#x']);
    assert.equal(e.eval(`(()=>{const a=document.createElement('a');a.href='/guide?q=term#x';a.pathname='/next';a.hash='result';return a.href})()`),
      'https://app.example/next?q=term#result');
    e.eval("history.pushState({page:2},'','../next#part')");
    assert.deepEqual(e.eval('[location.href,location.pathname,location.hash,history.state.page]'),
      ['https://app.example/next#part','/next','#part',2]);
    assert.throws(()=>e.eval("history.replaceState({},'','https://other.example/')"),/SecurityError/);
    assert.equal(e.eval("(()=>{let b=document.querySelector('#counter');return b.dispatchEvent(new MouseEvent('click',{cancelable:true}))})()"),false);
    assert.equal(e.eval("document.querySelector('#counter').textContent"),'1');
    const snap=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snap,{pool:false});
    try{
      r.eval("document.querySelector('#counter').click()");
      assert.equal(r.eval("document.querySelector('#counter').textContent"),'2');
      r.eval("document.querySelector('#counter').removeAttribute('onclick');document.querySelector('#counter').click()");
      assert.equal(r.eval("document.querySelector('#counter').textContent"),'2');
      assert.equal(r.eval('history.state.page'),2);
    }finally{r.dispose()}
  }finally{e.dispose()}
});

test('SVG namespace/className and imported templates preserve genuine node types',async()=>{
  const e=await createEngine({pool:false});
  try{
    assert.deepEqual(e.eval(`(()=>{
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),child=document.createElementNS(svg.namespaceURI,'linearGradient');
      svg.appendChild(child);child.setAttribute('class','a');
      const animated=child.className;animated.baseVal='b';
      const clone=document.importNode(svg,true);
      const t=document.createElement('template');t.innerHTML='<span>one</span>';
      const f=document.importNode(t.content,true);
      return [svg instanceof SVGSVGElement,child instanceof SVGElement,child instanceof HTMLElement,child.ownerSVGElement===svg,
       animated instanceof SVGAnimatedString,animated===child.className,animated.animVal,
       child.getAttribute('class'),clone.isEqualNode(svg),clone.firstChild.localName,
       f.firstChild.ownerDocument===document,f.firstChild.textContent]
    })()`),[true,true,false,true,true,true,'b','b',true,'linearGradient',true,'one']);
  }finally{e.dispose()}
});

test('DOM-created scripts use the explicit resolver exactly once across restore; parsed scripts stay inert',async()=>{
  const requested=[];
  const host=moduleResolverHostEntry(url=>{
    requested.push(url);
    return url==='https://app.example/asset.js'?"globalThis.count++;globalThis.executedSource=document.currentScript.src":null;
  });
  const e=await createEngine({host,pool:false});
  e.loadNativeDocument('<!doctype html><script>globalThis.bad=true</script><main></main>');
  e.configureNetwork(new NetworkPolicy('https://app.example/index.html','dynamic-resource'));
  e.eval(`globalThis.count=0;globalThis.loaded=0;globalThis.fail=0;
    const inline=document.createElement('script');inline.text='globalThis.count++';document.head.append(inline);
    document.querySelector('main').innerHTML='<script>globalThis.bad=true</script>';
    globalThis.resource=document.createElement('script');resource.src='/asset.js';resource.onload=()=>loaded++;
    document.head.append(resource);
    const blocked=document.createElement('script');blocked.src='https://other.example/denied.js';blocked.onerror=()=>fail++;document.head.append(blocked);
    const sri=document.createElement('script');sri.src='/integrity.js';sri.setAttribute('integrity','sha256-bad');sri.onerror=()=>fail++;document.head.append(sri);
  `);
  assert.deepEqual(e.eval('[count,loaded,fail,typeof bad]'),[1,0,1,'undefined']);
  assert.deepEqual(requested,[]);
  const snapshot=e.snapshotFull();e.dispose();
  const r=await restoreEngine(snapshot,{host,pool:false});
  try{
    r.tick();
    assert.deepEqual(r.eval('[count,loaded,fail,executedSource,typeof bad]'),
      [2,1,2,'https://app.example/asset.js','undefined']);
    assert.deepEqual(requested,['https://app.example/asset.js','https://other.example/denied.js']);
    r.eval('resource.remove();document.head.append(resource)');r.tick();
    assert.equal(r.eval('count'),2);
    assert.equal(requested.length,2);
  }finally{r.dispose()}
});

test('classic external script retains its URL for native dynamic imports after restore',async()=>{
  // Requires native __stasisEvalClassic in the release guest. In a browser,
  // classic-script-relative dynamic imports must resolve against the source
  // script, even when a callback executes in a new process.
  const host=moduleResolverHostEntry(url=>url==='https://app.example/assets/chunk.js'?'export const result=42':null);
  const e=await createEngine({host,pool:false});
  e.loadNativeDocument('<!doctype html><script src="/assets/main.js"></script>');
  e.configureNetwork(new NetworkPolicy('https://app.example/docs/index.html','classic-module'));
  assert.equal(e.eval('typeof __stasisEvalClassic'),'function');
  e.runScripts([{index:0,kind:'classic',src:'https://app.example/assets/main.js',
    code:"globalThis.launch=()=>import('./chunk.js').then(x=>globalThis.result=x.result)"}],'https://app.example/docs/index.html');
  const snapshot=e.snapshotFull();e.dispose();
  const r=await restoreEngine(snapshot,{host,pool:false});
  try{
    r.eval('launch()');r.tick();assert.equal(r.eval('result'),42);
  }finally{r.dispose()}
});

test('dynamic stylesheet load applies actual authorized CSS after restore',async()=>{
  const requests=[];
  const host=moduleResolverHostEntry(url=>{requests.push(url);return url==='https://app.example/theme.css'?'#box {width:137px;height:20px}':null});
  const e=await createEngine({host,pool:false});
  e.loadNativeDocument('<!doctype html><main id="box" style="display:block"></main>',{viewport:{width:800,height:500}});
  e.configureNetwork(new NetworkPolicy('https://app.example/doc','dynamic-css'));
  e.eval(`globalThis.ready=0;globalThis.link=document.createElement('link');link.rel='stylesheet';link.href='/theme.css';link.onload=()=>ready++;document.head.append(link);`);
  assert.equal(e.eval('ready'),0);assert.deepEqual(requests,[]);
  const bytes=e.snapshotFull();e.dispose();
  const r=await restoreEngine(bytes,{host,pool:false});
  try{
    r.tick();
    assert.deepEqual(r.eval("[ready,document.querySelector('#box').getBoundingClientRect().width]"),[1,137]);
    assert.deepEqual(requests,['https://app.example/theme.css']);
    r.eval('link.remove()');
    assert.notEqual(r.eval("document.querySelector('#box').getBoundingClientRect().width"),137);
  }finally{r.dispose()}
});

test('scoped selectors retain the context root for child combinators, matches and closest',async()=>{
  const e=await createEngine({pool:false});
  e.eval(`
    document.body.innerHTML='<section id="root"><div class="item" id="one"></div><div id="two"><span class="item" id="nested"></span></div></section><span class="item" id="outside"></span>';
    globalThis.root=document.getElementById('root');
    globalThis.frag=document.createDocumentFragment();const f=document.createElement('span');f.id='frag-item';frag.append(f);
    globalThis.selectorProof=()=>[
      Array.from(root.querySelectorAll(':scope > .item')).map(x=>x.id),
      Array.from(root.querySelectorAll(':scope .item')).map(x=>x.id),
      Array.from(root.querySelectorAll(':scope > #two > .item, :scope > #one')).map(x=>x.id),
      root.querySelectorAll(':scope > #outside').length,
      root.matches(':scope'),root.matches('body :scope'),root.closest(':scope')===root,
      root.closest(':scope > body')===null,
      document.querySelector(':scope')===document.documentElement,
      frag.querySelector(':scope > span')===frag.firstChild
    ];`);
  const expected=[['one'],['one','nested'],['one','nested'],0,true,true,true,true,true,true];
  assert.deepEqual(e.eval('selectorProof()'),expected);
  const bytes=e.snapshotFull();e.dispose();
  const r=await restoreEngine(bytes,{pool:false});
  try {
    assert.deepEqual(r.eval('selectorProof()'),expected);
    r.eval("root.firstElementChild.remove()");
    assert.deepEqual(r.eval("Array.from(root.querySelectorAll(':scope > .item')).map(x=>x.id)"),[]);
  } finally{r.dispose();}
});

test('top-level window relationships are real aliases and isolated frames keep their own proxy',async()=>{
 const e=await createEngine({pool:false});
 e.runScripts([],'https://parent.example/');
 assert.deepEqual(e.eval('[window===self,window===parent,window===top,frameElement===null,document.defaultView===window]'),[true,true,true,true,true]);
 e.eval(`
   const f=document.createElement('iframe');
   f.setAttribute('sandbox','allow-scripts');f.srcdoc='<button>child</button>';
   document.body.append(f);
 `);
 for(let i=0;i<3;i++)e.tick();
 const id=e.eval('__stasisFrameIds()[0].id');
 const frameProof="[parent===top,parent!==window,frameElement===null,typeof parent.document,Object.getOwnPropertyDescriptor(window,'parent').configurable]";
 assert.deepEqual(e.evalFrame(id,frameProof),[true,true,true,'undefined',false]);
 const bytes=e.snapshotFull();e.dispose();
 const r=await restoreEngine(bytes,{pool:false});
 try{
  assert.deepEqual(r.eval('[window===parent,window===top,frameElement===null]'),[true,true,true]);
  assert.deepEqual(r.evalFrame(id,frameProof),[true,true,true,'undefined',false]);
 }finally{r.dispose();}
});

test('base URI resolves from live first HTML base without rescanning on repeated URL reflection',async()=>{
  const e=await createEngine({pool:false});
  e.loadNativeDocument('<head><base href="/first/"></head><body><a id=a href="x">x</a></body>');
  e.configureNetwork(new NetworkPolicy('https://app.example/doc/page','base-url-cache'));
  try{
    assert.equal(e.eval("document.querySelector('#a').href"),'https://app.example/first/x');
    assert.deepEqual(e.eval(`(()=>{
      const first=document.querySelector('base'),a=document.querySelector('#a'),second=document.createElement('base');
      second.href='/second/';document.head.append(second);
      const out=[a.href];document.head.insertBefore(second,first);out.push(a.href);
      second.removeAttribute('href');out.push(a.href);
      second.href='/new-first/';out.push(a.href);second.remove();out.push(a.href);
      first.setAttribute('href','relative/');out.push(a.href);
      history.replaceState({},'','/another/page');out.push(a.href);
      first.remove();out.push(a.href);
      const shadow=document.createElement('div');document.body.append(shadow);
      shadow.attachShadow({mode:'open'}).innerHTML='<base href="https://ignored.example/">';
      const t=document.createElement('template');t.innerHTML='<base href="https://ignored.example/">';
      document.body.append(t);out.push(a.href);
      const detached=document.implementation.createHTMLDocument('inert');
      detached.head.innerHTML='<base href="https://detached.example/">';
      const b=detached.createElement('a');b.href='x';detached.body.append(b);out.push(b.href,a.href);
      document.head.append(document.adoptNode(detached.head.querySelector('base')));out.push(a.href,b.href);
      globalThis.originalLink=a;
      return out;
    })()`),['https://app.example/first/x','https://app.example/second/x','https://app.example/first/x',
      'https://app.example/new-first/x','https://app.example/first/x','https://app.example/doc/relative/x',
      'https://app.example/another/relative/x','https://app.example/another/x','https://app.example/another/x',
      'https://detached.example/x','https://app.example/another/x','https://detached.example/x','x']);
    // URL reflection is an internal browser operation; a page override of
    // querySelector cannot change the document's actual base candidate.
    assert.equal(e.eval("document.querySelector=()=>{throw Error('unexpected selector scan')};originalLink.href"),'https://detached.example/x');
    const snapshot=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snapshot,{pool:false});
    try{
      assert.equal(r.eval('originalLink.href'),'https://detached.example/x');
      r.eval("delete document.querySelector;document.head.innerHTML='<base href=\"/restored/\">'");
      assert.equal(r.eval('originalLink.href'),'https://app.example/restored/x');
      r.loadNativeDocument('<a id=next href="next">next</a>');
      assert.equal(r.eval("document.querySelector('#next').href"),'https://app.example/another/next');
    }finally{r.dispose()}
  }finally{e.dispose()}
});

test('element relative scrollBy uses live geometry and retains clamped scroll across snapshots',async()=>{
 const e=await createEngine({pool:false});
 e.loadNativeDocument('<!doctype html><style>#s {width:80px;height:50px;overflow:auto} #child {width:260px;height:230px}</style><div id="s"><div id="child"></div></div>',{viewport:{width:400,height:300}});
 e.eval("globalThis.sc=document.querySelector('#s');globalThis.child=document.querySelector('#child');globalThis.origin=child.getBoundingClientRect().toJSON()");
 const bounds=e.eval('[sc.scrollWidth-sc.clientWidth,sc.scrollHeight-sc.clientHeight]');
 assert.ok(bounds[0]>=60&&bounds[1]>=60);
 e.eval('sc.scrollBy({left:23,top:37,behavior:"instant"})');
 assert.deepEqual(e.eval('[sc.scrollLeft,sc.scrollTop,origin.x-child.getBoundingClientRect().x,origin.y-child.getBoundingClientRect().y]'),[23,37,23,37]);
 e.eval('sc.scrollBy(-5,100000)');
 assert.deepEqual(e.eval('[sc.scrollLeft,sc.scrollTop]'),[18,bounds[1]]);
 const bytes=e.snapshotFull();e.dispose();
 const r=await restoreEngine(bytes,{pool:false});
 try{
  assert.deepEqual(r.eval('[sc.scrollLeft,sc.scrollTop]'),[18,bounds[1]]);
  r.eval('sc.scrollBy({left:11})');
  assert.deepEqual(r.eval('[sc.scrollLeft,sc.scrollTop]'),[29,bounds[1]]);
  r.eval('sc.scroll({left:0,top:0})');
  assert.deepEqual(r.eval('[sc.scrollLeft,sc.scrollTop]'),[0,0]);
 }finally{r.dispose();}
});

test('inline CSSStyleDeclaration retains priority, valid writes and actual native cascade across restore',async()=>{
  const e=await createEngine({pool:false});
  e.loadNativeDocument('<style>#box {width:41px !important;height:10px}</style><div id="box" style="width:120px !important; width:80px; --Theme: Blue; background-image:url(\'data:x;y\')"></div>');
  try{
    assert.deepEqual(e.eval(`(()=>{
      const b=document.querySelector('#box'),s=b.style;
      globalThis.box=b;globalThis.styleRef=s;
      return [s.getPropertyValue('width'),s.getPropertyPriority('width'),s.getPropertyValue('--Theme'),s.getPropertyValue('--theme'),s.backgroundImage,b.offsetWidth]
    })()`),['120px','important','Blue','','url(\'data:x;y\')',120]);
    assert.deepEqual(e.eval(`(()=>{
      const s=box.style;s.setProperty('width','140px','IMPORTANT');
      s.setProperty('width','10px','invalid');s.setProperty('width','20px !important');
      return [s.width,s.getPropertyPriority('width'),box.offsetWidth,box.getAttribute('style').includes('width: 140px !important')]
    })()`),['140px','important',140,true]);
    const snap=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snap,{pool:false});
    try{
      assert.deepEqual(r.eval('[box.style===styleRef,box.style.getPropertyPriority("width"),box.offsetWidth]'),[true,'important',140]);
      assert.deepEqual(r.eval("box.style.width='160px'; [box.style.getPropertyPriority('width'),box.offsetWidth]"),['',41]);
      assert.deepEqual(r.eval("box.style.cssText='width:180px ! important;opacity:.8;'; [box.style.getPropertyPriority('width'),box.offsetWidth]"),['important',180]);
      assert.deepEqual(r.eval("box.style.removeProperty('width'); [box.style.getPropertyValue('width'),box.style.getPropertyPriority('width'),box.offsetWidth]"),['','',41]);
      r.eval("box.setAttribute('style','width:200px !important');box.removeAttribute('style')");
      assert.deepEqual(r.eval("[box.style.getPropertyValue('width'),box.style.getPropertyPriority('width'),box.offsetWidth]"),['','',41]);
    }finally{r.dispose()}
  }finally{e.dispose()}
});

test('queueMicrotask stays bound to native scheduling when a polyfill replaces Promise and then',async()=>{
  const e=await createEngine({pool:false,clock:()=>0});
  e.eval(`
    globalThis.results=[];
    const nativePromise=Promise;
    nativePromise.prototype.then=function(){throw Error('public then replaced')};
    globalThis.Promise=class ReplacementPromise{
      static resolve(){throw Error('public Promise.resolve replaced')}
    };
    queueMicrotask(()=>{results.push('first');queueMicrotask(()=>results.push('nested'))});
    setTimeout(()=>queueMicrotask(()=>results.push('restored')),0);
  `);
  assert.deepEqual(e.eval('results'),['first','nested']);
  assert.equal(e.eval("(()=>{try{queueMicrotask(1)}catch(e){return e.name}})()"),'TypeError');
  const snap=e.snapshotFull();e.dispose();
  const r=await restoreEngine(snap,{pool:false,clock:()=>0});
  assert.deepEqual(r.eval('results'),['first','nested']);
  r.tick();
  assert.deepEqual(r.eval('results'),['first','nested','restored']);
  r.dispose();
});

test('KeyboardEvent WebIDL attributes are discoverable on the prototype and retain branded state after restore',async()=>{
 const e=await createEngine({pool:false});
 try{
  assert.deepEqual(e.eval("globalThis.k=new KeyboardEvent('keypress',{key:'A',code:'KeyA',charCode:65,shiftKey:true,repeat:true});['key' in KeyboardEvent.prototype,typeof Object.getOwnPropertyDescriptor(KeyboardEvent.prototype,'key').get,k.key,k.code,k.which,k.getModifierState('Shift'),k.repeat]"),[true,'function','A','KeyA',65,true,true]);
  assert.throws(()=>e.eval("'use strict';k.key='B'"),/TypeError/);
  assert.throws(()=>e.eval("Object.getOwnPropertyDescriptor(KeyboardEvent.prototype,'key').get.call({})"),/TypeError/);
  const r=await restoreEngine(e.snapshotFull(),{pool:false});
  try{assert.deepEqual(r.eval('[k.key,k.code,k.which,k.shiftKey,k.repeat]'),['A','KeyA',65,true,true]);}finally{r.dispose();}
 }finally{e.dispose();}
});

test('fragment navigation queues genuine hashchange across restore without host navigation or history-generated events',async()=>{
  let now=10000;
  const e=await createEngine({pool:false,clock:()=>now});
  const policy=new NetworkPolicy('https://app.example/page?q=x%20y#initial','fragment-resume');
  try{
    e.loadNativeDocument('<a id="next" href="#next">Next</a><a id="other" href="https://external.example/#no">Other</a><a id="blank" href="#blank" target="_blank">Blank</a><a id="cancel" href="#cancel">Cancel</a>');
    e.configureNetwork(policy);
    e.eval("history.replaceState({},'','#initial')");
    assert.equal(e.eval("'onhashchange' in window && onhashchange===null"),true);
    e.eval("globalThis.changes=[];globalThis.handler=[];window.addEventListener('hashchange',e=>changes.push([e.oldURL,e.newURL,e instanceof HashChangeEvent,e.target===window,e.bubbles,e.cancelable]));onhashchange=e=>handler.push(e.newURL);document.querySelector('#cancel').onclick=()=>false");
    e.eval("document.querySelector('#other').click();document.querySelector('#blank').click();document.querySelector('#cancel').click()");
    assert.equal(e.eval('location.hash'),'#initial');
    e.eval("location.hash='first';location.hash='first';location.replace('#second')");
    assert.deepEqual(e.eval('[location.href,location.hash,history.length,changes.length,handler.length]'),['https://app.example/page?q=x%20y#second','#second',2,0,0]);
    assert.deepEqual(e.drainNetwork(policy).requests,[]);
    const bytes=e.snapshotFull();e.dispose();
    const r=await restoreEngine(bytes,{pool:false,clock:()=>now});
    try{
      assert.equal(r.eval('changes.length'),0);
      now+=20;r.tick();
      assert.deepEqual(r.eval('changes'),[
        ['https://app.example/page?q=x%20y#initial','https://app.example/page?q=x%20y#first',true,true,false,false],
        ['https://app.example/page?q=x%20y#first','https://app.example/page?q=x%20y#second',true,true,false,false],
      ]);
      assert.deepEqual(r.eval('handler'),['https://app.example/page?q=x%20y#first','https://app.example/page?q=x%20y#second']);
      r.eval("history.pushState({},'','#silent');history.replaceState({},'','#quiet')");
      now+=20;r.tick();assert.equal(r.eval('changes.length'),2);
      r.eval("document.querySelector('#next').click();location.hash=''");
      now+=20;r.tick();
      assert.deepEqual(r.eval('[location.hash,changes.map(e=>e[1].split(\'#\')[1]??null)]'),['',['first','second','next',null]]);
      assert.deepEqual(r.drainNetwork(policy).requests,[]);
    }finally{r.dispose()}
  }finally{e.dispose()}
});

test('ParentNode.replaceChildren moves real nodes, preserves listeners and emits combined records across restore',async()=>{
  const e=await createEngine({pool:false});
  e.loadNativeDocument('<div id=target><button>A</button><span>B</span></div><div id=source><em>C</em></div>');
  try{
    assert.deepEqual(e.eval(`(()=>{
      globalThis.target=document.querySelector('#target');globalThis.button=target.firstChild;globalThis.em=document.querySelector('#source').firstChild;globalThis.count=0;
      button.onclick=()=>count++;
      globalThis.fragment=document.createDocumentFragment();
      fragment.append(document.createTextNode('D'),document.createElement('i'));
      globalThis.records=[];new MutationObserver(ms=>records.push(...ms.map(m=>({removed:m.removedNodes.map(n=>n.nodeName),added:m.addedNodes.map(n=>n.nodeName)})))).observe(target,{childList:true});
      target.replaceChildren(button,em,fragment,'E',button);button.click();
      return [target.textContent,fragment.childNodes.length,document.querySelector('#source').childNodes.length,target.lastChild===button,em.ownerDocument===document,count]
    })()`),['CDEA',0,0,true,true,1]);
    assert.deepEqual(e.eval('records'),[{removed:['BUTTON','SPAN'],added:['EM','#text','I','#text','BUTTON']}]);
    assert.throws(()=>e.eval('target.replaceChildren(document.body)'),/HierarchyRequestError/);
    assert.equal(e.eval('target.textContent'),'CDEA');
    assert.throws(()=>e.eval("document.replaceChildren(document.createElement('html'),document.createElement('html'))"),/HierarchyRequestError/);
    assert.equal(e.eval('target.isConnected'),true);
    const snapshot=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snapshot,{pool:false});
    try{
      assert.deepEqual(r.eval("[target.lastChild===button,target.firstChild===em,target.textContent,count]"),[true,true,'CDEA',1]);
      r.eval("target.replaceChildren(button,'F');button.click()");
      assert.deepEqual(r.eval("[target.firstChild===button,target.textContent,count,records.at(-1)]"),[true,'AF',2,{removed:['EM','#text','I','#text','BUTTON'],added:['BUTTON','#text']}]);
    }finally{r.dispose()}
  }finally{e.dispose()}
});
