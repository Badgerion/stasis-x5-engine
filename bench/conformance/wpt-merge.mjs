// Merge disjoint shard reports without shrinking the pinned denominator.
import fs from 'node:fs';
import {summarize} from './wpt-inventory.mjs';
const [, , inventoryPath, out, ...reports]=process.argv;
if(!inventoryPath||!out||!reports.length)throw Error('Usage: node wpt-merge.mjs inventory.json out.json shard1.json [shard2.json ...]');
const inv=JSON.parse(fs.readFileSync(inventoryPath));
const inputs=reports.map(p=>JSON.parse(fs.readFileSync(p)));
const first=inputs[0];
const harnessOutput=first.harnessOutput??'default';
if(!['default','off'].includes(harnessOutput)||(first.profile==='local-wpt-service-v4-headless-output-v1')!==(harnessOutput==='off'))throw Error('Invalid harness output/profile identity');
 for(const k of ['runtimeFingerprint','runnerFingerprint','guestSha256','guestBootstrapSha256'])if(!/^[a-f0-9]{64}$/.test(first[k]))throw Error('Missing or invalid required report fingerprint: '+k);
for(const r of inputs){
 for(const k of ['upstream','manifestSha256'])if(r[k]!==inv[k])throw Error('Inventory identity mismatch: '+k);
 for(const k of ['guestSha256','guestBootstrapSha256','runtimeFingerprint','runnerFingerprint','profile','node','platform','arch','manifestVersion'])if(r[k]!==first[k])throw Error('Mixed runtime/report identity: '+k);
 if((r.harnessOutput??'default')!==harnessOutput)throw Error('Mixed runtime/report identity: harnessOutput');
 if(r.counts.total!==inv.cases.length)throw Error('Wrong denominator');
}
const results=inputs.flatMap(r=>r.results);
const summary=summarize(inv.cases,results);
const output={profile:first.profile,harnessOutput,runtimeFingerprint:first.runtimeFingerprint,runnerFingerprint:first.runnerFingerprint,platform:first.platform,arch:first.arch,upstream:inv.upstream,manifestSha256:inv.manifestSha256,manifestVersion:first.manifestVersion,guestSha256:first.guestSha256,guestBootstrapSha256:first.guestBootstrapSha256,node:first.node,support:first.support,selections:inputs.map(r=>r.selection),...summary,results};
fs.writeFileSync(out,JSON.stringify(output,null,2)+'\n');
console.log(JSON.stringify(output.counts));
if(results.some(r=>r.status!=='pass'))process.exitCode=1;
