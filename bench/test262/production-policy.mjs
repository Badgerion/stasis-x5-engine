// Conservative initial production Test262 adapter policy.
// These explicit feature probes guard against the especially dangerous case
// where a negative assertion throws because the declared feature is absent.
// Unknown feature labels remain visible, not guessed.
export const featureProbes={
 Temporal:"typeof Temporal==='object'&&typeof Temporal.Instant==='function'",
 BigInt:"typeof BigInt==='function'",
 Symbol:"typeof Symbol==='function'",
 SharedArrayBuffer:"typeof SharedArrayBuffer==='function'",
 Atomics:"typeof Atomics==='object'",
 'iterator-helpers':"typeof Iterator==='function'&&typeof Iterator.prototype.map==='function'",
 'resizable-arraybuffer':"(()=>{const b=new ArrayBuffer(1,{maxByteLength:2});return b.resizable===true&&typeof b.resize==='function'})()",
 'arraybuffer-transfer':"typeof ArrayBuffer.prototype.transfer==='function'&&typeof ArrayBuffer.prototype.transferToFixedLength==='function'",
 'set-methods':"['union','intersection','difference','symmetricDifference','isSubsetOf','isSupersetOf','isDisjointFrom'].every(x=>typeof Set.prototype[x]==='function')",
 'promise-with-resolvers':"typeof Promise.withResolvers==='function'",
 'regexp-v-flag':"(()=>{try{return new RegExp('a','v').unicodeSets===true}catch{return false}})()",
};
export const supportedHooks=new Set(['detachArrayBuffer','evalScript','global']);
export function classification(test,source,includes){
 const phase=test.negative?.phase;
 if(phase==='parse'||phase==='resolution')return {reason:'requires independent '+phase+' stage observation'};
 if(phase&&phase!=='runtime')return {reason:'unknown negative stage '+phase};
 if(phase==='runtime'&&(test.flags.includes('module')||test.flags.includes('async')))return {reason:'requires independent module/async runtime stage observation'};
 if(phase==='runtime'&&test.negative.type==='SyntaxError')return {reason:'requires independent parse/runtime distinction for SyntaxError'};
 if(test.flags.some(x=>x==='CanBlockIsTrue'||x==='CanBlockIsFalse'))return {reason:'requires concurrent agent/Atomics host policy'};
 for(const flag of test.flags)if(!['generated','async','noStrict','onlyStrict','module','raw'].includes(flag))return {reason:'unknown Test262 flag '+flag};
 for(const text of [source,...includes]){
  if(/\$262\s*\[/.test(text))return {reason:'dynamic Test262 host hook requires implementation'};
  const hooks=[...text.matchAll(/\$262\s*\.\s*([\w$]+)/g)].map(x=>x[1]);
  for(const h of hooks)if(!supportedHooks.has(h))return {reason:'unsupported $262.'+h};
 }
 if(test.flags.includes('raw')&&(test.flags.includes('async')||test.includes.length))return {reason:'requires explicit raw async/include semantics'};
 return {mode:test.flags.includes('module')?'module':test.variant};
}
export function variants(inventory){
 const tasks=[];
 for(const t of inventory.tests)for(const variant of t.variants)tasks.push({...t,variant,id:JSON.stringify([t.path,variant])});
 if(inventory.knownVariants!==tasks.length||new Set(tasks.map(t=>t.id)).size!==tasks.length)throw Error('Incomplete or duplicate Test262 inventory');
 return tasks;
}
export function summarize(tasks,results){
 const counts={total:tasks.length,pass:0,fail:0,timeout:0,unsupported:0,error:0,unrun:0};
 const byMode={},byGroup={},seen=new Set();
 const map=new Map(results.map(r=>[r.id,r]));
 if(map.size!==results.length)throw Error('Duplicate result ID');
 for(const t of tasks){
  const group=t.path.split('/').slice(1,3).join('/');
  const mode=byMode[t.variant]??={total:0,pass:0,fail:0,timeout:0,unsupported:0,error:0,unrun:0};
  const g=byGroup[group]??={total:0,pass:0,fail:0,timeout:0,unsupported:0,error:0,unrun:0};
  const status=map.get(t.id)?.status??'unrun';
  if(!Object.hasOwn(counts,status)||status==='total')throw Error('Invalid status '+status);
  counts[status]++;mode[status]++;mode.total++;g[status]++;g.total++;seen.add(t.id);
 }
 if(results.some(r=>!seen.has(r.id)))throw Error('Unknown result ID');
 return {counts,byMode,byGroup};
}
