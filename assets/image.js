// Captured HTTPS PNG metadata remains host-owned. Inert inline SVG data is decoded locally.
(function(){
  const resolver=typeof globalThis.__stasisResolveCapturedImage==='function'?globalThis.__stasisResolveCapturedImage:null;
  delete globalThis.__stasisResolveCapturedImage;
  const states=new WeakMap();let attempts=0,decodeSVG=null,retainedSVGBytes=0;
  const collected=new FinalizationRegistry(bytes=>{retainedSVGBytes-=bytes;});
  Object.defineProperty(globalThis,'__stasisInstallSVGDecoder',{configurable:true,value:decode=>{
    if(typeof decode!=='function')throw new TypeError('Invalid SVG decoder');
    decodeSVG=decode;delete globalThis.__stasisInstallSVGDecoder;
  }});
  function state(img) {
    let s=states.get(img);
    if(!s){s={revision:0,source:null,status:'idle',width:0,height:0,raster:null};states.set(img,s);}
    return s;
  }
  function invalidate(img) {
    const s=state(img);
    if(s.raster){retainedSVGBytes-=s.raster.pixels.byteLength;collected.unregister(s);}
    s.revision++;s.source=null;s.status='idle';s.width=0;s.height=0;s.raster=null;
  }
  function schedule(img) {
    if(__stasisSuppressMutations||attempts>=4096||!img.getAttributeNS(null,'src'))return;
    const url=img.src,s=state(img);
    if(s.source===url&&['pending','loaded','error'].includes(s.status))return;
    if(s.source!==url)invalidate(img);
    const svg=/^data:image\/svg\+xml(?:;charset=utf-8)?,/i.test(url);
    if(!svg&&(!resolver||!/^https:\/\//.test(url)||url.length>4096))return;

    s.source=url;s.status='pending'; const rev=s.revision;attempts++;
    setTimeout(()=>{
      if(s.revision!==rev||img.src!==url)return;
      let m;
      if(svg){
        try{
          if(!decodeSVG||url.length>524288)throw new DOMException('SVG decoder or source limit','NotSupportedError');
          const raster=decodeSVG(decodeURIComponent(url.slice(url.indexOf(',')+1)));
          if(retainedSVGBytes+raster.pixels.byteLength>32*1024*1024)throw new DOMException('Retained SVG raster capacity exceeded','QuotaExceededError');
          s.raster=raster;retainedSVGBytes+=raster.pixels.byteLength;collected.register(img,raster.pixels.byteLength,s);
          m={url,width:raster.width,height:raster.height};
        }
        catch(error){s.status='error';img.dispatchEvent(new Event('error'));return;}
      }else try {m=resolver(url);} catch(_) {m=null;}
      if(!m||m.url!==url||!Number.isInteger(m.width)||!Number.isInteger(m.height)||m.width<1||m.height<1||
         m.width>2048||m.height>2048||m.width*m.height>1048576){s.status='idle';return;}
      s.width=m.width;s.height=m.height;s.status='loaded';
      img.dispatchEvent(new Event('load'));
    },0);
  }
  const proto=HTMLImageElement.prototype;
  // Observe the actual null-namespace src mutation, irrespective of whether
  // it entered through setAttribute, setAttributeNS or a live Attr value.
  // The existing exact-capture resolver and retained-byte/attempt budgets
  // remain the sole authority; foreign-namespace attrs never call this.
  Object.defineProperty(globalThis,'__stasisImageSourceMutation',{value:img=>{
    if(!(img instanceof HTMLImageElement))return;
    invalidate(img);schedule(img);
  }});
  Object.defineProperties(proto,{
    naturalWidth:{get(){const s=state(this);return s.source===this.src?s.width:0;}},
    naturalHeight:{get(){const s=state(this);return s.source===this.src?s.height:0;}},
    complete:{get(){const s=state(this);return !this.getAttributeNS(null,'src')||(s.source===this.src&&['loaded','error'].includes(s.status));}},
    currentSrc:{get(){const s=state(this);return s.source===this.src&&s.status==='loaded'?s.source:'';}}
  });
  Object.defineProperty(globalThis,'__stasisTakeImageRaster',{configurable:true,value:()=>{
    delete globalThis.__stasisTakeImageRaster;
    return img=>{const s=states.get(img);return s&&s.source===img.src&&s.status==='loaded'?s.raster:null;};
  }});
  globalThis.__stasisRefreshImageMetadata=function(){

    let n=0;for(const img of document.querySelectorAll('img[src]')){if(++n>512)break;schedule(img);}
    return Math.min(n,512);
  };
})();
