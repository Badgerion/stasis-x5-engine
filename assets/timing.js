// Snapshot-safe timing. The host clock is explicit and may be virtual.
// A clock adjustment or an earlier restore clock never moves now() backwards.
(() => {
  const clock = globalThis.__stasisNow;
  let origin = null, last = 0, entries = [];
  function reset() { origin = Number(clock()); last = 0; entries = []; }
  function now() {
    if (origin === null) reset();
    const v = Number(clock()) - origin;
    if (Number.isFinite(v)) last = Math.max(last, v);
    return last;
  }
  function namedError(message,name) {
    if(typeof DOMException === 'function') return new DOMException(message,name);
    const error = new Error(message);error.name=name;return error;
  }
  function cloneDetail(v) {
    return v === undefined ? null : typeof structuredClone === 'function' ? structuredClone(v) : v;
  }
  // Legacy Navigation Timing names remain accepted by User Timing. The
  // embedder owns actual fetch/transport timing; do not invent timestamps
  // for phases the transferred document did not observe.
  const legacyNames = new Set(['navigationStart','unloadEventStart','unloadEventEnd',
    'redirectStart','redirectEnd','fetchStart','domainLookupStart','domainLookupEnd',
    'connectStart','connectEnd','secureConnectionStart','requestStart','responseStart',
    'responseEnd','domLoading','domInteractive','domContentLoadedEventStart',
    'domContentLoadedEventEnd','domComplete','loadEventStart','loadEventEnd']);
  const key = {};
  class PerformanceTiming {
    constructor(secret){if(secret!==key)throw new TypeError('Illegal constructor');}
    toJSON(){return Object.fromEntries(Array.from(legacyNames,name=>[name,this[name]]));}
  }
  for(const name of legacyNames)Object.defineProperty(PerformanceTiming.prototype,name,{
    configurable:true,enumerable:true,
    get(){if(!(this instanceof PerformanceTiming))throw new TypeError('Illegal invocation');
      if(name==='navigationStart'){if(origin===null)reset();return Math.floor(origin);}
      return 0;
    }
  });
  const legacyTiming=new PerformanceTiming(key);
  const brand = new WeakSet();
  class PerformanceEntry {
    constructor(secret,name,type,start,duration,detail=null) {
      if (secret !== key) throw new TypeError('Illegal constructor');
      Object.defineProperties(this,{
        name:{value:name,enumerable:true},entryType:{value:type,enumerable:true},
        startTime:{value:start,enumerable:true},duration:{value:duration,enumerable:true},
        detail:{value:detail,enumerable:true}
      });
    }
    toJSON(){return {name:this.name,entryType:this.entryType,startTime:this.startTime,duration:this.duration,detail:this.detail};}
  }
  class PerformanceMark extends PerformanceEntry {
    constructor(name,options={}) {
      const time=options.startTime===undefined?now():Number(options.startTime);
      if(!Number.isFinite(time)||time<0)throw new TypeError('invalid mark startTime');
      if(legacyNames.has(String(name)))throw namedError('Reserved legacy timing name','SyntaxError');
      super(key,String(name),'mark',time,0,cloneDetail(options.detail));
    }
  }
  class PerformanceMeasure extends PerformanceEntry {
    constructor(secret,name,start,duration,detail) {super(secret,name,'measure',start,duration,detail);}
  }
  function add(entry) { entries.push(entry); if(entries.length>1024)entries.shift(); return entry; }
  function timestamp(v) {
    if(typeof v==='number'){
      if(!Number.isFinite(v)||v<0)throw new TypeError('invalid timestamp');
      return v;
    }
    const mark=entries.findLast(e=>e.entryType==='mark'&&e.name===String(v));
    if(!mark){
      if(String(v)==='navigationStart')return 0;
      if(legacyNames.has(String(v)))throw namedError('The timing phase has not been observed','InvalidAccessError');
      throw namedError('The mark does not exist','SyntaxError');
    }
    return mark.startTime;
  }
  class Performance extends EventTarget {
    constructor(secret) {if(secret!==key)throw new TypeError('Illegal constructor');super();brand.add(this);}
    get timing(){if(!brand.has(this))throw new TypeError('Illegal invocation');return legacyTiming;}
    get timeOrigin(){if(!brand.has(this))throw new TypeError('Illegal invocation');if(origin===null)reset();return origin;}
    now(){if(!brand.has(this))throw new TypeError('Illegal invocation');return now();}
    mark(name,options){return add(new PerformanceMark(name,options));}
    measure(name,startOrOptions,endMark){
      let start=0,end=now(),detail=null;
      if(startOrOptions!==undefined&&typeof startOrOptions==='object'&&startOrOptions!==null){
        if(endMark!==undefined)throw new TypeError('endMark and options cannot both be supplied');
        const o=startOrOptions;
        const hasStart=o.start!==undefined,hasEnd=o.end!==undefined,hasDuration=o.duration!==undefined;
        if(hasDuration&&hasStart===hasEnd)throw new TypeError('duration requires exactly one endpoint');
        if(hasStart)start=timestamp(o.start);
        if(hasEnd)end=timestamp(o.end);
        if(hasDuration){const duration=timestamp(Number(o.duration));if(hasStart)end=start+duration;else start=end-duration;}
        detail=cloneDetail(o.detail);
      }else{
        if(startOrOptions!==undefined)start=timestamp(startOrOptions);
        if(endMark!==undefined)end=timestamp(endMark);
      }
      return add(new PerformanceMeasure(key,String(name),start,end-start,detail));
    }
    getEntries(){return entries.slice().sort((a,b)=>a.startTime-b.startTime);}
    getEntriesByType(type){return this.getEntries().filter(e=>e.entryType===String(type));}
    getEntriesByName(name,type){return this.getEntries().filter(e=>e.name===String(name)&&(type===undefined||e.entryType===String(type)));}
    clearMarks(name){entries=entries.filter(e=>e.entryType!=='mark'||(name!==undefined&&e.name!==String(name)));}
    clearMeasures(name){entries=entries.filter(e=>e.entryType!=='measure'||(name!==undefined&&e.name!==String(name)));}
    toJSON(){return {timeOrigin:this.timeOrigin};}
  }
  Object.defineProperty(globalThis,'Performance',{value:Performance,writable:true,configurable:true});
  Object.defineProperty(globalThis,'PerformanceEntry',{value:PerformanceEntry,writable:true,configurable:true});
  Object.defineProperty(globalThis,'PerformanceTiming',{value:PerformanceTiming,writable:true,configurable:true});
  Object.defineProperty(globalThis,'PerformanceMark',{value:PerformanceMark,writable:true,configurable:true});
  Object.defineProperty(globalThis,'PerformanceMeasure',{value:PerformanceMeasure,writable:true,configurable:true});
  Object.defineProperty(globalThis,'performance',{value:new Performance(key),configurable:true,enumerable:true});
  // Internal rendering timestamps share the real realm's monotonic time
  // origin and remain stable even if script replaces Performance.now.
  Object.defineProperty(globalThis,'__stasisAnimationTimestamp',{value:now});
  // Native page transfers are new documents; live relayout uses a distinct
  // structured provider path. Reset the navigation timing origin on load.
  const loadTransfer = globalThis.__stasisLoadTransfer;
  if(typeof loadTransfer==='function')globalThis.__stasisLoadTransfer=function(...args){
    reset();return loadTransfer(...args);
  };
})();
