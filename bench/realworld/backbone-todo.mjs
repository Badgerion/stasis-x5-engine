/* Original official built Backbone TodoMVC application. Cold continuation.
 * python3 bench/realworld/prepare.py backbone-dist
 * node bench/realworld/backbone-todo.mjs freeze|restore (separate processes).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const phase=process.argv[2]||'freeze';
assert(['freeze','restore'].includes(phase));
const dir=path.resolve('realworld-results/backbone-dist');
const capture=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
assert.equal(capture.url,'https://todomvc.com/examples/backbone/dist/');
assert(capture.entries.every(x=>x.kind!=='skipped'));
assert(Object.values(capture.resources).every(x=>x.file&&!x.error));
const host=moduleResolverHostEntry(url=>capture.entries.find(e=>e.src===url)?.code??null);
const policy=new NetworkPolicy(capture.url,'public-backbone-todo');
let e,now;
const artifact=p=>path.join(dir,'actual-backbone-'+p);
function tick(){now+=20;e.tick();for(const r of e.drainNetwork(policy).requests)e.completeNetwork(policy,r.sequence,'denied');}
function pump(n=5){while(n--)tick();}
function state(){return e.eval(`(()=>({
 ready:!!document.querySelector('#appIsReady')&&!!window.appView&&!!app.todos,
 items:Array.from(document.querySelectorAll('.todo-list li')).map(n=>({title:n.querySelector('label')?.textContent,checked:n.querySelector('input.toggle')?.checked,completed:n.classList.contains('completed')})),
 models:window.app?.todos?.map(n=>({title:n.get('title'),completed:n.get('completed')})),
 remaining:document.querySelector('.todo-count strong')?.textContent??null,
 filter:app.TodoFilter,hash:location.hash,selected:document.querySelector('.filters .selected')?.getAttribute('href')??null,
 hidden:Array.from(document.querySelectorAll('.todo-list li')).map(n=>n.classList.contains('hidden')),
 input:document.querySelector('.new-todo')?.value,
 logs:globalThis.__backboneGateLogs||[],
 }))()`);}
function clean(s){assert(s.ready,'original Backbone app not ready');assert(s.logs.every(x=>x.startsWith('error: Script failed: Module source unavailable: https://www.google-analytics.com/analytics.js ')),'unexpected application logs: '+JSON.stringify(s.logs));const errors=e.eval('__stasisTakeUnhandledRejections()');assert.equal(errors.dropped,0);assert.equal(errors.rejections.length,0);}
function add(title){e.eval(`(()=>{const input=document.querySelector('.new-todo');input.focus();input.value=${JSON.stringify(title)};input.dispatchEvent(new InputEvent('input',{bubbles:true,data:${JSON.stringify(title)},inputType:'insertText'}));for(const type of ['keydown','keypress','keyup'])input.dispatchEvent(new KeyboardEvent(type,{bubbles:true,cancelable:true,key:'Enter',code:'Enter',keyCode:13,which:13}));})()`);pump();}
function expected(s,titles,checked,label){console.error(label,JSON.stringify(s));clean(s);assert.deepEqual(s.items,titles.map((title,i)=>({title,checked:checked[i],completed:checked[i]})));assert.deepEqual(s.models,titles.map((title,i)=>({title,completed:checked[i]})));assert.equal(s.remaining,String(checked.filter(x=>!x).length));assert.equal(s.input,'');}
function filter(kind){e.eval(`document.querySelector(${JSON.stringify('.filters a[href="#/'+kind+'"]')}).click()`);pump();const s=state();assert.equal(s.filter,kind);assert.equal(s.hash,'#/'+kind);assert.equal(s.selected,'#/'+kind);return s;}
const firstTitle='Stasis local first task',secondTitle='Stasis local second task';
try{
 if(phase==='freeze'){
  now=Date.now();e=await createEngine({host,clock:()=>now,pool:false});
  e.loadNativeDocument(fs.readFileSync(capture.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:capture.styles});
  e.configureNetwork(policy);e.eval("globalThis.__backboneGateLogs=[];for(const k of ['error','warn'])console[k]=(...a)=>{if(__backboneGateLogs.length<20)__backboneGateLogs.push(k+': '+a.map(x=>String(x)+(x?.stack?' '+String(x.stack):'')).join(' ').slice(0,1200))};document.readyState='loading'");
  e.runScripts(capture.entries,capture.url);
  console.error('scripts',JSON.stringify(e.eval('__stasisScriptResults')));
  assert(e.eval('__stasisScriptResults.every(x=>x.status==="ok")'),'original script failed');
  e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");pump(12);
  const ready=state();console.error('boot',JSON.stringify(ready));clean(ready);assert.deepEqual(ready.items,[]);
  add(firstTitle);expected(state(),[firstTitle],[false],'created via real input');
  const first=filter('active');assert.deepEqual(first.hidden,[false]);
  e.eval("globalThis.__backboneOriginal={collection:app.todos,view:appView,model:app.todos.at(0),row:document.querySelector('.todo-list li'),input:document.querySelector('.new-todo')}");
  const bytes=e.snapshotFull();fs.writeFileSync(artifact('snapshot.bin'),bytes);
  const saved={state:first,now,pid:process.pid,bytes:bytes.length};fs.writeFileSync(artifact('first.json'),JSON.stringify(saved));console.log('BACKBONE_FREEZE_PASS',JSON.stringify(saved));
 }else{
  const saved=JSON.parse(fs.readFileSync(artifact('first.json'),'utf8'));now=saved.now;
  const t=performance.now();e=await restoreEngine(fs.readFileSync(artifact('snapshot.bin')),{host,clock:()=>now,pool:false});const restoreMs=Math.round(performance.now()-t);
  const cold=state();expected(cold,[firstTitle],[false],'cold checkpoint');assert.deepEqual(cold,saved.state);
  assert.equal(e.eval("__backboneOriginal.collection===app.todos&&__backboneOriginal.view===appView&&__backboneOriginal.model===app.todos.at(0)&&__backboneOriginal.row===document.querySelector('.todo-list li')&&__backboneOriginal.input===document.querySelector('.new-todo')"),true);
  e.eval("document.querySelector('.todo-list li input.toggle').click()");pump();const done=state();expected(done,[firstTitle],[true],'real checkbox completion');assert.deepEqual(done.hidden,[true]);
  assert.deepEqual(filter('completed').hidden,[false]);assert.deepEqual(filter('').hidden,[false]);
  add(secondTitle);const second=state();expected(second,[firstTitle,secondTitle],[true,false],'new task after cold restore');
  assert.equal(e.eval("__backboneOriginal.collection===app.todos&&__backboneOriginal.view===appView&&__backboneOriginal.model===app.todos.at(0)&&__backboneOriginal.row===document.querySelector('.todo-list li')&&__backboneOriginal.input===document.querySelector('.new-todo')"),true);
  console.log('BACKBONE_COLD_PASS',JSON.stringify({before:cold,after:second,restoreMs,originalPid:saved.pid,pid:process.pid}));
 }
}finally{if(e)e.dispose();}
