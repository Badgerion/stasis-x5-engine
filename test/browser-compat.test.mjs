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
