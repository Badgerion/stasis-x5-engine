import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createEngine,restoreEngine} from '../src/index.js';

test('DOM collections retain live membership, static selectors and exact identity in a cold process',async()=>{
  const e=await createEngine({pool:false});
  e.loadNativeDocument('<main id="root"><span id="first" class="item"></span>text<input name="named" class="item"><i id="length"></i></main>');
  try{
    assert.deepEqual(e.eval(`(()=>{
      globalThis.root=document.getElementById('root');
      globalThis.kids=root.children;globalThis.nodes=root.childNodes;
      globalThis.staticList=root.querySelectorAll('.item');
      globalThis.tags=root.getElementsByTagName('*');globalThis.classes=root.getElementsByClassName('item');
      globalThis.named=document.getElementsByName('named');
      globalThis.original=kids.item(0);globalThis.field=kids.item(1);
      const ns=document.createElementNS('urn:foreign','tag');ns.setAttributeNS('urn:foreign','id','spoof');ns.setAttributeNS(null,'id','foreign-id');ns.setAttribute('name','foreign-name');root.append(ns);
      let constructorError=false,brandError=false;
      try{new HTMLCollection()}catch(e){constructorError=e instanceof TypeError}
      try{HTMLCollection.prototype.item.call([],0)}catch(e){brandError=e instanceof TypeError}
      return [kids instanceof HTMLCollection,nodes instanceof NodeList,staticList instanceof NodeList,tags instanceof HTMLCollection,classes instanceof HTMLCollection,named instanceof NodeList,
        kids===root.children,nodes===root.childNodes,Array.isArray(nodes),Object.prototype.toString.call(kids),constructorError,brandError,
        kids.length,nodes.length,staticList.length,classes.length,named.length,kids.namedItem('length')===kids.item(2),typeof kids.length,kids.namedItem('foreign-id')===ns,kids.namedItem('foreign-name'),kids.namedItem('spoof'),kids.named===field,
        Object.keys(kids),Object.getOwnPropertyNames(kids),Reflect.set(kids,'0',ns),Reflect.deleteProperty(kids,'0'),nodes.item(999),typeof nodes[999]]
    })()`),[true,true,true,true,true,true,true,true,false,'[object HTMLCollection]',true,true,4,5,2,2,1,true,'number',true,null,null,true,['0','1','2','3'],['0','1','2','3','first','named','foreign-id'],false,false,null,'undefined']);
    e.eval(`original.remove();field.id='new-name';field.setAttribute('name','changed');const newNode=document.createElement('b');newNode.className='item';newNode.id='second';root.prepend(newNode);globalThis.iter=nodes.values();globalThis.firstIter=iter.next().value;`);
    assert.deepEqual(e.eval(`[kids.item(0).id,staticList[0]===original,staticList.length,classes.length,named.length,kids.namedItem('named'),kids.namedItem('changed')===field,firstIter.id]`),['second',true,2,2,0,null,true,'second']);
    const snapshot=e.snapshotFull();e.dispose();
    const cold=spawnSync(process.execPath,['--input-type=module','-e',`
      import fs from 'node:fs';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
      const r=await restoreEngine(fs.readFileSync(0),{pool:false});
      try{console.log(JSON.stringify(r.eval(\`(()=>{
        const proof=[kids===root.children,nodes===root.childNodes,staticList[0]===original,kids.item(0)===firstIter,iter.next().value.nodeType,classes.length,named.length,tags.length];
        root.replaceChildren(field,original,'fresh');original.id='returned';field.className='';field.setAttribute('name','named');
        proof.push(kids.length,nodes.length,kids.item(1)===original,kids.returned===original,classes.length,named.item(0)===field,staticList.item(0)===original,staticList.item(1)===field,tags.length,Array.from(nodes,n=>n.nodeType));
        return proof;
      })()\`)))}finally{r.dispose()}
    `],{input:snapshot,encoding:'utf8',maxBuffer:1024*1024});
    assert.equal(cold.status,0,cold.stderr);assert.deepEqual(JSON.parse(cold.stdout),[true,true,true,true,3,2,0,4,2,3,true,true,1,true,true,true,2,[1,1,3]]);
  }finally{e.dispose()}
});

test('sandboxed frames have their own collection interfaces and retained live identity',async()=>{
  const e=await createEngine({pool:false});e.runScripts([],'https://parent.example/');
  try{
    e.eval(`const frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-scripts');frame.srcdoc='<section><i></i></section><script>globalThis.saved=document.querySelector("section").children;globalThis.original=saved.item(0)</script>';document.body.append(frame)`);
    for(let i=0;i<3;i++)e.tick();
    const id=e.eval('__stasisFrameIds()[0].id');
    assert.deepEqual(e.evalFrame(id,'[saved instanceof HTMLCollection,saved===document.querySelector("section").children,saved.item(0)===original,saved.length]'),[true,true,true,1]);
    const snap=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snap,{pool:false});try{
      assert.deepEqual(r.evalFrame(id,`(()=>{document.querySelector('section').append(document.createElement('b'));return [saved instanceof HTMLCollection,saved===document.querySelector('section').children,saved.item(0)===original,saved.length]})()`),[true,true,true,2]);
    }finally{r.dispose()}
  }finally{e.dispose()}
});

test('bounded live query cache preserves native class matching, SameObject tokens, mutation and cold identity',async()=>{
  const e=await createEngine({pool:false});
  e.loadNativeDocument('<!doctype html><main id="root"><span id="a" class="Item item item"></span><span id="b" class="other"></span></main>');
  try{
    assert.deepEqual(e.eval(`(()=>{globalThis.root=document.getElementById('root');globalThis.a=document.getElementById('a');globalThis.b=document.getElementById('b');globalThis.savedTokens=a.classList;
      globalThis.classes=root.getElementsByClassName('item');globalThis.tags=root.getElementsByTagName('span');globalThis.staticNodes=root.querySelectorAll('.item');
      const initial=[classes.length,classes.item(0)===a,savedTokens===a.classList,savedTokens.length,root.getElementsByClassName('ITEM').length];
      savedTokens.contains=()=>{throw Error('collection must not invoke application-provided classList.contains')};
      initial.push(root.getElementsByClassName('item').length,root.querySelectorAll('.item').length);
      b.setAttributeNS('urn:foreign','x:class','item');initial.push(classes.length);
      b.setAttributeNS(null,'class','item');initial.push(classes.length,classes.item(1)===b);
      a.setAttribute('class','item\\u00a0other');initial.push(classes.length,classes.item(0)===b,root.getElementsByClassName('item\\u00a0other').item(0)===a);
      a.setAttribute('class','item');const attr=a.getAttributeNode('class');attr.value='no';initial.push(classes.length);
      attr.value='item';initial.push(classes.length);for(let i=0;i<80;i++)root.getElementsByTagName('span').length;
      initial.push(__stasisLiveQueryCache.size<=64,__stasisLiveQueryNodes<=32768,classes.length,tags.length);
      const foreign=document.implementation.createDocument('urn:foreign','outer');foreign.adoptNode(a);initial.push(classes.length,tags.length,staticNodes.item(0)===a);
      root.prepend(a);initial.push(classes.length,classes.item(0)===a,tags.length);
      return initial})()`),[1,true,true,2,0,1,1,1,2,true,1,true,true,1,2,true,true,2,2,1,1,true,2,true,2]);
    const snapshot=e.snapshotFull();e.dispose();
    const cold=spawnSync(process.execPath,['--input-type=module','-e',`
      import fs from 'node:fs';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
      const r=await restoreEngine(fs.readFileSync(0),{pool:false});
      try{console.log(JSON.stringify(r.eval(\`(()=>{let before=[savedTokens===a.classList,classes.item(0)===a,classes.length,tags.length,staticNodes.item(0)===a];a.className='fresh';b.remove();before.push(classes.length,tags.length,root.getElementsByClassName('fresh').item(0)===a);
        savedTokens.add('item');before.push(classes.length,classes.item(0)===a,savedTokens===a.classList,staticNodes.item(0)===a);
        return before})()\`)))}finally{r.dispose()}
    `],{input:snapshot,encoding:'utf8',maxBuffer:1024*1024});
    assert.equal(cold.status,0,cold.stderr);assert.deepEqual(JSON.parse(cold.stdout),[true,true,2,2,true,0,1,true,1,true,true,true]);
  }finally{e.dispose()}
});

test('live cache clears on native document transfer and quirks class matching is ASCII-insensitive',async()=>{
 const e=await createEngine({pool:false});
 try{
   e.loadNativeDocument('<!doctype html><p class="Mixed">old</p>');
   assert.deepEqual(e.eval(`globalThis.old=document.getElementsByClassName('mixed');globalThis.all=document.getElementsByTagName('p');[old.length,all.length]`),[0,1]);
   e.loadNativeDocument('<p class="Mixed">new</p><p class="MIXED"></p>');
   assert.deepEqual(e.eval(`[document.compatMode,old.length,all.length,old.item(0).textContent]`),['BackCompat',2,2,'new']);
 }finally{e.dispose()}
});
