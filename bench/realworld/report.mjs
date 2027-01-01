import {expanded,outcome as expandedOutcome} from './expanded-actions.mjs';
import {readFileSync} from 'node:fs';
const sites = process.argv.slice(2);
let incomplete = false;
for (const name of sites) {
 const read = phase => { try{return JSON.parse(readFileSync('realworld-results/'+name+'/'+phase+'.json'));}catch{return null} };
 if(name==='desmos'){
  const gf=read('graph-meta'),gr=read('graph-restore');
  if(gf||gr){
    const a=gf?.proof?.state,b=gr?.restored,c=gr?.resumed?.state;
    const red=s=>s?.firstAnalysis?.graphable===true&&!s.firstAnalysis.error&&s.red>100&&s.redHits?.filter(Boolean).length>=6;
    const green=s=>s?.secondAnalysis?.graphable===true&&!s.secondAnalysis.error&&s.green>100&&s.greenHits?.filter(Boolean).length>=6;
    const pass=!!(gf&&gr&&gf.pid!==gr.pid&&gr.identity&&gr.resolverReads===0&&gr.result==='GRAPH_RENDER_PASS'&&
      red(a)&&red(c)&&green(c)&&JSON.stringify(a)===JSON.stringify(b)&&a.hash!==gf.initial?.state?.hash&&a.hash!==c.hash);
    console.log(JSON.stringify({name,bytes:gf?.bytes,freezeMs:gf?.freezeMs,restoreMs:gr?.restoreMs,freezeState:a,restoredState:b,afterRestore:c,
      rejections:gf?.diagnostics,feature:gr?.result,result:pass?'FEATURE_PASS':'GRAPH_RENDER_NOT_PROVEN'}));
    if(!pass)incomplete=true;
    continue;
  }
 }
 const f=read('freeze'),r=read('restore');
 const outcome={name,bytes:f?.snapshotBytes,freezeMs:f?.freezeMs,restoreMs:r?.restoreMs,freezeAction:f?.action,restoreAction:r?.action,freezeState:f?.appState,restoredState:r?.preActionState,afterRestore:r?.appState,errors:[...(f?.steps??[]),...(r?.steps??[])].filter(x=>x.error).map(x=>x.error),scriptErrors:f?.before?.scripts?.filter(x=>x.status==='error').map(x=>({src:x.src,error:x.error})),rejections:f?.rejections?.rejections?.map(x=>x.reason),fatal:f?.fatal||r?.fatal};
 let pass=expanded.has(name)&&expandedOutcome(name,f,r);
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
 // Excalidraw must change its actual saved scene AND draw pixels; scene-only
 // progress is reported honestly as partial, not a canvas rendering pass.
 let partial=false;
 if(differentProcess && name==='desmos'){
  const expression=(state,id,latex)=>state?.expressions?.some(x=>x.id===id&&x.latex===latex);
  partial=!!(r.calculatorIdentity&&f.action?.stored&&r.action?.stored&&expression(f.appState,'stasis-first-expression','y=x^2')&&expression(r.preActionState,'stasis-first-expression','y=x^2')&&expression(r.appState,'stasis-first-expression','y=x^2')&&expression(r.appState,'stasis-second-expression','y=x+1'));
 }
 if(differentProcess && name==='excalidraw'){
   const count=x=>x?.scenes?.find(s=>s.key==='excalidraw')?.elements;
   const sceneProgress=count(f.action?.before)===0&&count(f.appState)===1&&count(r.preActionState)===1&&count(r.appState)===2;
   pass=sceneProgress&&f.action.before.hash!==f.appState.hash&&r.preActionState.hash!==r.appState.hash&&f.appState.hash===r.preActionState.hash&&!outcome.errors.length;
   partial=sceneProgress&&!pass;
 }
 // No geometry-only or boot-only success for other canvas/editor sites.
 outcome.result=pass?'FEATURE_PASS':partial?(name==='desmos'?'PARTIAL_EXPRESSION_MODEL_PASS':'PARTIAL_SCENE_PASS'):differentProcess?'NOT_PROVEN':'BOOT_OR_RESTORE_FAIL';
 if(!pass)incomplete=true;
 console.log(JSON.stringify(outcome));
}
if(incomplete)process.exitCode=1;
