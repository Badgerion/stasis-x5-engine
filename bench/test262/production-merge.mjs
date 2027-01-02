import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {hash} from '../conformance/wpt-inventory.mjs';
import {variants,summarize} from './production-policy.mjs';
const [, ,inventoryPath,out,...paths]=process.argv;
if(!inventoryPath||!out||!paths.length)throw Error('Usage: production-merge.mjs inventory.json out.json shard1.json [shard2.json ...]');
const bytes=fs.readFileSync(inventoryPath),inventory=JSON.parse(bytes);
const lock=JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),'production-lock.json')));
if(hash(bytes)!==lock.inventorySha256||inventory.upstreamCommit!==lock.upstreamCommit||inventory.knownVariants!==lock.variants)throw Error('Invalid full inventory');
const tasks=variants(inventory),inputs=paths.map(p=>JSON.parse(fs.readFileSync(p))),first=inputs[0];
for(const k of ['runtimeFingerprint','runnerFingerprint'])if(!/^[a-f0-9]{64}$/.test(first[k]))throw Error('Missing fingerprint '+k);
for(const r of inputs){
 if(r.inventorySha256!==lock.inventorySha256||r.upstreamCommit!==lock.upstreamCommit||r.counts.total!==tasks.length)throw Error('Report inventory mismatch');
 for(const k of ['runtimeFingerprint','runnerFingerprint','node','platform','arch'])if(r[k]!==first[k])throw Error('Mixed report identity: '+k);
}
const results=inputs.flatMap(r=>r.results);
const summary=summarize(tasks,results);
const report={upstreamCommit:lock.upstreamCommit,inventorySha256:lock.inventorySha256,runtimeFingerprint:first.runtimeFingerprint,runnerFingerprint:first.runnerFingerprint,node:first.node,platform:first.platform,arch:first.arch,selections:inputs.map(r=>r.selection),...summary,results};
fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report.counts));
if(results.some(r=>r.status!=='pass'))process.exitCode=1;
