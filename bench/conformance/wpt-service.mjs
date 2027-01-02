// Trusted test-only adapter for the pinned upstream WPT service.
// No DNS resolution, no arbitrary host, no ambient cookies or proxies.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { NetworkPolicy, createEngine, nativeLayout, frameResolverHostEntry } from '../../src/index.js';
const PORTS={ 'http:':new Set(['8000','8001']), 'https:':new Set(['8443','8444']) };
const domains=['web-platform.test','not-web-platform.test'];
export class Prerequisite extends Error {}
export function serviceURL(input,base) {
 const u=new URL(input,base);
 if(u.username||u.password||!PORTS[u.protocol]?.has(u.port)||
    !domains.some(d=>u.hostname===d||u.hostname.endsWith('.'+d)))
   throw new Prerequisite('outside pinned local WPT HTTP(S) origin profile');
 u.hash='';
 return u;
}
export function serviceDocumentURL(c) {
 if(/\.h2\./.test(c.source))throw new Prerequisite('requires HTTP/2 executor');
 const protocol=/\.https\./.test(c.source)?'https://web-platform.test:8443/':'http://web-platform.test:8000/';
 return serviceURL(c.url,protocol).href;
}
export function serviceClassification(c) {
 if(c.type!=='testharness')return {reason:'requires '+c.type+' executor'};
 if(c.url.includes('pipe='))return {reason:'requires WPT response pipeline policy semantics'};
 if(/\.h2\./.test(c.source))return {reason:'requires HTTP/2 executor'};
 if(/\.(html|htm)$/.test(c.source)&&c.url.split(/[?#]/)[0]===c.source)return {mode:'service-window'};
 if(/\.any\.js$/.test(c.source)&&c.url.split(/[?#]/)[0]===c.source.replace(/\.js$/,'.worker.html'))return {mode:'service-worker'};
 if(/\.worker\.js$/.test(c.source)&&c.url.split(/[?#]/)[0]===c.source.replace(/\.js$/,'.html'))return {mode:'service-worker'};
 if(/\.any\.js$/.test(c.source)&&c.url.split(/[?#]/)[0]===c.source.replace(/\.js$/,'.html'))return {mode:'service-window'};
 if(/\.window\.js$/.test(c.source)&&c.url.split(/[?#]/)[0]===c.source.replace(/\.window\.js$/,'.window.html'))return {mode:'service-window'};
 return {reason:'service adapter currently supports window documents and generated classic dedicated-worker wrappers only'};
}
export function requestService(input,{ca,method='GET',headers=[],body=null,maxBytes=4194304,timeout=3000}={}) {
 const u=serviceURL(input);
 if(!['GET','HEAD','OPTIONS','POST','PUT','PATCH','DELETE'].includes(method))throw new Prerequisite('unsupported local transport method');
 // Node adds framing. Keep repeated header values in wire order; caller cannot
 // control destination Host, TLS server name, socket address or connection.
 const h={Host:u.host};
 for(const [key,value] of headers){
  if(/^(host|connection|content-length|transfer-encoding|upgrade|proxy-.*)$/i.test(key))throw new Prerequisite('forbidden transport header');
  const k=key.toLowerCase();
  h[k]=Object.hasOwn(h,k)?[].concat(h[k],value):value;
 }
 if(body!==null){if(!(body instanceof Uint8Array)||body.length>1048576)throw new Prerequisite('unsupported body');h['content-length']=body.length;}
 return new Promise((resolve,reject)=>{
  const secure=u.protocol==='https:';
  const opts={hostname:'127.0.0.1',port:Number(u.port),path:u.pathname+u.search,method,headers:h,agent:false,...(secure?{servername:u.hostname,ca,rejectUnauthorized:true}:{})};
  const req=(secure?https:http).request(opts,res=>{
   const chunks=[];let size=0;
   res.on('data',b=>{size+=b.length;if(size>maxBytes){req.destroy(new Prerequisite('response exceeds adapter bound'));return}chunks.push(b)});
   res.on('error',reject);
   res.on('end',()=>resolve({status:res.statusCode,statusText:res.statusMessage||'',headers:Array.from({length:res.rawHeaders.length/2},(_,i)=>[res.rawHeaders[i*2].toLowerCase(),res.rawHeaders[i*2+1]]),body:Buffer.concat(chunks),url:u.href,redirected:false}));
  });
  req.setTimeout(timeout,()=>req.destroy(new Error('local WPT request timeout')));
  req.on('error',reject);req.end(body??undefined);
 });
}
function checkSource(source){
 // These capabilities need explicit semantics, not silent omissions. This
 // is a conservative initial adapter, not complete dependency detection.
 if(/\b(?:window\.open|document\.write|import)\s*\(|\bcreateElement\s*\(\s*['"](?:iframe|script|img|link|audio|video)['"]/i.test(source))throw new Prerequisite('requires dynamic document/resource navigation');
 if(/\btest_driver\b|\b(?:WebSocket|EventSource|SharedWorker|Worker|ServiceWorker)\s*\(|\b(?:document\.cookie|cookieStore|localStorage|sessionStorage)\b|\bcredentials\s*:|\b(?:no-cors|navigate)\b|\bredirect\s*:/i.test(source))
   throw new Prerequisite('requires unsupported browser-control, worker, credential, or request-mode semantics');
}
// Only literal classic importScripts edges are captured. The immutable worker
// entry URL is the base even for imports issued by a dependency. Never execute
// a host-side script or use a broad resolver.
export function workerImportReferences(code){
 const calls=/\bimportScripts\s*\(\s*((?:"[^"\\\r\n]*"|'[^'\\\r\n]*')(?:\s*,\s*(?:"[^"\\\r\n]*"|'[^'\\\r\n]*'))*)\s*\)/g;
 const references=[];
 const remainder=code.replace(calls,(_match,args)=>{
  for(const m of args.matchAll(/"([^"\\\r\n]*)"|'([^'\\\r\n]*)'/g))references.push(m[1]??m[2]);
  return '';
 });
 if(/\bimportScripts\b/.test(remainder))throw new Prerequisite('requires dynamic worker import graph');
 return references;
}
const viewport={width:800,height:600};
function elements(html){
 const tree=nativeLayout(html,viewport,{nativeTransferred:false,compactStyles:true});
 const result=[];
 function walk(n){if(n.kind==='element')result.push(n);for(const c of n.children??[])walk(c)}
 walk(tree);return result;
}
export function staticFramePlan(html,base){
 const nodes=elements(html);
 if(nodes.some(n=>n.name==='base'))throw new Prerequisite('base URL requires document navigation semantics');
 const frames=nodes.filter(n=>n.name==='iframe');
 if(frames.length>8)throw new Prerequisite('static frame count exceeds guest bound');
 return frames.map(n=>{
  const a=new Map(n.attributes??[]);
  if([...a.keys()].some(k=>!['id','class','style','title','width','height','name','src','srcdoc','sandbox','onload','onerror'].includes(k)))throw new Prerequisite('iframe requires unsupported attributes');
  const sandbox=a.has('sandbox')?a.get('sandbox').toLowerCase().trim().split(/\s+/):null;
  if(sandbox?.some(t=>t&&!['allow-scripts','allow-same-origin'].includes(t)))throw new Prerequisite('unsupported frame sandbox token');
  const opaque=sandbox!==null&&!sandbox.includes('allow-same-origin');
  if(a.has('srcdoc')){
   if(!opaque)throw new Prerequisite('same-origin srcdoc requires real DOM alias semantics');
   return {inline:true,html:a.get('srcdoc')};
  }
  const target=serviceURL(a.get('src')??'',base);
  if(!a.get('src')||target.protocol!=='https:'||(!opaque&&target.origin===new URL(base).origin)||target.searchParams.has('pipe'))
   throw new Prerequisite('requires unsupported frame navigation or same-origin DOM alias');
  return {inline:false,url:target.href};
 });
}
export async function windowServiceTests(c,root,source,mode='service-window'){
 const url=serviceDocumentURL(c),ca=fs.readFileSync(root+'/tools/certs/cacert.pem');
 const log=[];let bytes=0,e=null,frameInfo=null;
 async function get(target,options={}){
  if(log.length>=64||bytes>8*1024*1024)throw new Prerequisite('service request budget exhausted');
  let r;try{r=await requestService(target,{ca,...options})}catch(error){log.push({url:String(target),method:options.method??'GET',error:String(error).slice(0,300)});throw error}bytes+=r.body.length;
  log.push({url:r.url,method:options.method??'GET',status:r.status,bytes:r.body.length});
  if(bytes>8*1024*1024)throw new Prerequisite('service response aggregate exceeded');
  return r;
 }
 function text(r,kind){if(r.status!==200)throw new Prerequisite('resource HTTP status '+r.status);
  const policyHeaders=/^(content-security-policy|content-security-policy-report-only|set-cookie|set-cookie2|cross-origin-(embedder|opener|resource)-policy|permissions-policy|referrer-policy|refresh|clear-site-data|content-disposition|location|x-frame-options)$/i;
  if(r.headers.some(([k])=>policyHeaders.test(k)))throw new Prerequisite('resource response requires browser policy header semantics');
  const mime=r.headers.find(([k])=>k==='content-type')?.[1].split(';')[0].trim().toLowerCase();
  if(kind==='script'&&!['application/javascript','text/javascript','application/ecmascript','text/ecmascript'].includes(mime))throw new Prerequisite('script MIME policy not supported: '+mime);
  if(kind==='stylesheet'&&mime!=='text/css')throw new Prerequisite('stylesheet MIME not supported: '+mime);
  if(kind==='html'&&mime!=='text/html')throw new Prerequisite('document MIME not supported: '+mime);
  return r.body.toString('utf8');
 }
 try {
 checkSource(source);
 const html=text(await get(url),'html');
 const expected=fs.readFileSync(root+'/resources/testharness.js');
 const h=await get(new URL('/resources/testharness.js',url).href);
 if(h.status!==200||!h.body.equals(expected))throw new Error('WPT service harness does not match pinned source');
 const frames=staticFramePlan(html,url),captures=new Map(),resolved=[];
 let loadDispatched=false;
 if(frames.length)frameInfo=()=>{
  const ids=e?.eval('__stasisFrameIds()')??[];
  return {planned:frames.length,loaded:ids.filter(f=>f.loaded).length,resolved:[...resolved],parentLoadDispatched:loadDispatched,
   console:(e?.eval('__stasisReadConsoleLog().records')??[]).slice(-8).map(r=>({level:r.level,message:r.message.slice(0,500)})),
   children:ids.map(f=>({id:f.id,loaded:f.loaded,details:e.evalFrame(f.id,"({href:location.href,origin:self.origin,readyState:document.readyState,parentWindowAlias:parent.window===parent,console:__stasisReadConsoleLog().records.slice(-4).map(r=>({level:r.level,message:r.message.slice(0,500)}))})")}))};
 };
 async function captureFrameContent(content,base,inline=false){
  const resources={},stylesheets={};
  for(const n of elements(content)){
   const a=new Map(n.attributes??[]);
   if(['iframe','frame','base','img','audio','video','object','embed'].includes(n.name)||
      n.name==='meta'&&a.has('http-equiv'))throw new Prerequisite('nested or policy-dependent frame resource');
   if(n.name==='link'){
    const rel=(a.get('rel')??'').toLowerCase();
    if(['help','author','license','canonical'].includes(rel))continue;
    if(inline||rel!=='stylesheet'||!a.get('href')||[...a.keys()].some(k=>!['rel','href','type'].includes(k)))throw new Prerequisite('unsupported frame link resource');
    const target=serviceURL(a.get('href'),base);
    if(target.origin!==new URL(base).origin)throw new Prerequisite('cross-origin frame stylesheet');
    const css=text(await get(target.href),'stylesheet');
    if(/@import|url\s*\(/i.test(css))throw new Prerequisite('nested stylesheet resource');
    stylesheets[target.href]=css;
   }
   if(n.name==='style'&&/@import|url\s*\(/i.test((n.children??[]).map(x=>x.text??'').join('')))throw new Prerequisite('nested inline stylesheet resource');
   if(n.name==='script'){
    if([...a.keys()].some(k=>!['src','type','id'].includes(k))||!['','text/javascript','application/javascript'].includes((a.get('type')??'').toLowerCase()))throw new Prerequisite('unsupported frame script schedule or type');
    let code=(n.children??[]).map(x=>x.text??'').join('');
    if(a.has('src')){
     if(inline)throw new Prerequisite('srcdoc external scripts require inline capture policy');
     const target=serviceURL(a.get('src'),base);
     if(target.origin!==new URL(base).origin)throw new Prerequisite('cross-origin frame script');
     const response=await get(target.href);
     code=text(response,'script');
     resources[target.href]=code;
     if(target.pathname==='/resources/testharness.js'){
      if(!response.body.equals(expected))throw Error('frame harness does not match pinned source');
      continue;
     }
     if(target.pathname==='/resources/testharnessreport.js')continue;
    }
    checkSource(code);
    if(/\b(?:fetch|XMLHttpRequest|importScripts)\s*\(/.test(code))throw new Prerequisite('frame network/dependency requires separate capture policy');
   }
  }
  return {resources,stylesheets};
 }
 for(const frame of frames){
  if(frame.inline){await captureFrameContent(frame.html,url,true);continue;}
  if(captures.has(frame.url))continue;
  const response=await get(frame.url),content=text(response,'html');
  const extra=await captureFrameContent(content,frame.url);
  captures.set(frame.url,{url:frame.url,status:response.status,headers:response.headers,html:content,allowScripts:true,...extra});
 }
 const host=captures.size?frameResolverHostEntry([...captures.keys()],target=>{resolved.push(target);return captures.get(target)}):{};
 // Prevalidate every captured document using the real host policy before
 // creating the guest; oversize or malformed resources must not pass.
 for(const target of captures.keys())host.__stasisResolveFrameDocument(target);
 resolved.length=0;
 e=await createEngine({host,pool:false,maxGuestMemoryBytes:128*1024*1024});
 e.loadNativeDocument(html,{viewport});e.runScripts([],url);
 const blockers=e.eval(`Array.from(document.querySelectorAll('base,frame,img,audio,video,object,embed,link')).filter(e=>e.tagName!=='LINK'||!(e.getAttribute('rel')||'').toLowerCase().split(/\\s+/).every(x=>['help','author','license','canonical'].includes(x))).map(e=>e.tagName)`);
 if(blockers.length)throw new Prerequisite('document subresource not supported: '+blockers.join(','));
 const scripts=e.eval("Array.from(document.querySelectorAll('script')).map(s=>({src:s.getAttribute('src'),text:s.textContent,attrs:Array.from(s.attributes).map(a=>[a.name,a.value])}))");
 if(!scripts.length||scripts.length>32)throw new Prerequisite('no supported ordered scripts or script budget exceeded');
 const workerMode=mode==='service-worker';
 if(workerMode){
  // The exact upstream generated window must drive the actual Worker and
  // collect its official remotely reported results. Only its single literal
  // launch is supported; no synthetic done() or concatenated worker bodies.
  const wrappers=scripts.filter(s=>s.src===null);
  const match=wrappers.length===1&&wrappers[0].text.match(/^\s*fetch_tests_from_worker\(new Worker\("([^"\\\r\n]+)"\)\);\s*$/);
  if(!match)throw new Prerequisite('unsupported generated worker launch');
  const entry=serviceURL(match[1],url);
  if(entry.origin!==new URL(url).origin||entry.pathname!=='/'+(/\.any\.js$/.test(c.source)?c.source.replace(/\.js$/,'.worker.js'):c.source))throw new Prerequisite('unexpected generated worker entry');
  const captured=new Map();
  async function capture(target){
   target=serviceURL(target,entry.href);
   if(target.origin!==entry.origin)throw new Prerequisite('cross-origin worker script graph');
   if(captured.has(target.href))return;
   if(captured.size>=32)throw new Prerequisite('worker import graph exceeds script budget');
   const response=await get(target.href);
   const code=text(response,'script');
   captured.set(target.href,code);
   if(target.pathname==='/resources/testharness.js'){
    if(!response.body.equals(expected))throw Error('worker harness does not match pinned source');
    return;
   }
   checkSource(code);
   for(const spec of workerImportReferences(code))await capture(spec);
  }
  await capture(entry.href);
  if(!captured.has(new URL('/resources/testharness.js',entry).href))throw new Prerequisite('worker harness missing');
  if(![...captured.keys()].some(u=>new URL(u).pathname==='/'+c.source))throw new Prerequisite('worker original test body not captured');
  e.registerModules(Object.fromEntries(captured),url);
 }
 const policy=new NetworkPolicy(url,'wpt-local-case').allowMutations(true).allowWorkerNetwork(workerMode);
 for(const proto of ['http:','https:'])for(const port of PORTS[proto])for(const d of domains)for(const prefix of ['','www.','www1.','www2.'])policy.allowCorsOrigin(proto+'//'+prefix+d+':'+port);
 e.configureNetwork(policy);
 let attached=false;
 for(const script of scripts){
  const attrs=new Map(script.attrs);
  if([...attrs.keys()].some(x=>!['src','type','id'].includes(x))||!['','text/javascript','application/javascript'].includes((attrs.get('type')??'').toLowerCase()))throw new Prerequisite('non-classic or scheduled script');
  let src=url+'#inline',code=script.text;
  if(script.src!==null){
   const target=serviceURL(script.src,url);
   if(target.origin!==new URL(url).origin)throw new Prerequisite('cross-origin classic script load not yet supported');
   src=target.href;
   if(target.pathname==='/resources/testharness.js'){if(attached)throw new Prerequisite('duplicate harness');code=h.body.toString('utf8')}
   else code=text(await get(src),'script');
  }
  // The official testharness and reporter are trusted runner resources. Do not
  // apply application-prerequisite regexes to the harness's implementation.
  if(!src.endsWith('/resources/testharness.js')&&!src.endsWith('/resources/testharnessreport.js')&&!(workerMode&&script.src===null))checkSource(code);
  const result=e.runScripts([{kind:'classic',src,code}],url);
  if(result.length!==1||result[0].status!=='ok')throw Error('script execution failed: '+JSON.stringify(result));
  if(src.endsWith('/resources/testharness.js')){
   e.eval("globalThis.__wptServiceResult=null;add_completion_callback((tests,status)=>{__wptServiceResult={tests:tests.map(t=>({name:t.name,status:t.status,message:t.message})),status:status.status,message:status.message};});true");attached=true;
  }
 }
 if(!attached)throw new Prerequisite('official harness not attached');
 e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));true");
 for(let i=0;i<256;i++){
  // Preserve the old no-frame lifecycle. For admitted frames, allow actual
  // child realms to finish first rather than manufacturing frame load events.
  if(!loadDispatched&&(!frames.length||e.eval('__stasisFrameIds().filter(f=>f.loaded).length')===frames.length)){
   e.eval("document.readyState='complete';window.dispatchEvent(new Event('load'));true");
   loadDispatched=true;
  }
  e.tick();
  const queued=e.pendingNetwork().filter(x=>x.state==='queued').length;
  const batch=e.drainNetwork(policy);
  if(queued>batch.requests.length)throw new Prerequisite('network policy denied a queued operation');
  for(const r of batch.requests){
   if(r.credentials==='include')throw new Prerequisite('cookie-bearing request unsupported');
   const headers=[...r.headers];if(r.crossOrigin||!['GET','HEAD'].includes(r.method))headers.push(['origin',r.origin]);
   const response=await get(r.url,{method:r.method,headers,body:r.body});
   if(r.worker)log.at(-1).worker={id:r.worker.id,url:r.worker.url};
   if(response.headers.some(([k,v])=>/^(set-cookie2?)$/i.test(k)||k==='content-encoding'&&v.toLowerCase()!=='identity'))throw new Prerequisite('response requires cookie or decoding semantics');
   if([301,302,303,307,308].includes(response.status))throw new Prerequisite('redirect handling not implemented by local adapter');
   if(!e.completeNetwork(policy,r.sequence,response))throw Error('network completion rejected');
  }
  const result=e.eval('__wptServiceResult');
  if(result&&loadDispatched)return {report:result,transport:log,...(frameInfo?{frameLifecycle:frameInfo()}:{})};
  if(!batch.requests.length)await new Promise(resolve=>setTimeout(resolve,2));
 }
 throw Error('WPT '+mode+' test did not complete within 256 ticks');
 }catch(error){error.transport=log;if(frameInfo)try{error.frameLifecycle=frameInfo()}catch{}throw error}finally{e?.dispose()}
}
