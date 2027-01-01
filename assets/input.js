// Explicit embedder pointer actions, guest-owned active/capture state.
// No native mouse service or synthetic "trusted" event claims.
(() => {
  const active = new Map(), capture = new Map(), notified = new Map();
  const numeric=(v,fallback=0)=>Number.isFinite(Number(v))?Number(v):fallback;
  class PointerEvent extends MouseEvent {
    constructor(type, options={}) {
      super(type, options);
      this.pointerId=Math.trunc(numeric(options.pointerId));
      this.width=Math.max(0,numeric(options.width,1));this.height=Math.max(0,numeric(options.height,1));
      this.pressure=Math.max(0,Math.min(1,numeric(options.pressure)));
      this.tangentialPressure=Math.max(-1,Math.min(1,numeric(options.tangentialPressure)));
      this.tiltX=Math.max(-90,Math.min(90,numeric(options.tiltX)));
      this.tiltY=Math.max(-90,Math.min(90,numeric(options.tiltY)));
      this.twist=((Math.trunc(numeric(options.twist))%360)+360)%360;
      this.pointerType=String(options.pointerType||'');this.isPrimary=!!options.isPrimary;
    }
    getCoalescedEvents(){return [];}
    getPredictedEvents(){return [];}
  }
  Object.defineProperty(globalThis,'PointerEvent',{value:PointerEvent,writable:true,configurable:true});
  for(const [name,axis] of [['offsetX','x'],['offsetY','y']])Object.defineProperty(MouseEvent.prototype,name,{
    configurable:true,get(){
      const coordinate=axis==='x'?this.clientX:this.clientY;
      if(!(this.target instanceof Element))return coordinate;
      const box=this.target.getBoundingClientRect();
      return coordinate-(axis==='x'?box.left:box.top);
    }
  });
  function activeId(id) {
    id=Math.trunc(Number(id));if(!active.has(id))throw new DOMException('Pointer is not active','NotFoundError');return id;
  }
  Object.defineProperties(Element.prototype,{
    setPointerCapture:{value:function(id){
      id=activeId(id);if(!this.isConnected)throw new DOMException('Element is not connected','InvalidStateError');
      capture.set(id,this);
    },writable:true,configurable:true},
    releasePointerCapture:{value:function(id){id=activeId(id);if(capture.get(id)===this)capture.delete(id);},writable:true,configurable:true},
    hasPointerCapture:{value:function(id){return capture.get(Math.trunc(Number(id)))===this;},writable:true,configurable:true}
  });
  function captureChanged(id,options) {
    let previous=notified.get(id),current=capture.get(id);
    if(current&&!current.isConnected){capture.delete(id);current=undefined;}
    if(previous!==current){
      if(previous){notified.delete(id);previous.dispatchEvent(new PointerEvent('lostpointercapture',{...options,bubbles:true}));}
      if(current){notified.set(id,current);current.dispatchEvent(new PointerEvent('gotpointercapture',{...options,bubbles:true}));}
    }
  }
  const dispatch=(target,type,input={})=>{
    if(!(target instanceof Element)||!target.isConnected)throw new TypeError('Pointer target must be a connected element');
    if(!['pointerdown','pointermove','pointerup','pointercancel','pointerover','pointerout','pointerenter','pointerleave'].includes(type))throw new TypeError('Unsupported pointer action');
    const id=input.pointerId===undefined?1:Math.trunc(Number(input.pointerId));
    if(!Number.isSafeInteger(id)||id<=0)throw new TypeError('Invalid pointer ID');
    const down=type==='pointerdown',up=type==='pointerup'||type==='pointercancel';
    if(down&&active.has(id))throw new DOMException('Pointer is already active','InvalidStateError');
    if(up&&!active.has(id))throw new DOMException('Pointer is not active','NotFoundError');
    if(down)active.set(id,true);
    const opts={
      bubbles:true,cancelable:type!=='pointercancel',composed:true,
      pointerType:'mouse',isPrimary:true,
      width:1,height:1,buttons:up?0:active.has(id)?1:0,button:(down||up)?0:-1,
      pressure:!up&&active.has(id)?0.5:0,...input,pointerId:id
    };
    captureChanged(id,opts);
    const destination=capture.get(id)||target;
    try{return destination.dispatchEvent(new PointerEvent(type,opts));}
    finally{
      if(up){capture.delete(id);active.delete(id);captureChanged(id,opts);}
    }
  };
  Object.defineProperty(globalThis,'__stasisDispatchPointer',{value:dispatch});
  // A new native document is a new input surface; relayout never resets it.
  const load=globalThis.__stasisLoadTransfer;
  if(typeof load==='function')globalThis.__stasisLoadTransfer=function(...args){
    active.clear();capture.clear();notified.clear();return load(...args);
  };
  // The guest's screen is a virtual viewport, not a physical monitor.
  class ScreenOrientation extends EventTarget {
    get type(){return globalThis.innerWidth>=globalThis.innerHeight?'landscape-primary':'portrait-primary';}
    get angle(){return 0;}
  }
  const orientation=new ScreenOrientation();
  class Screen extends EventTarget {
    get width(){return Math.max(0,Number(globalThis.innerWidth)||0);}
    get height(){return Math.max(0,Number(globalThis.innerHeight)||0);}
    get availWidth(){return this.width;}
    get availHeight(){return this.height;}
    get colorDepth(){return 24;}
    get pixelDepth(){return 24;}
    get orientation(){return orientation;}
  }
  Object.defineProperty(globalThis,'Screen',{value:Screen,writable:true,configurable:true});
  Object.defineProperty(globalThis,'screen',{value:new Screen(),configurable:true});
  Object.assign(navigator,{appVersion:navigator.userAgent,hardwareConcurrency:1,maxTouchPoints:0,vendor:''});
})();
