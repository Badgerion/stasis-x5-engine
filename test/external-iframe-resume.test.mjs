import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine,restoreEngine,frameResolverHostEntry} from '../src/index.js';
const parent='https://parent.example/index.html',child='https://child.example/app/index.html',next='https://child.example/app/next.html',same='https://parent.example/frame.html';
const headings=[['content-type','text/html; charset=utf-8']];
const capture=(url,html,more={})=>({url,status:200,headers:headings,html,allowScripts:true,...more});
const code=`
  globalThis.state=[];state.push(document.readyState);
  addEventListener("DOMContentLoaded",()=>state.push(document.readyState));
  addEventListener("load",()=>{state.push(document.readyState);parent.postMessage({ready:true,origin,source:document.URL,state},"*")});
  addEventListener("message",e=>{const n=document.querySelector("output");n.textContent=String(Number(n.textContent)+1);parent.postMessage({data:e.data,count:Number(n.textContent),origin:e.origin,source:e.source===parent},e.origin)})
`;
const html='<output>0</output><script>'+code+'</script>';
const pump=(e,n=6)=>{for(let i=0;i<n;i++)e.tick()};
function frameHost(resolver,urls=[child,next,same]){return frameResolverHostEntry(urls,resolver);}
function setup(e){
  e.runScripts([],parent);
  e.eval(`globalThis.events=[];globalThis.frameList=[];globalThis.makeFrame=(src,sandbox)=>{const f=document.createElement('iframe');f.src=src;
    if(sandbox!==undefined)f.setAttribute('sandbox',sandbox);
    f.onload=()=>events.push(['load',frameList.indexOf(f)]);f.onerror=()=>events.push(['error',frameList.indexOf(f)]);
    document.body.append(f);frameList.push(f);return f};
    addEventListener('message',e=>events.push(['message',frameList.findIndex(f=>f.contentWindow===e.source),e.origin,e.data]));`);
}
test('external frame document resolver rejects invalid URLs, unauthorized URLs, embedding policies, redirects and oversized captures before access',()=>{
 let calls=[];
 const good=frameHost(url=>{calls.push(url);return capture(url,'<p>ok</p>')}).__stasisResolveFrameDocument;
 assert.equal(good('https://blocked.example/'),null);assert.deepEqual(calls,[]);
 for(const bad of ['javascript:alert(1)','http://child.example/app/index.html','https://u:p@child.example/app/index.html','https://child.example\\app/index.html','https://child.example/app/index.html\n'])assert.throws(()=>good(bad));
 assert.deepEqual(calls,[]);
 assert.equal(good(child+'#section').url,child);assert.deepEqual(calls,[child]);
 for(const override of [{url:'https://child.example/app/next.html'},{status:302},{headers:[['content-type','text/plain']]},{headers:[...headings,['X-Frame-Options','DENY']]},{headers:[...headings,[' X-Frame-Options','DENY']]},{headers:[...headings,['content-security-policy ','frame-ancestors none']]},{headers:[...headings,['content-security-policy',"frame-ancestors 'none'"]]},{headers:[...headings,['content-disposition','attachment']]},{html:'x'.repeat(513*1024)},{resources:{'https://bad:secret@example.com/x.js':'x'}},{resources:{[child+'#x']:'x'}}]){
   const resolve=frameHost(u=>capture(u,'<p>x</p>',override)).__stasisResolveFrameDocument;
   assert.throws(()=>resolve(child));
 }
 assert.throws(()=>frameResolverHostEntry(['https://u@child.example/'],()=>null));
});
test('approved external frame origins, sandbox origin separation, captured lifecycle, and strict message target matching',async()=>{
 let calls=[];
 const e=await createEngine({pool:false,host:{privateHost:()=>99,...frameHost(u=>{calls.push(u);return capture(u,html);})}});
 try{
   setup(e);assert.equal(e.eval('typeof __stasisResolveFrameDocument'),'undefined');e.eval(`makeFrame(${JSON.stringify(child)});makeFrame(${JSON.stringify(child)},'allow-scripts');makeFrame(${JSON.stringify(same)});makeFrame('https://blocked.example');`);
   pump(e,8);
   const ids=e.eval('__stasisFrameIds()');assert.equal(ids.length,3);assert.ok(ids.every(f=>f.loaded));
   assert.deepEqual(calls,[child,child,same]);
   assert.deepEqual(e.evalFrame(ids[0].id,'[document.URL,origin,location.origin,document.readyState,typeof privateHost,typeof parent.document,typeof __stasisWorkerRead,typeof __stasisResolveFrameDocument]'),[child,'https://child.example','https://child.example','complete','undefined','undefined','undefined','undefined']);
   assert.deepEqual(e.evalFrame(ids[1].id,'[document.URL,origin,location.origin]'),[child,'null','https://child.example']);
   assert.equal(e.evalFrame(ids[2].id,'origin'),'https://parent.example');
   assert.ok(e.eval("frameList.every(f=>f.contentDocument===null)&&frameList[0].contentWindow.document===undefined"));
   assert.ok(e.eval("events.some(x=>x[0]==='error'&&x[1]===3)"));
   const ready=e.eval("events.filter(x=>x[0]==='message'&&x[3].ready)");
   assert.deepEqual(ready.map(x=>[x[1],x[2],x[3].state]),[[0,'https://child.example',['loading','interactive','complete']],[1,'null',['loading','interactive','complete']],[2,'https://parent.example',['loading','interactive','complete']]]);
   e.eval(`frameList[0].contentWindow.postMessage('denied','https://evil.example');frameList[0].contentWindow.postMessage('default');
      frameList[0].contentWindow.postMessage('cross','https://child.example');frameList[1].contentWindow.postMessage('wrongOpaque','https://child.example');
      frameList[1].contentWindow.postMessage('opaque','*');frameList[2].contentWindow.postMessage('same');`);
   pump(e,8);
   const result=e.eval("events.filter(x=>x[0]==='message'&&x[3].count)");
   assert.deepEqual(result.map(x=>[x[1],x[2],x[3].data,x[3].count,x[3].origin,x[3].source]),[[0,'https://child.example','cross',1,'https://parent.example',true],[1,'null','opaque',1,'https://parent.example',true],[2,'https://parent.example','same',1,'https://parent.example',true]]);
   assert.equal(e.evalFrame(ids[0].id,'(()=>{try{localStorage;return false}catch(e){return e.name}})()'),'SecurityError');
   assert.equal(e.evalFrame(ids[0].id,"(()=>{try{document.cookie;return false}catch(e){return e.name}})()"),'SecurityError');
   e.evalFrame(ids[0].id,"globalThis.deniedFetch=null;fetch('https://child.example/data').catch(e=>deniedFetch=e.name)");pump(e);
   assert.equal(e.evalFrame(ids[0].id,'deniedFetch'),'SecurityError');
 }finally{e.dispose();}
});
test('captured classic and module scripts, CSS, delayed DOM lifecycle and inert script policy',async()=>{
 const src='https://child.example/app/main.js',mod='https://child.example/app/entry.js',dep='https://child.example/app/dep.js',css='https://child.example/app/style.css';
 const scriptsHtml='<link rel="stylesheet" href="style.css"><p id="text" onclick="globalThis.clicked=true">text</p><script src="main.js"></script><script type="module" src="entry.js"></script>';
 const body=capture(child,scriptsHtml,{resources:{[src]:'globalThis.steps=[document.readyState,document.currentScript.src];addEventListener("DOMContentLoaded",()=>steps.push("dom-ready"));', [mod]:'import {n} from "./dep.js";steps.push(document.readyState,n);await Promise.resolve();steps.push("module-ready")',[dep]:'export const n=17;'},stylesheets:{[css]:'#text{color:rgb(255,0,0);width:80px}'}});
 const e=await createEngine({pool:false,host:frameHost(u=>u===child?body:capture(u,'<meta http-equiv="Content-Security-Policy" content="script-src none"><button onclick="globalThis.inline=true">x</button><script>globalThis.inline=true</script>'))});
 try{
   setup(e);e.eval(`makeFrame(${JSON.stringify(child)});makeFrame(${JSON.stringify(child)},'');makeFrame(${JSON.stringify(next)});`);
   pump(e,12);const ids=e.eval('__stasisFrameIds()');assert.ok(ids.every(f=>f.loaded));
   assert.deepEqual(e.evalFrame(ids[0].id,'steps'),['loading',src,'interactive',17,'module-ready','dom-ready']);
   assert.equal(e.evalFrame(ids[0].id,"document.querySelector('#text').getBoundingClientRect().width"),80);
   assert.equal(e.evalFrame(ids[1].id,"document.querySelector('#text').click();typeof clicked+':'+typeof steps"),'undefined:undefined');
   assert.equal(e.evalFrame(ids[2].id,"document.querySelector('button').click();typeof inline"),'undefined');
 }finally{e.dispose();}
});
test('default-denied frame, stable cold restore, self navigation, stale proxy, and changed host allowlist on restore',async()=>{
 const noHost=await createEngine({pool:false});
 try{setup(noHost);noHost.eval(`makeFrame(${JSON.stringify(child)})`);pump(noHost);assert.deepEqual(noHost.eval('__stasisFrameIds()'),[]);assert.equal(noHost.eval('frameList[0].contentWindow'),null);}finally{noHost.dispose();}
 let calls=[];
 const host=frameHost(u=>{calls.push(u);return capture(u,u===child?html:'<p id="next">next</p>');});
 const dir=mkdtempSync(join(tmpdir(),'stasis-external-frame-'));
 const e=await createEngine({pool:false,host});
 try{
   setup(e);e.eval(`globalThis.current=makeFrame(${JSON.stringify(child)});`);pump(e);
   const id=e.eval('__stasisFrameIds()[0].id');
   e.eval("globalThis.oldProxy=current.contentWindow;oldProxy.postMessage('paused','https://child.example')");
   const file=join(dir,'snapshot.bin');writeFileSync(file,e.snapshotFull());
   const script=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine,frameResolverHostEntry} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
      let calls=[];const host=frameResolverHostEntry([${JSON.stringify(next)}],u=>{calls.push(u);return {url:u,status:200,headers:[['content-type','text/html']],html:'<p id=next>next</p>',allowScripts:true}});
      const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false,host});
      const id=${id};assert.equal(e.eval("oldProxy===current.contentWindow"),true);assert.equal(e.evalFrame(id,"document.querySelector('output').textContent"),'0');
      for(let i=0;i<4;i++)e.tick();assert.equal(e.evalFrame(id,"document.querySelector('output').textContent"),'1');assert.deepEqual(calls,[]);
      e.evalFrame(id,"location.assign('./next.html')");for(let i=0;i<6;i++)e.tick();
      const n=e.eval('__stasisFrameIds()[0].id');assert.notEqual(n,id);assert.equal(e.evalFrame(n,"document.querySelector('#next').textContent"),'next');
      assert.equal(e.eval("oldProxy===current.contentWindow"),false);assert.equal(e.eval("current.getAttribute('src')"),${JSON.stringify(child)});
      assert.throws(()=>e.evalFrame(id,"document.body.textContent"),/iframe context is unavailable/);
      e.eval("oldProxy.postMessage('stale','*');current.src="+JSON.stringify(${JSON.stringify(child)}));for(let i=0;i<4;i++)e.tick();
      assert.deepEqual(calls,[${JSON.stringify(next)}]);assert.equal(e.eval("current.contentWindow"),null);assert.equal(e.eval("events.at(-1)[0]"),'error');
      e.dispose();`;
   const proc=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:30000});assert.equal(proc.status,0,proc.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true})}
});

test('approved frame contentWindow is available before startup; captured source identity and pending lifecycle survive a cold restore',async()=>{
  const calls=[];
  const host=frameHost(url=>{calls.push(url);return capture(url,html);});
  const dir=mkdtempSync(join(tmpdir(),'stasis-frame-early-proxy-'));
  const e=await createEngine({pool:false,host});
  try{
    setup(e);
    // Real browser libraries such as Sandpack retain contentWindow directly
    // after assigning src. No pump (or manually manufactured proxy) occurs.
    e.eval(`globalThis.current=document.createElement('iframe');document.body.append(current);frameList.push(current);
      current.src=${JSON.stringify(child)};
      globalThis.earlyProxy=current.contentWindow;
      globalThis.earlyEvents=[];
      current.onload=()=>earlyEvents.push('load');
      addEventListener('message',ev=>{if(ev.source===earlyProxy)earlyEvents.push(ev.data)});
    `);
    assert.equal(e.eval('earlyProxy!==null&&earlyProxy===current.contentWindow'),true);
    assert.deepEqual(e.eval('earlyEvents'),[]);
    assert.equal(e.eval('__stasisFrameIds()[0].loaded'),false);
    assert.deepEqual(calls,[child]);
    // A failed getter neither exposes a proxy nor dispatches synchronous
    // author-visible error events. Repeated reads cannot reauthorize it.
    e.eval(`globalThis.denied=makeFrame('https://blocked.example/');
      globalThis.deniedError=0;denied.onerror=()=>deniedError++;
    `);
    assert.deepEqual(e.eval('[denied.contentWindow,denied.contentWindow,deniedError]'),[null,null,0]);
    assert.deepEqual(calls,[child]);
    const file=join(dir,'snapshot.bin');writeFileSync(file,e.snapshotFull());
    const script=`import fs from 'node:fs';import assert from 'node:assert/strict';
      import {restoreEngine,frameResolverHostEntry} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
      let calls=0;const host=frameResolverHostEntry([],u=>{calls++;throw Error('unapproved')});
      const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false,host});
      assert.equal(e.eval('earlyProxy===current.contentWindow'),true);
      assert.deepEqual(e.eval('earlyEvents'),[]);
      for(let i=0;i<8;i++)e.tick();
      assert.equal(e.eval('earlyEvents.some(x=>x.ready===true)'),true);
      assert.equal(e.eval('earlyEvents.includes("load")'),true);
      assert.equal(e.eval('deniedError'),1);
      assert.equal(calls,0);
      e.eval('earlyProxy.postMessage("later","https://child.example")');
      for(let i=0;i<6;i++)e.tick();
      assert.equal(e.eval('earlyEvents.some(x=>x.data==="later"&&x.count===1)'),true);
      assert.equal(e.eval('earlyProxy===current.contentWindow'),true);
      e.dispose();`;
    const proc=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:30000});
    assert.equal(proc.status,0,proc.stderr);
  }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('external parent WindowProxy supports write-only replace and inert about:blank retirement',async()=>{
 const calls=[];
 const e=await createEngine({pool:false,host:frameHost(url=>{calls.push(url);return capture(url,html)})});
 try{
   setup(e);e.eval(`globalThis.current=makeFrame(${JSON.stringify(child)});globalThis.firstProxy=current.contentWindow`);
   assert.deepEqual(e.eval('[typeof firstProxy.location.replace,typeof firstProxy.location.href,typeof firstProxy.document]'),
     ['function','undefined','undefined']);
   pump(e);
   e.eval(`firstProxy.location.replace(${JSON.stringify(next)})`);
   assert.equal(e.eval('current.contentWindow!==firstProxy'),true);
   assert.equal(e.eval("current.getAttribute('src')"),child);
   pump(e);
   assert.deepEqual(calls,[child,next]);
   assert.equal(e.evalFrame(e.eval('__stasisFrameIds()[0].id'),'document.URL'),next);
   e.eval(`globalThis.secondProxy=current.contentWindow;
     firstProxy.location.replace('about:blank'); // stale capability cannot retire the new realm
   `);
   assert.equal(e.eval('secondProxy===current.contentWindow'),true);
   e.eval("secondProxy.location.replace('about:blank')");
   assert.equal(e.eval('current.contentWindow'),null);
   pump(e);
   assert.deepEqual(e.eval('__stasisFrameIds()'),[]);
   assert.deepEqual(calls,[child,next]);
   e.eval(`current.src=${JSON.stringify(child)};globalThis.thirdProxy=current.contentWindow`);
   assert.equal(e.eval('thirdProxy!==null&&thirdProxy!==secondProxy'),true);
   pump(e);
   assert.deepEqual(calls,[child,next,child]);
   assert.throws(()=>e.eval("thirdProxy.location.replace('javascript:alert(1)')"),/Only explicitly approved HTTPS|Unsupported module URL/);
   e.eval("thirdProxy.location.replace('https://blocked.example/')");
   assert.equal(e.eval('current.contentWindow'),null);pump(e);
   assert.deepEqual(calls,[child,next,child]);
   assert.equal(e.eval("events.at(-1)[0]"),'error');
 }finally{e.dispose();}
});

test('bounded large captured document data stays outside trusted frame bootstrap and private enrollment stays hidden',async()=>{
 const src='https://child.example/app/large.js';
 const source='/*'+'x'.repeat(430*1024)+'*/globalThis.enrollmentHidden=typeof __stasisFrameWorkerResources;globalThis.counter=1;addEventListener("message",()=>{counter++;parent.postMessage(counter,"*")});';
 const approved=frameHost(u=>capture(u,'<script src="large.js"></script>',{resources:{[src]:source}}));
 const e=await createEngine({pool:false,host:approved});
 try{
  setup(e);e.eval('globalThis.large=makeFrame('+JSON.stringify(child)+')');pump(e,12);
  const id=e.eval('__stasisFrameIds()[0].id');
  assert.equal(e.evalFrame(id,'enrollmentHidden'),'undefined');
  assert.equal(e.evalFrame(id,'counter'),1);
  e.eval('globalThis.savedProxy=large.contentWindow;large.contentWindow.postMessage("advance","*")');
  const bytes=e.snapshotFull(),r=await restoreEngine(bytes,{pool:false,host:approved});
  try{
   assert.equal(r.eval('savedProxy===large.contentWindow'),true);
   assert.equal(r.evalFrame(id,'typeof __stasisFrameWorkerResources'),'undefined');
   pump(r,12);assert.equal(r.evalFrame(id,'counter'),2);
   assert.ok(r.eval('events.some(x=>x[0]==="message"&&x[3]===2)'));
  }finally{r.dispose();}
 }finally{e.dispose();}
 // Preserve original host capture aggregate limit, independently of trusted
 // code capacity or the native table's aggregate worker-data budget.
 const oversized=frameHost(u=>capture(u,'<script src="large.js"></script>',{resources:{[src]:'x'.repeat(513*1024)}}));
 assert.throws(()=>oversized.__stasisResolveFrameDocument(child));
});
