import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createEngine} from '../src/index.js';
test('guest ICU4X compares real numeric, case, accent and locale-specific pairs',async()=>{
  const e=await createEngine({pool:false});
  try {
    const locales=['en','en-US','en-GB','de','de-DE','sv','sv-SE','tr','tr-TR','fr','fr-FR'];
    const options=[{}, {numeric:true,sensitivity:'base'}, {sensitivity:'accent'}, {sensitivity:'case'}, {caseFirst:'upper'}, {caseFirst:'lower'}, {ignorePunctuation:true}];
    const pairs=[['item2','item10'],['É','e'],['Å','z'],['ä','a'],['I','ı'],['I','i'],['a','A'],['a-b','ab'],['é','e\u0301'],['😀','🐈'],['x٢','x10']];
    const cases=locales.flatMap(l=>options.map(o=>[l,o]));
    const expected=cases.map(([l,o])=>{const c=new Intl.Collator(l,o);return pairs.map(([a,b])=>Math.sign(c.compare(a,b)));});
    const actual=e.eval(`${JSON.stringify(cases)}.map(([l,o])=>{const c=new Intl.Collator(l,o);return ${JSON.stringify(pairs)}.map(([a,b])=>c.compare(a,b))})`);
    for(let i=0;i<actual.length;i++)assert.deepEqual(actual[i],expected[i],JSON.stringify(cases[i]));
    assert.deepEqual(e.eval("Intl.Collator.supportedLocalesOf(['ja','sv-SE','en-GB','fr','tr'])"),['sv-SE','en-GB','fr','tr']);
    assert.deepEqual(e.eval("new Intl.Collator('en-u-kn-kf-upper').resolvedOptions()"),new Intl.Collator('en-u-kn-kf-upper').resolvedOptions());
    assert.equal(e.eval("'file2'.localeCompare('file10','en',{numeric:true})"),-1);
    assert.equal(e.eval("typeof __stasisNativeCollator"),'undefined');
    // ICU4X's documented ill-formed UTF16 handling treats lone surrogates as replacement characters.
    assert.equal(e.eval("new Intl.Collator('en').compare('\\ud800','\\ufffd')"),0);
    assert.equal(e.eval("Intl.Collator('en').compare('a','b')"),-1);
    const failures=e.eval(`[()=>new Intl.Collator('bad_tag'),()=>new Intl.Collator('en',{sensitivity:'bad'}),()=>new Intl.Collator('en',{usage:'search'}),()=>new Intl.Collator('en',{collation:'?' }),()=>Intl.Collator.prototype.compare,()=>new Intl.Collator().compare(Symbol('x'),'x'),()=>new Intl.Collator().compare('a'.repeat(65537),'b')].map(f=>{try{f();return 'unexpected'}catch(e){return e.name}})`);
    assert.deepEqual(failures,['RangeError','RangeError','NotSupportedError','RangeError','TypeError','TypeError','QuotaExceededError']);
  }finally{e.dispose();}
});
test('guest Collator bound identity resumes in a new OS process',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'icu-resume-')),file=join(dir,'guest.snap');
  const e=await createEngine({pool:false});
  try{
    e.eval("globalThis.c=new Intl.Collator('sv',{numeric:true,sensitivity:'base'});globalThis.compare=c.compare;globalThis.check=()=>[c.compare===compare,compare('item2','item10'),compare('ä','z'),compare('A','a'),c.resolvedOptions()]");
    const expected=e.eval('check()');assert.deepEqual(expected.slice(0,4),[true,-1,1,0]);
    writeFileSync(file,e.snapshotFull());e.dispose();
    const url=new URL('../src/index.js',import.meta.url).href;
    const r=spawnSync(process.execPath,['--input-type=module','-e',`import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(url)};const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false});assert.deepEqual(e.eval('check()'),${JSON.stringify(expected)});assert.equal(e.eval("compare('å','ä')"),-1);e.dispose();`,file],{encoding:'utf8',timeout:120000});
    assert.equal(r.status,0,r.stderr);
  }finally{e.dispose();rmSync(dir,{force:true,recursive:true});}
});
