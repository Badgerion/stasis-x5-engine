import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { compile } from 'svelte/compiler';
import { createEngine, NetworkPolicy, moduleResolverHostEntry } from '../src/index.js';

// Actual production distributions, not reimplementations of their component engines.
// Each app holds private reactive state, a pending fetch closure, and live geometry.
const sources = {
  react: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    function App(){
      const [n,setN]=useState(0),[status,setStatus]=useState('idle');
      function load(){setStatus('loading');fetch('/items').then(r=>r.json()).then(v=>setStatus(v.label));}
      return React.createElement('section',null,
        React.createElement('button',{id:'count',style:{width:(100+n*10)+'px'},onClick:()=>setN(x=>x+1)},String(n)),
        React.createElement('button',{id:'load',onClick:load},'Load'),
        React.createElement('p',{id:'status'},status));
    }
    createRoot(document.querySelector('#app')).render(React.createElement(App));
  `,
  vue: `
    import {createApp,ref,h} from 'vue';
    createApp({setup(){
      const n=ref(0),status=ref('idle');
      function load(){status.value='loading';fetch('/items').then(r=>r.json()).then(v=>status.value=v.label);}
      return ()=>h('section',null,[
        h('button',{id:'count',style:{width:(100+n.value*10)+'px'},onClick:()=>n.value++},String(n.value)),
        h('button',{id:'load',onClick:load},'Load'),h('p',{id:'status'},status.value)]);
    }}).mount('#app');
  `,
  svelte: `
    import {mount} from 'svelte';
    import App from 'stasis-test:App.svelte';
    mount(App,{target:document.querySelector('#app')});
  `,
};
const component = `
<script>
  let n=$state(0), status=$state('idle');
  function load(){status='loading';fetch('/items').then(r=>r.json()).then(v=>status=v.label);}
</script>
<section>
  <button id="count" style:width={(100+n*10)+'px'} onclick={()=>n++}>{n}</button>
  <button id="load" onclick={load}>Load</button>
  <p id="status">{status}</p>
</section>
`;
async function bundle(name) {
  const result = await build({
    stdin:{ contents:sources[name], resolveDir:process.cwd(), loader:'js' },
    platform:'browser',format:'iife',bundle:true,write:false,minify:true,
    target:'es2022',define:{'process.env.NODE_ENV':'"production"'},
    conditions:['browser','production'],
    plugins:[{name:'svelte-fixture',setup(b){
      b.onResolve({filter:/^stasis-test:App\.svelte$/},()=>({path:'App.svelte',namespace:'fixture'}));
      b.onLoad({filter:/.*/,namespace:'fixture'},()=>({
        contents:compile(component,{generate:'client',dev:false,filename:'App.svelte'}).js.code,
        loader:'js',resolveDir:process.cwd()
      }));
    }}],
  });
  return result.outputFiles[0].text;
}
const read = tab => tab.eval(`({
  count:document.querySelector('#count')?.textContent,
  status:document.querySelector('#status')?.textContent,
  width:document.querySelector('#count')?.getBoundingClientRect().width
})`);
async function settle(tab,condition) {
  for(let i=0;i<40;i++){
    let state=read(tab);
    if(condition(state))return state;
    await new Promise(r=>setTimeout(r,10));
    tab.tick();
  }
  assert.fail('app did not settle: '+JSON.stringify(read(tab)));
}
for (const framework of Object.keys(sources)) {
  test(`${framework} production bundle survives async state, DOM and geometry across OS process`,{timeout:30000},async()=>{
    const code=await bundle(framework);
    const dir=mkdtempSync(join(tmpdir(),'stasis-framework-'));
    const file=join(dir,'snapshot.bin');
    const policy=new NetworkPolicy('https://app.example/','framework-'+framework);
    const tab=await createEngine({pool:false});
    try{
      tab.loadNativeDocument('<!doctype html><style>body{margin:0}button{display:block;height:30px}</style><main id="app"></main>',{viewport:{width:800,height:500}});
      tab.configureNetwork(policy);
      tab.eval(code);
      assert.deepEqual(await settle(tab,s=>s.count==='0'),{count:'0',status:'idle',width:100});
      tab.eval("globalThis.__testOriginalButton=document.querySelector('#count'); __testOriginalButton.click()");
      await settle(tab,s=>s.count==='1');
      tab.eval("document.querySelector('#count').click()");
      await settle(tab,s=>s.count==='2');
      tab.eval("document.querySelector('#load').click()");
      assert.deepEqual(await settle(tab,s=>s.status==='loading'),{count:'2',status:'loading',width:120});
      const requests=tab.drainNetwork(policy).requests;
      assert.equal(requests.length,1);assert.equal(requests[0].url,'https://app.example/items');
      writeFileSync(file,tab.snapshotFull());tab.dispose();
      const child=spawnSync(process.execPath,[fileURLToPath(new URL('./framework-resume-child.mjs',import.meta.url)),file,framework,String(requests[0].sequence)],{encoding:'utf8',timeout:20000});
      assert.equal(child.status,0,child.stderr||child.stdout||String(child.error));
      let result=JSON.parse(child.stdout.trim());assert.notEqual(result.pid,process.pid);
      assert.deepEqual({...result,pid:undefined},{pid:undefined,framework,count:3,status:'restored response',width:130});
    }finally{tab.dispose();rmSync(dir,{recursive:true,force:true});}
  });
}

// Genuine React SSR with a lazy component behind a dehydrated Suspense
// boundary. The real dynamic-script load starts in the next host process;
// the pending promise, React retry scheduler, and SSR node identities survive.
test('React selective hydration resumes a pending external lazy script in a new process',{timeout:30000},async()=>{
  const React=(await import('react')).default;
  const {renderToString}=await import('react-dom/server');
  const h=React.createElement;
  const html='<div id="root">'+renderToString(h('section',null,
    h('button',{id:'outer'},'Outer'),
    h(React.Suspense,{fallback:h('p',null,'Waiting')},h('button',{id:'inner'},'Count 0'))
  ))+'</div>';
  const source=`
    import React,{Suspense,lazy} from 'react';
    import {hydrateRoot} from 'react-dom/client';
    globalThis.React=React;
    const h=React.createElement;
    const Lazy=lazy(()=>new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src='/lazy.js';
      script.onload=()=>resolve({default:globalThis.LazyChild});
      script.onerror=reject;
      document.head.append(script);
    }));
    function App(){return h('section',null,h('button',{id:'outer'},'Outer'),
      h(Suspense,{fallback:h('p',null,'Waiting')},h(Lazy)));}
    hydrateRoot(document.getElementById('root'),h(App));`;
  const code=(await build({
    stdin:{contents:source,resolveDir:process.cwd()},
    bundle:true,minify:true,define:{'process.env.NODE_ENV':'"production"'},
    platform:'browser',format:'iife',write:false
  })).outputFiles[0].text;
  const dir=mkdtempSync(join(tmpdir(),'stasis-selective-hydration-'));
  const file=join(dir,'snapshot.bin');
  let earlyCalls=0;
  const engine=await createEngine({pool:false,host:moduleResolverHostEntry(()=>{earlyCalls++;return null;})});
  try{
    engine.loadNativeDocument(html);
    engine.runScripts([], 'https://example.test/');
    engine.eval(`globalThis.innerOriginal=document.querySelector('#inner');
      globalThis.outerOriginal=document.querySelector('#outer');
      globalThis.errors=[];console.error=(...args)=>errors.push(args.map(String))`);
    engine.eval(code);
    const pending=()=>engine.eval(`({
      outer:Object.keys(outerOriginal).some(k=>k.startsWith('__reactFiber$')),
      inner:Object.keys(innerOriginal).some(k=>k.startsWith('__reactFiber$')),
      dynamicScript:!!document.querySelector('script[src="/lazy.js"]')
    })`);
    // The external loader is intentionally unbound until restoration;
    // stop when React queues the new script but before the next task.
    for(let i=0;i<20&&!pending().dynamicScript;i++){
      engine.tick();
      await new Promise(r=>setTimeout(r,10));
    }
    assert.deepEqual(pending(),{outer:true,inner:false,dynamicScript:true});
    assert.equal(earlyCalls,0);
    writeFileSync(file,engine.snapshotFull());engine.dispose();
    const child=spawnSync(process.execPath,[fileURLToPath(new URL('./react-hydration-child.mjs',import.meta.url)),file],
      {encoding:'utf8',timeout:20000});
    assert.equal(child.status,0,child.stderr||child.stdout||String(child.error));
    const result=JSON.parse(child.stdout.trim());
    assert.notEqual(result.pid,process.pid);
    assert.deepEqual({...result,pid:undefined},{pid:undefined,calls:['https://example.test/lazy.js'],
      outer:true,same:true,hydrated:true,label:'Count 1'});
  }finally{engine.dispose();rmSync(dir,{recursive:true,force:true});}
});
