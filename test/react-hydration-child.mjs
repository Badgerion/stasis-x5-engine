import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { restoreEngine, moduleResolverHostEntry } from '../src/index.js';

// The lazy source is explicitly captured and authorized by URL, just as
// a public JS bundle would be. No React internal callbacks are invoked.
const calls=[];
const host=moduleResolverHostEntry(url=>{
  calls.push(url);
  if(url!=='https://example.test/lazy.js')return null;
  return `globalThis.LazyChild=function(){
    const [n,setN]=React.useState(0);
    return React.createElement('button',{id:'inner',onClick:()=>setN(n+1)},'Count '+n)
  }`;
});
const engine=await restoreEngine(readFileSync(process.argv[2]),{pool:false,host});
const state=()=>engine.eval(`({
  outer:outerOriginal===document.querySelector('#outer'),
  same:innerOriginal===document.querySelector('#inner'),
  hydrated:Object.keys(innerOriginal).some(k=>k.startsWith('__reactFiber$')),
  label:innerOriginal.textContent
})`);
try{
  assert.deepEqual(state(),{outer:true,same:true,hydrated:false,label:'Count 0'});
  for(let i=0;i<40&&!state().hydrated;i++){
    engine.tick();
    await new Promise(r=>setTimeout(r,10));
  }
  assert.deepEqual(state(),{outer:true,same:true,hydrated:true,label:'Count 0'});
  assert.deepEqual(calls,['https://example.test/lazy.js']);
  engine.eval('document.querySelector("#inner").click()');
  for(let i=0;i<20&&state().label!=='Count 1';i++){
    engine.tick();
    await new Promise(r=>setTimeout(r,10));
  }
  assert.deepEqual(state(),{outer:true,same:true,hydrated:true,label:'Count 1'});
  assert.deepEqual(engine.eval('errors'),[]);
  console.log(JSON.stringify({pid:process.pid,calls,...state()}));
}finally{engine.dispose();}
