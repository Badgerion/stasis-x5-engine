// Explicit bounded static TrueType subset. No host fonts, variable fonts,
// WOFF/WOFF2, CFF, composites, shaping or fake loaded status.
function __stasisInstallFontsRealm() {
  const MAX_BYTES=1024*1024,MAX_GLYPHS=1024,MAX_NATIVE_STATIC_GLYPHS=2048,MAX_POINTS=65536,MAX_REGISTRY_POINTS=262144;
  const fontsData=new WeakMap(),setData=new WeakMap();const nativeInstance=globalThis.__stasisNativeFontInstance;delete globalThis.__stasisNativeFontInstance;let total=0,declarations=0,loadAttempts=0,descriptorBytes=0,totalPoints=0;
  const MAX_DECLARATIONS=256,MAX_LOAD_ATTEMPTS=64,MAX_SOURCE_DESCRIPTOR_BYTES=256*1024;
  const codeUnit=Function.prototype.call.bind(String.prototype.charCodeAt);
  function utf8Length(s){let n=0;for(let i=0;i<s.length;i++){const c=codeUnit(s,i),d=i+1<s.length?codeUnit(s,i+1):0;
    if(c<=127)n++;else if(c<=2047)n+=2;else if(c>=0xd800&&c<=0xdbff&&d>=0xdc00&&d<=0xdfff){n+=4;i++;}else n+=3;
  }return n;}
  const unsupported=()=>new DOMException('Unsupported bounded TrueType/WOFF2 format, style or source','NotSupportedError');
  const bad=()=>new DOMException('Invalid TrueType font','SyntaxError');
  const quota=()=>new DOMException('Font registry capacity exceeded','QuotaExceededError');
  function parse(input,expectedWeight){
    if(input.byteLength>MAX_BYTES)throw quota();
    const v=new DataView(input),n=v.byteLength;
    if(n>=4&&v.getUint32(0)===0x774f4632){
      if(typeof nativeInstance!=='function')throw unsupported();
      const parsed=nativeInstance(input,expectedWeight);
      if(!parsed||parsed.weight!==expectedWeight||!Array.isArray(parsed.glyphs)||!Array.isArray(parsed.cmap)||typeof parsed.variable!=='boolean'||parsed.glyphs.length>(parsed.variable?MAX_GLYPHS:MAX_NATIVE_STATIC_GLYPHS)||parsed.pointsTotal>MAX_POINTS)throw bad();
      const map=new Map(parsed.cmap);return {units:parsed.units,asc:parsed.asc,desc:parsed.desc,glyphs:parsed.glyphs,lookup:cp=>map.get(cp)||0,pointsTotal:parsed.pointsTotal};
    }
    const check=(a,b,end=n)=>{if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<0||b<0||a+b>end)throw bad();};
    const u16=a=>{check(a,2);return v.getUint16(a)},i16=a=>{check(a,2);return v.getInt16(a)},u32=a=>{check(a,4);return v.getUint32(a)};
    if(u32(0)!==0x10000)throw unsupported();
    const count=u16(4);if(!count||count>64)throw bad();check(12,count*16);
    const tables=new Map();
    for(let i=0;i<count;i++){const a=12+i*16,tag=String.fromCharCode(...new Uint8Array(input,a,4)),offset=u32(a+8),length=u32(a+12);check(offset,length);if(tables.has(tag)||offset<12+count*16)throw bad();tables.set(tag,[offset,length]);}
    for(const tag of ['fvar','gvar','CFF ','CFF2','COLR','CBDT','sbix','SVG '])if(tables.has(tag))throw unsupported();
    const tab=(tag,min)=>{const t=tables.get(tag);if(!t||t[1]<min)throw bad();return t;};
    const [os2]=tab('OS/2',8);if(u16(os2+4)!==expectedWeight)throw unsupported();
    const [head]=tab('head',54),[maxp]=tab('maxp',6),[hhea]=tab('hhea',36),[hmtx,hmLen]=tab('hmtx',4),[loca,loLen]=tab('loca',2),[glyf,glLen]=tab('glyf',0),[cmap,cmLen]=tab('cmap',4);
    if(u32(head+12)!==0x5f0f3cf5)throw bad();
    const units=u16(head+18),glyphCount=u16(maxp+4),metricsCount=u16(hhea+34),asc=i16(hhea+4),desc=i16(hhea+6),format=i16(head+50);
    if(units<16||units>16384||!glyphCount||glyphCount>MAX_GLYPHS||!metricsCount||metricsCount>glyphCount||![0,1].includes(format)||asc<0||desc>0)throw bad();
    if(loLen<(glyphCount+1)*(format?4:2)||hmLen<metricsCount*4+(glyphCount-metricsCount)*2)throw bad();
    const loc=i=>format?u32(loca+4*i):u16(loca+2*i)*2, glyphs=[];let pointsTotal=0;
    for(let g=0;g<glyphCount;g++){
      const start=loc(g),end=loc(g+1);if(start>end||end>glLen)throw bad();
      const advance=u16(hmtx+Math.min(g,metricsCount-1)*4),contours=[];
      if(start!==end){
        let p=glyf+start,limit=glyf+end;check(p,10,limit);const nc=i16(p);p+=10;
        if(nc<0)throw unsupported();if(nc>128)throw quota();
        if(nc){check(p,nc*2+2,limit);const ends=[];for(let i=0;i<nc;i++){const k=u16(p);p+=2;if(i&&k<=ends[i-1])throw bad();ends.push(k);}
          const points=ends.at(-1)+1;pointsTotal+=points;if(points>512||pointsTotal>MAX_POINTS)throw quota();
          const ins=u16(p);p+=2;check(p,ins,limit);p+=ins;
          const flags=[];while(flags.length<points){check(p,1,limit);const f=v.getUint8(p++);let rep=1;if(f&8){check(p,1,limit);rep+=v.getUint8(p++);}if(flags.length+rep>points)throw bad();while(rep--)flags.push(f);}
          const xs=[],ys=[];for(const [arr,short,same] of [[xs,2,16],[ys,4,32]]){let x=0;for(const f of flags){let d=0;if(f&short){check(p,1,limit);d=v.getUint8(p++);if(!(f&same))d=-d;}else if(!(f&same)){check(p,2,limit);d=i16(p);p+=2;}x+=d;if(Math.abs(x)>32767)throw bad();arr.push(x);}}
          let a=0;for(const b of ends){const line=[];for(let k=a;k<=b;k++)line.push([xs[k],ys[k],!!(flags[k]&1)]);contours.push(line);a=b+1;}
        }
      }glyphs.push({advance,contours});
    }
    const cmCount=u16(cmap+2);check(cmap+4,cmCount*8,cmap+cmLen);let cm=-1;
    for(let i=0;i<cmCount;i++){const a=cmap+4+i*8,platform=u16(a),encoding=u16(a+2),offset=u32(a+4);check(cmap+offset,2,cmap+cmLen);
      if((platform===0||platform===3&&encoding===1)&&u16(cmap+offset)===4)cm=cmap+offset;}
    if(cm<0)throw unsupported();const cmEnd=cm+u16(cm+2);check(cm,cmEnd-cm,cmap+cmLen);
    const segments=u16(cm+6)/2;if(!Number.isInteger(segments)||segments<1||segments>1024)throw bad();
    const endOff=cm+14,startOff=endOff+2*segments+2,deltaOff=startOff+2*segments,rangeOff=deltaOff+2*segments;check(rangeOff,2*segments,cmEnd);
    const lookup=cp=>{if(cp>65535)return 0;let lo=0,hi=segments-1;while(lo<=hi){const i=(lo+hi)>>1,end=u16(endOff+2*i),start=u16(startOff+2*i);if(cp>end){lo=i+1;continue;}if(cp<start){hi=i-1;continue;}
      const delta=i16(deltaOff+2*i),range=u16(rangeOff+2*i);if(!range)return (cp+delta)&65535;const p=rangeOff+2*i+range+2*(cp-start);check(p,2,cmEnd);const g=u16(p);return g?(g+delta)&65535:0;}return 0;};
    for(let i=0;i<segments;i++){const a=u16(startOff+2*i),b=u16(endOff+2*i);if(a>b||(i&&a<=u16(endOff+2*(i-1))))throw bad();for(let cp=a;cp<=b;cp++)if(lookup(cp)>=glyphCount)throw bad();}
    return {units,asc,desc,glyphs,lookup,pointsTotal};
  }
  function data(face){const s=fontsData.get(face);if(!s)throw new TypeError('Invalid FontFace');return s;}
  function family(value){const s=String(value).trim().replace(/^(['"])(.*)\1$/,'$2');if(!s||s.length>128)throw bad();return s.toLowerCase();}
  function match(font){const m=String(font).match(/^(.*?)\b\d+(?:\.\d+)?px(?:\/[^\s]+)?\s+(.+)$/);if(!m||/\b(?:italic|oblique)\b/.test(m[1]))return null;const w=m[1].match(/\b([1-9]00|bold|normal)\b/)?.[1]||'400';return {name:family(m[2].split(',')[0]),weight:w==='bold'?700:w==='normal'?400:Number(w)};}
  function matches(face,query){const s=data(face);return !!query&&s.name===query.name&&s.weight===query.weight;}
  // Bounded explicit CSS URL list. No local()/system font lookup, data URLs,
  // arbitrary schemes, redirects, credentials, or ambient network authority.
  function sources(value){
    const text=String(value);if(!text||text.length>16384)throw unsupported();
    let i=0;const result=[],seen=new Set(),space=()=>{while(i<text.length&&/[\t\n\f\r ]/.test(text[i]))i++;};
    const token=kind=>{
      space();if(text.slice(i,i+kind.length).toLowerCase()!==kind)throw unsupported();i+=kind.length;space();
      if(text[i++]!=='(')throw unsupported();space();let start=i,v;
      if(text[i]==='"'||text[i]==="'"){const q=text[i++];start=i;while(i<text.length&&text[i]!==q){if(text[i]==='\\'||/[\x00-\x1f\x7f]/.test(text[i]))throw unsupported();i++;}if(i>=text.length)throw unsupported();v=text.slice(start,i++);space();}
      else{while(i<text.length&&text[i]!==')'){if(/[\x00-\x20\x7f"'(\\]/.test(text[i])){if(/[\t\n\f\r ]/.test(text[i]))break;throw unsupported();}i++;}v=text.slice(start,i);space();}
      if(!v||text[i++]!==')')throw unsupported();return v;
    };
    let count=0;
    for(;;){
      if(++count>8)throw quota();const raw=token('url');if(raw.length>4096)throw quota();space();
      let hint=null;if(text.slice(i,i+6).toLowerCase()==='format'){hint=token('format').toLowerCase();space();}
      const base=typeof document==='undefined'?location.href:document.baseURI||location.href;
      let u;try{u=new URL(raw,base);}catch(_){throw unsupported();}
      if(u.protocol!=='https:'||u.username||u.password||u.host.includes('@')||/^https:\/\/[^/?#]*@/i.test(u.href)||u.hash)throw unsupported();
      // Unknown formats are a valid fallback entry but are never fetched.
      if((hint===null||hint==='woff2'||hint==='woff2-variations'||hint==='truetype'||hint==='opentype')&&!seen.has(u.href)){seen.add(u.href);result.push({url:u.href,hint});}
      if(i===text.length)break;if(text[i++]!==',')throw unsupported();space();if(i===text.length)throw unsupported();
    }
    if(!result.length)throw unsupported();return result;
  }
  class FontFace {
    constructor(name,source,descriptors={}){
      // Count attempted declarations before parsing; failed declarations
      // never free admission or grant more load authority.
      if(declarations>=MAX_DECLARATIONS)throw quota();declarations++;

      this.family=String(name);family(name);const w=String(descriptors.weight??'400'),weight=w==='normal'?400:w==='bold'?700:Number(w),style=String(descriptors.style??'normal');
      if(!Number.isInteger(weight)||weight<100||weight>900||weight%100||style!=='normal')throw unsupported();
      let bytes=null,urls=null;
      if(source instanceof ArrayBuffer||ArrayBuffer.isView(source)){const b=source instanceof ArrayBuffer?new Uint8Array(source):new Uint8Array(source.buffer,source.byteOffset,source.byteLength);if(b.length>MAX_BYTES||total+b.length>8*MAX_BYTES)throw quota();bytes=b.slice().buffer;total+=b.length;}
      else {
        urls=sources(source);
        // Charge only canonical source data retained in the isolated heap,
        // plus delimiters and hint text. UTF-8 bytes, not JS code units.
        let bytes=0;for(let i=0;i<urls.length;i++){const v=urls[i];bytes+=utf8Length(v.url)+utf8Length(v.hint||'')+2;}
        if(descriptorBytes+bytes>MAX_SOURCE_DESCRIPTOR_BYTES)throw quota();
        descriptorBytes+=bytes;
      }
      let resolve,reject;const loaded=new Promise((a,b)=>{resolve=a;reject=b});loaded.catch(()=>{});
      fontsData.set(this,{name:family(name),weight,bytes,urls,status:'unloaded',loaded,resolve,reject,font:null});
    }
    get weight(){return String(data(this).weight)}get status(){return data(this).status}get loaded(){return data(this).loaded}
    load(){const s=data(this);if(s.status!=='unloaded')return s.loaded;
      // A failed network/decode attempt is still charged. Repeated load() on
      // an existing face returns its existing promise, not a fresh lease.
      if(loadAttempts>=MAX_LOAD_ATTEMPTS){s.status='error';s.reject(quota());return s.loaded;}
      loadAttempts++;s.status='loading';
      Promise.resolve().then(async()=>{
        let parsed;
        if(s.urls){
          let failure=unsupported();
          for(const entry of s.urls){
            try{
              const r=await fetch(entry.url,{redirect:'error',credentials:'omit',mode:'cors'});if(!r.ok||r.url!==entry.url)throw unsupported();
              const b=await r.arrayBuffer();if(b.byteLength>MAX_BYTES||total+b.byteLength>8*MAX_BYTES)throw quota();total+=b.byteLength;
              // Decode actual captured bytes. Format hints never substitute them.
              const magic=b.byteLength>=4?new DataView(b).getUint32(0):0;
              if((entry.hint==='woff2'||entry.hint==='woff2-variations')&&magic!==0x774f4632||entry.hint==='truetype'&&magic!==0x10000)throw unsupported();
              parsed=parse(b,s.weight);s.bytes=b;break;
            }catch(e){failure=e;if(e?.name==='QuotaExceededError')throw e;}
          }
          if(!parsed)throw failure;
        }else parsed=parse(s.bytes,s.weight);
        if(totalPoints+parsed.pointsTotal>MAX_REGISTRY_POINTS)throw quota();totalPoints+=parsed.pointsTotal;s.font=parsed;s.status='loaded';s.resolve(this);
      }).catch(e=>{s.status='error';s.reject(e);});
      return s.loaded;
    }
  }
  class FontFaceSet {
    constructor(){setData.set(this,new Set());}
    add(face){data(face);setData.get(this).add(face);return this;}delete(face){return setData.get(this).delete(face)}clear(){setData.get(this).clear()}
    has(face){return setData.get(this).has(face)}get size(){return setData.get(this).size}
    values(){return setData.get(this).values()}[Symbol.iterator](){return this.values()}
    get status(){return [...this].some(f=>f.status==='loading')?'loading':'loaded'}
    get ready(){return Promise.all([...this].filter(f=>f.status==='loading').map(f=>f.loaded)).then(()=>this)}
    check(font){const name=match(font);if(!name)throw bad();const list=[...this].filter(f=>matches(f,name));return list.length>0&&list.every(f=>f.status==='loaded')}
    load(font){const name=match(font);if(!name)return Promise.reject(bad());return Promise.all([...this].filter(f=>matches(f,name)).map(f=>f.load()))}
  }
  const registered=new FontFaceSet();
  globalThis.FontFace=FontFace;globalThis.FontFaceSet=FontFaceSet;
  if(typeof document==='undefined')Object.defineProperty(globalThis,'fonts',{value:registered});
  else Object.defineProperty(document,'fonts',{value:registered});
  // Data-only copied outline/metrics for the local canvas rasterizer. No cross-realm object or host font.
  Object.defineProperty(globalThis,'__stasisFontGlyphRun',{value:(css,text)=>{
    const name=match(css),face=[...registered].find(f=>matches(f,name)&&f.status==='loaded');
    if(!face)return null;const font=data(face).font,chars=Array.from(String(text));if(chars.length>1024)throw quota();
    const glyphs=chars.map(c=>font.glyphs[font.lookup(c.codePointAt(0))]||font.glyphs[0]);
    if(glyphs.reduce((n,g)=>n+g.contours.reduce((k,c)=>k+c.length,0),0)>8192)throw quota();
    return {units:font.units,asc:font.asc,desc:font.desc,glyphs:glyphs.map(g=>({advance:g.advance,contours:g.contours.map(c=>c.map(p=>p.slice()))}))};
  }});
}
__stasisInstallFontsRealm();
