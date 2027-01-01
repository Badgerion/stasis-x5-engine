// Capture-only metadata. The host owns decoded pixels; never transfer to guest.
(function(){
  const resolver=typeof globalThis.__stasisResolveCapturedImage==='function'?globalThis.__stasisResolveCapturedImage:null;
  delete globalThis.__stasisResolveCapturedImage;
  const states=new WeakMap();let attempts=0;
  function state(img) {
    let s=states.get(img);
    if(!s){s={revision:0,source:null,status:'idle',width:0,height:0};states.set(img,s);}
    return s;
  }
  function invalidate(img) {
    const s=state(img);
    s.revision++;s.source=null;s.status='idle';s.width=0;s.height=0;
  }
  function schedule(img) {
    if(!resolver||__stasisSuppressMutations||attempts>=4096||!img.getAttribute('src'))return;
    const url=img.src,s=state(img);
    if(s.source===url&&(s.status==='pending'||s.status==='loaded'))return;
    if(s.source!==url)invalidate(img);
    if(!/^https:\/\//.test(url)||url.length>4096)return;
    s.source=url;s.status='pending'; const rev=s.revision;attempts++;
    setTimeout(()=>{
      if(s.revision!==rev||img.src!==url)return;
      let m;
      try {m=resolver(url);} catch(_) {m=null;}
      if(!m||m.url!==url||!Number.isInteger(m.width)||!Number.isInteger(m.height)||m.width<1||m.height<1||
         m.width>2048||m.height>2048||m.width*m.height>1048576){s.status='idle';return;}
      s.width=m.width;s.height=m.height;s.status='loaded';
      img.dispatchEvent(new Event('load'));
    },0);
  }
  const proto=HTMLImageElement.prototype,originalSet=proto.setAttribute,originalRemove=proto.removeAttribute;
  proto.setAttribute=function(name,value){
    const old=this.getAttribute('src');
    originalSet.call(this,name,value);
    if(String(name).toLowerCase()==='src'&&old!==this.getAttribute('src')){invalidate(this);schedule(this);}
  };
  proto.removeAttribute=function(name){
    originalRemove.call(this,name);
    if(String(name).toLowerCase()==='src')invalidate(this);
  };
  Object.defineProperties(proto,{
    naturalWidth:{get(){const s=state(this);return s.source===this.src?s.width:0;}},
    naturalHeight:{get(){const s=state(this);return s.source===this.src?s.height:0;}},
    complete:{get(){const s=state(this);return !this.getAttribute('src')||(s.source===this.src&&s.status==='loaded');}},
    currentSrc:{get(){const s=state(this);return s.source===this.src&&s.status==='loaded'?s.source:'';}}
  });
  globalThis.__stasisRefreshImageMetadata=function(){
    if(!resolver)return 0;
    let n=0;for(const img of document.querySelectorAll('img[src]')){if(++n>512)break;schedule(img);}
    return Math.min(n,512);
  };
})();
