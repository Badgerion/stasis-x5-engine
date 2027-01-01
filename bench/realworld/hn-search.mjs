/* Actual HN Algolia anonymous search and cold resume.
 * The public browser bundle uses POST /1/indexes/{index}/query for a read
 * operation. This bounded explicit host fixture translates ONLY that
 * request into Algolia's equivalent public GET index search; no external
 * POST, write, analytics endpoint, or synthetic search result is sent.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const [phase='freeze']=process.argv.slice(2);
assert(['freeze','restore'].includes(phase));
const dir=path.resolve('realworld-results/hn');
const tag=process.env.STASIS_HN_GATE_TAG||'default';
assert(/^[a-z0-9-]{1,32}$/.test(tag),'invalid artifact tag');
const artifact=suffix=>path.join(dir,'hn-search-'+tag+'-'+suffix);
const capture=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const page=new URL(capture.url);
assert.equal(page.origin,'https://hn.algolia.com');
const bundle=capture.entries.find(e=>e.src?.includes('/public/main-'))?.code;
const credentials=bundle?.match(/_this\.client = algoliasearch_lite_umd_default\(\)\("([^"]+)", "([^"]+)"/);
assert(credentials,'actual bundled search client credentials not recognized');
const [,appid,key]=credentials;assert.equal(appid,'UJ5WYC0L7X');
const algoliaOrigins=new Set([appid+'-dsn.algolia.net',appid+'.algolia.net',...Array.from({length:3},(_,i)=>appid+'-'+(i+1)+'.algolianet.com')].map(x=>'https://'+x.toLowerCase()));
// Admit the browser client's method only inside this exact search-read
// policy: validate the operation before a lease is handed to transport,
// and again when completing it. The general engine policy is unchanged.
class SearchReadPolicy extends NetworkPolicy {
  authorize(raw){const admitted=super.authorize(raw);readAdapter(admitted);return admitted;}
}
const policy=new SearchReadPolicy(page.href,'hn-search-public');
policy.allowMutations();
for(const origin of algoliaOrigins)policy.allowCorsOrigin(origin);
const host=moduleResolverHostEntry(url=>capture.entries.find(x=>x.src===url)?.code??null);
const readKeys=new Set(['query','page','hitsPerPage','analyticsTags','minWordSizefor1Typo','minWordSizefor2Typos','advancedSyntax','ignorePlurals','clickAnalytics','minProximity','numericFilters','tagFilters','typoTolerance','queryType','restrictSearchableAttributes','getRankingInfo']);
const captures=[];let count=0,e;
const keyFor=url=>path.join(dir,'search-'+createHash('sha256').update(url).digest('hex'));
const nativeHelper=process.env.STASIS_REALWORLD_NATIVE_LAYOUT_HELPER;
const layoutProvider=nativeHelper?((tree,viewport,extras)=>{
  const p=spawnSync(nativeHelper,[],{input:JSON.stringify([tree,viewport,extras]),encoding:'utf8',maxBuffer:64*1024*1024,timeout:90000});
  if(p.error||p.status!==0)throw Error('native layout helper failed: '+String(p.error||p.stderr));
  const r=JSON.parse(p.stdout);if(r.e)throw Error(r.e);return r.v;
}):undefined;
function readAdapter(request){
  const u=new URL(request.url);
  if(u.protocol!=='https:'||u.username||u.password||u.hash)throw Error('disallowed URL');
  if(request.method==='GET'&&u.origin===page.origin&&u.pathname==='/popular.json'&&!u.search)return {url:u,query:null};
  if(request.method!=='POST'||!algoliaOrigins.has(u.origin)||!/^\/1\/indexes\/(?:Item_dev|Item_dev_sort_date)\/query$/.test(u.pathname))throw Error('non-search operation refused');
  if(u.searchParams.get('x-algolia-application-id')!==appid||u.searchParams.get('x-algolia-api-key')!==key)throw Error('public search credentials differ');
  for(const name of u.searchParams.keys())if(!['x-algolia-application-id','x-algolia-api-key','x-algolia-agent'].includes(name))throw Error('unexpected original search URL parameter');
  if(!request.body||request.body.length>65536)throw Error('invalid search request body');
  const body=JSON.parse(Buffer.from(request.body).toString('utf8'));
  assert(body&&typeof body==='object'&&!Array.isArray(body));
  const target=new URL(u);
  target.pathname=target.pathname.slice(0,-'/query'.length);
  for(const [name,value] of Object.entries(body)){
    if(!readKeys.has(name))throw Error('unexpected search parameter '+name);
    if(!['string','number','boolean','object'].includes(typeof value)||value===null)throw Error('invalid search parameter value');
    const encoded=typeof value==='object'?JSON.stringify(value):String(value);
    if(encoded.length>8192)throw Error('search parameter exceeds limit');
    target.searchParams.set(name,encoded);
  }
  if(typeof body.query!=='string'||body.query.length>512||!Number.isInteger(body.hitsPerPage)||body.hitsPerPage<1||body.hitsPerPage>100||
    !Number.isInteger(body.page)||body.page<0||body.page>100)throw Error('invalid bounded search range');
  if(target.href.length>16384)throw Error('adapted search URL exceeds limit');
  return {url:target,query:body.query};
}
function complete(request){
  let adapter;
  try{adapter=readAdapter(request);}catch(error){
    console.error('DENIED',request.method,new URL(request.url).origin,new URL(request.url).pathname,String(error));
    e.completeNetwork(policy,request.sequence,'denied');return;
  }
  if(++count>24){e.completeNetwork(policy,request.sequence,'denied');return;}
  const id=keyFor(adapter.url.href);
  const headerFile=id+'.headers',bodyFile=id+'.body';
  let headers,raw;
  if(fs.existsSync(headerFile)&&fs.existsSync(bodyFile)){
    headers=fs.readFileSync(headerFile,'utf8');raw=fs.readFileSync(bodyFile);
  }else{
    const p=spawnSync('curl',['--proto','=https','--max-time','10','--max-filesize','4194304','-fsS','-H','Origin: '+page.origin,'-D',headerFile,adapter.url.href],{maxBuffer:4205000,timeout:13000});
    if(p.status!==0||!fs.existsSync(headerFile)){e.completeNetwork(policy,request.sequence,'transport-error');return;}
    headers=fs.readFileSync(headerFile,'utf8');raw=p.stdout;fs.writeFileSync(bodyFile,raw);
  }
  const lines=headers.trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
  const status=lines.shift()?.match(/^HTTP\/\S+\s+(\d+)\s*(.*)/);
  if(!status||+status[1]!==200){e.completeNetwork(policy,request.sequence,'invalid-response');return;}
  const h=lines.map(line=>{const i=line.indexOf(':');return i>0?[line.slice(0,i).trim(),line.slice(i+1).trim()]:null}).filter(Boolean);
  const data=JSON.parse(raw.toString('utf8'));
  if(adapter.query!==null){
    assert.equal(data.query,adapter.query,'actual backend query mismatch');
    assert(Array.isArray(data.hits)&&Number.isFinite(data.nbHits),'invalid real search response');
    captures.push({query:data.query,hits:data.nbHits,first:data.hits[0]?.title??null,ids:data.hits.slice(0,10).map(x=>String(x.objectID)),bodySha256:createHash('sha256').update(raw).digest('hex')});
    console.error('ACTUAL_GET',adapter.query,data.nbHits,data.hits[0]?.title);
  }
  // Deliver the actual same-index GET result as the response to the
  // original read-only POST operation. The guest sees its original URL;
  // no vendor code, search payload, hit or metadata is rewritten.
  assert(e.completeNetwork(policy,request.sequence,{status:200,statusText:status[2],headers:h,body:raw,url:request.url,redirected:false}));
}
function pump(){
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);
  e.tick();
  for(const request of e.drainNetwork(policy).requests)complete(request);
}
function state(){
  return e.eval(`(()=>{
    const input=document.querySelector('input.SearchInput');
    const links=Array.from(document.querySelectorAll('.Story_title a')).map(a=>({title:a.textContent.trim(),href:a.getAttribute('href')}));
    return {query:input?.value??null,title:document.title,href:location.href,articles:document.querySelectorAll('article').length,links:links.slice(0,10),logs:globalThis.__hnGateLogs||[]};
  })()`);
}
function settle(predicate,label,rounds=80){
  for(let i=0;i<rounds;i++){const s=state();if(predicate(s))return s;if(i%10===0)console.error(label,i,JSON.stringify({query:s.query,title:s.title,articles:s.articles,links:s.links.slice(0,1),logs:s.logs.slice(-2)}));pump();}
  throw Error(label+' unproven: '+JSON.stringify(state()));
}
function input(text){
  e.eval(`(()=>{const a=document.querySelector('input.SearchInput');if(!a)throw Error('actual search control missing');a.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(a,${JSON.stringify(text)});a.dispatchEvent(new InputEvent('input',{bubbles:true,data:${JSON.stringify(text)},inputType:'insertText'}));a.dispatchEvent(new Event('change',{bubbles:true}));})()`);
}
function responseFor(query){return captures.slice().reverse().find(x=>x.query===query);}
function actualResult(s,q){
  const actual=responseFor(q);
  if(!actual||s.query!==q||s.articles<=0||s.links[0]?.title!==actual.first)return false;
  const ids=s.links.filter(x=>x.href?.startsWith('https://news.ycombinator.com/item?id=')).map(x=>new URL(x.href).searchParams.get('id'));
  return ids.length>=3&&ids.every((id,i)=>id===actual.ids[i]);
}
function verifyApp(s){
  const errors=s.logs.filter(x=>x.startsWith('error:')&&!/^error: Script failed: Module source unavailable: https:\/\/(?:cdn\.jsdelivr\.net\/npm\/search-insights@1\.1\.1|www\.google-analytics\.com\/analytics\.js)/.test(x));
  assert.deepEqual(errors,[],'unexpected application console errors');
  const diagnostics=e.eval(`(()=>{const r=__stasisTakeUnhandledRejections();return {dropped:r.dropped,reasons:r.rejections.map(x=>String(x.reason))}})()`);
  assert.deepEqual(diagnostics,{dropped:0,reasons:[]},'unexpected unhandled rejections');
}
try{
  if(phase==='freeze'){
    e=await createEngine({host,pool:false,layoutProvider});
    e.loadNativeDocument(fs.readFileSync(capture.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:capture.styles});
    e.configureNetwork(policy);
    e.eval("globalThis.__hnGateLogs=[];for(const k of ['error','warn'])console[k]=(...a)=>{if(__hnGateLogs.length<30)__hnGateLogs.push(k+': '+a.map(x=>String(x)+(x?.stack?' '+String(x.stack):'')).join(' ').slice(0,1000))};document.readyState='loading'");
    e.runScripts(capture.entries,page.href);
    assert(e.eval('__stasisScriptResults.every(x=>x.status==="ok")'));
    e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
    settle(s=>s.query!==null,'real input mounted');
    input('QuickJS');
    const first=settle(s=>actualResult(s,'QuickJS'),'first real search');
    verifyApp(first);
    e.eval("globalThis.__hnGateInput=document.querySelector('input.SearchInput');globalThis.__hnGateArticle=document.querySelector('article')");
    const snapshot=e.snapshotFull();fs.writeFileSync(artifact('snapshot.bin'),snapshot);
    const evidence={state:first,response:responseFor('QuickJS'),bytes:snapshot.length,pid:process.pid};
    fs.writeFileSync(artifact('first.json'),JSON.stringify(evidence));
    console.log('HN_SEARCH_FREEZE_PASS',JSON.stringify(evidence));
  }else{
    const saved=JSON.parse(fs.readFileSync(artifact('first.json'),'utf8'));
    const t=performance.now();
    e=await restoreEngine(fs.readFileSync(artifact('snapshot.bin')),{host,pool:false,layoutProvider});
    const restoreMs=Math.round(performance.now()-t);
    const before=state();assert.deepEqual(before,saved.state);verifyApp(before);
    assert.equal(e.eval("__hnGateInput===document.querySelector('input.SearchInput')&&__hnGateArticle===document.querySelector('article')"),true);
    input('WebAssembly');
    const second=settle(s=>actualResult(s,'WebAssembly'),'second real search');
    assert.notDeepEqual(second.links,before.links);verifyApp(second);
    console.log('HN_SEARCH_COLD_PASS',JSON.stringify({before,after:second,response:responseFor('WebAssembly'),restoreMs,originalPid:saved.pid,pid:process.pid}));
  }
}finally{if(e)e.dispose();}
