import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createEngine} from '../src/index.js';

test('Intl number formats compare against host ICU for supported English locales',async()=>{
  const e=await createEngine({pool:false});
  const options=[{}, {style:'percent',maximumFractionDigits:1}, {style:'currency',currency:'USD'}, {style:'currency',currency:'EUR',currencySign:'accounting'},
    {style:'currency',currency:'JPY',currencyDisplay:'code'}, {style:'currency',currency:'USD',currencyDisplay:'name'}, {style:'unit',unit:'meter',unitDisplay:'long'},
    {notation:'scientific',maximumFractionDigits:2}, {notation:'engineering',maximumFractionDigits:2}, {notation:'compact'}, {notation:'compact',compactDisplay:'long'},
    {maximumFractionDigits:2,roundingMode:'halfEven'}, {maximumFractionDigits:2,minimumFractionDigits:2,roundingIncrement:5}, {minimumSignificantDigits:3,maximumSignificantDigits:4},
    {minimumIntegerDigits:4,useGrouping:false,signDisplay:'always'},{minimumFractionDigits:2,maximumFractionDigits:2,trailingZeroDisplay:'stripIfInteger'}];
  const values=[0,-0,1,-1,1.005,1.015,1000,1234567.891,-999.995,0.00012345];
  try{
    const failures=[];for(const locale of ['en-US','en-GB'])for(const o of options) {
      const expected=values.map(x=>new Intl.NumberFormat(locale,o).format(x));
      const actual=e.eval(`(()=>{let f=new Intl.NumberFormat(${JSON.stringify(locale)},${JSON.stringify(o)});return [${values.map(x=>Object.is(x,-0)?'-0':String(x)).join(',')}].map(x=>f.format(x))})()`);
      if(JSON.stringify(expected)!==JSON.stringify(actual))failures.push({locale,o,expected,actual});
    }
    assert.deepEqual(failures,[]);
    assert.equal(e.eval("new Intl.NumberFormat('en-US').format('12345678901234567890')"),'12,345,678,901,234,567,890');
    assert.deepEqual(e.eval("new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).formatToParts(-1234.5)"),new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).formatToParts(-1234.5));
    assert.deepEqual(e.eval("Intl.NumberFormat.supportedLocalesOf(['fr-FR','en-GB','en-US'])"),['en-GB','en-US']);
    assert.equal(e.eval("new Intl.NumberFormat('fr-FR').resolvedOptions().locale"),'en-US');
    assert.equal(e.eval("new Intl.NumberFormat('en-US-u-nu-latn').resolvedOptions().locale"),'en-US-u-nu-latn');
    assert.equal(e.eval("new Intl.NumberFormat('en-US',{signDisplay:'always'}).format(NaN)"),'+NaN');
  }finally{e.dispose();}
});

test('Intl locale, plural, list, UTC dates and Unicode segmentation use actual data',async()=>{
  const e=await createEngine({pool:false});
  const ms=Date.UTC(2003,1,3,15,4,5,678);
  try{
    for(const locale of ['en-US','en-GB']){
      for(const o of [{},{dateStyle:'full',timeStyle:'long'},{dateStyle:'medium'},{weekday:'short',year:'numeric',month:'short',day:'numeric'},{hour:'numeric',timeZoneName:'short'},{hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3}]) {
        const f=new Intl.DateTimeFormat(locale,{...o,timeZone:'UTC'});
        assert.equal(e.eval(`new Intl.DateTimeFormat(${JSON.stringify(locale)},${JSON.stringify(o)}).format(${ms})`),f.format(ms),JSON.stringify([locale,o]));
        assert.deepEqual(e.eval(`new Intl.DateTimeFormat(${JSON.stringify(locale)},${JSON.stringify(o)}).formatToParts(${ms})`),f.formatToParts(ms));
      }
      for(const type of ['conjunction','disjunction','unit'])for(const style of ['long','short','narrow']){
        const f=new Intl.ListFormat(locale,{type,style});
        assert.deepEqual(e.eval(`new Intl.ListFormat(${JSON.stringify(locale)},{type:${JSON.stringify(type)},style:${JSON.stringify(style)}}).formatToParts(['a','b','c','d'])`),f.formatToParts(['a','b','c','d']));
      }
      for(const type of ['cardinal','ordinal']){
        const f=new Intl.PluralRules(locale,{type});
        assert.deepEqual(e.eval(`[0,1,2,3,4,11,12,13,21,22,23,1.2].map(x=>new Intl.PluralRules(${JSON.stringify(locale)},{type:${JSON.stringify(type)}}).select(x))`),[0,1,2,3,4,11,12,13,21,22,23,1.2].map(x=>f.select(x)));
      }
    }
    assert.deepEqual(e.eval("Intl.getCanonicalLocales(['EN-us','iw-IL','en-US','zh-hant-tw','de-u-co-phonebk-ca-gregory'])"),Intl.getCanonicalLocales(['EN-us','iw-IL','en-US','zh-hant-tw','de-u-co-phonebk-ca-gregory']));
    assert.equal(e.eval("new Intl.Locale('zh-TW').maximize().toString()"),'zh-Hant-TW');
    assert.equal(e.eval("new Intl.Locale('en-Latn-GB').minimize().toString()"),'en-GB');
    const text='x👨‍👩‍👧‍👦é🇨🇦!';
    assert.deepEqual(e.eval(`Array.from(new Intl.Segmenter('en-US').segment(${JSON.stringify(text)}))`),Array.from(new Intl.Segmenter('en-US').segment(text)));
    const word="Hello, world! can't 2.5 😀";
    assert.deepEqual(e.eval(`Array.from(new Intl.Segmenter('en-US',{granularity:'word'}).segment(${JSON.stringify(word)}))`),Array.from(new Intl.Segmenter('en-US',{granularity:'word'}).segment(word)));
    assert.throws(()=>e.eval("new Intl.DateTimeFormat('en',{timeZone:'America/Vancouver'})"),/NotSupportedError/);
    assert.throws(()=>e.eval("new Intl.PluralRules().select(1n)"),/TypeError/);
    assert.throws(()=>e.eval("new Intl.ListFormat().format({0:'a',length:1})"),/TypeError/);
    assert.equal(e.eval("new Intl.Segmenter().segment('abc').containing(NaN).segment"),'a');
    assert.deepEqual(e.eval(`(()=>{const f=new Intl.DateTimeFormat('en-US-u-hc-h23',{hour:'numeric'});return [f.format(${ms}),f.resolvedOptions().locale,f.resolvedOptions().hourCycle]})()`),['15','en-US-u-hc-h23','h23']);
  }finally{e.dispose();}
});

test('Intl formatter closures, locale state and segmentation resume in another process',async()=>{
  const e=await createEngine({pool:false}),dir=mkdtempSync(join(tmpdir(),'stasis-intl-')),file=join(dir,'heap.bin');
  try{
    e.eval("globalThis.f=new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'});globalThis.format=f.format;globalThis.p=new Intl.PluralRules('en',{type:'ordinal'});globalThis.seg=new Intl.Segmenter('en');globalThis.segments=seg.segment('A👨‍👩‍👧‍👦B');globalThis.resume=()=>[format(1234.56),p.select(23),segments.containing(3).segment,f.format===format]");
    writeFileSync(file,e.snapshotFull());e.dispose();
    const module=new URL('../src/index.js',import.meta.url).href;
    const child=spawnSync(process.execPath,['--input-type=module','-e',`import fs from 'node:fs';import{restoreEngine}from${JSON.stringify(module)};const e=await restoreEngine(fs.readFileSync(process.argv[1]),{pool:false});console.log(JSON.stringify({pid:process.pid,state:e.eval('resume()')}));e.dispose()`,file],{encoding:'utf8',timeout:20000});
    assert.equal(child.status,0,child.stderr||child.stdout);
    const r=JSON.parse(child.stdout);assert.notEqual(r.pid,process.pid);assert.deepEqual(r.state,['£1,234.56','few','👨‍👩‍👧‍👦',true]);
  }finally{e.dispose();rmSync(dir,{force:true,recursive:true})}
});

test('engine-owned locale source installs isolated worker Intl and resumes formatter closures plus new workers in another process',async()=>{
 const e=await createEngine({pool:false,clock:()=>0}),dir=mkdtempSync(join(tmpdir(),'stasis-worker-intl-')),file=join(dir,'heap.bin');
 try{
  const base='https://intl-worker.example/';
  e.runScripts([],base);
  e.registerModules({[base+'formatter.js']:`
    const format=new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format;
    const date=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeZone:'UTC'});
    const segmenter=new Intl.Segmenter('en-US');
    const collator=new Intl.Collator('sv',{numeric:true,sensitivity:'base'}),compare=collator.compare;
    const mixed=new Intl.DateTimeFormat('en-US',{year:'numeric',month:'2-digit',day:'2-digit',hour:'numeric',minute:'2-digit',hour12:true,timeZone:'UTC'}),mixedFormat=mixed.format;
    let count=0;
    postMessage(['ready',typeof __stasisNativeInstallIntlSource,typeof mainSecret,typeof document]);
    onmessage=({data:n})=>{count++;postMessage([count,format(n),date.format(Date.UTC(2003,1,3)),
      (1234.5).toLocaleString('en-US'),new Date(Date.UTC(2003,1,3)).toLocaleDateString('en-GB',{timeZone:'UTC'}),
      [...segmenter.segment('A👨‍👩‍👧‍👦B')].map(x=>x.segment),
      typeof Intl.Collator,typeof __stasisNativeCollator,compare('item2','item10'),compare('ä','z'),collator.compare===compare,mixedFormat(Date.UTC(2003,1,3,15,4)),mixed.format===mixedFormat])};
  `},base);
  e.eval(`globalThis.mainSecret='parent';globalThis.events=[];globalThis.w=new Worker('formatter.js',{type:'module'});
    w.onmessage=e=>events.push(e.data);w.postMessage(1234.56)`);
  for(let i=0;i<5;i++)e.tick();
  const first=e.eval('events');
  const expected=['Feb 3, 2003','1,234.5','03/02/2003',['A','👨‍👩‍👧‍👦','B'],'function','undefined',-1,1,true,'02/03/2003, 3:04 PM',true];
  assert.deepEqual(first,[['ready','undefined','undefined','undefined'],[1,'£1,234.56',...expected]]);
  assert.equal(e.eval('typeof __stasisNativeInstallIntlSource'), 'undefined');
  e.eval("w.postMessage(42)");
  writeFileSync(file,e.snapshotFull());
  const module=new URL('../src/index.js',import.meta.url).href;
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import fs from 'node:fs';import assert from 'node:assert/strict';import{restoreEngine}from${JSON.stringify(module)};
    const e=await restoreEngine(fs.readFileSync(process.argv[1]),{pool:false,clock:()=>0});
    const expected=${JSON.stringify(expected)},first=${JSON.stringify(first)};
    assert.deepEqual(e.eval('events'),first);
    for(let i=0;i<5;i++)e.tick();
    assert.deepEqual(e.eval('events'),[...first,[2,'£42.00',...expected]]);
    e.eval("globalThis.w2=new Worker('formatter.js',{type:'module'});w2.onmessage=e=>events.push(e.data);w2.postMessage(7)");
    for(let i=0;i<5;i++)e.tick();
    assert.deepEqual(e.eval('events.slice(-2)'),[['ready','undefined','undefined','undefined'],[1,'£7.00',...expected]]);
    assert.equal(e.eval('typeof __stasisNativeInstallIntlSource'),'undefined');e.dispose();
  `,file],{encoding:'utf8',timeout:60000});
  assert.equal(child.status,0,child.stderr||child.stdout);
 }finally{e.dispose();rmSync(dir,{force:true,recursive:true})}
});
