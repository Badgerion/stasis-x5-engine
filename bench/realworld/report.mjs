import {readFileSync} from 'node:fs';
const sites = process.argv.slice(2);
let incomplete = false;
for (const name of sites) {
 const read = phase => { try{return JSON.parse(readFileSync('realworld-results/'+name+'/'+phase+'.json'));}catch{return null} };
 const f=read('freeze'),r=read('restore');
 const outcome={name,bytes:f?.snapshotBytes,freezeMs:f?.freezeMs,restoreMs:r?.restoreMs,freezeAction:f?.action,restoreAction:r?.action,freezeState:f?.appState,restoredState:r?.preActionState,afterRestore:r?.appState,errors:[...(f?.steps??[]),...(r?.steps??[])].filter(x=>x.error).map(x=>x.error),scriptErrors:f?.before?.scripts?.filter(x=>x.status==='error').map(x=>({src:x.src,error:x.error})),fatal:f?.fatal||r?.fatal};
 let pass=false;
 const differentProcess=!!(f&&r&&f.pid!==r.pid&&r.identity===true&&!outcome.fatal);
 if (differentProcess && name==='w3')pass=f.appState?.selected===1&&r.preActionState?.selected===1&&r.appState?.selected===2;
 if (differentProcess && (['todo','todo-vue','todo-svelte','vue'].includes(name))){
   pass=f.appState?.items?.some(x=>x.includes('Stasis local first task'))&&r.preActionState?.items?.some(x=>x.includes('Stasis local first task'))&&r.appState?.items?.some(x=>x.includes('Stasis local first task'))&&r.appState?.items?.some(x=>x.includes('Stasis local second task'))&&r.appState?.checkboxes?.[0]===true;
 }
 if (differentProcess && name==='react'){
   pass=f.action?.changed===true&&r.action?.changed===true&&JSON.stringify(f.action.after)===JSON.stringify(r.action.before);
 }
 if(differentProcess && name==='calc')pass=f.action?.adapter==='native click'&&r.action?.adapter==='native click'&&r.appState?.internal===23&&r.appState?.output?.trim()==='23';
 if(differentProcess && name==='hn')pass=f.appState?.query==='QuickJS'&&r.preActionState?.query==='QuickJS'&&r.appState?.query==='WebAssembly'&&f.appState?.results?.length>0&&r.appState?.results?.length>0&&JSON.stringify(f.appState.results)!==JSON.stringify(r.appState.results);
 // No geometry-only or boot-only success for canvas/editor sites. Add actual app-specific assertions first.
 outcome.result=pass?'FEATURE_PASS':differentProcess?'NOT_PROVEN':'BOOT_OR_RESTORE_FAIL';
 if(!pass)incomplete=true;
 console.log(JSON.stringify(outcome));
}
if(incomplete)process.exitCode=1;
