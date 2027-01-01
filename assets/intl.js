(function(){
'use strict';
// Keep locale tables compressed in the shared snapshot as source strings;
// parse only the used categories, then drop the duplicate raw string.
const packed=globalThis.__stasisIntlPacked;delete globalThis.__stasisIntlPacked;
const cache=Object.create(null);
const D=new Proxy(cache,{get(target,key){
  if(Object.prototype.hasOwnProperty.call(target,key))return target[key];
  if(!Object.prototype.hasOwnProperty.call(packed,key))return undefined;
  const value=JSON.parse(packed[key]);delete packed[key];target[key]=value;return value;
}});
const AVAILABLE=['en','en-US','en-GB'];
const invalid=m=>new RangeError(m);
const unsupported=m=>new DOMException(m,'NotSupportedError');
const title=s=>s[0].toUpperCase()+s.slice(1).toLowerCase();
const languageAlias={iw:'he',in:'id',ji:'yi',jw:'jv',mo:'ro',tl:'fil',sh:'sr-Latn'};
const regionAlias={BU:'MM',DD:'DE',FX:'FR',TP:'TL',YD:'YE',ZR:'CD'};
const grandfathered={'art-lojban':'jbo','i-klingon':'tlh','no-bok':'nb','no-nyn':'nn','zh-guoyu':'cmn','zh-hakka':'hak','zh-min-nan':'nan','zh-xiang':'hsn'};
function parseTag(value){
  const raw=String(value);if(raw.length>255)throw invalid('Language tag exceeds limit');
  let s=grandfathered[raw.toLowerCase()]||raw;
  const p=s.split('-');if(!/^[A-Za-z]{2,8}$/.test(p[0]))throw invalid('Invalid language tag: '+raw);
  let language=p.shift().toLowerCase(),script,region;
  const alias=languageAlias[language];if(alias){const [l,sc]=alias.split('-');language=l;script=sc;}
  if(/^[A-Za-z]{4}$/.test(p[0]||''))script=title(p.shift());
  if(/^(?:[A-Za-z]{2}|\d{3})$/.test(p[0]||'')){region=p.shift().toUpperCase();region=regionAlias[region]||region;}
  if(script==='Qaai')script='Zinh';
  const variants=[],seen=new Set();
  while(/^(?:[A-Za-z0-9]{5,8}|\d[A-Za-z0-9]{3})$/.test(p[0]||'')){const v=p.shift().toLowerCase();if(seen.has(v))throw invalid('Duplicate language variant');seen.add(v);variants.push(v);}
  variants.sort();
  const ext={},priv=[];
  while(p.length){
    const key=p.shift().toLowerCase();
    if(key==='x'){if(!p.length||p.some(v=>!/^[A-Za-z0-9]{1,8}$/.test(v)))throw invalid('Invalid private-use tag');priv.push(...p.map(v=>v.toLowerCase()));p.length=0;break;}
    if(!/^[0-9A-WY-Za-wy-z]$/.test(key)||Object.prototype.hasOwnProperty.call(ext,key))throw invalid('Invalid language extension');
    const vs=[];while(/^[A-Za-z0-9]{2,8}$/.test(p[0]||''))vs.push(p.shift().toLowerCase());
    if(!vs.length)throw invalid('Empty language extension');ext[key]=vs;
  }
  if(ext.u)ext.u=canonicalU(ext.u);
  return {language,script,region,variants,ext,priv};
}
function canonicalU(vs){
  const attrs=[],keys={};let i=0;
  while(i<vs.length&&vs[i].length>=3){if(!attrs.includes(vs[i]))attrs.push(vs[i]);i++;}
  while(i<vs.length){const key=vs[i++];if(key.length!==2)throw invalid('Invalid Unicode locale extension');const vals=[];while(i<vs.length&&vs[i].length>=3)vals.push(vs[i++]);
    if(!Object.prototype.hasOwnProperty.call(keys,key))keys[key]=vals.length===1&&vals[0]==='true'?[]:vals;
  }
  return [...attrs.sort(),...Object.keys(keys).sort().flatMap(k=>[k,...keys[k]])];
}
function tagString(t,base=false){
  const a=[t.language,...t.script?[t.script]:[],...t.region?[t.region]:[],...t.variants];
  if(!base){for(const k of Object.keys(t.ext).sort())a.push(k,...t.ext[k]);if(t.priv.length)a.push('x',...t.priv);}
  return a.join('-');
}
function canonicalLocales(list){
  if(list===undefined)return [];
  const values=typeof list==='string'||list instanceof Locale?[list]:Array.from(list);
  if(values.length>256)throw new RangeError('Too many requested locales');
  const result=[];for(const v of values){if(typeof v!=='string'&&(typeof v!=='object'||v===null))throw new TypeError('Invalid locale');const s=tagString(parseTag(String(v)));if(!result.includes(s))result.push(s);}return result;
}
function localeMatch(s){let t=parseTag(s);if(t.language!=='en')return null;if(t.region==='GB')return 'en-GB';if(t.region==='US')return 'en-US';return 'en';}
function supportedLocalesOf(list,options){if(options?.localeMatcher!==undefined&&!['lookup','best fit'].includes(String(options.localeMatcher)))throw invalid('Invalid locale matcher');return canonicalLocales(list).filter(s=>localeMatch(s)!==null);}
function getLocale(locales,options){
  if(options?.localeMatcher!==undefined&&!['lookup','best fit'].includes(String(options.localeMatcher)))throw invalid('Invalid locale matcher');
  let locale='en-US',requested='en-US';for(const s of canonicalLocales(locales)){const m=localeMatch(s);if(m){locale=m;requested=s;break;}}
  return {locale,dataLocale:locale==='en-GB'?'en-GB':'en-US',requested};
}
function uGet(t,k){const a=t.ext.u||[];const i=a.indexOf(k);if(i<0)return undefined;let j=i+1;while(j<a.length&&a[j].length>2)j++;return a.slice(i+1,j).join('-')||'true';}
function extension(l,key){return uGet(parseTag(l.requested),key);}
function keepExtensions(l,keys){
  const selected=[];for(const [key,allowed,override] of keys){
    const v=extension(l,key);if(v!==undefined&&allowed.includes(v)&&(override===undefined||override===v))selected.push([key,v]);
  }
  if(selected.length)l.locale+='-u-'+selected.sort(([a],[b])=>a<b?-1:a>b?1:0).flatMap(x=>x).join('-');
}
function uSet(t,k,v){let a=t.ext.u||[];const i=a.indexOf(k);if(i>=0){let j=i+1;while(j<a.length&&a[j].length>2)j++;a=a.slice(0,i).concat(a.slice(j));}t.ext.u=canonicalU([...a,k,...String(v).toLowerCase().split('-')]);}
class Locale {
  constructor(tag,options={}){
    const t=parseTag(String(tag));
    for(const k of ['language','script','region'])if(options[k]!==undefined){
      const v=String(options[k]);if(k==='language'){if(!/^[A-Za-z]{2,8}$/.test(v))throw invalid('Invalid language');t.language=v.toLowerCase();}
      if(k==='script'){if(!/^[A-Za-z]{4}$/.test(v))throw invalid('Invalid script');t.script=title(v);}
      if(k==='region'){if(!/^(?:[A-Za-z]{2}|\d{3})$/.test(v))throw invalid('Invalid region');t.region=v.toUpperCase();}
    }
    for(const [name,key] of Object.entries({calendar:'ca',collation:'co',hourCycle:'hc',caseFirst:'kf',numeric:'kn',numberingSystem:'nu'}))if(options[name]!==undefined){
      const v=name==='numeric'?String(Boolean(options[name])):String(options[name]);
      if(!/^[A-Za-z0-9]{3,8}(?:-[A-Za-z0-9]{3,8})*$/.test(v)&&!(name==='hourCycle'&&/^h(?:11|12|23|24)$/.test(v)))throw invalid('Invalid locale option');
      if(name==='hourCycle'&&!['h11','h12','h23','h24'].includes(v)||name==='caseFirst'&&!['upper','lower','false'].includes(v))throw invalid('Invalid locale option: '+name);
      uSet(t,key,v);
    }
    this._tag=tagString(t);
  }
  get _parts(){return parseTag(this._tag);}
  get language(){return this._parts.language;}get script(){return this._parts.script;}get region(){return this._parts.region;}
  get baseName(){return tagString(this._parts,true);}get calendar(){return uGet(this._parts,'ca');}
  get collation(){return uGet(this._parts,'co');}get hourCycle(){return uGet(this._parts,'hc');}
  get caseFirst(){return uGet(this._parts,'kf');}get numeric(){return uGet(this._parts,'kn')==='true';}
  get numberingSystem(){return uGet(this._parts,'nu');}
  maximize(){
    const t=this._parts,l=t.language,keys=[tagString(t,true),...(t.region?[l+'-'+t.region]:[]),...(t.script?[l+'-'+t.script]:[]),l];
    const known=keys.find(k=>D.likely[k]);if(!known)return new Locale(this._tag);
    const m=parseTag(D.likely[known]);if(l==='und')t.language=m.language;t.script=t.script||m.script;t.region=t.region||m.region;
    return new Locale(tagString(t));
  }
  minimize(){
    const t=this._parts,m=this.maximize(),same=x=>{const q=x.maximize();return q.language===m.language&&q.script===m.script&&q.region===m.region};
    const bare={...t,script:undefined,region:undefined,language:m.language};
    if(same(new Locale(tagString(bare))))return new Locale(tagString(bare));
    const region={...bare,region:m.region};if(same(new Locale(tagString(region))))return new Locale(tagString(region));
    const script={...bare,script:m.script};if(same(new Locale(tagString(script))))return new Locale(tagString(script));
    return new Locale(this._tag);
  }
  toString(){return this._tag;}
}
function option(o,k,values,def){let v=o[k];if(v===undefined)return def;v=String(v);if(!values.includes(v))throw invalid('Invalid '+k+': '+v);return v;}
function numberOption(o,k,min,max,def){let v=o[k];if(v===undefined)return def;v=Number(v);if(!Number.isFinite(v)||v<min||v>max)throw invalid('Invalid '+k);return Math.floor(v);}
function opts(value){if(value===null)throw new TypeError('Null options');return value===undefined?{}:Object(value);}
function validateUnicodeOption(o,k){if(o[k]!==undefined&&!/^[A-Za-z0-9]{3,8}(?:-[A-Za-z0-9]{3,8})*$/.test(String(o[k])))throw invalid('Invalid '+k);}

const part=(type,value)=>({type,value:String(value)});
const joinParts=p=>p.map(x=>x.value).join('');
function numeric(value){
  let neg=false,s;
  if(typeof value==='bigint'){neg=value<0n;s=(neg?-value:value).toString();}
  else if(typeof value==='string'&&/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(value.trim())){s=value.trim();neg=s[0]==='-';if(s[0]==='-'||s[0]==='+')s=s.slice(1);}
  else{const n=Number(value);neg=n<0||Object.is(n,-0);if(!Number.isFinite(n))return {neg,special:Number.isNaN(n)?'nan':'infinity'};s=Math.abs(n).toString();}
  const [mant,e]=s.toLowerCase().split('e'),a=mant.split('.'),fraction=a[1]||'';
  let digits=(a[0]+fraction).replace(/^0+/,'')||'0',ex=Number(e||0)-fraction.length;
  if(digits.length>1024||!Number.isFinite(ex)||Math.abs(ex)>1024)throw new DOMException('Intl decimal size limit exceeded','QuotaExceededError');
  if(digits==='0')ex=0;else while(digits.endsWith('0')){digits=digits.slice(0,-1);ex++;}
  return {neg,digits,ex};
}
const order=v=>v.digits==='0'?0:v.digits.length-1+v.ex;
function pow10(n){if(n>2048)throw new DOMException('Intl decimal size limit exceeded','QuotaExceededError');return 10n**BigInt(n);}
function roundAt(v,target,inc,mode){
  const d=v.ex-target;let num=BigInt(v.digits),den=BigInt(inc);
  if(d>=0)num*=pow10(d);else den*=pow10(-d);
  let q=num/den;const rem=num%den;
  if(rem!==0n){const cmp=rem*2n-den;let up=false;
    if(mode==='ceil')up=!v.neg;else if(mode==='floor')up=v.neg;else if(mode==='expand')up=true;else if(mode==='trunc')up=false;
    else if(cmp>0n)up=true;else if(cmp===0n){up=mode==='halfExpand'||mode==='halfEven'&&q%2n===1n||mode==='halfCeil'&&!v.neg||mode==='halfFloor'&&v.neg;}
    if(up)q++;
  }
  return {...v,digits:(q*BigInt(inc)).toString(),ex:target};
}
function digitOptions(o,styleDefault,compact=false){
  const minI=numberOption(o,'minimumIntegerDigits',1,21,1),mf=numberOption(o,'minimumFractionDigits',0,100,undefined),xf=numberOption(o,'maximumFractionDigits',0,100,undefined);
  const minF=mf===undefined?Math.min(styleDefault[0],xf??styleDefault[0]):mf,maxF=xf===undefined?Math.max(minF,styleDefault[1]):xf;
  if(minF>maxF)throw invalid('Invalid fraction digit range');
  const ms=numberOption(o,'minimumSignificantDigits',1,21,undefined),xs=numberOption(o,'maximumSignificantDigits',1,21,undefined);
  if(ms!==undefined&&xs!==undefined&&ms>xs)throw invalid('Invalid significant digit range');
  let priority=option(o,'roundingPriority',['auto','morePrecision','lessPrecision'],'auto'),hasSig=ms!==undefined||xs!==undefined;
  let minSig=ms??1,maxSig=xs??21,a=minF,b=maxF;
  if(compact&&!hasSig&&mf===undefined&&xf===undefined&&priority==='auto'){a=b=0;minSig=1;maxSig=2;hasSig=true;priority='morePrecision';}
  const inc=numberOption(o,'roundingIncrement',1,5000,1);
  if(![1,2,5,10,20,25,50,100,200,250,500,1000,2000,2500,5000].includes(inc))throw invalid('Invalid rounding increment');
  if(inc!==1&&(hasSig||priority!=='auto'||a!==b))throw invalid('Rounding increment requires fixed fraction digits');
  return {minI,minF:a,maxF:b,minSig,maxSig,hasSig,inc,priority,mode:option(o,'roundingMode',['ceil','floor','expand','trunc','halfCeil','halfFloor','halfExpand','halfTrunc','halfEven'],'halfExpand'),trailing:option(o,'trailingZeroDisplay',['auto','stripIfInteger'],'auto')};
}
function resolvedDigits(d){
  const o={minimumIntegerDigits:d.minI};
  if(d.priority!=='auto'||!d.hasSig){o.minimumFractionDigits=d.minF;o.maximumFractionDigits=d.maxF;}
  if(d.hasSig||d.priority!=='auto'){o.minimumSignificantDigits=d.minSig;o.maximumSignificantDigits=d.maxSig;}
  return o;
}
function rounded(v,d){
  let target=-d.maxF,useSig=false;
  const sig=order(v)-d.maxSig+1;
  if(d.priority==='auto'&&d.hasSig){target=sig;useSig=true;}
  else if(d.priority==='morePrecision'&&sig<target||d.priority==='lessPrecision'&&sig>target){target=sig;useSig=true;}
  const r=roundAt(v,target,d.inc,d.mode);
  const pos=r.digits.length+r.ex;let integer,fraction;
  if(pos<=0){integer='0';fraction='0'.repeat(-pos)+r.digits;}else if(pos>=r.digits.length){integer=r.digits+'0'.repeat(pos-r.digits.length);fraction='';}else{integer=r.digits.slice(0,pos);fraction=r.digits.slice(pos);}
  fraction=fraction.replace(/0+$/,'');
  if(useSig){
    const all=(integer+fraction).replace(/^0+/,'');let missing=d.minSig-(all.length||1);if(missing>0)fraction+='0'.repeat(missing);
  }else fraction=fraction.padEnd(d.minF,'0');
  if(d.trailing==='stripIfInteger'&&/^0*$/.test(fraction))fraction='';
  const zero=r.digits==='0';return {integer:integer.padStart(d.minI,'0'),fraction,zero,r,useSig,one:Number(integer)===1&&fraction.length===0};
}
function groups(integer,group){
  if(!group||integer.length<=3||group==='min2'&&integer.length<=4)return [part('integer',integer)];
  const out=[];let first=integer.length%3||3;out.push(part('integer',integer.slice(0,first)));
  for(let i=first;i<integer.length;i+=3)out.push(part('group',','),part('integer',integer.slice(i,i+3)));return out;
}
function affixData(pair){return pair.map(a=>a.map(([type,value])=>part(type,value)));}
function NumberFormat(locales,options){
  if(!new.target)return new NumberFormat(locales,options);
  const o=opts(options),l=getLocale(locales,o),style=option(o,'style',['decimal','percent','currency','unit'],'decimal'),notation=option(o,'notation',['standard','scientific','engineering','compact'],'standard');
  validateUnicodeOption(o,'numberingSystem');keepExtensions(l,[['nu',['latn'],o.numberingSystem===undefined?undefined:String(o.numberingSystem)]]);
  const cfg={...l,style,notation,sign:option(o,'signDisplay',['auto','never','always','exceptZero','negative'],'auto')};let defaults=[0,3];
  if(style==='percent')defaults=[0,0];
  if(style==='currency'){
    const c=String(o.currency??'').toUpperCase();if(!/^[A-Z]{3}$/.test(c))throw invalid('Invalid currency');cfg.currency=c;
    cfg.currencyDisplay=option(o,'currencyDisplay',['code','symbol','narrowSymbol','name'],'symbol');cfg.currencySign=option(o,'currencySign',['standard','accounting'],'standard');
    cfg.currencyData=D.currencies[l.dataLocale][c];defaults=[cfg.currencyData?.[0]??2,cfg.currencyData?.[0]??2];
  }
  if(style==='unit'){cfg.unit=String(o.unit??'');cfg.unitDisplay=option(o,'unitDisplay',['short','long','narrow'],'short');cfg.unitData=D.units[l.dataLocale][cfg.unit];if(!cfg.unitData)throw unsupported('Unsupported Intl unit: '+cfg.unit);}
  cfg.compactDisplay=option(o,'compactDisplay',['short','long'],'short');
  cfg.digits=digitOptions(o,defaults,notation==='compact');
  const g=o.useGrouping;cfg.group=g===false?false:g===true?'always':g===undefined||g==='true'||g==='false'?(notation==='compact'?'min2':'auto'):option(o,'useGrouping',['auto','always','min2'],'auto');
  this._cfg=cfg;this._boundFormat=v=>joinParts(this.formatToParts(v));
}
Object.defineProperty(NumberFormat.prototype,'format',{get(){return this._boundFormat;}});
NumberFormat.supportedLocalesOf=supportedLocalesOf;
NumberFormat.prototype.resolvedOptions=function(){
  const c=this._cfg,d=c.digits,o={locale:c.locale,numberingSystem:'latn',style:c.style};
  if(c.style==='currency')Object.assign(o,{currency:c.currency,currencyDisplay:c.currencyDisplay,currencySign:c.currencySign});
  if(c.style==='unit')Object.assign(o,{unit:c.unit,unitDisplay:c.unitDisplay});
  Object.assign(o,resolvedDigits(d),{useGrouping:c.group,notation:c.notation,signDisplay:c.sign,roundingIncrement:d.inc,roundingMode:d.mode,roundingPriority:d.priority,trailingZeroDisplay:d.trailing});
  if(c.notation==='compact')o.compactDisplay=c.compactDisplay;return o;
};
NumberFormat.prototype.formatToParts=function(value){
  const c=this._cfg,v=numeric(value);let core=[],r=null,compact=0,exp=0;
  if(v.special)core=[part(v.special,v.special==='nan'?'NaN':'∞')];
  else{
    if(c.style==='percent')v.ex+=2;
    if(v.digits!=='0'){
      if(c.notation==='scientific')exp=order(v);
      if(c.notation==='engineering')exp=Math.floor(order(v)/3)*3;
      if(c.notation==='compact')compact=Math.max(0,Math.min(12,Math.floor(order(v)/3)*3));
    }
    const shifted={...v,ex:v.ex-exp-compact};r=rounded(shifted,c.digits);
    if(c.notation==='scientific'&&Number(r.integer)>=10||c.notation==='engineering'&&Number(r.integer)>=1000){
      const shift=c.notation==='scientific'?1:3;exp+=shift;r=rounded({...shifted,ex:shifted.ex-shift},c.digits);
    }
    if(c.notation==='compact'&&Number(r.integer)>=1000&&compact<12){compact+=3;r=rounded({...shifted,ex:shifted.ex-3},c.digits);}
    core=groups(r.integer,c.group);if(r.fraction)core.push(part('decimal','.'),part('fraction',r.fraction));
    if(c.notation==='scientific'||c.notation==='engineering'){core.push(part('exponentSeparator','E'));if(exp<0)core.push(part('exponentMinusSign','-'));core.push(part('exponentInteger',Math.abs(exp)));}
    if(compact){const [pre,post]=affixData(D.compact[c.dataLocale][c.compactDisplay][compact/3-1]);core=[...pre,...core,...post];}
  }
  let pre=[],post=[];
  if(c.style==='percent')post=[part('percentSign','%')];
  if(c.style==='currency'){
    const index=c.currencyDisplay==='symbol'?1:c.currencyDisplay==='narrowSymbol'?2:c.currencyDisplay==='code'?3:r?.one?4:5;
    if(c.currencyData)[pre,post]=affixData(c.currencyData[index]);
    else if(c.currencyDisplay==='name')post=[part('literal',' '),part('currency',c.currency)];else pre=[part('currency',c.currency),part('literal','\u00a0')];
  }
  if(c.style==='unit')[pre,post]=affixData(c.unitData[c.unitDisplay][r?.one?0:1]);
  const negative=v.neg&&(c.sign==='auto'||c.sign==='always'||c.sign==='exceptZero'&&!r?.zero||c.sign==='negative'&&!r?.zero);
  const positive=!v.neg&&(c.sign==='always'||c.sign==='exceptZero'&&v.special!=='nan'&&!r?.zero);
  if(negative&&c.currencySign==='accounting'&&c.currencyDisplay!=='name'){pre=[part('literal','('),...pre];post=[...post,part('literal',')')];}
  else if(negative)pre=[part('minusSign','-'),...pre];else if(positive)pre=[part('plusSign','+'),...pre];
  return [...pre,...core,...post];
};
function PluralRules(locales,options){
  if(!new.target)throw new TypeError('PluralRules requires new');const o=opts(options),l=getLocale(locales,o);this._cfg={...l,type:option(o,'type',['cardinal','ordinal'],'cardinal'),digits:digitOptions(o,[0,3])};
}
PluralRules.supportedLocalesOf=supportedLocalesOf;
PluralRules.prototype.select=function(value){
  if(typeof value==='bigint')throw new TypeError('PluralRules cannot convert BigInt to Number');
  const c=this._cfg,v=numeric(value);if(v.special)return 'other';const r=rounded(v,c.digits);
  if(c.type==='cardinal')return r.one?'one':'other';if(r.fraction&&Number(r.fraction)!==0)return 'other';
  const last=Number(r.integer.slice(-1)),end=Number(r.integer.slice(-2));return last===1&&end!==11?'one':last===2&&end!==12?'two':last===3&&end!==13?'few':'other';
};
PluralRules.prototype.resolvedOptions=function(){const c=this._cfg,d=c.digits;return {locale:c.locale,type:c.type,...resolvedDigits(d),pluralCategories:c.type==='ordinal'?['few','one','two','other']:['one','other'],roundingIncrement:d.inc,roundingMode:d.mode,roundingPriority:d.priority,trailingZeroDisplay:d.trailing};};
const DATE_KEYS=['dateStyle','timeStyle','era','weekday','year','month','day','hour','minute','second','fractionalSecondDigits','timeZoneName','hourCycle'];
const DATE_VALUES=[undefined,'numeric','2-digit','short','long','narrow','full','medium','shortOffset','longOffset','shortGeneric','longGeneric','h11','h12','h23','h24',1,2,3];
const dateOptions={dateStyle:['full','long','medium','short'],timeStyle:['full','long','medium','short'],era:['short','long','narrow'],weekday:['short','long','narrow'],year:['numeric','2-digit'],month:['numeric','2-digit','short','long','narrow'],day:['numeric','2-digit'],hour:['numeric','2-digit'],minute:['numeric','2-digit'],second:['numeric','2-digit'],timeZoneName:['short','long','shortOffset','longOffset','shortGeneric','longGeneric'],hourCycle:['h11','h12','h23','h24']};
function dateKey(o){return DATE_KEYS.map(k=>DATE_VALUES.indexOf(o[k]).toString(19)).join('').replace(/0+$/,'');}
function DateTimeFormat(locales,options){
  if(!new.target)return new DateTimeFormat(locales,options);
  const o=opts(options),l=getLocale(locales,o),f={};
  validateUnicodeOption(o,'calendar');validateUnicodeOption(o,'numberingSystem');
  const tz=String(o.timeZone??'UTC');if(!/^(UTC|Etc\/UTC|Etc\/GMT|GMT)$/i.test(tz))throw unsupported('Only UTC time zone is available in guest Intl');
  for(const k of Object.keys(dateOptions))if(o[k]!==undefined)f[k]=option(o,k,dateOptions[k]);
  if(o.fractionalSecondDigits!==undefined)f.fractionalSecondDigits=numberOption(o,'fractionalSecondDigits',1,3,undefined);
  if(o.dayPeriod!==undefined)throw unsupported('Flexible day periods are not installed');
  if((f.dateStyle||f.timeStyle)&&Object.keys(f).some(k=>!['dateStyle','timeStyle','hourCycle'].includes(k)))throw new TypeError('Cannot combine dateStyle/timeStyle with date-time components');
  if(!Object.keys(f).some(k=>k!=='hourCycle'))Object.assign(f,{year:'numeric',month:'numeric',day:'numeric'});
  const hc=extension(l,'hc'),cycles=['h11','h12','h23','h24'];
  if(o.hour12!==undefined&&(f.hour||f.timeStyle))f.hourCycle=Boolean(o.hour12)?'h12':'h23';
  else if(f.hourCycle===undefined&&cycles.includes(hc)&&(f.hour||f.timeStyle))f.hourCycle=hc;
  keepExtensions(l,[['ca',['gregory'],o.calendar===undefined?undefined:String(o.calendar)],['nu',['latn'],o.numberingSystem===undefined?undefined:String(o.numberingSystem)],
    ['hc',cycles,o.hour12!==undefined?'__overridden__':o.hourCycle===undefined?undefined:String(o.hourCycle)]]);
  if(!f.hour&&!f.timeStyle)delete f.hourCycle;
  const data=D.dates[l.dataLocale],id=data.map[dateKey(f)];let pattern=data.patterns[id];
  if(!pattern){
    // A component combination is never silently approximated. Most useful
    // date/time styles, standalone components and common mixed templates are baked.
    throw unsupported('Date-time format option combination is not installed');
  }
  this._cfg={...l,pattern,timeZone:'UTC'};this._boundFormat=v=>joinParts(this.formatToParts(v)).replaceAll('\u202f',' ');
}
Object.defineProperty(DateTimeFormat.prototype,'format',{get(){return this._boundFormat;}});
DateTimeFormat.supportedLocalesOf=supportedLocalesOf;
DateTimeFormat.prototype.resolvedOptions=function(){const c=this._cfg;return {locale:c.locale,calendar:'gregory',numberingSystem:'latn',timeZone:c.timeZone,...c.pattern[1]};};
DateTimeFormat.prototype.formatToParts=function(value){
  if(typeof value==='bigint')throw new TypeError('Date-time value cannot be BigInt');
  const c=this._cfg,[tokens,ro]=c.pattern,m=value===undefined?Date.now():Number(value),d=new Date(m);
  if(!Number.isFinite(d.getTime()))throw invalid('Invalid time value');
  const y=d.getUTCFullYear(),year=y<=0?1-y:y,month=d.getUTCMonth(),day=d.getUTCDate(),hour=d.getUTCHours(),minute=d.getUTCMinutes(),second=d.getUTCSeconds(),ms=d.getUTCMilliseconds();
  const names=D.names[c.dataLocale],n=(v,s)=>s==='2-digit'?String(v).padStart(2,'0'):String(v);
  return tokens.map(([type,style])=>{
    let v;switch(type){
      case 'literal':case 'timeZoneName':v=style;break;
      case 'year':v=style==='2-digit'?String(year%100).padStart(2,'0'):String(year);break;
      case 'month':v=names.month[style]?names.month[style][month]:n(month+1,style);break;
      case 'day':v=n(day,style);break;
      case 'weekday':v=names.weekday[style][d.getUTCDay()];break;
      case 'era':v=names.era[style][y<=0?0:1];break;
      case 'hour':{let h=hour;if(ro.hourCycle==='h11')h%=12;else if(ro.hourCycle==='h12')h=h%12||12;else if(ro.hourCycle==='h24')h=h||24;v=n(h,style);break;}
      case 'minute':v=n(minute,style);break;
      case 'second':v=n(second,style);break;
      case 'fractionalSecond':v=String(ms).padStart(3,'0').slice(0,style);break;
      case 'dayPeriod':v=names.dayPeriod[hour<12?0:1];break;
      default:throw unsupported('Unimplemented date token: '+type);
    }return part(type,v);
  });
};
function ListFormat(locales,options){
  if(!new.target)throw new TypeError('ListFormat requires new');const o=opts(options),l=getLocale(locales,o),type=option(o,'type',['conjunction','disjunction','unit'],'conjunction'),style=option(o,'style',['long','short','narrow'],'long');
  this._cfg={...l,type,style,pattern:D.lists[l.dataLocale][type+'|'+style]};
}
ListFormat.supportedLocalesOf=supportedLocalesOf;
ListFormat.prototype.resolvedOptions=function(){const c=this._cfg;return {locale:c.locale,type:c.type,style:c.style};};
ListFormat.prototype.formatToParts=function(list=[]){
  const a=[];for(const x of list){if(typeof x!=='string')throw new TypeError('List items must be strings');if(a.length>=4096)throw new DOMException('Intl list item limit exceeded','QuotaExceededError');a.push(x);}
  const out=[],pat=this._cfg.pattern;
  for(let i=0;i<a.length;i++){
    if(i)out.push(part('literal',a.length===2?pat[0]:i===a.length-1?pat[2]:pat[1]));out.push(part('element',a[i]));
  }return out;
};
ListFormat.prototype.format=function(list){return joinParts(this.formatToParts(list));};
const extend=/\p{Grapheme_Extend}/u,spacing=/\p{Spacing_Mark}/u,ri=/\p{Regional_Indicator}/u,pict=/\p{Extended_Pictographic}/u,emojiMod=/\p{Emoji_Modifier}/u;
const letter=/[\p{Letter}\p{Number}\p{Mark}\p{Connector_Punctuation}]/u,white=/\p{White_Space}/u,control=/[\p{Control}\p{Format}\p{Line_Separator}\p{Paragraph_Separator}]/u;
function cp(s){return s.codePointAt(0);}
function hang(s){const n=cp(s);if(n>=0x1100&&n<=0x115f||n>=0xa960&&n<=0xa97c)return 'L';if(n>=0x1160&&n<=0x11a7||n>=0xd7b0&&n<=0xd7c6)return 'V';if(n>=0x11a8&&n<=0x11ff||n>=0xd7cb&&n<=0xd7fb)return 'T';if(n>=0xac00&&n<=0xd7a3)return (n-0xac00)%28?'LVT':'LV';return '';}
function prepend(s){const n=cp(s);return n>=0x600&&n<=0x605||n===0x6dd||n===0x70f||n===0x890||n===0x891||n===0x8e2||n===0xd4e||n===0x110bd||n===0x110cd||n>=0x111c2&&n<=0x111c3||n===0x1193f||n===0x11941||n===0x11a3a||n>=0x11a84&&n<=0x11a89||n===0x11d46;}
function ext(s){return extend.test(s)||emojiMod.test(s);}
function ctrl(s){return s!=='\u200d'&&!ext(s)&&!prepend(s)&&control.test(s);}
function graphemes(input){
  const chars=Array.from(input);if(chars.length>262144)throw new DOMException('Intl segmentation size limit exceeded','QuotaExceededError');
  if(!chars.length)return [];
  const out=[];let start=0,index=0,segment=chars[0],riCount=ri.test(chars[0])?1:0;index+=chars[0].length;
  for(let i=1;i<chars.length;i++){
    const a=chars[i-1],b=chars[i],ha=hang(a),hb=hang(b);let merge=false;
    if(a==='\r'&&b==='\n')merge=true;
    else if(ctrl(a)||ctrl(b))merge=false;
    else if(ha==='L'&&['L','V','LV','LVT'].includes(hb)||['LV','V'].includes(ha)&&['V','T'].includes(hb)||['LVT','T'].includes(ha)&&hb==='T')merge=true;
    else if(ext(b)||b==='\u200d'||spacing.test(b)||prepend(a))merge=true;
    else if(a==='\u200d'&&pict.test(b)){let j=i-2;while(j>=0&&ext(chars[j]))j--;merge=j>=0&&pict.test(chars[j]);}
    else if(ri.test(a)&&ri.test(b))merge=riCount%2===1;
    if(merge)segment+=b;else{out.push({segment,index:start,input});start=index;segment=b;}
    riCount=ri.test(b)?ri.test(a)?riCount+1:1:0;index+=b.length;
  }out.push({segment,index:start,input});return out;
}
function words(input){
  const g=graphemes(input),out=[];
  const kind=s=>white.test(s[0])?'space':letter.test(s[0])?'word':'other';
  for(let i=0;i<g.length;i++){
    const q=g[i],k=kind(q.segment),first=q.index;
    let segment=q.segment;
    if(k==='word'){
      while(i+1<g.length){const n=g[i+1],nk=kind(n.segment);
        if(nk==='word'){segment+=n.segment;i++;continue;}
        if(i+2<g.length&&kind(g[i+2].segment)==='word'&&(["'","’"].includes(n.segment)||['.',','].includes(n.segment)&&/\p{Number}/u.test(segment.at(-1))&&/\p{Number}/u.test(g[i+2].segment[0]))){segment+=n.segment+g[i+2].segment;i+=2;continue;}
        break;
      }
    }else if(k==='space'&&!/[\r\n]/.test(segment)){while(i+1<g.length&&kind(g[i+1].segment)==='space'&&!/[\r\n]/.test(g[i+1].segment)){segment+=g[++i].segment;}}
    out.push({segment,index:first,input,isWordLike:k==='word'});
  }return out;
}
class Segments {
  constructor(input,items){this._input=input;this._items=items;}
  [Symbol.iterator](){return this._items.map(x=>({...x}))[Symbol.iterator]();}
  containing(index=0){index=Math.trunc(Number(index));if(Number.isNaN(index))index=0;else if(!Number.isFinite(index))return undefined;let low=0,high=this._items.length-1;
    while(low<=high){const mid=(low+high)>>1,x=this._items[mid];if(index<x.index)high=mid-1;else if(index>=x.index+x.segment.length)low=mid+1;else return {...x};}return undefined;
  }
}
function Segmenter(locales,options){
  if(!new.target)throw new TypeError('Segmenter requires new');const o=opts(options),l=getLocale(locales,o),granularity=option(o,'granularity',['grapheme','word','sentence'],'grapheme');
  if(granularity==='sentence')throw unsupported('Sentence segmentation is not installed');this._cfg={...l,granularity};
}
Segmenter.supportedLocalesOf=supportedLocalesOf;
Segmenter.prototype.resolvedOptions=function(){return {locale:this._cfg.locale,granularity:this._cfg.granularity};};
Segmenter.prototype.segment=function(value){const input=String(value);if(input.length>524288)throw new DOMException('Intl segmentation size limit exceeded','QuotaExceededError');return new Segments(input,this._cfg.granularity==='word'?words(input):graphemes(input));};

// ICU4X backed sorting. The native bridge has no persistent host state; the
// ordinary JS object, resolved options and bound compare closure are snapshot
// resident. Deliberately advertise only the verified locale inventory.
const nativeCollator=globalThis.__stasisNativeCollator;
delete globalThis.__stasisNativeCollator;
const COLLATOR_LOCALES=new Set(['en','en-US','en-GB','de','de-DE','sv','sv-SE','tr','tr-TR','fr','fr-FR']);
const colState=new WeakMap();
function colLocale(s){
  const t=parseTag(s);let base=tagString(t,true);
  while(base){if(COLLATOR_LOCALES.has(base))return base;const dash=base.lastIndexOf('-');if(dash<0)break;base=base.slice(0,dash);}
  return null;
}
function colSupportedLocales(list,options){
  const requested=canonicalLocales(list),o=opts(options);option(o,'localeMatcher',['lookup','best fit'],'best fit');
  return requested.filter(s=>colLocale(s)!==null);
}
function colConfig(locales,options){
  const requested=canonicalLocales(locales),o=opts(options);
  const usage=option(o,'usage',['sort','search'],'sort');
  option(o,'localeMatcher',['lookup','best fit'],'best fit');
  if(usage==='search')throw unsupported('Intl.Collator search usage is not installed');
  const selected=requested.find(s=>colLocale(s)!==null)||'en-US';
  const matched=colLocale(selected)||'en-US',t=parseTag(selected);
  const locale=matched==='en-US'?matched:matched.split('-')[0];
  // Only default collation is advertised; valid unavailable collations
  // fall back to default, as ResolveLocale does for unsupported values.
  const requestedCollation=o.collation;
  if(requestedCollation!==undefined&&!/^[a-zA-Z0-9]{3,8}(?:-[a-zA-Z0-9]{3,8})*$/.test(String(requestedCollation)))throw invalid('Invalid collation');
  const extNumeric=uGet(t,'kn'),extCase=uGet(t,'kf');
  const optNumeric=o.numeric;
  const numeric=optNumeric===undefined?extNumeric==='true':Boolean(optNumeric);
  const caseFirst=option(o,'caseFirst',['upper','lower','false'],['upper','lower','false'].includes(extCase)?extCase:'false');
  const sensitivity=option(o,'sensitivity',['base','accent','case','variant'],'variant');
  const ignorePunctuation=Boolean(o.ignorePunctuation);
  const extensions=[];
  if(extCase===caseFirst)extensions.push('kf',caseFirst);
  if(extNumeric==='true'&&numeric||extNumeric==='false'&&!numeric)extensions.push('kn',...(numeric?[]:['false']));
  const resolved={locale:locale+(extensions.length?'-u-'+extensions.join('-'):''),usage,sensitivity,ignorePunctuation,collation:'default',numeric,caseFirst};
  const flags=['base','accent','case','variant'].indexOf(sensitivity)+(numeric?4:0)+({'false':0,upper:8,lower:16}[caseFirst])+(ignorePunctuation?32:0);
  return {locale,flags,resolved};
}
function Collator(locales,options){
  if(!new.target)return new Collator(locales,options);
  const c=colConfig(locales,options);
  if(typeof nativeCollator!=='function')throw unsupported('Intl collation provider unavailable');
  nativeCollator(c.locale,c.flags,'',''); // Validate real data at construction.
  const compare=(a,b)=>{
    if(typeof a==='symbol'||typeof b==='symbol')throw new TypeError('Cannot convert a Symbol value to a string');
    a=String(a);b=String(b);
    if(a.length>65536||b.length>65536)throw new DOMException('Intl collation input exceeds size limit','QuotaExceededError');
    return nativeCollator(c.locale,c.flags,a,b);
  };
  colState.set(this,{compare,resolved:c.resolved});
}
function stateForCollator(self){const state=colState.get(self);if(!state)throw new TypeError('Invalid Intl.Collator receiver');return state;}
Object.defineProperties(Collator.prototype,{
  compare:{get:function(){return stateForCollator(this).compare;},configurable:true},
  resolvedOptions:{value:function(){return {...stateForCollator(this).resolved};},writable:true,configurable:true},
  [Symbol.toStringTag]:{value:'Intl.Collator',configurable:true},
});
Object.defineProperty(Collator,'supportedLocalesOf',{value:colSupportedLocales,writable:true,configurable:true});

const intl={Collator,getCanonicalLocales:canonicalLocales,Locale,NumberFormat,DateTimeFormat,PluralRules,ListFormat,Segmenter,
  supportedValuesOf(key){
    switch(String(key)){
      case 'calendar':return ['gregory'];
      case 'currency':return Object.keys(D.currencies['en-US']).filter(x=>!['BTC','XXX','XAU'].includes(x)).sort();
      case 'numberingSystem':return ['latn'];
      case 'timeZone':return ['UTC'];
      case 'unit':return Object.keys(D.units['en-US']).filter(x=>!x.includes('-per-')).sort();
      case 'collation':return [];
      default:throw invalid('Unsupported Intl value key');
    }
  }};
for(const k of Object.keys(intl))Object.defineProperty(intl,k,{value:intl[k],writable:true,configurable:true,enumerable:false});
Object.defineProperty(intl,Symbol.toStringTag,{value:'Intl',configurable:true});
Object.defineProperty(globalThis,'Intl',{value:intl,writable:true,configurable:true});
function bindMethod(proto,name,fn){Object.defineProperty(proto,name,{value:fn,writable:true,configurable:true});}
bindMethod(String.prototype,'localeCompare',function(that,l,o){if(this==null)throw new TypeError('Invalid localeCompare receiver');return new Collator(l,o).compare(this,that);});
bindMethod(Number.prototype,'toLocaleString',function(l,o){return new NumberFormat(l,o).format(Number.prototype.valueOf.call(this));});
bindMethod(BigInt.prototype,'toLocaleString',function(l,o){return new NumberFormat(l,o).format(BigInt.prototype.valueOf.call(this));});
function dateLocale(value,l,o,kind){
  const ms=Date.prototype.valueOf.call(value);if(!Number.isFinite(ms))return 'Invalid Date';const z={...opts(o)};
  if(kind==='date'&&z.timeStyle||kind==='time'&&z.dateStyle)throw new TypeError('Invalid date/time style');
  const hasDate=['era','weekday','year','month','day','dateStyle'].some(k=>z[k]!==undefined),hasTime=['hour','minute','second','fractionalSecondDigits','dayPeriod','timeStyle'].some(k=>z[k]!==undefined);
  if(!z.dateStyle&&!z.timeStyle&&(kind==='date'?!hasDate:kind==='time'?!hasTime:!hasDate&&!hasTime)){
    if(kind!=='time')Object.assign(z,{year:'numeric',month:'numeric',day:'numeric'});
    if(kind!=='date')Object.assign(z,{hour:'numeric',minute:'numeric',second:'numeric'});
  }
  return new DateTimeFormat(l,z).format(ms);
}
bindMethod(Date.prototype,'toLocaleString',function(l,o){return dateLocale(this,l,o,'both');});
bindMethod(Date.prototype,'toLocaleDateString',function(l,o){return dateLocale(this,l,o,'date');});
bindMethod(Date.prototype,'toLocaleTimeString',function(l,o){return dateLocale(this,l,o,'time');});
})();
