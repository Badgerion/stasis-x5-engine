// Shared bounded execution path using the unmodified upstream harness.
function runScript(e,code,src,url){
  const result=e.runScripts([{kind:'classic',code,src}],url);
  if(result.length!==1||result[0].status!=='ok')throw Error('Script execution failed: '+JSON.stringify(result));
}
export function windowTests(e,entry,source,url,harness,base){
  if(entry.mode==='html')e.loadNativeDocument(source,{viewport:{width:800,height:600}});
  else e.loadNativeDocument('<!doctype html><html><head></head><body></body></html>',{viewport:{width:800,height:600}});
  e.runScripts([],url);
  runScript(e,harness,base+'resources/testharness.js',url);
  e.eval("setup({explicit_done:true});globalThis.__wptResult=null;add_completion_callback((tests,status)=>{__wptResult={tests:tests.map(t=>({name:t.name,status:t.status,message:t.message})),status:status.status,message:status.message};});true");
  if(entry.mode==='html'){
    // The pinned subset contains only classic inline test bodies plus two
    // official harness script tags. report.js is only an HTML result UI.
    let scripts=0;
    for(const [,attributes,script] of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
      const m=attributes.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      if(m){
        if(!['/resources/testharness.js','/resources/testharnessreport.js'].includes(m[1]||m[2]||m[3]))throw Error('Unexpected WPT dependency');
        if(script.trim())throw Error('Unexpected external script body');
      }else{
        if(attributes.trim())throw Error('Unexpected inline script type');
        runScript(e,script,url+'#inline-'+(++scripts),url);
      }
    }
    if(!scripts)throw Error('No inline test script');
  }else runScript(e,source,url,url);
  e.eval("done();document.readyState='complete';window.dispatchEvent(new Event('load'));true");
  for(let i=0;i<128;i++){
    e.tick();
    const report=e.eval('__wptResult');
    if(report)return report;
  }
  throw Error('WPT window test did not complete within 128 ticks');
}
export function workerTests(e,entry,source,url,harness){
  // Use the genuine WPT dedicated worker harness's structured-cloned
  // messages. Scripts marked META: global=worker run in a native Stasis
  // dedicated worker context, not an emulated main-realm global.
  e.runScripts([],url);
  const runner=new URL('stasis-conformance-probe.js',url).href;
  e.registerModules({[runner]:harness+'\n'+source+'\n;done();'},url);
  e.eval("globalThis.__wptMessages=[];globalThis.__wptWorker=new Worker("+JSON.stringify(runner)+");__wptWorker.onmessage=e=>__wptMessages.push(e.data);__wptWorker.onerror=e=>__wptMessages.push({type:'error',message:e.message});true");
  for(let i=0;i<128;i++){
    e.tick();
    const messages=e.eval('__wptMessages');
    const error=messages.find(x=>x.type==='error');if(error)throw Error('WPT worker script failed: '+error.message);
    const complete=messages.find(x=>x.type==='complete');
    if(complete)return {tests:complete.tests.map(t=>({name:t.name,status:t.status,message:t.message})),status:complete.status.status,message:complete.status.message};
  }
  throw Error('WPT dedicated worker test did not complete within 128 ticks');
}
