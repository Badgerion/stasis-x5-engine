import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,NetworkPolicy,moduleResolverHostEntry} from '../src/index.js';

test('detached HTML document has its own base, tree, events and snapshotable imported/adopted nodes',async()=>{
  const e=await createEngine({pool:false});
  e.loadNativeDocument('<!doctype html><title>Live title</title><main id="box" style="width:133px;height:24px;display:block"></main>');
  e.configureNetwork(new NetworkPolicy('https://app.example/docs/page.html','detached-dom'));
  try{
    assert.deepEqual(e.eval(`(()=>{
      globalThis.detached=document.implementation.createHTMLDocument('Detached & title');
      const d=detached, blank=document.implementation.createHTMLDocument();
      const a=d.createElement('a');a.href='guide';d.body.append(a);
      const originalHref=a.href;
      const base=d.createElement('base');base.href='https://example.test/folder/';d.head.append(base);
      return [document.implementation===document.implementation,document.implementation instanceof DOMImplementation,
        d instanceof Document,d instanceof HTMLDocument,d!==document,d.ownerDocument===null,
        d.documentElement.tagName,d.head.tagName,d.body.tagName,d.body.ownerDocument===d,
        d.doctype instanceof DocumentType,d.doctype.name,d.doctype.ownerDocument===d,d.firstChild===d.doctype,
        d.defaultView===null,d.location===null,d.URL,d.documentURI,d.domain,d.hasFocus(),d.hidden,
        d.compatMode,d.contentType,d.characterSet,d.title,blank.head.querySelector('title')===null,document.title,
        originalHref,d.baseURI,a.href,base.href,d.body.isConnected,d.body.getRootNode()===d]
    })()`),[true,true,true,true,true,true,'HTML','HEAD','BODY',true,true,'html',true,true,
      true,true,'about:blank','about:blank','',false,true,'CSS1Compat','text/html','UTF-8','Detached & title',true,'Live title',
      'guide','https://example.test/folder/','https://example.test/folder/guide','https://example.test/folder/',true,true]);
    assert.deepEqual(e.eval(`(()=>{
      const d=detached;
      document.cookie='live=1';d.cookie='inert=1';
      globalThis.windowHits=0;globalThis.detachedHits=0;
      window.addEventListener('detached-event',()=>windowHits++);
      d.addEventListener('detached-event',()=>detachedHits++);
      d.body.dispatchEvent(new Event('detached-event',{bubbles:true}));
      d.body.innerHTML='<form></form><form></form><section id="source"><button>count</button><template><span>inert</span></template></section>';
      globalThis.source=d.querySelector('#source');
      globalThis.clicks=0;source.querySelector('button').addEventListener('click',()=>clicks++);
      const copied=document.importNode(source,true);
      copied.querySelector('button').click();
      const docCopy=d.cloneNode(true);
      const adopted=document.adoptNode(source);
      const box=document.querySelector('#box');
      const initialWidth=box.getBoundingClientRect().width;
      d.body.append(box);
      const inertWidth=box.getBoundingClientRect().width;
      document.body.append(box);
      document.body.append(adopted);
      adopted.querySelector('button').click();
      return [document.cookie,d.cookie,windowHits,detachedHits,d.forms.length,docCopy!==d,docCopy.defaultView===null,
        docCopy.body.ownerDocument===docCopy,docCopy.title,docCopy.querySelector('#source button').ownerDocument===docCopy,
        copied!==source,copied.ownerDocument===document,copied.querySelector('template').content.firstChild.ownerDocument===document,
        adopted===source,adopted.ownerDocument===document,adopted.querySelector('template').content.firstChild.ownerDocument===document,
        d.querySelector('#source')===null,clicks,initialWidth,inertWidth,box.getBoundingClientRect().width]
    })()`),['live=1','',0,1,2,true,true,true,'Detached & title',true,true,true,true,true,true,true,true,1,133,0,133]);

    assert.deepEqual(e.eval(`(()=>{
      const d=detached, range=d.createRange(), initial=range.startContainer===d&&range.endContainer===d;
      const text=d.createTextNode('abcd');d.body.append(text);
      range.selectNodeContents(text);
      const fragment=range.cloneContents(), rest=text.splitText(2);
      let invalid=false;try{document.body.append(d)}catch(e){invalid=e.name==='HierarchyRequestError'}
      return [initial,fragment.ownerDocument===d,fragment.firstChild.ownerDocument===d,fragment.textContent,
        rest.ownerDocument===d,invalid,d.parentNode===null]
    })()`),[true,true,true,'abcd',true,true,true]);

    // A detached document's dynamic root/body accessors follow the actual tree.
    assert.deepEqual(e.eval(`(()=>{
      const d=detached;const body=d.createElement('body');body.textContent='replacement';
      d.body=body;const replacement=d.body===body;
      body.remove();const absent=d.body===null;
      d.documentElement.append(body);
      return [replacement,absent,d.body===body,d.body.textContent]
    })()`),[true,true,true,'replacement']);
    const snapshot=e.snapshotFull();e.dispose();

    // Restore in a different OS process (no new HTML or library bootstrap).
    const {spawnSync}=await import('node:child_process');
    const result=spawnSync(process.execPath,['--input-type=module','-e',`
      import fs from 'node:fs';
      import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
      const r=await restoreEngine(fs.readFileSync(0),{pool:false});
      try { console.log(JSON.stringify(r.eval(\`(()=>{
        detached.body.dispatchEvent(new Event('detached-event',{bubbles:true}));
        source.querySelector('button').click();
        const newForm=detached.createElement('form');detached.body.append(newForm);
        return [detached.title,detached.defaultView===null,detached.body.textContent,detached.forms.length,
          document.querySelector('#source')===source,source.ownerDocument===document,windowHits,detachedHits,clicks,
          newForm.ownerDocument===detached,document.cookie,detached.cookie]
      })()\`))) } finally {r.dispose()}
    `],{input:snapshot,encoding:'utf8',maxBuffer:1024*1024});
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout),['Detached & title',true,'replacement',1,true,true,0,2,2,true,'live=1','']);
  }finally{e.dispose()}
});

test('detached HTML trees cannot trigger ambient script, stylesheet or window load work',async()=>{
  const requested=[];
  const host=moduleResolverHostEntry(url=>{
    requested.push(url);
    if(url==='https://app.example/run.js')return 'globalThis.ran++';
    if(url==='https://app.example/theme.css')return 'main{height:42px}';
    return null;
  });
  const e=await createEngine({host,pool:false});
  e.loadNativeDocument('<!doctype html><main></main>');
  e.configureNetwork(new NetworkPolicy('https://app.example/page','detached-resources'));
  try{
    e.eval(`
      globalThis.inert=document.implementation.createHTMLDocument();
      inert.body.innerHTML='<script>globalThis.parsedRan=true</script><script src="https://app.example/parsed.js"></script>';
      globalThis.dynamic=inert.createElement('script');dynamic.src='https://app.example/run.js';inert.head.append(dynamic);
      globalThis.css=inert.createElement('link');css.rel='stylesheet';css.href='https://app.example/theme.css';inert.head.append(css);
      const cancelledScript=document.createElement('script');cancelledScript.src='/cancelled.js';document.head.append(cancelledScript);
      inert.head.append(cancelledScript);
      const cancelledLink=document.createElement('link');cancelledLink.rel='stylesheet';cancelledLink.href='/cancelled.css';document.head.append(cancelledLink);
      inert.head.append(cancelledLink);
      globalThis.ran=0;globalThis.windowLoads=0;globalThis.inertLoads=0;
      window.addEventListener('load',()=>windowLoads++);inert.addEventListener('load',()=>inertLoads++);
      inert.close();
    `);
    e.tick();
    assert.deepEqual(requested,[]);
    assert.deepEqual(e.eval('[ran,windowLoads,inertLoads,typeof parsedRan]'),[0,0,1,'undefined']);
    const snapshot=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snapshot,{host,pool:false});
    try{
      r.tick();
      assert.deepEqual(requested,[]);
      // Deliberate insertion into the active document may request authorized
      // dynamic resources. Fragment-parsed scripts remain permanently inert.
      r.eval(`document.head.append(dynamic,css);for(const s of inert.body.querySelectorAll('script'))document.body.append(s)`);
      r.tick();
      assert.deepEqual(requested,['https://app.example/run.js','https://app.example/theme.css']);
      assert.deepEqual(r.eval('[ran,typeof parsedRan,document.querySelector("main").getBoundingClientRect().height]'),[1,'undefined',42]);
      r.tick();assert.equal(r.eval('ran'),1);
    }finally{r.dispose()}
  }finally{e.dispose()}
});
