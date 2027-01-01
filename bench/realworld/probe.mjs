import {cooperativeClock} from './cooperative-clock.mjs';
import {expanded,action as expandedAction,state as expandedState} from './expanded-actions.mjs';
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
import {createNativeLayoutProvider} from '../../src/native-layout.js';
const traceNativeLayout=createNativeLayoutProvider();
const nativeHelper=process.env.STASIS_REALWORLD_NATIVE_LAYOUT_HELPER;
function nativeReference(tree,viewport,extras){const q=spawnSync(nativeHelper,[],{input:JSON.stringify([tree,viewport,extras]),maxBuffer:64*1024*1024,timeout:20000});if(q.status!==0)throw new Error('native layout reference failed: '+String(q.stderr));const d=JSON.parse(q.stdout);if(d.e)throw new Error(d.e);return d.v;}
const [name,phase='freeze']=process.argv.slice(2),dir=path.resolve('realworld-results',name),m=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8')),url=new URL(m.url),docurl=url.href.split('#')[0];
const priorFile=path.join(dir,'freeze.json');
const turnClock=cooperativeClock(phase==='restore'&&fs.existsSync(priorFile)?JSON.parse(fs.readFileSync(priorFile,'utf8')).cooperativeClock:null,{restoring:phase==='restore'});
const mermaidEditorScope=name==='mermaid'&&process.argv.includes('--editor-scope');
const mermaidFirstCheckpoint=name==='mermaid'&&process.argv.includes('--first-editor-checkpoint');
const out={name,phase,mermaidEditorScope,mermaidFirstCheckpoint,url:m.url,pid:process.pid,scriptAssets:m.entries.filter(e=>e.src).length,omittedThirdParty:m.omittedCrossOrigin,modules:[],network:[],steps:[]};
const policy=new NetworkPolicy(docurl,'realworld-'+name);
const excalidrawFontCapture=name==='excalidraw'&&process.argv.includes('--captured-cascadia');
const fontOrigin='https://excalidraw.nyc3.cdn.digitaloceanspaces.com',fontCDN=fontOrigin+'/oss/fonts/CascadiaCode/CascadiaCode-Regular.woff2',fontLocal='https://excalidraw.com/fonts/CascadiaCode/CascadiaCode-Regular.woff2';
const excalHelperURL='https://excalidraw.com/assets/bundler-helpers-CEDABylm.js';
const excalHelper=excalidrawFontCapture?fs.readFileSync(path.join(dir,createHash('sha256').update(excalHelperURL).digest('hex'))):null;
if(excalHelper&&createHash('sha256').update(excalHelper).digest('hex')!=='bd78d1a620bf1b04c63628f59dbd6c934dd2212cc5afef002e1452cc35b577d4')throw Error('Original cached helper hash mismatch');
const fontBytes=excalidrawFontCapture?new Map([[fontCDN,fs.readFileSync(path.join(dir,'cascadia.woff2'))],[fontLocal,fs.readFileSync(path.join(dir,'cascadia-local.woff2'))]]):null;
if(fontBytes){for(const b of fontBytes.values())if(createHash('sha256').update(b).digest('hex')!=='5bce041e0fcce617e35efbc335b1372d27a84acb65fb464c65ff80ab3424a885')throw Error('Original Cascadia capture hash mismatch');policy.allowCorsOrigin(fontOrigin);out.fontCapture={sha256:'5bce041e0fcce617e35efbc335b1372d27a84acb65fb464c65ff80ab3424a885',requests:[]};}
const excalifontCapture=process.argv.includes('--captured-excalifont');
const servedFontURLs=new Set();
if(excalifontCapture){
  if(!fontBytes)throw Error('Excalifont capture scope requires explicit Cascadia capture mode');
  // Exactly seven original requests observed in the app's default font
  // registry, independently captured anonymous with ACAO:*; no other URL.
  const approved={
  "https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Excalifont/Excalifont-Regular-349fac6ca4700ffec595a7150a0d1e1d.woff2": "a0637cff365c7344d2f7a15905a1f74dceaf56b5ac2ff913d150358bed6921f0",
  "https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Excalifont/Excalifont-Regular-3f2c5db56cc93c5a6873b1361d730c16.woff2": "18ea9be1dd6b5a67b057f44eba8e34cb290f88308c272bcf35c79c1a220d0d7b",
  "https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Excalifont/Excalifont-Regular-41b173a47b57366892116a575a43e2b6.woff2": "c96649a5f96e2faa9143ee94e5b590b5afb08092f8d67c67f09cef332d66e4a7",
  "https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Excalifont/Excalifont-Regular-623ccf21b21ef6b3a0d87738f77eb071.woff2": "b004007be100261e58188cf8a0f7e850e997702f35d57110915995cd880e49f1",
  "https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Excalifont/Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2": "e4423b318e11432aff2e6e865e300b7ca270f92321a3f56632268fede01c1b48",
  "https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Excalifont/Excalifont-Regular-b9dcf9d2e50a1eaf42fc664b50a3fd0d.woff2": "b424d16da4398be3e9852857a54ff70e043c8e2ec5c4444dbf7f88d7469b9859",
  "https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Excalifont/Excalifont-Regular-be310b9bcd4f1a43f571c46df7809174.woff2": "4fb8ad69be9aeac5664d99e5aa3a68a27ea40c98943b80387f7cd55c034fcc93"
};
  const manifest=JSON.parse(fs.readFileSync(path.join(dir,'excalifont-captures.json'),'utf8'));
  if(Object.keys(manifest).length!==Object.keys(approved).length)throw Error('Unexpected Excalifont capture count');
  for(const [u,sha] of Object.entries(approved)){
    const item=manifest[u],file=createHash('sha256').update(u).digest('hex')+'.woff2';
    if(!item||item.sha256!==sha||item.file!==file||item.acao!=='*')throw Error('Unexpected Excalifont capture metadata');
    const body=fs.readFileSync(path.join(dir,file));
    if(body.length!==item.bytes||body.length>1024*1024||createHash('sha256').update(body).digest('hex')!==sha)throw Error('Unexpected Excalifont original bytes');
    fontBytes.set(u,body);
  }
  out.fontCapture.excalifontHashes=approved;
}

function fontState(){return e.eval("Array.from(document.fonts||[]).map(f=>[f.family,f.weight,f.status])")}

const nestedWasmMemoryBytes=name==='sqljs'?32*1024*1024:undefined;
if(['svelte','desmos','sqljs','sqlite'].includes(name))policy.allowWorkerNetwork?.();
const compileSvelte=name==='svelte'&&process.env.STASIS_SVELTE_COMPILE==='1';
const earlySvelte=compileSvelte&&process.env.STASIS_SVELTE_EARLY_CHECKPOINT==='1';
const compilerOrigins=['https://data.jsdelivr.com','https://registry.npmjs.org','https://pkg.svelte.dev'];
if(compileSvelte)for(const origin of compilerOrigins)policy.allowCorsOrigin(origin);

let e;
let tracedLayoutCalls=0;
const layoutProvider=process.env.STASIS_REALWORLD_TRACE_LAYOUT==='1'||nativeHelper?((tree,viewport,extras)=>{
 const id=++tracedLayoutCalls, start=performance.now();
 if(process.env.STASIS_REALWORLD_CAPTURE_LAYOUT==='1' && (id<=8||id%20===0))fs.writeFileSync(path.join(dir,'layout-input-'+id+'.json'),JSON.stringify([tree,viewport,extras]));
 if(process.env.STASIS_REALWORLD_TRACE==='1')console.error('native layout begin',id,typeof tree==='string'?'HTML':'live DOM');
 try{return nativeHelper?nativeReference(tree,viewport,extras):traceNativeLayout(tree,viewport,extras)}
 catch(error){fs.writeFileSync(path.join(dir,'failed-layout.json'),JSON.stringify([tree,viewport,extras]));console.error('native layout failure',error?.stack||error);throw error;}
 finally{if(process.env.STASIS_REALWORLD_TRACE==='1')console.error('native layout end',id,Math.round(performance.now()-start)+'ms')}
}):undefined;
function step(label,fn){if(process.env.STASIS_REALWORLD_TRACE==='1')console.error(name,phase,'begin',label);let t=performance.now();try{let v=fn();out.steps.push({label,ms:Math.round(performance.now()-t)});if(process.env.STASIS_REALWORLD_TRACE==='1')console.error(name,phase,'done',label,Math.round(performance.now()-t)+'ms');return v}catch(err){out.steps.push({label,ms:Math.round(performance.now()-t),error:String(err).slice(0,500)});return null}}
function allowed(s){try{let u=new URL(s);return u.origin===url.origin&&u.protocol==='https:'&&!u.username&&!u.password}catch{return false}}
// Only the deployed playground's public package version and tarball reads.
// The same-origin module source gateway above is deliberately unchanged.
function allowedNetwork(s){
 if(allowed(s)){
  // The compiler gate does not require the separate docs-search corpus.
  if(compileSvelte&&new URL(s).pathname==='/content.json')return false;
  return true;
 }
 if(!compileSvelte)return false;
 try{let u=new URL(s);if(u.protocol!=='https:'||u.username||u.password)return false;
  return (u.origin==='https://data.jsdelivr.com'&&u.pathname.startsWith('/v1/packages/npm/')&&u.pathname.endsWith('/resolved'))||
   (u.origin==='https://registry.npmjs.org'&&u.pathname.includes('/-/')&&u.pathname.endsWith('.tgz'))||
   (u.origin==='https://pkg.svelte.dev'&&u.pathname.startsWith('/svelte/'));
 }catch{return false;}
}
const srcs=new Map(m.entries.filter(x=>x.src&&x.code).map(x=>[x.src,x.code]));
let captureBytes=0;
const host=moduleResolverHostEntry(u=>{if(process.env.STASIS_REALWORLD_TRACE==='1')console.error('module',u);
if(!allowed(u)||(name==='mermaid'&&!new URL(u).pathname.startsWith('/_app/immutable/'))||out.modules.length>=(name==='mermaid'&&!mermaidEditorScope?384:120)){out.modules.push({url:u,status:'blocked'});return null}if(srcs.has(u))return srcs.get(u);let f=path.join(dir,createHash('sha256').update(u).digest('hex')),b=fs.existsSync(f)?fs.readFileSync(f):null;if(!b&&phase==='freeze'&&!excalidrawFontCapture){let p=spawnSync('curl',['--proto','=https','--max-time','10','--max-filesize','8388608','-fsS',u],{maxBuffer:8400000,timeout:13000});if(p.status===0&&p.stdout.length){b=p.stdout;fs.writeFileSync(f,b)}}if(b&&name==='mermaid'&&captureBytes+b.length>64*1024*1024){out.modules.push({url:u,status:'byte-budget',bytes:b.length});return null}out.modules.push({url:u,status:b?'ok':'unavailable',bytes:b?.length??0});if(!b)return null;captureBytes+=b.length;let s=b.toString();srcs.set(u,s);return s});
function inspect(){return e.eval("({title:document.title,nodes:document.querySelectorAll('*').length,buttons:Array.from(document.querySelectorAll('button')).slice(0,18).map(b=>({text:b.textContent.trim().slice(0,70),label:b.getAttribute('aria-label'),title:b.getAttribute('title')})),inputs:Array.from(document.querySelectorAll('input,textarea,[contenteditable=true]')).slice(0,12).map(b=>({placeholder:b.getAttribute('placeholder'),class:b.className,aria:b.getAttribute('aria-label')})),canvas:document.querySelectorAll('canvas').length,text:document.body.textContent.replace(/\\s+/g,' ').slice(0,500),scripts:globalThis.__stasisScriptResults||[],logs:globalThis.__probeLogs||[]})")}
function pump(rounds=3){for(let i=0;i<rounds;i++){if(turnClock.clock)turnClock.turn();else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);step('tick',()=>e.tick());let batch=step('drain',()=>e.drainNetwork(policy));if(!batch?.requests?.length)continue;for(let r of batch.requests){let res={url:r.url,method:r.method,sequence:r.sequence};try{if(excalidrawFontCapture){
  if(r.method==='GET'&&r.url===excalHelperURL){
    e.completeNetwork(policy,r.sequence,{status:200,statusText:'OK',headers:[['content-type','application/javascript; charset=utf-8'],['access-control-allow-origin','https://excalidraw.com']],body:excalHelper,url:r.url,redirected:false});
    res.status=200;res.bytes=excalHelper.length;
  }else if(r.method==='GET'&&r.credentials==='omit'&&fontBytes.has(r.url)&&!servedFontURLs.has(r.url)){
    const body=fontBytes.get(r.url);servedFontURLs.add(r.url);e.completeNetwork(policy,r.sequence,{status:200,statusText:'OK',headers:[['content-type','font/woff2'],['access-control-allow-origin',new URL(r.url).origin===fontOrigin?'*':'https://excalidraw.com']],body,url:r.url,redirected:false});
    res.status=200;res.bytes=body.length;out.fontCapture.requests.push({url:r.url,credentials:r.credentials,bytes:body.length});
  }else{res.status='denied';e.completeNetwork(policy,r.sequence,'denied')}
  out.network.push(res);continue;
}if(r.method!=='GET'||!allowedNetwork(r.url)||out.network.length>=(compileSvelte?96:12)){res.status='denied';e.completeNetwork(policy,r.sequence,'denied')}else{let hdr=path.join(dir,'headers.tmp');const cache=path.join(dir,'network-'+createHash('sha256').update(r.url).digest('hex'));let p,hs; if(compileSvelte&&process.env.STASIS_REALWORLD_REUSE_CACHE==='1'&&fs.existsSync(cache+'.body')&&fs.existsSync(cache+'.headers')){p={status:0,stdout:fs.readFileSync(cache+'.body')};hs=fs.readFileSync(cache+'.headers','utf8')}else{p=spawnSync('curl',['--proto','=https','--max-time','15','--max-filesize','4194304','-sS','-H','Origin: '+url.origin,'-D',hdr,r.url],{maxBuffer:4205000,timeout:18000});hs=fs.existsSync(hdr)?fs.readFileSync(hdr,'utf8'):'';if(compileSvelte&&p.status===0){fs.writeFileSync(cache+'.body',p.stdout);fs.writeFileSync(cache+'.headers',hs)}}let last=hs.trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/),match=last.shift()?.match(/^HTTP\/\S+\s+(\d+)\s*(.*)/);if(p.status!==0||!match){res.status='transport-error';e.completeNetwork(policy,r.sequence,'transport-error')}else{let h=last.map(l=>{let j=l.indexOf(':');return j>0?[l.slice(0,j).trim(),l.slice(j+1).trim()]:null}).filter(Boolean);res.status=+match[1];res.bytes=p.stdout.length;e.completeNetwork(policy,r.sequence,{status:+match[1],statusText:match[2],headers:h,body:p.stdout,url:r.url,redirected:false})}}}catch(err){res.error=String(err).slice(0,180);try{e.completeNetwork(policy,r.sequence,'transport-error')}catch{}}out.network.push(res)}}}
function action(second){
 if(expanded.has(name))return expandedAction(e,name,second,pump);
 if(name==='desmos')return e.eval(`(()=>{const c=globalThis.Calc;
  if(!c||typeof c.setExpression!=='function'||typeof c.getExpressions!=='function')return {why:'actual calculator API unavailable'};
  const expression=${JSON.stringify(second?{id:'stasis-second-expression',latex:'y=x+1'}:{id:'stasis-first-expression',latex:'y=x^2'})};
  c.setExpression(expression);
  return {adapter:'published calculator expression API',expression,stored:c.getExpressions().some(x=>x.id===expression.id&&x.latex===expression.latex)};
 })()`);
 if(name==='excalidraw'){
  const point=second?{x:600,y:420}:{x:300,y:180};
  const tool=step('select rectangle tool',()=>e.eval("document.querySelector('[aria-label=Rectangle]')?.click(); true"));
  pump(3);
  const before=step('canvas before rectangle',appState);
  let interaction=step('rectangle pointer-down',()=>e.eval("(()=>{const c=document.querySelector('canvas.interactive');if(!c)return {missing:'canvas'};try{__stasisDispatchPointer(c,'pointerdown',{pointerId:1,clientX:"+point.x+",clientY:"+point.y+"});return {pressed:true}}catch(e){return {error:String(e),stack:String(e.stack).slice(0,1500)}}})()"));
  if(interaction?.pressed){
    pump(1);
    step('rectangle pointer-move',()=>e.eval("(()=>{const c=document.querySelector('canvas.interactive');try{__stasisDispatchPointer(c,'pointermove',{pointerId:1,clientX:"+(point.x+95)+",clientY:"+(point.y+85)+"});return true}catch(e){return {error:String(e),stack:String(e.stack).slice(0,1500)}}})()"));
    pump(2);
    step('rectangle pointer-up',()=>e.eval("(()=>{const c=document.querySelector('canvas.interactive');try{__stasisDispatchPointer(c,'pointerup',{pointerId:1,clientX:"+(point.x+95)+",clientY:"+(point.y+85)+"});return true}catch(e){return {error:String(e),stack:String(e.stack).slice(0,1500)}}})()"));
    pump(6);
  }
  return {tool,interaction,before,after:step('canvas after rectangle',appState)};
 }
 if(name==='calc')return e.eval("(()=>{const a=document.getElementById('sciInPut'),b=document.getElementById('sciOutPut');if(typeof r!=='function')return {why:'calculator function unavailable'};let before=[a.textContent,b.textContent],keys="+JSON.stringify(second?[7,'=']:[2,'+',3,'*'])+";for(const key of keys){let attr=typeof key==='number'?'r('+key+')':\"r('\"+key+\"')\";let button=Array.from(document.querySelectorAll('[onclick]')).find(x=>x.getAttribute('onclick')===attr);if(button)button.click();}let clickResult=[a.textContent,b.textContent];if(JSON.stringify(clickResult)===JSON.stringify(before))for(const key of keys)r(key);return {before,clickResult,after:[a.textContent,b.textContent],adapter:JSON.stringify(clickResult)===JSON.stringify(before)?'call published handler because inline click handler unavailable':'native click'}})()");
 if(name==='w3')return e.eval("(()=>{const a=Array.from(document.querySelectorAll('[role=tab]'));const old=a.findIndex(x=>x.getAttribute('aria-selected')==='true');if(a.length<2)return {old,why:'no tabs'};const next=(old+1)%a.length;a[next].click();return {old,next,selected:a.findIndex(x=>x.getAttribute('aria-selected')==='true'),tabs:a.length}})()");
 if(name==='react')return e.eval("(()=>{const b=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()==='Next');const before=document.body.textContent.match(/\\(\\d+ of \\d+\\)/g)||[];if(!b)return {before,why:'no next'};b.click();const after=document.body.textContent.match(/\\(\\d+ of \\d+\\)/g)||[];return {before,after,changed:JSON.stringify(before)!==JSON.stringify(after)}})()");
 if(['todo','todo-vue','todo-svelte','vue'].includes(name)){if(second)e.eval("document.querySelector('.todo-list input[type=checkbox]')?.click()");let t=JSON.stringify(second?'Stasis local second task':'Stasis local first task');return e.eval("(()=>{const input=document.querySelector('input.new-todo')||document.querySelector('input[placeholder=\"What needs to be done?\"]');const text="+t+";if(!input)return {why:'no todo input'};let setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;if(setter)setter.call(input,text);else input.value=text;input.dispatchEvent(new InputEvent('input',{bubbles:true,data:text,inputType:'insertText'}));input.dispatchEvent(new Event('change',{bubbles:true}));for(const type of ['keydown','keypress','keyup'])input.dispatchEvent(new KeyboardEvent(type,{bubbles:true,key:'Enter',code:'Enter',keyCode:13,which:13}));return {text,added:document.body.textContent.includes(text),items:Array.from(document.querySelectorAll('.todo-list li')).map(el=>el.textContent.trim())}})()")}
 if(name==='hn')return e.eval("(()=>{const a=document.querySelector('input');if(!a)return {why:'no search input'};let text="+JSON.stringify(second?'WebAssembly':'QuickJS')+";let set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;if(set)set.call(a,text);else a.value=text;a.dispatchEvent(new Event('input',{bubbles:true}));a.dispatchEvent(new Event('change',{bubbles:true}));return {text:a.value,results:document.querySelectorAll('article').length}})()");
 return e.eval("({canvas:document.querySelectorAll('canvas').length,editable:document.querySelectorAll('[contenteditable=true]').length,rootText:document.body.textContent.replace(/\\s+/g,' ').slice(0,150)})")
}
function appState(){
 if(expanded.has(name))return expandedState(e,name);
 if(name==='desmos')return e.eval(`(()=>{const c=globalThis.Calc;
  if(!c||typeof c.getExpressions!=='function')return {ready:false,canvases:document.querySelectorAll('canvas').length};
  return {ready:true,expressions:c.getExpressions().map(x=>({id:x.id,type:x.type,latex:x.latex})),
    canvases:document.querySelectorAll('canvas').length,expressionItems:document.querySelectorAll('.dcg-expressionitem').length};
 })()`);
 if(['todo','todo-vue','todo-svelte','vue'].includes(name))return e.eval("({items:Array.from(document.querySelectorAll('.todo-list li')).map(x=>x.textContent.trim()),checkboxes:Array.from(document.querySelectorAll('.todo-list input[type=checkbox]')).map(x=>x.checked)})");
 if(name==='w3')return e.eval("({selected:Array.from(document.querySelectorAll('[role=tab]')).findIndex(x=>x.getAttribute('aria-selected')==='true')})");
 if(name==='react')return e.eval("({gallery:Array.from(document.querySelectorAll('button')).filter(x=>x.textContent.trim()==='Next').map(x=>x.parentElement?.textContent.trim().slice(0,240))})");
 if(name==='hn')return e.eval("({query:document.querySelector('input')?.value,results:Array.from(document.querySelectorAll('article')).slice(0,5).map(a=>a.textContent.trim().slice(0,180))})");
 if(name==='excalidraw')return e.eval("(()=>{const c=document.querySelector('canvas.static');let hash=null,painted=0;if(c){let ctx=c.getContext('2d'),data=ctx.getImageData(0,0,c.width,c.height).data,h=2166136261;for(let i=0;i<data.length;i++){h=Math.imul(h^data[i],16777619);if(i%4===3&&data[i])painted++}hash=h>>>0}let keys=[];for(let i=0;i<localStorage.length;i++)keys.push(localStorage.key(i));const scenes=keys.filter(k=>/excalidraw/i.test(k)).map(k=>{try{let x=JSON.parse(localStorage.getItem(k));return {key:k,elements:Array.isArray(x)?x.length:Array.isArray(x?.elements)?x.elements.length:null}}catch(_){return {key:k}}});return {hash,painted,canvases:document.querySelectorAll('canvas').length,scenes,tool:document.querySelector('[aria-label=Rectangle]')?.getAttribute('aria-pressed')}})()");
 if(name==='calc')return e.eval("({input:document.getElementById('sciInPut')?.textContent,output:document.getElementById('sciOutPut')?.textContent,internal:typeof cnScreenV==='undefined'?null:cnScreenV})");
 return e.eval("({canvas:document.querySelectorAll('canvas').length,editable:document.querySelectorAll('[contenteditable=true]').length})");
}
const geom=()=>e.eval("(()=>{let r=__probeOriginal.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()");
try{
 if(phase==='freeze'){
  let t=performance.now();e=await createEngine({host,clock:turnClock.clock,layoutProvider,nestedWasmMemoryBytes});out.createMs=Math.round(performance.now()-t);
  step('native HTML + CSS',()=>e.loadNativeDocument(fs.readFileSync(m.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:m.styles}));
  e.configureNetwork(policy);
  if(url.hash)e.eval('location.hash='+JSON.stringify(url.hash));

  e.eval("globalThis.__probeLogs=[]; for(const k of ['error','warn'])console[k]=(...a)=>{if(__probeLogs.length<30)__probeLogs.push(k+': '+a.map(v=>String(v)+(v?.stack?' '+String(v.stack):'')).join(' ').slice(0,1800))}; document.readyState='loading'");
  if(excalidrawFontCapture)e.eval(`globalThis.__capturedFontTrace=[];const OriginalFontFace=FontFace;globalThis.FontFace=new Proxy(OriginalFontFace,{construct(target,args,newTarget){try{const face=Reflect.construct(target,args,newTarget);if(__capturedFontTrace.length<128)__capturedFontTrace.push({face,family:String(args[0]),source:typeof args[1]==='string'?args[1]:null});return face}catch(error){if(__capturedFontTrace.length<128)__capturedFontTrace.push({family:String(args[0]),source:typeof args[1]==='string'?args[1]:null,error:String(error)});throw error}}});`);
  step('run actual page scripts',()=>e.runScripts(m.entries,docurl));
  step('browser lifecycle',()=>e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))"));
  // JS Paint's real synchronous canvas tools are available as soon as
  // its app module reports success; background startup timers (including
  // unsupported WebGL brush previews) may remain pending in the snapshot.
  // Never call the action before the real UI is ready.
  if(name==='paint'){
    const startup=step('paint synchronous readiness',()=>e.eval("__stasisScriptResults?.find(s=>s.src?.endsWith('/src/app.js'))?.status || null"));
    if(startup===null||startup==='pending')pump(5);
  }else if(earlySvelte){
    // A bootstrap checkpoint only. The independent strict compiled gate
    // still waits for the original compiler/preview and interactions.
    for(let i=0;i<=40;i++){
      const ready=e.eval("({model:document.querySelector('.cm-content')?.cmTile?.view?.state?.doc?.toString()||null,frame:__stasisFrameIds().find(f=>f.title==='Result')||null})");
      if(ready.model?.includes("$state('world')")){out.svelteEarly={turns:i,editor:true,frame:ready.frame};break;}
      if(i<40)pump(1);
    }
    if(!out.svelteEarly)throw Error('Actual Svelte source editor did not initialize');
  }else if(mermaidEditorScope||mermaidFirstCheckpoint){
    pump(1);
  }else pump(compileSvelte?28:name==='mermaid'?8:5);
  if(excalidrawFontCapture){
    out.fontCapture.initialCascadia=e.eval("__capturedFontTrace.find(x=>x.family==='Cascadia')?.face?.status||null");
    // Rectangles do not select Cascadia text; explicitly invoke the ordinary
    // FontFaceSet API on the original app-registered face if it did not load.
    if(out.fontCapture.initialCascadia==='unloaded'){
      out.fontCapture.loadInitiated='standard FontFaceSet.load on original registered Cascadia';
      e.eval("globalThis.__cascadiaLoadError=null;document.fonts.load('400 16px Cascadia').catch(e=>__cascadiaLoadError=String(e))");
      for(let i=0;i<12;i++){pump(1);if(e.eval("__capturedFontTrace.find(x=>x.family==='Cascadia')?.face?.status==='loaded'"))break;}
    }
    out.fontCapture.cascadiaAfterLoad=e.eval("[__capturedFontTrace.find(x=>x.family==='Cascadia')?.face?.status||null,globalThis.__cascadiaLoadError||null,document.fonts.check('400 16px Cascadia')]");
    if(out.fontCapture.cascadiaAfterLoad[0]==='loaded')out.fontCapture.metrics=e.eval("(()=>{let c=document.createElement('canvas'),g=c.getContext('2d');g.font='400 32px Cascadia';return g.measureText('Canvas').width})()");
  }
  if(mermaidEditorScope||mermaidFirstCheckpoint){
    out.before=step('inspect',inspect);out.action={why:mermaidEditorScope?'scoped mounted editor checkpoint':'full capture mounted editor/diagram boot checkpoint'};out.after=out.before;out.appState=step('app state',appState);
    if(!out.appState?.editor){process.exitCode=1;throw Error('actual editor did not mount');}
  }else{
  out.before=step('inspect',inspect);out.action=step('page interaction',()=>action(false));if(name!=='paint'&&!earlySvelte)pump(3);out.after=step('post action',inspect);out.appState=step('app state',appState);
  }
  if(name==='desmos')e.eval('globalThis.__probeCalculator=globalThis.Calc');
  if(name==='codemirror'||name==='sqljs')e.eval('globalThis.__probeEditor=typeof editor!==\'undefined\'?editor:null');
  e.eval("globalThis.__probeOriginal=document.querySelector('button')||document.querySelector('input')||document.body");
  out.geom=(mermaidEditorScope||mermaidFirstCheckpoint)?null:step('geometry',geom);
  if(excalidrawFontCapture){
    out.fontCapture.registry=step('original font registry',fontState);
    if(excalifontCapture)out.fontCapture.excalifont=step('original Excalifont status',()=>e.eval("Array.from(document.fonts).filter(f=>f.family==='Excalifont').map(f=>[f.family,f.weight,f.status])"));

    out.fontCapture.traced=e.eval("__capturedFontTrace.map(x=>({family:x.family,source:x.source,error:x.error||null,status:x.face?.status||null}))");
    e.eval("globalThis.__capturedCanvas=document.querySelector('canvas.static');globalThis.__capturedCascadia=__capturedFontTrace.find(x=>x.family==='Cascadia')?.face||null");
  }
  out.cooperativeClock=turnClock.state();t=performance.now();let snap=e.snapshotFull();out.freezeMs=Math.round(performance.now()-t);out.snapshotBytes=snap.length;out.heapBytes=e.memoryImage().length;fs.writeFileSync(path.join(dir,'snapshot.bin'),snap);out.sha256=createHash('sha256').update(snap).digest('hex');
 }else{
  let bytes=fs.readFileSync(path.join(dir,'snapshot.bin')),t=performance.now();e=await restoreEngine(bytes,{host,clock:turnClock.clock,layoutProvider,nestedWasmMemoryBytes});out.restoreMs=Math.round(performance.now()-t);out.snapshotBytes=bytes.length;
  out.before=step('inspect restored (no scripts/ticks)',inspect);out.preActionState=step('restored app state',appState);out.identity=step('same object ref',()=>e.eval("__probeOriginal===(document.querySelector('button')||document.querySelector('input')||document.body)"));if(name==='desmos')out.calculatorIdentity=step('same calculator instance',()=>e.eval('!!globalThis.Calc&&globalThis.Calc===__probeCalculator'));if(name==='codemirror'||name==='sqljs')out.editorIdentity=step('same editor instance',()=>e.eval('!!globalThis.__probeEditor&&globalThis.__probeEditor===editor'));out.geom=step('geometry',geom);if(excalidrawFontCapture){if(excalifontCapture)out.fontCapture.preExcalifont=step('restored original Excalifont status',()=>e.eval("Array.from(document.fonts).filter(f=>f.family==='Excalifont').map(f=>[f.family,f.weight,f.status])"));out.fontCapture.preRegistry=step('restored original font registry',fontState);out.fontCapture.canvasIdentity=e.eval("__capturedCanvas===document.querySelector('canvas.static')");out.fontCapture.faceIdentity=e.eval("!!__capturedCascadia&&__capturedFontTrace.find(x=>x.family==='Cascadia')?.face===__capturedCascadia");out.fontCapture.preTraced=e.eval("__capturedFontTrace.map(x=>({family:x.family,source:x.source,error:x.error||null,status:x.face?.status||null}))")}
  out.action=step('new action after restore',()=>action(true));if(name!=='paint'&&!earlySvelte)pump(3);out.after=step('post second action',inspect);out.appState=step('app state',appState);if(excalidrawFontCapture){out.fontCapture.registry=step('original registry after restore action',fontState);out.fontCapture.traced=e.eval("__capturedFontTrace.map(x=>({family:x.family,source:x.source,error:x.error||null,status:x.face?.status||null}))")}
 }
}catch(err){out.fatal=String(err).slice(0,1200)}finally{if(e){try{out.rejections=e.eval("(()=>{let r=__stasisTakeUnhandledRejections();return {dropped:r.dropped,rejections:r.rejections.map(x=>({reason:String(x.reason).slice(0,500),stack:String(x.reason?.stack||'').slice(0,1200)}))}})()")}catch(_){}e.dispose();}fs.writeFileSync(path.join(dir,phase+'.json'),JSON.stringify(out,null,2));console.log(JSON.stringify({name,phase,pid:out.pid,fatal:out.fatal,action:out.action,freezeMs:out.freezeMs,restoreMs:out.restoreMs,snapshotBytes:out.snapshotBytes,heapBytes:out.heapBytes,before:out.before?.scripts?.map(s=>({src:s.src,status:s.status,error:s.error})),network:out.network,stepErrors:out.steps.filter(s=>s.error)}))}
