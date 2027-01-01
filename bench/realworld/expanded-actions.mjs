// Strict feature probes for additional unmodified public applications.
// An application that merely boots or restores its HTML is never a pass.
export const expanded = new Set(['2048','backbone','lit','jquery','codemirror','stopwatch','paint','osm','mermaid','markdown','json','play2048','sqljs','sqlite']);
export function state(e,name){
 const expr={
 sqljs:`({editor:typeof editor!=='undefined'&&!!editor?.getValue,rows:Array.from(document.querySelectorAll('.tab-panel .results-content table tr')).map(n=>n.textContent.trim()),resultSets:Array.from(document.querySelectorAll('.tab-panel')).map(n=>({id:n.id,rows:Array.from(n.querySelectorAll('.results-content table tr')).map(r=>r.textContent.trim())})),output:document.querySelector('.tab-panel .results-content')?.textContent.trim().slice(0,1000),error:document.querySelector('#error')?.textContent})`,
 sqlite:`({output:document.querySelector('#output')?.value,disabled:document.querySelector('#btn-shell-exec')?.disabled})`,
 play2048:`({canvas:document.querySelectorAll('canvas').length,root:document.querySelector('#root')?.textContent.slice(0,200)})`,
 '2048':`({game:JSON.parse(localStorage.getItem('gameState')||'null'),tiles:Array.from(document.querySelectorAll('.tile-container .tile')).map(t=>[t.className,t.textContent]),score:document.querySelector('.score-container')?.textContent})`,
 backbone:`({items:Array.from(document.querySelectorAll('.todo-list li')).map(n=>n.textContent.trim()),checkboxes:Array.from(document.querySelectorAll('.todo-list input[type=checkbox]')).map(n=>n.checked)})`,
 lit:`(()=>{const roots=[document];for(let i=0;i<roots.length;i++)for(let n of roots[i].querySelectorAll('*'))if(n.shadowRoot)roots.push(n.shadowRoot);const input=roots.map(r=>r.querySelector("input.new-todo")).find(Boolean);const style=input&&getComputedStyle(input);return {style:style?{fontSize:style.fontSize,paddingLeft:style.paddingLeft,width:input.offsetWidth,height:input.offsetHeight,adopted:roots.reduce((n,r)=>n+(r.adoptedStyleSheets?.length||0),0)}:null,roots:roots.length,items:roots.flatMap(r=>Array.from(r.querySelectorAll('.todo-list li,li.todo,li')).map(n=>n.textContent.trim()).filter(t=>t.includes('Stasis local'))),checkboxes:roots.flatMap(r=>Array.from(r.querySelectorAll('input[type=checkbox].toggle,.todo-list input[type=checkbox]')).map(n=>n.checked)),text:roots.map(r=>r.textContent?.slice(0,300))}})()`,
 jquery:`({value:document.querySelector('#datepicker')?.value,calendar:document.querySelector('#ui-datepicker-div .ui-datepicker-title')?.textContent,days:document.querySelectorAll('#ui-datepicker-div td[data-handler=selectDay]').length})`,
 codemirror:`({ready:typeof editor!=='undefined'&&!!editor?.getValue,value:typeof editor!=='undefined'&&editor?.getValue?editor.getValue():null,history:typeof editor!=='undefined'&&editor?.historySize?editor.historySize():null,rendered:document.querySelectorAll('.CodeMirror-code .CodeMirror-line').length})`,
 stopwatch:`({app:document.querySelector('#app')?.textContent.trim().slice(0,1000),buttons:Array.from(document.querySelectorAll('#app button')).map(x=>[x.textContent.trim(),x.className])})`,
 paint:`({canvas:Array.from(document.querySelectorAll('canvas')).map(c=>[c.width,c.height,c.className]),title:document.title,menus:document.querySelectorAll('[role=menuitem]').length})`,
 osm:`(()=>{const map=document.querySelector('#map'),control=map?.querySelector('[aria-label="Zoom In"]'),hash=location.hash,parts=hash.match(/^#map=(\\d+)\\/([^/]+)\\/([^&]+)/);return {map:map?.className,zoom:parts?Number(parts[1]):null,center:parts?parts.slice(2):null,hash,control:!!control,tileUrls:Array.from(map?.querySelectorAll('.leaflet-tile')||[]).map(n=>n.getAttribute('src')).filter(Boolean).sort(),mapIdentity:!!globalThis.__osmMapOriginal&&__osmMapOriginal===map,controlIdentity:!!globalThis.__osmControlOriginal&&__osmControlOriginal===control}})()`,
 mermaid:`({editor:document.querySelectorAll('.monaco-editor,.cm-editor').length,svg:document.querySelectorAll('svg').length,textarea:document.querySelectorAll('textarea').length})`,
 markdown:`({editor:document.querySelectorAll('.monaco-editor,.cm-editor,.ace_editor').length,editable:document.querySelectorAll('[contenteditable=true],textarea').length,text:document.body.textContent.slice(0,250)})`,
 json:`({editor:document.querySelectorAll('.jse-main,.cm-editor,.ace_editor,.monaco-editor').length,editable:document.querySelectorAll('[contenteditable=true],textarea').length,text:document.body.textContent.slice(0,250)})`
 }[name];return e.eval(expr);
}
export function action(e,name,second,pump){
 const term=JSON.stringify(second?'Stasis local second task':'Stasis local first task');
 if(name==='sqljs'||name==='sqlite'){
  const sql=second?'INSERT INTO stasis_probe VALUES (22); SELECT SUM(n) AS stasis_total FROM stasis_probe;':'CREATE TABLE stasis_probe(n INTEGER); INSERT INTO stasis_probe VALUES (20); SELECT SUM(n) AS stasis_total FROM stasis_probe;';
  if(name==='sqljs'){
   if(!state(e,name).editor)return {why:'SQL editor did not initialize'};
   e.eval(`editor.setValue(${JSON.stringify(sql)});document.querySelector('#execute').click()`);
  }else{
   if(state(e,name).disabled)return {why:'native SQL worker not ready'};
   e.eval(`document.querySelector('#input').value=${JSON.stringify(sql)};document.querySelector('#btn-shell-exec').click()`);
  }
  pump(15);return {sql,after:state(e,name)};
 }
 if(name==='2048'){
  const before=state(e,name);if(!before.game)return {why:'actual game did not initialize'};
  const keys=second?[[40,'ArrowDown'],[39,'ArrowRight'],[38,'ArrowUp'],[37,'ArrowLeft']]:[[37,'ArrowLeft'],[38,'ArrowUp'],[39,'ArrowRight'],[40,'ArrowDown']];
  for(const [code,key] of keys){
   e.eval(`document.body.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:${JSON.stringify(key)},keyCode:${code},which:${code}}))`);
   pump(3);const after=state(e,name);if(JSON.stringify(before.game)!==JSON.stringify(after.game))return {before,after,key};
  }
  return {before,why:'no real keyboard move changed the game'};
 }
 if(name==='backbone'||name==='lit'){
  return e.eval(`(()=>{const roots=[document];for(let i=0;i<roots.length;i++)for(let n of roots[i].querySelectorAll('*'))if(n.shadowRoot)roots.push(n.shadowRoot);const search=q=>roots.map(r=>r.querySelector(q)).find(Boolean);const input=search('input.new-todo,input[placeholder="What needs to be done?"]');if(!input)return {why:'no real todo input'};if(${second})search('.todo-list input[type=checkbox],input.toggle')?.click();input.value=${term};input.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,data:${term}}));input.dispatchEvent(new Event('change',{bubbles:true,composed:true}));for(const type of ['keydown','keypress','keyup'])input.dispatchEvent(new KeyboardEvent(type,{bubbles:true,composed:true,key:'Enter',code:'Enter',keyCode:13,which:13}));return {input:true}})()`);
 }
 if(name==='jquery'){
  e.eval("document.querySelector('#datepicker')?.focus()");pump(2);
  const before=state(e,name);if(!before.days)return {why:'calendar did not open',before};
  if(second){e.eval("document.querySelector('.ui-datepicker-next')?.click()");pump(2)}
  const selected=e.eval(`(()=>{let d=document.querySelectorAll('#ui-datepicker-div td[data-handler=selectDay] a');if(!d.length)return null;const a=d[${second?10:4}]||d[0];let text=a.textContent;a.click();return text})()`);
  return {before,selected,after:state(e,name)};
 }
 if(name==='codemirror'){
  const before=state(e,name);if(!before.ready)return {why:'editor failed to boot'};
  // Official editor commands exercise its live document, history, highlighting,
  // and view. No direct replacement of its DOM or internal model.
  if(second)e.eval('editor.undo()');
  const value=second?'// Stasis second edit\n':'// Stasis first edit\n';
  e.eval(`editor.replaceRange(${JSON.stringify(value)},{line:0,ch:0});editor.setCursor({line:1,ch:0})`);
  pump(2);return {before,after:state(e,name),adapter:'public CodeMirror API'};
 }
 if(name==='osm'){
  const before=state(e,name);
  if(!before.control||!Number.isInteger(before.zoom)||!before.tileUrls.length)return {why:'real map or zoom control did not mount',before};
  const clicked=e.eval(`(()=>{const map=document.querySelector('#map'),button=map?.querySelector('[aria-label="Zoom In"]');
   if(!button)return false;if(!${second}){globalThis.__osmMapOriginal=map;globalThis.__osmControlOriginal=button;}
   button.click();return true})()`);
  // The original Leaflet handler drives the map, hash and tile selection.
  // No private map object is substituted and no remote editing is invoked.
  pump(12);
  return {clicked,before,after:state(e,name)};
 }
 if(name==='stopwatch'){
  return e.eval(`(()=>{const btn=Array.from(document.querySelectorAll('#app button')).find(b=>${second?'/lap|split/i':'/^start$/i'}.test(b.textContent.trim()));if(!btn)return {why:'requested actual stopwatch button missing'};btn.click();return {button:btn.textContent.trim()}})()`);
 }
 // Other broad applications are diagnostic until an actual observable feature
 // can be exercised. Do not manufacture state or label them compatible.
 return {why:'readiness-only diagnostic'};
}
export function outcome(name,f,r){
 if(!f||!r||f.pid===r.pid||r.identity!==true||f.fatal||r.fatal)return false;
 const a=f.appState,b=r.preActionState,c=r.appState;
 if(!a||!b||!c||JSON.stringify(a)!==JSON.stringify(b))return false;
 if(name==='sqljs')return !!(r.editorIdentity&&a.resultSets?.some(t=>JSON.stringify(t.rows)==='["stasis_total","20"]')&&c.resultSets?.some(t=>!a.resultSets.some(old=>old.id===t.id)&&JSON.stringify(t.rows)==='["stasis_total","42"]')&&!a.error&&!c.error);
 if(name==='sqlite')return !!(a.output?.split(/\r?\n/).some(l=>l.trim()==='20')&&c.output?.split(/\r?\n/).some(l=>l.trim()==='42')&&f.action?.sql&&r.action?.sql);
 if(name==='osm'){
   const matchingTiles=x=>x?.tileUrls?.length>=4&&x.tileUrls.every(u=>{try{return new URL(u).pathname.startsWith('/'+x.zoom+'/')}catch(_){return false}});
   const first=f.action?.before;
   return !!(f.action?.clicked&&r.action?.clicked&&first?.control&&first.zoom+1===a.zoom&&a.zoom+1===c.zoom&&
     JSON.stringify(first.center)===JSON.stringify(a.center)&&JSON.stringify(a.center)===JSON.stringify(c.center)&&
     matchingTiles(a)&&matchingTiles(c)&&JSON.stringify(a.tileUrls)!==JSON.stringify(c.tileUrls)&&a.mapIdentity&&r.preActionState.mapIdentity&&
     r.preActionState.controlIdentity&&c.mapIdentity&&c.controlIdentity);
 }
 if(name==='2048')return !!(a.game&&c.game&&f.action?.key&&r.action?.key&&JSON.stringify(a.game)!==JSON.stringify(c.game)&&a.tiles.length&&c.tiles.length&&JSON.stringify(a.tiles)!==JSON.stringify(c.tiles));
 if(name==='lit'&&!(a.style?.fontSize==='24px'&&a.style.paddingLeft==='60px'&&a.style.width>0&&a.style.height>0&&a.style.adopted>0&&c.style?.fontSize==='24px'&&c.style.paddingLeft==='60px'&&c.style.width>0))return false;
 if(name==='backbone'||name==='lit')return a.items?.some(t=>t.includes('Stasis local first task'))&&c.items?.some(t=>t.includes('Stasis local first task'))&&c.items?.some(t=>t.includes('Stasis local second task'))&&c.checkboxes?.[0]===true;
 if(name==='jquery')return !!(f.action?.selected&&r.action?.selected&&a.value&&c.value&&a.value!==c.value);
 if(name==='codemirror')return !!(r.editorIdentity&&a.rendered&&c.rendered&&a.value?.startsWith('// Stasis first edit')&&c.value?.startsWith('// Stasis second edit')&&!c.value.includes('// Stasis first edit')&&a.history?.undo>0&&c.history?.undo>0);
 return false;
}
