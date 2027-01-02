import test from 'node:test';
import assert from 'node:assert/strict';
import {classification,variants,summarize,featureProbes} from '../bench/test262/production-policy.mjs';
const t={path:'test/language/example.js',flags:[],variant:'strict',features:[],includes:[],negative:null};
test('unsupported stages, host prerequisites and raw/module semantics remain distinct',()=>{
 assert.equal(classification(t,'',[]).mode,'strict');
 assert.match(classification({...t,negative:{phase:'parse',type:'SyntaxError'}},'',[]).reason,/parse stage/);
 assert.match(classification({...t,flags:['module'],negative:{phase:'runtime',type:'TypeError'}},'',[]).reason,/runtime stage/);
 assert.match(classification(t,'$262.agent.start("")',[]).reason,/unsupported \$262.agent/);
 assert.match(classification(t,'', ['$262.createRealm()']).reason,/createRealm/);
 assert.equal(classification({...t,flags:['raw'],variant:'raw'},'#! exact',[]).mode,'raw');
 assert.equal(classification({...t,flags:['raw','module'],variant:'raw'},'#! exact',[]).mode,'module');
 assert.ok(featureProbes.Temporal);
});
test('variant ledger preserves complete denominator and rejects duplicates',()=>{
 const tasks=variants({knownVariants:2,tests:[{...t,variants:['sloppy','strict']}]});
 assert.deepEqual(summarize(tasks,[{id:tasks[0].id,status:'unsupported'}]).counts,{total:2,pass:0,fail:0,timeout:0,unsupported:1,error:0,unrun:1});
 assert.throws(()=>summarize(tasks,[{id:tasks[0].id,status:'pass'},{id:tasks[0].id,status:'pass'}]));
 assert.throws(()=>variants({knownVariants:3,tests:[{...t,variants:['sloppy','strict']}]}));
});
