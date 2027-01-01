// Original React.dev MDX second gallery and its original deployed Sandpack
// template, replayed into the actual upstream compiler through the public
// compile protocol. Standalone strict source/compiler gate; the full Next
// parent application's autonomous compile is a separate gate.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {createEngine,restoreEngine,frameResolverHostEntry} from '../../src/index.js';
const phase=process.argv[2]||'freeze';assert(['freeze','restore','diagnostic'].includes(phase));
const dir=path.resolve('realworld-results/sandpack-bundler-frame'),docs=path.resolve('realworld-results/react');
const capture=JSON.parse(fs.readFileSync(path.join(docs,'input.json'),'utf8'));
const base='https://786946de.sandpack-bundler-4bw.pages.dev/',origin=new URL(base).origin,parent=capture.url;
const hash=v=>createHash('sha256').update(v).digest('hex'),file=u=>path.join(dir,hash(u));
fs.mkdirSync(dir,{recursive:true});
function capturePublic(u,f,limit,originHeader){
 const address=new URL(u);assert(address.protocol==='https:'&&!address.username&&!address.password);
 if(phase==='restore')throw Error('Restore may not fetch new public captures');
 const q=spawnSync('curl',['--proto','=https','--max-time','25','--max-filesize',String(limit),'-fsS',...(originHeader?['-H','Origin: '+originHeader]:[]),'-D',f+'.headers',u],{maxBuffer:limit+1024,timeout:30000});
 assert.equal(q.status,0,u);fs.writeFileSync(f,q.stdout);
}
function read(u,limit=524288){const f=file(u);if(!fs.existsSync(f)||!fs.existsSync(f+'.headers'))capturePublic(u,f,limit,new URL(u).origin===origin?null:origin);assert(fs.statSync(f).size<=limit,'cached body exceeds bound');const lines=fs.readFileSync(f+'.headers','utf8').trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);assert.equal(Number(lines.shift()?.match(/^HTTP\/\S+\s+(\d+)/)?.[1]),200);return {body:fs.readFileSync(f),headers:lines.map(l=>{const i=l.indexOf(':');assert(i>0);return [l.slice(0,i),l.slice(i+1).trim()]})};}
const h=read(base),html=h.body.toString();
const scriptUrls=[...html.matchAll(/<script\s[^>]*src=["']([^"']+)["']/gi)].map(m=>new URL(m[1],base).href);
const resources=Object.fromEntries(scriptUrls.map(u=>[u,read(u).body.toString()]));
const workerResources=Object.fromEntries(['babel-worker.2693c117.js','babel-worker.runtime.018031fb.js','babel.c9f0a191.js','babel.1255bdd3.js'].map(n=>{const u=new URL(n,base).href;return [u,read(u,8*1024*1024).body.toString()]}));
const registry='https://sandpack-cdn-staging.blazingly.io/';
const key=s=>Buffer.from('5('+s+')').toString('base64');
const actualCanary='19.3.0-canary-f1f7ed2a-20260904';
const urls=[registry+'dep_tree/'+key(JSON.stringify({'core-js':'3.22.7',react:actualCanary,'react-dom':actualCanary,'react-refresh':'^0.11.0'})),...['react-dom@'+actualCanary,'react@'+actualCanary,'scheduler@0.28.0-canary-f1f7ed2a-20260904','core-js@3.22.7','react-refresh@0.11.0'].map(n=>registry+'package/'+key(n))];
const responseResources=Object.fromEntries(urls.map(u=>{assert.equal(new URL(u).origin,'https://sandpack-cdn-staging.blazingly.io');const r=read(u,4*1024*1024);return [u,{url:u,status:200,headers:r.headers,bodyBase64:r.body.toString('base64')}]}));
let resolves=0;const host=frameResolverHostEntry(phase==='restore'?[]:[base],url=>{resolves++;return {url,status:200,headers:h.headers,html,resources,workerResources,responseResources,allowScripts:true};});

// Original exact source strings from the actual Next article payload.
const article=fs.readFileSync(capture.html,'utf8'),next=JSON.parse(article.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s)[1]);
const tree=JSON.parse(next.props.pageProps.content),sandpacks=[];
function visit(v){if(Array.isArray(v)){if(v[0]==='$r'&&v[1]==='Sandpack')sandpacks.push(v[3]);for(const x of v)visit(x);}else if(v&&typeof v==='object')for(const x of Object.values(v))visit(x);}
visit(tree);const second=sandpacks[1];assert(second);
const files=second.children.map(x=>x[3].children[3]);
assert(files[0].children.includes('const [index, setIndex] = useState(0)'));
assert.equal(files[1].meta,'src/data.js');assert.equal(files[2].className,'language-css');
// The captured original React documentation template chunk defines its
// actual default entrypoint, package.json, HTML and CSS prelude.
const templateUrl='https://react.dev/_next/static/chunks/199.cb13f8cd80e90961.js';
const templateFile=path.join(docs,hash(templateUrl));
if(!fs.existsSync(templateFile))capturePublic(templateUrl,templateFile,524288,null);
assert(fs.statSync(templateFile).size<=524288);const template=fs.readFileSync(templateFile,'utf8'),m=template.match(/let p=(\{.*?\}),m=("(?:[^"\\]|\\.)*")\.trim\(\),h=/s);
assert(m,'deployed Sandpack template source changed');
const defaults=vm.runInNewContext('('+m[1]+')',Object.create(null),{timeout:1000,contextCodeGeneration:{strings:false,wasm:false}});
const prelude=JSON.parse(m[2]).trim();
const originalFiles={...Object.fromEntries(Object.entries(defaults).map(([u,v])=>[u,v.code])),'/src/App.js':files[0].children,'/src/data.js':files[1].children,'/src/styles.css':[prelude,files[2].children].join('\n\n')};
const modules=Object.fromEntries(Object.entries(originalFiles).map(([path,code])=>[path,{path,code}]));
const sourceHashes=Object.fromEntries(Object.entries(originalFiles).map(([p,c])=>[p,hash(c)]));
const captureHashes={article:hash(article),template:hash(template),[base]:hash(html),...Object.fromEntries(Object.entries(resources).map(([u,v])=>[u,hash(v)])),...Object.fromEntries(Object.entries(workerResources).map(([u,v])=>[u,hash(v)])),...Object.fromEntries(Object.entries(responseResources).map(([u,v])=>[u,hash(Buffer.from(v.bodyBase64,'base64'))]))};
const packageJSON=JSON.parse(originalFiles['/package.json']);assert(packageJSON.dependencies.react.includes('19.3.0-canary'));
console.log('original docs sources',JSON.stringify({sourceHashes,dependencies:packageJSON.dependencies}));
const probe={type:'compile',codesandbox:true,template:'react',modules};
let clock=1000,e,checkpointErrors=[];
function bounded(err){if(!/microtask checkpoint limit exceeded/.test(String(err)))throw err;checkpointErrors.push(String(err));return false;}
function pump(n=1){let ok=true;while(n--){clock+=100;try{e.tick();}catch(err){bounded(err);ok=false;}}return ok;}
function state(id){return e.evalFrame(id,`({heading:document.querySelector('#root h2')?.textContent||null,count:document.querySelector('#root h3')?.textContent||null,button:document.querySelector('#root button')?.textContent||null,requests:globalThis.__galleryRequests||[]})`);}
function logs(){return e.eval("messages.filter(m=>m.data?.$id==='original-react-gallery').map(m=>m.data)");}
function errors(){return logs().flatMap(m=>m.log||[]).filter(l=>l.method==='error').map(l=>l.data);}
function awaitCount(id,n,limit=300){let lastState=null;for(let i=0;i<=limit;i++){if(i===0||i%5===0){try{let s=state(id);lastState=s;if(s.count?.trim().startsWith('('+n+' of'))return {s,turns:i};if(i%10===0)console.error('actual gallery',i,JSON.stringify({s,last:logs().filter(m=>m.type!=='log').slice(-3),errors:errors().slice(-3)}));}catch(err){bounded(err);}}if(i<limit)pump();}throw Error('Actual original gallery not proven: '+JSON.stringify({lastState,checkpointErrors}).slice(0,3000));}
try{
 if(phase!=='restore'){
  e=await createEngine({host,pool:false,clock:()=>clock});e.runScripts([],parent);
  e.eval(`globalThis.messages=[];globalThis.frame=document.createElement('iframe');frame.src=${JSON.stringify(base)};document.body.append(frame);addEventListener('message',ev=>{if(ev.origin!==${JSON.stringify(origin)}||ev.source!==frame.contentWindow||messages.length>=1024)return;const d=ev.data;if(d?.type==='log'){const log=d.log?.filter(x=>x.method==='error').map(x=>({method:x.method,data:x.data.map(v=>String(v).slice(0,500))}));if(log?.length)messages.push({data:{$id:d.$id,type:d.type,log},origin:ev.origin});}else messages.push({data:{$id:d?.$id,type:d?.type,status:d?.status,compilatonError:d?.compilatonError,error:d?.error},origin:ev.origin})});`);
  pump(10);assert(e.eval("messages.some(m=>m.data?.type==='initialized')"));
  const id=e.eval('__stasisFrameIds()[0].id');
  e.evalFrame(id,"globalThis.__galleryRequests=[];const oldFetch=fetch;globalThis.fetch=(u,o)=>{const url=String(u?.url||u);if(!__galleryRequests.includes(url))__galleryRequests.push(url);return oldFetch(u,o)};true");
  e.eval(`globalThis.__originalProxy=frame.contentWindow;frame.contentWindow.postMessage({type:'register-frame',id:'original-react-gallery'},${JSON.stringify(origin)});frame.contentWindow.postMessage(${JSON.stringify(probe)},${JSON.stringify(origin)})`);
  const first=awaitCount(id,1);assert.equal(first.s.button,'Next');assert.match(first.s.heading,/Homenaje a la Neurocirugía/);console.log('ORIGINAL_GALLERY_RENDERED',JSON.stringify(first));
  for(let i=0;i<15;i++){let complete=false;try{complete=logs().some(m=>m.type==='success')}catch(err){bounded(err);}if(complete)break;pump();}
  const protocol=logs();console.log('ORIGINAL_GALLERY_PROTOCOL',JSON.stringify({types:[...new Set(protocol.map(m=>m.type))],done:protocol.filter(m=>m.type==='done').at(-1),errors:errors()}));assert.deepEqual(errors(),[]);assert(protocol.some(m=>m.type==='success')||protocol.some(m=>m.type==='done'&&m.compilatonError===false),'no real compiler success or done')
  e.evalFrame(id,"globalThis.__originalGalleryButton=document.querySelector('#root button');__originalGalleryButton.click();true");
  const second=awaitCount(id,2,15);assert.notEqual(first.s.heading,second.s.heading);
  const bytes=e.snapshotFull();fs.writeFileSync(path.join(dir,'original-gallery.bin'),bytes);
  const meta={id,pid:process.pid,clock,first,second,sourceHashes,captureHashes,bytes:bytes.length,checkpointErrors};fs.writeFileSync(path.join(dir,'original-gallery-meta.json'),JSON.stringify(meta));
  console.log('ORIGINAL_GALLERY_FREEZE_PASS',JSON.stringify(meta));
 }else{
  const saved=JSON.parse(fs.readFileSync(path.join(dir,'original-gallery-meta.json'),'utf8'));assert.notEqual(saved.pid,process.pid);assert.deepEqual(saved.sourceHashes,sourceHashes);assert.deepEqual(saved.captureHashes,captureHashes);clock=saved.clock;
  const t=performance.now();e=await restoreEngine(fs.readFileSync(path.join(dir,'original-gallery.bin')),{host,pool:false,clock:()=>clock});const restoreMs=Math.round(performance.now()-t);
  const restored=state(saved.id);assert.deepEqual(restored,saved.second.s);assert.equal(e.eval('__originalProxy===frame.contentWindow'),true);assert.equal(e.evalFrame(saved.id,"__originalGalleryButton===document.querySelector('#root button')"),true);
  e.evalFrame(saved.id,"__originalGalleryButton.click();true");const third=awaitCount(saved.id,3,15);assert.notEqual(third.s.heading,restored.heading);assert.equal(resolves,0);
  console.log('ORIGINAL_GALLERY_COLD_PASS',JSON.stringify({restored,third,pid:process.pid,originalPid:saved.pid,restoreMs,checkpointErrors}));
 }
}finally{if(e)e.dispose();}
