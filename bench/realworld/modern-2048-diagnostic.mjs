// Partial behavioral diagnostic, not a graphics pass. First capture and
// freeze the real deployment with prepare.py/probe.mjs play2048 freeze.
// Then run this file in two separate processes: advance and restore.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {restoreEngine,moduleResolverHostEntry} from '../../src/index.js';
const phase=process.argv[2],dir=path.resolve('realworld-results/play2048');
if(!['advance','restore'].includes(phase))throw Error('advance or restore required');
const hash=x=>createHash('sha256').update(x).digest('hex');
const host=moduleResolverHostEntry(url=>{
 try{const u=new URL(url);if(u.origin!=='https://play2048.co'||u.username||u.password)return null;
 const f=path.join(dir,hash(url));return fs.existsSync(f)?fs.readFileSync(f,'utf8'):null;}catch{return null;}
});
const e=await restoreEngine(fs.readFileSync(path.join(dir,phase==='advance'?'snapshot.bin':'modern-input-advanced.bin')),{host,pool:false});
function inspect(key=null){
 const s=e.eval(`(()=>{let key=${JSON.stringify(key)},c=document.querySelector('canvas');
    if(!key){let keys=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i));key=keys.sort((a,b)=>localStorage.getItem(b).length-localStorage.getItem(a).length)[0];}
    return {key,save:localStorage.getItem(key),score:document.body.textContent.replace(/\\s+/g,' ').match(/Score .{0,80}/)?.[0],canvasClass:c?.className,canvasSize:[c?.width,c?.height],identity:globalThis.__modernCanvas===c,transfer:typeof c?.transferControlToOffscreen,webgl:c?.getContext('webgl')===null,webgl2:c?.getContext('webgl2')===null};
 })()`);
 const {save,...rest}=s;if(typeof save!=='string'||save.length<512)throw Error('deployed game save unavailable');return {...rest,saveHash:hash(save),saveBytes:save.length};
}
try{
 if(phase==='advance')e.eval("globalThis.__modernCanvas=document.querySelector('canvas')");
 const before=inspect();assert.ok(before.canvasClass.includes('opacity-0'),'expected currently unproven renderer');
 if(phase==='restore'){
   const prior=JSON.parse(fs.readFileSync(path.join(dir,'modern-input-advanced.json'),'utf8'));
   assert.notEqual(prior.pid,process.pid);assert.deepEqual(before,prior.after);
 }
 let after=before,key=null;
 for(const k of ['ArrowLeft','ArrowDown','ArrowRight','ArrowUp']){
   e.eval(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(k)},code:${JSON.stringify(k)},bubbles:true,cancelable:true}))`);
   e.tick();e.tick();
   after=inspect(before.key);
   if(after.saveHash!==before.saveHash){key=k;break;}
 }
 assert.ok(key&&after.identity,'actual directional input did not change saved game');
 assert.ok(after.canvasClass.includes('opacity-0'),'renderer state changed; re-evaluate graphics gate');
 const result={result:'MODEL_INPUT_ONLY_NOT_RENDERED',phase,pid:process.pid,before,after,key};
 if(phase==='advance'){fs.writeFileSync(path.join(dir,'modern-input-advanced.bin'),e.snapshotFull());fs.writeFileSync(path.join(dir,'modern-input-advanced.json'),JSON.stringify(result));}
 console.log(JSON.stringify(result));
}finally{e.dispose();}
