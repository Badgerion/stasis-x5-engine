// Actual deployed Svelte playground sandbox bootstrap/handshake proof.
// Capture with prepare.py svelte and probe.mjs svelte freeze on the same
// build, without opting into the still-unimplemented nested-WASM bundler.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {restoreEngine,moduleResolverHostEntry} from '../../src/index.js';
const dir=path.resolve('realworld-results/svelte');
const manifest=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const origin=new URL(manifest.url).origin;
const host=moduleResolverHostEntry(url=>{
 if(new URL(url).origin!==origin)return null;
 const file=path.join(dir,createHash('sha256').update(url).digest('hex'));
 return fs.existsSync(file)?fs.readFileSync(file,'utf8'):null;
});
const e=await restoreEngine(fs.readFileSync(path.join(dir,'snapshot.bin')),{host,pool:false});
try{
 const frame=e.eval("__stasisFrameIds().find(f=>f.title==='Result')");
 assert.ok(frame?.loaded,'Original Result iframe did not load');
 assert.equal(e.eval("document.querySelector('iframe[title=Result]').contentDocument===null"),true);
 const model=e.eval("document.querySelector('.cm-content')?.cmTile?.view?.state?.doc?.toString()");
 assert.ok(model?.includes('$state'),'Editor model missing on restore');
 // The actual srcdoc script registers the message listener and style
 // element. Its parent then issues catch_clicks on the frame's load event,
 // causing this actual body click listener to be registered.
 const state=e.evalFrame(frame.id,`({
    ready:document.readyState,origin,
    injectedStyle:!!document.querySelector('style#injected'),
    messageHandlers:(_listeners.message||[]).length,
    bodyClickHandlers:(document.body._listeners?.click||[]).length,
    theme:document.body.className,
    compiledHeading:document.querySelector('h1')?.textContent||null
 })`);
 assert.equal(state.ready,'complete');assert.equal(state.origin,'null');
 assert.ok(state.injectedStyle&&state.messageHandlers>0&&state.bodyClickHandlers>0);
 console.log(JSON.stringify({result:'DEPLOYED_FRAME_HANDSHAKE_PASS',frame,state,editorModelPreserved:true,
   overlay:e.eval("document.querySelector('.iframe-container')?.textContent||''"),
   note:'Sandbox bootstrap and data-channel handshake only; deployed compiled output is not asserted.'}));
}finally{e.dispose();}
