// Compare, never merge, explicitly distinct upstream harness output modes.
// A named subtest is a testharness Test instance, not an assert_* call.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const identity=['upstream','manifestSha256','manifestVersion','runtimeFingerprint','runnerFingerprint','guestSha256','guestBootstrapSha256','platform','arch','node'];
function index(results){
 const map=new Map();
 for(const r of results){
  if(typeof r.id!=='string'||map.has(r.id))throw Error('Duplicate or invalid case ID');
  map.set(r.id,r);
 }
 return map;
}
const statuses=v=>v?{status:v.status,tests:v.tests.map(t=>({name:t.name,status:t.status}))}:null;
const verdict=r=>r.report?{
 status:r.report.status,message:r.report.message??null,
 tests:r.report.tests.map(t=>({name:t.name,status:t.status,message:t.message??null}))
}:null;
export function compareOutputModes(defaultReport,headlessReport){
 for(const key of identity)if(defaultReport[key]===undefined||defaultReport[key]!==headlessReport[key])throw Error('Comparison identity mismatch: '+key);
 if(defaultReport.profile!=='local-wpt-service-v4'||defaultReport.harnessOutput!=='default'||headlessReport.profile!=='local-wpt-service-v4-headless-output-v1'||headlessReport.harnessOutput!=='off')throw Error('Expected paired explicit default and headless profiles');
 if(defaultReport.counts?.total!==headlessReport.counts?.total)throw Error('Comparison denominator mismatch');
 const a=index(defaultReport.results),b=index(headlessReport.results);
 if(a.size!==b.size||[...a.keys()].some(id=>!b.has(id)))throw Error('Comparison attempted case IDs differ');
 const changes=[];let identical=0,sameStatuses=0,recordedDefault=0,recordedHeadless=0,comparableRecordCases=0;
 for(const [id,x] of a){
  const y=b.get(id),av=verdict(x),bv=verdict(y);
  if(Number.isSafeInteger(x.report?.harnessAssertRecordCount)&&Number.isSafeInteger(y.report?.harnessAssertRecordCount)){
   comparableRecordCases++;recordedDefault+=x.report.harnessAssertRecordCount;recordedHeadless+=y.report.harnessAssertRecordCount;
  }
  const sameStatus=x.status===y.status&&JSON.stringify(statuses(av))===JSON.stringify(statuses(bv));
  if(sameStatus)sameStatuses++;
  if(x.status===y.status&&JSON.stringify(av)===JSON.stringify(bv)){identical++;continue;}
  changes.push({id,sameStatus,defaultStatus:x.status,headlessStatus:y.status,defaultVerdict:av,headlessVerdict:bv,defaultReason:x.reason??x.message??null,headlessReason:y.reason??y.message??null});
 }
 return {format:'stasis-wpt-output-mode-comparison-v1',...Object.fromEntries(identity.map(k=>[k,defaultReport[k]])),manifestCaseTotal:defaultReport.counts.total,comparedCases:a.size,identicalCaseAndNamedStatuses:sameStatuses,identicalCaseAndNamedVerdicts:identical,changes,recordCounts:{comparableRecordCases,default:recordedDefault,headless:recordedHeadless},scope:'Harness assert records are diagnostics, not named subtest counts; unrun cases remain outside this comparison.'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [a,b,out]=process.argv.slice(2);
 if(!a||!b||!out)throw Error('Usage: node wpt-output-comparison.mjs DEFAULT.json HEADLESS.json OUT.json');
 const report=compareOutputModes(JSON.parse(fs.readFileSync(a,'utf8')),JSON.parse(fs.readFileSync(b,'utf8')));
 fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({compared:report.comparedCases,identicalStatuses:report.identicalCaseAndNamedStatuses,identical:report.identicalCaseAndNamedVerdicts,changed:report.changes.length,recordCounts:report.recordCounts}));
}
