/* Real JSON Editor Online Astro/React/Svelte application gate.
 * Capture public assets with: python3 bench/realworld/prepare.py json
 * Run separate processes: node bench/realworld/json-editor.mjs freeze|restore
 * No account, uploads, server-side writes, or third-party script authority.
 * Actual application/editor source is unchanged.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';

const [phase='freeze']=process.argv.slice(2);
assert(['freeze','restore'].includes(phase),'expected freeze or restore');
const dir=path.resolve('realworld-results/json');
const tag=process.env.STASIS_JSON_GATE_TAG||'default';
assert(/^[a-z0-9-]{1,32}$/.test(tag),'invalid artifact tag');
const artifact=suffix=>path.join(dir,'json-editor-'+tag+'-'+suffix);
const capture=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const page=new URL(capture.url);
const policy=new NetworkPolicy(page.href,'realworld-json-editor');
const cacheKey=url=>path.join(dir,createHash('sha256').update(url).digest('hex'));
const modules=new Map(capture.entries.filter(x=>x.src&&x.code).map(x=>[x.src,x.code]));
let fetchCount=0;
const sameOrigin=url=>{try{const u=new URL(url);return u.protocol==='https:'&&u.origin===page.origin&&!u.username&&!u.password}catch{return false}};
const host=moduleResolverHostEntry(url=>{
  if(!sameOrigin(url)||fetchCount>=180)return null;
  if(modules.has(url))return modules.get(url);
  const file=cacheKey(url);
  let raw=fs.existsSync(file)?fs.readFileSync(file):null;
  if(!raw&&phase==='freeze'){
    const p=spawnSync('curl',['--proto','=https','--max-time','10','--max-filesize','8388608','-fsS',url],{maxBuffer:8400000,timeout:13000});
    if(p.status===0&&p.stdout.length){raw=p.stdout;fs.writeFileSync(file,raw);}
  }
  fetchCount++;
  if(!raw)return null;
  const source=raw.toString('utf8');modules.set(url,source);return source;
});
const network=[];
const nativeHelper=process.env.STASIS_REALWORLD_NATIVE_LAYOUT_HELPER;
const layoutProvider=nativeHelper?((tree,viewport,extras)=>{
  const p=spawnSync(nativeHelper,[],{input:JSON.stringify([tree,viewport,extras]),encoding:'utf8',maxBuffer:64*1024*1024,timeout:90000});
  if(p.error||p.status!==0)throw Error('bounded native layout helper failed: '+String(p.error||p.stderr));
  const result=JSON.parse(p.stdout);if(result.e)throw Error(result.e);return result.v;
}):undefined;
let e;
function log(label,data){console.error(label,JSON.stringify(data));}
function pump(rounds=1){
  for(let i=0;i<rounds;i++){
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);
    e.tick();
    const batch=e.drainNetwork(policy);
    for(const r of batch.requests||[]){
      if(r.method!=='GET'||!sameOrigin(r.url)||network.length>=12){
        e.completeNetwork(policy,r.sequence,'denied');network.push({url:r.url,status:'denied'});continue;
      }
      const file=cacheKey('json-gate-network:'+r.url),headerFile=file+'.headers',bodyFile=file+'.body';
      let headers,body;
      if(fs.existsSync(headerFile)&&fs.existsSync(bodyFile)){
        headers=fs.readFileSync(headerFile,'utf8');body=fs.readFileSync(bodyFile);
      }else if(phase==='freeze'){
        const p=spawnSync('curl',['--proto','=https','--max-time','10','--max-filesize','4194304','-sS','-H','Origin: '+page.origin,'-D',headerFile,r.url],{maxBuffer:4205000,timeout:13000});
        if(p.status===0&&fs.existsSync(headerFile)){headers=fs.readFileSync(headerFile,'utf8');body=p.stdout;fs.writeFileSync(bodyFile,body);}
      }
      if(!headers||!body){e.completeNetwork(policy,r.sequence,'transport-error');network.push({url:r.url,status:'transport-error'});continue;}
      const lines=headers.trim().split(/\r?\n\r?\n/).at(-1).split(/\r?\n/);
      const status=lines.shift()?.match(/^HTTP\/\S+\s+(\d+)\s*(.*)/);
      if(!status){e.completeNetwork(policy,r.sequence,'transport-error');continue;}
      const h=lines.map(l=>{const j=l.indexOf(':');return j>0?[l.slice(0,j).trim(),l.slice(j+1).trim()]:null}).filter(Boolean);
      e.completeNetwork(policy,r.sequence,{status:+status[1],statusText:status[2],headers:h,body,url:r.url,redirected:false});
      network.push({url:r.url,status:+status[1]});
    }
  }
}
function state(){
  return e.eval(`(()=>{
    const el=document.querySelector('.left-panel .jse-main');
    const editor=globalThis.editorLeft;
    const root=document.querySelector('astro-island[component-url*="/App."]');
    const key=root&&Object.keys(root).find(k=>k.startsWith('__reactContainer$'));
    const current=key&&root[key]?.stateNode;
    return {
      root:root?{children:root.children.length,text:root.textContent.slice(0,150),pending:current?.pendingLanes,suspended:current?.suspendedLanes,pinged:current?.pingedLanes}:null,
      timers:__stasisTimers.length,
      islands:Array.from(document.querySelectorAll('astro-island')).map(i=>({url:i.getAttribute('component-url'),hydrated:!i.hasAttribute('ssr')})),
      editorCount:document.querySelectorAll('.jse-main').length,
      ready:typeof editor?.get==='function'&&typeof editor?.set==='function',
      model:typeof editor?.get==='function'?editor.get():null,
      mounted:!!el,
      toggle:el?.querySelector('.jse-boolean-toggle')?.textContent??null,
      tree:!!el?.querySelector('.jse-tree-mode'),
      logs:globalThis.__jsonGateLogs||[]
    };
  })()`);
}
function settle(predicate,label,attempts=60){
  for(let i=0;i<attempts;i++){
    const s=state();if(predicate(s))return s;
    if(i%5===0)log(label+' turn '+i,{islands:s.islands,ready:s.ready,editorCount:s.editorCount,model:s.model,root:s.root,timers:s.timers,logs:s.logs.slice(-4)});
    pump();
  }
  const s=state();throw Error(label+' not established: '+JSON.stringify(s).slice(0,12000));
}
function isValue(s,value){return s.model?.json?.stasisFlag===value;}
function verifyApplication(s){
  assert(s.ready&&s.mounted&&s.tree&&s.editorCount>=2&&s.islands.every(x=>x.hydrated),'original editors/islands must remain mounted');
  const failures=s.logs.filter(x=>x.startsWith('error:')&&
    !/^error: Script failed: Module source unavailable: https:\/\/(?:www\.googletagmanager\.com|cdn\.intergient\.com)\//.test(x));
  assert.deepEqual(failures,[],'unexpected application console error');
  const rejections=e.eval(`(()=>{const r=__stasisTakeUnhandledRejections();return {dropped:r.dropped,reasons:r.rejections.map(x=>String(x.reason))}})()`);
  assert.deepEqual(rejections,{dropped:0,reasons:[]},'unexpected unhandled rejection');
}
try{
  if(phase==='freeze'){
    e=await createEngine({pool:false,host,layoutProvider});
    e.loadNativeDocument(fs.readFileSync(capture.html,'utf8'),{viewport:{width:1280,height:800},stylesheets:capture.styles});
    e.configureNetwork(policy);
    e.eval("globalThis.__jsonGateLogs=[];for(const k of ['warn','error'])console[k]=(...a)=>{if(__jsonGateLogs.length<50)__jsonGateLogs.push(k+': '+a.map(x=>String(x)+(x?.stack?' '+String(x.stack):'')).join(' ').slice(0,1600))};document.readyState='loading'");
    e.runScripts(capture.entries,page.href);
    assert(e.eval('__stasisScriptResults.every(x=>x.status==="ok")'),'actual Astro script failed');
    e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
    const boot=settle(s=>s.ready&&s.mounted&&s.editorCount>=2&&s.islands.every(x=>x.hydrated),'editor boot');
    log('boot',boot);
    // The deployed application publicly exposes its editor objects for
    // external content edits. Seed a real JSON document using that API,
    // then exercise the rendered editor control as a normal user would.
    e.eval("(()=>{const b=document.querySelector('.left-panel button[title^=\"Switch to tree mode\"]');if(!b)throw Error('real tree mode toolbar button missing');b.click();})()");
    log('tree mode ready',settle(s=>s.tree,'tree mode'));
    e.eval("editorLeft.set({json:{stasisFlag:false,stasisCount:1}})");
    settle(s=>isValue(s,false)&&s.toggle!==null,'seed document');
    e.eval("globalThis.__jsonGateEditor=editorLeft;globalThis.__jsonGateNode=document.querySelector('.left-panel .jse-main');(()=>{const toggle=__jsonGateNode.querySelector('.jse-boolean-toggle');for(const type of ['mousedown','mouseup','click'])toggle.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,button:0,buttons:type==='mousedown'?1:0}));})()");
    const first=settle(s=>isValue(s,true),'actual boolean click');
    log('first click',first);
    verifyApplication(first);
    const snapshot=e.snapshotFull();
    fs.writeFileSync(artifact('snapshot.bin'),snapshot);
    fs.writeFileSync(artifact('first.json'),JSON.stringify({model:first.model,bytes:snapshot.length,modules:fetchCount,pid:process.pid}));
    console.log('JSON_EDITOR_FREEZE_PASS',JSON.stringify({model:first.model,bytes:snapshot.length,modules:fetchCount,pid:process.pid}));
  }else{
    const saved=JSON.parse(fs.readFileSync(artifact('first.json'),'utf8'));
    const t=performance.now();
    e=await restoreEngine(fs.readFileSync(artifact('snapshot.bin')),{pool:false,host,layoutProvider});
    const restoredMs=Math.round(performance.now()-t);
    // No boot script or tick before these checks.
    const restored=state();
    assert.deepEqual(restored.model,saved.model);
    verifyApplication(restored);
    assert.equal(e.eval("editorLeft===__jsonGateEditor&&document.querySelector('.left-panel .jse-main')===__jsonGateNode"),true);
    assert.equal(e.eval("typeof __jsonGateNode.querySelector('.jse-boolean-toggle')?.click"),'function');
    e.eval("(()=>{const toggle=__jsonGateNode.querySelector('.jse-boolean-toggle');for(const type of ['mousedown','mouseup','click'])toggle.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,button:0,buttons:type==='mousedown'?1:0}));})()");
    const second=settle(s=>isValue(s,false),'new click after cold restore');
    assert.equal(second.model.json.stasisCount,1);
    verifyApplication(second);
    console.log('JSON_EDITOR_COLD_PASS',JSON.stringify({before:saved.model,after:second.model,restoreMs:restoredMs,originalPid:saved.pid,pid:process.pid,network,modules:fetchCount}));
  }
}finally{if(e)e.dispose();}
