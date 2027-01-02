// Generates compact locale tables from the installed Node ICU. No runtime
// Node or ICU dependency is present in the guest. The committed output is the
// shared authority for both hosts; regeneration is an explicit build change.
import {writeFileSync} from 'node:fs';
const locales=['en-US','en-GB'],data={version:process.versions.icu,currencies:{},units:{},lists:{},dates:{},names:{},likely:{}};
data.compact={};
const numericTypes=new Set(['integer','group','decimal','fraction','nan','infinity','minusSign','plusSign']);
function affix(parts){
  const first=parts.findIndex(x=>numericTypes.has(x.type)),last=parts.findLastIndex(x=>numericTypes.has(x.type));
  return [parts.slice(0,first).map(x=>[x.type,x.value]),parts.slice(last+1).map(x=>[x.type,x.value])];
}
const codes=[...new Set([...Intl.supportedValuesOf('currency'),'XXX','XAU','BTC'])];
for(const locale of locales){
  data.compact[locale]={};for(const mode of ['short','long'])data.compact[locale][mode]=[3,6,9,12].map(e=>affix(new Intl.NumberFormat(locale,{notation:'compact',compactDisplay:mode,signDisplay:'never'}).formatToParts(10**e)));
  const currencies=data.currencies[locale]={},units=data.units[locale]={},lists=data.lists[locale]={},dates=data.dates[locale]={},names=data.names[locale]={};
  for(const currency of codes){
    const f=new Intl.NumberFormat(locale,{style:'currency',currency});
    currencies[currency]=[f.resolvedOptions().maximumFractionDigits,...['symbol','narrowSymbol','code'].map(currencyDisplay=>affix(new Intl.NumberFormat(locale,{style:'currency',currency,currencyDisplay,signDisplay:'never'}).formatToParts(1))),...([1,2].map(n=>affix(new Intl.NumberFormat(locale,{style:'currency',currency,currencyDisplay:'name',signDisplay:'never',minimumFractionDigits:0,maximumFractionDigits:0}).formatToParts(n))))];
  }
  for(const unit of [...Intl.supportedValuesOf('unit'),'kilometer-per-hour','mile-per-hour','meter-per-second','byte-per-second']){
    units[unit]={};
    for(const unitDisplay of ['long','short','narrow'])units[unit][unitDisplay]=[1,2].map(n=>affix(new Intl.NumberFormat(locale,{style:'unit',unit,unitDisplay,signDisplay:'never'}).formatToParts(n)));
  }
  for(const type of ['conjunction','disjunction','unit'])for(const style of ['long','short','narrow']){
    const f=new Intl.ListFormat(locale,{type,style});
    const literals=a=>f.formatToParts(a).filter(x=>x.type==='literal').map(x=>x.value);
    lists[type+'|'+style]=[literals(['a','b'])[0],...literals(['a','b','c'])];
  }
  function labels(type,values,styles=['short','long','narrow']){
    const result={};for(const mode of styles){result[mode]=values.map(d=>new Intl.DateTimeFormat(locale,{timeZone:'UTC',[type]:mode}).formatToParts(d).find(x=>x.type===type)?.value??'');}return result;
  }
  names.month=labels('month',Array.from({length:12},(_,i)=>new Date(Date.UTC(2003,i,3))));
  names.weekday=labels('weekday',Array.from({length:7},(_,i)=>new Date(Date.UTC(2003,1,2+i))));
  const bc=new Date(0);bc.setUTCFullYear(-10,1,3);
  names.era=labels('era',[bc,new Date(Date.UTC(2003,1,3))]);
  const periods=[new Date(Date.UTC(2003,1,3,3)),new Date(Date.UTC(2003,1,3,15))];
  names.dayPeriod=periods.map(d=>new Intl.DateTimeFormat(locale,{timeZone:'UTC',hour:'numeric',hour12:true}).formatToParts(d).find(x=>x.type==='dayPeriod').value);
  const sample=new Date(Date.UTC(2003,1,3,3,4,5,678));
  const keys=['dateStyle','timeStyle','era','weekday','year','month','day','hour','minute','second','fractionalSecondDigits','timeZoneName','hourCycle'];
  const values=[undefined,'numeric','2-digit','short','long','narrow','full','medium','shortOffset','longOffset','shortGeneric','longGeneric','h11','h12','h23','h24',1,2,3];
  const optsKey=o=>keys.map(k=>values.indexOf(o[k]).toString(19)).join('').replace(/0+$/,'');
  const save=(opts)=>{
    const f=new Intl.DateTimeFormat(locale,{...opts,timeZone:'UTC'}),ro=f.resolvedOptions();delete ro.locale;delete ro.calendar;delete ro.numberingSystem;delete ro.timeZone;
    const tokens=f.formatToParts(sample).map(({type,value})=>{
      if(type==='literal'||type==='timeZoneName')return [type,value];
      if(type==='dayPeriod')return [type,'ampm'];
      if(type==='fractionalSecond')return [type,value.length];
      if(type==='month'&&!/^\d+$/.test(value))return [type,ro.month||['long','short','narrow'].find(k=>names.month[k][1]===value)];
      if(type==='weekday')return [type,ro.weekday||['long','short','narrow'].find(k=>names.weekday[k][1]===value)];
      if(type==='era')return [type,ro.era||'short'];
      if(type==='year')return [type,value.length===2?'2-digit':'numeric'];
      return [type,value.length===2?'2-digit':'numeric'];
    });
    const key=optsKey(opts);
    dates[key]=[tokens,ro];
  };
  // Dates and times commonly requested by actual localized web apps; do not
  // silently fabricate arbitrary unbaked format combinations.
  const styles=[undefined,'full','long','medium','short'];
  const cycles=[undefined,'h11','h12','h23','h24'];
  for(const dateStyle of styles)for(const timeStyle of styles){
    if(!dateStyle&&!timeStyle)continue;
    for(const hourCycle of timeStyle?cycles:[undefined])save(Object.fromEntries(Object.entries({dateStyle,timeStyle,hourCycle}).filter(x=>x[1]!==undefined)));
  }
  const combinations=(fields,fn,i=0,o={})=>{if(i===fields.length){fn(o);return;}const [k,vs]=fields[i];for(const v of vs){const p={...o};if(v!==undefined)p[k]=v;combinations(fields,fn,i+1,p)}};
  const nums=[undefined,'numeric','2-digit'];const text=[undefined,'short','long','narrow'];
  combinations([['year',nums],['month',[...nums,'short','long','narrow']],['day',nums],['weekday',text]],o=>{if(Object.keys(o).length)save(o)});
  for(const era of ['short','long','narrow'])for(const o of [{},{year:'numeric'},{year:'numeric',month:'short',day:'numeric'}])save({...o,era});
  combinations([['hour',nums],['minute',nums],['second',nums]],o=>{
    if(!Object.keys(o).length)return;
    for(const hourCycle of o.hour?cycles:[undefined]){
      const base={...o,...hourCycle?{hourCycle}:{}};
      save(base);
      if(o.hour)for(const timeZoneName of ['short','long','shortOffset','longOffset','shortGeneric','longGeneric'])if(!o.second||o.minute)save({...base,timeZoneName});
      if(o.second&&o.minute)for(const fractionalSecondDigits of [1,2,3])save({...base,fractionalSecondDigits});
    }
  });
  const mixedDates=[{year:'numeric',month:'numeric',day:'numeric'},{year:'numeric',month:'2-digit',day:'2-digit'},{year:'numeric',month:'short',day:'numeric'},{year:'numeric',month:'long',day:'numeric'},{year:'numeric',month:'short',day:'numeric',weekday:'short'},{month:'short',day:'numeric'},{weekday:'long'}];
  for(const d of mixedDates)for(const t of [{hour:'numeric'},{hour:'numeric',minute:'numeric'},{hour:'numeric',minute:'numeric',second:'numeric'},{hour:'2-digit',minute:'2-digit',second:'2-digit'},{hour:'numeric',minute:'numeric',timeZoneName:'short'}])
    for(const hourCycle of [undefined,'h12','h23'])save({...d,...t,...hourCycle?{hourCycle}:{}});
  // Complete year/month/day plus hour/minute skeletons are used for
  // ordinary local timestamps. Cover field widths independently, optional
  // seconds, and every supported hour cycle; never synthesize separators
  // by concatenating independently formatted dates and times.
  combinations([['year',['numeric','2-digit']],['month',['numeric','2-digit','short','long','narrow']],['day',['numeric','2-digit']]],d=>{
    combinations([['hour',['numeric','2-digit']],['minute',['numeric','2-digit']],['second',nums]],t=>{
      for(const hourCycle of cycles)save({...d,...t,...hourCycle?{hourCycle}:{}});
    });
  });

}
const languages='af am ar as az ba be bg bn bo br bs ca ceb cs cy da de dv dz el en eo es et eu fa fi fil fo fr fy ga gd gl gu ha he hi hr hu hy id ig is it ja jv ka kk km kn ko ku ky la lb lo lt lv mg mi mk ml mn mr ms mt my ne nl no oc or pa pl ps pt ro ru rw sd si sk sl sn so sq sr st sv sw ta te tg th tk tn tr tt ug uk ur uz vi xh yi yo zh zu und'.split(' ');
for(const tag of [...languages,'zh-TW','zh-HK','zh-MO','zh-Hant','zh-Hans','sr-Latn','sr-Cyrl','pa-PK','pa-Arab','az-Arab','az-Cyrl','uz-Cyrl','und-Latn','und-Arab','und-Cyrl','und-Hant','und-Hans','und-US','und-GB','und-CN','und-TW']){
  try{data.likely[tag]=new Intl.Locale(tag).maximize().baseName}catch(_){}
}
// Deduplicate exact pattern token sequences plus resolved component options.
for(const locale of locales){const map={},patterns=[],index=new Map();for(const [key,pattern] of Object.entries(data.dates[locale])){const sig=JSON.stringify(pattern);if(!index.has(sig)){index.set(sig,patterns.length);patterns.push(pattern);}map[key]=index.get(sig);}data.dates[locale]={map,patterns};}
// QuickJS stores a whole string as two-byte code units when even one
// code unit exceeds Latin-1. A few non-Latin-1 separators in the large
// dates table otherwise double the retained string across every realm.
// JSON Unicode escapes are lossless (including UTF-16 surrogate pairs)
// and keep the packed source and all idle tables one-byte strings.
const asciiJSON=v=>JSON.stringify(v).replace(/[^\x00-\x7f]/g,ch=>'\\u'+ch.charCodeAt(0).toString(16).padStart(4,'0'));
const packed=Object.fromEntries(Object.entries(data).map(([k,v])=>[k,asciiJSON(v)]));
writeFileSync(new URL('../assets/intl-data.js',import.meta.url),"// Generated by guest/generate-intl-data.mjs (Node ICU "+data.version+").\nObject.defineProperty(globalThis,'__stasisIntlPacked',{value:"+JSON.stringify(packed)+",configurable:true});\n");
