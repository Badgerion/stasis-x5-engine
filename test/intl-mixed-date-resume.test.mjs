import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createEngine} from '../src/index.js';

test('all generated mixed YMD/hour/minute widths and hour cycles compare to the pinned ICU',async()=>{
  const e=await createEngine({pool:false});
  try{
    // Exercise the entire newly added skeleton family, two dates including
    // midnight and afternoon, and explicit UTC alias normalization.
    const values=[Date.UTC(2003,1,3,0,4,5),Date.UTC(2027,10,19,15,48,51)];
    for(const locale of ['en-US','en-GB']){
      const opts=[];
      for(const year of ['numeric','2-digit'])for(const month of ['numeric','2-digit','short','long','narrow'])
      for(const day of ['numeric','2-digit'])for(const hour of ['numeric','2-digit'])for(const minute of ['numeric','2-digit'])
      for(const second of [undefined,'numeric','2-digit'])for(const hourCycle of [undefined,'h11','h12','h23','h24'])
      opts.push({year,month,day,hour,minute,...second?{second}:{},...hourCycle?{hourCycle}:{},timeZone:'UTC'});
      for(let start=0;start<opts.length;start+=50){
        const batch=opts.slice(start,start+50),expected=batch.map(o=>{const f=new Intl.DateTimeFormat(locale,o);return values.map(v=>[f.format(v),f.formatToParts(v),f.resolvedOptions()]);});
        const actual=e.eval(`${JSON.stringify(batch)}.map(o=>{const f=new Intl.DateTimeFormat(${JSON.stringify(locale)},o);return ${JSON.stringify(values)}.map(v=>[f.format(v),f.formatToParts(v),f.resolvedOptions()])})`);
        for(let i=0;i<batch.length;i++)assert.deepEqual(actual[i],expected[i],JSON.stringify([locale,batch[i]]));
      }
      for(const timeZone of ['UTC','Etc/UTC','Etc/GMT','GMT'])for(const hour12 of [true,false]){
        const o={year:'numeric',month:'2-digit',day:'2-digit',hour:'numeric',minute:'2-digit',hour12,timeZone};
        for(const v of values)assert.equal(e.eval(`new Date(${v}).toLocaleString(${JSON.stringify(locale)},${JSON.stringify(o)})`),new Date(v).toLocaleString(locale,o));
      }
    }
    assert.equal(e.eval("try{new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York'});'unexpected'}catch(e){e.name}"),'NotSupportedError');
    assert.equal(e.eval("try{new Intl.DateTimeFormat('en-US',{year:'numeric',month:'2-digit',day:'2-digit',hour:'numeric',minute:'2-digit',dayPeriod:'long'});'unexpected'}catch(e){e.name}"),'NotSupportedError');
  }finally{e.dispose();}
});
test('mixed date time bound formatter resumes in a separate OS process',async()=>{
 const e=await createEngine({pool:false});const dir=mkdtempSync(join(tmpdir(),'stasis-mixed-date-')),file=join(dir,'heap.bin');
 try{
   e.eval("globalThis.f=new Intl.DateTimeFormat('en-GB',{year:'2-digit',month:'long',day:'2-digit',hour:'numeric',minute:'2-digit',hour12:true,timeZone:'UTC'});globalThis.format=f.format;globalThis.check=()=>[f.format===format,format(Date.UTC(2003,1,3,15,4)),f.resolvedOptions()]");
   const expected=e.eval('check()');assert.equal(expected[0],true);
   writeFileSync(file,e.snapshotFull());e.dispose();
   const url=new URL('../src/index.js',import.meta.url).href;
   const child=spawnSync(process.execPath,['--input-type=module','-e',`import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(url)};
     const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false});assert.deepEqual(e.eval('check()'),${JSON.stringify(expected)});
     assert.equal(e.eval('format(Date.UTC(2027,10,19,15,48))'),new Intl.DateTimeFormat('en-GB',{year:'2-digit',month:'long',day:'2-digit',hour:'numeric',minute:'2-digit',hour12:true,timeZone:'UTC'}).format(Date.UTC(2027,10,19,15,48)));e.dispose();`,file],{encoding:'utf8',timeout:60000});
   assert.equal(child.status,0,child.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});
