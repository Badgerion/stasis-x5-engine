
'use strict';
// ---- Timers: guest queue, host clock ----
globalThis.__stasisTimers = [];
globalThis.__stasisTimerSeq = 1;
// All RAF callbacks delivered in one cooperative frame share the same
// relative high-resolution rendering timestamp. Reset at each tick even
// after an interrupted prior callback.
let __stasisFrameTimestamp=null;
function __stasisSchedule(fn, ms, interval, args) {
  const id = globalThis.__stasisTimerSeq++;
  const delay = Math.max(0, Number(ms) || 0);
  globalThis.__stasisTimers.push({ id, fn, args, due: __stasisNow() + delay, interval: interval ? Math.max(1, delay) : 0 });
  return id;
}
globalThis.setTimeout = function (fn, ms) { return __stasisSchedule(fn, ms, false, Array.prototype.slice.call(arguments, 2)); };
globalThis.setInterval = function (fn, ms) { return __stasisSchedule(fn, ms, true, Array.prototype.slice.call(arguments, 2)); };
globalThis.clearTimeout = function (id) { globalThis.__stasisTimers = globalThis.__stasisTimers.filter(t => t.id !== id); };
globalThis.clearInterval = globalThis.clearTimeout;
// One host tick captures a bounded, ordered set of due task IDs at a
// single clock cutoff. The main host executes these through separate
// bounded guest evaluations, creating a Promise-job checkpoint between
// real timer tasks. Newly scheduled tasks and the excess remain queued;
// cancellation is checked at execution time, not only when sampled.
const __stasisMainTimerTaskLimit=16;
function __stasisTimerBatch(checkAdmission) {
  __stasisFrameTimestamp=null;
  globalThis.__stasisBeforeTimerTasks?.();
  const cutoff=__stasisNow();
  const other=!checkAdmission||globalThis.__stasisMainTimerAdmission?.()!==false;
  const ids=other?globalThis.__stasisTimers.filter(t=>t.due<=cutoff)
    .sort((a,b)=>a.due-b.due||a.id-b.id).slice(0,__stasisMainTimerTaskLimit).map(t=>t.id):[];
  return {cutoff,other,ids};
}
function __stasisTimerTask(id,cutoff) {
  const due=globalThis.__stasisTimers.find(t=>t.id===id&&t.due<=cutoff);
  if(!due)return 0;
  if(due.interval)due.due=Math.max(cutoff,__stasisNow())+due.interval;
  else globalThis.__stasisTimers=globalThis.__stasisTimers.filter(t=>t.id!==id);
  due.fn.apply(null,due.args);
  return 1;
}
// The host serializes this bounded record after guest jobs have drained.
// Use own data fields without a prototype, including the array, so page
// Object/Array.prototype.toJSON cannot forge or spoil timer admission.
const __stasisTimerSetPrototypeOf=Object.setPrototypeOf;
Object.defineProperty(globalThis,'__stasisTakeTimerTasks',{value:()=>{
  const {cutoff,other,ids}=__stasisTimerBatch(true);
  __stasisTimerSetPrototypeOf(ids,null);
  return {__proto__:null,cutoff,other,ids};
}});
Object.defineProperty(globalThis,'__stasisRunTimerTask',{value:__stasisTimerTask});
globalThis.__stasisRunTimers=function(turn){
  // Main hosts have already delivered their admitted tasks individually;
  // the normal wrapper chain still pumps workers, frames and channels.
  if(turn?.skipTimers===true)return 0;
  // Native frame/legacy fallback retains a bounded due-task batch.
  const {cutoff,ids}=__stasisTimerBatch(false);
  let fired=0;
  for(const id of ids)fired+=__stasisTimerTask(id,cutoff);
  return fired;
};
if (typeof globalThis.queueMicrotask !== 'function') {
  // Scheduling is a host primitive; replacing the public Promise
  // constructor (e.g. core-js) must not recursively call its own queue.
  // Also pin the anchor's species, since native then consults the
  // promise's constructor even when the then function was captured.
  const NativePromise=globalThis.Promise;
  const anchor=NativePromise.resolve(), then=NativePromise.prototype.then, apply=Reflect.apply;
  Object.defineProperty(anchor,'constructor',{value:Object.freeze({[Symbol.species]:NativePromise})});
  globalThis.queueMicrotask = function (fn) {
    if(typeof fn!=='function')throw new TypeError('queueMicrotask callback must be a function');
    apply(then,anchor,[()=>fn()]);
  };
}
globalThis.requestAnimationFrame = function (fn) {
  if(typeof fn!=='function')throw new TypeError('Animation frame callback must be a function');
  // The time origin/monotonic clock belongs to this realm, not the host
  // epoch. Pin the internal timing primitive rather than a replaceable
  // public Performance.prototype.now method.
  const relativeNow=globalThis.__stasisAnimationTimestamp;
  if(typeof relativeNow!=='function')throw new Error('Animation frame timing unavailable');
  return __stasisSchedule(function () {
    if(__stasisFrameTimestamp===null)__stasisFrameTimestamp=relativeNow();
    fn(__stasisFrameTimestamp);
  },16,false,[]);
};
globalThis.cancelAnimationFrame = globalThis.clearTimeout;
// Realm-owned developer diagnostics. Console presentation is host-defined;
// this bounded primitive-only ring survives a guest checkpoint but never
// retains application objects or mutates another realm/host's logs.
function __stasisInstallConsoleRealm(){
  if(typeof globalThis.console!=='undefined')return;
  const maxRecords=128,maxLength=4096,maxArgs=32;
  const records=[],primitiveString=String,cut=Function.call.bind(String.prototype.slice);
  let cleared=0,dropped=0;
  const text=value=>value===null?'null':typeof value==='object'?'[Object]':typeof value==='function'?'[Function]':cut(primitiveString(value),0,maxLength);
  function write(level,args){
    if(!args.length)return;
    let message='',i=0;
    const append=value=>{message+=cut(value,0,maxLength-message.length);};
    // Bounded primitive formatting, without invoking application object
    // coercion/getters. Object inspection is deliberately unavailable.
    if(typeof args[0]==='string'&&args.length>1){
      i=1;const format=cut(args[0],0,maxLength);
      for(let j=0;j<format.length&&message.length<maxLength;j++){
        const token=format[j+1];
        if(format[j]==='%'&&token==='%'){append('%');j++;continue;}
        if(format[j]==='%'&&token&&'sdifoOc'.includes(token)&&i<args.length&&i<maxArgs){
          const a=args[i++];j++;
          if(token==='c')continue;
          if('dif'.includes(token)){
            const s=text(a);let n;
            try{n=typeof a==='object'||typeof a==='function'||typeof a==='symbol'?NaN:token==='f'?parseFloat(s):parseInt(s,10);}catch{n=NaN;}
            append(primitiveString(n));
          }else append(text(a));
          continue;
        }
        append(format[j]);
      }
    }
    for(;i<args.length&&i<maxArgs&&message.length<maxLength;i++){
      if(i&&message.length)append(' ');
      append(text(args[i]));
    }
    if(args.length>maxArgs&&message.length<maxLength)append(' [more arguments]');
    if(records.length===maxRecords){records.shift();dropped=Math.min(Number.MAX_SAFE_INTEGER,dropped+1);}
    records.push({level,message});
  }
  const consoleObject={
    log(...args){write('log',args);},info(...args){write('info',args);},warn(...args){write('warn',args);},
    error(...args){write('error',args);},debug(...args){write('debug',args);},
    assert(condition,...args){
      if(condition)return;
      if(typeof args[0]==='string')args[0]='Assertion failed: '+cut(args[0],0,maxLength-18);
      else args.unshift('Assertion failed:');
      write('error',args);
    },
    clear(){
      records.length=0;dropped=0;cleared=Math.min(Number.MAX_SAFE_INTEGER,cleared+1);
    }
  };
  Object.defineProperty(consoleObject,Symbol.toStringTag,{value:'console',configurable:true});
  Object.defineProperty(globalThis,'console',{value:consoleObject,writable:true,configurable:true});
  Object.defineProperty(globalThis,'__stasisReadConsoleLog',{value:()=>({records:records.map(x=>({...x})),cleared,dropped})});
}
__stasisInstallConsoleRealm();

// ---- Small platform basics real bundles expect ----
function __stasisInstallBase64() {
  const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',limit=8*1024*1024;
  const malformed=()=>new DOMException('Invalid base64 input','InvalidCharacterError');
  const tooLarge=()=>new DOMException('Base64 input exceeds limit','QuotaExceededError');
  globalThis.btoa=function(s){
    if(arguments.length===0)throw new TypeError('btoa requires input');
    const str=String(s);if(str.length>limit)throw tooLarge();
    let out='',parts=[];
    for(let i=0;i<str.length;i+=3){
      const a=str.charCodeAt(i),b=i+1<str.length?str.charCodeAt(i+1):0,c=i+2<str.length?str.charCodeAt(i+2):0;
      if(a>255||b>255||c>255)throw malformed();
      out+=chars[a>>2]+chars[((a&3)<<4)|(b>>4)]+(i+1<str.length?chars[((b&15)<<2)|(c>>6)]:'=')+(i+2<str.length?chars[c&63]:'=');
      if(out.length>=8192){parts.push(out);out='';}
    }parts.push(out);return parts.join('');
  };
  globalThis.atob=function(s){
    if(arguments.length===0)throw new TypeError('atob requires input');
    const str=String(s);if(str.length>limit*2)throw tooLarge();
    let clean=str.replace(/[\t\n\f\r ]/g,'');
    if(clean.length%4===0)clean=clean.replace(/={1,2}$/,'');
    if(clean.length%4===1||/[^A-Za-z0-9+/]/.test(clean))throw malformed();
    if(Math.floor(clean.length*3/4)>limit)throw tooLarge();
    let out='',parts=[];
    for(let i=0;i<clean.length;i+=4){
      const a=chars.indexOf(clean[i]),b=chars.indexOf(clean[i+1]),c=chars.indexOf(clean[i+2]),d=chars.indexOf(clean[i+3]);
      out+=String.fromCharCode((a<<2)|(b>>4));
      if(c>=0)out+=String.fromCharCode(((b&15)<<4)|(c>>2));
      if(d>=0)out+=String.fromCharCode(((c&3)<<6)|d);
      if(out.length>=8192){parts.push(out);out='';}
    }parts.push(out);return parts.join('');
  };
}
__stasisInstallBase64();
class StasisURLSearchParams {
  constructor(init) {
    this._pairs = [];
    if (typeof init === 'string') {
      const q = init.replace(/^\?/, '');
      if (q) for (const part of q.split('&')) {
        const eq = part.indexOf('=');
        const k = eq < 0 ? part : part.slice(0, eq);
        const v = eq < 0 ? '' : part.slice(eq + 1);
        this._pairs.push([decodeURIComponent(k.replace(/\+/g, ' ')), decodeURIComponent(v.replace(/\+/g, ' '))]);
      }
    } else if (init && typeof init === 'object') {
      for (const k of Object.keys(init)) this._pairs.push([k, String(init[k])]);
    }
  }
  get(name) { const p = this._pairs.find(x => x[0] === name); return p ? p[1] : null; }
  getAll(name) { return this._pairs.filter(x => x[0] === name).map(x => x[1]); }
  has(name) { return this._pairs.some(x => x[0] === name); }
  set(name, value) { this.delete(name); this._pairs.push([String(name), String(value)]); }
  append(name, value) { this._pairs.push([String(name), String(value)]); }
  delete(name) { this._pairs = this._pairs.filter(x => x[0] !== name); }
  toString() { return this._pairs.map(p => encodeURIComponent(p[0]) + '=' + encodeURIComponent(p[1])).join('&'); }
  entries() { return this._pairs.slice()[Symbol.iterator](); }
  keys() { return this._pairs.map(p => p[0])[Symbol.iterator](); }
  values() { return this._pairs.map(p => p[1])[Symbol.iterator](); }
  [Symbol.iterator]() { return this.entries(); }
  forEach(fn) { for (const p of this._pairs) fn(p[1], p[0], this); }
}
class StasisURL {
  constructor(url, base) {
    let href = String(url);
    if (base && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) {
      const b = new StasisURL(base);
      if (href.startsWith('//')) href = b.protocol + href;
      else if (href.startsWith('/')) href = b.origin + href;
      else if (href.startsWith('?')) href = b.origin + b.pathname + href;
      else if (href.startsWith('#')) href = b.origin + b.pathname + b.search + href;
      else if (href === '') href = b.origin + b.pathname + b.search;
      else href = b.origin + b.pathname.replace(/[^/]*$/, '') + href;
    }
    const m = href.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)(\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/);
    if (!m) throw new TypeError('Invalid URL: ' + href);
    this.protocol = m[1].toLowerCase();
    this.host = m[3] || '';
    const colon = this.host.lastIndexOf(':');
    this.hostname = colon > 0 ? this.host.slice(0, colon) : this.host;
    this.port = colon > 0 ? this.host.slice(colon + 1) : '';
    this.pathname = m[4] || (this.host ? '/' : '');
    if (this.host) {
      const parts = this.pathname.split('/'), path = [];
      for (let i = 0; i < parts.length; i++) {
        const dots = parts[i].replace(/%2e/ig, '.');
        if (dots === '.') { if (i === parts.length - 1) path.push(''); }
        else if (dots === '..') { if (path.length > 1) path.pop(); if (i === parts.length - 1) path.push(''); }
        else path.push(parts[i]);
      }
      this.pathname = path.join('/') || '/';
    }
    this.search = m[5] || '';
    this.hash = m[6] || '';
    this.origin = this.host ? this.protocol + '//' + this.host : 'null';
    if (this.protocol === 'blob:') { try { const inner = new StasisURL(this.pathname); if (inner.protocol === 'http:' || inner.protocol === 'https:') this.origin = inner.origin; } catch (_) {} }
    this.searchParams = new StasisURLSearchParams(this.search);
  }
  get href() {
    const q = this.searchParams.toString();
    return this.protocol + (this.host ? '//' + this.host : '') + this.pathname + (q ? '?' + q : '') + this.hash;
  }
  set href(v) { const u = new StasisURL(v); Object.assign(this, u); }
  toString() { return this.href; }
}
globalThis.URL = StasisURL;
globalThis.URLSearchParams = StasisURLSearchParams;
globalThis.navigator = { userAgent: 'StasisEngine/0.3 (QuickJS; guest DOM)', language: 'en', languages: ['en'], platform: 'stasis', onLine: true };
globalThis.location = { href: 'about:blank', protocol: 'about:', host: '', hostname: '', pathname: 'blank', search: '', origin: 'null',
  assign: function (v) { __stasisNavigateFragment(v); }, replace: function (v) { __stasisNavigateFragment(v,true); }, reload: function () {}, toString: function () { return this.href; } };
function __stasisNavigateFragment(value, replace=false, hashSetter=false) {
  const oldURL = location.href, base=oldURL.split('#')[0];
  const text=String(value);
  let fragment;
  if(hashSetter) fragment=text===''?'':text.startsWith('#')?text:'#'+text;
  else if(text.startsWith('#')) fragment=text;
  else {
    let next,current;try{next=new URL(text,oldURL);current=new URL(oldURL);}catch(_){return;}
    // Only fragment navigation is implemented. Full navigation remains host-owned.
    if(next.protocol!==current.protocol||next.host!==current.host||next.pathname!==current.pathname||next.search!==current.search)return;
    fragment=next.hash||(text.includes('#')?'#':'');
  }
  fragment=fragment.replace(/[\x00-\x20"<>\x60\x7f-\u{10ffff}]/gu,c=>{try{return encodeURIComponent(c)}catch(_){return '%EF%BF%BD'}});
  const newURL=base+fragment;
  if(newURL===oldURL)return;
  location.href=newURL;
  if(!replace)history.length++;
  setTimeout(()=>globalThis.dispatchEvent(new StasisHashChangeEvent('hashchange',{oldURL,newURL})),0);
}
Object.defineProperty(location,'hash',{enumerable:true,configurable:true,get(){const i=this.href.indexOf('#');return i<0||i===this.href.length-1?'':this.href.slice(i);},set(value){__stasisNavigateFragment(value,false,true);}});
globalThis.history = { length: 1, state: null,
  pushState: function (state, title, url) { __stasisUpdateHistoryURL(url); this.state = state; this.length++; },
  replaceState: function (state, title, url) { __stasisUpdateHistoryURL(url); this.state = state; },
  back: function () {}, forward: function () {}, go: function () {} };
function __stasisUpdateHistoryURL(value) {
  if (value === null || value === undefined) return;
  const u = new URL(value, location.href);
  if (u.origin !== location.origin) throw new DOMException('History URL must be same origin', 'SecurityError');
  // Only same-document history; the host remains authoritative for network scope.
  Object.assign(location, {href:u.href, origin:u.origin, protocol:u.protocol, host:u.host,
    hostname:u.hostname, port:u.port, pathname:u.pathname, search:u.search});
}
globalThis.matchMedia = function (query) {
  return { matches: false, media: String(query), addEventListener: function () {}, removeEventListener: function () {}, addListener: function () {}, removeListener: function () {} };
};

// ---- Entities ----
const NAMED_ENTITIES = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ', copy:'©', reg:'®', trade:'™',
  hellip:'…', mdash:'—', ndash:'–', lsquo:'‘', rsquo:'’', ldquo:'“', rdquo:'”', laquo:'«', raquo:'»',
  deg:'°', plusmn:'±', times:'×', divide:'÷', frac12:'½', frac14:'¼', frac34:'¾', sup1:'¹', sup2:'²', sup3:'³',
  micro:'µ', para:'¶', middot:'·', bull:'•', dagger:'†', permil:'‰', euro:'€', pound:'£', yen:'¥', cent:'¢',
  curren:'¤', brvbar:'¦', sect:'§', uml:'¨', ordf:'ª', ordm:'º', iexcl:'¡', iquest:'¿', szlig:'ß',
  agrave:'à', aacute:'á', acirc:'â', atilde:'ã', auml:'ä', aring:'å', aelig:'æ', ccedil:'ç', egrave:'è',
  eacute:'é', ecirc:'ê', euml:'ë', igrave:'ì', iacute:'í', icirc:'î', iuml:'ï', ntilde:'ñ', ograve:'ò',
  oacute:'ó', ocirc:'ô', otilde:'õ', ouml:'ö', oslash:'ø', ugrave:'ù', uacute:'ú', ucirc:'û', uuml:'ü',
  yacute:'ý', yuml:'ÿ', Agrave:'À', Aacute:'Á', Acirc:'Â', Atilde:'Ã', Auml:'Ä', Aring:'Å', AElig:'Æ',
  Ccedil:'Ç', Egrave:'È', Eacute:'É', Ecirc:'Ê', Euml:'Ë', Ntilde:'Ñ', Ouml:'Ö', Uuml:'Ü',
  alpha:'α', beta:'β', gamma:'γ', delta:'δ', epsilon:'ε', lambda:'λ', mu:'μ', pi:'π', sigma:'σ', omega:'ω',
  Alpha:'Α', Beta:'Β', Gamma:'Γ', Delta:'Δ', Lambda:'Λ', Pi:'Π', Sigma:'Σ', Omega:'Ω',
  infin:'∞', ne:'≠', le:'≤', ge:'≥', minus:'−', lowast:'∗', radic:'√', prop:'∝', part:'∂', int:'∫',
  asymp:'≈', equiv:'≡', sum:'∑', prod:'∏',larr:'←', uarr:'↑', rarr:'→', darr:'↓', harr:'↔',
  spades:'♠', clubs:'♣', hearts:'♥', diams:'♦', check:'✓', cross:'✗', star:'★' };
function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, function (whole, body) {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!isFinite(code) || code <= 0) return whole;
      try { return String.fromCodePoint(code); } catch (e) { return whole; }
    }
    return body in NAMED_ENTITIES ? NAMED_ENTITIES[body] : whole;
  });
}
function escapeText(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escapeAttr(s) { return escapeText(s).replace(/"/g, '&quot;'); }

// ---- Events ----
const __stasisExceptionCodes = {IndexSizeError:1, HierarchyRequestError:3, WrongDocumentError:4, InvalidCharacterError:5,
  NoModificationAllowedError:7, NotFoundError:8, NotSupportedError:9, InUseAttributeError:10,
  InvalidStateError:11, SyntaxError:12, InvalidModificationError:13, NamespaceError:14,
  InvalidAccessError:15, TypeMismatchError:17, SecurityError:18, NetworkError:19, AbortError:20,
  URLMismatchError:21, QuotaExceededError:22, TimeoutError:23, InvalidNodeTypeError:24, DataCloneError:25};
class StasisDOMException extends Error {
  constructor(message = '', name = 'Error') { super(String(message)); this.name = String(name); }
  get code() { return __stasisExceptionCodes[this.name] || 0; }
}
globalThis.DOMException = StasisDOMException;
class StasisEventTarget {
  constructor() { this._listeners = {}; }
  addEventListener(type, fn, options) { addListenerImpl(this, type, fn, options); }
  removeEventListener(type, fn, options) { removeListenerImpl(this, type, fn, options); }
  dispatchEvent(event) { return dispatchEventImpl(this, event); }
}
class StasisEvent {
  constructor(type, options) {
    if(arguments.length===0)throw new TypeError('Event requires a type');
    options = options || {};
    this.type = `${type}`;
    this.bubbles = !!options.bubbles;
    this.cancelable = !!options.cancelable;
    this.composed = !!options.composed;
    this.defaultPrevented = false;
    this.target = null;
    this.currentTarget = null;
    this.eventPhase = 0;
    this.timeStamp = __stasisNow();
    this._stop = false;
    this._stopImmediate = false;
    this._path = [];
    this.isTrusted = false;
  }
  initEvent(type, bubbles = false, cancelable = false) {
    if (this.eventPhase) return;
    this.type=String(type); this.bubbles=!!bubbles; this.cancelable=!!cancelable; this.defaultPrevented=false;
  }
  get srcElement(){return this.target;}
  get returnValue(){return !this.defaultPrevented;}
  set returnValue(value){if(!value)this.preventDefault();}
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
  stopImmediatePropagation() { this._stop = true; this._stopImmediate = true; }
  composedPath() { return this._path.slice(); }
}
StasisEvent.NONE = 0; StasisEvent.CAPTURING_PHASE = 1; StasisEvent.AT_TARGET = 2; StasisEvent.BUBBLING_PHASE = 3;
class StasisHashChangeEvent extends StasisEvent {
  constructor(type,options={}){super(type,options);this.oldURL=String(options.oldURL??'');this.newURL=String(options.newURL??'');}
}
class StasisCustomEvent extends StasisEvent {
  constructor(type, options) { super(type, options); this.detail = options && 'detail' in options ? options.detail : null; }
}
class StasisUIEvent extends StasisEvent {
  constructor(type, options = {}) {
    super(type, options); this.view = options.view || null; this.detail = Number(options.detail) || 0;
  }
}
// WebIDL keyboard attributes are available on the prototype (not only
// on a constructed event). Realm-local branded state remains snapshotable.
const __stasisKeyboardState=new WeakMap();
class StasisKeyboardEvent extends StasisUIEvent {
  constructor(type, options = {}) {
    super(type, options);
    const keyCode=Number(options.keyCode)||0,charCode=Number(options.charCode)||0;
    __stasisKeyboardState.set(this,{
      key:String(options.key||''),code:String(options.code||''),location:Number(options.location)||0,
      repeat:!!options.repeat,isComposing:!!options.isComposing,altKey:!!options.altKey,ctrlKey:!!options.ctrlKey,
      metaKey:!!options.metaKey,shiftKey:!!options.shiftKey,keyCode,charCode,
      which:Number(options.which)||(this.type==='keypress'?charCode:keyCode)
    });
  }
  getModifierState(key) { return __stasisModifierState(this,key); }
}
for(const k of ['key','code','location','repeat','isComposing','altKey','ctrlKey','metaKey','shiftKey','keyCode','charCode','which']){
  Object.defineProperty(StasisKeyboardEvent.prototype,k,{configurable:true,enumerable:true,get(){
    const s=__stasisKeyboardState.get(this);
    if(!s)throw new TypeError('Illegal invocation');
    return s[k];
  }});
}
function __stasisModifierState(event,key) { return !!event[{Alt:'altKey',Control:'ctrlKey',Meta:'metaKey',Shift:'shiftKey'}[key]]; }
class StasisMouseEvent extends StasisUIEvent {
  constructor(type, options = {}) {
    super(type,options);
    for (const key of ['screenX','screenY','clientX','clientY','button','buttons']) this[key]=Number(options[key])||0;
    this.altKey=!!options.altKey; this.ctrlKey=!!options.ctrlKey; this.metaKey=!!options.metaKey; this.shiftKey=!!options.shiftKey;
    this.relatedTarget=options.relatedTarget||null;
  }
  get x() { return this.clientX; } get y() { return this.clientY; }
  get pageX() { return this.clientX+(globalThis.scrollX||0); } get pageY() { return this.clientY+(globalThis.scrollY||0); }
  getModifierState(key) { return __stasisModifierState(this,key); }
}
class StasisFocusEvent extends StasisUIEvent { constructor(type, options={}) { super(type,options); this.relatedTarget=options.relatedTarget||null; } }
class StasisInputEvent extends StasisUIEvent {
  constructor(type, options={}) { super(type,options); this.data=options.data==null?null:String(options.data); this.inputType=String(options.inputType||''); this.isComposing=!!options.isComposing; }
}
function normalizeListenerOptions(options) {
  if (typeof options === 'boolean') return { capture: options, once: false, passive: false };
  options = options || {};
  return { capture: !!options.capture, once: !!options.once, passive: !!options.passive };
}
function rootOf(node) {
  let n = node;
  while (n && n.parentNode) n = n.parentNode;
  return n;
}
function retargetTarget(originalTarget, currentTarget) {
  let target = originalTarget;
  let root = rootOf(target);
  while (root && root.nodeType === 11 && root.host) {
    // If currentTarget lives inside this shadow tree, no retargeting.
    let n = currentTarget;
    let inside = false;
    while (n) { if (n === root) { inside = true; break; } n = n.parentNode; }
    if (inside) break;
    target = root.host;
    root = rootOf(target);
  }
  return target;
}
function dispatchEventImpl(targetNode, event) {
  if (typeof event === 'string') event = new StasisEvent(event, { bubbles: true, cancelable: true, composed: true });
  if (!event || !event.type) throw new TypeError('dispatchEvent requires an event with a type');
  const originalTarget = targetNode;
  const path = [];
  let node = targetNode;
  while (node) {
    path.push(node);
    if (node.parentNode) node = node.parentNode;
    else if (node.nodeType === 11 && node.host && event.composed) node = node.host;
    else if (node.nodeType === 9 && node === globalThis.document) node = globalThis;
    else node = null;
  }
  event._path = path;
  event._stop = false;
  event._stopImmediate = false;
  const invoke = function (current, phase) {
    event.currentTarget = current;
    event.eventPhase = phase;
    event.target = retargetTarget(originalTarget, current === globalThis ? null : current);
    const list = ((current._listeners || {})[event.type] || []).slice();
    for (const entry of list) {
      if (event._stopImmediate) break;
      if (phase === 1 && !entry.capture) continue;
      if (phase === 3 && entry.capture) continue;
      if (entry.once) removeListenerImpl(current, event.type, entry.fn, entry.capture);
      const result=typeof entry.fn==='function'?entry.fn.call(current,event):entry.fn.handleEvent?.call(entry.fn,event);
      if(result===false&&entry.handler)event.preventDefault();
    }
  };
  // Capture: outermost down to but excluding target.
  for (let i = path.length - 1; i >= 1 && !event._stop; i--) invoke(path[i], 1);
  if (!event._stop) invoke(path[0], 2);
  if (event.bubbles && !event._stop) {
    for (let i = 1; i < path.length && !event._stop; i++) invoke(path[i], 3);
  }
  event.currentTarget = null;
  event.eventPhase = 0;
  event.target = originalTarget;
  return !event.defaultPrevented;
}
function addListenerImpl(node, type, fn, options) {
  if (typeof fn !== 'function' && (fn===null || typeof fn!=='object')) return;
  const opts = normalizeListenerOptions(options);
  node._listeners = node._listeners || {};
  const list = node._listeners[type] = node._listeners[type] || [];
  if (!list.some(e => !e.handler && e.fn === fn && e.capture === opts.capture)) {
    list.push({ fn, capture: opts.capture, once: opts.once, passive: opts.passive });
  }
}
function removeListenerImpl(node, type, fn, options) {
  const opts = normalizeListenerOptions(options);
  const list = (node._listeners || {})[type] || [];
  const i = list.findIndex(e => !e.handler && e.fn === fn && e.capture === opts.capture);
  if (i >= 0) list.splice(i, 1);
}

// Event handler IDL properties (onclick and friends). Frameworks such as
// Preact probe 'onclick' in element to decide whether a prop is a standard
// DOM event, so these must exist on the prototype before any assignment.
// Setting a handler registers it as a listener at that position, replacing
// keeps position, setting null or a non-function removes it. Handler
// functions are guest heap objects and survive snapshot/restore.
const __stasisHandlerEvents = ["click", "dblclick", "mousedown", "mouseup", "mouseover", "mouseout", "mouseenter", "mouseleave", "mousemove", "contextmenu", "wheel", "input", "change", "submit", "reset", "focus", "blur", "focusin", "focusout", "keydown", "keyup", "keypress", "touchstart", "touchend", "touchmove", "pointerdown", "pointerup", "pointermove", "pointerover", "pointerout", "drag", "dragstart", "dragend", "dragover", "dragenter", "dragleave", "drop", "scroll", "resize", "load", "unload", "error", "abort", "select", "invalid", "toggle", "beforeinput", "compositionstart", "compositionupdate", "compositionend", "animationstart", "animationend", "animationiteration", "transitionend", "copy", "cut", "paste", "hashchange"];
function setHandlerImpl(node, type, fn) {
  node._onHandlers = node._onHandlers || {};
  node._listeners = node._listeners || {};
  const list = node._listeners[type] = node._listeners[type] || [];
  const idx = list.findIndex(e => e.handler);
  if (typeof fn !== 'function') {
    if (idx >= 0) list.splice(idx, 1);
    node._onHandlers[type] = null;
    return;
  }
  const entry = { fn, capture: false, once: false, passive: false, handler: true };
  if (idx >= 0) list[idx] = entry; else list.push(entry);
  node._onHandlers[type] = fn;
}
function defineHandlerProperties(proto) {
  for (const type of __stasisHandlerEvents) {
    Object.defineProperty(proto, 'on' + type, {
      configurable: true,
      enumerable: true,
      get: function () { return (this._onHandlers && this._onHandlers[type]) || null; },
      set: function (fn) { setHandlerImpl(this, type, fn); },
    });
  }
}
globalThis._listeners = {};
globalThis.addEventListener = function (type, fn, options) { addListenerImpl(globalThis, type, fn, options); };
globalThis.removeEventListener = function (type, fn, options) { removeListenerImpl(globalThis, type, fn, options); };
globalThis.dispatchEvent = function (event) { return dispatchEventImpl(globalThis, event); };
// ---- Mutation observation ----
const __stasisObservers = [];
// A document's effective <base href> candidate is independent of layout.
// Cache it across URL reflections; any structural DOM mutation or relevant
// base href mutation invalidates the owning document's candidate. Invalidate
// even during suppressed parser/transfer mutations.
const __stasisBaseCandidates=new WeakMap();
// Shared realm-local bounded cache, stricter than a per-document cap: no
// collection query can retain an unbounded number of node references.
// Every DOM structure/attribute mutation clears it before observers or
// custom reactions can read a live collection, even during parser transfer.
const __stasisLiveQueryCache=new Map();
const __stasisLiveQueryMaxEntries=64,__stasisLiveQueryMaxNodes=32768;
let __stasisLiveQueryNodes=0;
function __stasisInvalidateLiveQueries(){
  if(__stasisLiveQueryCache.size){__stasisLiveQueryCache.clear();__stasisLiveQueryNodes=0;}
}
function __stasisCachedLiveQuery(collect){
  const key={};
  return ()=>{
    const hit=__stasisLiveQueryCache.get(key);
    if(hit!==undefined){
      // Keep total cache references bounded; a read only updates LRU order.
      __stasisLiveQueryCache.delete(key);__stasisLiveQueryCache.set(key,hit);
      return hit;
    }
    const nodes=collect();
    if(nodes.length>__stasisLiveQueryMaxNodes)return nodes;
    while(__stasisLiveQueryCache.size>=__stasisLiveQueryMaxEntries||
          __stasisLiveQueryNodes+nodes.length>__stasisLiveQueryMaxNodes){
      const oldest=__stasisLiveQueryCache.keys().next().value;
      __stasisLiveQueryNodes-=__stasisLiveQueryCache.get(oldest).length;
      __stasisLiveQueryCache.delete(oldest);
    }
    __stasisLiveQueryCache.set(key,nodes);__stasisLiveQueryNodes+=nodes.length;
    return nodes;
  };
}
const __stasisClassLists=new WeakMap();
// Class membership queries are native DOM data operations, not calls to
// application-overridable DOMTokenList getters or methods. CSS class
// separators are ASCII whitespace, not all Unicode whitespace.
function __stasisClassAttribute(el){
  if(el._attributeRecords)return el._attributeRecords.find(a=>a.namespaceURI===null&&a.localName==='class')?.value||'';
  return el._attrs?.class||'';
}
function __stasisClassTokens(el){
  const value=__stasisClassAttribute(el);
  return value?value.split(/[\t\n\f\r ]+/).filter(Boolean):[];
}
function __stasisAsciiLower(s){return s.replace(/[A-Z]/g,c=>c.toLowerCase());}
function __stasisHasClasses(el,classes,quirks=false){
  const raw=__stasisClassAttribute(el);if(!raw)return false;
  const tokens=(quirks?__stasisAsciiLower(raw):raw).split(/[\t\n\f\r ]+/);
  for(let i=0;i<classes.length;i++)if(!tokens.includes(classes[i]))return false;
  return true;
}
function __stasisInvalidateDocumentBase(record){
  const target=record.target;
  if(record.type!=='childList'&&!(record.type==='attributes'&&!record.attributeNamespace&&target.localName==='base'&&record.attributeName==='href'))return;
  const doc=target.nodeType===9?target:target.ownerDocument;
  if(doc&&__stasisBaseCandidates.has(doc))__stasisBaseCandidates.delete(doc);
}
let __stasisSuppressMutations = 0;
globalThis.__stasisLayoutDirty = false;
// Only changes to the serialized active document can affect native
// layout. Template contents have a separate owner edge: they are inert
// in the live DOM but are carried in Stasis's structured transfer.
function __stasisInLayoutTree(node) {
  for (let n=node;n;n=n.parentNode || (n.nodeType===11 && (n.host || n._templateHost))) {
    if (n===globalThis.document) return true;
  }
  return false;
}
function queueMutation(record) {
  if(record.type==='childList'||record.type==='attributes')__stasisInvalidateLiveQueries();
  __stasisInvalidateDocumentBase(record);
  if (__stasisSuppressMutations > 0) return;
  const unchanged = record.type === 'attributes' &&
    record.target.getAttributeNS(record.attributeNamespace??null,record.attributeName) === record.oldValue;
  if (!unchanged && __stasisInLayoutTree(record.target)) __stasisInvalidateLayout();
  if(!record.attributeNamespace&&(!unchanged||record.type==='attributes'&&record.target.tagName==='IFRAME'&&record.attributeName==='src'&&!record.target.hasAttributeNS(null,'srcdoc')) && typeof globalThis.__stasisFrameMutation==="function") globalThis.__stasisFrameMutation(record);
  // Same-value attribute assignments still produce MutationRecords;
  // layout invalidation is independent of the observation contract.
  for (const observer of __stasisObservers.slice()) {
    for (const entry of observer._targets) {
      const opts = entry.options;
      let relevant = false;
      if (record.type === 'childList' && opts.childList) relevant = true;
      if (record.type === 'attributes' && opts.attributes) {
        relevant = !opts.attributeFilter || !record.attributeNamespace&&opts.attributeFilter.includes(record.attributeName);
      }
      if (record.type === 'characterData' && opts.characterData) relevant = true;
      if (!relevant) continue;
      if (record.target !== entry.target) {
        if (!opts.subtree) continue;
        let n = record.target.parentNode;
        let inside = false;
        while (n) { if (n === entry.target) { inside = true; break; } n = n.parentNode; }
        if (!inside) continue;
      }
      const copy = Object.assign({}, record);
      if (record.type === 'attributes' && !opts.attributeOldValue) copy.oldValue = null;
      if (record.type === 'characterData' && !opts.characterDataOldValue) copy.oldValue = null;
      observer._queue.push(copy);
      if (!observer._scheduled) {
        observer._scheduled = true;
        queueMicrotask(function () {
          observer._scheduled = false;
          const records = observer._queue;
          observer._queue = [];
          if (records.length) observer._callback(records, observer);
        });
      }
      break;
    }
  }
}
class StasisMutationObserver {
  constructor(callback) { this._callback = callback; this._targets = []; this._queue = []; this._scheduled = false; }
  observe(target, options) {
    if (!(target instanceof StasisNode)) throw new TypeError('MutationObserver target must be a Node');
    const input = options || {};
    const hasFilter = input.attributeFilter !== undefined;
    const hasAttributeOldValue = input.attributeOldValue !== undefined;
    const hasCharacterOldValue = input.characterDataOldValue !== undefined;
    options = {
      childList:!!input.childList,subtree:!!input.subtree,
      attributes:input.attributes===undefined ? hasFilter||hasAttributeOldValue : !!input.attributes,
      characterData:input.characterData===undefined ? hasCharacterOldValue : !!input.characterData,
      attributeOldValue:!!input.attributeOldValue,characterDataOldValue:!!input.characterDataOldValue
    };
    if (hasFilter) {
      if (input.attributeFilter==null || typeof input.attributeFilter[Symbol.iterator]!=='function') throw new TypeError('attributeFilter must be iterable');
      options.attributeFilter=Array.from(input.attributeFilter,String);
    }
    if ((!options.attributes && (options.attributeOldValue||hasFilter)) ||
        (!options.characterData && options.characterDataOldValue) ||
        (!options.childList && !options.attributes && !options.characterData)) {
      throw new TypeError('Invalid MutationObserver options');
    }
    this._targets = this._targets.filter(t => t.target !== target);
    this._targets.push({ target, options });
    if (!__stasisObservers.includes(this)) __stasisObservers.push(this);
  }
  disconnect() {
    this._targets = [];
    this._queue = [];
    const i = __stasisObservers.indexOf(this);
    if (i >= 0) __stasisObservers.splice(i, 1);
  }
  takeRecords() { const r = this._queue; this._queue = []; return r; }
}

// ---- Nodes ----
const VOID_TAGS = { AREA:1, BASE:1, BR:1, COL:1, EMBED:1, FRAME:1, HR:1, IMG:1, INPUT:1, LINK:1, META:1, PARAM:1, SOURCE:1, TRACK:1, WBR:1 };
const RAW_TEXT_TAGS = { SCRIPT:1, STYLE:1 };
const RCDATA_TAGS = { TEXTAREA:1, TITLE:1 };
function isConnectedNode(node) {
  let n = node;
  while (n) {
    if (n.nodeType === 9) return true;
    if (n.parentNode) n = n.parentNode;
    else if (n.nodeType === 11 && n.host) n = n.host;
    else return false;
  }
  return false;
}
function fireConnected(node) {
  if (node.ownerDocument !== globalThis.document) return;
  // Custom-element candidates built in inert documents can only upgrade
  // after adoption into the active document.
  if(node.nodeType===1&&!node._isCustom&&!node._customElementFailed&&node.ownerDocument===globalThis.document){
    const ctor=__stasisCustomElements[node.localName];
    if(ctor){__stasisUpgradeElement(node,ctor);return;}
  }
  if (node.tagName==='SCRIPT') __stasisPrepareDynamicScript(node);
  if (node.tagName==='LINK') __stasisPrepareStylesheet(node);
  if (node.nodeType === 1 && node._isCustom && !node._connectedFired) {
    node._connectedFired = true;
    if (typeof node.connectedCallback === 'function') node.connectedCallback();
  }
  for (const child of node._childNodes.slice()) fireConnected(child);
  if (node._shadowRoot) for (const child of node._shadowRoot._childNodes.slice()) fireConnected(child);
}
function fireDisconnected(node) {
  if (node.nodeType === 1 && node._isCustom && node._connectedFired) {
    node._connectedFired = false;
    if (typeof node.disconnectedCallback === 'function') node.disconnectedCallback();
  }
  for (const child of node._childNodes.slice()) fireDisconnected(child);
  if (node._shadowRoot) for (const child of node._shadowRoot._childNodes.slice()) fireDisconnected(child);
}
// A public HTMLMetaElement.content string or a custom element's content
// property must never be interpreted as an internal template sub-tree.
function __stasisTemplateContent(node){
  return node?.localName==='template'&&node.namespaceURI==='http://www.w3.org/1999/xhtml'&&
    node.content instanceof StasisDocumentFragment&&node.content._templateHost===node ? node.content : null;
}
function setOwnerDocumentDeep(node, doc) {
  if (node.nodeType !== 9 && node.ownerDocument!==doc) {
    __stasisInvalidateLiveQueries();
    node.ownerDocument = doc;
    // Native geometry and style belong to the former layout tree, not
    // to a reused node under a different (possibly inert) document.
    if ('_geometry' in node) node._geometry=null;
    if ('_computedStyle' in node) node._computedStyle=null;
    if ('_columnRules' in node) node._columnRules=null;
    if ('_textFragments' in node) node._textFragments=null;
  }
  if(node._attributeNodes)for(const attr of node._attributeNodes.values())attr.ownerDocument=doc;
  if(node._attributeRecords)for(const record of node._attributeRecords)if(record.node)record.node.ownerDocument=doc;
  for (const child of node._childNodes) setOwnerDocumentDeep(child, doc);
  const template=__stasisTemplateContent(node);if(template)setOwnerDocumentDeep(template, doc);
  if (node._shadowRoot) setOwnerDocumentDeep(node._shadowRoot, doc);
}
class StasisNode extends StasisEventTarget {
  constructor(nodeType) {
    super();
    this.nodeType = nodeType;
    this.parentNode = null;
    this._childNodes = [];
    this._listeners = {};
    this.ownerDocument = null;
  }
  get nodeType() { return this._nodeType; }
  set nodeType(value) { this._nodeType=value; }
  get nodeName() { return this._nodeName; }
  set nodeName(value) { this._nodeName=value; }
  get ownerDocument() { return this._ownerDocument; }
  set ownerDocument(value) { this._ownerDocument=value; }
  get parentNode() { return this._parentNode; }
  set parentNode(value) { this._parentNode=value; }
  get childNodes() { return __stasisSameCollection(this,"childNodes",NodeList,()=>this._childNodes); }
  get baseURI() { const doc=this.nodeType===9?this:this.ownerDocument; return doc?__stasisDocumentBase(doc):location.href; }
  get nodeValue() { return null; }
  set nodeValue(value) {}
  get firstChild() { return this._childNodes[0] || null; }
  get lastChild() { return this._childNodes[this._childNodes.length - 1] || null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode._childNodes.indexOf(this);
    return this.parentNode._childNodes[i + 1] || null;
  }
  get previousSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode._childNodes.indexOf(this);
    return this.parentNode._childNodes[i - 1] || null;
  }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  get children() { return __stasisSameCollection(this,"children",HTMLCollection,()=>this._childNodes.filter(c=>c.nodeType===1)); }
  get childElementCount() { return this._childNodes.filter(c=>c.nodeType===1).length; }
  get firstElementChild() { return this._childNodes.find(c=>c.nodeType===1)||null; }
  get lastElementChild() { for(let i=this._childNodes.length-1;i>=0;i--)if(this._childNodes[i].nodeType===1)return this._childNodes[i];return null; }
  get nextElementSibling() {
    let n = this.nextSibling;
    while (n && n.nodeType !== 1) n = n.nextSibling;
    return n;
  }
  get previousElementSibling() {
    let n = this.previousSibling;
    while (n && n.nodeType !== 1) n = n.previousSibling;
    return n;
  }
  get isConnected() { return isConnectedNode(this); }
  getRootNode() { return rootOf(this); }
  hasChildNodes() { return this._childNodes.length > 0; }
  isSameNode(other) { return this===other; }
  isEqualNode(other) {
    if (!other || this.nodeType!==other.nodeType || this.nodeName!==other.nodeName) return false;
    if (this.nodeType===1) {
      if (this.namespaceURI!==other.namespaceURI || this.localName!==other.localName) return false;
      if(this.attributes.length!==other.attributes.length)return false;
      if(this._attributeRecords||other._attributeRecords){
        for(const a of this.attributes){const b=other.getAttributeNodeNS(a.namespaceURI,a.localName);if(!b||a.value!==b.value)return false;}
      }else {
        const keys=Object.keys(this._attrs||{});
        if(keys.some(k=>this._attrs[k]!==other._attrs[k]))return false;
      }
    } else if (this.nodeValue!==other.nodeValue || this.data!==other.data) return false;
    const a=__stasisTemplateContent(this)?._childNodes||this._childNodes;
    const b=__stasisTemplateContent(other)?._childNodes||other._childNodes;
    return a.length===b.length && a.every((c,i)=>c.isEqualNode(b[i]));
  }
  contains(other) {
    let n = other;
    while (n) { if (n === this) return true; n = n.parentNode; }
    return false;
  }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, ref) {
    if(!(child instanceof StasisNode))throw new TypeError('insertBefore requires a Node');
    if(child.nodeType===2||child.nodeType===9||child.nodeType===10&&this.nodeType!==9)throw new DOMException('Invalid hierarchy','HierarchyRequestError');
    if (child === this || child.contains(this)) throw new Error('HierarchyRequestError: cannot insert a node into itself or a descendant');
    if (child.nodeType === 11 && !child.host) {
      // DocumentFragment insertion moves its children.
      const moved = child._childNodes.slice();
      for (const c of moved) this.insertBefore(c, ref);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    const i = ref ? this._childNodes.indexOf(ref) : -1;
    if (i < 0) this._childNodes.push(child); else this._childNodes.splice(i, 0, child);
    if (this.ownerDocument) setOwnerDocumentDeep(child, this.ownerDocument);
    else if (this.nodeType === 9) setOwnerDocumentDeep(child, this);
    queueMutation({ type: 'childList', target: this, addedNodes: [child], removedNodes: [], previousSibling: child.previousSibling, nextSibling: child.nextSibling, attributeName: null, oldValue: null });
    if (isConnectedNode(child)) fireConnected(child);
    if (this.tagName==='SCRIPT' && this.isConnected) __stasisPrepareDynamicScript(this);
    return child;
  }
  removeChild(child) {
    const i = this._childNodes.indexOf(child);
    if (i < 0) throw new Error('NotFoundError: node is not a child');
    const prev = child.previousSibling, next = child.nextSibling;
    const wasConnected = isConnectedNode(child);
    __stasisIteratorRemoving(child);
    this._childNodes.splice(i, 1);
    child.parentNode = null;
    queueMutation({ type: 'childList', target: this, addedNodes: [], removedNodes: [child], previousSibling: prev, nextSibling: next, attributeName: null, oldValue: null });
    if (wasConnected) fireDisconnected(child);
    return child;
  }
  replaceChild(next, old) {
    this.insertBefore(next, old);
    this.removeChild(old);
    return old;
  }
  append() {
    for (const item of arguments) this.appendChild(typeof item === 'string' ? new StasisText(item) : item);
  }
  prepend() {
    const ref = this.firstChild;
    for (const item of arguments) this.insertBefore(typeof item === 'string' ? new StasisText(item) : item, ref);
  }
  replaceChildren(...values) {
    if(this.nodeType!==1&&this.nodeType!==9&&this.nodeType!==11)throw new TypeError('replaceChildren requires a ParentNode');
    const doc=this.nodeType===9?this:this.ownerDocument;
    let nodes=[];
    for(const value of values){
      const n=value instanceof StasisNode?value:(doc?doc.createTextNode(String(value)):new StasisText(String(value)));
      if(n===this||n.contains(this)||n.nodeType===11&&n.host)
        throw new DOMException('Invalid hierarchy','HierarchyRequestError');
      if(n.nodeType===11)nodes.push(...n._childNodes);
      else nodes.push(n);
    }
    // A node cannot occur twice in the final children. Moving a duplicate
    // into the conceptual insertion fragment places it at its last position.
    const unique=new Set();nodes=nodes.reverse().filter(n=>{if(unique.has(n))return false;unique.add(n);return true;}).reverse();
    for(const n of nodes){
      if(n===this||n.contains(this)||n.nodeType===2||n.nodeType===9||n.nodeType===11||n.nodeType===10&&this.nodeType!==9)
        throw new DOMException('Invalid hierarchy','HierarchyRequestError');
    }
    if(this.nodeType===9){
      let element=-1,doctype=-1;
      for(let i=0;i<nodes.length;i++){
        const type=nodes[i].nodeType;
        if(type===1&&element<0)element=i;
        else if(type===10&&doctype<0)doctype=i;
        else if(type!==7&&type!==8)throw new DOMException('Invalid document children','HierarchyRequestError');
      }
      if(element>=0&&doctype>element)throw new DOMException('Doctype must precede the document element','HierarchyRequestError');
    }
    // Prevalidate before moving anything, then use ordinary removal for
    // other source parents (their observers, iterators and lifecycle apply).
    for(const n of nodes)if(n.parentNode&&n.parentNode!==this)n.parentNode.removeChild(n);
    const removed=this._childNodes.slice(),connected=isConnectedNode(this);
    if(!removed.length&&!nodes.length)return;
    for(const n of removed){__stasisIteratorRemoving(n);n.parentNode=null;}
    this._childNodes=[];
    for(const n of nodes){n.parentNode=this;setOwnerDocumentDeep(n,doc);this._childNodes.push(n);}
    queueMutation({type:'childList',target:this,addedNodes:nodes.slice(),removedNodes:removed,previousSibling:null,nextSibling:null,attributeName:null,oldValue:null});
    if(connected){
      for(const n of removed)fireDisconnected(n);
      for(const n of nodes)if(n.parentNode===this&&isConnectedNode(n))fireConnected(n);
    }
    if(this.tagName==='SCRIPT'&&this.isConnected)__stasisPrepareDynamicScript(this);
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  before() {
    if (!this.parentNode) return;
    for (const item of arguments) this.parentNode.insertBefore(typeof item === 'string' ? new StasisText(item) : item, this);
  }
  after() {
    if (!this.parentNode) return;
    const ref = this.nextSibling;
    for (const item of arguments) this.parentNode.insertBefore(typeof item === 'string' ? new StasisText(item) : item, ref);
  }
  replaceWith() {
    if (!this.parentNode) return;
    // An explicitly reinserted frame navigates to a fresh child context.
    // The equivalent insertion of ordinary nodes must not remove itself.
    if(arguments.length===1 && arguments[0]===this) {
      if(this.tagName==='IFRAME'){const p=this.parentNode,r=this.nextSibling;p.removeChild(this);p.insertBefore(this,r);}
      return;
    }
    this.before.apply(this, arguments);
    this.remove();
  }
  addEventListener(type, fn, options) { addListenerImpl(this, type, fn, options); }
  removeEventListener(type, fn, options) { removeListenerImpl(this, type, fn, options); }
  dispatchEvent(event) { return dispatchEventImpl(this, event); }
  get textContent() {
    if ([3,4,7,8].includes(this.nodeType)) return this.data;
    return this._childNodes.map(c => [7,8,10].includes(c.nodeType) ? '' : c.textContent).join('');
  }
  set textContent(value) {
    const removed = this._childNodes.slice();
    for (const c of removed) { __stasisIteratorRemoving(c);c.parentNode = null; }
    this._childNodes = [];
    const added = [];
    if (value !== '' && value !== null && value !== undefined) {
      const text = new StasisText(String(value));
      text.parentNode = this;
      text.ownerDocument = this.nodeType===9?this:this.ownerDocument;
      this._childNodes.push(text);
      added.push(text);
    }
    queueMutation({ type: 'childList', target: this, addedNodes: added, removedNodes: removed, previousSibling: null, nextSibling: null, attributeName: null, oldValue: null });
    if (this.tagName==='SCRIPT' && this.isConnected) __stasisPrepareDynamicScript(this);
  }
  cloneNode(deep) { return cloneNodeImpl(this, !!deep); }
  compareDocumentPosition(other) {
    if (this === other) return 0;
    if (this.contains(other)) return 16 | 4; // contained by + following
    if (other.contains(this)) return 8 | 2; // contains + preceding
    const rootA = rootOf(this), rootB = rootOf(other);
    if (rootA !== rootB) return 1 | 2; // disconnected + preceding (arbitrary but consistent)
    const order = [];
    const walk = function (n) { order.push(n); for (const c of n._childNodes) walk(c); };
    walk(rootA);
    return order.indexOf(this) < order.indexOf(other) ? 4 : 2;
  }
  querySelector(selector) { return queryAll(this, selector)[0] || null; }
  querySelectorAll(selector) { const entries=queryAll(this,selector);return new NodeList(__stasisCollectionKey,()=>entries); }
  getElementsByTagName(tag) {
    const wanted=String(tag);
    return new HTMLCollection(__stasisCollectionKey,()=>descendants(this,[]).filter(el=>wanted==='*'||el.tagName===(el.namespaceURI==='http://www.w3.org/1999/xhtml'&&!el.ownerDocument?._xml?wanted.toUpperCase():wanted)));
  }
  getElementsByTagNameNS(ns,local) { ns=ns==null||ns===''?null:String(ns);local=String(local);return new HTMLCollection(__stasisCollectionKey,()=>descendants(this,[]).filter(el=>(ns==='*'||el.namespaceURI===ns)&&(local==='*'||el.localName===local))); }
  getElementsByClassName(names) {
    const wanted=String(names).split(/[\t\n\f\r ]+/).filter(Boolean);
    return new HTMLCollection(__stasisCollectionKey,()=>{
      if(!wanted.length)return [];
      const quirks=(this.nodeType===9?this:this.ownerDocument)?.compatMode==='BackCompat';
      const query=quirks?wanted.map(__stasisAsciiLower):wanted;
      return descendants(this,[]).filter(el=>__stasisHasClasses(el,query,quirks));
    });
  }
  get innerHTML() { const kids = __stasisTemplateContent(this)?._childNodes || this._childNodes; return kids.map(serializeNode).join(''); }
  set innerHTML(html) {
    const contextTag=this.nodeType===1?this.tagName:null;
    const owner=this.ownerDocument||(this.nodeType===9?this:null);
    const nodes=owner?._xml?__stasisXMLFragment(String(html),this,owner):parseHTML(String(html),owner,contextTag);
    const target=__stasisTemplateContent(this)||this;
    const removed=target._childNodes.slice();
    for(const c of removed){const was=isConnectedNode(c);__stasisIteratorRemoving(c);c.parentNode=null;if(was)fireDisconnected(c);}
    target._childNodes=[];
    __stasisSuppressMutations++;
    try { for (const node of nodes) target.appendChild(node); }
    finally { __stasisSuppressMutations--; }
    if(!target.ownerDocument?._detached) processDeclarativeShadow(target);
    queueMutation({ type: 'childList', target: this, addedNodes: nodes, removedNodes: removed, previousSibling: null, nextSibling: null, attributeName: null, oldValue: null });
  }
}
StasisNode.ELEMENT_NODE = 1; StasisNode.ATTRIBUTE_NODE = 2; StasisNode.TEXT_NODE = 3; StasisNode.CDATA_SECTION_NODE = 4; StasisNode.PROCESSING_INSTRUCTION_NODE = 7; StasisNode.COMMENT_NODE = 8;
StasisNode.DOCUMENT_NODE = 9; StasisNode.DOCUMENT_TYPE_NODE = 10; StasisNode.DOCUMENT_FRAGMENT_NODE = 11;
class StasisDocumentType extends StasisNode {
  constructor(name='html',publicId='',systemId='') { super(10);this.name=this.nodeName=String(name);this.publicId=String(publicId);this.systemId=String(systemId); }
  get textContent() { return null; }
  set textContent(value) {}
}
// Retain attribute-node identity and a live NamedNodeMap. Framework
// hydration may consume a captured list while removing its first member.
const __stasisAttrKey={};
class StasisAttr extends StasisNode {
  constructor(secret,name,value='',doc=null){
    if(secret!==__stasisAttrKey)throw new TypeError('Illegal constructor');
    super(2);this.name=this.nodeName=this.localName=String(name);
    this.namespaceURI=null;this.prefix=null;this.ownerDocument=doc;this._ownerElement=null;this._value=String(value);
  }
  get ownerElement(){return this._ownerElement;}
  get specified(){return true;}
  get value(){return this._ownerElement?(this._record?this._record.value:this._ownerElement.getAttribute(this.name)??''):this._value;}
  set value(v){if(this._ownerElement){if(this._record)this._ownerElement._setAttributeRecord(this._record,String(v));else this._ownerElement.setAttribute(this.name,v);}else this._value=String(v);}
  get nodeValue(){return this.value;} set nodeValue(v){this.value=v??'';}
  get textContent(){return this.value;} set textContent(v){this.value=v??'';}
}
function __stasisForgetAttr(el,name,old){
  const attr=el._attributeNodes?.get(name);
  if(attr){attr._ownerElement=null;attr._value=String(old??'');el._attributeNodes.delete(name);}
}
// The ordinary no-namespace element keeps the compact qualified-name map
// and lazy Attr wrappers. Only an element that uses explicit namespaces
// upgrades to an ordered record list, which permits identical qualified
// names in separate namespaces and preserves each distinct Attr object.
function __stasisExpandAttributes(el){
  if(el._attributeRecords)return el._attributeRecords;
  const records=Object.keys(el._attrs).map(name=>{
    const node=el._attributeNodes?.get(name)||null;
    const record={name,localName:node?.localName||name,namespaceURI:node?.namespaceURI||null,prefix:node?.prefix||null,value:el._attrs[name],node};
    if(node)node._record=record;
    return record;
  });
  el._attributeNodes=null;
  return el._attributeRecords=records;
}
function __stasisAttributeNode(el,record){
  if(!record)return null;
  if(!record.node)record.node=new StasisAttr(__stasisAttrKey,record.name,record.value,el.ownerDocument);
  const node=record.node;
  node.name=node.nodeName=record.name;node.localName=record.localName;
  node.namespaceURI=record.namespaceURI;node.prefix=record.prefix;
  node._ownerElement=el;node._record=record;return node;
}
function __stasisDetachRecord(record){
  if(record.node){record.node._ownerElement=null;record.node._value=record.value;record.node._record=null;}
}
function __stasisAttributePairs(el){
  return el._attributeRecords?el._attributeRecords.map(a=>[a.name,a.value]):Object.keys(el._attrs).map(k=>[k,el._attrs[k]]);
}
class StasisNamedNodeMap {
  constructor(secret,element){
    if(secret!==__stasisAttrKey)throw new TypeError('Illegal constructor');
    Object.defineProperty(this,'_element',{value:element});
  }
  get length(){return this._element.getAttributeNames().length;}
  item(index){const i=Number(index)>>>0,el=this._element;if(el._attributeRecords)return __stasisAttributeNode(el,el._attributeRecords[i]);const name=el.getAttributeNames()[i];return name===undefined?null:this.getNamedItem(name);}
  getNamedItem(name){return this._element.getAttributeNode(name);}
  getNamedItemNS(ns,local){return this._element.getAttributeNodeNS(ns,local);}
  setNamedItem(attr){return this._element.setAttributeNode(attr);}
  setNamedItemNS(attr){return this._element.setAttributeNodeNS(attr);}
  removeNamedItem(name){const a=this.getNamedItem(name);if(!a)throw new DOMException('Attribute missing','NotFoundError');return this._element.removeAttributeNode(a);}
  removeNamedItemNS(ns,local){const a=this.getNamedItemNS(ns,local);if(!a)throw new DOMException('Attribute missing','NotFoundError');return this._element.removeAttributeNode(a);}
  *[Symbol.iterator](){for(let i=0;i<this.length;i++)yield this.item(i);}
}
function __stasisNamedNodeMap(el) {
  const numeric=key=>typeof key==='string'&&/^(0|[1-9]\d*)$/.test(key);
  const target=new StasisNamedNodeMap(__stasisAttrKey,el);
  const lookup=(t,k)=>numeric(k)?t.item(Number(k)):typeof k==='string'?t.getNamedItem(k):null;
  return new Proxy(target,{
    get(t,k,r){if(Reflect.has(t,k))return Reflect.get(t,k,r);return lookup(t,k)??undefined;},
    has(t,k){return Reflect.has(t,k)||lookup(t,k)!==null;},
    ownKeys(t){const names=el.getAttributeNames();return [...new Set([...Reflect.ownKeys(t),...names.map((_,i)=>String(i)),...names])];},
    getOwnPropertyDescriptor(t,k){return Reflect.getOwnPropertyDescriptor(t,k)||(lookup(t,k)?{configurable:true,enumerable:true,value:lookup(t,k),writable:false}:undefined);}
  });
}
class StasisText extends StasisNode {
  constructor(data) { super(3); this.data = String(data); this.nodeName = '#text'; }
  get data() { return this._data; }
  set data(v) { const old = this._data; this._data = String(v); if (old !== undefined && old !== this._data) { this._textFragments=null; queueMutation({type:"characterData",target:this,oldValue:old,addedNodes:[],removedNodes:[],attributeName:null}); } }
  get textContent() { return this.data; }
  set textContent(v) { this.data = v == null ? "" : String(v); }
  get length() { return this.data.length; }
  get nodeValue() { return this.data; }
  set nodeValue(v) { this.data = v == null ? '' : String(v); }
  splitText(offset) {
    const rest = new StasisText(this.data.slice(offset));
    rest.ownerDocument=this.ownerDocument;
    this.data = this.data.slice(0, offset);
    if (this.parentNode) this.parentNode.insertBefore(rest, this.nextSibling);
    return rest;
  }
}
class StasisComment extends StasisNode {
  constructor(data) { super(8); this.data = String(data); this.nodeName = '#comment'; }
  get data() { return this._data; }
  set data(v) { const old = this._data; this._data = String(v); if (old !== undefined && old !== this._data) queueMutation({type:"characterData",target:this,oldValue:old,addedNodes:[],removedNodes:[],attributeName:null}); }
  get textContent() { return this.data; }
  set textContent(v) { this.data = v == null ? "" : String(v); }
  get length() { return this.data.length; }
  get nodeValue() { return this.data; }
  set nodeValue(v) { this.data = v == null ? '' : String(v); }
}
class StasisDocumentFragment extends StasisNode {
  constructor() { super(11); this.nodeName = '#document-fragment'; this.host = null; this.mode = null; }
}
// Declarative shadow DOM in guest-parsed markup: a template with
// shadowrootmode attaches to its parent and leaves the tree.
function processDeclarativeShadow(root) {
  for (const el of descendants(root, [])) {
    if (el.tagName !== 'TEMPLATE') continue;
    const mode = el._attrs.shadowrootmode;
    if (mode !== 'open' && mode !== 'closed') continue;
    const host = el.parentNode;
    if (!host || host.nodeType !== 1 || host._shadowRoot) continue;
    const shadow = host.attachShadow({ mode: mode });
    const kids = (__stasisTemplateContent(el)?._childNodes || el._childNodes).slice();
    __stasisSuppressMutations++;
    try { for (const kid of kids) shadow.appendChild(kid); }
    finally { __stasisSuppressMutations--; }
    const index = host._childNodes.indexOf(el);
    if (index >= 0) {host._childNodes.splice(index, 1);__stasisInvalidateLiveQueries();}
    el.parentNode = null;
  }
}
function cloneNodeImpl(node, deep, targetDoc=node.ownerDocument) {
  if (node.nodeType===9) {
    const copy=node._xml?new StasisXMLDocument(node.contentType):new StasisDocument(true,false);
    copy.compatMode=node.compatMode;
    if(deep) {
      __stasisSuppressMutations++;
      try { for(const child of node._childNodes) copy.appendChild(cloneNodeImpl(child,true,copy)); }
      finally { __stasisSuppressMutations--; }
    }
    copy.activeElement=copy.body;
    return copy;
  }
  let copy;
  if (node.nodeType === 3) copy = new StasisText(node.data);
  else if (node.nodeType === 4) copy = new StasisCDATASection(node.data);
  else if (node.nodeType === 7) copy = new StasisProcessingInstruction(node.target,node.data);
  else if (node.nodeType === 8) copy = new StasisComment(node.data);
  else if (node.nodeType === 10) copy = new StasisDocumentType(node.name,node.publicId,node.systemId);
  else if (node.nodeType === 2) {copy=new StasisAttr(__stasisAttrKey,node.name,node.value,targetDoc);copy.localName=node.localName;copy.prefix=node.prefix;copy.namespaceURI=node.namespaceURI;}
  else if (node.nodeType === 11 && !node.host) copy = new StasisDocumentFragment();
  else if (node.nodeType === 1) {
    copy = targetDoc && (node.namespaceURI!=='http://www.w3.org/1999/xhtml'||node.ownerDocument?._xml||node.prefix||node.localName!==node.localName?.toLowerCase())
      ? targetDoc.createElementNS(node.namespaceURI, node._qualifiedName||node.localName)
      : createElementInternal(node.tagName.toLowerCase(), targetDoc);
    __stasisSuppressMutations++;
    try {
      if(node._attributeRecords){for(const a of node._attributeRecords)copy.setAttributeNS(a.namespaceURI,a.name,a.value);}
      else for(const name of Object.keys(node._attrs))copy.setAttribute(name,node._attrs[name]);
    } finally { __stasisSuppressMutations--; }
    if (node.localName==='script'||node.localName==='link') {
      copy._scriptStarted=!!node._scriptStarted;
      copy._parserInserted=!!node._parserInserted;
    }
    if ('_value' in node) copy._value = node._value;
    if ('_checked' in node) copy._checked = node._checked;
    if ('_selected' in node) copy._selected = node._selected;
    // Shadow trees are not cloned, matching platform behaviour outside
    // declarative shadow DOM.
  } else {
    copy = new StasisNode(node.nodeType);
    copy.nodeName = node.nodeName;
  }
  copy.ownerDocument = targetDoc;
  if (deep) {
    __stasisSuppressMutations++;
    try {
      for (const child of node._childNodes) copy.appendChild(cloneNodeImpl(child, true,targetDoc));
      const sourceTemplate=__stasisTemplateContent(node),copyTemplate=__stasisTemplateContent(copy);
      if (sourceTemplate && copyTemplate) {
        for (const child of sourceTemplate._childNodes) copyTemplate.appendChild(cloneNodeImpl(child, true,targetDoc));
      }
    } finally { __stasisSuppressMutations--; }
  }
  return copy;
}
function descendants(root, out) {
  for (const child of root._childNodes) {
    if (child.nodeType === 1) { out.push(child); descendants(child, out); }
  }
  return out;
}

// ---- Inline style ----
function hyphenate(name) { return String(name).replace(/[A-Z]/g, c => '-' + c.toLowerCase()); }
function camelize(name) { return String(name).replace(/-([a-z])/g, (m, c) => c.toUpperCase()); }
class StasisStyleDeclaration {
  constructor(el) { this._el = el; this._props = Object.create(null); this._priorities = Object.create(null); }
  _name(name){name=String(name).trim();return name.startsWith('--')?name:name.toLowerCase();}
  get cssText() {
    return Object.keys(this._props).map(k => k + ': ' + this._props[k] + (this._priorities[k]?' !important':'')+';').join(' ');
  }
  _fromText(value){
    this._props=Object.create(null);this._priorities=Object.create(null);
    for(const [name,decl] of __cssDeclarations(value)){
      this._props[name]=decl.value;if(decl.priority)this._priorities[name]=decl.priority;
    }
  }
  set cssText(value) { this._fromText(value); this._sync(); }
  _sync() {
    if (!this._el) return;
    // CSSOM's update-style-attribute algorithm sets the serialized value
    // even when it is empty. Reuse DOM mutation and Attr reflection rather
    // than deleting the public style attribute when its last rule is removed.
    this._el.setAttributeNS(null,"style",this.cssText);
  }
  setProperty(name, value,priority='') {
    name=this._name(name);value=String(value??'').trim();priority=String(priority??'').toLowerCase();
    if(!value){this.removeProperty(name);return;}
    if(priority!==''&&priority!=='important')return;
    if(!/^(--[^\s:;{}]+|-?[a-zA-Z][a-zA-Z0-9-]*)$/.test(name)||__cssFind(value,0,';{}')>=0||/\s*!\s*important\s*$/i.test(value))return;
    this._props[name]=value;
    if(priority)this._priorities[name]=priority;else delete this._priorities[name];
    this._sync();
  }
  getPropertyValue(name) { return this._props[this._name(name)] || ''; }
  getPropertyPriority(name){return this._priorities[this._name(name)]||'';}
  removeProperty(name) {
    name=this._name(name);
    const old=this._props[name]||'';
    if(!Object.prototype.hasOwnProperty.call(this._props,name))return old;
    delete this._props[name];delete this._priorities[name];
    this._sync();return old;
  }
  get length() { return Object.keys(this._props).length; }
  item(i) { return Object.keys(this._props)[i] || ''; }
}
function makeStyleProxy(decl) {
  return new Proxy(decl, {
    get(target, prop) {
      if (prop in target || typeof prop === 'symbol') {
        const v = target[prop];
        return typeof v === 'function' ? v.bind(target) : v;
      }
      return target.getPropertyValue(hyphenate(prop));
    },
    set(target, prop, value) {
      if (prop === 'cssText') { target.cssText = value; return true; }
      target.setProperty(hyphenate(prop), value);
      return true;
    },
  });
}
function makeDatasetProxy(el) {
  return new Proxy({}, {
    get(target, prop) {
      if (typeof prop === 'symbol') return undefined;
      const name = 'data-' + hyphenate(prop);
      return name in el._attrs ? el._attrs[name] : undefined;
    },
    set(target, prop, value) {
      el.setAttribute('data-' + hyphenate(prop), value);
      return true;
    },
    deleteProperty(target, prop) {
      el.removeAttribute('data-' + hyphenate(prop));
      return true;
    },
    has(target, prop) { return ('data-' + hyphenate(prop)) in el._attrs; },
    ownKeys() {
      return Object.keys(el._attrs).filter(k => k.startsWith('data-')).map(k => camelize(k.slice(5)));
    },
    getOwnPropertyDescriptor(target, prop) {
      const name = 'data-' + hyphenate(prop);
      if (name in el._attrs) return { enumerable: true, configurable: true, value: el._attrs[name] };
      return undefined;
    },
  });
}

// ---- CSSOM ----
// Rules are owned by the guest heap (and survive snapshots). The native
// cascade receives an optional per-owner source override and scoped adopted
// sheets. CSSOM never rewrites the owner's DOM text or injects fake nodes.
function __cssError(name, text) { return new DOMException(text, name); }
const __cssLimit = 8 * 1024 * 1024;
function __cssStripComments(value) {
  const s=String(value);
  if(s.length>__cssLimit)throw new RangeError('Stylesheet capacity exceeded');
  let out='',start=0,quote='';
  for(let i=0;i<s.length;i++){
    const c=s[i];
    if(c==='\\'){i++;continue;}
    if(quote){if(c===quote)quote='';continue;}
    if(c==='"'||c==="'"){quote=c;continue;}
    if(c==='/'&&s[i+1]==='*'){
      out+=s.slice(start,i)+' ';
      const end=s.indexOf('*/',i+2);
      if(end<0)return out;
      i=end+1;start=i+1;
    }
  }
  return out+s.slice(start);
}
// Find a delimiter outside escaped/quoted strings, functions and brackets.
// When braceAware is true, also skip nested blocks.
function __cssFind(s,start,delimiters,braceAware=false) {
  let quote='',paren=0,bracket=0,brace=0;
  for(let i=start;i<s.length;i++){
    const c=s[i];
    if(c==='\\'){i++;continue;}
    if(quote){if(c===quote)quote='';continue;}
    if(c==='"'||c==="'"){quote=c;continue;}
    if(!paren&&!bracket&&!brace&&delimiters.includes(c))return i;
    if(c==='(')paren++;
    else if(c===')'&&paren)paren--;
    else if(c==='[')bracket++;
    else if(c===']'&&bracket)bracket--;
    else if(braceAware&&!paren&&!bracket&&c==='{')brace++;
    else if(braceAware&&!paren&&!bracket&&c==='}'&&brace)brace--;
  }
  return -1;
}
function __cssDeclarations(value) {
  const s=__cssStripComments(value), entries=new Map();
  for(let i=0;i<s.length;){
    let end=__cssFind(s,i,';',true);if(end<0)end=s.length;
    const decl=s.slice(i,end).trim();i=end+1;
    const colon=__cssFind(decl,0,':');if(colon<1)continue;
    const raw=decl.slice(0,colon).trim(),name=raw.startsWith('--')?raw:raw.toLowerCase();
    if(!/^(--[^\s:;{}]+|-?[a-zA-Z][a-zA-Z0-9-]*)$/.test(name))continue;
    let v=decl.slice(colon+1).trim(),priority='';
    if(/\s*!\s*important\s*$/i.test(v)){v=v.replace(/\s*!\s*important\s*$/i,'').trim();priority='important';}
    if(v){const previous=entries.get(name);if(!previous||priority||!previous.priority)entries.set(name,{value:v,priority});}
  }
  return entries;
}
class StasisCSSRuleList {
  constructor(getRules) {
    this._getRules=getRules;
    return new Proxy(this,{
      get(target,key){
        if(typeof key==='string'&&/^(0|[1-9]\d*)$/.test(key))return target.item(+key)??undefined;
        return Reflect.get(target,key);
      },
      set(){return false;},
      ownKeys(target){return [...target._getRules().map((_,i)=>String(i)),'_getRules'];},
      getOwnPropertyDescriptor(target,key){if(/^(0|[1-9]\d*)$/.test(String(key))&&+key<target.length)return {enumerable:true,configurable:true,value:target.item(+key),writable:false};return Reflect.getOwnPropertyDescriptor(target,key);}
    });
  }
  get length(){return this._getRules().length;}
  item(i){return this._getRules()[Number(i)]||null;}
  [Symbol.iterator](){return this._getRules()[Symbol.iterator]();}
}
class StasisStyleSheetList extends StasisCSSRuleList {}
function __cssSplitStyleBody(body) {
  let declarations='',nested=[];
  for(let i=0;i<body.length;){
    const end=__cssFind(body,i,';{');
    if(end<0){declarations+=body.slice(i);break;}
    if(body[end]===';'){declarations+=body.slice(i,end+1);i=end+1;continue;}
    const close=__cssFind(body,end+1,'}',true);
    if(close<0){declarations+=body.slice(i);break;}
    const segment=body.slice(i,close+1);
    if(/^\s*--[^:]+:/.test(segment)){declarations+=segment;i=close+1;continue;}
    nested.push(segment.trim());i=close+1;
  }
  return {declarations,nested};
}
class StasisRuleDeclaration extends StasisStyleDeclaration {
  constructor(rule, body){super(null);this._rule=rule;this._entries=__cssDeclarations(body);}
  get cssText(){return Array.from(this._entries,([k,d])=>k+': '+d.value+(d.priority?' !important':'')+';').join(' ');}
  set cssText(v){this._entries=__cssDeclarations(v);this._sync();}
  get length(){return this._entries.size;}
  item(i){return Array.from(this._entries.keys())[Number(i)]||'';}
  _name(n){n=String(n).trim();return n.startsWith('--')?n:n.toLowerCase();}
  getPropertyValue(n){return this._entries.get(this._name(n))?.value||'';}
  getPropertyPriority(n){return this._entries.get(this._name(n))?.priority||'';}
  setProperty(n,v,priority=''){
    n=this._name(n);v=String(v??'').trim();priority=String(priority??'').toLowerCase();
    if(!v){this.removeProperty(n);return;}
    if(priority!==''&&priority!=='important')return;
    if(!/^(--[^\s:;{}]+|-?[a-zA-Z][a-zA-Z0-9-]*)$/.test(n)||__cssFind(v,0,';{}')>=0)return;
    this._entries.set(n,{value:v,priority});this._sync();
  }
  removeProperty(n){n=this._name(n);const old=this.getPropertyValue(n);if(this._entries.delete(n))this._sync();return old;}
  _sync(){this._rule._body=[this.cssText,...this._rule._nested].join(' ');this._rule._changed();}
}
class StasisCSSRule {
  constructor(sheet,parent,type,source){this._sheet=sheet;this._parent=parent;this._type=type;this._source=source;}
  get parentStyleSheet(){return this._sheet;}
  get parentRule(){return this._parent;}
  get type(){return this._type;}
  get cssText(){return this._source;}
  _changed(){if(this._sheet)this._sheet._changed();}
  _detach(){this._sheet=null;this._parent=null;}
}
Object.assign(StasisCSSRule,{STYLE_RULE:1,CHARSET_RULE:2,IMPORT_RULE:3,MEDIA_RULE:4,FONT_FACE_RULE:5,PAGE_RULE:6,KEYFRAMES_RULE:7,KEYFRAME_RULE:8,NAMESPACE_RULE:10,SUPPORTS_RULE:12});
for(const name of Object.keys(StasisCSSRule))Object.defineProperty(StasisCSSRule.prototype,name,{value:StasisCSSRule[name]});
class StasisCSSStyleRule extends StasisCSSRule {
  constructor(sheet,parent,selector,body){
    super(sheet,parent,1,'');this._selector=selector;this._body=body;
    const {declarations,nested}=__cssSplitStyleBody(body);this._nested=nested;
    this._style=new Proxy(new StasisRuleDeclaration(this,declarations),{
      get(target,key){if(typeof key==='string'&&/^(0|[1-9]\d*)$/.test(key))return target.item(+key)||undefined;if(key in target||typeof key==='symbol'){const v=target[key];return typeof v==='function'?v.bind(target):v;}return target.getPropertyValue(hyphenate(key));},
      set(target,key,value){if(key==='cssText')target.cssText=value;else target.setProperty(hyphenate(key),value);return true;}
    });
  }
  get selectorText(){return this._selector;}
  set selectorText(v){v=String(v).trim();if(v&&__cssFind(v,0,'{};')<0){this._selector=v;this._changed();}}
  get style(){return this._style;}
  set style(value){this._style.cssText=value;}
  get cssText(){return this._selector+' { '+this._body.trim()+' }';}
}
class StasisCSSGroupingRule extends StasisCSSRule {
  constructor(sheet,parent,type,prelude,rules){super(sheet,parent,type,'');this._prelude=prelude;this._rules=rules;this._list=new StasisCSSRuleList(()=>this._rules);}
  get cssRules(){return this._list;}
  get cssText(){return this._prelude+' { '+this._rules.map(r=>r.cssText).join('\n')+' }';}
  get conditionText(){return this._prelude.replace(/^@[^\s]+\s*/, '');}
  insertRule(rule,index=0){return __cssInsert(this,rule,index);}
  deleteRule(index){__cssDelete(this,index);}
  _detach(){for(const r of this._rules)r._detach();super._detach();}
}
class StasisCSSMediaRule extends StasisCSSGroupingRule {}
class StasisCSSSupportsRule extends StasisCSSGroupingRule {}
function __cssParse(source,sheet,parent=null,depth=0,budget={rules:0}){
  if(depth>32)throw new RangeError('CSS nesting limit exceeded');
  const s=__cssStripComments(source),out=[];
  for(let i=0;i<s.length;){
    while(i<s.length&&/\s|;/.test(s[i]))i++;
    if(i===s.length)break;
    const at=__cssFind(s,i,'{;}');if(at<0)break;
    const prelude=s.slice(i,at).trim(),end=s[at];
    if(end==='}') {i=at+1;continue;}
    if(end===';'){
      if(/^@(import|namespace|charset|layer)\b/i.test(prelude)){
        const name=prelude.match(/^@([\w-]+)/)[1].toLowerCase();
        const type={import:3,namespace:10,charset:2,layer:0}[name];
        if(!(type===3&&sheet._constructed)){
          if(++budget.rules>30000)throw new RangeError('CSS rule capacity exceeded');
          out.push(new StasisCSSRule(sheet,parent,type,prelude+';'));
        }
      }
      i=at+1;continue;
    }
    const close=__cssFind(s,at+1,'}',true);if(close<0)break;
    const body=s.slice(at+1,close);i=close+1;
    if(!prelude)continue;
    if(++budget.rules>30000)throw new RangeError('CSS rule capacity exceeded');
    if(prelude[0]==='@'){
      const name=(prelude.match(/^@([\w-]+)/)||[])[1]?.toLowerCase();
      const type={media:4,supports:12,'font-face':5,page:6,keyframes:7,'-webkit-keyframes':7}[name]||0;
      if(['media','supports','layer','scope','container','keyframes','-webkit-keyframes'].includes(name)){
        const C=name==='media'?StasisCSSMediaRule:name==='supports'?StasisCSSSupportsRule:StasisCSSGroupingRule;
        const rule=new C(sheet,parent,type,prelude,[]);
        rule._rules=__cssParse(body,sheet,rule,depth+1,budget);out.push(rule);
      }else out.push(new StasisCSSRule(sheet,parent,type,prelude+' { '+body+' }'));
    }else out.push(new StasisCSSStyleRule(sheet,parent,prelude,body));
  }
  return out;
}
function __cssRuleIndex(index,length,inserting){
  index=Number(index);
  if(!Number.isInteger(index)||index<0||index>length||(!inserting&&index===length))throw __cssError('IndexSizeError','CSS rule index outside the list');
  return index;
}
function __cssInsert(container,source,index){
  const sheet=container instanceof StasisCSSStyleSheet?container:container._sheet;
  if(!sheet)throw __cssError('InvalidStateError','CSS rule is detached');
  sheet._readable();sheet._refresh();
  const rules=container._rules;index=__cssRuleIndex(index,rules.length,true);
  source=String(source);
  const parent=container===sheet?null:container,parsed=__cssParse(source,sheet,parent);
  if(/^\s*@import\b/i.test(source)&&sheet._constructed)throw __cssError('SyntaxError','Constructed stylesheets cannot import sheets');
  if(parsed.length!==1)throw __cssError('SyntaxError','Exactly one CSS rule is required');
  if(parsed[0].type===3&&(parent||rules.slice(0,index).some(r=>r.type!==3&&r.type!==2)))throw __cssError('HierarchyRequestError','Import must precede other rules');
  if(parsed[0].type!==3&&rules.slice(index).some(r=>r.type===3))throw __cssError('HierarchyRequestError','Rule cannot precede imports');
  rules.splice(index,0,parsed[0]);sheet._changed();return index;
}
function __cssDelete(container,index){
  const sheet=container instanceof StasisCSSStyleSheet?container:container._sheet;
  if(!sheet)throw __cssError('InvalidStateError','CSS rule is detached');
  sheet._readable();sheet._refresh();
  const rules=container._rules;index=__cssRuleIndex(index,rules.length,false);
  rules.splice(index,1)[0]._detach();sheet._changed();
}
class StasisCSSStyleSheet {
  constructor(options={}) {
    this._constructed=true;this._originDocument=globalThis.document;this._owner=null;
    this._rules=[];this._sourceText=null;this._sourceNodes=[];this._sourceHref=null;
    this._modified=false;this._disabled=!!options.disabled;this._media=String(options.media||'');
    this._adopters=new Set();this._list=new StasisCSSRuleList(()=>{this._readable();this._refresh();return this._rules;});
  }
  static _owned(owner){const sheet=new StasisCSSStyleSheet();sheet._constructed=false;sheet._owner=owner;sheet._originDocument=owner.ownerDocument;return sheet;}
  get ownerNode(){return this._owner;}
  get ownerRule(){return null;}
  get parentStyleSheet(){return null;}
  get href(){return this._owner?.tagName==='LINK'?this._owner.href:null;}
  get title(){return this._owner?.getAttribute('title')||'';}
  get type(){return 'text/css';}
  get disabled(){return this._disabled;}
  set disabled(value){const next=!!value;if(next!==this._disabled){this._disabled=next;this._invalidate();}}
  get cssRules(){this._readable();this._refresh();return this._list;}
  get rules(){return this.cssRules;}
  _readable(){
    if(this._owner?.tagName==='LINK') {
      const u=new URL(this._owner.href), d=new URL(this._owner.ownerDocument?.URL||location.href);
      // The host cache does not carry response CORS-origin-clean metadata.
      // Expose only known same-origin rules; cross-origin sheets still style.
      if(u.origin!==d.origin)throw __cssError('SecurityError','Cross-origin stylesheet rules are unavailable');
    }
  }
  _ownerSource(){
    if(!this._owner)return null;
    if(this._owner.tagName==='STYLE')return this._owner.textContent;
    const o=this._owner,cache=o.ownerDocument?._stylesheetSources||{}, href=o.getAttribute('href');
    const value=Object.prototype.hasOwnProperty.call(cache,href)?cache[href]:Object.prototype.hasOwnProperty.call(cache,o.href)?cache[o.href]:null;
    return typeof value==='string'?value:null;
  }
  _refresh(){
    if(!this._owner)return;
    const source=this._ownerSource(),nodes=this._owner.tagName==='STYLE'?this._owner._childNodes:[],href=this._owner.tagName==='LINK'?this._owner.href:null;
    if(source===this._sourceText&&href===this._sourceHref&&nodes.length===this._sourceNodes.length&&nodes.every((n,i)=>n===this._sourceNodes[i]))return;
    for(const r of this._rules)r._detach();
    this._rules=source===null?[]:__cssParse(source,this);
    this._sourceText=source;this._sourceNodes=nodes.slice();this._sourceHref=href;this._modified=false;
  }
  _invalidate(){
    if(this._owner&&__stasisInLayoutTree(this._owner)||Array.from(this._adopters).some(root=>__stasisInLayoutTree(root)))__stasisInvalidateLayout();
  }
  _changed(){this._modified=true;this._invalidate();}
  _text(){if(this._disabled)return '';const text=this._rules.map(r=>r.cssText).join('\n');return this._media?'@media '+this._media+' { '+text+' }':text;}
  _override(){
    if(this._disabled)return '';
    if(this._owner){if(!this._modified)return null;this._refresh();if(!this._modified)return null;}
    return this._text();
  }
  insertRule(rule,index=0){return __cssInsert(this,rule,index);}
  deleteRule(index){__cssDelete(this,index);}
  addRule(selector='undefined',style='undefined',index=this.cssRules.length){this.insertRule(String(selector)+'{'+String(style)+'}',index);return -1;}
  removeRule(index=0){this.deleteRule(index);}
  replaceSync(text){
    if(!this._constructed)throw __cssError('NotAllowedError','Only constructed stylesheets can be replaced');
    const parsed=__cssParse(text,this);
    for(const r of this._rules)r._detach();this._rules=parsed;this._changed();
  }
  async replace(text){this.replaceSync(text);return this;}
}
function __cssOwnerSheet(owner) {
  if(!owner.ownerDocument||owner.ownerDocument!==globalThis.document||!owner.isConnected)return null;
  if(owner.tagName==='STYLE'&&owner.getAttributeNS(null,'type')&&!/^text\/css$/i.test(owner.getAttributeNS(null,'type')))return null;
  if(owner.tagName==='LINK'){
    if(!owner.rel.toLowerCase().split(/\s+/).includes('stylesheet'))return null;
    const cache=owner.ownerDocument._stylesheetSources||{};
    if(!Object.prototype.hasOwnProperty.call(cache,owner.getAttributeNS(null,'href'))&&!Object.prototype.hasOwnProperty.call(cache,owner.href))return null;
  }
  return owner._cssomSheet||(owner._cssomSheet=StasisCSSStyleSheet._owned(owner));
}
function __cssStyleSheets(root) {
  if(!root._cssomStyleSheets)root._cssomStyleSheets=new StasisStyleSheetList(()=>descendants(root,[]).filter(n=>n.tagName==='STYLE'||n.tagName==='LINK').map(__cssOwnerSheet).filter(Boolean));
  return root._cssomStyleSheets;
}
function __cssAdoptCheck(root,sheet){
  if(!(sheet instanceof StasisCSSStyleSheet))throw new TypeError('Expected a CSSStyleSheet');
  if(!sheet._constructed||sheet._originDocument!==(root.nodeType===9?root:root.ownerDocument))throw __cssError('NotAllowedError','Stylesheet was not constructed in this document');
}
function __cssSyncAdopters(root,before,after) {
  for(const sheet of before)if(sheet&&!after.includes(sheet))sheet._adopters.delete(root);
  for(const sheet of after)if(sheet)sheet._adopters.add(root);
  if(__stasisInLayoutTree(root))__stasisInvalidateLayout();
}
function __cssAdopted(root){
  if(root.nodeType===11&&!root.host)throw new TypeError('Not a ShadowRoot');
  if(root._cssomAdopted)return root._cssomAdopted;
  const array=[];root._cssomAdoptedArray=array;
  root._cssomAdopted=new Proxy(array,{
    set(target,key,value){
      const before=target.slice();
      if(key==='length'){
        const length=Number(value);if(!Number.isInteger(length)||length<0||length>target.length)throw new RangeError('Invalid stylesheet list length');
        target.length=length;
      }else if(typeof key==='string'&&/^(0|[1-9]\d*)$/.test(key)){
        if(+key>target.length)throw new RangeError('Sparse stylesheet list');
        __cssAdoptCheck(root,value);target[+key]=value;
      }else return Reflect.set(target,key,value);
      __cssSyncAdopters(root,before,target);return true;
    },
    deleteProperty(target,key){
      if(key===String(target.length-1)){const before=target.slice();delete target[key];__cssSyncAdopters(root,before,target);return true;}
      return false;
    },
    defineProperty(){return false;}
  });
  return root._cssomAdopted;
}
function __cssSetAdopted(root,iterable){
  const next=Array.from(iterable);for(const sheet of next)__cssAdoptCheck(root,sheet);
  __cssAdopted(root);const target=root._cssomAdoptedArray,before=target.slice();
  target.length=0;for(const sheet of next)target.push(sheet);
  __cssSyncAdopters(root,before,target);
}
function __cssAdoptedSources(root){return (root._cssomAdoptedArray||[]).filter(Boolean).map(s=>s._text());}
function __cssEscape(value){
  if(!arguments.length)throw new TypeError('CSS.escape requires a value');
  const s=String(value);let out='';
  for(let i=0;i<s.length;i++){
    const c=s.charCodeAt(i);
    if(c===0){out+='\ufffd';continue;}
    if((c>=1&&c<=31)||c===127||(i===0&&c>=48&&c<=57)||(i===1&&c>=48&&c<=57&&s.charCodeAt(0)===45)){out+='\\'+c.toString(16)+' ';continue;}
    if(i===0&&c===45&&s.length===1){out+='\\-';continue;}
    if(c>=128||c===45||c===95||c>=48&&c<=57||c>=65&&c<=90||c>=97&&c<=122){out+=s[i];continue;}
    out+='\\'+s[i];
  }
  return out;
}
// Conservative declaration support reporting for the native layout subset.
// Unknown grammars/features deliberately return false rather than claiming
// full browser support (e.g. modern dynamic viewport units).
function __cssSupports(property,value){
  if(arguments.length===1){
    const s=String(property).trim();
    if(s.startsWith('not '))return !__cssSupports(s.slice(4));
    const inner=s.startsWith('(')&&s.endsWith(')')?s.slice(1,-1).trim():s;
    const at=__cssFind(inner,0,':');return at>0&&__cssSupports(inner.slice(0,at),inner.slice(at+1));
  }
  const p=String(property).trim().toLowerCase(),v=String(value).trim().toLowerCase();
  if(!v||__cssFind(v,0,';{}')>=0)return false;
  if(p.startsWith('--'))return true;
  if(!Object.prototype.hasOwnProperty.call(globalThis.__stasisStyleInitials||{},p)&&!['margin','padding','border','background','flex','grid','font'].includes(p))return false;
  if(['inherit','initial','unset','revert'].includes(v)||/^var\(--[^)]+\)$/.test(v))return true;
  if(p==='display')return /^(none|contents|block|inline|inline-block|flex|inline-flex|grid|inline-grid|table|table-row|table-cell|list-item)$/.test(v);
  if(p==='position')return /^(static|relative|absolute|fixed)$/.test(v);
  if(/^(min-|max-)?(width|height)$|^(margin|padding)(-|$)|^(top|right|bottom|left|gap|row-gap|column-gap|font-size)$/.test(p))return v.split(/\s+/).every(x=>/^(auto|none|normal|0|[-+]?(?:\d+\.?\d*|\.\d+)(px|em|rem|%|vw|vh|vmin|vmax))$/.test(x));
  if(p==='color'||p.endsWith('-color'))return /^#[0-9a-f]{3,8}$|^(rgb|rgba|hsl|hsla)\([^)]*\)$|^(transparent|currentcolor|black|white|red|green|blue|gray|grey|yellow|orange|purple|pink|brown)$/.test(v);
  if(p==='opacity'||/^flex-(grow|shrink)$/.test(p))return /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(v);
  if(p==='overflow'||p==='overflow-x'||p==='overflow-y')return /^(visible|hidden|clip|scroll|auto)$/.test(v);
  if(p==='flex-direction')return /^(row|column)(-reverse)?$/.test(v);
  if(p==='flex-wrap')return /^(nowrap|wrap|wrap-reverse)$/.test(v);
  if(/^grid-template-(columns|rows)$/.test(p))return v==='none'||/^(auto|min-content|max-content|[\d.]+(?:px|fr|%)|repeat\(|minmax\()/i.test(v);
  if(p==='visibility')return /^(visible|hidden|collapse)$/.test(v);
  return false;
}

// ---- Bounded cooperative Web Animations ----
// The Svelte transition runtime supplies sampled CSS keyframe arrays and
// uses currentTime, playState, effect, cancel and finish callbacks. Effects
// live in the guest heap and are composited into the native layout input,
// never into the author's inline style attribute or a hidden host timer.
const __stasisAnimationKey={};
const __stasisAnimationTargets=new WeakMap();
const __stasisAnimationSamples=new WeakMap();
const __stasisAnimationEffects=new Set();
let __stasisAnimationCost=0;
const __stasisAnimationLengths=new Set(['width','height','min-width','max-width','min-height','max-height','left','right','top','bottom','margin-top','margin-right','margin-bottom','margin-left','padding-top','padding-right','padding-bottom','padding-left','border-top-width','border-right-width','border-bottom-width','border-left-width','font-size','letter-spacing','line-height','gap','row-gap','column-gap']);
const __stasisAnimationDiscrete={overflow:['hidden','visible','clip','scroll','auto'],'overflow-x':['hidden','visible','clip','scroll','auto'],'overflow-y':['hidden','visible','clip','scroll','auto'],visibility:['hidden','visible','collapse']};
function __stasisAnimationUnsupported(message){throw new DOMException(message,'NotSupportedError');}
function __stasisAnimationNumeric(value,kind){
  const m=String(value).trim().match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)([a-z%]*)$/i);
  if(!m)__stasisAnimationUnsupported('Unsupported animation numeric value');
  const number=Number(m[1]),unit=m[2].toLowerCase();
  if(!Number.isFinite(number)||Math.abs(number)>1000000)__stasisAnimationUnsupported('Animation numeric value outside bounds');
  const valid=kind==='number'?unit==='':kind==='angle'?['deg','rad','turn'].includes(unit)||number===0&&unit==='':
    ['px','%','em','rem','vw','vh','vmin','vmax'].includes(unit)||number===0&&unit==='';
  if(!valid)__stasisAnimationUnsupported('Unsupported animation unit');
  return {number,unit};
}
function __stasisAnimationTransform(value){
  if(value==='none')return {kind:'discrete',text:value,cost:1};
  const funcs=[];let i=0,cost=1;
  while(i<value.length){
    while(i<value.length&&/\s/.test(value[i]))i++;
    if(i===value.length)break;
    const m=value.slice(i).match(/^([a-zA-Z][a-zA-Z0-9]*)\(([^()]*)\)/);
    if(!m||funcs.length>=8)__stasisAnimationUnsupported('Unsupported animation transform');
    const name=m[1].toLowerCase(),args=m[2].trim().split(/\s*,\s*|\s+/).filter(Boolean);
    let kind,min,max;
    if(name==='matrix'){kind='number';min=max=6;}
    else if(name==='matrix3d'){kind='number';min=max=16;}
    else if(name==='translate'){kind='length';min=1;max=2;}
    else if(name==='translatex'||name==='translatey'||name==='translatez'||name==='perspective'){kind='length';min=max=1;}
    else if(name==='translate3d'){kind='length';min=max=3;}
    else if(name==='scale'){kind='number';min=1;max=2;}
    else if(name==='scalex'||name==='scaley'||name==='scalez'){kind='number';min=max=1;}
    else if(name==='scale3d'){kind='number';min=max=3;}
    else if(name==='rotate'||name==='rotatex'||name==='rotatey'||name==='rotatez'||name==='skewx'||name==='skewy'){kind='angle';min=max=1;}
    else if(name==='skew'){kind='angle';min=1;max=2;}
    else __stasisAnimationUnsupported('Unsupported animation transform function '+name);
    if(args.length<min||args.length>max)__stasisAnimationUnsupported('Invalid animation transform arity');
    const numbers=args.map(a=>__stasisAnimationNumeric(a,kind));cost+=numbers.length;
    funcs.push({name,numbers});i+=m[0].length;
  }
  if(!funcs.length)__stasisAnimationUnsupported('Empty animation transform');
  return {kind:'transform',funcs,cost};
}
function __stasisAnimationValue(name,value){
  value=String(value).trim();
  if(!value||value.length>512)__stasisAnimationUnsupported('Animation value outside bounds');
  if(name==='transform')return __stasisAnimationTransform(value);
  if(Object.prototype.hasOwnProperty.call(__stasisAnimationDiscrete,name)){
    if(!__stasisAnimationDiscrete[name].includes(value))__stasisAnimationUnsupported('Unsupported discrete animation value');
    return {kind:'discrete',text:value,cost:1};
  }
  // CSS Color 4: out-of-range opacity is valid specified syntax; its
  // computed number is clipped to [0,1]. Keep the authored keyframe for
  // getKeyframes(), interpolate bounded computed values, and accept either
  // number or percentage without relaxing general numeric/resource limits.
  if(name==='opacity'){
    const percentage=value.endsWith('%');
    const parsed=__stasisAnimationNumeric(percentage?value.slice(0,-1):value,'number');
    return {kind:'scalar',numeric:{number:Math.max(0,Math.min(1,parsed.number/(percentage?100:1))),unit:''},specified:value,cost:1};
  }
  let kind;
  if(name==='flex-grow'||name==='flex-shrink')kind='number';
  else if(__stasisAnimationLengths.has(name))kind='length';
  else __stasisAnimationUnsupported('Unsupported animation property '+name);
  const numeric=__stasisAnimationNumeric(value,kind);
  return {kind:'scalar',numeric,cost:1};
}
function __stasisAnimationPair(a,b){
  const compatible=(x,y)=>x.unit===y.unit||x.unit===''&&x.number===0||y.unit===''&&y.number===0;
  if(a.kind!==b.kind)__stasisAnimationUnsupported('Incompatible animation keyframes');
  if(a.kind==='scalar'&&!compatible(a.numeric,b.numeric))__stasisAnimationUnsupported('Incompatible animation units');
  if(a.kind==='transform'){
    if(a.funcs.length!==b.funcs.length)__stasisAnimationUnsupported('Incompatible transform interpolation');
    for(let i=0;i<a.funcs.length;i++){
      const x=a.funcs[i],y=b.funcs[i];
      if(x.name!==y.name||x.numbers.length!==y.numbers.length||x.numbers.some((n,j)=>!compatible(n,y.numbers[j])))
        __stasisAnimationUnsupported('Incompatible transform interpolation');
    }
  }
}
function __stasisAnimationString(a,b,t){
  const interpolate=(x,y)=>{
    const number=Math.round((x.number+(y.number-x.number)*t)*1000000)/1000000;
    return String(number)+(x.unit||y.unit);
  };
  if(a.kind==='discrete')return t<0.5?a.text:b.text;
  if(a.kind==='scalar')return interpolate(a.numeric,b.numeric);
  return a.funcs.map((f,i)=>f.name+'('+f.numbers.map((n,j)=>interpolate(n,b.funcs[i].numbers[j])).join(', ')+')').join(' ');
}
class StasisKeyframeEffect {
  constructor(secret,target,frames,options){
    if(secret!==__stasisAnimationKey)__stasisAnimationUnsupported('Use Element.animate with supported keyframes');
    if(!Array.isArray(frames)||frames.length>128)__stasisAnimationUnsupported('Only bounded array keyframes are supported');
    if(typeof options==='number')options={duration:options};
    if(options==null)options={};
    if(typeof options!=='object')throw new TypeError('Invalid animation timing');
    const duration=Number(options.duration??0),delay=Number(options.delay??0);
    const fill=options.fill==='auto'||options.fill===undefined?'none':String(options.fill);
    if(!Number.isFinite(duration)||!Number.isFinite(delay)||duration<0||delay<0||duration+delay>120000||
       (options.iterations??1)!==1||(options.iterationStart??0)!==0||(options.endDelay??0)!==0||
       (options.direction??'normal')!=='normal'||(options.easing??'linear')!=='linear'||
       (options.composite??'replace')!=='replace'||options.timeline!==undefined||options.rangeStart!==undefined||options.rangeEnd!==undefined||
       !['none','forwards','backwards','both'].includes(fill))__stasisAnimationUnsupported('Unsupported or unbounded animation timing');
    const parsed=[];let names=null,cost=1,explicit=0;
    for(const frame of frames){
      if(!frame||typeof frame!=='object'||Array.isArray(frame))throw new TypeError('Invalid animation keyframe');
      if((frame.easing??'linear')!=='linear'||(frame.composite??'replace')!=='replace')__stasisAnimationUnsupported('Unsupported keyframe timing');
      const values=Object.create(null),items=Object.keys(frame).filter(k=>!['offset','easing','composite','computedOffset'].includes(k));
      if(items.length>16)__stasisAnimationUnsupported('Animation property capacity exceeded');
      for(const prop of items){
        const name=hyphenate(prop),value=__stasisAnimationValue(name,frame[prop]);values[name]=value;cost+=value.cost;
      }
      const props=Object.keys(values).sort();
      if(!names)names=props;
      else if(names.length!==props.length||names.some((n,i)=>n!==props[i]))__stasisAnimationUnsupported('Sparse animation keyframes unsupported');
      const offset=frame.offset==null?null:Number(frame.offset);
      if(offset!==null){explicit++;if(!Number.isFinite(offset)||offset<0||offset>1)__stasisAnimationUnsupported('Invalid keyframe offset');}
      parsed.push({offset,values});
    }
    // Empty arrays are legitimate timing-only animations (Svelte uses
    // them for a delayed transition). A single final keyframe may use a
    // genuine computed underlying value, rather than inventing an origin.
    if(parsed.length===1){
      if(explicit&&parsed[0].offset!==1)__stasisAnimationUnsupported('Unsupported single keyframe offset');
      const computed=getComputedStyleImpl(target),values=Object.create(null);
      for(const n of names){const v=__stasisAnimationValue(n,computed.getPropertyValue(n));values[n]=v;cost+=v.cost;}
      parsed[0].offset=1;parsed.unshift({offset:0,values});explicit=2;
    }
    if(explicit&&explicit!==parsed.length)__stasisAnimationUnsupported('Mixed implicit and explicit keyframe offsets unsupported');
    for(let i=0;i<parsed.length;i++){
      if(!explicit)parsed[i].offset=i/(parsed.length-1);
      if(i&&parsed[i].offset<=parsed[i-1].offset)__stasisAnimationUnsupported('Keyframe offsets must increase');
      if(i)for(const name of names)__stasisAnimationPair(parsed[i-1].values[name],parsed[i].values[name]);
    }
    if(parsed.length&&(parsed[0].offset!==0||parsed[parsed.length-1].offset!==1))__stasisAnimationUnsupported('Keyframes must cover the full interval');
    if(cost>4096)__stasisAnimationUnsupported('Animation keyframe capacity exceeded');
    // Copy these parsed records into the effect. No caller-owned frame
    // object or callback is retained across a snapshot.
    const freezeValue=v=>{
      if(v.kind==='scalar')Object.freeze(v.numeric);
      if(v.kind==='transform'){for(const f of v.funcs){for(const number of f.numbers)Object.freeze(number);Object.freeze(f.numbers);Object.freeze(f);}Object.freeze(v.funcs);}
      return Object.freeze(v);
    };
    for(const frame of parsed){for(const n of Object.keys(frame.values))freezeValue(frame.values[n]);Object.freeze(frame.values);Object.freeze(frame);}
    this._target=target;this._frames=Object.freeze(parsed);this._names=Object.freeze(names||[]);this._cost=cost;
    this._timing=Object.freeze({duration,delay,fill,iterations:1,direction:'normal',easing:'linear',endDelay:0,iterationStart:0});
    Object.freeze(this);
  }
  get target(){return this._target;}
  getTiming(){return {...this._timing};}
  getKeyframes(){return this._frames.map(f=>({offset:f.offset,easing:'linear',composite:'replace',
    ...Object.fromEntries(this._names.map(n=>[n,f.values[n].specified??__stasisAnimationString(f.values[n],f.values[n],0)]))}));}
}
const __stasisDocumentTimeline=Object.freeze({get currentTime(){return globalThis.performance?.now?.()??__stasisNow();}});
function __stasisAnimationStyles(element){
  const effects=__stasisAnimationTargets.get(element);
  if(!effects?.length)return null;
  const styles=Object.create(null);
  for(const animation of effects)Object.assign(styles,__stasisAnimationSamples.get(animation)||{});
  return Object.keys(styles).length?styles:null;
}
function __stasisAnimationInvalidate(element){
  if(element.ownerDocument===globalThis.document&&element.isConnected)__stasisInvalidateLayout();
}
class StasisAnimation extends StasisEventTarget {
  #effect;#state;#start;#hold;#timer;#finishedPromise;#resolveFinished;#rejectFinished;#eventGeneration;
  constructor(secret,effect){
    super();if(secret!==__stasisAnimationKey)__stasisAnimationUnsupported('Use Element.animate with supported keyframes');
    this.#effect=effect;this.#state='idle';this.#start=null;this.#hold=null;this.#timer=null;
    this.#finishedPromise=null;this.#resolveFinished=null;this.#rejectFinished=null;this.#eventGeneration=0;this.id='';
    this.play();
  }
  get effect(){return this.#effect;}
  set effect(value){
    if(value===this.#effect)return;
    if(value!==null)__stasisAnimationUnsupported('Replacing a keyframe effect is unsupported');
    this.cancel();this.#effect=null;
  }
  get timeline(){return this.#effect?.target.ownerDocument===globalThis.document?__stasisDocumentTimeline:null;}
  get playState(){return this.#state;}
  get pending(){return false;}
  get playbackRate(){return 1;}
  set playbackRate(value){if(Number(value)!==1)__stasisAnimationUnsupported('Non-unit playback rate unsupported');}
  get startTime(){return this.#state==='running'?this.#start:null;}
  get currentTime(){
    if(this.#state==='running')return Math.max(0,Math.min(this.#end(),__stasisNow()-this.#start));
    return this.#hold;
  }
  set currentTime(value){
    if(value===null||value===undefined)__stasisAnimationUnsupported('Unresolved animation time unsupported');
    value=Number(value);
    if(!this.#effect||!Number.isFinite(value)||value<0||value>this.#end())__stasisAnimationUnsupported('Animation seek outside supported interval');
    if(this.#state==='running')this.#start=__stasisNow()-value;
    else {if(this.#state==='finished')this.#resetFinished();this.#admit();this.#state='paused';this.#hold=value;}
    this.#sample(value);
    if(this.#state==='running'){if(value===this.#end())this.#complete();else this.#schedule();}
  }
  get ready(){return Promise.resolve(this);}
  get finished(){
    if(!this.#finishedPromise){
      if(this.#state==='finished')this.#finishedPromise=Promise.resolve(this);
      else this.#finishedPromise=new Promise((resolve,reject)=>{this.#resolveFinished=resolve;this.#rejectFinished=reject;});
    }
    return this.#finishedPromise;
  }
  #end(){return this.#effect._timing.delay+this.#effect._timing.duration;}
  #admit(){
    if(!this.#effect)__stasisAnimationUnsupported('Animation has no effect');
    if(__stasisAnimationEffects.has(this))return;
    const target=this.#effect.target,list=__stasisAnimationTargets.get(target)||[];
    if(__stasisAnimationEffects.size>=64||list.length>=16||__stasisAnimationCost+this.#effect._cost>32768)
      throw new RangeError('Animation capacity exceeded');
    __stasisAnimationEffects.add(this);__stasisAnimationCost+=this.#effect._cost;
    list.push(this);__stasisAnimationTargets.set(target,list);
  }
  #release(){
    if(!__stasisAnimationEffects.delete(this))return;
    const target=this.#effect.target,list=__stasisAnimationTargets.get(target)||[];
    __stasisAnimationCost-=this.#effect._cost;
    const i=list.indexOf(this);if(i>=0)list.splice(i,1);if(!list.length)__stasisAnimationTargets.delete(target);
    if(__stasisAnimationSamples.delete(this))__stasisAnimationInvalidate(target);
  }
  #sample(time,ended=false){
    const effect=this.#effect,timing=effect._timing,frames=effect._frames;
    let next=null,progress=null;
    if(time<timing.delay){if(timing.fill==='backwards'||timing.fill==='both')progress=0;}
    else if(ended||time>=this.#end()){if(timing.fill==='forwards'||timing.fill==='both')progress=1;}
    else progress=timing.duration?Math.max(0,Math.min(1,(time-timing.delay)/timing.duration)):1;
    if(progress!==null&&frames.length&&effect._names.length){
      let i=0;while(i<frames.length-2&&progress>frames[i+1].offset)i++;
      const a=frames[i],b=frames[i+1],p=Math.max(0,Math.min(1,(progress-a.offset)/(b.offset-a.offset)));
      next=Object.create(null);
      for(const n of effect._names)next[n]=__stasisAnimationString(a.values[n],b.values[n],p);
    }
    const old=__stasisAnimationSamples.get(this),changed=!!old!==!!next||old&&next&&effect._names.some(n=>old[n]!==next[n]);
    if(next)__stasisAnimationSamples.set(this,next);else __stasisAnimationSamples.delete(this);
    if(changed)__stasisAnimationInvalidate(effect.target);
  }
  #stopTimer(){if(this.#timer!==null)clearTimeout(this.#timer);this.#timer=null;}
  #schedule(){
    this.#stopTimer();
    if(this.#state!=='running')return;
    this.#timer=setTimeout(()=>{
      this.#timer=null;
      if(this.#state!=='running')return;
      const time=this.currentTime;
      if(time>=this.#end())this.#complete();
      else{this.#sample(time);this.#schedule();}
    },Math.max(0,Math.min(16,this.#end()-this.currentTime)));
  }
  #resetFinished(){this.#finishedPromise=null;this.#resolveFinished=null;this.#rejectFinished=null;}
  #event(type,currentTime){
    const generation=++this.#eventGeneration;
    setTimeout(()=>{
      if(generation!==this.#eventGeneration)return;
      const event=new StasisEvent(type);event.currentTime=currentTime;event.timelineTime=this.timeline?.currentTime??null;
      this.dispatchEvent(event);
    },0);
  }
  play(){
    if(this.#state==='running')return;
    this.#admit();this.#eventGeneration++;
    let time=this.#state==='paused'?this.#hold:0;
    if(this.#state==='finished'){this.#resetFinished();time=0;}
    this.#start=__stasisNow()-time;this.#hold=null;this.#state='running';
    this.#sample(time);this.#schedule();
  }
  pause(){
    if(this.#state==='paused')return;
    if(this.#state==='finished')this.#resetFinished();
    this.#admit();const time=this.currentTime??0;this.#stopTimer();this.#eventGeneration++;
    this.#hold=time;this.#start=null;this.#state='paused';this.#sample(time);
  }
  #complete(){
    if(this.#state==='finished')return;
    this.#stopTimer();this.#state='finished';this.#hold=this.#end();this.#start=null;
    this.#sample(this.#hold,true);
    if(!__stasisAnimationSamples.has(this))this.#release();
    this.#resolveFinished?.(this);this.#resolveFinished=null;this.#rejectFinished=null;
    this.#event('finish',this.#hold);
  }
  finish(){if(!this.#effect)__stasisAnimationUnsupported('Animation has no effect');if(this.#state==='finished')return;this.#admit();this.#complete();}
  cancel(){
    if(this.#state==='idle')return;
    this.#stopTimer();this.#release();this.#start=null;this.#hold=null;this.#state='idle';
    this.#rejectFinished?.(new DOMException('Animation cancelled','AbortError'));this.#resetFinished();
    this.#event('cancel',null);
  }
}
for(const type of ['finish','cancel'])Object.defineProperty(StasisAnimation.prototype,'on'+type,{configurable:true,enumerable:true,
  get(){return this._onHandlers?.[type]||null;},set(fn){setHandlerImpl(this,type,fn);}});

// ---- Elements ----
function initElementFields(el, tag, doc) {
  el.tagName = String(tag).toUpperCase();
  el.nodeName = el.tagName;
  el.localName = String(tag).toLowerCase();
  if (el.namespaceURI===undefined) el.namespaceURI='http://www.w3.org/1999/xhtml';
  if (!el._attrs) el._attrs = Object.create(null);
  if (!el._styleDecl) {
    el._styleDecl = new StasisStyleDeclaration(el);
    el.style = makeStyleProxy(el._styleDecl);
  }
  if (!el.dataset) el.dataset = makeDatasetProxy(el);
  if (el.tagName === 'TEMPLATE' && !el.content) {
    el.content = new StasisDocumentFragment();
    el.content.ownerDocument = doc || null;
    // Internal ownership edge for structured-layout invalidation only.
    el.content._templateHost = el;
  }
  if (doc) el.ownerDocument = doc;
  return el;
}
class StasisElement extends StasisNode {
  constructor(tag) {
    super(1);
    initElementFields(this, tag || 'div', null);
    this._shadowRoot = null;
    this._isCustom = false;
    this._connectedFired = false;
  }
  get namespaceURI() {return this._namespaceURI;}
  set namespaceURI(value){if(this._namespaceURI!==value)__stasisInvalidateLiveQueries();this._namespaceURI=value;}
  get id() { return this.getAttributeNS(null,'id') || ''; }
  set id(v) { this.setAttributeNS(null,'id',v); }
  get className() { return this.getAttributeNS(null,'class') || ''; }
  set className(v) { this.setAttributeNS(null,'class',v); }
  get classList() {
    const el = this;
    const existing=__stasisClassLists.get(el);if(existing)return existing;
    const read = () => [...new Set(__stasisClassTokens(el))];
    const write = (list) => { el.setAttributeNS(null,'class',list.join(' ')); };
    const list={
      add() { const l = read(); for (const n of arguments) if (!l.includes(n)) l.push(n); write(l); },
      remove() { const names = Array.prototype.slice.call(arguments); write(read().filter(n => !names.includes(n))); },
      contains(name) { return read().includes(name); },
      toggle(name, force) {
        const l = read(); const i = l.indexOf(name);
        if (force === true && i < 0) { l.push(name); write(l); return true; }
        if (force === false && i >= 0) { l.splice(i, 1); write(l); return false; }
        if (i >= 0) { l.splice(i, 1); write(l); return false; }
        l.push(name); write(l); return true;
      },
      get length() { return read().length; },
      toString() { return __stasisClassAttribute(el); },
    };
    __stasisClassLists.set(el,list);return list;
  }
  get attributes() {return this._namedAttributes||=__stasisNamedNodeMap(this);}
  getAttributeNode(name) {
    name=this._attributeName(name);
    if(this._attributeRecords)return __stasisAttributeNode(this,this._attributeRecords.find(a=>a.name===name));
    if(!Object.prototype.hasOwnProperty.call(this._attrs,name))return null;
    const nodes=this._attributeNodes||=new Map();
    let attr=nodes.get(name);
    if(!attr){attr=new StasisAttr(__stasisAttrKey,name,this._attrs[name],this.ownerDocument);attr._ownerElement=this;nodes.set(name,attr);}
    return attr;
  }
  setAttributeNode(attr) {
    if(!(attr instanceof StasisAttr))throw new TypeError('Expected Attr');
    if(attr.ownerElement&&attr.ownerElement!==this)throw new DOMException('Attribute is already in use','InUseAttributeError');
    if(this._attributeRecords||attr.namespaceURI!==null||attr.name!==this._attributeName(attr.name)){
      const records=__stasisExpandAttributes(this);
      const name=attr.name,localName=attr.localName,namespaceURI=attr.namespaceURI,prefix=attr.prefix,value=attr.value;
      const index=records.findIndex(a=>a.namespaceURI===namespaceURI&&a.localName===localName);
      const prior=records[index],old=__stasisAttributeNode(this,prior);
      if(old===attr)return attr;
      if(prior)__stasisDetachRecord(prior);
      const record={name,localName,namespaceURI,prefix,value,node:attr};
      if(prior)records[index]=record;else records.push(record);
      attr.ownerDocument=this.ownerDocument;__stasisAttributeNode(this,record);
      if(prior&&prior.name!==name)this._syncAttributeName(prior.name);
      this._syncAttributeName(name);
      this._attributeMutation(record,prior?.value??null,value);
      return old;
    }
    const name=attr.name;
    const old=this.getAttributeNode(name);
    if(old===attr)return attr;
    const value=attr.value;
    if(old)__stasisForgetAttr(this,name,old.value);
    attr.ownerDocument=this.ownerDocument;attr._ownerElement=this;
    (this._attributeNodes||=new Map()).set(name,attr);
    this.setAttribute(name,value);
    return old;
  }
  setAttributeNodeNS(attr){return this.setAttributeNode(attr);}
  removeAttributeNode(attr) {
    if(!(attr instanceof StasisAttr))throw new TypeError('Expected Attr');
    if(attr.ownerElement!==this)throw new DOMException('Attribute missing','NotFoundError');
    if(this._attributeRecords){
      if(!this._attributeRecords.includes(attr._record)||attr._record.node!==attr)throw new DOMException('Attribute missing','NotFoundError');
      this._removeAttributeRecord(attr._record);
    }else{
      if(this.getAttributeNode(attr.name)!==attr)throw new DOMException('Attribute missing','NotFoundError');
      this.removeAttribute(attr.name);
    }
    return attr;
  }
  _attributeName(name) { return this.namespaceURI==='http://www.w3.org/1999/xhtml'&&!this.ownerDocument?._xml?String(name).toLowerCase():String(name); }
  _findAttributeNS(ns,local){return this._attributeRecords?.find(a=>a.namespaceURI===ns&&a.localName===local);}
  getAttributeNodeNS(ns,local) {
    ns=ns==null||ns===''?null:String(ns);local=String(local);
    if(this._attributeRecords)return __stasisAttributeNode(this,this._findAttributeNS(ns,local));
    if(ns!==null||!Object.prototype.hasOwnProperty.call(this._attrs,local))return null;
    // Namespace-aware lookup does not lower-case the caller's local name.
    return this.getAttributeNode(local);
  }
  getAttributeNS(ns,local){
    ns=ns==null||ns===''?null:String(ns);local=String(local);
    return this._attributeRecords?(this._findAttributeNS(ns,local)?.value??null):ns===null&&Object.prototype.hasOwnProperty.call(this._attrs,local)?this._attrs[local]:null;
  }
  hasAttributeNS(ns,local){return this.getAttributeNS(ns,local)!==null;}
  setAttributeNS(ns,name,value){
    const q=__stasisQName(ns,name);value=String(value);
    if(q.uri===null&&!this._attributeRecords&&q.name===this._attributeName(q.name)){this.setAttribute(q.name,value);return;}
    const records=__stasisExpandAttributes(this),prior=this._findAttributeNS(q.uri,q.local);
    if(prior){
      // Update the existing Attr without replacing it or changing its
      // position; the namespace/local name key owns the record.
      // DOM 'set an attribute value' changes the value of an existing
      // namespace/local-name attribute; its original prefix and name stay.
      this._setAttributeRecord(prior,value);
    }else{
      const record={name:q.name,localName:q.local,namespaceURI:q.uri,prefix:q.prefix,value,node:null};
      records.push(record);this._syncAttributeName(q.name);this._attributeMutation(record,null,value);
    }
  }
  removeAttributeNS(ns,local){
    ns=ns==null||ns===''?null:String(ns);local=String(local);
    if(this._attributeRecords){const a=this._findAttributeNS(ns,local);if(a)this._removeAttributeRecord(a);}
    else if(ns===null&&Object.prototype.hasOwnProperty.call(this._attrs,local))this.removeAttribute(local);
  }
  _syncAttributeName(name){
    const a=this._attributeRecords.find(a=>a.name===name);
    if(a)this._attrs[name]=a.value;else delete this._attrs[name];
  }
  _setAttributeRecord(record,value){
    const old=record.value;record.value=value;
    this._syncAttributeName(record.name);this._attributeMutation(record,old,value);
  }
  _removeAttributeRecord(record){
    const i=this._attributeRecords.indexOf(record);
    if(i<0)return;
    this._attributeRecords.splice(i,1);
    __stasisDetachRecord(record);
    this._syncAttributeName(record.name);this._attributeMutation(record,record.value,null);
  }
  setAttribute(name, value) {
    name = this._attributeName(name);value=String(value);
    if(this._attributeRecords){
      const a=this._attributeRecords.find(a=>a.name===name);
      if(a){this._setAttributeRecord(a,value);return;}
      const record={name,localName:name,namespaceURI:null,prefix:null,value,node:null};
      this._attributeRecords.push(record);this._syncAttributeName(name);this._attributeMutation(record,null,value);return;
    }
    const old = name in this._attrs ? this._attrs[name] : null;
    this._attrs[name] = value;
    this._attributeMutation({name,localName:name,namespaceURI:null},old,value);
  }
  getAttribute(name) {
    name = this._attributeName(name);
    return name in this._attrs ? this._attrs[name] : null;
  }
  hasAttribute(name) { return this._attributeName(name) in this._attrs; }
  removeAttribute(name) {
    name = this._attributeName(name);
    if(this._attributeRecords){const a=this._attributeRecords.find(a=>a.name===name);if(a)this._removeAttributeRecord(a);return;}
    if (!(name in this._attrs)) return;
    const old = this._attrs[name];
    __stasisForgetAttr(this,name,old);
    delete this._attrs[name];
    this._attributeMutation({name,localName:name,namespaceURI:null},old,null);
  }
  _attributeMutation(record,old,value){
    const name=record.localName,ns=record.namespaceURI;
    // HTML-specific mutation semantics operate only on null-namespace
    // attributes. A namespaced attribute called "onclick" is not a handler.
    if(ns===null){
      if(name.startsWith('on')&&__stasisHandlerEvents.includes(name.slice(2))){
        if(value===null)setHandlerImpl(this,name.slice(2),null);
        else if(globalThis.__stasisFrameScriptAllowed!==false&&!this.ownerDocument?._detached){
          try{setHandlerImpl(this,name.slice(2),new Function('event',value));}catch(_){setHandlerImpl(this,name.slice(2),null);}
        }
      }
      if(name==='style')this._styleDecl._fromText(value??'');
      if(value!==null&&name==='value'&&'value' in this&&!this._valueDirty)this._value=value;
      if(name==='checked'&&'_checked' in this&&!this._checkedDirty)this._checked=value!==null;
      if(name==='selected'&&'_selected' in this)this._selected=value!==null;
    }
    queueMutation({type:'attributes',target:this,attributeName:name,attributeNamespace:ns,oldValue:old,addedNodes:[],removedNodes:[],previousSibling:null,nextSibling:null});
    this._attributeChanged(name,old,value,ns);
    if(ns===null){
      if(name==='src'&&old!==value&&this instanceof StasisHTMLImageElement)
        globalThis.__stasisImageSourceMutation?.(this);
      if(value!==null&&this.tagName==='SCRIPT'&&this.isConnected&&(name==='src'||name==='type'))__stasisPrepareDynamicScript(this);
      if(this.tagName==='LINK'&&(name==='href'||name==='rel')){
        if(value===null)this._stylesheetRequest=null;
        else if(this.isConnected&&old!==value){this._parserInserted=false;__stasisPrepareStylesheet(this);}
      }
    }
  }
  toggleAttribute(name, force) {
    const has = this.hasAttribute(name);
    if (force === true || (force === undefined && !has)) { this.setAttribute(name, ''); return true; }
    if (force === false || (force === undefined && has)) { this.removeAttribute(name); return false; }
    return has;
  }
  _attributeChanged(name, oldValue, newValue, namespace=null) {
    if (!this._isCustom) return;
    const observed = this.constructor.observedAttributes || [];
    if (observed.includes(name) && typeof this.attributeChangedCallback === 'function') {
      this.attributeChangedCallback(name, oldValue, newValue, namespace);
    }
  }
  getAttributeNames() { return this._attributeRecords?this._attributeRecords.map(a=>a.name):Object.keys(this._attrs); }
  hasAttributes() { return this.getAttributeNames().length!==0; }
  matches(selector) { return matchSelector(this, selector); }
  closest(selector) {
    let n = this;
    while (n && n.nodeType === 1) {
      if (matchSelector(n, selector, this)) return n;
      n = n.parentElement;
    }
    return null;
  }
  get outerHTML() { return serializeNode(this); }
  set outerHTML(html) {
    if (!this.parentNode) return;
    const nodes = parseHTML(String(html), this.ownerDocument, null);
    for (const node of nodes) this.parentNode.insertBefore(node, this);
    this.remove();
  }
  insertAdjacentHTML(position, html) {
    const nodes = parseHTML(String(html), this.ownerDocument, this.tagName);
    this._insertAdjacent(position, nodes);
  }
  insertAdjacentElement(position, el) { this._insertAdjacent(position, [el]); return el; }
  insertAdjacentText(position, text) { this._insertAdjacent(position, [new StasisText(text)]); }
  _insertAdjacent(position, nodes) {
    position = String(position).toLowerCase();
    if (position === 'beforebegin') {
      if (!this.parentNode) return;
      for (const n of nodes) this.parentNode.insertBefore(n, this);
    } else if (position === 'afterbegin') {
      const ref = this.firstChild;
      for (const n of nodes) this.insertBefore(n, ref);
    } else if (position === 'beforeend') {
      for (const n of nodes) this.appendChild(n);
    } else if (position === 'afterend') {
      if (!this.parentNode) return;
      const ref = this.nextSibling;
      for (const n of nodes) this.parentNode.insertBefore(n, ref);
    } else throw new Error('SyntaxError: invalid insertAdjacent position ' + position);
  }
  attachShadow(options) {
    if (this._shadowRoot) throw new Error('NotSupportedError: shadow root already attached');
    const mode = options && options.mode === 'closed' ? 'closed' : 'open';
    const root = new StasisDocumentFragment();
    root.host = this;
    root.mode = mode;
    root.ownerDocument = this.ownerDocument;
    this._shadowRoot = root;
    if (!__stasisSuppressMutations && __stasisInLayoutTree(this)) __stasisInvalidateLayout();
    return root;
  }
  get shadowRoot() {
    return this._shadowRoot && this._shadowRoot.mode === 'open' ? this._shadowRoot : null;
  }
  get assignedSlot() { return assignedSlotOf(this); }
  getHTML(options) {
    const serializable = options && options.serializableShadowRoots;
    return this._childNodes.map(n => serializeNode(n, serializable)).join('')
      + (serializable && this._shadowRoot
        ? '<template shadowrootmode="' + this._shadowRoot.mode + '">'
          + this._shadowRoot._childNodes.map(n => serializeNode(n, serializable)).join('')
          + '</template>'
        : '');
  }
  focus() {
    const doc = this.ownerDocument;
    if (doc) doc.activeElement = this;
    this.dispatchEvent(new StasisEvent('focus', { bubbles: false, composed: true }));
    this.dispatchEvent(new StasisEvent('focusin', { bubbles: true, composed: true }));
  }
  blur() {
    const doc = this.ownerDocument;
    if (doc && doc.activeElement === this) doc.activeElement = doc.body;
    this.dispatchEvent(new StasisEvent('blur', { bubbles: false, composed: true }));
    this.dispatchEvent(new StasisEvent('focusout', { bubbles: true, composed: true }));
  }
  click() {
    if (this.disabled) return;
    const proceed = this.dispatchEvent(new StasisEvent('click', { bubbles: true, cancelable: true, composed: true }));
    if (!proceed) return;
    if (this.tagName === 'A' && this.isConnected && this.hasAttributeNS(null,'href') && this.getAttributeNS(null,'href').includes('#') && !this.hasAttributeNS(null,'download') && (!this.target || this.target==='_self')) __stasisNavigateFragment(this.href);
    if (this.tagName === 'INPUT' && (this.type === 'checkbox' || this.type === 'radio')) {
      // checked already toggled by activation behaviour below in dispatch order
    }
    if ((this.tagName === 'BUTTON' || this.tagName === 'INPUT') && this.type === 'submit') {
      const form = this.form || this.closest('form');
      if (form) form.requestSubmit();
    }
    if ((this.tagName === 'BUTTON' || this.tagName === 'INPUT') && this.type === 'reset') {
      const form = this.form || this.closest('form');
      if (form) form.reset();
    }
  }
  get innerText() { return this.textContent; }
  set innerText(value) { this.textContent = value; }
  animate(keyframes,options){return new StasisAnimation(__stasisAnimationKey,new StasisKeyframeEffect(__stasisAnimationKey,this,keyframes,options));}
  getAnimations(options={}){
    if(options?.subtree)return Array.from(__stasisAnimationEffects).filter(a=>this.contains(a.effect?.target));
    return (__stasisAnimationTargets.get(this)||[]).slice();
  }
  // A dirty connected DOM is synchronously laid out by the native host
  // on the first geometry query; subsequent clean reads reuse the boxes.
  getBoundingClientRect() {
    __stasisEnsureLayout();
    const g = this.isConnected ? this._geometry : null;
    if (!g) return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0,
      toJSON() { return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; } };
    const rw = g.rectWidth !== undefined ? g.rectWidth : ((g.transform||g.transform3d)?0:g.width);
    const rh = g.rectHeight !== undefined ? g.rectHeight : ((g.transform||g.transform3d)?0:g.height);
    const [offsetX,offsetY]=__stasisRangeScroll(this);
    const x=g.x-offsetX,y=g.y-offsetY;
    const rect = { x, y, top:y, left:x, right:x+rw,bottom:y+rh,width:rw,height:rh };
    rect.toJSON = function () { return { x: rect.x, y: rect.y, top: rect.top, left: rect.left,
      right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }; };
    return rect;
  }
  getClientRects() {
    __stasisEnsureLayout();
    const g = this.isConnected ? this._geometry : null;
    return g && (g.width > 0 || g.height > 0) ? [this.getBoundingClientRect()] : [];
  }
  get offsetWidth() { __stasisEnsureLayout(); return this.isConnected && this._geometry ? Math.round(this._geometry.width) : 0; }
  get offsetHeight() { __stasisEnsureLayout(); return this.isConnected && this._geometry ? Math.round(this._geometry.height) : 0; }
  get clientWidth() { __stasisEnsureLayout(); return this.isConnected && this._geometry ? Math.round(this._geometry.clientWidth) : 0; }
  get clientHeight() { __stasisEnsureLayout(); return this.isConnected && this._geometry ? Math.round(this._geometry.clientHeight) : 0; }
  get scrollWidth() { __stasisEnsureLayout(); return this.isConnected && this._geometry ? Math.round(this._geometry.scrollWidth) : 0; }
  get scrollHeight() { __stasisEnsureLayout(); return this.isConnected && this._geometry ? Math.round(this._geometry.scrollHeight) : 0; }
  get offsetParent() {
    __stasisEnsureLayout();
    if (!this.isConnected || !this._geometry) return null;
    let node = this.parentNode;
    while (node && node.nodeType === 1) {
      const pos = node._computedStyle && node._computedStyle.position;
      if (pos && pos !== 'static') return node;
      if (node.tagName === 'BODY') return node;
      node = node.parentNode;
    }
    return null;
  }
  get offsetLeft() {
    __stasisEnsureLayout();
    if (!this.isConnected || !this._geometry) return 0;
    const parent = this.offsetParent;
    return Math.round(this._geometry.x - (parent && parent._geometry ? parent._geometry.x : 0));
  }
  get offsetTop() {
    __stasisEnsureLayout();
    if (!this.isConnected || !this._geometry) return 0;
    const parent = this.offsetParent;
    return Math.round(this._geometry.y - (parent && parent._geometry ? parent._geometry.y : 0));
  }
  get scrollTop() { __stasisEnsureLayout(); return Math.min(this._scrollTop||0,Math.max(0,this.scrollHeight-this.clientHeight)); }
  set scrollTop(v) { __stasisEnsureLayout(); this._scrollTop=Math.max(0,Math.min(Number(v)||0,this.scrollHeight-this.clientHeight)); __stasisScheduleLayoutObservers(); }
  get scrollLeft() { __stasisEnsureLayout(); return Math.min(this._scrollLeft||0,Math.max(0,this.scrollWidth-this.clientWidth)); }
  set scrollLeft(v) { __stasisEnsureLayout();this._scrollLeft=Math.max(0,Math.min(Number(v)||0,this.scrollWidth-this.clientWidth)); __stasisScheduleLayoutObservers(); }
  scrollTo(x,y) {
    if (x===null || typeof x==="object") {y=x?.top;x=x?.left;}
    const coordinate=v=>Number.isFinite(Number(v))?Number(v):0;
    if(x!==undefined)this.scrollLeft=coordinate(x);
    if(y!==undefined)this.scrollTop=coordinate(y);
  }
  scroll(x,y) { this.scrollTo(x,y); }
  scrollBy(x,y) {
    if (x===null || typeof x==="object") {y=x?.top;x=x?.left;}
    const delta=v=>Number.isFinite(Number(v))?Number(v):0;
    // This runtime's scroll model is instantaneous; the existing native
    // geometry-derived setters clamp both axes and schedule observers.
    this.scrollTo(this.scrollLeft+delta(x),this.scrollTop+delta(y));
  }
  scrollIntoView() { const r=this.getBoundingClientRect(); globalThis.scrollTo(globalThis.scrollX||0,r.top+(globalThis.scrollY||0)); }
}
class StasisHTMLElement extends StasisElement {
  get lang() { return this.getAttribute('lang') || ''; }
  set lang(v) { this.setAttribute('lang',v); }
  constructor() {
    super('div');
    // During a late upgrade, super() returns the already-parsed element.
    // The derived class's field initializers and constructor then run on
    // that exact object, rather than on a replacement or skipped prototype.
    const frame=__stasisCustomConstructionStack[__stasisCustomConstructionStack.length-1];
    if(frame&&!frame.used&&new.target===frame.ctor){frame.used=true;return frame.element;}
  }
  get title() { return this._attrs.title || ''; }
  set title(v) { this.setAttribute('title', v); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get tabIndex() { const v = parseInt(this._attrs.tabindex, 10); return isNaN(v) ? -1 : v; }
  set tabIndex(v) { this.setAttribute('tabindex', v); }
  get open() { return this.hasAttribute('open'); }
  set open(v) {
    const was = this.hasAttribute('open');
    if (v) this.setAttribute('open', ''); else this.removeAttribute('open');
    if (this.tagName === 'DETAILS' && was !== !!v) {
      this.dispatchEvent(new StasisEvent('toggle', { bubbles: false }));
    }
  }
  get returnValue() { return this._returnValue || ''; }
  set returnValue(v) { this._returnValue = String(v); }
  show() {
    if (this.tagName !== 'DIALOG') throw new Error('InvalidStateError: show on non-dialog');
    if (this.open) throw new Error('InvalidStateError: dialog already open');
    this.setAttribute('open', '');
  }
  showModal() {
    if (this.tagName !== 'DIALOG') throw new Error('InvalidStateError: showModal on non-dialog');
    if (this.open) throw new Error('InvalidStateError: dialog already open');
    this._modal = true;
    this.setAttribute('open', '');
  }
  close(returnValue) {
    if (this.tagName !== 'DIALOG' || !this.open) return;
    if (returnValue !== undefined) this._returnValue = String(returnValue);
    this._modal = false;
    this.removeAttribute('open');
    this.dispatchEvent(new StasisEvent('close', { bubbles: false }));
  }
  showPopover() {
    if (!this.hasAttribute('popover')) throw new Error('InvalidStateError: no popover attribute');
    if (this._popoverOpen) throw new Error('InvalidStateError: popover already showing');
    this._popoverOpen = true;
    this.dispatchEvent(new StasisEvent('beforetoggle', { bubbles: false }));
    this.dispatchEvent(new StasisEvent('toggle', { bubbles: false }));
  }
  hidePopover() {
    if (!this._popoverOpen) return;
    this._popoverOpen = false;
    this.dispatchEvent(new StasisEvent('beforetoggle', { bubbles: false }));
    this.dispatchEvent(new StasisEvent('toggle', { bubbles: false }));
  }
  togglePopover(force) {
    const next = force !== undefined ? !!force : !this._popoverOpen;
    if (next) this.showPopover(); else this.hidePopover();
    return next;
  }
}
function reflectString(el, attr) {
  return el._attrs[attr] || '';
}
// Form controls
class StasisFormControl extends StasisHTMLElement {
  get name() { return this._attrs.name || ''; }
  set name(v) { this.setAttribute('name', v); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get required() { return this.hasAttribute('required'); }
  set required(v) { if (v) this.setAttribute('required', ''); else this.removeAttribute('required'); }
  get form() { return this.closest('form'); }
  get willValidate() { return !this.disabled && this.type !== 'hidden' && this.type !== 'submit' && this.type !== 'reset' && this.type !== 'button'; }
  get validity() {
    const flags = { valueMissing: false, typeMismatch: false, patternMismatch: false, rangeUnderflow: false, rangeOverflow: false, tooShort: false, tooLong: false, stepMismatch: false, badInput: false, customError: !!this._customValidity, valid: true };
    if (!this.willValidate) return flags;
    const value = this.value === undefined || this.value === null ? '' : String(this.value);
    if (this.required) {
      if (this.type === 'checkbox' || this.type === 'radio') { if (!this.checked) flags.valueMissing = true; }
      else if (value === '') flags.valueMissing = true;
    }
    if (value !== '') {
      if (this.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) flags.typeMismatch = true;
      if (this.type === 'url' && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) flags.typeMismatch = true;
      if (this.type === 'number') {
        const n = Number(value);
        if (isNaN(n)) flags.badInput = true;
        else {
          if (this._attrs.min !== undefined && n < Number(this._attrs.min)) flags.rangeUnderflow = true;
          if (this._attrs.max !== undefined && n > Number(this._attrs.max)) flags.rangeOverflow = true;
        }
      }
      if (this._attrs.pattern) {
        try {
          if (!new RegExp('^(?:' + this._attrs.pattern + ')$').test(value)) flags.patternMismatch = true;
        } catch (e) { /* invalid pattern is ignored, as on the platform */ }
      }
      if (this._attrs.minlength && value.length < Number(this._attrs.minlength)) flags.tooShort = true;
      if (this._attrs.maxlength && value.length > Number(this._attrs.maxlength)) flags.tooLong = true;
    }
    flags.valid = !Object.keys(flags).some(k => k !== 'valid' && flags[k]);
    return flags;
  }
  get validationMessage() {
    if (this._customValidity) return this._customValidity;
    const v = this.validity;
    if (v.valid) return '';
    if (v.valueMissing) return 'Please fill out this field.';
    if (v.typeMismatch) return 'Please enter a valid value.';
    if (v.patternMismatch) return 'Please match the requested format.';
    return 'Invalid value.';
  }
  setCustomValidity(message) { this._customValidity = String(message || ''); }
  checkValidity() {
    const valid = this.validity.valid;
    if (!valid) this.dispatchEvent(new StasisEvent('invalid', { bubbles: false, cancelable: true }));
    return valid;
  }
  reportValidity() { return this.checkValidity(); }
}
class StasisHTMLInputElement extends StasisFormControl {
  constructor() {
    super();
    this._value = '';
    this._valueDirty = false;
    this._checked = false;
    this._checkedDirty = false;
    this._customValidity = '';
  }
  get type() { return (this._attrs.type || 'text').toLowerCase(); }
  set type(v) { this.setAttribute('type', v); }
  get value() {
    if ((this.type === 'checkbox' || this.type === 'radio') && this._value === '') return 'on';
    return this._value;
  }
  set value(v) {
    const next=String(v),previous=this.value;
    this._value=next;this._valueDirty=true;
    if(next!==previous&&__stasisHasTextSelection(this))__stasisSetTextSelection(this,next.length,next.length,'none',false);
  }
  get defaultValue() { return this._attrs.value || ''; }
  set defaultValue(v) { this.setAttribute('value', v); }
  get checked() { return !!this._checked; }
  set checked(v) {
    this._checked = !!v;
    this._checkedDirty = true;
    if (this._checked && this.type === 'radio' && this.name) {
      const root = rootOf(this);
      for (const el of descendants(root.nodeType === 9 ? root : root, [])) {
        if (el !== this && el.tagName === 'INPUT' && el.type === 'radio' && el.name === this.name) el._checked = false;
      }
    }
  }
  get defaultChecked() { return this.hasAttribute('checked'); }
  set defaultChecked(v) { if(v)this.setAttribute('checked','');else this.removeAttribute('checked'); }
  get placeholder() { return this._attrs.placeholder || ''; }
  set placeholder(v) { this.setAttribute('placeholder', v); }
  get readOnly() { return this.hasAttribute('readonly'); }
  set readOnly(v) { if (v) this.setAttribute('readonly', ''); else this.removeAttribute('readonly'); }
  click() {
    if (this.disabled) return;
    if (this.type === 'checkbox' || this.type === 'radio') {
      const before = this._checked;
      this.checked = this.type === 'radio' ? true : !before;
      const proceed = this.dispatchEvent(new StasisEvent('click', { bubbles: true, cancelable: true, composed: true }));
      if (!proceed) { this._checked = before; return; }
      this.dispatchEvent(new StasisEvent('input', { bubbles: true, composed: true }));
      this.dispatchEvent(new StasisEvent('change', { bubbles: true, composed: true }));
      return;
    }
    super.click();
  }
}
class StasisHTMLTextAreaElement extends StasisFormControl {
  constructor() { super(); this._value = ''; this._valueDirty = false; this._customValidity = ''; }
  get type() { return 'textarea'; }
  get value() { return this._valueDirty ? this._value : this.textContent; }
  set value(v) {
    const next=String(v),previous=this.value;
    this._value=next;this._valueDirty=true;
    if(next!==previous&&__stasisHasTextSelection(this))__stasisSetTextSelection(this,next.length,next.length,'none',false);
  }
  get defaultValue() { return this.textContent; }
  set defaultValue(v) { this.textContent = v; }
  get placeholder() { return this._attrs.placeholder || ''; }
  set placeholder(v) { this.setAttribute('placeholder', v); }
}
// Text control selection is measured in UTF-16 code units, like HTML's
// value APIs. It is independent of the document's DOM Range selection;
// password or textarea selections never become DOM text ranges.
function __stasisHasTextSelection(el) {
  return el.tagName==='TEXTAREA'||el.tagName==='INPUT'&&['text','search','url','tel','password'].includes(el.type);
}
function __stasisRequireTextSelection(el){
  if(!__stasisHasTextSelection(el))throw new DOMException('Text selection is not supported by this control type','InvalidStateError');
}
function __stasisSelectionIndex(value,length){return Math.min(Number(value)>>>0,length);}
function __stasisTextSelection(el){
  const length=el.value.length,end=Math.min(el._selectionEnd||0,length);
  return [Math.min(el._selectionStart||0,end),end,el._selectionDirection||'none'];
}
function __stasisSetTextSelection(el,start,end,direction,notify=true){
  const length=el.value.length,old=__stasisTextSelection(el);
  end=__stasisSelectionIndex(end,length);start=Math.min(__stasisSelectionIndex(start,length),end);
  direction=direction==='forward'||direction==='backward'?direction:'none';
  el._selectionStart=start;el._selectionEnd=end;el._selectionDirection=direction;
  if(notify&&(old[0]!==start||old[1]!==end||old[2]!==direction))
    setTimeout(()=>el.dispatchEvent(new StasisEvent('select',{bubbles:true})),0);
}
for(const proto of [StasisHTMLInputElement.prototype,StasisHTMLTextAreaElement.prototype]){
  Object.defineProperties(proto,{
    selectionStart:{configurable:true,enumerable:true,get(){return __stasisHasTextSelection(this)?__stasisTextSelection(this)[0]:null;},set(value){
      __stasisRequireTextSelection(this);const [,end,direction]=__stasisTextSelection(this),start=__stasisSelectionIndex(value,this.value.length);
      __stasisSetTextSelection(this,start,Math.max(start,end),direction);
    }},
    selectionEnd:{configurable:true,enumerable:true,get(){return __stasisHasTextSelection(this)?__stasisTextSelection(this)[1]:null;},set(value){
      __stasisRequireTextSelection(this);let [start,,direction]=__stasisTextSelection(this);
      __stasisSetTextSelection(this,start,value,direction);
    }},
    selectionDirection:{configurable:true,enumerable:true,get(){return __stasisHasTextSelection(this)?__stasisTextSelection(this)[2]:null;},set(value){
      __stasisRequireTextSelection(this);const [start,end]=__stasisTextSelection(this);__stasisSetTextSelection(this,start,end,String(value));
    }},
    setSelectionRange:{configurable:true,writable:true,value:function(start,end,direction='none'){
      if(arguments.length<2)throw new TypeError('setSelectionRange requires start and end');
      __stasisRequireTextSelection(this);__stasisSetTextSelection(this,start,end,String(direction));
    }},
    select:{configurable:true,writable:true,value:function(){
      if(__stasisHasTextSelection(this))__stasisSetTextSelection(this,0,this.value.length,'none');
    }}
  });
}
class StasisHTMLOptionElement extends StasisHTMLElement {
  constructor() { super(); this._selected = false; }
  get value() { return this._attrs.value !== undefined ? this._attrs.value : this.textContent.trim(); }
  set value(v) { this.setAttribute('value', v); }
  get text() { return this.textContent.trim(); }
  set text(v) { this.textContent = v; }
  get label() { return this._attrs.label || this.text; }
  get selected() { return !!this._selected; }
  set selected(v) {
    this._selected = !!v;
    const select = this.parentElement;
    if (select && select.tagName === 'SELECT' && !select.multiple && this._selected) {
      for (const opt of select.options) if (opt !== this) opt._selected = false;
    }
  }
  get defaultSelected() { return this.hasAttribute('selected'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get index() {
    const select = this.parentElement;
    return select ? select.options.indexOf(this) : -1;
  }
}
class StasisHTMLSelectElement extends StasisFormControl {
  constructor() { super(); this._customValidity = ''; }
  get type() { return this.multiple ? 'select-multiple' : 'select-one'; }
  get multiple() { return this.hasAttribute('multiple'); }
  set multiple(v) { if (v) this.setAttribute('multiple', ''); else this.removeAttribute('multiple'); }
  get options() { return descendants(this, []).filter(el => el.tagName === 'OPTION'); }
  get selectedOptions() { return this.options.filter(o => o.selected); }
  get selectedIndex() {
    const opts = this.options;
    const i = opts.findIndex(o => o.selected);
    if (i >= 0) return i;
    return opts.length && !this.multiple ? 0 : -1;
  }
  set selectedIndex(i) {
    this.options.forEach((o, idx) => { o._selected = idx === i; });
  }
  get value() {
    const opts = this.options;
    const sel = opts.find(o => o.selected) || (!this.multiple ? opts[0] : null);
    return sel ? sel.value : '';
  }
  set value(v) {
    let found = false;
    for (const opt of this.options) {
      const match = opt.value === String(v);
      opt._selected = match && (this.multiple || !found);
      if (match) found = true;
    }
  }
  add(option, before) {
    if (before) this.insertBefore(option, before);
    else this.appendChild(option);
  }
  remove(index) {
    const opt = this.options[index];
    if (opt) opt.remove();
  }
}
class StasisHTMLButtonElement extends StasisFormControl {
  constructor() { super(); this._customValidity = ''; }
  get type() { return (this._attrs.type || 'submit').toLowerCase(); }
  set type(v) { this.setAttribute('type', v); }
  get value() { return this._attrs.value || ''; }
  set value(v) { this.setAttribute('value', v); }
}
class StasisHTMLFormElement extends StasisHTMLElement {
  get elements() {
    return descendants(this, []).filter(el => ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'FIELDSET', 'OUTPUT'].includes(el.tagName));
  }
  get length() { return this.elements.length; }
  get action() { return this._attrs.action || ''; }
  set action(v) { this.setAttribute('action', v); }
  get method() { return (this._attrs.method || 'get').toLowerCase(); }
  set method(v) { this.setAttribute('method', v); }
  get noValidate() { return this.hasAttribute('novalidate'); }
  set noValidate(v) { if (v) this.setAttribute('novalidate', ''); else this.removeAttribute('novalidate'); }
  checkValidity() {
    let valid = true;
    for (const el of this.elements) {
      if (typeof el.checkValidity === 'function' && !el.checkValidity()) valid = false;
    }
    return valid;
  }
  reportValidity() { return this.checkValidity(); }
  requestSubmit() {
    if (!this.noValidate && !this.checkValidity()) return false;
    const proceed = this.dispatchEvent(new StasisEvent('submit', { bubbles: true, cancelable: true }));
    // No navigation in Stasis. Submission is recorded, not performed; the
    // host shell decides what a submit means.
    this._submitted = proceed;
    return proceed;
  }
  submit() { this._submitted = true; }
  reset() {
    const proceed = this.dispatchEvent(new StasisEvent('reset', { bubbles: true, cancelable: true }));
    if (!proceed) return;
    for (const el of this.elements) {
      if (el.tagName === 'INPUT') {
        el._value = el.defaultValue;
        el._valueDirty = false;
        el._checked = el.defaultChecked;
        el._checkedDirty = false;
      } else if (el.tagName === 'TEXTAREA') {
        el._value = el.defaultValue;
        el._valueDirty = false;
      } else if (el.tagName === 'SELECT') {
        for (const opt of el.options) opt._selected = opt.defaultSelected;
      }
    }
  }
}
class StasisHTMLAnchorElement extends StasisHTMLElement {
  get href() { return __stasisReflectURL(this,'href'); }
  set href(v) { this.setAttributeNS(null,'href',v); }
  _url() { try {return this.hasAttributeNS(null,'href')?new URL(this.href):null;}catch(_){return null;} }
  _urlPart(name) {return this._url()?.[name]||'';}
  _setURLPart(name,value) {
    const u=this._url();if(!u)return;
    let v=String(value);
    if(name==='protocol'){if(!v.endsWith(':'))v+=':';if(!/^[A-Za-z][A-Za-z0-9+.-]*:$/.test(v))return;}
    else if(name==='pathname'&&u.host&&!v.startsWith('/'))v='/'+v;
    else if(name==='search'&&v&&!v.startsWith('?'))v='?'+v;
    else if(name==='hash'&&v&&!v.startsWith('#'))v='#'+v;
    if(name==='hostname')u.host=v+(u.port?':'+u.port:'');
    else if(name==='port')u.host=u.hostname+(v?':'+v:'');
    else u[name]=v;
    this.href=u.protocol+(u.host?'//'+u.host:'')+u.pathname+u.search+u.hash;
  }
  get protocol(){return this._urlPart('protocol');} set protocol(v){this._setURLPart('protocol',v);}
  get host(){return this._urlPart('host');} set host(v){this._setURLPart('host',v);}
  get hostname(){return this._urlPart('hostname');} set hostname(v){this._setURLPart('hostname',v);}
  get port(){return this._urlPart('port');} set port(v){this._setURLPart('port',v);}
  get pathname(){return this._urlPart('pathname');} set pathname(v){this._setURLPart('pathname',v);}
  get search(){return this._urlPart('search');} set search(v){this._setURLPart('search',v);}
  get hash(){return this._urlPart('hash');} set hash(v){this._setURLPart('hash',v);}
  get origin(){return this._urlPart('origin');}
  get target() { return this._attrs.target || ''; }
  set target(v) { this.setAttribute('target', v); }
  get rel() { return this._attrs.rel || ''; }
  set rel(v) { this.setAttribute('rel', v); }
}
function __stasisReflectURL(el,attr) {
  const raw=el.getAttributeNS(null,attr); if(raw===null)return '';
  try {return new URL(raw, el.baseURI).href;} catch(_){return raw;}
}
class StasisHTMLScriptElement extends StasisHTMLElement {
  get src() { return __stasisReflectURL(this,'src'); }
  set src(v) { this.setAttributeNS(null,'src',v); }
  get type() { return this._attrs.type||''; } set type(v) { this.setAttribute('type',v); }
  get text() { return this.textContent; } set text(v) { this.textContent=String(v); }
  get async() { return this.hasAttribute('async'); } set async(v) { this.toggleAttribute('async',!!v); }
  get defer() { return this.hasAttribute('defer'); } set defer(v) { this.toggleAttribute('defer',!!v); }
  get noModule() { return this.hasAttributeNS(null,'nomodule'); } set noModule(v) { if(v)this.setAttributeNS(null,'nomodule','');else this.removeAttributeNS(null,'nomodule'); }
}
class StasisHTMLBaseElement extends StasisHTMLElement {
  get href() {
    const raw=this.getAttributeNS(null,'href');
    const fallback=this.ownerDocument?.URL||'about:blank';
    if(raw===null)return fallback;
    try { return new URL(raw,fallback).href; } catch (_) { return raw; }
  }
  set href(v) { this.setAttributeNS(null,'href',v); }
  get target() { return this._attrs.target||''; }
  set target(v) { this.setAttribute('target',v); }
}
class StasisHTMLStyleElement extends StasisHTMLElement {
  get sheet(){return __cssOwnerSheet(this);}
  get disabled(){return !!this.sheet?.disabled;}
  set disabled(value){const sheet=this.sheet;if(sheet)sheet.disabled=value;}
  get type(){return this.getAttribute('type')||'';} set type(v){this.setAttribute('type',v);}
  get media(){return this.getAttribute('media')||'';} set media(v){this.setAttribute('media',v);}
}
class StasisHTMLLinkElement extends StasisHTMLElement {
  get sheet(){return __cssOwnerSheet(this);}
  get disabled(){return !!this.sheet?.disabled;}
  set disabled(value){const sheet=this.sheet;if(sheet)sheet.disabled=value;}
  get href() { return __stasisReflectURL(this,'href'); } set href(v) { this.setAttributeNS(null,'href',v); }
  get rel() { return this.getAttributeNS(null,'rel')||''; } set rel(v) { this.setAttributeNS(null,'rel',v); }
  get as() { return this._attrs.as||''; } set as(v) { this.setAttribute('as',v); }
  get media() { return this._attrs.media||''; } set media(v) { this.setAttribute('media',v); }
  get integrity() { return this.getAttributeNS(null,'integrity')||''; } set integrity(v) { this.setAttributeNS(null,'integrity',v); }
  get crossOrigin() { return this.getAttribute('crossorigin'); } set crossOrigin(v) { this.setAttribute('crossorigin',v); }
}
class StasisHTMLImageElement extends StasisHTMLElement {
  get src() { return __stasisReflectURL(this,'src'); } set src(v) { this.setAttributeNS(null,'src',v); }
  get alt() { return this._attrs.alt||''; } set alt(v) { this.setAttribute('alt',v); }
  get width() { return this.clientWidth; } set width(v) { this.setAttribute('width',v); }
  get height() { return this.clientHeight; } set height(v) { this.setAttribute('height',v); }
}
// Media DOM identity and control state are independent of a decoder. Stasis
// has no media transport or playback backend: unsupported playback rejects,
// canPlayType returns empty, and no loaded/playing state is fabricated.
class StasisMediaError {
  constructor(code,message){this._code=code;this._message=message;}
  get code(){return this._code;}
  get message(){return this._message;}
}
class StasisTimeRanges {
  get length(){return 0;}
  start(){throw new DOMException('Time range index out of bounds','IndexSizeError');}
  end(){throw new DOMException('Time range index out of bounds','IndexSizeError');}
}
class StasisHTMLMediaElement extends StasisHTMLElement {
  constructor(){
    super();this._mediaTime=0;this._mediaVolume=1;this._mediaMuted=null;
    this._mediaRate=1;this._mediaDefaultRate=1;this._mediaError=null;
    this._mediaNetwork=0;this._mediaTimer=null;this._mediaCurrentSrc='';
  }
  get src(){return __stasisReflectURL(this,'src');}
  set src(v){this.setAttribute('src',v);}
  get currentSrc(){return this._mediaCurrentSrc;}
  get networkState(){return this._mediaNetwork;}
  get readyState(){return 0;}
  get duration(){return NaN;}
  get paused(){return true;}
  get seeking(){return false;}
  get ended(){return false;}
  get buffered(){return new StasisTimeRanges();}
  get played(){return new StasisTimeRanges();}
  get seekable(){return new StasisTimeRanges();}
  get error(){return this._mediaError;}
  get currentTime(){return this._mediaTime;}
  set currentTime(v){v=Number(v);if(!Number.isFinite(v))throw new TypeError('Non-finite media time');this._mediaTime=Math.max(0,v);}
  get volume(){return this._mediaVolume;}
  set volume(v){
    v=Number(v);if(!Number.isFinite(v))throw new TypeError('Non-finite volume');
    if(v<0||v>1)throw new DOMException('Volume outside [0,1]','IndexSizeError');
    if(v!==this._mediaVolume){this._mediaVolume=v;this._queueMediaEvent('volumechange');}
  }
  get muted(){return this._mediaMuted===null?this.defaultMuted:this._mediaMuted;}
  set muted(v){const b=!!v;const old=this.muted;this._mediaMuted=b;if(b!==old)this._queueMediaEvent('volumechange');}
  get playbackRate(){return this._mediaRate;}
  set playbackRate(v){this._setMediaRate('_mediaRate',v);}
  get defaultPlaybackRate(){return this._mediaDefaultRate;}
  set defaultPlaybackRate(v){this._setMediaRate('_mediaDefaultRate',v);}
  _setMediaRate(key,value){
    value=Number(value);if(!Number.isFinite(value))throw new TypeError('Non-finite playback rate');
    if(value!==this[key]){this[key]=value;this._queueMediaEvent('ratechange');}
  }
  get preload(){const v=(this.getAttribute('preload')||'').toLowerCase();return ['metadata','none','auto'].includes(v)?v:'auto';}
  set preload(v){this.setAttribute('preload',v);}
  get crossOrigin(){const v=this.getAttribute('crossorigin');return v===null?null:v.toLowerCase()==='use-credentials'?'use-credentials':'anonymous';}
  set crossOrigin(v){if(v===null)this.removeAttribute('crossorigin');else this.setAttribute('crossorigin',v);}
  canPlayType(){return '';}
  pause(){/* Already paused; there is no backend to start. */}
  play(){
    if(!this._mediaError&&!this._mediaTimer)this.load();
    return Promise.reject(new DOMException('Media playback is not supported by this runtime','NotSupportedError'));
  }
  load(){
    if(this._mediaTimer!==null)clearTimeout(this._mediaTimer);
    this._mediaTimer=null;this._mediaError=null;this._mediaCurrentSrc='';this._mediaTime=0;
    this._mediaNetwork=0;
    if(this.ownerDocument!==globalThis.document||globalThis.__stasisFrameScriptAllowed===false)return;
    const candidate=this.hasAttribute('src')?this.src:
      Array.from(this.children).find(c=>c.tagName==='SOURCE'&&c.hasAttribute('src'))?.src;
    if(!this.hasAttribute('src')&&!candidate)return;
    this._mediaCurrentSrc=candidate||'';this._mediaNetwork=2;
    // A single bounded task records the unsupported selection. It never
    // invokes a network resolver, fetches a URL or claims a decoded frame.
    this._mediaTimer=setTimeout(()=>{
      this._mediaTimer=null;this._mediaNetwork=3;
      this._mediaError=new StasisMediaError(4,'No supported media decoder');
      this.dispatchEvent(new StasisEvent('error'));
    },0);
  }
  _queueMediaEvent(type){
    if(this.ownerDocument===globalThis.document&&globalThis.__stasisFrameScriptAllowed!==false)
      setTimeout(()=>this.dispatchEvent(new StasisEvent(type)),0);
  }
  _attributeChanged(name,oldValue,newValue){
    super._attributeChanged(name,oldValue,newValue);
    if(name==='src'&&oldValue!==newValue&&!__stasisSuppressMutations&&this.ownerDocument===globalThis.document)this.load();
  }
}
for(const [name,attr] of [['autoplay','autoplay'],['controls','controls'],['loop','loop'],['defaultMuted','muted']]){
  Object.defineProperty(StasisHTMLMediaElement.prototype,name,{configurable:true,enumerable:true,
    get(){return this.hasAttribute(attr);},set(v){this.toggleAttribute(attr,!!v);}});
}
for(const type of ['play','pause','playing','waiting','seeking','seeked','timeupdate','durationchange','ratechange','volumechange','ended','loadstart','loadedmetadata','loadeddata','canplay','canplaythrough','progress','stalled','suspend','emptied']){
  Object.defineProperty(StasisHTMLMediaElement.prototype,'on'+type,{configurable:true,enumerable:true,
    get(){return this._onHandlers?.[type]||null;},set(fn){setHandlerImpl(this,type,fn);}});
}
for(const [ctor,constants] of [[StasisMediaError,{MEDIA_ERR_ABORTED:1,MEDIA_ERR_NETWORK:2,MEDIA_ERR_DECODE:3,MEDIA_ERR_SRC_NOT_SUPPORTED:4}],
  [StasisHTMLMediaElement,{NETWORK_EMPTY:0,NETWORK_IDLE:1,NETWORK_LOADING:2,NETWORK_NO_SOURCE:3,HAVE_NOTHING:0,HAVE_METADATA:1,HAVE_CURRENT_DATA:2,HAVE_FUTURE_DATA:3,HAVE_ENOUGH_DATA:4}]]){
  for(const [name,value] of Object.entries(constants)){
    Object.defineProperty(ctor,name,{value,enumerable:true});
    Object.defineProperty(ctor.prototype,name,{value,enumerable:true});
  }
}
class StasisHTMLAudioElement extends StasisHTMLMediaElement {}
class StasisHTMLVideoElement extends StasisHTMLMediaElement {
  get poster(){return __stasisReflectURL(this,'poster');}
  set poster(v){this.setAttribute('poster',v);}
  get width(){return Math.max(0,parseInt(this.getAttribute('width'),10)||0);}
  set width(v){this.setAttribute('width',Number(v)>>>0);}
  get height(){return Math.max(0,parseInt(this.getAttribute('height'),10)||0);}
  set height(v){this.setAttribute('height',Number(v)>>>0);}
  get videoWidth(){return 0;}
  get videoHeight(){return 0;}
  get playsInline(){return this.hasAttribute('playsinline');}
  set playsInline(v){this.toggleAttribute('playsinline',!!v);}
}
class StasisHTMLSourceElement extends StasisHTMLElement {
  get src(){return __stasisReflectURL(this,'src');}
  set src(v){this.setAttribute('src',v);}
  get type(){return this.getAttribute('type')||'';}
  set type(v){this.setAttribute('type',v);}
}
class StasisSVGAnimatedString {
  constructor(element,attribute) {
    if (!(element instanceof StasisSVGElement)) throw new TypeError('Illegal constructor');
    this._element=element;this._attribute=attribute;
  }
  get baseVal() { return this._element.getAttribute(this._attribute) ?? (this._attribute==='href' ? (this._element.getAttribute('xlink:href')||'') : ''); }
  set baseVal(v) { this._element.setAttribute(this._attribute,String(v)); }
  get animVal() { return this.baseVal; } // No SVG animations are executed.
}
class StasisSVGElement extends StasisElement {
  constructor() { super('svg'); this.namespaceURI='http://www.w3.org/2000/svg'; }
  get className() {
    if (!this._animatedClass) this._animatedClass=new StasisSVGAnimatedString(this,'class');
    return this._animatedClass;
  }
  get ownerSVGElement() {
    let n=this.parentElement;while(n){if(n instanceof StasisSVGSVGElement)return n;n=n.parentElement;}return null;
  }
  get viewportElement() { return this.ownerSVGElement; }
}
// Legacy SVG affine geometry objects. These are standalone math values, not
// a claim that SVG rendering or element-to-screen CTM is implemented.
function __stasisSVGFinite(value) {
  const number=Number(value);if(!Number.isFinite(number))throw new TypeError('Non-finite SVG geometry value');return number;
}
class StasisSVGMatrix {
  #v;
  constructor(a=1,b=0,c=0,d=1,e=0,f=0){this.#v=[a,b,c,d,e,f].map(__stasisSVGFinite);}
  get [Symbol.toStringTag](){return 'SVGMatrix';}
  get a(){return this.#v[0]} set a(v){this.#v[0]=__stasisSVGFinite(v)}
  get b(){return this.#v[1]} set b(v){this.#v[1]=__stasisSVGFinite(v)}
  get c(){return this.#v[2]} set c(v){this.#v[2]=__stasisSVGFinite(v)}
  get d(){return this.#v[3]} set d(v){this.#v[3]=__stasisSVGFinite(v)}
  get e(){return this.#v[4]} set e(v){this.#v[4]=__stasisSVGFinite(v)}
  get f(){return this.#v[5]} set f(v){this.#v[5]=__stasisSVGFinite(v)}
  multiply(matrix){
    if(!(matrix instanceof StasisSVGMatrix))throw new TypeError('Expected an SVGMatrix');
    const [a,b,c,d,e,f]=this.#v,[g,h,i,j,k,l]=matrix.#v;
    return new StasisSVGMatrix(a*g+c*h,b*g+d*h,a*i+c*j,b*i+d*j,a*k+c*l+e,b*k+d*l+f);
  }
  inverse(){const [a,b,c,d,e,f]=this.#v,det=a*d-b*c;if(det===0)throw new StasisDOMException('Matrix is not invertible','InvalidStateError');
    return new StasisSVGMatrix(d/det,-b/det,-c/det,a/det,(c*f-d*e)/det,(b*e-a*f)/det);}
  translate(x,y){return this.multiply(new StasisSVGMatrix(1,0,0,1,__stasisSVGFinite(x),__stasisSVGFinite(y)));}
  scale(factor){return this.scaleNonUniform(factor,factor);}
  scaleNonUniform(x,y){return this.multiply(new StasisSVGMatrix(__stasisSVGFinite(x),0,0,__stasisSVGFinite(y),0,0));}
  rotate(degrees){const a=__stasisSVGFinite(degrees)*Math.PI/180;return this.multiply(new StasisSVGMatrix(Math.cos(a),Math.sin(a),-Math.sin(a),Math.cos(a),0,0));}
  rotateFromVector(x,y){x=__stasisSVGFinite(x);y=__stasisSVGFinite(y);if(!x||!y)throw new StasisDOMException('Invalid rotation vector','InvalidAccessError');return this.rotate(Math.atan2(y,x)*180/Math.PI);}
  flipX(){return this.scaleNonUniform(-1,1);}
  flipY(){return this.scaleNonUniform(1,-1);}
  skewX(degrees){return this.multiply(new StasisSVGMatrix(1,0,Math.tan(__stasisSVGFinite(degrees)*Math.PI/180),1,0,0));}
  skewY(degrees){return this.multiply(new StasisSVGMatrix(1,Math.tan(__stasisSVGFinite(degrees)*Math.PI/180),0,1,0,0));}
}
class StasisSVGPoint {
  #x=0;#y=0;
  constructor(x=0,y=0){this.x=x;this.y=y;}
  get [Symbol.toStringTag](){return 'SVGPoint';}
  get x(){return this.#x} set x(v){this.#x=__stasisSVGFinite(v)}
  get y(){return this.#y} set y(v){this.#y=__stasisSVGFinite(v)}
  matrixTransform(matrix){if(!(matrix instanceof StasisSVGMatrix))throw new TypeError('Expected an SVGMatrix');return new StasisSVGPoint(matrix.a*this.x+matrix.c*this.y+matrix.e,matrix.b*this.x+matrix.d*this.y+matrix.f);}
}
class StasisSVGSVGElement extends StasisSVGElement {
  createSVGMatrix(){return new StasisSVGMatrix();}
  createSVGPoint(){return new StasisSVGPoint();}
}
class StasisSVGAElement extends StasisSVGElement {
  get href() {
    if (!this._animatedHref) this._animatedHref=new StasisSVGAnimatedString(this,'href');
    return this._animatedHref;
  }
  get target() {
    if (!this._animatedTarget) this._animatedTarget=new StasisSVGAnimatedString(this,'target');
    return this._animatedTarget;
  }
}
class StasisHTMLIFrameElement extends StasisHTMLElement {
  get src() { return __stasisReflectURL(this,'src'); }
  set src(v) { this.setAttributeNS(null,'src',v); }
  get name() { return this._attrs.name || ''; }
  set name(v) { this.setAttribute('name',v); }
  get srcdoc() { return this.getAttributeNS(null,'srcdoc') || ''; }
  set srcdoc(v) { this.setAttributeNS(null,'srcdoc',v); }
  // There is no child DOM alias. An explicitly approved isolated srcdoc
  // may expose a restricted write-only root-class facade instead.
  get contentDocument() { return globalThis.__stasisFrameDocument?.(this) || null; }
  get contentWindow() { return globalThis.__stasisFrameWindow?.(this) || null; }
}
class StasisHTMLSlotElement extends StasisHTMLElement {
  get name() { return this._attrs.name || ''; }
  set name(v) { this.setAttribute('name', v); }
  assignedNodes(options) {
    const root = rootOf(this);
    if (!root || root.nodeType !== 11 || !root.host) return [];
    const assigned = root.host._childNodes.filter(n => {
      const slotName = n.nodeType === 1 ? (n._attrs.slot || '') : '';
      return slotName === this.name;
    });
    if (!assigned.length && options && options.flatten) return this._childNodes.slice();
    return assigned;
  }
  assignedElements(options) { return this.assignedNodes(options).filter(n => n.nodeType === 1); }
}
function assignedSlotOf(node) {
  const parent = node.parentNode;
  if (!parent || parent.nodeType !== 1 || !parent._shadowRoot) return null;
  const name = node.nodeType === 1 ? (node._attrs.slot || '') : '';
  const slots = descendants(parent._shadowRoot, [])
    .filter(el => el.tagName === 'SLOT' && (el._attrs.name || '') === name);
  return slots[0] || null;
}
class StasisFormData {
  constructor(form) {
    this._pairs = [];
    if (form) {
      for (const el of form.elements) {
        if (!el.name || el.disabled) continue;
        if (el.tagName === 'INPUT') {
          if (el.type === 'submit' || el.type === 'reset' || el.type === 'button' || el.type === 'file') continue;
          if ((el.type === 'checkbox' || el.type === 'radio') && !el.checked) continue;
          this._pairs.push([el.name, el.value]);
        } else if (el.tagName === 'SELECT') {
          for (const opt of el.selectedOptions.length ? el.selectedOptions : (el.multiple ? [] : el.options.slice(0, 1))) {
            this._pairs.push([el.name, opt.value]);
          }
        } else if (el.tagName === 'TEXTAREA') {
          this._pairs.push([el.name, el.value]);
        }
      }
    }
  }
  append(name, value) { this._pairs.push([String(name), String(value)]); }
  set(name, value) { this.delete(name); this._pairs.push([String(name), String(value)]); }
  get(name) { const p = this._pairs.find(x => x[0] === String(name)); return p ? p[1] : null; }
  getAll(name) { return this._pairs.filter(x => x[0] === String(name)).map(x => x[1]); }
  has(name) { return this._pairs.some(x => x[0] === String(name)); }
  delete(name) { this._pairs = this._pairs.filter(x => x[0] !== String(name)); }
  entries() { return this._pairs.slice()[Symbol.iterator](); }
  keys() { return this._pairs.map(p => p[0])[Symbol.iterator](); }
  values() { return this._pairs.map(p => p[1])[Symbol.iterator](); }
  [Symbol.iterator]() { return this.entries(); }
  forEach(fn) { for (const p of this._pairs) fn(p[1], p[0], this); }
}

// ---- Selectors ----
// Compound selectors: tag, *, #id, .class, [attr], [attr=v], [attr*=v],
// [attr^=v], [attr$=v], [attr~=v], [attr|=v] with optional i flag,
// :first-child, :last-child, :nth-child(an+b), :nth-last-child,
// :first-of-type, :last-of-type, :nth-of-type, :only-child, :empty, :root,
// :checked, :disabled, :enabled, :required, :not(compound), :is(list),
// :has(relative) basics. Combinators: descendant, child >, adjacent +,
// general sibling ~. Comma groups.
function splitSelectorGroups(selector) {
  const groups = [];
  let depth = 0, quote = null, current = '';
  for (const ch of String(selector)) {
    if (quote) { current += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === '[' || ch === '(') depth++;
    if (ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) { groups.push(current); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) groups.push(current);
  return groups;
}
function parseComplexSelector(group) {
  // Returns [{compound, combinator}] left to right; combinator links this
  // compound to the previous one.
  const parts = [];
  let i = 0;
  const s = group.trim();
  let combinator = null;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    if (s[i] === '>' || s[i] === '+' || s[i] === '~') {
      combinator = s[i];
      i++;
      continue;
    }
    const start = i;
    let depth = 0, quote = null;
    while (i < s.length) {
      const ch = s[i];
      if (quote) { if (ch === quote) quote = null; i++; continue; }
      if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
      if (ch === '[' || ch === '(') depth++;
      else if (ch === ']' || ch === ')') depth--;
      else if (depth === 0 && (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~')) break;
      i++;
    }
    const compound = s.slice(start, i);
    if (compound) {
      parts.push({ compound, combinator: parts.length === 0 ? null : (combinator || ' ') });
      combinator = null;
    }
  }
  return parts;
}
function parseNth(expr) {
  expr = String(expr).trim().toLowerCase().replace(/\s+/g, '');
  if (expr === 'odd') return { a: 2, b: 1 };
  if (expr === 'even') return { a: 2, b: 0 };
  const m = expr.match(/^([+-]?\d*)n([+-]\d+)?$/);
  if (m) {
    let a = m[1];
    a = a === '' || a === '+' ? 1 : a === '-' ? -1 : parseInt(a, 10);
    return { a, b: m[2] ? parseInt(m[2], 10) : 0 };
  }
  const n = parseInt(expr, 10);
  return isNaN(n) ? null : { a: 0, b: n };
}
function nthMatches(index1, nth) {
  if (!nth) return false;
  if (nth.a === 0) return index1 === nth.b;
  const diff = index1 - nth.b;
  return diff % nth.a === 0 && diff / nth.a >= 0;
}
function elementSiblings(el) {
  return el.parentNode ? el.parentNode._childNodes.filter(n=>n.nodeType===1) : [el];
}
function matchCompound(el, compound, scope) {
  if (!el) return false;
  // A non-Element scoping root (DocumentFragment/ShadowRoot) can anchor
  // a relative child/descendant selector, but cannot match a type/class.
  if (el.nodeType !== 1) return el === scope && compound.toLowerCase() === ':scope';
  let rest = compound;
  const tagMatch = rest.match(/^(\*|[a-zA-Z][\w-]*)/);
  if (tagMatch) {
    if (tagMatch[1] !== '*' && el.tagName !== (el.namespaceURI==='http://www.w3.org/1999/xhtml'?tagMatch[1].toUpperCase():tagMatch[1])) return false;
    rest = rest.slice(tagMatch[1].length);
  }
  while (rest.length) {
    let m;
    if ((m = rest.match(/^#([\w-]+)/))) {
      if (el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if ((m = rest.match(/^\.([\w-]+)/))) {
      if (!__stasisClassTokens(el).includes(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const end = rest.indexOf(']');
      if (end < 0) return false;
      const inner = rest.slice(1, end).trim();
      const am = inner.match(/^([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*([isIS])?)?$/);
      if (!am) return false;
      const name = am[1];
      const actual = el.getAttributeNS(null,el._attributeName(name));
      if (actual === null) return false;
      if (am[2]) {
        let expected = am[3] !== undefined ? am[3] : am[4] !== undefined ? am[4] : am[5];
        let value = actual;
        if (am[6] && am[6].toLowerCase() === 'i') { value = value.toLowerCase(); expected = expected.toLowerCase(); }
        if (am[2] === '=' && value !== expected) return false;
        if (am[2] === '*=' && !value.includes(expected)) return false;
        if (am[2] === '^=' && !value.startsWith(expected)) return false;
        if (am[2] === '$=' && !value.endsWith(expected)) return false;
        if (am[2] === '~=' && !value.split(/\s+/).includes(expected)) return false;
        if (am[2] === '|=' && !(value === expected || value.startsWith(expected + '-'))) return false;
      }
      rest = rest.slice(end + 1);
    } else if (rest[0] === ':') {
      const pm = rest.match(/^:([\w-]+)(?:\(([^)]*)\))?/);
      if (!pm) return false;
      const pseudo = pm[1].toLowerCase();
      const arg = pm[2];
      const siblings = elementSiblings(el);
      const index = siblings.indexOf(el);
      const ofType = siblings.filter(s => s.tagName === el.tagName);
      const typeIndex = ofType.indexOf(el);
      let ok = true;
      switch (pseudo) {
        case 'first-child': ok = index === 0; break;
        case 'last-child': ok = index === siblings.length - 1; break;
        case 'only-child': ok = siblings.length === 1; break;
        case 'nth-child': ok = nthMatches(index + 1, parseNth(arg)); break;
        case 'nth-last-child': ok = nthMatches(siblings.length - index, parseNth(arg)); break;
        case 'first-of-type': ok = typeIndex === 0; break;
        case 'last-of-type': ok = typeIndex === ofType.length - 1; break;
        case 'only-of-type': ok = ofType.length === 1; break;
        case 'nth-of-type': ok = nthMatches(typeIndex + 1, parseNth(arg)); break;
        case 'nth-last-of-type': ok = nthMatches(ofType.length - typeIndex, parseNth(arg)); break;
        case 'empty': ok = el._childNodes.every(c => c.nodeType === 8 || (c.nodeType === 3 && c.data === '')); break;
        case 'root': ok = el.ownerDocument && el === el.ownerDocument.documentElement; break;
        case 'scope': ok = el === scope; break;
        case 'checked': ok = !!el.checked || !!el.selected; break;
        case 'disabled': ok = !!el.disabled; break;
        case 'enabled': ok = el.disabled === false; break;
        case 'required': ok = !!el.required; break;
        case 'not': ok = !splitSelectorGroups(arg || '').some(g => matchSelector(el, g, scope)); break;
        case 'is': case 'where': ok = splitSelectorGroups(arg || '').some(g => matchSelector(el, g, scope)); break;
        case 'has': {
          const rel = (arg || '').trim();
          if (rel.startsWith('>')) ok = el._childNodes.some(c => c.nodeType===1&&matchSelector(c, rel.slice(1).trim(), el));
          else if (rel.startsWith('+')) ok = !!el.nextElementSibling && matchSelector(el.nextElementSibling, rel.slice(1).trim(), el);
          else ok = queryAll(el, rel).length > 0;
          break;
        }
        case 'link': ok = el.tagName === 'A' && el.hasAttributeNS(null,'href'); break;
        default: ok = false;
      }
      if (!ok) return false;
      rest = rest.slice(pm[0].length);
    } else return false;
  }
  return true;
}
function matchComplex(el, parts, index, scope) {
  if (!matchCompound(el, parts[index].compound, scope)) return false;
  if (index === 0) return true;
  const combinator = parts[index].combinator || ' ';
  if (combinator === '>') {
    return !!el.parentNode && matchComplex(el.parentNode, parts, index - 1, scope);
  }
  if (combinator === '+') {
    return !!el.previousElementSibling && matchComplex(el.previousElementSibling, parts, index - 1, scope);
  }
  if (combinator === '~') {
    let sib = el.previousElementSibling;
    while (sib) {
      if (matchComplex(sib, parts, index - 1, scope)) return true;
      sib = sib.previousElementSibling;
    }
    return false;
  }
  let ancestor = el.parentNode;
  while (ancestor) {
    if (matchComplex(ancestor, parts, index - 1, scope)) return true;
    ancestor = ancestor.parentNode;
  }
  return false;
}
function matchSelector(el, selector, scope=el) {
  for (const group of splitSelectorGroups(selector)) {
    const parts = parseComplexSelector(group);
    if (parts.length && matchComplex(el, parts, parts.length - 1, scope)) return true;
  }
  return false;
}
function queryAll(root, selector) {
  const groups = splitSelectorGroups(selector).map(parseComplexSelector).filter(p => p.length);
  if (!groups.length) return [];
  const scope = root.nodeType === 9 ? root.documentElement : root;
  return descendants(root, []).filter(el => groups.some(parts => matchComplex(el, parts, parts.length - 1, scope)));
}

// BEGIN GENERATED WEBREF SIMPLE REFLECTION
// WHATWG HTML Standard via W3C Webref: 97c84578ed5d97147e56ea64e23a07ae03a24532
// See tools/generate-html-reflection.py and docs/upstream-webidl.md.
const __stasisSimpleHTMLReflection = [
  ["HTMLHtmlElement",["html"],[["version","version","string"]]],
  ["HTMLHeadElement",["head"],[]],
  ["HTMLMetaElement",["meta"],[["name","name","string"],["httpEquiv","http-equiv","string"],["content","content","string"],["media","media","string"],["scheme","scheme","string"]]],
  ["HTMLHeadingElement",["h1","h2","h3","h4","h5","h6"],[["align","align","string"]]],
  ["HTMLParagraphElement",["p"],[["align","align","string"]]],
  ["HTMLBRElement",["br"],[["clear","clear","string"]]],
  ["HTMLHRElement",["hr"],[["align","align","string"],["color","color","string"],["noShade","noshade","boolean"],["size","size","string"],["width","width","string"]]],
  ["HTMLDivElement",["div"],[["align","align","string"]]],
  ["HTMLSpanElement",["span"],[]],
  ["HTMLDataElement",["data"],[["value","value","string"]]],
  ["HTMLTimeElement",["time"],[["dateTime","datetime","string"]]],
  ["HTMLPictureElement",["picture"],[]],
  ["HTMLUListElement",["ul"],[["compact","compact","boolean"],["type","type","string"]]],
  ["HTMLMenuElement",["menu"],[["compact","compact","boolean"]]],
  ["HTMLDListElement",["dl"],[["compact","compact","boolean"]]],
  ["HTMLDirectoryElement",["dir"],[["compact","compact","boolean"]]],
  ["HTMLFontElement",["font"],[["color","color","legacy-string"],["face","face","string"],["size","size","string"]]],
];
// END GENERATED WEBREF SIMPLE REFLECTION

// ---- Custom elements ----
const __stasisCustomElements = {};
const __stasisCustomWaiters = {};
const __stasisCustomConstructionStack = [];
function __stasisUpgradeElement(el,ctor){
  if(el._isCustom||el._customElementFailed||el.ownerDocument!==globalThis.document)return;
  Object.setPrototypeOf(el,ctor.prototype);
  const frame={element:el,ctor,used:false};__stasisCustomConstructionStack.push(frame);
  try{
    if(Reflect.construct(ctor,[])!==el||!frame.used)throw new TypeError('Custom element constructor failed to initialize the upgraded element');
  }catch(error){
    el._customElementFailed=true;
    console.error('Custom element upgrade failed:',String(error));
    return;
  }finally{__stasisCustomConstructionStack.pop();}
  el._isCustom=true;
  const observed=ctor.observedAttributes||[];
  for(const attr of observed){
    if(el.hasAttribute(attr)&&typeof el.attributeChangedCallback==='function')el.attributeChangedCallback(attr,null,el.getAttribute(attr));
  }
  if(el.isConnected)fireConnected(el);
}
function defineCustomElement(name, ctor) {
  name = String(name).toLowerCase();
  if (!name.includes('-')) throw new Error('SyntaxError: custom element name must contain a hyphen: ' + name);
  if (__stasisCustomElements[name]) throw new Error('NotSupportedError: custom element already defined: ' + name);
  __stasisCustomElements[name] = ctor;
  const waiters = __stasisCustomWaiters[name] || [];
  delete __stasisCustomWaiters[name];
  for (const resolve of waiters) resolve(ctor);
  // Upgrade actual existing nodes, including pre-parsed custom elements
  // inside shadow roots, while leaving template contents inert.
  if(globalThis.document){
    const walk=root=>{
      for(const el of root._childNodes.filter(c=>c.nodeType===1)){
        if(el.localName===name&&!el._isCustom)__stasisUpgradeElement(el,ctor);
        walk(el);
        if(el._shadowRoot)walk(el._shadowRoot);
      }
    };
    walk(globalThis.document);
  }
}
// Simple HTML interfaces are realm-local, not shared across browsing contexts.
// Use a private creation key and genuine brand: an ordinary JS object cannot
// invoke a WebIDL accessor by borrowing its prototype. Existing parser,
// document create/import/clone and native transfer all go through the factory.
const __stasisSimpleHTMLFactories=(()=>{
const key=Symbol('internal HTML element creation'),factories=Object.create(null);
for(const [name,tags,members] of __stasisSimpleHTMLReflection){
  const branded=new WeakSet();
  const Klass=({[name]:class extends StasisHTMLElement{
    constructor(token){
      if(token!==key)throw new TypeError('Illegal constructor');
      super();
      branded.add(this);
    }
  }})[name];
  const proto=Klass.prototype;
  Object.defineProperty(proto,Symbol.toStringTag,{value:name,configurable:true});
  for(const [property,attribute,kind] of members){
    const brandCheck=element=>{if(!branded.has(element))throw new TypeError('Illegal invocation');};
    // Generated HTML reflection always refers to the null namespace,
    // even when a duplicate qualified name exists in another namespace.
    const get=element=>StasisElement.prototype.getAttributeNS.call(element,null,attribute);
    Object.defineProperty(proto,property,{enumerable:true,configurable:true,
      get(){brandCheck(this);const value=get(this);return kind==='boolean'?value!==null:value??'';},
      set(value){brandCheck(this);
        if(kind==='boolean'){
          if(value)StasisElement.prototype.setAttributeNS.call(this,null,attribute,'');
          else StasisElement.prototype.removeAttributeNS.call(this,null,attribute);
        }else StasisElement.prototype.setAttributeNS.call(this,null,attribute,kind==='legacy-string'&&value===null?'':`${value}`);
      },
    });
  }
  Object.defineProperty(globalThis,name,{value:Klass,writable:true,configurable:true});
  for(const tag of tags)factories[tag.toUpperCase()]=()=>new Klass(key);
}
return Object.freeze(factories);
})();
const __stasisElementClasses = {
  INPUT: StasisHTMLInputElement,
  TEXTAREA: StasisHTMLTextAreaElement,
  SELECT: StasisHTMLSelectElement,
  OPTION: StasisHTMLOptionElement,
  BUTTON: StasisHTMLButtonElement,
  FORM: StasisHTMLFormElement,
  A: StasisHTMLAnchorElement,
  IFRAME: StasisHTMLIFrameElement,
  SCRIPT: StasisHTMLScriptElement,
  STYLE: StasisHTMLStyleElement,
  LINK: StasisHTMLLinkElement,
  BASE: StasisHTMLBaseElement,
  IMG: StasisHTMLImageElement,
  AUDIO: StasisHTMLAudioElement,
  VIDEO: StasisHTMLVideoElement,
  SOURCE: StasisHTMLSourceElement,
  SLOT: StasisHTMLSlotElement,
};
function createElementInternal(tag, doc) {
  const lower = String(tag).toLowerCase();
  const upper = lower.toUpperCase();
  let el;
  const ctor = doc && doc._detached ? null : __stasisCustomElements[lower];
  if (ctor) {
    el = Reflect.construct(ctor, []);
    if (!el._attrs) { el._attrs = Object.create(null); }
    if (!el._childNodes) { el._childNodes = []; el._listeners = {}; el.nodeType = 1; el.parentNode = null; }
    initElementFields(el, lower, doc || null);
    el._isCustom = true;
    if (!('_connectedFired' in el)) el._connectedFired = false;
    if (!('_shadowRoot' in el)) el._shadowRoot = null;
    setOwnerDocumentDeep(el, doc || null);
    return el;
  }
  const factory = __stasisSimpleHTMLFactories[upper];
  const Klass = __stasisElementClasses[upper] || StasisHTMLElement;
  el = factory ? factory() : new Klass();
  initElementFields(el, lower, doc || null);
  el._isCustom = false;
  el._connectedFired = false;
  el._shadowRoot = null;
  return el;
}

// ---- HTML parser ----
// Documented subset: raw-text script/style, RCDATA textarea/title, void
// elements, optional end-tag inference for p/li/dt/dd/tr/td/th/option/
// optgroup/thead/tbody/tfoot/head/body, implied tbody, entities named and
// numeric, comments as comment nodes, doctype skipped, duplicate attributes
// first-wins, misnested end tags pop to the matching open element (no
// adoption-agency reconstruction), self-closing slash on non-void elements
// ignored as in HTML. Foreign content (SVG/MathML) parses as generic
// elements with case preserved only where the source used it in attributes.
const OPTIONAL_CLOSE = {
  LI: ['LI'], DT: ['DT', 'DD'], DD: ['DT', 'DD'],
  TR: ['TR', 'TD', 'TH'], TD: ['TD', 'TH'], TH: ['TD', 'TH'],
  THEAD: ['THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH'],
  TBODY: ['THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH'],
  TFOOT: ['THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH'],
  OPTION: ['OPTION'], OPTGROUP: ['OPTION', 'OPTGROUP'],
  BODY: ['HEAD'], HEAD: [],
};
const P_CLOSERS = { ADDRESS:1, ARTICLE:1, ASIDE:1, BLOCKQUOTE:1, DETAILS:1, DIV:1, DL:1, FIELDSET:1,
  FIGCAPTION:1, FIGURE:1, FOOTER:1, FORM:1, H1:1, H2:1, H3:1, H4:1, H5:1, H6:1, HEADER:1, HGROUP:1,
  HR:1, MAIN:1, MENU:1, NAV:1, OL:1, P:1, PRE:1, SECTION:1, TABLE:1, UL:1 };
const __stasisSVGTagAdjust=Object.fromEntries(['altGlyph','altGlyphDef','altGlyphItem','animateColor','animateMotion','animateTransform',
  'clipPath','feBlend','feColorMatrix','feComponentTransfer','feComposite','feConvolveMatrix','feDiffuseLighting','feDisplacementMap',
  'feDistantLight','feDropShadow','feFlood','feFuncA','feFuncB','feFuncG','feFuncR','feGaussianBlur','feImage','feMerge','feMergeNode',
  'feMorphology','feOffset','fePointLight','feSpecularLighting','feSpotLight','feTile','feTurbulence','foreignObject','glyphRef',
  'linearGradient','radialGradient','textPath'].map(x=>[x.toLowerCase(),x]));
const __stasisSVGAttrAdjust=Object.fromEntries(['attributeName','attributeType','baseFrequency','baseProfile','calcMode','clipPathUnits',
  'filterUnits','gradientTransform','gradientUnits','keyPoints','keySplines','keyTimes','lengthAdjust','markerHeight','markerUnits',
  'markerWidth','maskContentUnits','maskUnits','pathLength','patternContentUnits','patternTransform','patternUnits','preserveAspectRatio',
  'refX','refY','repeatCount','repeatDur','requiredExtensions','requiredFeatures','specularConstant','specularExponent','spreadMethod',
  'startOffset','stdDeviation','surfaceScale','systemLanguage','textLength','viewBox','viewTarget','xChannelSelector','yChannelSelector'].map(x=>[x.toLowerCase(),x]));
function parseHTML(html, doc, contextTag) {
  html = String(html);
  const roots = [];
  const stack = [];
  const attachRaw = function (parent, node) {
    node.parentNode = parent;
    parent._childNodes.push(node);
  };
  const currentParent = function () { return stack.length ? stack[stack.length - 1] : null; };
  const attach = function (node) {
    const parent = currentParent();
    const template=__stasisTemplateContent(parent);
    if (template) attachRaw(template, node);
    else if (parent) attachRaw(parent, node);
    else { node.parentNode = null; roots.push(node); }
    if (doc) setOwnerDocumentDeep(node, doc);
  };
  const closeImplied = function (tag) {
    let closers = OPTIONAL_CLOSE[tag] ? OPTIONAL_CLOSE[tag].slice() : [];
    if (P_CLOSERS[tag]) closers.push('P');
    if (!closers.length) return;
    // Only close if the candidate is open above the nearest scoping element.
    for (let s = stack.length - 1; s >= 0; s--) {
      if (closers.includes(stack[s].tagName)) { stack.length = s; return; }
      if (['TABLE', 'SELECT', 'UL', 'OL', 'DL'].includes(stack[s].tagName) && tag !== 'TR' && tag !== 'TD' && tag !== 'TH') return;
    }
  };
  let i = 0;
  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      const data = end < 0 ? html.slice(i + 4) : html.slice(i + 4, end);
      attach(new StasisComment(data));
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<![CDATA[', i)) {
      const end = html.indexOf(']]>', i + 9);
      const data = end < 0 ? html.slice(i + 9) : html.slice(i + 9, end);
      if (data) attach(new StasisText(data));
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (/^<!doctype/i.test(html.slice(i, i + 9))) {
      const end = html.indexOf('>', i);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    if (html[i] === '<' && (html[i + 1] === '!' || html[i + 1] === '?')) {
      // HTML bogus-comment state. Framework template compilers rely on
      // the empty <!> token becoming a real comment anchor, not vanishing.
      const start = i + (html[i + 1] === '!' ? 2 : 1);
      const end = html.indexOf('>', start);
      attach(new StasisComment(html.slice(start, end < 0 ? html.length : end)));
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    if (html[i] === '<') {
      const close = html.slice(i).match(/^<\/\s*([a-zA-Z][\w-]*)\s*>/);
      if (close) {
        const tag = close[1].toUpperCase();
        for (let s = stack.length - 1; s >= 0; s--) {
          if (stack[s].localName.toUpperCase() === tag) { stack.length = s; break; }
        }
        i += close[0].length;
        continue;
      }
      const open = html.slice(i).match(/^<([a-zA-Z][\w-]*)((?:\s+[^\s\/>=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?)*)\s*(\/?)>/);
      if (open) {
        const tag = open[1].toUpperCase();
        closeImplied(tag);
        // Implied table structure.
        const parent = currentParent();
        if (tag === 'TR' && parent && parent.tagName === 'TABLE') {
          const tbody = createElementInternal('tbody', doc);
          attach(tbody);
          stack.push(tbody);
        } else if ((tag === 'TD' || tag === 'TH') && parent && parent.tagName === 'TABLE') {
          const tbody = createElementInternal('tbody', doc);
          attach(tbody);
          stack.push(tbody);
          const tr = createElementInternal('tr', doc);
          attach(tr);
          stack.push(tr);
        } else if ((tag === 'TD' || tag === 'TH') && parent && (parent.tagName === 'TBODY' || parent.tagName === 'THEAD' || parent.tagName === 'TFOOT')) {
          const tr = createElementInternal('tr', doc);
          attach(tr);
          stack.push(tr);
        }
        const inSvg = tag==='SVG' || (parent ? parent.namespaceURI==='http://www.w3.org/2000/svg' && !['foreignObject','desc','title'].includes(parent.localName) : contextTag==='svg');
        const lower=open[1].toLowerCase();
        const el = inSvg&&doc ? doc.createElementNS('http://www.w3.org/2000/svg',__stasisSVGTagAdjust[lower]||lower) : createElementInternal(open[1], doc);
        if (tag==='SCRIPT'||tag==='LINK') el._parserInserted=true; // Fragment/parser scripts are never implicit executions.
        const attrSrc = open[2] || '';
        const attrRe = /([^\s\/>=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/g;
        let m;
        __stasisSuppressMutations++;
        try {
          while ((m = attrRe.exec(attrSrc)) !== null) {
            const rawName = m[1].toLowerCase();
            const name=inSvg?__stasisSVGAttrAdjust[rawName]||rawName:rawName;
            if (el.hasAttribute(name)) continue;
            const value = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '';
            el.setAttribute(name, decodeEntities(value));
          }
        } finally { __stasisSuppressMutations--; }
        attach(el);
        i += open[0].length;
        if (RAW_TEXT_TAGS[tag] || RCDATA_TAGS[tag]) {
          const closeRe = new RegExp('</' + tag.toLowerCase() + '\\s*>', 'i');
          const rest = html.slice(i);
          const cm = rest.match(closeRe);
          const content = cm ? rest.slice(0, cm.index) : rest;
          if (content) {
            const text = new StasisText(RCDATA_TAGS[tag] ? decodeEntities(content) : content);
            attachRaw(el, text);
            if (tag === 'TEXTAREA') { el._value = decodeEntities(content); }
          }
          i += cm ? cm.index + cm[0].length : rest.length;
          continue;
        }
        if (!VOID_TAGS[tag]&&!(inSvg&&open[3])) stack.push(el);
        continue;
      }
    }
    const nextLt = html.indexOf('<', i + 1);
    const end = nextLt < 0 ? html.length : nextLt;
    const text = html.slice(i, end);
    if (text) attach(new StasisText(decodeEntities(text)));
    i = end;
  }
  return roots;
}
function serializeNode(node, serializableShadowRoots) {
  if (node.nodeType === 3) {
    const parentTag = node.parentNode && node.parentNode.tagName;
    if (parentTag && RAW_TEXT_TAGS[parentTag] && !node.ownerDocument?._xml) return node.data;
    return escapeText(node.data);
  }
  if (node.nodeType === 8) return '<!--' + node.data + '-->';
  if (node.nodeType === 4) return '<![CDATA['+node.data+']]>';
  if (node.nodeType === 7) return '<?'+node.target+' '+node.data+'?>';
  if (node.nodeType === 10) return '<!DOCTYPE ' + node.name + '>';
  if (node.nodeType === 11 || node.nodeType === 9) {
    return node._childNodes.map(n => serializeNode(n, serializableShadowRoots)).join('');
  }
  const tag = node._qualifiedName || node.localName || node.tagName.toLowerCase();
  const attrs = __stasisAttributePairs(node).map(([name,value]) => ' ' + name + '="' + escapeAttr(value) + '"').join('');
  if (!node.ownerDocument?._xml && node.namespaceURI==='http://www.w3.org/1999/xhtml' && VOID_TAGS[node.tagName]) return '<' + tag + attrs + '>';
  const kids = __stasisTemplateContent(node)?._childNodes || node._childNodes;
  const shadow = serializableShadowRoots && node._shadowRoot
    ? '<template shadowrootmode="' + node._shadowRoot.mode + '">'
      + node._shadowRoot._childNodes.map(n => serializeNode(n, serializableShadowRoots)).join('')
      + '</template>'
    : '';
  return '<' + tag + attrs + '>' + shadow
    + kids.map(n => serializeNode(n, serializableShadowRoots)).join('') + '</' + tag + '>';
}

// ---- Computed style: inline plus simple stylesheet cascade, no layout ----
const BLOCK_TAGS = { ADDRESS:1, ARTICLE:1, ASIDE:1, BLOCKQUOTE:1, BODY:1, DD:1, DETAILS:1, DIV:1, DL:1,
  DT:1, FIELDSET:1, FIGCAPTION:1, FIGURE:1, FOOTER:1, FORM:1, H1:1, H2:1, H3:1, H4:1, H5:1, H6:1,
  HEADER:1, HR:1, HTML:1, LI:1, MAIN:1, NAV:1, OL:1, P:1, PRE:1, SECTION:1, TABLE:1, UL:1 };
function specificityOf(selector) {
  let ids = 0, classes = 0, tags = 0;
  for (const group of splitSelectorGroups(selector)) {
    for (const part of parseComplexSelector(group)) {
      const c = part.compound;
      ids += (c.match(/#/g) || []).length;
      classes += (c.match(/\.|\[|:/g) || []).length;
      if (/^[a-zA-Z]/.test(c)) tags++;
    }
  }
  return ids * 10000 + classes * 100 + tags;
}
// Native CSS initial values shared by all documents, stored in the base
// runtime image. Keep this table aligned with native/css.rs initial_value.
globalThis.__stasisStyleInitials={"align-content":"normal","align-items":"normal","align-self":"normal","animation-name":"none","aspect-ratio":"auto","backface-visibility":"visible","background-color":"rgba(0, 0, 0, 0)","background-image":"none","background-position":"0% 0%","background-repeat":"repeat","background-size":"auto","border-bottom-color":"currentcolor","border-bottom-style":"none","border-bottom-width":"medium","border-collapse":"separate","border-left-color":"currentcolor","border-left-style":"none","border-left-width":"medium","border-radius":"0px","border-right-color":"currentcolor","border-right-style":"none","border-right-width":"medium","border-top-color":"currentcolor","border-top-style":"none","border-top-width":"medium","bottom":"auto","box-shadow":"none","box-sizing":"content-box","break-after":"auto","break-before":"auto","break-inside":"auto","clear":"none","color":"rgb(0, 0, 0)","column-count":"auto","column-fill":"balance","column-gap":"normal","column-rule-color":"currentcolor","column-rule-style":"none","column-rule-width":"medium","column-span":"none","column-width":"auto","content":"normal","cursor":"auto","direction":"ltr","display":"block","flex-basis":"auto","flex-direction":"row","flex-grow":"0","flex-shrink":"1","flex-wrap":"nowrap","float":"none","font-family":"serif","font-feature-settings":"normal","font-kerning":"auto","font-size":"16px","font-style":"normal","font-variant":"normal","font-variant-ligatures":"normal","font-weight":"400","gap":"normal","grid-area":"auto","grid-column":"auto","grid-column-end":"auto","grid-column-start":"auto","grid-row":"auto","grid-row-end":"auto","grid-row-start":"auto","grid-template-areas":"none","grid-template-columns":"none","grid-template-rows":"none","height":"auto","inset":"auto","justify-content":"normal","justify-self":"auto","left":"auto","letter-spacing":"normal","line-height":"normal","list-style-type":"disc","margin":"0px","margin-bottom":"0px","margin-left":"0px","margin-right":"0px","margin-top":"0px","max-height":"none","max-width":"none","min-height":"auto","min-width":"auto","object-fit":"fill","opacity":"1","order":"0","outline-color":"currentcolor","outline-style":"none","outline-width":"medium","overflow":"visible","overflow-x":"visible","overflow-y":"visible","padding":"0px","padding-bottom":"0px","padding-left":"0px","padding-right":"0px","padding-top":"0px","perspective":"none","perspective-origin":"50% 50%","pointer-events":"auto","position":"static","right":"auto","row-gap":"normal","table-layout":"auto","text-align":"start","text-decoration-line":"none","text-orientation":"mixed","text-shadow":"none","text-transform":"none","top":"auto","transform":"none","transform-origin":"50% 50%","transform-style":"flat","transition-property":"all","unicode-bidi":"normal","user-select":"auto","vertical-align":"baseline","visibility":"visible","white-space":"normal","width":"auto","word-spacing":"normal","writing-mode":"horizontal-tb","z-index":"auto"};
function getComputedStyleImpl(el) {
  __stasisEnsureLayout();
  if (el.isConnected && el._computedStyle) {
    const decl = new StasisStyleDeclaration(null);
    decl._props = Object.assign({}, globalThis.__stasisStyleInitials,el._computedStyle);
    // CSSOM resolved dimensions use the native used box rather than raw
    // percentage/vw/auto strings for rendered non-inline boxes.
    const g=el._geometry;
    if (g && !["inline","none","contents"].includes(decl._props.display)) {
      const borderBox=decl._props["box-sizing"]==="border-box";
      decl._props.width=(borderBox?g.width:g.contentWidth)+"px";
      decl._props.height=(borderBox?g.height:g.contentHeight)+"px";
    }
    return makeStyleProxy(decl);
  }
  const props = {
    display: BLOCK_TAGS[el.tagName] ? 'block' : (el.tagName === 'LI' ? 'list-item' : 'inline'),
    visibility: 'visible', opacity: '1', position: 'static', color: 'rgb(0, 0, 0)',
    'font-size': '16px', 'font-family': 'serif', 'font-weight': '400', 'font-style': 'normal',
    'line-height': 'normal', 'text-align': 'start', 'letter-spacing': 'normal',
    'word-spacing': 'normal', 'white-space': 'normal', 'writing-mode': 'horizontal-tb',
    'text-orientation': 'mixed', direction: 'ltr', 'column-count': 'auto',
    'column-width': 'auto', 'column-span': 'none', 'column-fill': 'balance',
    'grid-template-columns': 'none', 'grid-template-rows': 'none',
    'grid-template-areas': 'none', 'grid-area': 'auto', transform: 'none',
    'transform-origin': '50% 50%', float: 'none', clear: 'none', cursor: 'auto',
    'box-sizing': 'content-box', 'vertical-align': 'baseline',
    width: 'auto', height: 'auto', margin: '0px', padding: '0px',
    'background-color': 'rgba(0, 0, 0, 0)', overflow: 'visible', 'z-index': 'auto',
  };
  if (el._computedStyle) { for (const k of Object.keys(el._computedStyle)) props[k] = el._computedStyle[k]; }
  if (el.hasAttribute && el.hasAttribute('hidden')) props.display = 'none';
  const doc = el.ownerDocument;
  if (doc) {
    const rules = [];
    let order = 0;
    for (const styleEl of descendants(doc, []).filter(e => e.tagName === 'STYLE')) {
      const css = styleEl.textContent.replace(/\/\*[\s\S]*?\*\//g, '');
      const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
      let m;
      while ((m = ruleRe.exec(css)) !== null) {
        rules.push({ selector: m[1].trim(), body: m[2], order: order++, specificity: specificityOf(m[1]) });
      }
    }
    rules.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
    for (const rule of rules) {
      let matched = false;
      try { matched = matchSelector(el, rule.selector, el.ownerDocument?.documentElement); } catch (e) { matched = false; }
      if (!matched) continue;
      for (const decl of rule.body.split(';')) {
        const colon = decl.indexOf(':');
        if (colon < 0) continue;
        const name = decl.slice(0, colon).trim().toLowerCase();
        const value = decl.slice(colon + 1).trim().replace(/\s*!important\s*$/, '');
        if (name && value) props[name] = value;
      }
    }
  }
  if (el._styleDecl) {
    for (const name of Object.keys(el._styleDecl._props)) props[name] = el._styleDecl._props[name];
  }
  const animated=__stasisAnimationStyles(el);
  if(animated)for(const name of Object.keys(animated))if(el._styleDecl?.getPropertyPriority(name)!=='important')props[name]=animated[name];
  const decl = new StasisStyleDeclaration(null);
  decl._props = props;
  return makeStyleProxy(decl);
}

// ---- TreeWalker and NodeIterator ----
const NodeFilterImpl = {
  FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3,
  SHOW_ALL: 0xFFFFFFFF, SHOW_ELEMENT: 1, SHOW_ATTRIBUTE: 2, SHOW_TEXT: 4, SHOW_CDATA_SECTION: 8, SHOW_PROCESSING_INSTRUCTION: 64, SHOW_COMMENT: 128,
  SHOW_DOCUMENT: 256, SHOW_DOCUMENT_TYPE: 512, SHOW_DOCUMENT_FRAGMENT: 1024,
};
function filterAccepts(walker, node) {
  const bit=1<<(node.nodeType-1);
  if (walker.whatToShow !== 0xFFFFFFFF && !(walker.whatToShow & bit)) return NodeFilterImpl.FILTER_SKIP;
  if (!walker.filter) return NodeFilterImpl.FILTER_ACCEPT;
  const result = typeof walker.filter === 'function' ? walker.filter(node) : walker.filter.acceptNode(node);
  return result === undefined ? NodeFilterImpl.FILTER_ACCEPT : result;
}
function preorderList(root) {
  const out = [];
  const walk = function (n) { out.push(n); for (const c of n._childNodes) walk(c); };
  walk(root);
  return out;
}
class StasisTreeWalker {
  constructor(root, whatToShow, filter) {
    this.root = root;
    this.whatToShow = whatToShow === undefined ? 0xFFFFFFFF : whatToShow;
    this.filter = filter || null;
    this.currentNode = root;
  }
  nextNode() {
    // TreeWalker.currentNode can be explicitly set outside its root
    // (Lit reuses a document walker for detached template fragments).
    // Traverse from the current node itself, honoring reject vs skip.
    let node=this.currentNode, verdict=NodeFilterImpl.FILTER_ACCEPT;
    while(node){
      while(verdict!==NodeFilterImpl.FILTER_REJECT&&node.firstChild){
        node=node.firstChild;verdict=filterAccepts(this,node);
        if(verdict===NodeFilterImpl.FILTER_ACCEPT){this.currentNode=node;return node;}
      }
      while(node&&node!==this.root&&!node.nextSibling)node=node.parentNode;
      if(!node||node===this.root)return null;
      node=node.nextSibling;verdict=filterAccepts(this,node);
      if(verdict===NodeFilterImpl.FILTER_ACCEPT){this.currentNode=node;return node;}
    }
    return null;
  }
  previousNode() {
    const list = preorderList(this.root.contains(this.currentNode)?this.root:rootOf(this.currentNode));
    let i = list.indexOf(this.currentNode);
    while (--i >= 0) {
      if (filterAccepts(this, list[i]) === NodeFilterImpl.FILTER_ACCEPT) { this.currentNode = list[i]; return list[i]; }
    }
    return null;
  }
  parentNode() {
    let n = this.currentNode.parentNode;
    while (n && n !== this.root.parentNode) {
      if (filterAccepts(this, n) === NodeFilterImpl.FILTER_ACCEPT) { this.currentNode = n; return n; }
      if (n === this.root) break;
      n = n.parentNode;
    }
    return null;
  }
  firstChild() {
    for (const child of this.currentNode._childNodes) {
      if (filterAccepts(this, child) === NodeFilterImpl.FILTER_ACCEPT) { this.currentNode = child; return child; }
    }
    return null;
  }
  nextSibling() {
    let n = this.currentNode.nextSibling;
    while (n) {
      if (filterAccepts(this, n) === NodeFilterImpl.FILTER_ACCEPT) { this.currentNode = n; return n; }
      n = n.nextSibling;
    }
    return null;
  }
  previousSibling() {
    let n = this.currentNode.previousSibling;
    while (n) {
      if (filterAccepts(this, n) === NodeFilterImpl.FILTER_ACCEPT) { this.currentNode = n; return n; }
      n = n.previousSibling;
    }
    return null;
  }
}
// The iterator follows the pointer under live tree mutation. Keep only
// weak registration edges on its root; the document does not retain stale
// iterators, including repeated sanitizer invocations.
function __stasisIteratorNext(node,root,skipChildren=false){
  if(!skipChildren&&node.firstChild)return node.firstChild;
  for(let n=node;n&&n!==root;n=n.parentNode)if(n.nextSibling)return n.nextSibling;
  return null;
}
function __stasisIteratorPrevious(node,root){
  if(node===root)return null;
  if(!node.previousSibling)return node.parentNode;
  let n=node.previousSibling;while(n.lastChild)n=n.lastChild;return n;
}
function __stasisIteratorRemoving(child){
  for(let ancestor=child.parentNode;ancestor;ancestor=ancestor.parentNode){
    for(const ref of ancestor._nodeIterators||[]){
      const it=ref.deref();
      if(!it){ancestor._nodeIterators.delete(ref);continue;}
      if(!child.contains(it.referenceNode))continue;
      if(it.pointerBeforeReferenceNode){
        const after=__stasisIteratorNext(child,it.root,true);
        if(after){it.referenceNode=after;continue;}
      }
      it.referenceNode=__stasisIteratorPrevious(child,it.root)||it.root;
      it.pointerBeforeReferenceNode=false;
    }
  }
}
class StasisNodeIterator {
  constructor(root,whatToShow,filter){
    this.root=root;this.whatToShow=whatToShow===undefined?0xFFFFFFFF:whatToShow;this.filter=filter||null;
    this.referenceNode=root;this.pointerBeforeReferenceNode=true;
    const refs=root._nodeIterators||=new Set();
    for(const ref of refs)if(!ref.deref())refs.delete(ref);
    refs.add(new WeakRef(this));
  }
  nextNode(){
    let n=this.pointerBeforeReferenceNode?this.referenceNode:__stasisIteratorNext(this.referenceNode,this.root);
    while(n){if(filterAccepts(this,n)===NodeFilterImpl.FILTER_ACCEPT){this.referenceNode=n;this.pointerBeforeReferenceNode=false;return n;}n=__stasisIteratorNext(n,this.root);}
    return null;
  }
  previousNode(){
    let n=this.pointerBeforeReferenceNode?__stasisIteratorPrevious(this.referenceNode,this.root):this.referenceNode;
    while(n){if(filterAccepts(this,n)===NodeFilterImpl.FILTER_ACCEPT){this.referenceNode=n;this.pointerBeforeReferenceNode=true;return n;}n=__stasisIteratorPrevious(n,this.root);}
    return null;
  }
  detach(){}
}

// CSSOM Range geometry is computed from the native text run quads and UTF-16
// cluster edges, then mapped to the viewport using the same scrolling rules
// as element geometry. No synthetic average character widths.
function __stasisRangeRect(x,y,width,height) {
  const rect={x,y,left:x,top:y,right:x+width,bottom:y+height,width,height};
  rect.toJSON=function(){return {x,y,left:x,top:y,right:x+width,bottom:y+height,width,height};};
  return rect;
}
function __stasisRangeRectList(rects) {
  Object.defineProperty(rects,'item',{value:i=>rects[i]||null,enumerable:false});
  return rects;
}
function __stasisViewportParent(node) {
  return assignedSlotOf(node)||node.parentNode||node.host;
}
function __stasisElementTransforms(node) {
  const g=node._geometry,style=node._computedStyle||{};
  return !!(g?.transform||g?.transform3d||style.transform&&style.transform!=='none'||style.perspective&&style.perspective!=='none');
}
function __stasisHasTransformedAncestor(node) {
  for(let n=__stasisViewportParent(node);n;n=__stasisViewportParent(n))if(n.nodeType===1&&__stasisElementTransforms(n))return true;
  return false;
}
function __stasisRangeScroll(node) {
  let x=0,y=0,fixed=false;
  for(let n=node;n;) {
    // Viewport-fixed boxes escape scrolling/clip ancestors above their
    // fixed containing block; child scroll inside the fixed box remains.
    if(n._computedStyle?.position==='fixed'&&!__stasisHasTransformedAncestor(n)){fixed=true;break;}
    n=__stasisViewportParent(n);
    if(n&&n.nodeType===1&&n._geometry){
      x+=Math.min(n._scrollLeft||0,Math.max(0,n._geometry.scrollWidth-n._geometry.clientWidth));
      y+=Math.min(n._scrollTop||0,Math.max(0,n._geometry.scrollHeight-n._geometry.clientHeight));
    }
  }
  if(!fixed){x+=globalThis.scrollX||0;y+=globalThis.scrollY||0;}
  return [x,y];
}
function __stasisRangeTextRects(node,start,end) {
  const fragments=node._textFragments||[];
  if(!node.isConnected||!fragments.length) return [];
  const scroll=__stasisRangeScroll(node), out=[];
  let prevVertical=false;
  const rectFor=(f,a,b)=>{
    const q=f.quad, p=(i,t)=>[q[i][0]+(q[i+2][0]-q[i][0])*t,q[i][1]+(q[i+2][1]-q[i][1])*t];
    const points=[p(0,a),p(1,a),p(0,b),p(1,b)];
    const xs=points.map(v=>v[0]),ys=points.map(v=>v[1]);
    const x=Math.min(...xs),y=Math.min(...ys);
    return __stasisRangeRect(x-scroll[0],y-scroll[1],Math.max(...xs)-x,Math.max(...ys)-y);
  };
  if(start===end){
    // At a shared boundary prefer the following run (e.g. next wrapped
    // line); a point in omitted collapsed whitespace uses the closest
    // rendered neighboring boundary.
    let chosen=null,edge=null,best=Infinity;
    for(const f of fragments){
      for(const e of f.edges){
        const dist=Math.abs(start-e[0]);
        if(dist<best || (dist===best&&e[0]===start&&e===f.edges[0])){
          chosen=f;edge=e;best=dist;
        }
      }
    }
    return chosen?[rectFor(chosen,edge[1],edge[1])]:[];
  }
  for(const f of fragments){
    const edges=f.edges;
    if(edges.length<2||start>=edges[edges.length-1][0]||end<=edges[0][0]) continue;
    // Selection touching part of a shaped glyph cluster includes that
    // glyph in its entirety. UTF-16 surrogate pairs are not split in two.
    let a=0,b=edges.length-1;
    while(a+1<edges.length&&edges[a+1][0]<=start)a++;
    while(b>0&&edges[b-1][0]>=end)b--;
    if(a>=b)continue;
    const r=rectFor(f,edges[a][1],edges[b][1]);
    const vertical=Math.abs(f.quad[2][1]-f.quad[0][1])>Math.abs(f.quad[2][0]-f.quad[0][0]);
    // Adjacent words/spaces of a single text node form one line fragment.
    // Do not union distinct lines or separated bidi runs.
    const prev=out[out.length-1], near=(v,w)=>Math.abs(v-w)<0.01;
    if(prev&&!vertical&&!prevVertical&&near(prev.top,r.top)&&near(prev.height,r.height)&&
        (near(prev.right,r.left)||near(r.right,prev.left))) {
      const x=Math.min(prev.left,r.left),right=Math.max(prev.right,r.right);
      out[out.length-1]=__stasisRangeRect(x,r.top,right-x,r.height);
    } else if(prev&&vertical&&prevVertical&&near(prev.left,r.left)&&near(prev.width,r.width)&&
        (near(prev.bottom,r.top)||near(r.bottom,prev.top))) {
      // Vertical text runs.
      const y=Math.min(prev.top,r.top),bottom=Math.max(prev.bottom,r.bottom);
      out[out.length-1]=__stasisRangeRect(r.left,y,r.width,bottom-y);
    } else out.push(r);
    prevVertical=vertical;
  }
  return out;
}
function __stasisRangeLength(node) { return node.nodeType===3||node.nodeType===8?node.data.length:node._childNodes.length; }
// Compare boundary points in the same DOM tree (including ShadowRoot).
function __stasisRangeCompare(a,ao,b,bo) {
  if(a===b) return Math.sign(ao-bo);
  const path=n=>{const p=[];while(n){p.push(n);n=n.parentNode;}return p.reverse();};
  const ap=path(a),bp=path(b);
  let i=0;
  while(i<ap.length&&i<bp.length&&ap[i]===bp[i])i++;
  if(!i)return NaN;
  if(i===ap.length)return ao<=a._childNodes.indexOf(bp[i])?-1:1;
  if(i===bp.length)return bo<=b._childNodes.indexOf(ap[i])?1:-1;
  return Math.sign(ap[i-1]._childNodes.indexOf(ap[i])-ap[i-1]._childNodes.indexOf(bp[i]));
}
function __stasisRangeOffset(node,offset) {
  const n=Number(offset);
  if(!node||node.nodeType===10) throw new Error('InvalidNodeTypeError: invalid range boundary');
  if(!Number.isInteger(n)||n<0||n>__stasisRangeLength(node)) throw new Error('IndexSizeError: invalid range offset');
  return n;
}
// ---- Range and Selection (minimal, documented) ----
// Supports setStart/setEnd/selectNode/selectNodeContents/collapse,
// commonAncestorContainer, toString, and extract/clone/delete contents when
// the range covers whole child nodes of one parent or a slice of one text
// node. Cross-parent partial extraction throws rather than approximating.
class StasisRange {
  constructor(doc=globalThis.document) {
    this.startContainer = doc || null; this.startOffset = 0;
    this.endContainer = this.startContainer; this.endOffset = 0;
  }
  setStart(node, offset) {
    offset=__stasisRangeOffset(node,offset);
    this.startContainer=node;this.startOffset=offset;
    if(!this.endContainer||rootOf(node)!==rootOf(this.endContainer)||
        __stasisRangeCompare(node,offset,this.endContainer,this.endOffset)>0) this.collapse(true);
  }
  setEnd(node, offset) {
    offset=__stasisRangeOffset(node,offset);
    this.endContainer=node;this.endOffset=offset;
    if(!this.startContainer||rootOf(node)!==rootOf(this.startContainer)||
        __stasisRangeCompare(this.startContainer,this.startOffset,node,offset)>0) this.collapse(false);
  }
  setStartBefore(node) { this.setStart(node.parentNode, node.parentNode._childNodes.indexOf(node)); }
  setStartAfter(node) { this.setStart(node.parentNode, node.parentNode._childNodes.indexOf(node) + 1); }
  setEndBefore(node) { this.setEnd(node.parentNode, node.parentNode._childNodes.indexOf(node)); }
  setEndAfter(node) { this.setEnd(node.parentNode, node.parentNode._childNodes.indexOf(node) + 1); }
  selectNode(node) { this.setStartBefore(node); this.setEndAfter(node); }
  selectNodeContents(node) {
    this.setStart(node, 0);
    this.setEnd(node, __stasisRangeLength(node));
  }
  collapse(toStart) {
    if (toStart) { this.endContainer = this.startContainer; this.endOffset = this.startOffset; }
    else { this.startContainer = this.endContainer; this.startOffset = this.endOffset; }
  }
  get collapsed() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; }
  get commonAncestorContainer() {
    let a = this.startContainer, b = this.endContainer;
    if (!a || !b) return null;
    const ancestors = [];
    while (a) { ancestors.push(a); a = a.parentNode; }
    while (b) { if (ancestors.includes(b)) return b; b = b.parentNode; }
    return null;
  }
  toString() {
    if (!this.startContainer) return '';
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      return this.startContainer.data.slice(this.startOffset, this.endOffset);
    }
    const nodes = this._coveredNodes();
    return nodes.map(n => n.textContent).join('');
  }
  _coveredNodes() {
    if (this.startContainer === this.endContainer && this.startContainer.nodeType !== 3) {
      return this.startContainer._childNodes.slice(this.startOffset, this.endOffset);
    }
    if (this.startContainer && this.startContainer.parentNode === this.endContainer) {
      const parent = this.endContainer;
      const startIndex = parent._childNodes.indexOf(this.startContainer);
      return parent._childNodes.slice(startIndex, this.endOffset);
    }
    throw new Error('NotSupportedError: range contents across parents are a documented Stasis subset gap');
  }
  cloneContents() {
    const doc=this.startContainer?.nodeType===9?this.startContainer:this.startContainer?.ownerDocument;
    const frag = doc ? doc.createDocumentFragment():new StasisDocumentFragment();
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      frag.appendChild(new StasisText(this.toString()));
      return frag;
    }
    for (const node of this._coveredNodes()) frag.appendChild(cloneNodeImpl(node, true));
    return frag;
  }
  extractContents() {
    const doc=this.startContainer?.nodeType===9?this.startContainer:this.startContainer?.ownerDocument;
    const frag = doc ? doc.createDocumentFragment():new StasisDocumentFragment();
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      const text = this.toString();
      this.startContainer.data = this.startContainer.data.slice(0, this.startOffset) + this.startContainer.data.slice(this.endOffset);
      frag.appendChild(new StasisText(text));
      this.collapse(true);
      return frag;
    }
    for (const node of this._coveredNodes().slice()) frag.appendChild(node);
    return frag;
  }
  deleteContents() { this.extractContents(); }
  getClientRects() {
    __stasisEnsureLayout();
    const start=this.startContainer,end=this.endContainer,common=this.commonAncestorContainer;
    if(!common||!common.isConnected)return __stasisRangeRectList([]);
    if(start===end&&start.nodeType===3)
      return __stasisRangeRectList(__stasisRangeTextRects(start,this.startOffset,this.endOffset));
    if(this.collapsed)return __stasisRangeRectList([]);
    const so=this.startOffset,eo=this.endOffset,out=[];
    const beforeEnd=(n,o)=>__stasisRangeCompare(n,o,end,eo)<0;
    const afterStart=(n,o)=>__stasisRangeCompare(start,so,n,o)<0;
    const visit=(node,parentSelected)=>{
      const p=node.parentNode,i=p?p._childNodes.indexOf(node):-1;
      if(node!==common&&(!afterStart(p,i+1)||!beforeEnd(p,i)))return;
      const selected=node!==common&&__stasisRangeCompare(start,so,p,i)<=0&&
        __stasisRangeCompare(p,i+1,end,eo)<=0;
      if(node.nodeType===3){
        const a=node===start?so:0,b=node===end?eo:node.data.length;
        if(a<b)for(const r of __stasisRangeTextRects(node,a,b))out.push(r);
        return;
      }
      if(node.nodeType===1&&selected&&!parentSelected)out.push(...node.getClientRects());
      for(const child of node._childNodes)visit(child,parentSelected||selected);
    };
    visit(common,false);
    return __stasisRangeRectList(out);
  }
  getBoundingClientRect() {
    const rects=this.getClientRects();
    if(!rects.length)return __stasisRangeRect(0,0,0,0);
    const visible=rects.filter(r=>r.width>0&&r.height>0);
    if(!visible.length)return rects[0];
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    for(const r of visible){left=Math.min(left,r.left);top=Math.min(top,r.top);right=Math.max(right,r.right);bottom=Math.max(bottom,r.bottom);}
    return __stasisRangeRect(left,top,right-left,bottom-top);
  }
  cloneRange() {
    const r = new StasisRange();
    r.startContainer = this.startContainer; r.startOffset = this.startOffset;
    r.endContainer = this.endContainer; r.endOffset = this.endOffset;
    return r;
  }
}
class StasisSelection {
  constructor() { this._ranges = []; }
  get rangeCount() { return this._ranges.length; }
  get isCollapsed() { return !this._ranges.length || this._ranges[0].collapsed; }
  get anchorNode() { return this._ranges.length ? this._ranges[0].startContainer : null; }
  get anchorOffset() { return this._ranges.length ? this._ranges[0].startOffset : 0; }
  get focusNode() { return this._ranges.length ? this._ranges[0].endContainer : null; }
  get focusOffset() { return this._ranges.length ? this._ranges[0].endOffset : 0; }
  getRangeAt(i) {
    if (i >= this._ranges.length) throw new Error('IndexSizeError: no range at index ' + i);
    return this._ranges[i];
  }
  addRange(range) { this._ranges = [range]; }
  removeAllRanges() { this._ranges = []; }
  collapse(node, offset) {
    const r = new StasisRange();
    r.setStart(node, offset || 0);
    r.collapse(true);
    this._ranges = [r];
  }
  selectAllChildren(node) {
    const r = new StasisRange();
    r.selectNodeContents(node);
    this._ranges = [r];
  }
  toString() { return this._ranges.map(r => r.toString()).join(''); }
}

// ---- Storage and cookies, guest-side ----
class StasisStorage {
  constructor() { this._data = {}; }
  get length() { return Object.keys(this._data).length; }
  key(i) { return Object.keys(this._data)[i] === undefined ? null : Object.keys(this._data)[i]; }
  getItem(name) { name = String(name); return name in this._data ? this._data[name] : null; }
  setItem(name, value) { this._data[String(name)] = String(value); }
  removeItem(name) { delete this._data[String(name)]; }
  clear() { this._data = {}; }
}
function makeStorageProxy(storage) {
  return new Proxy(storage, {
    get(target, prop) {
      if (prop in target || typeof prop === 'symbol') {
        const v = target[prop];
        return typeof v === 'function' ? v.bind(target) : v;
      }
      const v = target.getItem(prop);
      return v === null ? undefined : v;
    },
    set(target, prop, value) { target.setItem(prop, value); return true; },
    deleteProperty(target, prop) { target.removeItem(prop); return true; },
  });
}

// ---- Document ----
function __stasisDocumentBase(doc) {
  const fallback=doc._stasisInheritedBaseURL||doc.URL;
  let base=__stasisBaseCandidates.get(doc);
  if(base===undefined){
    // Tree order, excluding shadow roots and template contents. Internal
    // base resolution must not invoke an application-overridden selector.
    const pending=doc._childNodes.slice().reverse();
    base=null;
    while(pending.length){
      const node=pending.pop();
      if(node.nodeType!==1)continue;
      if(node.localName==='base'&&node.namespaceURI==='http://www.w3.org/1999/xhtml'&&node.hasAttributeNS(null,'href')){
        base=node;break;
      }
      for(let i=node._childNodes.length-1;i>=0;i--)pending.push(node._childNodes[i]);
    }
    __stasisBaseCandidates.set(doc,base);
  }
  // Resolve against the live document URL, even when a history change
  // does not mutate DOM. The cached value is the node, never its href.
  if(base) try { return new URL(base.getAttributeNS(null,'href'),fallback).href; } catch (_) {}
  return fallback;
}
class StasisDOMImplementation {
  createDocumentType(name,publicId,systemId) {
    __stasisQName(null,name,true);
    return new StasisDocumentType(name,publicId,systemId);
  }
  createDocument(namespace,qualifiedName,doctype=null) {
    const ns=namespace==null||namespace===''?null:String(namespace);
    const doc=new StasisXMLDocument(ns==='http://www.w3.org/1999/xhtml'?'application/xhtml+xml':ns==='http://www.w3.org/2000/svg'?'image/svg+xml':'application/xml');
    const element=qualifiedName===''?null:doc.createElementNS(ns,qualifiedName);
    if(doctype!==null){if(!(doctype instanceof StasisDocumentType))throw new TypeError('Expected DocumentType');doc.appendChild(doctype);}
    if(element)doc.appendChild(element);
    return doc;
  }
  createHTMLDocument(title) {
    const doc=new StasisDocument(true,true);
    if(title!==undefined) doc.title=String(title);
    return doc;
  }
}
// WHATWG DOM collections: stable live child lists, static selector lists,
// and live element collections. Backing queries and proxies are guest heap
// objects, not host handles; a cold checkpoint retains their exact identity.
const __stasisCollectionKey={}, __stasisCollectionState=new WeakMap(), __stasisSameCollections=new WeakMap();
function __stasisCollectionGet(value,kind){
  const state=__stasisCollectionState.get(value);
  if(!state||state.kind!==kind)throw new TypeError('Illegal invocation');
  return state.collect();
}
function __stasisCollectionIndex(k){return typeof k==='string'&&/^(0|[1-9]\d*)$/.test(k)&&Number(k)<4294967295;}
function __stasisCollectionNames(nodes) {
  const names=new Map();
  for(const element of nodes){
    const id=element.getAttributeNS(null,'id');
    if(id&&!names.has(id))names.set(id,element);
    if(element.namespaceURI==='http://www.w3.org/1999/xhtml'){
      const name=element.getAttributeNS(null,'name');
      if(name&&!names.has(name))names.set(name,element);
    }
  }
  return names;
}
function __stasisCollectionProxy(target,collect,kind){
  const visibleName=(t,k)=>kind==='HTMLCollection'&&typeof k==='string'&&!Reflect.has(t,k)&&__stasisCollectionNames(collect()).has(k);
  const indexedValue=k=>collect()[Number(k)];
  const proxy=new Proxy(target,{
    get(t,k,r){if(__stasisCollectionIndex(k))return indexedValue(k);if(visibleName(t,k))return __stasisCollectionNames(collect()).get(k);return Reflect.get(t,k,r);},
    has(t,k){return __stasisCollectionIndex(k)?indexedValue(k)!==undefined:Reflect.has(t,k)||visibleName(t,k);},
    ownKeys(t){
      const nodes=collect(),keys=nodes.map((_,i)=>String(i));
      if(kind==='HTMLCollection')for(const key of __stasisCollectionNames(nodes).keys())if(!__stasisCollectionIndex(key)&&!Reflect.has(t,key))keys.push(key);
      return [...keys,...Reflect.ownKeys(t)];
    },
    getOwnPropertyDescriptor(t,k){
      if(__stasisCollectionIndex(k)){const value=indexedValue(k);return value===undefined?undefined:{enumerable:true,configurable:true,writable:false,value};}
      if(visibleName(t,k))return {enumerable:false,configurable:true,writable:false,value:__stasisCollectionNames(collect()).get(k)};
      return Reflect.getOwnPropertyDescriptor(t,k);
    },
    set(t,k,v,r){return __stasisCollectionIndex(k)||visibleName(t,k)?false:Reflect.set(t,k,v,r);},
    defineProperty(t,k,d){return __stasisCollectionIndex(k)||visibleName(t,k)?false:Reflect.defineProperty(t,k,d);},
    deleteProperty(t,k){return __stasisCollectionIndex(k)&&indexedValue(k)!==undefined||visibleName(t,k)?false:Reflect.deleteProperty(t,k);},
    preventExtensions(){return false;}
  });
  __stasisCollectionState.set(proxy,{collect,kind});
  return proxy;
}
function __stasisSameCollection(owner,key,ctor,collect){
  let cache=__stasisSameCollections.get(owner);
  if(!cache)__stasisSameCollections.set(owner,cache=new Map());
  if(!cache.has(key))cache.set(key,new ctor(__stasisCollectionKey,collect));
  return cache.get(key);
}
class NodeList {
  constructor(secret,collect){if(secret!==__stasisCollectionKey)throw new TypeError('Illegal constructor');return __stasisCollectionProxy(this,collect,'NodeList');}
  get length(){return __stasisCollectionGet(this,'NodeList').length;}
  item(index){if(!arguments.length)throw new TypeError('Expected an index');return __stasisCollectionGet(this,'NodeList')[Number(index)>>>0]??null;}
}
// WebIDL iterable<Node> uses the exact intrinsic Array iteration methods.
for(const key of ['keys','values','entries','forEach'])
  Object.defineProperty(NodeList.prototype,key,{value:Array.prototype[key],writable:true,configurable:true,enumerable:true});
Object.defineProperty(NodeList.prototype,'length',{enumerable:true});
Object.defineProperty(NodeList.prototype,'item',{enumerable:true});
Object.defineProperties(NodeList.prototype,{[Symbol.iterator]:{value:Array.prototype.values,writable:true,configurable:true},[Symbol.toStringTag]:{value:'NodeList',configurable:true}});
class HTMLCollection {
  constructor(secret,collect){if(secret!==__stasisCollectionKey)throw new TypeError('Illegal constructor');return __stasisCollectionProxy(this,__stasisCachedLiveQuery(collect),'HTMLCollection');}
  get length(){return __stasisCollectionGet(this,'HTMLCollection').length;}
  item(index){if(!arguments.length)throw new TypeError('Expected an index');return __stasisCollectionGet(this,'HTMLCollection')[Number(index)>>>0]??null;}
  namedItem(name){if(!arguments.length)throw new TypeError('Expected a name');return __stasisCollectionNames(__stasisCollectionGet(this,'HTMLCollection')).get(String(name))??null;}
}
Object.defineProperty(HTMLCollection.prototype,'length',{enumerable:true});
Object.defineProperty(HTMLCollection.prototype,'item',{enumerable:true});
Object.defineProperty(HTMLCollection.prototype,'namedItem',{enumerable:true});
Object.defineProperties(HTMLCollection.prototype,{[Symbol.iterator]:{value:Array.prototype.values,writable:true,configurable:true},[Symbol.toStringTag]:{value:'HTMLCollection',configurable:true}});
// Geometry-based hit-testing for the native rectangular rendering model.
// All choices come from current guest DOM + native computed style/boxes,
// not guessed application target ids or browser-process redirection.
function __stasisHitTest(doc,rawX,rawY) {
  const x=Number(rawX),y=Number(rawY);
  if(doc!==globalThis.document||!Number.isFinite(x)||!Number.isFinite(y))return [];
  __stasisEnsureLayout();
  const width=Number(globalThis.innerWidth)||0,height=Number(globalThis.innerHeight)||0;
  if(x<0||y<0||x>=width||y>=height||!doc.documentElement)return [];
  const viewport={left:0,top:0,right:width,bottom:height},root=doc.documentElement;
  const inside=r=>x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom;
  const clips=new Set(['hidden','auto','scroll','clip','overlay']);
  const scroll=(v,max)=>Math.max(0,Math.min(Number(v)||0,Math.max(0,max)));
  const zvalue=style=>/^[+-]?\d+$/.test(String(style['z-index']??''))?Math.max(-2147483648,Math.min(2147483647,Number(style['z-index']))):null;
  function border(style,side,max) {
    if(!style['border-'+side+'-style']||['none','hidden'].includes(style['border-'+side+'-style']))return 0;
    const token=String(style['border-'+side+'-width']||'medium').trim();
    let n=({thin:1,medium:3,thick:5})[token];
    if(n===undefined){
      n=parseFloat(token)||0;
      if(token.endsWith('em')&&!token.endsWith('rem'))n*=parseFloat(style['font-size'])||16;
    }
    return Math.max(0,Math.min(n,Math.max(0,max)));
  }
  function paintedRect(g,offsetX,offsetY,fixed) {
    const w=g.rectWidth!==undefined?g.rectWidth:(g.transform||g.transform3d)?0:g.width;
    const h=g.rectHeight!==undefined?g.rectHeight:(g.transform||g.transform3d)?0:g.height;
    const left=g.x-offsetX-(fixed?0:globalThis.scrollX||0);
    const top=g.y-offsetY-(fixed?0:globalThis.scrollY||0);
    return {left,top,right:left+w,bottom:top+h,width:w,height:h};
  }
  function hitsOwnBox(g,r,ancestorTransform) {
    if(!inside(r))return false;
    // For a single affine transform reconstruct the projected local
    // origin from its native AABB and invert the exact linear portion.
    // Composed ancestor transforms and projective 3D remain bounded AABB
    // hit-tests, matching the documented geometry approximation.
    if(g.transform&&!g.transform3d&&!ancestorTransform) {
      const [a,b,c,d]=g.transform,det=a*d-b*c;
      if(!Number.isFinite(det)||Math.abs(det)<1e-12)return false;
      const dx=Math.min(0,a*g.width,c*g.height,a*g.width+c*g.height);
      const dy=Math.min(0,b*g.width,d*g.height,b*g.width+d*g.height);
      const px=x-(r.left-dx),py=y-(r.top-dy);
      const lx=(d*px-c*py)/det,ly=(-b*px+a*py)/det;
      return lx>=0&&ly>=0&&lx<g.width&&ly<g.height;
    }
    return true;
  }
  function clippedChildren(style,g,r,clip,transformedHere) {
    const overflow=String(style.overflow||'visible').split(/\s+/);
    const ox=style['overflow-x']||overflow[0],oy=style['overflow-y']||overflow[1]||overflow[0];
    const clipX=clips.has(ox)||clips.has(overflow[0]),clipY=clips.has(oy)||clips.has(overflow[1]||overflow[0]);
    if(!clipX&&!clipY)return clip;
    let left=r.left,top=r.top,right=r.right,bottom=r.bottom;
    if(!transformedHere){
      left+=border(style,'left',g.width-g.clientWidth);
      top+=border(style,'top',g.height-g.clientHeight);
      right=left+g.clientWidth;bottom=top+g.clientHeight;
    }
    return {left:clipX?Math.max(clip.left,left):clip.left,right:clipX?Math.min(clip.right,right):clip.right,
      top:clipY?Math.max(clip.top,top):clip.top,bottom:clipY?Math.min(clip.bottom,bottom):clip.bottom};
  }
  const styleOf=el=>el._computedStyle||{};
  function childrenOf(el,style) {
    // Follow the same effective shadow/slot ownership as native layout.
    // Light children of a host do not paint unless assigned to a slot.
    let children=el._shadowRoot?el._shadowRoot._childNodes:el._childNodes;
    if(el.tagName==='SLOT'){
      const shadow=rootOf(el);
      if(shadow?.nodeType===11&&shadow.host&&typeof el.assignedNodes==='function'){
        const nodes=el.assignedNodes();
        if(nodes.length)children=nodes;
      }
    }
    const list=children.filter(n=>n.nodeType===1);
    if(/(?:^|-)flex$|(?:^|-)grid$/.test(style.display||'')){
      list.sort((a,b)=>(Number(styleOf(a).order)||0)-(Number(styleOf(b).order)||0));
    }
    return list;
  }
  const scene={entries:[],owner:null},seen=new Set();
  const stack=[{el:root,context:scene,clip:viewport,sx:0,sy:0,fixed:false,ancestorTransform:false,flow:1,parentDisplay:'',depth:0}];
  let ordinal=0;
  while(stack.length){
    const {el,context,clip,sx,sy,fixed,ancestorTransform,flow,parentDisplay,depth}=stack.pop();
    if(seen.has(el))continue;
    if(seen.size>=100000||depth>512)throw new DOMException('Hit-test tree budget exceeded','QuotaExceededError');
    seen.add(el);
    const style=styleOf(el),g=el._geometry;
    if(style.display==='none'||g?.backfaceHidden||el.tagName==='TEMPLATE')continue;
    const pos=style.position||'static',positioned=pos!=='static';
    const hasTransform=__stasisElementTransforms(el);
    const isFixed=pos==='fixed',fixedViewport=isFixed&&!ancestorTransform;
    const thisFixed=fixed||fixedViewport;
    const ax=fixedViewport?0:sx,ay=fixedViewport?0:sy;
    const ownClip=fixedViewport?viewport:clip;
    const flexItem=/flex$|grid$/.test(parentDisplay);
    const z=(positioned||flexItem)?zvalue(style):null;
    const opacity=Number(style.opacity??1);
    const isContext=el===root||z!==null||isFixed||pos==='sticky'||hasTransform||(Number.isFinite(opacity)&&opacity<1);
    const r=g?paintedRect(g,ax,ay,thisFixed):null;
    const ownHit=r&&style.display!=='contents'&&style['pointer-events']!=='none'&&!['hidden','collapse'].includes(style.visibility)&&inside(ownClip)&&hitsOwnBox(g,r,ancestorTransform)?el:null;
    const order=ordinal++;
    let next=context,nextFlow=flow;
    if(isContext){
      if(el===root)scene.owner=ownHit;
      else {
        next={entries:[],owner:ownHit};
        const nz=z??0,phase=nz<0?0:nz>0?5:4;
        context.entries.push({phase,z:nz,order,context:next});
      }
      nextFlow=1;
    }else{
      const phase=positioned?4:style.float&&style.float!=='none'?2:/^inline/.test(style.display||'')?3:1;
      // Ordinary descendants of a positioned-auto/floating group paint
      // with that group, but nested true stacking contexts join the
      // nearest real context above (their z-index cannot escape one).
      const actual=flow===4||flow===2&&!positioned?flow:Math.max(flow,phase);
      if(ownHit)context.entries.push({phase:actual,z:0,order,hit:ownHit});
      nextFlow=actual;
    }
    const descendantsClip=g&&r&&style.display!=='contents'?clippedChildren(style,g,r,ownClip,hasTransform||ancestorTransform):ownClip;
    const nextSX=ax+(g?scroll(el._scrollLeft,g.scrollWidth-g.clientWidth):0),nextSY=ay+(g?scroll(el._scrollTop,g.scrollHeight-g.clientHeight):0);
    const children=childrenOf(el,style);
    // Bound pending work as well as visited nodes.
    if(stack.length+seen.size+children.length>100000)throw new DOMException('Hit-test tree budget exceeded','QuotaExceededError');
    for(let i=children.length-1;i>=0;i--)stack.push({el:children[i],context:next,clip:descendantsClip,sx:nextSX,sy:nextSY,fixed:thisFixed,
      ancestorTransform:ancestorTransform||hasTransform,flow:nextFlow,parentDisplay:style.display||'',depth:depth+1});
  }
  // Paint back-to-front within each context, then walk front-to-back.
  // CSS2 ordinary block/float/inline/positioned grouping is represented
  // here; full compositing and every CSS stacking trigger are not.
  const output=[],unique=new Set(),walk=[{context:scene}];
  function append(el){
    if(!el)return;
    const target=retargetTarget(el,doc); // a document never exposes shadow internals
    if(!unique.has(target)){unique.add(target);output.push(target);}
  }
  while(walk.length){
    const item=walk.pop();
    if(item.hit){append(item.hit);continue;}
    const ctx=item.context;
    if(ctx.owner)walk.push({hit:ctx.owner});
    ctx.entries.sort((a,b)=>a.phase-b.phase||a.z-b.z||a.order-b.order);
    for(const entry of ctx.entries)walk.push(entry);
  }
  // CSSOM View includes the document root as the last viewport fallback.
  if(!unique.has(root))output.push(root);
  return output;
}

class StasisDocument extends StasisNode {
  constructor(detached=true,initialize=false) {
    super(9);
    this._detached=!!detached;
    this._implementation=new StasisDOMImplementation();
    this.nodeName = '#document';
    this.readyState = 'complete';
    this._cookieJar = {};
    this._selection = new StasisSelection();
    if(initialize) {
      const html=createElementInternal('html',this);
      const head=createElementInternal('head',this);
      const body=createElementInternal('body',this);
      __stasisSuppressMutations++;
      try {
        if(this._detached)this.appendChild(new StasisDocumentType());
        this.appendChild(html);
        html.appendChild(head);
        html.appendChild(body);
      } finally { __stasisSuppressMutations--; }
    }
    this.activeElement = this.body;
    this._hasFocus = !this._detached; // Active virtual browsing surface.
    this._visibilityState = this._detached ? 'hidden' : 'visible';
    this.compatMode='CSS1Compat';
  }
  get timeline(){return this._detached?null:__stasisDocumentTimeline;}
  get documentElement() { return this.firstElementChild; }
  get head() { return this.documentElement?.namespaceURI==='http://www.w3.org/1999/xhtml'?this.documentElement._childNodes.find(el=>el.namespaceURI==='http://www.w3.org/1999/xhtml'&&el.localName==='head')||null:null; }
  get body() { return this.documentElement?.namespaceURI==='http://www.w3.org/1999/xhtml'?this.documentElement._childNodes.find(el=>el.namespaceURI==='http://www.w3.org/1999/xhtml'&&['body','frameset'].includes(el.localName))||null:null; }
  set body(value) {
    if (!(value instanceof StasisElement)||!['BODY','FRAMESET'].includes(value.tagName)||value.namespaceURI!=='http://www.w3.org/1999/xhtml'||!this.documentElement)
      throw new DOMException('Expected a body or frameset in an HTML document','HierarchyRequestError');
    const old=this.body;
    if(old===value)return;
    if(old)this.documentElement.replaceChild(value,old);else this.documentElement.appendChild(value);
    if(this.activeElement===old)this.activeElement=value;
  }
  get implementation() { return this._implementation; }
  get doctype() { return this._childNodes.find(n=>n.nodeType===10)||null; }
  get contentType() { return 'text/html'; }
  get characterSet() { return 'UTF-8'; }
  get charset() { return this.characterSet; }
  get inputEncoding() { return this.characterSet; }
  hasFocus() { return this===globalThis.document && this._hasFocus; }
  get visibilityState() { return this._visibilityState; }
  get hidden() { return this._visibilityState==='hidden'; }
  get defaultView() { return this===globalThis.document ? globalThis.window : null; }
  get location() { return this===globalThis.document ? globalThis.location : null; }
  get URL() { return this.location ? this.location.href : 'about:blank'; }
  get documentURI() { return this.URL; }
  get domain() { return this.location ? this.location.hostname : ''; }
  set domain(v) { if (String(v).toLowerCase()!==this.domain) throw new DOMException('Changing document origin is unsupported', 'SecurityError'); }
  get referrer() { return ''; }
  get scrollingElement() { return this.compatMode==='BackCompat' ? this.body : this.documentElement; }
  createElement(tag) { return this._xml?this.createElementNS(null,tag):createElementInternal(tag,this); }
  createElementNS(ns,tag) {
    const q=__stasisQName(ns,tag);
    let el;
    if(q.uri==='http://www.w3.org/2000/svg'){
      el=q.local==='svg'?new StasisSVGSVGElement():q.local==='a'?new StasisSVGAElement():new StasisSVGElement();
      initElementFields(el,q.local,this);
    } else if(q.uri==='http://www.w3.org/1999/xhtml'){
      if(q.local===q.local.toLowerCase())el=createElementInternal(q.local,this);
      else {el=new StasisHTMLElement();initElementFields(el,q.local,this);}
    }
    else { el=new StasisElement(q.local);initElementFields(el,q.local,this);if(el.content)delete el.content; }
    el.namespaceURI=q.uri;el.prefix=q.prefix;
    if(this._xml||q.uri!=='http://www.w3.org/1999/xhtml'||q.prefix||q.local!==q.local.toLowerCase()){
      el.localName=q.local;el.tagName=el.nodeName=this._xml||q.uri!=='http://www.w3.org/1999/xhtml'?q.name:q.name.toUpperCase();el._qualifiedName=q.name;
    }
    return el;
  }
  createAttribute(name) {
    name=this._xml?String(name):String(name).toLowerCase();
    if(!/^[A-Za-z_:][A-Za-z0-9_.:-]*$/.test(name))throw new DOMException('Invalid attribute name','InvalidCharacterError');
    return new StasisAttr(__stasisAttrKey,name,'',this);
  }
  createAttributeNS(ns,name){
    const q=__stasisQName(ns,name),attr=new StasisAttr(__stasisAttrKey,q.name,'',this);
    attr.namespaceURI=q.uri;attr.prefix=q.prefix;attr.localName=q.local;return attr;
  }
  createTextNode(data) { const t = new StasisText(data); t.ownerDocument = this; return t; }
  createComment(data) { const c = new StasisComment(data); c.ownerDocument = this; return c; }
  createDocumentFragment() { const f = new StasisDocumentFragment(); f.ownerDocument = this; return f; }
  importNode(node, deep=false) {
    if (!(node instanceof StasisNode)) throw new TypeError('importNode requires a Node');
    if (node.nodeType===9 || node.host) throw new DOMException('Cannot import document or shadow root','NotSupportedError');
    return cloneNodeImpl(node,!!deep,this);
  }
  adoptNode(node) {
    if (!(node instanceof StasisNode)) throw new TypeError('adoptNode requires a Node');
    if (node.nodeType===9 || node.host) throw new DOMException('Cannot adopt document or shadow root','NotSupportedError');
    if(node.nodeType===2&&node.ownerElement)node.ownerElement.removeAttributeNode(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    setOwnerDocumentDeep(node,this); return node;
  }
  createRange() { return new StasisRange(this); }
  createTreeWalker(root, whatToShow, filter) { return new StasisTreeWalker(root, whatToShow, filter); }
  createNodeIterator(root, whatToShow, filter) { return new StasisNodeIterator(root, whatToShow, filter); }
  createEvent(type='Event') {
    const ctor={event:StasisEvent,events:StasisEvent,htmlevents:StasisEvent,customevent:StasisCustomEvent,
      uievent:StasisUIEvent,uievents:StasisUIEvent,mouseevent:StasisMouseEvent,mouseevents:StasisMouseEvent,
      keyboardevent:StasisKeyboardEvent,focusevent:StasisFocusEvent,inputevent:StasisInputEvent}[String(type).toLowerCase()];
    if(!ctor) throw new DOMException('Unsupported event interface','NotSupportedError');
    return new ctor('');
  }
  elementFromPoint(x,y) { if(arguments.length<2)throw new TypeError('elementFromPoint needs two coordinates');return __stasisHitTest(this,x,y)[0]||null; }
  elementsFromPoint(x,y) { if(arguments.length<2)throw new TypeError('elementsFromPoint needs two coordinates');return __stasisHitTest(this,x,y); }
  getElementById(id) { return descendants(this, []).find(el => el.id === id) || null; }
  getElementsByName(name){if(!arguments.length)throw new TypeError('Expected a name');name=String(name);return new NodeList(__stasisCollectionKey,()=>descendants(this,[]).filter(n=>n.namespaceURI==='http://www.w3.org/1999/xhtml'&&n.getAttributeNS(null,'name')===name));}
  get title() {
    const t = descendants(this, []).find(el => el.tagName === 'TITLE');
    return t ? t.textContent : '';
  }
  set title(value) {
    let t = descendants(this, []).find(el => el.tagName === 'TITLE');
    if (!t) {
      t = this.createElement('title');
      if(!this.head)return;
      this.head.appendChild(t);
    }
    t.textContent = String(value);
  }
  get forms() { return __stasisSameCollection(this,'forms',HTMLCollection,()=>descendants(this,[]).filter(el=>el.namespaceURI==='http://www.w3.org/1999/xhtml'&&el.tagName==='FORM')); }
  get images() { return __stasisSameCollection(this,'images',HTMLCollection,()=>descendants(this,[]).filter(el=>el.namespaceURI==='http://www.w3.org/1999/xhtml'&&el.tagName==='IMG')); }
  get links() { return __stasisSameCollection(this,'links',HTMLCollection,()=>descendants(this,[]).filter(el=>el.namespaceURI==='http://www.w3.org/1999/xhtml'&&['A','AREA'].includes(el.tagName)&&el.hasAttributeNS(null,'href'))); }
  get scripts() { return __stasisSameCollection(this,'scripts',HTMLCollection,()=>descendants(this,[]).filter(el=>el.namespaceURI==='http://www.w3.org/1999/xhtml'&&el.tagName==='SCRIPT')); }
  get cookie() {
    if(this!==globalThis.document)return '';
    const now = __stasisNow();
    const parts = [];
    for (const name of Object.keys(this._cookieJar)) {
      const entry = this._cookieJar[name];
      if (entry.expires !== null && entry.expires <= now) { delete this._cookieJar[name]; continue; }
      parts.push(name + '=' + entry.value);
    }
    return parts.join('; ');
  }
  set cookie(value) {
    if(this!==globalThis.document)return;
    const parts = String(value).split(';').map(s => s.trim());
    const first = parts.shift();
    const eq = first.indexOf('=');
    if (eq < 0) return;
    const name = first.slice(0, eq).trim();
    const val = first.slice(eq + 1).trim();
    let expires = null, path = '/', maxAge = null;
    for (const part of parts) {
      const i = part.indexOf('=');
      const k = (i < 0 ? part : part.slice(0, i)).trim().toLowerCase();
      const v = i < 0 ? '' : part.slice(i + 1).trim();
      if (k === 'expires') { const t = Date.parse(v); if (!isNaN(t)) expires = t; }
      else if (k === 'max-age') maxAge = Number(v);
      else if (k === 'path') path = v;
    }
    if (maxAge !== null && !isNaN(maxAge)) expires = __stasisNow() + maxAge * 1000;
    if (expires !== null && expires <= __stasisNow()) { delete this._cookieJar[name]; return; }
    this._cookieJar[name] = { value: val, expires, path };
  }
  getSelection() { return this._selection; }
  // No ambient clipboard or legacy editing-command implementation.
  // Feature detection accurately reports that these commands are unsupported.
  queryCommandSupported(command){return false;}
  // Lifecycle: open clears the body and sets loading, write parses into the
  // body, close moves interactive, fires DOMContentLoaded, then on a guest
  // timer completes and fires load. Ordering with guest timers is therefore
  // deterministic against the injected host clock.
  open() {
    this.readyState = 'loading';
    this.body.innerHTML = '';
    return this;
  }
  write(html) {
    const nodes = parseHTML(String(html), this, 'body');
    for (const node of nodes) this.body.appendChild(node);
  }
  close() {
    const doc = this;
    this.readyState = 'interactive';
    this.dispatchEvent(new StasisEvent('readystatechange', { bubbles: false }));
    this.dispatchEvent(new StasisEvent('DOMContentLoaded', { bubbles: true }));
    globalThis.setTimeout(function () {
      doc.readyState = 'complete';
      doc.dispatchEvent(new StasisEvent('readystatechange', { bubbles: false }));
      if(doc===globalThis.document)globalThis.dispatchEvent(new StasisEvent('load', { bubbles: false }));
      doc.dispatchEvent(new StasisEvent('load', { bubbles: false }));
    }, 0);
  }
}
// DOMParser uses the engine's native HTML tokenizer/tree builder, not the
// approximate fragment parser or a host browser. Returned nodes are ordinary
// guest objects, disconnected from the live browsing context and snapshotable.
const __stasisHTMLNS='http://www.w3.org/1999/xhtml';
const __stasisSVGNS='http://www.w3.org/2000/svg';
const __stasisXMLNS='http://www.w3.org/XML/1998/namespace';
const __stasisXMLNSDecl='http://www.w3.org/2000/xmlns/';
const __stasisXLinkNS='http://www.w3.org/1999/xlink';
// XML 1.0 fifth-edition NameStartChar and NameChar (astral ranges included).
const __stasisNameStart='A-Za-z_\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}';
const __stasisNCName='['+__stasisNameStart+']['+__stasisNameStart+'0-9.\\-\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*';
const __stasisQNameRE=new RegExp('^'+__stasisNCName+'(?::'+__stasisNCName+')?$','u');
const __stasisXMLNameRE=new RegExp('^'+__stasisNCName+'(?::'+__stasisNCName+')?','u');
function __stasisQName(uri,name,doctype=false) {
  uri=uri==null||uri===''?null:String(uri);name=String(name);
  if(!__stasisQNameRE.test(name))throw new DOMException('Invalid qualified name','InvalidCharacterError');
  const pieces=name.split(':'),prefix=pieces.length===2?pieces[0]:null,local=pieces.at(-1);
  if(!doctype&&((prefix!==null&&!uri)||(prefix==='xml'&&uri!==__stasisXMLNS)||((name==='xmlns'||prefix==='xmlns')!==(uri===__stasisXMLNSDecl))))throw new DOMException('Invalid namespace','NamespaceError');
  return {uri,name,prefix,local};
}
class StasisCDATASection extends StasisText {
  constructor(data){super(data);this.nodeType=4;this.nodeName='#cdata-section';}
}
class StasisProcessingInstruction extends StasisText {
  constructor(target,data){super(data);this.nodeType=7;this.nodeName=this.target=String(target);}
}
class StasisXMLDocument extends StasisDocument {
  constructor(type='application/xml'){super(true,false);this._xml=true;this._contentType=type;}
  get contentType(){return this._contentType;}
  get title(){return super.title;}
  createCDATASection(data){data=String(data);if(data.includes(']]>'))throw new DOMException('Invalid CDATA','InvalidCharacterError');const n=new StasisCDATASection(data);n.ownerDocument=this;return n;}
  createProcessingInstruction(target,data){target=String(target);data=String(data);if(!__stasisQNameRE.test(target)||data.includes('?>'))throw new DOMException('Invalid processing instruction','InvalidCharacterError');const n=new StasisProcessingInstruction(target,data);n.ownerDocument=this;return n;}
}
function __stasisXMLCharacters(s) {
  for(const c of s){const n=c.codePointAt(0);if(!(n===9||n===10||n===13||n>=32&&n<=0xD7FF||n>=0xE000&&n<=0xFFFD||n>=0x10000&&n<=0x10FFFF))throw new SyntaxError('Invalid XML character');}
  return s;
}
function __stasisXMLEntities(s) {
  let offset=0,output='';
  for(;;){
    const i=s.indexOf('&',offset);if(i<0)return output+s.slice(offset);
    output+=s.slice(offset,i);
    const m=/^&(?:#([0-9]+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/.exec(s.slice(i));
    if(!m)throw new SyntaxError('Unknown or unterminated XML entity');
    if(m[3])output+=({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"})[m[3]];
    else {const n=parseInt(m[1]||m[2],m[1]?10:16);if(!Number.isFinite(n)||n>0x10FFFF)throw new SyntaxError('Invalid XML character reference');output+=__stasisXMLCharacters(String.fromCodePoint(n));}
    offset=i+m[0].length;
  }
}
function __stasisXMLBaseNamespaces(){return new Map([['',null],['xml',__stasisXMLNS],['xmlns',__stasisXMLNSDecl]]);}
function __stasisXMLRead(source,doc,target,base,fragment=false){
  source=__stasisXMLCharacters(String(source).replace(/\r\n?/g,'\n'));
  if(source.length>1048576)throw new RangeError('DOMParser XML input limit exceeded');
  let i=0,rootCount=0,nodeCount=0;
  const stack=[];
  const parent=()=>stack.at(-1)?.element||target;
  const ns=()=>stack.at(-1)?.namespaces||base;
  const fail=message=>{throw new SyntaxError(message+' at XML offset '+i);};
  const append=node=>{if(++nodeCount>100000)throw new RangeError('DOMParser XML node limit exceeded');parent().appendChild(node);};
  const space=()=>{const start=i;while(i<source.length&&/[ \t\n]/.test(source[i]))i++;return i>start;};
  const name=()=>{const m=__stasisXMLNameRE.exec(source.slice(i));if(!m)fail('Expected XML name');i+=m[0].length;return m[0];};
  const resolve=(q,ns,isAttr)=>{const prefix=q.includes(':')?q.split(':')[0]:null;if(prefix!==null&&(!ns.has(prefix)||!ns.get(prefix)))fail('Undeclared namespace prefix');return prefix===null?(isAttr?null:ns.get('')):ns.get(prefix);};
  if(!fragment&&source.charCodeAt(0)===0xFEFF)i++;
  if(!fragment&&source.startsWith('<?xml ',i)){
    const end=source.indexOf('?>',i+6);if(end<0)fail('Unterminated XML declaration');
    if(!/^<\?xml\s+version\s*=\s*(?:"1\.[01]"|'1\.[01]')(?:\s+encoding\s*=\s*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:\s+standalone\s*=\s*(?:"(?:yes|no)"|'(?:yes|no)'))?\s*\?>$/.test(source.slice(i,end+2)))fail('Malformed XML declaration');
    i=end+2;
  }
  while(i<source.length){
    if(source[i]!=='<'){
      const end=source.indexOf('<',i),text=source.slice(i,end<0?source.length:end);
      if(text.includes(']]>'))fail('Invalid XML text');
      i+=text.length;
      if(!fragment&&!stack.length){if(/[^ \t\n]/.test(text))fail('Text outside XML root');}
      else if(text)append(doc.createTextNode(__stasisXMLEntities(text)));
      continue;
    }
    if(source.startsWith('<!--',i)){
      const end=source.indexOf('-->',i+4);if(end<0)fail('Unterminated comment');
      const data=source.slice(i+4,end);if(data.includes('--')||data.endsWith('-'))fail('Malformed comment');
      append(doc.createComment(data));i=end+3;continue;
    }
    if(source.startsWith('<![CDATA[',i)){
      if(!stack.length&&!fragment)fail('CDATA outside XML root');
      const end=source.indexOf(']]>',i+9);if(end<0)fail('Unterminated CDATA');
      append(doc.createCDATASection(source.slice(i+9,end)));i=end+3;continue;
    }
    if(source.startsWith('<?',i)){
      i+=2;const target=name();if(/^xml$/i.test(target))fail('Unexpected XML declaration');
      const sep=space(),end=source.indexOf('?>',i);
      if(end<0||(!sep&&end!==i))fail('Malformed processing instruction');
      append(doc.createProcessingInstruction(target,source.slice(i,end)));i=end+2;continue;
    }
    if(source.startsWith('<!',i))fail('DTD and external entity processing is not supported');
    if(source.startsWith('</',i)){
      i+=2;const q=name();space();
      if(source[i++]!=='>')fail('Invalid XML end tag');
      if(!stack.length||stack.at(-1).q!==q)fail('Mismatched XML end tag');
      stack.pop();continue;
    }
    i++;
    const q=name(),attributes=[],rawNames=new Set(),namespaces=new Map(ns());
    let empty=false;
    for(;;){
      const sep=space();if(source.startsWith('/>',i)){i+=2;empty=true;break;}
      if(source[i]==='>'){i++;break;}
      if(!sep)fail('Expected whitespace before attribute');
      const a=name();if(rawNames.has(a))fail('Duplicate attribute');rawNames.add(a);
      space();if(source[i++]!=='=')fail('Expected attribute assignment');space();
      const quote=source[i++];if(quote!=='"'&&quote!=="'")fail('Expected quoted attribute');
      const end=source.indexOf(quote,i);if(end<0)fail('Unterminated attribute');
      const raw=source.slice(i,end);if(raw.includes('<'))fail('Invalid attribute character');
      const v=__stasisXMLEntities(raw.replace(/[\t\n]/g,' '));i=end+1;
      if(a==='xmlns'||a.startsWith('xmlns:')){
        const prefix=a==='xmlns'?'':a.slice(6);
        if(prefix==='xmlns'||v===__stasisXMLNSDecl||(prefix==='xml')!==(v===__stasisXMLNS)||prefix!==''&&v==='')fail('Invalid namespace declaration');
        namespaces.set(prefix,v||null);
      }
      attributes.push([a,v]);if(attributes.length>4096)throw new RangeError('DOMParser XML attribute limit exceeded');
    }
    if(stack.length>=256)throw new RangeError('DOMParser XML depth limit exceeded');
    if(!fragment&&!stack.length&&++rootCount!==1)fail('Multiple XML roots');
    const uri=resolve(q,namespaces,false),el=doc.createElementNS(uri,q),expanded=new Set();
    if(el.localName==='script'||el.localName==='link')el._parserInserted=true;
    for(const [a,v] of attributes){
      const uri=a==='xmlns'||a.startsWith('xmlns:')?__stasisXMLNSDecl:resolve(a,namespaces,true);
      const parts=__stasisQName(uri,a),key=String(uri)+'\0'+parts.local;
      if(expanded.has(key))fail('Duplicate expanded attribute');expanded.add(key);
      if(uri)el.setAttributeNS(uri,a,v);else el.setAttribute(a,v);
    }
    append(el);if(!empty)stack.push({q,element:el,namespaces});
  }
  if(stack.length||!fragment&&rootCount!==1)fail('Missing XML root or closing tag');
}
function __stasisXMLFragment(html,element,doc){
  const ns=__stasisXMLBaseNamespaces();
  const chain=[];for(let n=element;n&&n.nodeType===1;n=n.parentElement)chain.unshift(n);
  for(const n of chain){
    if(n.namespaceURI)ns.set(n.prefix||'',n.namespaceURI);
    for(const a of n.attributes)if(a.namespaceURI===__stasisXMLNSDecl)ns.set(a.name==='xmlns'?'':a.localName,a.value||null);
  }
  const f=doc.createDocumentFragment();__stasisXMLRead(html,doc,f,ns,true);return f._childNodes.slice();
}
function __stasisBuildParsedHTML(html){
  if(html.length>1048576)throw new RangeError('DOMParser HTML input limit exceeded');
  if(typeof globalThis.__stasisNativeLayout!=='function')throw new DOMException('Native HTML parser unavailable','NotSupportedError');
  const tree=globalThis.__stasisNativeLayout(html,null,{inertHTML:true});
  if(!tree||!Array.isArray(tree.children))throw new Error('Native parser failed');
  const doc=new StasisDocument(true,false);
  const build=n=>{
    if(n.kind==='text')return doc.createTextNode(n.text||'');
    if(n.kind==='comment')return doc.createComment(n.text||'');
    if(n.kind==='doctype')return new StasisDocumentType(n.name||'html');
    if(n.kind==='fragment'){const f=doc.createDocumentFragment();for(const c of n.children||[])f.appendChild(build(c));return f;}
    if(n.kind!=='element')throw new Error('Unexpected native node kind');
    const el=n.namespace?doc.createElementNS(n.namespace,n.name):doc.createElement(n.name);
    if(el.localName==='script'||el.localName==='link')el._parserInserted=true;
    for(const [name,value] of n.attributes||[]){
      const namespace=el.namespaceURI!==__stasisHTMLNS?(name.startsWith('xlink:')?__stasisXLinkNS:name.startsWith('xml:')?__stasisXMLNS:name==='xmlns'||name.startsWith('xmlns:')?__stasisXMLNSDecl:null):null;
      if(namespace)el.setAttributeNS(namespace,name,value);else el.setAttribute(name,value);
    }
    for(const c of n.children||[])el.appendChild(build(c));
    if(n.template)for(const c of n.template.children||[])(__stasisTemplateContent(el)||el).appendChild(build(c));
    if(n.shadow)throw new Error('Inert parser unexpectedly attached shadow root');
    return el;
  };
  __stasisSuppressMutations++;
  try{for(const child of tree.children)doc.appendChild(build(child));}
  finally{__stasisSuppressMutations--;}
  doc.compatMode=tree.quirks==='quirks'?'BackCompat':'CSS1Compat';doc.activeElement=null;
  return doc;
}
class StasisDOMParser {
  parseFromString(source,type){
    if(arguments.length<2)throw new TypeError('DOMParser requires a source and MIME type');
    source=String(source);type=String(type);
    if(type==='text/html')return __stasisBuildParsedHTML(source);
    if(!['text/xml','application/xml','application/xhtml+xml','image/svg+xml'].includes(type))throw new TypeError('Unsupported DOMParser MIME type');
    const doc=new StasisXMLDocument(type);
    __stasisSuppressMutations++;
    try{
      __stasisXMLRead(source,doc,doc,__stasisXMLBaseNamespaces());return doc;
    }catch(error){
      if(error instanceof RangeError)throw error;
      const failed=new StasisXMLDocument(type);
      const message=failed.createElementNS('http://www.mozilla.org/newlayout/xml/parsererror.xml','parsererror');
      message.textContent=String(error.message||error);failed.appendChild(message);return failed;
    }finally{__stasisSuppressMutations--;}
  }
}

globalThis.document = new StasisDocument(false,true);
globalThis.window = globalThis;
globalThis.self = globalThis;
// These relationships for the top-level virtual browsing context refer
// to its own window. Isolated child realms replace them at bootstrap.
if (typeof globalThis.__stasisWorkerPost!=='function') Object.defineProperties(globalThis,{
  parent:{value:globalThis,configurable:true,writable:true,enumerable:true},
  top:{value:globalThis,enumerable:true},
  frameElement:{get(){return null;},configurable:true,enumerable:true}
});
// The guest context's real global is its Window. Keep its current native
// prototype unchanged (it is also the global lexical environment), and
// brand only this realm's global rather than arbitrary window-like objects.
const __stasisRealmWindow=globalThis;
class StasisWindow extends StasisEventTarget {
  constructor(){throw new TypeError('Illegal constructor');}
  static [Symbol.hasInstance](value){return value===__stasisRealmWindow;}
}
Object.defineProperty(StasisWindow.prototype,Symbol.toStringTag,{value:'Window',configurable:true});
globalThis.Window=StasisWindow;
defineHandlerProperties(StasisNode.prototype);
defineHandlerProperties(globalThis);
globalThis.Node = StasisNode;
globalThis.NodeList=NodeList;
globalThis.HTMLCollection=HTMLCollection;
for(const [property,attribute] of [['ariaLive','aria-live'],['role','role']]){
  Object.defineProperty(StasisElement.prototype,property,{configurable:true,enumerable:true,
    get(){return this.getAttribute(attribute);},set(value){if(value===null)this.removeAttribute(attribute);else this.setAttribute(attribute,String(value));}});
}
globalThis.Attr = StasisAttr;
globalThis.NamedNodeMap = StasisNamedNodeMap;
globalThis.Element = StasisElement;
globalThis.HTMLElement = StasisHTMLElement;
globalThis.HTMLInputElement = StasisHTMLInputElement;
globalThis.HTMLTextAreaElement = StasisHTMLTextAreaElement;
globalThis.HTMLSelectElement = StasisHTMLSelectElement;
globalThis.HTMLOptionElement = StasisHTMLOptionElement;
globalThis.HTMLButtonElement = StasisHTMLButtonElement;
globalThis.HTMLFormElement = StasisHTMLFormElement;
globalThis.HTMLAnchorElement = StasisHTMLAnchorElement;
globalThis.HTMLIFrameElement = StasisHTMLIFrameElement;
globalThis.HTMLScriptElement=StasisHTMLScriptElement;
globalThis.HTMLLinkElement=StasisHTMLLinkElement;
globalThis.HTMLBaseElement=StasisHTMLBaseElement;
globalThis.HTMLStyleElement=StasisHTMLStyleElement;
globalThis.CSSStyleSheet=StasisCSSStyleSheet;
globalThis.CSSRule=StasisCSSRule;
globalThis.CSSRuleList=StasisCSSRuleList;
globalThis.StyleSheetList=StasisStyleSheetList;
globalThis.CSSStyleDeclaration=StasisStyleDeclaration;
globalThis.Animation=StasisAnimation;
globalThis.KeyframeEffect=StasisKeyframeEffect;
globalThis.CSSStyleRule=StasisCSSStyleRule;
globalThis.CSSGroupingRule=StasisCSSGroupingRule;
globalThis.CSSMediaRule=StasisCSSMediaRule;
globalThis.CSSSupportsRule=StasisCSSSupportsRule;
globalThis.CSS={escape:__cssEscape,supports:__cssSupports};
for(const proto of [StasisDocument.prototype,StasisDocumentFragment.prototype]){
  Object.defineProperty(proto,'styleSheets',{get(){return __cssStyleSheets(this);},configurable:true});
  Object.defineProperty(proto,'adoptedStyleSheets',{get(){return __cssAdopted(this);},set(value){__cssSetAdopted(this,value);},configurable:true});
}
globalThis.HTMLImageElement=StasisHTMLImageElement;
globalThis.HTMLMediaElement=StasisHTMLMediaElement;
globalThis.HTMLAudioElement=StasisHTMLAudioElement;
globalThis.HTMLVideoElement=StasisHTMLVideoElement;
globalThis.HTMLSourceElement=StasisHTMLSourceElement;
globalThis.MediaError=StasisMediaError;
globalThis.TimeRanges=StasisTimeRanges;
globalThis.Audio=function(src){const el=document.createElement('audio');el.preload='auto';if(src!==undefined)el.src=src;return el;};
globalThis.Audio.prototype=StasisHTMLAudioElement.prototype;
globalThis.Image=function(width,height){const el=document.createElement('img');if(width!==undefined)el.width=width;if(height!==undefined)el.height=height;return el;};
globalThis.Image.prototype=StasisHTMLImageElement.prototype;
globalThis.SVGAnimatedString=StasisSVGAnimatedString;
globalThis.SVGElement=StasisSVGElement;
globalThis.SVGSVGElement=StasisSVGSVGElement;
globalThis.SVGMatrix=StasisSVGMatrix;
globalThis.SVGPoint=StasisSVGPoint;
globalThis.SVGAElement=StasisSVGAElement;
globalThis.HTMLSlotElement = StasisHTMLSlotElement;
globalThis.Text = StasisText;
globalThis.Comment = StasisComment;
globalThis.DocumentFragment = StasisDocumentFragment;
globalThis.ShadowRoot = StasisDocumentFragment;
globalThis.Document = StasisDocument;
globalThis.HTMLDocument = StasisDocument;
globalThis.DocumentType = StasisDocumentType;
globalThis.DOMImplementation = StasisDOMImplementation;
globalThis.DOMParser=StasisDOMParser;
globalThis.XMLDocument=StasisXMLDocument;
globalThis.CDATASection=StasisCDATASection;
globalThis.ProcessingInstruction=StasisProcessingInstruction;
globalThis.EventTarget = StasisEventTarget;
globalThis.Event = StasisEvent;
globalThis.UIEvent = StasisUIEvent;
globalThis.KeyboardEvent = StasisKeyboardEvent;
globalThis.MouseEvent = StasisMouseEvent;
globalThis.FocusEvent = StasisFocusEvent;
globalThis.InputEvent = StasisInputEvent;
globalThis.CustomEvent = StasisCustomEvent;
globalThis.HashChangeEvent = StasisHashChangeEvent;
globalThis.MutationObserver = StasisMutationObserver;
globalThis.FormData = StasisFormData;
globalThis.NodeFilter = NodeFilterImpl;
globalThis.Range = StasisRange;
globalThis.Selection = StasisSelection;
globalThis.Storage = StasisStorage;
globalThis.localStorage = makeStorageProxy(new StasisStorage());
globalThis.sessionStorage = makeStorageProxy(new StasisStorage());
globalThis.customElements = {
  define: defineCustomElement,
  get: function (name) { return __stasisCustomElements[String(name).toLowerCase()]; },
  whenDefined: function (name) {
    name = String(name).toLowerCase();
    if (__stasisCustomElements[name]) return Promise.resolve(__stasisCustomElements[name]);
    return new Promise(function (resolve) {
      (__stasisCustomWaiters[name] = __stasisCustomWaiters[name] || []).push(resolve);
    });
  },
  upgrade: function (root) {
    for (const el of descendants(root, [])) {
      const ctor = __stasisCustomElements[el.localName];
      if (ctor && !el._isCustom) __stasisUpgradeElement(el,ctor);
    }
  },
};
globalThis.getComputedStyle = getComputedStyleImpl;
globalThis.getSelection = function () { return globalThis.document.getSelection(); };

// Host parse transfer: build guest DOM nodes from a serialized tree the
// host parsed. Guest nodes are authoritative after this; snapshot and
// listeners behave exactly as with guest-parsed DOM.
// Decode the optional native style dictionary without expanding repeated
// inherited strings. Compact maps are immutable and may be shared by
// nodes with identical computed values; CSSOM still delivers independent
// declarations. Legacy providers may supply an expanded computed map.
function __stasisTransferStyleReader(tree) {
  const table=tree.styleTable;
  const styles=table?.styles?.map(ids=>{
    const map=Object.create(null);
    for(const id of ids){
      const pair=table.pairs[id];
      if(!Array.isArray(pair)||pair.length!==2||pair.some(v=>typeof v!=="string"))throw new Error("Invalid layout style pair");
      map[pair[0]]=pair[1];
    }
    return Object.freeze(map);
  });
  return node=>{
    if(node.computedRef===undefined)return node.computed||null;
    if(!Number.isSafeInteger(node.computedRef)||node.computedRef<0||!styles||!styles[node.computedRef])throw new Error("Invalid layout style reference");
    return styles[node.computedRef];
  };
}
globalThis.__stasisLoadTransfer = function (tree) {
  const doc = globalThis.document;
  const computed=__stasisTransferStyleReader(tree);
  function build(node) {
    if (node.kind === 'text') {
      const text=doc.createTextNode(node.text||'');
      if(node.textFragments)text._textFragments=node.textFragments;
      return text;
    }
    if (node.kind === 'comment') return doc.createComment(node.text || '');
    if (node.kind === 'doctype') {
      return new StasisDocumentType(node.name || 'html', node.publicId || '', node.systemId || '');
    }
    if (node.kind === 'fragment' || node.kind === 'document') {
      const frag = doc.createDocumentFragment();
      for (const child of node.children || []) frag.appendChild(build(child));
      return frag;
    }
    const el = node.namespace
      ? doc.createElementNS(node.namespace, node.name)
      : doc.createElement(node.name);
    if (el.tagName==='SCRIPT'||el.tagName==='LINK') el._parserInserted=true;
    __stasisSuppressMutations++;
    try {
      for (const pair of node.attributes || []) el.setAttribute(pair[0], pair[1]);
    } finally { __stasisSuppressMutations--; }
    const style=computed(node);
    if (style) el._computedStyle = style;
    if (node.geometry) el._geometry = node.geometry;
    if (node.columnRules) el._columnRules = node.columnRules;
    for (const child of node.children || []) el.appendChild(build(child));
    if (node.shadow) {
      const root = el.attachShadow({ mode: node.shadowMode === 'closed' ? 'closed' : 'open' });
      for (const child of node.shadow.children || []) root.appendChild(build(child));
    }
    if (node.template) {
      const frag = build(node.template);
      const target = __stasisTemplateContent(el) || el;
      if (frag.nodeType === 11) {
        for (const child of frag._childNodes.slice()) target.appendChild(child);
      }
    }
    return el;
  }
  const removed = doc._childNodes.slice();
  for (const child of removed) { child.parentNode = null; }
  doc._childNodes = [];
  __stasisInvalidateLiveQueries();
  __stasisBaseCandidates.delete(doc);
  let top = 0;
  __stasisSuppressMutations++;
  try {
    for (const child of tree.children || []) { doc.appendChild(build(child)); top++; }
  } finally { __stasisSuppressMutations--; }
  doc.activeElement = doc.body;
  doc._quirks = tree.quirks;
  doc._nativeLayoutInitialized = true;
  doc._stylesheetSources = tree.stylesheet_sources || {};
  doc.compatMode = tree.quirks === 'quirks' ? 'BackCompat' : 'CSS1Compat';
  __stasisInvalidateLiveQueries();
  if (tree.viewport) {
    doc._viewport = tree.viewport;
    globalThis.innerWidth = tree.viewport.width;
    globalThis.innerHeight = tree.viewport.height;
    globalThis.devicePixelRatio = 1;
  }
  if (tree.document_height !== undefined || tree.documentHeight !== undefined) doc._documentHeight = tree.document_height === undefined ? tree.documentHeight : tree.document_height;
  globalThis.__stasisLayoutDirty = false;
  globalThis.scrollX=globalThis.scrollY=globalThis.pageXOffset=globalThis.pageYOffset=0;
  __stasisScheduleLayoutObservers();
  return top;
};

// ---- ES modules (native QuickJS graph; controlled source resolver) ----
// The native WASM loader calls these hooks. Module source, import maps,
// cache identities, pending imports and TLA promises live in the guest heap
// and are part of snapshots. The host owns all network/security policy.
const __stasisModuleSources = Object.create(null);
// Large approved source bytes are retained exactly once by the main native
// loader, not duplicated as a persistent JS/JSON string. Charge those bytes
// conservatively against the same registry accounting as ordinary strings.
const __stasisRawModuleNames = new Set();
const __stasisInlineModuleUrls = Object.create(null);
let __stasisModuleImports = Object.create(null);
let __stasisModuleScopes = Object.create(null);
let __stasisModuleSerial = 0;
let __stasisModuleSourceChars = 0;
let __stasisModuleSourceCount = 0;
let __stasisModuleBase = 'stasis://document/index.html';

function __stasisModuleURL(value, base) {
  const text = String(value);
  if (text.length > 8192 || /[\x00-\x20\\]/.test(text)) throw new TypeError("Invalid module URL");
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(text) &&
      !/^(\/|\.\.?\/|\?|#)/.test(text)) {
    throw new TypeError('Bare module specifier requires an import map: ' + text);
  }
  const u = new URL(text, base);
  if (!['http:', 'https:', 'stasis:'].includes(u.protocol) || !u.host ||
      u.host.includes('@')) throw new TypeError('Unsupported module URL: ' + text);
  // Guest URL is currently a small subset. Canonicalize dot-segments
  // before using the URL as the native module-map key.
  const path = [];
  const parts = u.pathname.split('/');
  for (let i = 0; i < parts.length; ++i) {
    const part = parts[i];
    const dots = part.replace(/%2e/ig, '.');
    if (dots === '.') {
      if (i === parts.length - 1) path.push('');
    } else if (dots === '..') {
      if (path.length > 1) path.pop();
      if (i === parts.length - 1) path.push('');
    } else path.push(part);
  }
  if (path.length === 1 && path[0] === '') path.push('');
  return u.protocol + '//' + u.host.toLowerCase() + path.join('/') + u.search + u.hash;
}
function __stasisModuleAddress(value, base) {
  // HTML src and import-map target URLs treat bare relative paths as URL
  // references; JS imports intentionally reject unmapped bare names.
  const s = String(value);
  return __stasisModuleURL(/^[A-Za-z][A-Za-z0-9+.-]*:|^(\/|\.\.?\/|\?|#)/.test(s) ? s : './' + s, base);
}
function __stasisImportMapEntries(entries, base) {
  const out = Object.create(null);
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return out;
  for (const key of Object.keys(entries)) {
    const target = entries[key];
    let normalizedKey = key;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:|^(\/|\.\.?\/)/.test(key)) {
      try { normalizedKey = __stasisModuleURL(key, base); } catch (_) { continue; }
    }
    if (target === null) { out[normalizedKey] = null; continue; }
    if (typeof target !== 'string') continue;
    try {
      const url = __stasisModuleAddress(target, base);
      if (normalizedKey.endsWith('/') && !url.endsWith('/')) continue;
      out[normalizedKey] = url;
    } catch (_) { /* invalid entries are ignored */ }
  }
  return out;
}
function __stasisMapMatch(specifier, entries) {
  if (Object.prototype.hasOwnProperty.call(entries, specifier)) {
    if (entries[specifier] === null) throw new TypeError('Import map blocked ' + specifier);
    return entries[specifier];
  }
  const prefix = Object.keys(entries).filter(k => k.endsWith('/') && specifier.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  if (!prefix) return undefined;
  if (entries[prefix] === null) throw new TypeError('Import map blocked ' + specifier);
  const value = __stasisModuleAddress(specifier.slice(prefix.length), entries[prefix]);
  if (!value.startsWith(entries[prefix])) throw new TypeError('Import map prefix escaped target');
  return value;
}
globalThis.__stasisModuleNormalize = function (base, specifier) {
  const referrer = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(base)
    ? base : __stasisModuleBase;
  let normalized = String(specifier);
  let urlLike = false;
  try { normalized = __stasisModuleURL(normalized, referrer); urlLike = true; } catch (error) {
    if (/^[A-Za-z][A-Za-z0-9+.-]*:|^(\/|\.\.?\/|\?|#)/.test(normalized)) throw error;
  }
  for (const scope of Object.keys(__stasisModuleScopes).filter(k => referrer.startsWith(k)).sort((a,b) => b.length-a.length)) {
    const matched = __stasisMapMatch(normalized, __stasisModuleScopes[scope]);
    if (matched !== undefined) return matched;
  }
  const match = __stasisMapMatch(normalized, __stasisModuleImports);
  if (match !== undefined) return match;
  if (urlLike) return normalized;
  throw new TypeError('Unmapped bare module specifier: ' + specifier);
};
globalThis.__stasisModuleMetadataUrl = function (name) {
  return __stasisInlineModuleUrls[name] || name;
};
function __stasisPutModuleSource(name, code) {
  if (typeof code !== 'string') throw new TypeError('Module source must be a string');
  // A loaded module has stable identity. Never silently overwrite it.
  if (__stasisRawModuleNames.has(name)) {
    if (!__stasisNativeRawModuleEquals(name,code)) throw new TypeError('Module URL already has different source: '+name);
    return;
  }
  if (Object.prototype.hasOwnProperty.call(__stasisModuleSources, name)) {
    if (__stasisModuleSources[name] !== code) throw new TypeError('Module URL already has different source: ' + name);
    return;
  }
  if (code.length > 8 * 1024 * 1024 ||
      __stasisModuleSourceCount >= 1024 ||
      __stasisModuleSourceChars + code.length > 64 * 1024 * 1024) {
    throw new RangeError('Module registry capacity exceeded');
  }
  __stasisModuleSources[name] = code;
  __stasisModuleSourceCount++;
  __stasisModuleSourceChars += code.length;
}
globalThis.__stasisRegisterModules = function (sources, base) {
  for (const key of Object.keys(sources || {})) {
    const name = __stasisModuleAddress(key, base || __stasisModuleBase);
    __stasisPutModuleSource(name, sources[key]);
  }
};
globalThis.__stasisRegisteredModuleSource = function(name) {
  return Object.prototype.hasOwnProperty.call(__stasisModuleSources,name)?__stasisModuleSources[name]:undefined;
};
globalThis.__stasisRawModuleCapacity = function() {
  return __stasisModuleSourceCount>=1024?0:Math.min(32*1024*1024,64*1024*1024-__stasisModuleSourceChars);
};
globalThis.__stasisReserveRawModuleSource = function(name,bytes) {
  if(__stasisRawModuleNames.has(name)||Object.prototype.hasOwnProperty.call(__stasisModuleSources,name)||
     !Number.isInteger(bytes)||bytes<0||bytes>__stasisRawModuleCapacity()||__stasisModuleSourceCount>=1024)
    throw new RangeError('Module registry capacity exceeded');
  __stasisRawModuleNames.add(name);
  ++__stasisModuleSourceCount;
  __stasisModuleSourceChars+=bytes;
  return true;
};
globalThis.__stasisModuleSource = function (name) {
  if (Object.prototype.hasOwnProperty.call(__stasisModuleSources, name)) return __stasisModuleSources[name];
  if (__stasisRawModuleNames.has(name)) throw new TypeError("Raw source is confined to the top-level native module loader: "+name);
  if (typeof globalThis.__stasisResolveModuleSource === 'function') {
    const source = globalThis.__stasisResolveModuleSource(name);
    if (typeof source === 'string') {
      __stasisPutModuleSource(name, source);
      return source;
    }
  }
  throw new TypeError('Module source unavailable: ' + name);
};

function __stasisEvalClassicSource(code, filename, script, checkpoint=false) {
  const doc=script?.ownerDocument||globalThis.document, previous=doc.currentScript;
  doc.currentScript=script||null;
  try {
    if (typeof globalThis.__stasisEvalClassic === 'function') return globalThis.__stasisEvalClassic(code,filename,checkpoint);
    return (0,eval)(code);
  } finally { doc.currentScript=previous||null; }
}
function __stasisPrepareDynamicScript(script) {
  // Marked parser/fragment scripts use the host's explicit runScripts path.
  // A connected script created via DOM APIs may execute once; the source
  // resolver is the only route to external JS, and enforces host authorization.
  if (globalThis.__stasisFrameScriptAllowed===false || script.ownerDocument!==globalThis.document || !script.isConnected || script._parserInserted || script._scriptStarted || __stasisSuppressMutations>0) return;
  const type=(script.getAttributeNS(null,'type')||'').trim().toLowerCase(), module=type==='module';
  if (!module && !['','text/javascript','application/javascript','text/ecmascript','application/ecmascript'].includes(type)) return;
  if (!module && script.noModule) return;
  const src=script.getAttributeNS(null,'src'), code=script.textContent;
  if (src===null && !code) return;
  script._scriptStarted=true;
  let filename;
  const fail=err=>{
    script._scriptError=String(err?.message||err);
    console.error('Script failed:',script._scriptError,err?.stack||'');
    script.dispatchEvent(new StasisEvent('error'));
  };
  const loaded=()=>script.dispatchEvent(new StasisEvent('load'));
  try {
    if (src!==null && !src.trim()) throw new TypeError('Empty script URL');
    // The resolver currently accepts only a URL. Without an integrity-aware
    // transport we cannot claim SRI verification, so reject such requests.
    if (src!==null && script.getAttributeNS(null,'integrity')) throw new DOMException('Script integrity verification requires host support','NotSupportedError');
    filename=src!==null ? __stasisModuleAddress(src,script.baseURI) : script.baseURI;
    if(module&&src===null){
      filename=filename.replace(/#.*$/,'')+'#stasis-inline-'+(++__stasisModuleSerial);
      __stasisInlineModuleUrls[filename]=script.baseURI;
      __stasisPutModuleSource(filename,code);
    }
  } catch(err){fail(err);return;}
  if(module) {
    // Import is queued in the native heap; promise reactions and listener
    // objects survive freeze/restore while the explicit resolver fetches.
    setTimeout(()=>{if(script.ownerDocument===globalThis.document)import(filename).then(loaded,fail)},0);
  } else if(src!==null) {
    setTimeout(()=>{
      if(script.ownerDocument!==globalThis.document)return;
      try{__stasisEvalClassicSource(__stasisModuleSource(filename),filename,script,true);}
      catch(err){fail(err);return;}
      loaded();
    },0);
  } else {
    try{__stasisEvalClassicSource(code,filename,script);}catch(err){fail(err);}
  }
}

function __stasisPrepareStylesheet(link) {
  // Initial transfer/fragment links are owned by the embedder's existing
  // stylesheet source map. Only DOM-created stylesheet resources start here.
  if (link.ownerDocument!==globalThis.document || !link.isConnected || link._parserInserted || __stasisSuppressMutations>0) return;
  const rel=link.rel.toLowerCase().split(/\s+/);
  const raw=link.getAttributeNS(null,'href');
  if(!rel.includes('stylesheet')||raw===null||!raw.trim()) {
    link._stylesheetRequest=null;return;
  }
  const url=link.href;
  if(link._stylesheetRequest===url)return;
  link._stylesheetRequest=url;
  setTimeout(()=>{
    if(link._stylesheetRequest!==url)return;
    // Do not attach stale content after removal or a concurrent href/rel change.
    if(link.ownerDocument!==globalThis.document||!link.isConnected||link.href!==url||!link.rel.toLowerCase().split(/\s+/).includes('stylesheet')){
      link._stylesheetRequest=null;return;
    }
    try{
      if(link.integrity)throw new DOMException('Stylesheet integrity verification requires host support','NotSupportedError');
      if(!/^(https?|stasis):\/\//i.test(url))throw new TypeError('Unsupported stylesheet URL');
      const doc=link.ownerDocument;
      if(!doc||!doc._nativeLayoutInitialized)throw new DOMException('Native stylesheet provider required','NotSupportedError');
      const existing=doc._stylesheetSources||{};
      let text=Object.prototype.hasOwnProperty.call(existing,url)?existing[url]:undefined;
      if(typeof text!=='string' && typeof globalThis.__stasisResolveModuleSource==='function')text=globalThis.__stasisResolveModuleSource(url);
      if(typeof text!=='string')throw new TypeError('Stylesheet source unavailable: '+url);
      if(text.length>8*1024*1024)throw new RangeError('Stylesheet resource capacity exceeded');
      const cache=Object.assign(Object.create(null),existing);
      cache[raw]=text;cache[url]=text;
      if(Object.keys(cache).length>1024||Object.values(cache).reduce((total,source)=>total+(typeof source==='string'?source.length:0),0)>64*1024*1024)
        throw new RangeError('Stylesheet cache capacity exceeded');
      doc._stylesheetSources=cache;
      __stasisInvalidateLayout();
    }catch(err){
      link._stylesheetError=String(err?.message||err);
      console.error('Stylesheet failed:',link._stylesheetError);
      link.dispatchEvent(new StasisEvent('error'));
      return;
    }
    link.dispatchEvent(new StasisEvent('load'));
  },0);
}

// Execute scripts in deterministic order: classic in document order, then
// defer/module, then async. A native module's import promise gates the
// following scripts (including pending top-level await). Return the live
// results array: the host drains pending jobs before serialization, but
// unresolved promises are honestly reported as pending until tick/resume.
globalThis.__stasisRunScripts = function (entries, documentUrl) {
  const doc = globalThis.document;
  const scriptEls = doc.scripts || [];
  const context = typeof globalThis.__stasisNetworkContext === 'function'
    ? globalThis.__stasisNetworkContext() : null;
  const candidate = documentUrl || doc._stasisInheritedBaseURL || (context && context.scope ? context.document : globalThis.location.href);
  try { __stasisModuleBase = __stasisModuleURL(candidate, __stasisModuleBase); }
  catch (error) {
    if (documentUrl) throw error;
    __stasisModuleBase = 'stasis://document/index.html';
  }
  if (context && context.scope && __stasisModuleURL(context.document, __stasisModuleBase) !== __stasisModuleBase) {
    throw new TypeError('Module document URL differs from configured network document');
  }
  if (documentUrl && !doc._stasisInheritedBaseURL && !(context && context.scope)) {
    const u = new URL(__stasisModuleBase);
    Object.assign(globalThis.location, { href: __stasisModuleBase, protocol: u.protocol, host: u.host,
      hostname: u.hostname, port: u.port, pathname: u.pathname, search: u.search, origin: u.origin });
  }
  // <base href> affects document-relative module sources and imports.
  const baseEl = doc.querySelector && doc.querySelector('base[href]');
  if (baseEl) {
    try { __stasisModuleBase = __stasisModuleAddress(baseEl.getAttributeNS(null,'href'), __stasisModuleBase); }
    catch (_) { /* invalid base */ }
  }
  __stasisModuleImports = Object.create(null);
  __stasisModuleScopes = Object.create(null);
  for (const el of scriptEls) {
    if ((el.getAttributeNS(null,'type') || '').trim().toLowerCase() !== 'importmap') continue;
    try {
      const map = JSON.parse(el.textContent || '{}');
      Object.assign(__stasisModuleImports, __stasisImportMapEntries(map.imports, __stasisModuleBase));
      for (const scope of Object.keys(map.scopes || {})) {
        const key = __stasisModuleAddress(scope, __stasisModuleBase);
        __stasisModuleScopes[key] = __stasisImportMapEntries(map.scopes[scope], __stasisModuleBase);
      }
    } catch (_) { /* invalid import map does not execute as JS */ }
  }
  const results = [];
  globalThis.__stasisScriptResults = results;
  const names = new Map();
  for (const entry of entries) {
    if (entry.kind !== 'module') continue;
    try {
      const name = entry.src
        ? __stasisModuleAddress(entry.src, __stasisModuleBase)
        : __stasisModuleBase.replace(/#.*$/, '') + '#stasis-inline-' + (++__stasisModuleSerial);
      if (!entry.src) __stasisInlineModuleUrls[name] = documentUrl || __stasisModuleBase;
      if (typeof entry.code === 'string') __stasisPutModuleSource(name, entry.code);
      names.set(entry, name);
    } catch (error) { names.set(entry, error); }
  }
  let cursor = 0;
  function advance() {
    while (cursor < entries.length) {
      const entry = entries[cursor++];
      const result = { index: entry.index, kind: entry.kind, src: entry.src || null };
      results.push(result);
      if (entry.kind === 'module') {
        const name = names.get(entry);
        if (typeof name !== 'string') {
          result.status = 'error'; result.error = String(name && name.message || name);
          continue;
        }
        result.status = 'pending';
        // Native import: QuickJS owns live bindings, cyclic module graphs,
        // namespace identity, dynamic import, and top-level await.
        doc.currentScript = null;
        import(name).then(
          () => { result.status = 'ok'; advance(); },
          error => { result.status = 'error'; result.error = String(error && error.message || error); advance(); }
        );
        return;
      }
      if (entry.kind === 'skipped' || entry.code === undefined || entry.code === null) {
        result.status = 'skipped'; result.reason = entry.reason || null;
        continue;
      }
      try {
        __stasisEvalClassicSource(entry.code,entry.src ? __stasisModuleAddress(entry.src,__stasisModuleBase) : __stasisModuleBase,scriptEls[entry.index]||null,true);
        result.status = 'ok';
      } catch (error) {
        result.status = 'error';
        result.error = String(error && error.message ? error.message : error);
      }
    }
  }
  advance();
  return results;
};

// ---- Guest mutation relayout ----
var __stasisLayoutBusy = false;
function __stasisInvalidateLayout() {
  globalThis.__stasisLayoutDirty = true;
  __stasisScheduleLayoutObservers();
}
function __stasisEnsureLayout() {
  if (!globalThis.__stasisLayoutDirty || __stasisLayoutBusy) return;
  if (typeof globalThis.__stasisRelayoutHost === "function" || typeof globalThis.__stasisNativeLayout === "function")
    globalThis.__stasisRelayout();
  else if (document._nativeLayoutInitialized) throw new Error("Native layout provider required for dirty layout");
}
globalThis.__stasisSerializeForRelayout = function () {
  const doc = globalThis.document;
  function build(n) {
    if (n.nodeType === 3 || n.nodeType === 8) return {kind:n.nodeType===3?"text":"comment",text:n.data};
    if (n.nodeType === 10) return {kind:"doctype",name:n.name||n.nodeName};
    const result = {kind:"element",name:n.localName,namespace:n.namespaceURI||null,
      attributes:n._attributeRecords?n._attributeRecords.filter(a=>a.namespaceURI===null||a.prefix!==null).map(a=>[a.name,a.value]):__stasisAttributePairs(n),children:n._childNodes.map(build)};
    const animation=__stasisAnimationStyles(n);
    if(animation){
      const index=result.attributes.findIndex(pair=>pair[0]==='style');
      const original=index<0?'':result.attributes[index][1];
      const css=(original?original+';':'')+Object.keys(animation).map(k=>k+': '+animation[k]+';').join(' ');
      if(index<0)result.attributes.push(['style',css]);else result.attributes[index]=['style',css];
    }
    if(n._cssomSheet){
      const css=n._cssomSheet._override();
      if(css!==null)result.cssomSource=css;
    }
    const template=__stasisTemplateContent(n);if(template)result.template={children:template._childNodes.map(build)};
    if (n._shadowRoot) {
      result.shadow={children:n._shadowRoot._childNodes.map(build),adoptedStyles:__cssAdoptedSources(n._shadowRoot)};
      result.shadowMode=n._shadowRoot.mode;
    }
    return result;
  }
  return {tree:{quirks:doc._quirks||(doc.compatMode==="BackCompat"?"quirks":"no-quirks"),children:doc._childNodes.map(build),adoptedStyles:__cssAdoptedSources(doc)},
    viewport:doc._viewport||{width:globalThis.innerWidth||1024,height:globalThis.innerHeight||768},
    stylesheets:doc._stylesheetSources||{},nativeTransferred:!!doc._nativeLayoutInitialized,dirty:!!globalThis.__stasisLayoutDirty};
};
// Apply a fresh transfer tree's geometry/computed styles onto the
// existing guest nodes, matched by child path, kind and element name.
// Node identity, listeners, and application state are untouched.
globalThis.__stasisApplyGeometry = function (tree) {
  const doc = globalThis.document;
  const computed=__stasisTransferStyleReader(tree);
  let applied = 0;
  let mismatches = 0;
  function applyChildren(transferNodes, guestParent) {
    const nodes=transferNodes||[], guests=guestParent._childNodes||[];
    const count=Math.max(nodes.length,guests.length);
    for(let i=0;i<count;i++){
      const t=nodes[i],g=guests[i];
      if(!t||!g){mismatches++;continue;}
      if(t.kind==='text'&&g.nodeType===3){
        if(t.text!==g.data){mismatches++;g._textFragments=null;continue;}
        g._textFragments=t.textFragments||null;
        continue;
      }
      if((t.kind==='comment'&&g.nodeType===8)||(t.kind==='doctype'&&g.nodeType===10))continue;
      if(t.kind!=='element'||g.nodeType!==1||String(t.name).toLowerCase()!==g.localName.toLowerCase()){
        mismatches++;
        continue;
      }
      g._geometry = t.geometry || null;
      if (t.geometry) applied++;
      g._computedStyle = computed(t);
      g._columnRules = t.columnRules || [];
      applyChildren(t.children, g);
      const template=__stasisTemplateContent(g);if (t.template && template) applyChildren(t.template.children, template);
      if (t.shadow && g._shadowRoot) applyChildren(t.shadow.children, g._shadowRoot);
    }
  }
  applyChildren(tree.children, doc);
  if (tree.viewport) {
    doc._viewport = tree.viewport;
    globalThis.innerWidth = tree.viewport.width;
    globalThis.innerHeight = tree.viewport.height;
  }
  if (tree.document_height !== undefined || tree.documentHeight !== undefined) doc._documentHeight = tree.document_height === undefined ? tree.documentHeight : tree.document_height;
  doc._stylesheetSources = tree.stylesheet_sources || {};
  doc._nativeLayoutInitialized = true;
  globalThis.__stasisLayoutDirty = mismatches !== 0;
  if (!__stasisLayoutObserverDelivering) __stasisScheduleLayoutObservers();
  return { applied, mismatches, dirty: globalThis.__stasisLayoutDirty };
};
// One-call relayout when the host registered __stasisRelayoutHost
// (see relayout_host_entry in the Rust host). Without it, returns the
// serialized document for host-driven relayout instead of guessing.
globalThis.__stasisRelayout = function (options) {
  const payload = globalThis.__stasisSerializeForRelayout();
  const host = globalThis.__stasisRelayoutHost || globalThis.__stasisNativeLayout;
  if (typeof host !== "function") return {dirty:payload.dirty,tree:payload.tree,viewport:payload.viewport,needsHost:true};
  const extras = {stylesheets:Object.assign({}, payload.stylesheets, options && options.stylesheets),nativeTransferred:payload.nativeTransferred,compactStyles:true};
  __stasisLayoutBusy = true;
  try {
    const tree = host(payload.tree, payload.viewport, extras);
    if (!tree) {
      if (payload.nativeTransferred) throw new Error("Native layout provider required for dirty layout");
      return {dirty:payload.dirty,tree:payload.tree,viewport:payload.viewport,needsHost:true};
    }
    return globalThis.__stasisApplyGeometry(tree);
  } finally { __stasisLayoutBusy = false; }
};

// Layout observation: geometry originates from the native layout engine.
// Delivery is a coalesced guest checkpoint, not a paint/compositor phase.
var __stasisLayoutObservers = [];
var __stasisLayoutObserverScheduled = false;
var __stasisLayoutObserverDelivering = false;
// Bound automatic layout observation to one batch per outer host eval.
// Explicit geometry/style reads still call the synchronous native layout.
const __stasisLayoutCheckpoint = typeof globalThis.__stasisNativeCheckpoint==="function" ? globalThis.__stasisNativeCheckpoint : null;
let __stasisLayoutObserverLastCheckpoint = null;
function __stasisScheduleLayoutObservers() {
  if (!__stasisLayoutObservers || !__stasisLayoutObservers.length || __stasisLayoutObserverScheduled) return;
  __stasisLayoutObserverScheduled = true;
  const run = () => {
    __stasisLayoutObserverScheduled = false;
    __stasisLayoutObserverDelivering = true;
    if(__stasisLayoutCheckpoint)__stasisLayoutObserverLastCheckpoint=__stasisLayoutCheckpoint();
    try {
      __stasisEnsureLayout();
      for (const ob of __stasisLayoutObservers.slice()) {
        ob._sample();
        const records=ob.takeRecords();
        if (records.length) {
          try {ob._callback(records,ob);} catch(error) {console.error(error);}
        }
      }
    } finally {__stasisLayoutObserverDelivering=false;}
  };
  if (__stasisLayoutObserverDelivering || (__stasisLayoutCheckpoint && __stasisLayoutObserverLastCheckpoint===__stasisLayoutCheckpoint())) setTimeout(run,16); else queueMicrotask(run);
}
function __stasisObserverRect(x,y,w,h) { return {x,y,left:x,top:y,right:x+w,bottom:y+h,width:w,height:h}; }
const __stasisResizeEntryToken={};
class StasisResizeObserverSize {
  #inline;#block;
  constructor(token,inlineSize,blockSize){
    if(token!==__stasisResizeEntryToken)throw new TypeError('Illegal constructor');
    this.#inline=inlineSize;this.#block=blockSize;
  }
  get inlineSize(){return this.#inline;}
  get blockSize(){return this.#block;}
}
class StasisResizeObserverEntry {
  #target;#rect;#content;#border;#device;
  constructor(token,target,rect,content,border,device){
    if(token!==__stasisResizeEntryToken)throw new TypeError('Illegal constructor');
    this.#target=target;
    this.#rect=Object.freeze(rect);
    this.#content=Object.freeze([content]);this.#border=Object.freeze([border]);this.#device=Object.freeze([device]);
  }
  get target(){return this.#target;}
  get contentRect(){return this.#rect;}
  get contentBoxSize(){return this.#content;}
  get borderBoxSize(){return this.#border;}
  get devicePixelContentBoxSize(){return this.#device;}
}
for(const [Ctor,name] of [[StasisResizeObserverSize,'ResizeObserverSize'],[StasisResizeObserverEntry,'ResizeObserverEntry']]){
  Object.defineProperty(Ctor.prototype,Symbol.toStringTag,{value:name,configurable:true});
  for(const key of Object.getOwnPropertyNames(Ctor.prototype))if(key!=='constructor')Object.defineProperty(Ctor.prototype,key,{enumerable:true});
}
class StasisResizeObserver {
  constructor(callback) {
    if (typeof callback!=="function") throw new TypeError("ResizeObserver callback must be a function");
    this._callback=callback; this._targets=new Map();this._queue=[];
  }
  observe(target, options) {
    if (!target||target.nodeType!==1) throw new TypeError("ResizeObserver target must be an Element");
    const box=options&&options.box||"content-box";
    if (!["content-box","border-box","device-pixel-content-box"].includes(box)) throw new TypeError("invalid resize box");
    this._targets.set(target,{box,last:null});
    if (!__stasisLayoutObservers.includes(this)) __stasisLayoutObservers.push(this);
    __stasisScheduleLayoutObservers();
  }
  unobserve(target) {this._targets.delete(target);if(!this._targets.size)this.disconnect();}
  disconnect() {this._targets.clear();this._queue=[];__stasisLayoutObservers=__stasisLayoutObservers.filter(o=>o!==this);}
  takeRecords(){const q=this._queue;this._queue=[];return q;}
  _sample(){
    for (const [target,state] of this._targets) {
      const g=target.isConnected&&target._geometry;
      const cw=g?g.contentWidth:0,ch=g?g.contentHeight:0,bw=g?g.width:0,bh=g?g.height:0;
      const writing=target._computedStyle&&target._computedStyle["writing-mode"]||"horizontal-tb";
      const size=(w,h)=>new StasisResizeObserverSize(__stasisResizeEntryToken,writing.startsWith("horizontal")?w:h,writing.startsWith("horizontal")?h:w);
      const selected=state.box==="border-box"?[bw,bh]:[cw,ch];
      if (state.last && state.last[0]===selected[0] && state.last[1]===selected[1]) continue;
      state.last=selected;
      this._queue.push(new StasisResizeObserverEntry(__stasisResizeEntryToken,target,__stasisObserverRect(0,0,cw,ch),size(cw,ch),size(bw,bh),size(cw,ch)));
    }
  }
}
function __stasisIntersect(a,b) {
  const x=Math.max(a.left,b.left),y=Math.max(a.top,b.top),r=Math.min(a.right,b.right),d=Math.min(a.bottom,b.bottom);
  return {touch:r>=x&&d>=y,rect:__stasisObserverRect(x,y,Math.max(0,r-x),Math.max(0,d-y))};
}
function __stasisParseMargin(value) {
  const parts=String(value||"0px").trim().split(/\s+/);
  if(!parts.length||parts.length>4||!parts.every(p=>/^-?(?:\d+\.?\d*|\.\d+)(?:px|%)$/.test(p)))throw new SyntaxError("invalid rootMargin");
  return [parts[0],parts[1]||parts[0],parts[2]||parts[0],parts[3]||parts[1]||parts[0]];
}
class StasisIntersectionObserver {
  constructor(callback,options) {
    if(typeof callback!=="function")throw new TypeError("IntersectionObserver callback must be a function");
    options=options||{};
    this._callback=callback;this._targets=new Map();this._queue=[];
    this.root=options.root||null;
    if(this.root&&this.root.nodeType!==1&&this.root.nodeType!==9)throw new TypeError("invalid IntersectionObserver root");
    this._margin=__stasisParseMargin(options.rootMargin);this.rootMargin=this._margin.join(" ");
    const t=options.threshold===undefined?[0]:(Array.isArray(options.threshold)?options.threshold:[options.threshold]);
    this.thresholds=[...new Set(t.map(Number))].sort((a,b)=>a-b);
    if(this.thresholds.some(n=>!Number.isFinite(n)||n<0||n>1))throw new RangeError("invalid threshold");
    if(!this.thresholds.length)this.thresholds=[0];
  }
  observe(target){if(!target||target.nodeType!==1)throw new TypeError("IntersectionObserver target must be an Element");if(!this._targets.has(target))this._targets.set(target,null);if(!__stasisLayoutObservers.includes(this))__stasisLayoutObservers.push(this);__stasisScheduleLayoutObservers();}
  unobserve(target){this._targets.delete(target);if(!this._targets.size)this.disconnect();}
  disconnect(){this._targets.clear();this._queue=[];__stasisLayoutObservers=__stasisLayoutObservers.filter(o=>o!==this);}
  takeRecords(){const q=this._queue;this._queue=[];return q;}
  _sample(){
    const root=this.root&&this.root.nodeType===1?this.root.getBoundingClientRect():__stasisObserverRect(0,0,globalThis.innerWidth||0,globalThis.innerHeight||0);
    const m=this._margin.map(p=>parseFloat(p)*(p.endsWith("%")?root.width/100:1));
    const bounds=__stasisObserverRect(root.x-m[3],root.y-m[0],root.width+m[1]+m[3],root.height+m[0]+m[2]);
    for(const [target,last] of this._targets){
      const rect=target.getBoundingClientRect();
      let hit=__stasisIntersect(rect,bounds);
      let connected=!!(target.isConnected&&target._geometry&&(!this.root||this.root.contains(target)));
      for(let n=target.parentNode;connected&&n&&n!==this.root;n=n.parentNode||n.host){
        if(n.nodeType===1&&n._geometry){
          const style=n._computedStyle||{};
          if(["hidden","scroll","auto","clip"].includes(style.overflow)||["hidden","scroll","auto","clip"].includes(style["overflow-x"])||["hidden","scroll","auto","clip"].includes(style["overflow-y"])){
            const clipped=__stasisIntersect(hit.rect,n.getBoundingClientRect());hit={touch:hit.touch&&clipped.touch,rect:clipped.rect};
          }
        }
      }
      const isIntersecting=connected&&hit.touch;
      const area=rect.width*rect.height;
      const ratio=isIntersecting?(area?Math.max(0,Math.min(1,hit.rect.width*hit.rect.height/area)):1):0;
      const threshold=this.thresholds.filter(n=>n<=ratio).length;
      if(last&&last.threshold===threshold&&last.isIntersecting===isIntersecting)continue;
      this._targets.set(target,{threshold,isIntersecting});
      this._queue.push({time:__stasisNow(),target,rootBounds:bounds,boundingClientRect:rect,intersectionRect:isIntersecting?hit.rect:__stasisObserverRect(0,0,0,0),isIntersecting,intersectionRatio:ratio});
    }
  }
}
globalThis.ResizeObserver=StasisResizeObserver;
globalThis.ResizeObserverEntry=StasisResizeObserverEntry;
globalThis.ResizeObserverSize=StasisResizeObserverSize;
globalThis.IntersectionObserver=StasisIntersectionObserver;
globalThis.scrollX=globalThis.scrollY=globalThis.pageXOffset=globalThis.pageYOffset=0;
globalThis.scrollTo=function(x,y){
  __stasisEnsureLayout();
  if(typeof x==="object"){y=x.top;x=x.left;}
  const doc=globalThis.document;
  if(x!==undefined)globalThis.scrollX=globalThis.pageXOffset=Math.max(0,Math.min(Number(x)||0,(doc.documentElement?doc.documentElement.scrollWidth:0)-(globalThis.innerWidth||0)));
  if(y!==undefined)globalThis.scrollY=globalThis.pageYOffset=Math.max(0,Math.min(Number(y)||0,(doc._documentHeight||0)-(globalThis.innerHeight||0)));
  __stasisScheduleLayoutObservers();
};
// Embedders explicitly model virtual window focus; no OS window is required.
globalThis.__stasisSetDocumentFocus = function (focused) {
  const value=!!focused,doc=globalThis.document;
  if (doc._hasFocus!==value) {
    doc._hasFocus=value;
    globalThis.dispatchEvent(new StasisFocusEvent(value?'focus':'blur'));
  }
  return value;
};
globalThis.__stasisSetDocumentVisibility = function (state) {
  const value=String(state),doc=globalThis.document;
  if(value!=='visible'&&value!=='hidden')throw new TypeError('Invalid document visibility');
  if(doc._visibilityState!==value){
    doc._visibilityState=value;doc.dispatchEvent(new StasisEvent('visibilitychange'));
  }
  return value;
};
globalThis.__stasisSetViewport=function(width,height){
  width=Number(width);height=Number(height);
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<0||height<0||width>100000||height>100000)throw new RangeError("invalid viewport");
  document._viewport={width,height};globalThis.innerWidth=width;globalThis.innerHeight=height;
  __stasisInvalidateLayout();
};
globalThis.scrollBy=function(x,y){if(typeof x==="object"){y=x.top;x=x.left;}globalThis.scrollTo((globalThis.scrollX||0)+(Number(x)||0),(globalThis.scrollY||0)+(Number(y)||0));};

globalThis.__stasisDomVersion = '1';
'stasis-guest-ready';
