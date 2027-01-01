import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createEngine,restoreEngine,NetworkPolicy,moduleResolverHostEntry} from '../src/index.js';

const purify=fs.readFileSync(new URL('../node_modules/dompurify/dist/purify.js',import.meta.url),'utf8');

test('native DOMParser builds inert HTML5 trees with actual detached ownership, foreign namespaces and templates',async()=>{
  const requests=[];
  const host=moduleResolverHostEntry(url=>{requests.push(url);return 'globalThis.resourceRan=true;'});
  const e=await createEngine({pool:false,host});
  e.loadNativeDocument('<!doctype html><main id="live">untouched</main>');
  e.configureNetwork(new NetworkPolicy('https://example.test/','parser'));
  try {
    assert.deepEqual(e.eval(`(()=>{
      globalThis.effects=0;customElements.define('test-probe',class extends HTMLElement{constructor(){super();effects++}connectedCallback(){effects++}});
      globalThis.parsed=new DOMParser().parseFromString('<!doctype html><title>Detached &amp; title</title><table><tr><td>&copy;</td></tr></table><svg viewBox="0 0 3 3"><a xlink:href="#s"><path/></a></svg><math><mi>x</mi></math><script src="https://example.test/x.js"></script><link rel="stylesheet" href="https://example.test/x.css"><test-probe></test-probe><div id="host"><template shadowrootmode="open"><button onclick="effects++">inert</button></template></div><button onclick="effects++">inactive</button>','text/html');
      const d=parsed,svg=d.querySelector('svg'),a=svg.firstElementChild,host=d.querySelector('#host'),tpl=host.firstElementChild;
      d.querySelector('body > button').click();d.cookie='bad=1';
      return [d instanceof Document,d.defaultView,d.location,d.contentType,d.doctype.name,d.title,d.body.ownerDocument===d,
        d.getElementsByTagName('tbody').length,d.querySelector('td').textContent,svg.namespaceURI,svg.getAttribute('viewBox'),
        a.getAttributeNS('http://www.w3.org/1999/xlink','href'),a.getAttributeNode('xlink:href').prefix,
        d.getElementsByTagNameNS('http://www.w3.org/1998/Math/MathML','mi').length,host.shadowRoot===null,
        tpl.content.firstChild.ownerDocument===d,tpl.content.firstChild.textContent,d.cookie,effects,document.querySelector('#live').textContent]
    })()`),[true,null,null,'text/html','html','Detached & title',true,1,'©','http://www.w3.org/2000/svg','0 0 3 3','#s','xlink',1,true,true,'inert','',0,'untouched']);
    e.tick();assert.deepEqual(requests,[]);
    const snapshot=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snapshot,{pool:false,host});
    try{
      assert.deepEqual(r.eval(`(()=>{
        const d=parsed,a=d.querySelector('svg').firstElementChild,cloned=d.cloneNode(true);
        const imported=document.importNode(a,true);
        document.body.append(d.querySelector('script'));
        return [d.title,d.defaultView,cloned.querySelector('#host').firstElementChild.content.textContent,
          imported.namespaceURI,imported.getAttributeNS('http://www.w3.org/1999/xlink','href'),effects]
      })()`),['Detached & title',null,'inert','http://www.w3.org/2000/svg','#s',0]);
      r.tick();assert.deepEqual(requests,[]);assert.equal(r.eval('typeof resourceRan'),'undefined');
    }finally{r.dispose()}
  }finally{e.dispose()}
});

test('XML MIME types preserve qualified names, namespace scopes and syntax error isolation across restoration',async()=>{
  const e=await createEngine({pool:false});
  try{
    assert.deepEqual(e.eval(`(()=>{
      globalThis.xml=new DOMParser().parseFromString('<?xml version="1.0"?><root xmlns="urn:a" xmlns:p="urn:p" a="x&amp;y"><?target payload?><p:Child p:Attr="42"><![CDATA[a<q>]]></p:Child><inner xmlns=""><leaf/></inner></root>','text/xml');
      const d=xml,c=d.documentElement.children[0],leaf=d.documentElement.children[1].firstElementChild;
      const made=document.implementation.createDocument('urn:m','m:Thing',document.implementation.createDocumentType('Thing','',''));
      made.documentElement.innerHTML='<m:Part m:code="v"><![CDATA[test]]></m:Part>';
      const wrong=['<a/><b/>','<a><b></a>','<a p:z="1"/>','<a x="1" x="2"/>','<a>&bogus;</a>','<!DOCTYPE a SYSTEM "https://example.test/entity"><a/>','<a>&#0;</a>','<a xmlns:p="urn:x" xmlns:q="urn:x" p:x="1" q:x="2"/>'].map(s=>new DOMParser().parseFromString(s,'application/xml').documentElement.localName);
      const xhtml=new DOMParser().parseFromString('<html xmlns="http://www.w3.org/1999/xhtml"><head/><body><p>yes</p></body></html>','application/xhtml+xml');
      let unsupported=false,atomic=false;try{new DOMParser().parseFromString('x','text/plain')}catch(e){unsupported=e instanceof TypeError}
      try{made.documentElement.innerHTML='<m:wrong>'}catch(e){atomic=made.documentElement.firstElementChild.nodeName==='m:Part'}
      return [d instanceof XMLDocument,d.contentType,d.defaultView,c.nodeName,c.namespaceURI,c.prefix,c.localName,c.getAttributeNS('urn:p','Attr'),c.firstChild instanceof CDATASection,c.textContent,
        d.documentElement.firstChild instanceof ProcessingInstruction,d.documentElement.firstChild.target,leaf.namespaceURI,d.getElementsByTagNameNS('urn:p','Child')[0]===c,
        made.doctype.name,made.documentElement.firstElementChild.getAttributeNS('urn:m','code'),xhtml.body.textContent,wrong,unsupported,atomic]
    })()`),[true,'text/xml',null,'p:Child','urn:p','p','Child','42',true,'a<q>',true,'target',null,true,'Thing','v','yes',Array(8).fill('parsererror'),true,true]);
    const snapshot=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snapshot,{pool:false});
    try{
      assert.deepEqual(r.eval(`(()=>{const c=xml.getElementsByTagNameNS('urn:p','Child')[0],copy=xml.cloneNode(true);c.setAttributeNS('urn:p','p:Attr','43');return [xml.contentType,c.getAttributeNS('urn:p','Attr'),copy.getElementsByTagNameNS('urn:p','Child')[0].getAttributeNS('urn:p','Attr'),copy instanceof XMLDocument,copy.documentElement.ownerDocument===copy]})()`),['text/xml','43','42',true,true]);
    }finally{r.dispose()}
  }finally{e.dispose()}
});

test('the real DOMPurify 3.5.1 sanitizer parses, traverses and removes unsafe markup, and remains active in a cold process',async()=>{
  const e=await createEngine({pool:false});
  try{
    e.eval(purify);
    const dangerous='<p>safe</p><img src="x" onerror="globalThis.executed=true"><script>globalThis.executed=true</script><a href="jav&#x61;script:bad()">link</a><svg><a xlink:href="javascript:bad()">svg</a></svg><unknown><em>retained</em><img src=x onerror=bad()></unknown><math><mtext><unknown><img src=x onerror=bad()></unknown></mtext></math><template><img src=x onerror=bad()></template>';
    assert.deepEqual(e.eval(`(()=>{
      const dirty=${JSON.stringify(dangerous)};
      globalThis.cleanHTML=DOMPurify.sanitize(dirty,{USE_PROFILES:{html:true,mathMl:true,svg:true},FORBID_TAGS:['script','style']});
      const d=new DOMParser().parseFromString(cleanHTML,'text/html');
      document.body.innerHTML=cleanHTML;
      let badAttr=false;for(const n of d.getElementsByTagName('*'))for(const a of n.attributes)if(/^on/i.test(a.name)||/^javascript:/i.test(a.value))badAttr=true;
      for(const n of document.querySelectorAll('img'))n.dispatchEvent(new Event('error'));
      return [DOMPurify.version,DOMPurify.isSupported,d.querySelector('p').textContent,d.querySelector('em').textContent,d.querySelectorAll('script').length,badAttr,typeof executed,
        cleanHTML.includes('onerror'),cleanHTML.includes('javascript:'),DOMPurify.removed.length>0]
    })()`),['3.5.1',true,'safe','retained',0,false,'undefined',false,false,true]);
    const snap=e.snapshotFull();e.dispose();
    const result=spawnSync(process.execPath,['--input-type=module','-e',`
      import fs from 'node:fs';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
      const r=await restoreEngine(fs.readFileSync(0),{pool:false});
      try{console.log(JSON.stringify(r.eval(\`(()=>{const clean=DOMPurify.sanitize('<h2>after restore</h2><svg onload="bad()"><a href="javascript:bad()">safe</a></svg><unknown><strong>retained</strong></unknown>');document.body.innerHTML=clean;return [DOMPurify.version,DOMPurify.isSupported,document.querySelector('h2').textContent,document.querySelector('strong').textContent,clean.includes('onload'),clean.includes('javascript:')]})()\`)))}finally{r.dispose()}
    `],{input:snap,encoding:'utf8',maxBuffer:1e6});
    assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),['3.5.1',true,'after restore','retained',false,false]);
  }finally{e.dispose()}
});

test('NodeIterator survives mutation without skipping unsafe siblings or restarting the tree',async()=>{
  const e=await createEngine({pool:false});
  try{
    assert.deepEqual(e.eval(`(()=>{
      const d=new DOMParser().parseFromString('<p>first</p><section><span>inside</span></section><img onerror="bad()"><p>last</p>','text/html');
      const it=d.createNodeIterator(d.body,NodeFilter.SHOW_ELEMENT);
      const seen=[];let n;
      for(let j=0;j<12&&(n=it.nextNode());j++){seen.push(n.tagName);if(n.tagName==='SECTION'||n.tagName==='IMG')n.remove();}
      return seen;
    })()`),['BODY','P','SECTION','IMG','P']);
  }finally{e.dispose()}
});
