import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createEngine} from '../src/index.js';

test('pinned Webref simple HTML interfaces: native tree, parser, reflection and WebIDL brands',async()=>{
  const e=await createEngine({pool:false});
  try{
    e.loadNativeDocument('<!doctype html><html version="old"><head><meta name="demo" http-equiv="header" content="alpha" media="screen"></head><body><h2 align="left">H</h2><data value="stored">data</data><time datetime="2026-06-01">date</time></body></html>');
    assert.deepEqual(e.eval(`(()=>{
      const node=document.querySelector('meta');
      globalThis.originalMeta=node;
      return [node instanceof HTMLMetaElement,node instanceof HTMLElement,node.constructor===HTMLMetaElement,
        Object.prototype.toString.call(node),node.name,node.httpEquiv,node.content,node.media,node.scheme,
        document.documentElement instanceof HTMLHtmlElement,document.documentElement.version,
        document.head instanceof HTMLHeadElement,document.querySelector('h2') instanceof HTMLHeadingElement,
        document.querySelector('data') instanceof HTMLDataElement,document.querySelector('time').dateTime,
        document.querySelector('h2').align,document.querySelector('data').value]
    })()`),[true,true,true,'[object HTMLMetaElement]','demo','header','alpha','screen','',true,'old',true,true,true,'2026-06-01','left','stored']);
    assert.deepEqual(e.eval(`(()=>{
      const m=originalMeta,d=Object.getOwnPropertyDescriptor(HTMLMetaElement.prototype,'content');
      const fail=fn=>{try{fn();return false}catch(e){return e instanceof TypeError}};
      globalThis.reflectionChanges=[];
      new MutationObserver(rs=>reflectionChanges.push(...rs.map(r=>[r.attributeName,r.oldValue]))).observe(m,{attributes:true,attributeOldValue:true});
      m.content={toString(){return 'beta'}};
      const beta=m.getAttribute('content');m.setAttribute('CONTENT','gamma');
      const gamma=m.content;m.removeAttribute('content');const blank=m.content;m.content=null;
      m.httpEquiv='refresh';m.media='';m.scheme='text';m.name='other';
      const font=document.createElement('font'),hr=document.createElement('hr');
      font.color=null;font.face=null;hr.noShade='yes';const present=hr.getAttribute('noshade');
      hr.noShade=0;
      return [beta,gamma,blank,m.content,m.getAttribute('http-equiv'),m.getAttribute('media'),m.scheme,m.name,
        font.color,font.face,present,hr.hasAttribute('noshade'),
        d.enumerable,d.configurable,typeof d.get,typeof d.set,
        fail(()=>new HTMLMetaElement()),fail(()=>d.get.call({})),fail(()=>d.set.call(Object.create(HTMLMetaElement.prototype),'x')),
        fail(()=>{m.content=Symbol('bad')}),m.content]
    })()`),['beta','gamma','','null','refresh','','text','other','','null','',false,true,true,'function','function',true,true,true,true,'null']);
    e.tick();
    assert.deepEqual(e.eval("reflectionChanges.filter(r=>r[0]==='content')"),[['content','alpha'],['content','beta'],['content','gamma'],['content',null]]);
    assert.deepEqual(e.eval(`(()=>{
      const ns='http://www.w3.org/1999/xhtml',d=document.implementation.createHTMLDocument('');
      d.head.innerHTML='<meta content="inert">';
      const a=d.head.firstChild,copy=document.importNode(a,true);
      const adopt=document.adoptNode(a);
      const nsMeta=document.createElementNS(ns,'x:meta'),svgMeta=document.createElementNS('http://www.w3.org/2000/svg','meta');
      const upper=document.createElementNS(ns,'META'),xml=new DOMParser().parseFromString('<meta/>','application/xml');
      const clone=nsMeta.cloneNode(true),upperCopy=upper.cloneNode();
      return [a instanceof HTMLMetaElement,copy instanceof HTMLMetaElement,copy!==a,adopt===a,
        a.ownerDocument===document,copy.content,a.content,
        nsMeta instanceof HTMLMetaElement,nsMeta.prefix,clone instanceof HTMLMetaElement,clone.prefix,
        svgMeta instanceof HTMLMetaElement,xml.documentElement instanceof HTMLMetaElement,upper instanceof HTMLMetaElement,
        upper.localName,upperCopy.localName,document.createElement('META') instanceof HTMLMetaElement]
    })()`),[true,true,true,true,true,'inert','inert',true,'x',true,'x',false,false,false,'META','META',true]);
  }finally{e.dispose()}
});

test('Webref reflected HTML interface brands, identities and separate frame realm survive a new OS process',async()=>{
  const e=await createEngine({pool:false});
  try{
    e.runScripts([],'https://parent.example/');
    e.eval(`document.head.innerHTML='<meta id="primary" content="one">';
      globalThis.primary=document.head.firstChild;
      globalThis.primaryCtor=HTMLMetaElement;
      globalThis.primaryContentGetter=Object.getOwnPropertyDescriptor(HTMLMetaElement.prototype,'content').get;
      globalThis.iframe=document.createElement('iframe');
      iframe.setAttribute('sandbox','allow-scripts');
      iframe.srcdoc='<head><meta content="frame"></head><body>x</body>';
      document.body.appendChild(iframe);`);
    for(let i=0;i<3;i++)e.tick();
    const id=e.eval('__stasisFrameIds()[0].id');
    assert.equal(e.evalFrame(id,`globalThis.frameMeta=document.querySelector('meta');globalThis.frameCtor=HTMLMetaElement;
      frameMeta instanceof HTMLMetaElement && frameMeta.content==='frame' && typeof HTMLMetaElement==='function'`),true);
    assert.equal(e.eval("iframe.contentWindow.HTMLMetaElement===undefined"),true,'opaque frame does not expose constructors');
    const snapshot=e.snapshotFull();e.dispose();
    const result=spawnSync(process.execPath,['--input-type=module','-e',`
       import fs from 'node:fs';
       import assert from 'node:assert/strict';
       import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
       const r=await restoreEngine(fs.readFileSync(0),{pool:false});
       try {
         assert.equal(r.eval("primary===document.querySelector('meta')&&primaryCtor===HTMLMetaElement&&primaryContentGetter.call(primary)==='one'"),true);
         assert.equal(r.evalFrame(${id},"frameMeta===document.querySelector('meta')&&frameCtor===HTMLMetaElement&&frameMeta.content==='frame'"),true);
         assert.equal(r.eval("primary.content='two';primary.getAttribute('content')"),'two');
         assert.equal(r.evalFrame(${id},"frameMeta.content='updated';frameMeta.getAttribute('content')"),'updated');
         assert.equal(r.eval("primary.content"),'two');
       } finally {r.dispose();}
    `],{input:snapshot,encoding:'utf8',maxBuffer:1024*1024,timeout:35000});
    assert.equal(result.status,0,result.stderr);
  }finally{e.dispose()}
});
