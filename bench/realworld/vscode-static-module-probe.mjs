// Independently verify the two exact observed public workbench static modules
// evaluate and export their actual APIs. Do not invoke experimentation service
// or any telemetry/auth method, and do not provide a networking host.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createEngine,moduleResolverHostEntry,NetworkPolicy} from '../../src/index.js';
const root='https://main.vscode-cdn.net/stable/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/';
const files=[
  ['out/vs/workbench/services/keybinding/browser/keyboardLayouts/layout.contribution.linux.js','keyboard.decoded.js','804fd42682ce91291869c9f99f1ced9a503ecc7dae6b507f898d2bad31e56f8f'],
  ['node_modules/tas-client/dist/tas-client.min.js','tas-client.decoded.js','ac0d34976a8a94bc86cb8c082e881eb587e5396b705e3e53fd462fa9cd99ca63'],
];
const sources=new Map(),resolved=[];
for(const [suffix,file,sha] of files){
  const p=path.resolve('realworld-results/vscode',file);
  assert.ok(fs.statSync(p).size<=2*1024*1024);
  const bytes=fs.readFileSync(p);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),sha);
  sources.set(root+suffix,new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
const host=moduleResolverHostEntry(url=>{resolved.push(url);return sources.get(url)??null});
const e=await createEngine({host,pool:false,maxGuestMemoryBytes:128*1024*1024});
try{
 const policy=new NetworkPolicy('https://vscode.dev/','vscode-static-module-probe');
 e.configureNetwork(policy);
 e.runScripts([],'https://vscode.dev/');
 const urls=files.map(x=>root+x[0]);
 e.eval('globalThis.result={status:"pending"};Promise.all('+JSON.stringify(urls)+'.map(url=>import(url))).then(([keyboard,tas])=>{globalThis.result={status:"ok",layouts:keyboard.KeyboardLayoutContribution.INSTANCE.layoutInfos.length,hasUS:keyboard.KeyboardLayoutContribution.INSTANCE.layoutInfos.some(x=>x.layout.layout==="us"),experimentType:typeof tas.ExperimentationService}},error=>{globalThis.result={status:"error",reason:String(error)}})');
 for(let i=0;i<20&&e.eval('result.status')==='pending';i++)e.tick();
 const result=e.eval('result');
 assert.equal(result.status,'ok',result.reason);
 assert.ok(result.layouts>1);
 assert.equal(result.hasUS,true);
 assert.equal(result.experimentType,'function');
 assert.deepEqual([...resolved].sort(),[...urls].sort());
 const requests=e.drainNetwork(policy).requests;
 assert.equal(requests.length,0);
 console.log(JSON.stringify({result,networkRequests:requests.length,resolved}));
}finally{e.dispose()}
