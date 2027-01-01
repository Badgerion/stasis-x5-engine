// Strict feature probes for additional unmodified public applications.
// An application that merely boots or restores its HTML is never a pass.
export const expanded = new Set(['2048','backbone','lit','jquery','codemirror','stopwatch','paint','osm','mermaid','markdown','json','play2048','sqljs','sqlite']);
export function state(e,name){
 const expr={
 sqljs:`({editor:typeof editor!=='undefined'&&!!editor?.getValue,rows:Array.from(document.querySelectorAll('.tab-panel .results-content table tr')).map(n=>n.textContent.trim()),resultSets:Array.from(document.querySelectorAll('.tab-panel')).map(n=>({id:n.id,rows:Array.from(n.querySelectorAll('.results-content table tr')).map(r=>r.textContent.trim())})),output:document.querySelector('.tab-panel .results-content')?.textContent.trim().slice(0,1000),error:document.querySelector('#error')?.textContent})`,
 sqlite:`({output:document.querySelector('#output')?.value,disabled:document.querySelector('#btn-shell-exec')?.disabled,ready:!!globalThis.SqliteFiddle&&!Object.hasOwn(SqliteFiddle._msgMap,'fiddle-ready')&&!!document.querySelector('#sqlite-version-link')?.innerText})`,
 play2048:`({canvas:document.querySelectorAll('canvas').length,root:document.querySelector('#root')?.textContent.slice(0,200)})`,
 '2048':`({game:JSON.parse(localStorage.getItem('gameState')||'null'),tiles:Array.from(document.querySelectorAll('.tile-container .tile')).map(t=>[t.className,t.textContent]),score:document.querySelector('.score-container')?.textContent})`,
 backbone:`({items:Array.from(document.querySelectorAll('.todo-list li')).map(n=>n.textContent.trim()),checkboxes:Array.from(document.querySelectorAll('.todo-list input[type=checkbox]')).map(n=>n.checked)})`,
 lit:`(()=>{const roots=[document];for(let i=0;i<roots.length;i++)for(let n of roots[i].querySelectorAll('*'))if(n.shadowRoot)roots.push(n.shadowRoot);const input=roots.map(r=>r.querySelector("input.new-todo")).find(Boolean);const style=input&&getComputedStyle(input);return {style:style?{fontSize:style.fontSize,paddingLeft:style.paddingLeft,width:input.offsetWidth,height:input.offsetHeight,adopted:roots.reduce((n,r)=>n+(r.adoptedStyleSheets?.length||0),0)}:null,roots:roots.length,items:roots.flatMap(r=>Array.from(r.querySelectorAll('.todo-list li,li.todo,li')).map(n=>n.textContent.trim()).filter(t=>t.includes('Stasis local'))),checkboxes:roots.flatMap(r=>Array.from(r.querySelectorAll('input[type=checkbox].toggle,.todo-list input[type=checkbox]')).map(n=>n.checked)),text:roots.map(r=>r.textContent?.slice(0,300))}})()`,
 jquery:`({value:document.querySelector('#datepicker')?.value,calendar:document.querySelector('#ui-datepicker-div .ui-datepicker-title')?.textContent,days:document.querySelectorAll('#ui-datepicker-div td[data-handler=selectDay]').length})`,
 codemirror:`({ready:typeof editor!=='undefined'&&!!editor?.getValue,value:typeof editor!=='undefined'&&editor?.getValue?editor.getValue():null,history:typeof editor!=='undefined'&&editor?.historySize?editor.historySize():null,rendered:document.querySelectorAll('.CodeMirror-code .CodeMirror-line').length})`,
 stopwatch:`({app:document.querySelector('#app')?.textContent.trim().slice(0,1000),buttons:Array.from(document.querySelectorAll('#app button')).map(x=>[x.textContent.trim(),x.className])})`,
 paint:`(()=>{const c=document.querySelector('canvas.main-canvas');
  const ready=!!c&&globalThis.__stasisScriptResults?.some(s=>s.src?.endsWith('/src/app.js')&&s.status==='ok')&&typeof current_history_node!=='undefined'&&current_history_node.name!=='App Not Loaded Properly - Please send a bug report.';
  if(!ready)return {ready:false,canvas:!!c,menus:document.querySelectorAll('[role=menuitem]').length};
  const r=c.getBoundingClientRect(),ctx=c.getContext('2d'),data=ctx.getImageData(0,0,c.width,c.height).data;
  let hash=2166136261,black=0;
  for(let i=0;i<data.length;i++){hash=Math.imul(hash^data[i],16777619);if(i%4===3&&data[i]===255&&data[i-1]===0&&data[i-2]===0&&data[i-3]===0)black++;}
  let history=0;for(let n=current_history_node;n?.parent;n=n.parent){if(++history>4096)break;}
  const sample=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data);
  return {ready:true,hash:hash>>>0,black,width:c.width,height:c.height,rect:[r.x,r.y,r.width,r.height],
    tool:selected_tool.id,strokeSize:stroke_size,history,historyName:current_history_node.name,
    canvasIdentity:globalThis.__paintCanvasOriginal===c,first:sample(30,16),second:sample(30,40)};
 })()`,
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
   for(let i=0;i<30;i++){const ready=state(e,name);if(ready.ready&&!ready.disabled)break;pump(1);}
   const ready=state(e,name);if(!ready.ready||ready.disabled)return {why:'native SQL worker not ready',ready};
   e.eval(`if(document.body.classList.contains('terminal-mode'))document.querySelector('#terminal-button-placeholder button')?.click();document.querySelector('#input').value=${JSON.stringify(sql)};document.querySelector('#input').selectionStart=document.querySelector('#input').selectionEnd=0;document.querySelector('#btn-shell-exec').click()`);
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
 if(name==='paint'){
  // The actual application reports unsupported WebGL. A user may dismiss
  // that warning and use its real one-pixel Line tool. Do not pretend WebGL
  // works or dispatch through an obscuring warning dialog.
  const dismissed=e.eval(`(()=>{let count=0;
    for(const w of Array.from(document.querySelectorAll('.window'))){
      if(!w.textContent.includes('Failed to get WebGL context'))continue;
      const ok=Array.from(w.querySelectorAll('button')).find(b=>b.textContent.trim()==='OK');
      if(ok){ok.click();count++}
    }
    return count;
  })()`);
  const picked=e.eval(`(()=>{
    if(Array.from(document.querySelectorAll('.window')).some(w=>w.textContent.includes('Failed to get WebGL context')))return false;
    const tool=document.querySelector('.tool[title="Line"]');if(!tool)return false;
    if(selected_tool.id!=='TOOL_LINE')tool.click();
    return selected_tool.id==='TOOL_LINE';
  })()`);
  const before=state(e,name);
  if(!picked||!before.ready||before.tool!=='TOOL_LINE'||before.strokeSize!==1||before.width<64||before.height<64||before.rect?.[2]<=0||before.rect?.[3]<=0)
    return {why:'real paint app or one-pixel Line tool not ready',picked,dismissed,before};
  const stroke=e.eval(`(()=>{
    const c=document.querySelector('canvas.main-canvas'),r=c.getBoundingClientRect(),y=${second?40:16};
    if(!${second})globalThis.__paintCanvasOriginal=c;
    const point=(x,y)=>({pointerId:1,clientX:r.left+(x+0.5)*r.width/c.width,clientY:r.top+(y+0.5)*r.height/c.height});
    const start=point(12,y),end=point(48,y);
    const visible=p=>p.clientX>=0&&p.clientY>=0&&p.clientX<innerWidth&&p.clientY<innerHeight;
    if(!visible(start)||!visible(end))return {pressed:false,why:'canvas stroke outside viewport'};
    __stasisDispatchPointer(c,'pointerdown',start);
    __stasisDispatchPointer(c,'pointermove',end);
    __stasisDispatchPointer(c,'pointerup',point(48,y));
    return {pressed:true,finished:!pointer_active};
  })()`);
  return {before,picked,dismissedWebGLWarnings:dismissed,stroke,after:state(e,name)};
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
 if(name==='sqlite'){const has=(o,n)=>o?.split(/\r?\n/).some(l=>l.trim()===n||l.replace(/^\s*│\s*|\s*│\s*$/g,'').trim()===n);return !!(has(a.output,'20')&&has(c.output,'42')&&f.action?.sql&&r.action?.sql);}
 if(name==='osm'){
   const matchingTiles=x=>x?.tileUrls?.length>=4&&x.tileUrls.every(u=>{try{return new URL(u).pathname.startsWith('/'+x.zoom+'/')}catch(_){return false}});
   const first=f.action?.before;
   return !!(f.action?.clicked&&r.action?.clicked&&first?.control&&first.zoom+1===a.zoom&&a.zoom+1===c.zoom&&
     JSON.stringify(first.center)===JSON.stringify(a.center)&&JSON.stringify(a.center)===JSON.stringify(c.center)&&
     matchingTiles(a)&&matchingTiles(c)&&JSON.stringify(a.tileUrls)!==JSON.stringify(c.tileUrls)&&a.mapIdentity&&r.preActionState.mapIdentity&&
     r.preActionState.controlIdentity&&c.mapIdentity&&c.controlIdentity);
 }
 if(name==='paint'){
   if ([...(f.steps||[]),...(r.steps||[])].some(x=>x.error)||f.before?.scripts?.some(x=>x.status==='error')||f.rejections?.rejections?.length||r.rejections?.rejections?.length)return false;
   const black=v=>JSON.stringify(v)==='[0,0,0,255]',white=v=>JSON.stringify(v)==='[255,255,255,255]';
   const first=f.action?.before;
   return !!(first?.ready&&f.action?.picked&&r.action?.picked&&f.action?.stroke?.pressed&&f.action.stroke.finished&&r.action?.stroke?.pressed&&r.action.stroke.finished&&
     a.canvasIdentity&&b.canvasIdentity&&c.canvasIdentity&&a.history===first.history+1&&c.history===a.history+1&&
     white(first.first)&&white(first.second)&&black(a.first)&&white(a.second)&&black(c.first)&&black(c.second)&&
     first.hash!==a.hash&&a.hash!==c.hash&&a.black>first.black&&c.black>a.black);
 }
 if(name==='2048')return !!(a.game&&c.game&&f.action?.key&&r.action?.key&&JSON.stringify(a.game)!==JSON.stringify(c.game)&&a.tiles.length&&c.tiles.length&&JSON.stringify(a.tiles)!==JSON.stringify(c.tiles));
 if(name==='lit'&&!(a.style?.fontSize==='24px'&&a.style.paddingLeft==='60px'&&a.style.width>0&&a.style.height>0&&a.style.adopted>0&&c.style?.fontSize==='24px'&&c.style.paddingLeft==='60px'&&c.style.width>0))return false;
 if(name==='backbone'||name==='lit')return a.items?.some(t=>t.includes('Stasis local first task'))&&c.items?.some(t=>t.includes('Stasis local first task'))&&c.items?.some(t=>t.includes('Stasis local second task'))&&c.checkboxes?.[0]===true;
 if(name==='jquery')return !!(f.action?.selected&&r.action?.selected&&a.value&&c.value&&a.value!==c.value);
 if(name==='codemirror')return !!(r.editorIdentity&&a.rendered&&c.rendered&&a.value?.startsWith('// Stasis first edit')&&c.value?.startsWith('// Stasis second edit')&&!c.value.includes('// Stasis first edit')&&a.history?.undo>0&&c.history?.undo>0);
 return false;
}
