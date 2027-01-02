// Consume the *official* WPT manifest, not filename heuristics. One record
// per runnable URL/variant. "support" files are reported outside the denominator.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
export const hash=b=>createHash('sha256').update(b).digest('hex');
// Content-addressed tree identity including each relative name and digest.
// Never depend on mtime, platform directory ordering or absolute paths.
export function fingerprint(root,entries){
 const records=[];
 function add(relative){
  const pathname=path.join(root,relative),st=fs.lstatSync(pathname);
  if(st.isDirectory())for(const name of fs.readdirSync(pathname).sort())add(relative+'/'+name);
  else if(st.isFile())records.push([relative,hash(fs.readFileSync(pathname))]);
  else throw Error('Unexpected fingerprint entry: '+relative);
 }
 for(const name of entries)add(name);
 records.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
 return hash(JSON.stringify(records));
}
export function inventory(manifest){
 if(!manifest.items||typeof manifest.items!=='object')throw Error('Expected official WPT manifest');
 const cases=[],support={files:0};
 function walk(type,node,parts){
  for(const [name,child] of Object.entries(node)){
   const next=[...parts,name];
   if(Array.isArray(child)){
    if(typeof child[0]!=='string')throw Error('Malformed manifest leaf '+next.join('/'));
    if(type==='support'){support.files++;continue;}
    if(child.length<2)throw Error('No runnable variants: '+next.join('/'));
    const source=next.join('/');
    for(const entry of child.slice(1)){
     if(!Array.isArray(entry)||!(entry[0]===null||typeof entry[0]==='string'))throw Error('Malformed runnable variant '+source);
     const url=entry[0]??source;
     cases.push({type,source,url,gitBlobSha:child[0],metadata:entry.slice(1),id:JSON.stringify([type,source,url])});
    }
   }else if(child&&typeof child==='object')walk(type,child,next);
   else throw Error('Malformed manifest node');
  }
 }
 for(const [type,node] of Object.entries(manifest.items))walk(type,node,[]);
 cases.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 if(new Set(cases.map(t=>t.id)).size!==cases.length)throw Error('Duplicate manifest case');
 return {version:manifest.version,support,cases};
}
export function classification(c,source){
 if(c.type!=='testharness')return {reason:'requires '+c.type+' executor'};
 // Only simple documents/scripts. Variants, extra harness dependencies,
 // nested workers/frames, testdriver and server substitution require the
 // future full HTTP/browser-control adapter, not a guessed PASS.
 if(c.url.includes('?')||c.url.includes('#')||c.source.endsWith('.headers'))return {reason:'URL variant or server metadata'};
 if(/(?:\.sub\.|\.https\.|\.h2\.)/.test(c.source))return {reason:'requires specialized WPT server'};
 if(/\b(?:fetch|importScripts)\s*\(|\bnew\s+(?:XMLHttpRequest|WebSocket|EventSource)\b/.test(source))return {reason:'requires real WPT network/resource loading'};
 if(/^\s*\/\/\s*META:\s*(script|variant)\s*=/m.test(source))return {reason:'requires additional META script or variant'};
 if(/\.(?:html|htm)$/.test(c.source)&&c.url===c.source){
  const scripts=[...source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  if(!scripts.some(m=>/\bsrc\s*=\s*["']?\/resources\/testharness\.js/.test(m[1])))return {reason:'no direct official testharness reference'};
  for(const [,attrs,body] of scripts){
   if(!attrs.trim())continue;
   const m=attrs.trim().match(/^src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))$/i);
   if(!m||!['/resources/testharness.js','/resources/testharnessreport.js'].includes(m[1]||m[2]||m[3])||body.trim())return {reason:'requires custom script loading'};
  }
  if(/<(iframe|img|audio|video|object|embed)\b|\btest_driver\b/i.test(source))return {reason:'requires document subresource or browser controls'};
  // WPT links to requirements and credits are metadata, not requested
  // subresources. All unrecognized rel values remain conservatively blocked.
  for(const [,attrs] of source.matchAll(/<link\b([^>]*)>/gi)){
   const rel=attrs.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
   if(!rel||!(rel[1]||rel[2]||rel[3]).toLowerCase().split(/\s+/).every(v=>['help','author','license','canonical'].includes(v)))return {reason:'requires linked subresource'};
  }
  return {mode:'html'};
 }
 if(c.source.endsWith('.any.js')){
  if(c.url===c.source.replace(/\.js$/,'.html'))return {mode:'script'};
  if(c.url===c.source.replace(/\.js$/,'.worker.html'))return {mode:'worker'};
 }
 if(c.source.endsWith('.window.js')&&c.url===c.source.replace(/\.js$/,'.html'))return {mode:'script'};
 if(c.source.endsWith('.worker.js')&&c.url===c.source.replace(/\.js$/,'.html'))return {mode:'worker'};
 return {reason:'unsupported generated realm or document type'};
}
export function summarize(cases,results){
 const counts={total:cases.length,pass:0,fail:0,timeout:0,unsupported:0,error:0,unrun:0};
 const byType={},byDirectory={},assertions={pass:0,fail:0,timeout:0,notrun:0,preconditionFailed:0,unknown:0},seen=new Set();
 const map=new Map(results.map(r=>[r.id,r]));
 if(map.size!==results.length)throw Error('Duplicate test result');
 for(const c of cases){
  const bucket=byType[c.type]??={total:0,pass:0,fail:0,timeout:0,unsupported:0,error:0,unrun:0};
  const result=map.get(c.id),status=result?.status??'unrun';
  const dir=c.source.split('/')[0],directory=byDirectory[dir]??={total:0,pass:0,fail:0,timeout:0,unsupported:0,error:0,unrun:0};
  if(!Object.hasOwn(counts,status)||status==='total')throw Error('Unknown status: '+status);
  counts[status]++;bucket[status]++;bucket.total++;directory[status]++;directory.total++;seen.add(c.id);
  for(const t of result?.report?.tests??[]){const label=['pass','fail','timeout','notrun','preconditionFailed'][t.status]??'unknown';assertions[label]++;}
 }
 if(results.some(r=>!seen.has(r.id)))throw Error('Unknown test result');
 return {counts,byType,byDirectory,observedAssertions:assertions};
}
