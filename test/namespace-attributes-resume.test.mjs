import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createEngine} from '../src/index.js';

test('distinct same-name namespace attributes preserve live Attr identity, order and null-namespace reflection across cold restore',async()=>{
  const e=await createEngine({pool:false});
  try{
    assert.deepEqual(e.eval(`(()=>{
      globalThis.meta=document.createElement('meta');document.head.append(meta);
      meta.setAttribute('content','first');globalThis.a=meta.getAttributeNode('content');
      meta.setAttributeNS('urn:test','content','second');globalThis.b=meta.getAttributeNodeNS('urn:test','content');
      globalThis.attributes=meta.attributes;
      meta.setAttributeNS('urn:third','p:content','third');globalThis.c=attributes.item(2);
      // setAttributeNS changes existing ns/local record without replacing
      // its Attr or prefix, even when passed another qualified name.
      meta.setAttributeNS('urn:third','q:content','updated-third');
      b.value='updated-second';
      globalThis.recorded=[];
      new MutationObserver(rs=>recorded.push(...rs.map(r=>[r.attributeName,r.attributeNamespace,r.oldValue]))).observe(meta,{attributes:true,attributeOldValue:true});
      globalThis.filtered=[];
      new MutationObserver(rs=>filtered.push(...rs.map(r=>[r.attributeName,r.attributeNamespace]))).observe(meta,{attributeFilter:['content']});
      meta.content='final-first';b.value='final-second';
      const clone=meta.cloneNode(true),attrClone=b.cloneNode();
      const inert=document.implementation.createHTMLDocument('');
      const imported=inert.importNode(meta,true);
      return [meta.content,meta.getAttribute('content'),meta.getAttributeNS('urn:test','content'),attributes.length,
        attributes[0]===a,attributes[1]===b,attributes.getNamedItemNS('urn:third','content')===c,
        c.name,c.prefix,c.value,meta.getAttributeNames(),clone.isEqualNode(meta),clone.attributes[1]!==b,
        imported.attributes[0].ownerDocument===inert,attrClone.namespaceURI,attrClone.value,attrClone.ownerElement]
    })()`),['final-first','final-first','final-second',3,true,true,true,'p:content','p','updated-third',['content','content','p:content'],true,true,true,'urn:test','final-second',null]);
    e.tick();
    assert.deepEqual(e.eval('recorded'),[['content',null,'first'],['content','urn:test','updated-second']]);
    assert.deepEqual(e.eval('filtered'),[['content',null]]);
    const snapshot=e.snapshotFull();e.dispose();
    const result=spawnSync(process.execPath,['--input-type=module','-e',`
      import fs from 'node:fs';import assert from 'node:assert/strict';
      import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
      const r=await restoreEngine(fs.readFileSync(0),{pool:false});try{
        assert.equal(r.eval("meta===document.querySelector('meta')&&meta.attributes===attributes&&attributes[0]===a&&attributes[1]===b&&attributes[2]===c"),true);
        assert.deepEqual(r.eval(\`(()=>{
          meta.removeAttribute('content');
          const after=[meta.getAttribute('content'),meta.content,meta.getAttributeNS(null,'content'),a.ownerElement,a.value,attributes[0]===b];
          meta.content='new-first';
          const newAttr=meta.getAttributeNodeNS(null,'content');
          const replacement=document.createAttributeNS('urn:test','z:content');replacement.value='replacement';
          const replaced=attributes.setNamedItemNS(replacement);
          meta.removeAttributeNode(c);
          return [after,meta.getAttribute('content'),meta.content,attributes.length,attributes[0]===replacement,
            attributes[1]===newAttr,replaced===b,b.ownerElement,b.value,c.ownerElement,c.value,
            replacement.ownerElement===meta,meta.getAttributeNS('urn:test','content')]
        })()\`),[['final-second','',null,null,'final-first',true],'new-first','new-first',2,true,true,true,null,'final-second',null,'updated-third',true,'replacement']);
        r.tick();
        assert.equal(r.eval("recorded.some(r=>r[0]==='content'&&r[1]==='urn:test'&&r[2]==='final-second')"),true);
      }finally{r.dispose()}
    `],{input:snapshot,encoding:'utf8',maxBuffer:1024*1024,timeout:35000});
    assert.equal(result.status,0,result.stderr);
  }finally{e.dispose()}
});
