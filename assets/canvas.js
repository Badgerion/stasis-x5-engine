function StasisInstallCanvasRealm(){
'use strict';
// Bounded, snapshotable software Canvas 2D. Pixel data, paths, state and
// callbacks are ordinary objects in the guest heap, not host GPU handles.
const MAX_SIDE=4096, MAX_PIXELS=8*1024*1024, MAX_POINTS=16384, MAX_RASTER_EDGES=65536, MAX_SCAN_WORK=8000000, MAX_CLIP_BYTES=32*1024*1024;
const I=[1,0,0,1,0,0], TAU=2*Math.PI, EPS=1e-9;
const finite=(...a)=>a.every(x=>Number.isFinite(Number(x)));
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const quota=m=>new DOMException(m,'QuotaExceededError');
function checkSize(w,h){
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<0||h<0||w>MAX_SIDE||h>MAX_SIDE||w*h>MAX_PIXELS)
    throw quota('Canvas exceeds the software bitmap size limit');
}
function dimension(v, fallback){
  const m=String(v??'').match(/^\s*\+?(\d+)/);
  return m?Number(m[1]):fallback;
}
function pxArray(w,h,alpha=true){
  checkSize(w,h);const a=new Uint8ClampedArray(w*h*4);
  if(!alpha)new Uint32Array(a.buffer).fill(0xff000000);
  return a;
}
function point(m,x,y){
  x=Number(x);y=Number(y);const p=[m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]];
  if(!p.every(Number.isFinite)||p.some(v=>Math.abs(v)>1e8))throw quota('Canvas coordinate limit exceeded');
  return p;
}
function multiply(a,b){
  return [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];
}
function inverse(a){
  const d=a[0]*a[3]-a[1]*a[2];if(Math.abs(d)<EPS||!Number.isFinite(d))return null;
  return [a[3]/d,-a[1]/d,-a[2]/d,a[0]/d,(a[2]*a[5]-a[3]*a[4])/d,(a[1]*a[4]-a[0]*a[5])/d];
}
function matrix(input){
  if(input===undefined)return I.slice();
  if(Array.isArray(input)||ArrayBuffer.isView(input)){if(input.length!==6)throw new TypeError('Only 2D matrices supported');return Array.from(input,Number);}
  if(typeof input==='string'){
    if(input.trim()===''||input==='none')return I.slice();
    const m=input.match(/^matrix\(([^)]+)\)$/);if(!m)throw new DOMException('Only CSS matrix() supported','SyntaxError');
    const v=m[1].split(',').map(Number);if(v.length!==6||!finite(...v))throw new DOMException('Invalid matrix','SyntaxError');return v;
  }
  if(input&&input.is2D===false)throw new TypeError('Only 2D matrices supported');
  const names=[['a','m11',1],['b','m12',0],['c','m21',0],['d','m22',1],['e','m41',0],['f','m42',0]];
  return names.map(([a,b,d])=>{if(input[a]!==undefined&&input[b]!==undefined&&Number(input[a])!==Number(input[b]))throw new TypeError('Conflicting matrix members');return Number(input[a]??input[b]??d);});
}
class DOMMatrix {
  constructor(init){this._m=matrix(init);}
  get a(){return this._m[0]}set a(v){this._m[0]=Number(v)}
  get b(){return this._m[1]}set b(v){this._m[1]=Number(v)}
  get c(){return this._m[2]}set c(v){this._m[2]=Number(v)}
  get d(){return this._m[3]}set d(v){this._m[3]=Number(v)}
  get e(){return this._m[4]}set e(v){this._m[4]=Number(v)}
  get f(){return this._m[5]}set f(v){this._m[5]=Number(v)}
  get is2D(){return true}
  get isIdentity(){return this._m.every((v,i)=>v===I[i])}
  multiplySelf(b){this._m=multiply(this._m,matrix(b));return this;}
  preMultiplySelf(b){this._m=multiply(matrix(b),this._m);return this;}
  multiply(b){return new DOMMatrix(this._m).multiplySelf(b);}
  translateSelf(x=0,y=0,z=0){if(z)throw new TypeError('3D unsupported');return this.multiplySelf([1,0,0,1,x,y]);}
  translate(x,y,z){return new DOMMatrix(this._m).translateSelf(x,y,z);}
  scaleSelf(x=1,y=x,z=1,ox=0,oy=0,oz=0){if(z!==1||oz)throw new TypeError('3D unsupported');return this.translateSelf(ox,oy).multiplySelf([x,0,0,y,0,0]).translateSelf(-ox,-oy);}
  scale(...a){return new DOMMatrix(this._m).scaleSelf(...a);}
  rotateSelf(z=0,y=0,x=0){if(y||x)throw new TypeError('3D unsupported');const r=z*Math.PI/180,c=Math.cos(r),s=Math.sin(r);return this.multiplySelf([c,s,-s,c,0,0]);}
  rotate(...a){return new DOMMatrix(this._m).rotateSelf(...a);}
  invertSelf(){this._m=inverse(this._m)||[NaN,NaN,NaN,NaN,NaN,NaN];return this;}
  inverse(){return new DOMMatrix(this._m).invertSelf();}
  transformPoint(p={}){const x=Number(p.x)||0,y=Number(p.y)||0;return {x:this.a*x+this.c*y+this.e,y:this.b*x+this.d*y+this.f,z:Number(p.z)||0,w:p.w===undefined?1:Number(p.w)};}
  toFloat32Array(){return new Float32Array([this.a,this.b,0,0,this.c,this.d,0,0,0,0,1,0,this.e,this.f,0,1]);}
  toFloat64Array(){return new Float64Array([this.a,this.b,0,0,this.c,this.d,0,0,0,0,1,0,this.e,this.f,0,1]);}
  toString(){return 'matrix('+this._m.join(', ')+')';}
  static fromMatrix(m){return new DOMMatrix(m);}
}
for(const [k,v] of Object.entries({m11:'a',m12:'b',m21:'c',m22:'d',m41:'e',m42:'f'}))Object.defineProperty(DOMMatrix.prototype,k,{get(){return this[v]},set(x){this[v]=x}});
for(const [k,v] of Object.entries({m13:0,m14:0,m23:0,m24:0,m31:0,m32:0,m33:1,m34:0,m43:0,m44:1}))Object.defineProperty(DOMMatrix.prototype,k,{get(){return v}});
const colorNames={black:'#000000',white:'#ffffff',red:'#ff0000',green:'#008000',blue:'#0000ff',lime:'#00ff00',yellow:'#ffff00',cyan:'#00ffff',aqua:'#00ffff',magenta:'#ff00ff',fuchsia:'#ff00ff',gray:'#808080',grey:'#808080',silver:'#c0c0c0',maroon:'#800000',purple:'#800080',navy:'#000080',olive:'#808000',teal:'#008080',orange:'#ffa500',pink:'#ffc0cb',brown:'#a52a2a',rebeccapurple:'#663399',aliceblue:'#f0f8ff',lightgray:'#d3d3d3',lightgrey:'#d3d3d3',darkgray:'#a9a9a9',darkgrey:'#a9a9a9',gold:'#ffd700',coral:'#ff7f50',transparent:'#00000000'};
function parseColor(value){
  if(typeof value!=='string')return null;let s=value.trim().toLowerCase();s=colorNames[s]||s;
  if(/^#[0-9a-f]{3,4}$/.test(s))s='#'+Array.from(s.slice(1),x=>x+x).join('');
  if(/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(s))return [parseInt(s.slice(1,3),16),parseInt(s.slice(3,5),16),parseInt(s.slice(5,7),16),s.length===9?parseInt(s.slice(7,9),16):255];
  let m=s.match(/^rgba?\((.*)\)$/);
  const channel=x=>x.endsWith('%')?clamp(parseFloat(x)*2.55,0,255):clamp(Number(x),0,255);
  const alpha=x=>x===undefined?255:clamp(x.endsWith('%')?parseFloat(x)*2.55:Number(x)*255,0,255);
  if(m){const a=m[1].replaceAll(',',' ').replace('/',' ').trim().split(/\s+/);if(a.length!==3&&a.length!==4)return null;const c=[...a.slice(0,3).map(channel),alpha(a[3])];return c.every(Number.isFinite)?c.map(Math.round):null;}
  if((m=s.match(/^hsla?\((.*)\)$/))){
    const a=m[1].replaceAll(',',' ').replace('/',' ').trim().split(/\s+/);if((a.length!==3&&a.length!==4)||!a[1].endsWith('%')||!a[2].endsWith('%'))return null;
    let h=parseFloat(a[0]);if(a[0].endsWith('turn'))h*=360;else if(a[0].endsWith('rad'))h*=180/Math.PI;
    h=((h%360)+360)%360;const sat=clamp(parseFloat(a[1])/100,0,1),l=clamp(parseFloat(a[2])/100,0,1);
    const chroma=(1-Math.abs(2*l-1))*sat,x=chroma*(1-Math.abs(h/60%2-1)),o=l-chroma/2;
    const rgb=h<60?[chroma,x,0]:h<120?[x,chroma,0]:h<180?[0,chroma,x]:h<240?[0,x,chroma]:h<300?[x,0,chroma]:[chroma,0,x];
    const c=[...rgb.map(v=>(v+o)*255),alpha(a[3])];return c.every(Number.isFinite)?c.map(Math.round):null;
  }return null;
}
const cssColor=c=>c[3]===255?'#'+c.slice(0,3).map(v=>v.toString(16).padStart(2,'0')).join(''):'rgba('+c.slice(0,3).join(', ')+', '+(c[3]/255)+')';
class CanvasGradient {
  constructor(type,args,transform){this._type=type;this._args=args;this._inverse=inverse(transform);this._stops=[];}
  addColorStop(offset,color){
    offset=Number(offset);if(!Number.isFinite(offset)||offset<0||offset>1)throw new DOMException('Invalid color-stop offset','IndexSizeError');
    const c=parseColor(color);if(!c)throw new DOMException('Invalid color-stop color','SyntaxError');
    if(this._stops.length>=256)throw quota('Gradient stop limit exceeded');this._stops.push([offset,c]);this._stops.sort((a,b)=>a[0]-b[0]);
  }
  _sample(x,y){
    if(!this._stops.length||!this._inverse)return [0,0,0,0];
    [x,y]=point(this._inverse,x,y);let t=0;const a=this._args;
    if(this._type==='linear'){const dx=a[2]-a[0],dy=a[3]-a[1],dd=dx*dx+dy*dy;if(dd===0)return [0,0,0,0];t=((x-a[0])*dx+(y-a[1])*dy)/dd;}
    else{
      const dx=a[3]-a[0],dy=a[4]-a[1],dr=a[5]-a[2],px=x-a[0],py=y-a[1];
      const A=dx*dx+dy*dy-dr*dr,B=-2*(px*dx+py*dy+a[2]*dr),C=px*px+py*py-a[2]*a[2];
      if(Math.abs(A)<EPS){if(Math.abs(B)<EPS)return [0,0,0,0];t=-C/B;}
      else{const disc=B*B-4*A*C;if(disc<0)return [0,0,0,0];const s=Math.sqrt(disc),roots=[(-B+s)/(2*A),(-B-s)/(2*A)].filter(v=>a[2]+v*dr>=0);if(!roots.length)return [0,0,0,0];t=Math.max(...roots);}
    }
    const stops=this._stops;if(t<=stops[0][0])return stops[0][1];if(t>=stops.at(-1)[0])return stops.at(-1)[1];
    let i=1;while(i<stops.length&&stops[i][0]<t)i++;const l=stops[i-1],r=stops[i],f=(t-l[0])/(r[0]-l[0]||1);
    return l[1].map((v,k)=>v+(r[1][k]-v)*f);
  }
}
class CanvasPattern {
  constructor(surface,repeat){const [width,height]=surfaceDimensions(surface);this._surface={width,height,data:sourcePixels(surface).slice()};this._repeat=repeat;this._inverse=I.slice();}
  setTransform(m){this._inverse=inverse(matrix(m));}
  _sample(x,y){
    if(!this._inverse)return [0,0,0,0];[x,y]=point(this._inverse,x,y);
    const s=this._surface,w=s.width,h=s.height;if(!w||!h)return [0,0,0,0];
    x=Math.floor(x);y=Math.floor(y);
    if(this._repeat==='repeat'||this._repeat==='repeat-x')x=((x%w)+w)%w;
    if(this._repeat==='repeat'||this._repeat==='repeat-y')y=((y%h)+h)%h;
    if(x<0||y<0||x>=w||y>=h)return [0,0,0,0];const p=(y*w+x)*4;return Array.from(s.data.subarray(p,p+4));
  }
}
function imageSettings(settings){
  if(settings?.colorSpace&&settings.colorSpace!=='srgb')throw new DOMException('Only sRGB Canvas is supported','NotSupportedError');
  if(settings?.pixelFormat&&settings.pixelFormat!=='rgba-unorm8')throw new DOMException('Only 8-bit RGBA is supported','NotSupportedError');
}
// ImageData has private, realm-owned state, not enumerable wrapper fields.
const imageDataStates=new WeakMap();
const typedArrayProto=Object.getPrototypeOf(Uint8ClampedArray.prototype);
const imageArrayTag=Object.getOwnPropertyDescriptor(typedArrayProto,Symbol.toStringTag).get;
const imageArrayLength=Object.getOwnPropertyDescriptor(typedArrayProto,'length').get;
function isImageArray(value){return imageArrayTag.call(value)==='Uint8ClampedArray';}
function imageDataState(value){const state=imageDataStates.get(value);if(!state)throw new TypeError('Illegal ImageData invocation');return state;}
function readableImageData(value){
  const state=imageDataState(value);
  if(imageArrayLength.call(state.pixels)!==state.w*state.h*4)throw new DOMException('Detached or resized ImageData pixels','DataCloneError');
  return state;
}
class ImageData {
  constructor(a,b,c,d){
    const array=isImageArray(a);
    if(array&&c&&typeof c==='object'){d=c;c=undefined;}
    imageSettings(array?d:c);
    if(array){const w=Number(b),length=imageArrayLength.call(a),h=c===undefined?length/(w*4):Number(c);if(!w||!h||length!==w*h*4)throw new DOMException('Invalid ImageData dimensions','IndexSizeError');checkSize(w,h);imageDataStates.set(this,{pixels:a,w,h});}
    else{const w=Number(a),h=Number(b);if(!w||!h)throw new DOMException('Invalid ImageData dimensions','IndexSizeError');checkSize(w,h);imageDataStates.set(this,{pixels:pxArray(w,h),w,h});}
  }
  get data(){return imageDataState(this).pixels}get width(){return imageDataState(this).w}get height(){return imageDataState(this).h}get colorSpace(){imageDataState(this);return 'srgb'}
  get pixelFormat(){imageDataState(this);return 'rgba-unorm8'}
}
Object.defineProperty(ImageData.prototype,Symbol.toStringTag,{value:'ImageData',configurable:true});
class PathData {
  constructor(other){this.parts=other?other.parts.map(x=>({points:x.points.map(p=>p.slice()),closed:x.closed})):[];this.count=this.parts.reduce((n,p)=>n+p.points.length,0);}
  current(){return this.parts.at(-1);}
  last(){const c=this.current();return c?(c.closed?c.points[0]:c.points.at(-1)):null;}
  _inc(){if(++this.count>MAX_POINTS)throw quota('Canvas path complexity limit exceeded');}
  move(p){this._inc();this.parts.push({points:[p],closed:false});}
  line(p){let c=this.current();if(!c){this.move(p);return;}if(c.closed){this.move(c.points[0].slice());c=this.current();}this._inc();c.points.push(p);}
  close(){const c=this.current();if(c&&c.points.length>1)c.closed=true;}
  add(other,m=I){for(const p of other.parts){if(!p.points.length)continue;this.move(point(m,...p.points[0]));for(const q of p.points.slice(1))this.line(point(m,...q));if(p.closed)this.close();}}
}
function arcSpan(start,end,ccw){
  let d=end-start;if(!ccw){if(d>=TAU)return TAU;d%=TAU;if(d<0)d+=TAU;}
  else{if(-d>=TAU)return -TAU;d%=TAU;if(d>0)d-=TAU;}return d;
}
function ellipse(path,m,x,y,rx,ry,rotation,start,end,ccw=false){
  if(!finite(x,y,rx,ry,rotation,start,end))return;
  if(rx<0||ry<0)throw new DOMException('Negative radius','IndexSizeError');
  const span=arcSpan(start,end,ccw),cos=Math.cos(rotation),sin=Math.sin(rotation);
  const at=t=>point(m,x+rx*Math.cos(t)*cos-ry*Math.sin(t)*sin,y+rx*Math.cos(t)*sin+ry*Math.sin(t)*cos);
  const p=at(start);if(path.last())path.line(p);else path.move(p);
  if(span===0)return;
  const scale=Math.max(Math.hypot(m[0],m[1]),Math.hypot(m[2],m[3])),segments=clamp(Math.ceil(Math.abs(span)*Math.sqrt(Math.max(rx,ry)*scale+1)),1,512);
  for(let i=1;i<=segments;i++)path.line(at(start+span*i/segments));
}
function cmd(path,m,type,a){
  if(type==='closePath'){path.close();return;}
  if(type==='moveTo'||type==='lineTo'){if(!finite(a[0],a[1]))return;path[type==='moveTo'?'move':'line'](point(m,a[0],a[1]));return;}
  if(type==='rect'||type==='roundRect'){
    let [x,y,w,h]=a.map(Number);if(!finite(x,y,w,h))return;
    if(type==='rect'){path.move(point(m,x,y));path.line(point(m,x+w,y));path.line(point(m,x+w,y+h));path.line(point(m,x,y+h));path.close();return;}
    let r=a[4]===undefined?0:a[4],rs=Array.isArray(r)?r.map(Number):[Number(r)];
    if(!rs.length||rs.length>4||rs.some(v=>v<0||!finite(v)))throw new RangeError('Invalid roundRect radii');
    if(rs.length===1)rs=[rs[0],rs[0],rs[0],rs[0]];if(rs.length===2)rs=[rs[0],rs[1],rs[0],rs[1]];if(rs.length===3)rs=[rs[0],rs[1],rs[2],rs[1]];
    if(w<0){x+=w;w=-w;rs=[rs[1],rs[0],rs[3],rs[2]];}if(h<0){y+=h;h=-h;rs=[rs[3],rs[2],rs[1],rs[0]];}
    const [tl,tr,br,bl]=rs.map(v=>Math.min(v,w/2,h/2));
    path.move(point(m,x+tl,y));path.line(point(m,x+w-tr,y));ellipse(path,m,x+w-tr,y+tr,tr,tr,0,-Math.PI/2,0);path.line(point(m,x+w,y+h-br));ellipse(path,m,x+w-br,y+h-br,br,br,0,0,Math.PI/2);
    path.line(point(m,x+bl,y+h));ellipse(path,m,x+bl,y+h-bl,bl,bl,0,Math.PI/2,Math.PI);path.line(point(m,x,y+tl));ellipse(path,m,x+tl,y+tl,tl,tl,0,Math.PI,Math.PI*1.5);path.close();return;
  }
  if(type==='arc'){ellipse(path,m,Number(a[0]),Number(a[1]),Number(a[2]),Number(a[2]),0,Number(a[3]),Number(a[4]),!!a[5]);return;}
  if(type==='ellipse'){ellipse(path,m,...a.slice(0,7).map(Number),!!a[7]);return;}
  if(type==='quadraticCurveTo'||type==='bezierCurveTo'){
    const n=type==='quadraticCurveTo'?4:6;if(!finite(...a.slice(0,n))||a.length<n)return;const p=[];for(let i=0;i<n;i+=2)p.push(point(m,a[i],a[i+1]));
    if(!path.last())path.move(p[0]);const p0=path.last();
    let length=0,last=p0;for(const q of p){length+=Math.hypot(q[0]-last[0],q[1]-last[1]);last=q;}
    const steps=clamp(Math.ceil(Math.sqrt(length+1)*2),1,128);
    for(let i=1;i<=steps;i++){const t=i/steps,u=1-t;
      path.line(n===4?[u*u*p0[0]+2*u*t*p[0][0]+t*t*p[1][0],u*u*p0[1]+2*u*t*p[0][1]+t*t*p[1][1]]:[u*u*u*p0[0]+3*u*u*t*p[0][0]+3*u*t*t*p[1][0]+t*t*t*p[2][0],u*u*u*p0[1]+3*u*u*t*p[0][1]+3*u*t*t*p[1][1]+t*t*t*p[2][1]]);
    }return;
  }
  if(type==='arcTo'){
    const [x1,y1,x2,y2,r]=a.map(Number);if(!finite(x1,y1,x2,y2,r))return;if(r<0)throw new DOMException('Negative radius','IndexSizeError');
    if(!path.last()){path.move(point(m,x1,y1));return;}
    const inv=inverse(m);if(!inv)return;
    const p0=point(inv,...path.last()),a0=[p0[0]-x1,p0[1]-y1],a1=[x2-x1,y2-y1],l0=Math.hypot(...a0),l1=Math.hypot(...a1);
    if(!r||!l0||!l1){path.line(point(m,x1,y1));return;}
    const u=a0.map(v=>v/l0),v=a1.map(v=>v/l1),dot=clamp(u[0]*v[0]+u[1]*v[1],-1,1),cross=u[0]*v[1]-u[1]*v[0];
    if(Math.abs(cross)<EPS){path.line(point(m,x1,y1));return;}
    const angle=Math.acos(dot),dist=r/Math.tan(angle/2),q0=[x1+u[0]*dist,y1+u[1]*dist],q1=[x1+v[0]*dist,y1+v[1]*dist];
    const side=cross>0?1:-1,center=[q0[0]-side*u[1]*r,q0[1]+side*u[0]*r];
    path.line(point(m,...q0));ellipse(path,m,center[0],center[1],r,r,0,Math.atan2(q0[1]-center[1],q0[0]-center[0]),Math.atan2(q1[1]-center[1],q1[0]-center[0]),cross>0);return;
  }
}
const commands=['moveTo','lineTo','closePath','rect','roundRect','arc','arcTo','ellipse','quadraticCurveTo','bezierCurveTo'];
function parsePathString(s,path){
  const t=String(s).match(/[A-Za-z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g)||[];
  let i=0,x=0,y=0,sx=0,sy=0,k=null;
  while(i<t.length){if(/^[A-Za-z]$/.test(t[i]))k=t[i++];if(!k)throw new DOMException('Invalid path data','SyntaxError');
    const upper=k.toUpperCase(),rel=k!==upper;if(upper==='Z'){path.close();x=sx;y=sy;k=null;continue;}
    const n={M:2,L:2,H:1,V:1,C:6,Q:4}[upper];
    if(!n)throw new DOMException('Unsupported SVG path command: '+k,'NotSupportedError');
    const a=t.slice(i,i+n).map(Number);if(a.length!==n||!finite(...a))throw new DOMException('Invalid path data','SyntaxError');i+=n;
    if(upper==='H'){x=a[0]+(rel?x:0);path.line([x,y]);continue;}if(upper==='V'){y=a[0]+(rel?y:0);path.line([x,y]);continue;}
    if(rel)for(let j=0;j<a.length;j+=2){a[j]+=x;a[j+1]+=y;}x=a.at(-2);y=a.at(-1);
    if(upper==='M'){path.move([x,y]);sx=x;sy=y;k=rel?'l':'L';}
    else if(upper==='L')path.line([x,y]);else cmd(path,I,upper==='C'?'bezierCurveTo':'quadraticCurveTo',a);
  }
}
class Path2D {
  constructor(src){this._path=new PathData(src instanceof Path2D?src._path:undefined);if(typeof src==='string')parsePathString(src,this._path);}
  addPath(path,transform){if(!(path instanceof Path2D))throw new TypeError('Expected Path2D');this._path.add(new PathData(path._path),matrix(transform));}
}
for(const c of commands)Path2D.prototype[c]=function(...a){cmd(this._path,I,c,a)};
function edgesFor(parts){
  const edges=[];let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
  for(const p of parts){const pts=p.points||p;if(pts.length<2)continue;
    for(let i=0;i<pts.length;i++){const a=pts[i],b=pts[(i+1)%pts.length];x0=Math.min(x0,a[0]);y0=Math.min(y0,a[1]);x1=Math.max(x1,a[0]);y1=Math.max(y1,a[1]);if(a[1]===b[1])continue;edges.push([a[0],a[1],b[0],b[1]]);if(edges.length>MAX_RASTER_EDGES)throw quota('Canvas raster edge limit exceeded');}
  }return {edges,x0,y0,x1,y1};
}
function spansAt(edges,y,width,rule){
  const cross=[];for(const e of edges){const [x1,y1,x2,y2]=e;if((y1<=y&&y2>y)||(y2<=y&&y1>y))cross.push([x1+(y-y1)*(x2-x1)/(y2-y1),y2>y1?1:-1]);}
  cross.sort((a,b)=>a[0]-b[0]);const spans=[];let winding=0,prev=0;
  for(const [x,dir] of cross){if((rule==='evenodd'?Math.abs(winding)%2:winding!==0)&&x>prev){const a=clamp(Math.ceil(prev-.5),0,width),b=clamp(Math.ceil(x-.5),0,width);if(a<b)spans.push([a,b]);}winding+=dir;prev=x;}
  return spans;
}
function hit(parts,x,y,rule){
  const {edges}=edgesFor(parts);let winding=0;
  for(const [a,b,c,d] of edges)if((b<=y&&d>y)||(d<=y&&b>y)){if(a+(y-b)*(c-a)/(d-b)>x)winding+=d>b?1:-1;}
  return rule==='evenodd'?Math.abs(winding)%2!==0:winding!==0;
}
function polygon(out,p,m){
  if(p.length<3)return;let area=0;for(let i=0;i<p.length;i++){const a=p[i],b=p[(i+1)%p.length];area+=a[0]*b[1]-a[1]*b[0];}if(area<0)p.reverse();
  // Orient after transformation too (reflection reverses all equally).
  out.push({points:p.map(q=>point(m,...q)),closed:true});
}
function circlePoly(out,p,r,m){
  const n=clamp(Math.ceil(Math.sqrt(r+1)*TAU),12,64),q=[];for(let i=0;i<n;i++){const a=i*TAU/n;q.push([p[0]+Math.cos(a)*r,p[1]+Math.sin(a)*r]);}polygon(out,q,m);
}
function dashed(points,closed,dash,offset){
  if(!dash.length||dash.every(x=>x===0))return [{points,closed}];
  const total=dash.reduce((n,v)=>n+v,0);let off=((offset%total)+total)%total,index=0;
  while(off>=dash[index]&&dash[index]!==0){off-=dash[index];index=(index+1)%dash.length;}
  let remain=dash[index]-off,current=null,out=[],steps=0;
  const pts=closed?[...points,points[0]]:points;
  for(let i=0;i<pts.length-1;i++){
    const a=pts[i],b=pts[i+1],dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);if(!len)continue;
    let at=0;
    while(at<len-EPS){
      if(++steps>MAX_POINTS*4)throw quota('Canvas dash subdivision limit exceeded');
      if(remain<=EPS){index=(index+1)%dash.length;remain=dash[index];if(index%2&&current){out.push({points:current,closed:false});current=null;}continue;}
      const n=Math.min(remain,len-at),p=[a[0]+dx*at/len,a[1]+dy*at/len],q=[a[0]+dx*(at+n)/len,a[1]+dy*(at+n)/len];
      if(index%2===0){if(!current)current=[p];current.push(q);}
      at+=n;remain-=n;
      if(out.length>MAX_POINTS||current?.length>MAX_POINTS)throw quota('Canvas line-dash complexity limit exceeded');
    }
  }
  if(current)out.push({points:current,closed:false});return out;
}
function strokeParts(parts,m,s){
  const inv=inverse(m);if(!inv)return [];const out=[],r=s.lineWidth/2;
  for(const part of parts){let points=[];
    for(const p of part.points){const u=point(inv,...p);if(!points.length||Math.hypot(u[0]-points.at(-1)[0],u[1]-points.at(-1)[1])>EPS)points.push(u);}
    if(points.length<2)continue;
    for(const seg of dashed(points,part.closed,s.dash,s.lineDashOffset)){
      points=seg.points;const n=points.length;if(n<2)continue;const dirs=[],norm=[];
      for(let i=0;i<(seg.closed?n:n-1);i++){const a=points[i],b=points[(i+1)%n],len=Math.hypot(b[0]-a[0],b[1]-a[1]);if(!len){dirs.push([0,0]);norm.push([0,0]);continue;}const d=[(b[0]-a[0])/len,(b[1]-a[1])/len];dirs.push(d);norm.push([-d[1]*r,d[0]*r]);}
      for(let i=0;i<dirs.length;i++){let a=points[i].slice(),b=points[(i+1)%n].slice();const d=dirs[i],v=norm[i];
        if(!seg.closed&&s.lineCap==='square'){if(i===0){a[0]-=d[0]*r;a[1]-=d[1]*r;}if(i===dirs.length-1){b[0]+=d[0]*r;b[1]+=d[1]*r;}}
        polygon(out,[[a[0]+v[0],a[1]+v[1]],[a[0]-v[0],a[1]-v[1]],[b[0]-v[0],b[1]-v[1]],[b[0]+v[0],b[1]+v[1]]],m);
      }
      if(!seg.closed&&s.lineCap==='round'){circlePoly(out,points[0],r,m);circlePoly(out,points.at(-1),r,m);}
      for(let i=seg.closed?0:1;i<(seg.closed?n:n-1);i++){
        const a=dirs[(i-1+dirs.length)%dirs.length],b=dirs[i%dirs.length],cross=a[0]*b[1]-a[1]*b[0],p=points[i];
        if(Math.abs(cross)<EPS)continue;
        if(s.lineJoin==='round'){circlePoly(out,p,r,m);continue;}
        const side=cross>0?-1:1,v0=norm[(i-1+dirs.length)%dirs.length],v1=norm[i%dirs.length],u=[p[0]+side*v0[0],p[1]+side*v0[1]],v=[p[0]+side*v1[0],p[1]+side*v1[1]];
        if(s.lineJoin==='miter'){const t=((v[0]-u[0])*b[1]-(v[1]-u[1])*b[0])/cross,w=[u[0]+a[0]*t,u[1]+a[1]*t];if(Math.hypot(w[0]-p[0],w[1]-p[1])<=s.miterLimit*r){polygon(out,[p,u,w,v],m);continue;}}
        polygon(out,[p,u,v],m);
      }
      if(out.length>MAX_POINTS)throw quota('Canvas stroke complexity limit exceeded');
    }
  }return out;
}
const COMPOSITES=new Set(['source-over','source-in','source-out','source-atop','destination-over','destination-in','destination-out','destination-atop','copy','lighter','xor']);
const OUTSIDE_CLEAR=new Set(['source-in','source-out','destination-in','destination-atop','copy']);
function defaultState(){return {transform:I.slice(),fillStyle:'#000000',fillColor:[0,0,0,255],strokeStyle:'#000000',strokeColor:[0,0,0,255],globalAlpha:1,globalCompositeOperation:'source-over',lineWidth:1,lineCap:'butt',lineJoin:'miter',miterLimit:10,dash:[],lineDashOffset:0,clip:null,font:'10px sans-serif',fontSize:10,textAlign:'start',textBaseline:'alphabetic',direction:'ltr',imageSmoothingEnabled:true};}
function cloneState(s){return {...s,transform:s.transform.slice(),dash:s.dash.slice()};}
function paintColor(style,x,y,inv){if(Array.isArray(style))return style;if(style instanceof CanvasPattern&&inv){[x,y]=point(inv,x,y);}return style._sample(x,y);}
function pack(c){return ((c[0]&255)|((c[1]&255)<<8)|((c[2]&255)<<16)|((c[3]&255)<<24))>>>0;}
function blend(p,i,c,alpha,op,opaque){
  const sa=clamp(c[3]/255*alpha,0,1),da=p[i+3]/255;let f=1,g=1-sa;
  switch(op){case 'source-in':f=da;g=0;break;case 'source-out':f=1-da;g=0;break;case 'source-atop':f=da;g=1-sa;break;
    case 'destination-over':f=1-da;g=1;break;case 'destination-in':f=0;g=sa;break;case 'destination-out':f=0;g=1-sa;break;case 'destination-atop':f=1-da;g=sa;break;
    case 'copy':f=1;g=0;break;case 'xor':f=1-da;g=1-sa;break;case 'lighter':f=g=1;break;}
  const a=Math.min(1,sa*f+da*g);
  if(opaque){for(let j=0;j<3;j++)p[i+j]=Math.min(255,c[j]*sa*f+p[i+j]*da*g);p[i+3]=255;return;}
  if(a<=EPS){p[i]=p[i+1]=p[i+2]=p[i+3]=0;return;}
  for(let j=0;j<3;j++)p[i+j]=Math.min(255,(c[j]*sa*f+p[i+j]*da*g)/a);p[i+3]=a*255;
}
class CanvasRenderingContext2D {
  constructor(canvas,options={}){this._canvas=canvas;this._alpha=options.alpha!==false;this._willReadFrequently=options.willReadFrequently===true;this._state=defaultState();this._stack=[];this._path=new PathData();}
  get canvas(){return this._canvas;}
  getContextAttributes(){return {alpha:this._alpha,desynchronized:false,willReadFrequently:this._willReadFrequently,colorSpace:'srgb'};}
  reset(){this.canvas._data=pxArray(this.canvas.width,this.canvas.height,this._alpha);this._resetState();publishCanvas(this.canvas);}
  _resetState(){this._state=defaultState();this._stack=[];this._path=new PathData();}
  save(){if(this._stack.length>=64)throw quota('Canvas state-stack limit exceeded');this._stack.push(cloneState(this._state));}
  restore(){if(this._stack.length)this._state=this._stack.pop();}
  beginPath(){this._path=new PathData();}
  _pathParts(path){if(!(path instanceof Path2D))return this._path.parts;const out=new PathData();out.add(path._path,this._state.transform);return out.parts;}
  _draw(parts,style,rule='nonzero',clear=false){
    const w=this.canvas.width,h=this.canvas.height,p=this.canvas._pixels(),s=this._state;
    if(!w||!h)return;const {edges,y0,y1}=edgesFor(parts);if(!edges.length)return;
    const lo=clamp(Math.ceil(y0-.5),0,h),hi=clamp(Math.ceil(y1-.5),0,h);
    if((hi-lo)*edges.length>MAX_SCAN_WORK)throw quota('Canvas raster work limit exceeded');
    const outside=!clear&&OUTSIDE_CLEAR.has(s.globalCompositeOperation);
    const fast=clear||Array.isArray(style)&&style[3]===255&&s.globalAlpha===1&&['source-over','copy'].includes(s.globalCompositeOperation);
    const words=new Uint32Array(p.buffer),solid=clear?(this._alpha?0:0xff000000):fast?pack(style):0;
    const inv=style instanceof CanvasPattern?inverse(s.transform):null;
    const transparent=this._alpha?0:0xff000000;
    // A user-space linear gradient whose transformed direction has no
    // horizontal component is constant across this scanline. Preserve
    // exact sampling and byte rounding while avoiding per-pixel allocation.
    const gradient=style instanceof CanvasGradient&&style._type==='linear'&&style._inverse?style:null;
    // Require literal zero terms, not cancellation from a rotated
    // gradient, so floating-point evaluation is identical at every x.
    const rowConstant=!!gradient&&gradient._args[2]===gradient._args[0]&&gradient._inverse[1]===0;
    const sweep=(y,a,b,erase=false)=>{
      if(!s.clip&&(erase||fast)){words.fill(erase?transparent:solid,y*w+a,y*w+b);return;}
      const rowColor=rowConstant&&!erase&&!fast?paintColor(style,a+.5,y+.5,inv):null;
      if(rowColor&&!s.clip&&rowColor[3]===255&&s.globalAlpha===1&&['source-over','copy'].includes(s.globalCompositeOperation)){
        words.fill(pack(new Uint8ClampedArray(rowColor)),y*w+a,y*w+b);return;
      }
      for(let x=a;x<b;x++){const k=y*w+x;if(s.clip&&!s.clip[k])continue;if(erase||fast)words[k]=erase?transparent:solid;else blend(p,k*4,rowColor||paintColor(style,x+.5,y+.5,inv),s.globalAlpha,s.globalCompositeOperation,!this._alpha);}
    };
    for(let y=outside?0:lo;y<(outside?h:hi);y++){
      const spans=y>=lo&&y<hi?spansAt(edges,y+.5,w,rule):[];let last=0;
      for(const [a,b] of spans){if(outside&&a>last)sweep(y,last,a,true);sweep(y,a,b);last=b;}
      if(outside&&last<w)sweep(y,last,w,true);
    }
    publishCanvas(this.canvas);
  }
  fill(path,rule){if(typeof path==='string'){rule=path;path=null;}this._draw(this._pathParts(path),this._state.fillColor,rule==='evenodd'?'evenodd':'nonzero');}
  stroke(path){const s=this._state;this._draw(strokeParts(this._pathParts(path),s.transform,s),s.strokeColor);}
  _rect(x,y,w,h){if(!finite(x,y,w,h)||Number(w)===0||Number(h)===0)return [];const p=new PathData();cmd(p,this._state.transform,'rect',[x,y,w,h]);return p.parts;}
  fillRect(x,y,w,h){this._draw(this._rect(x,y,w,h),this._state.fillColor);}
  clearRect(x,y,w,h){this._draw(this._rect(x,y,w,h),[0,0,0,0],'nonzero',true);}
  strokeRect(x,y,w,h){if(!finite(x,y,w,h))return;const p=new PathData(),s=this._state;cmd(p,s.transform,'rect',[x,y,w,h]);this._draw(strokeParts(p.parts,s.transform,s),s.strokeColor);}
  clip(path,rule){
    if(typeof path==='string'){rule=path;path=null;}const s=this._state,w=this.canvas.width,h=this.canvas.height,{edges,y0,y1}=edgesFor(this._pathParts(path));checkSize(w,h);
    const lo=clamp(Math.ceil(y0-.5),0,h),hi=clamp(Math.ceil(y1-.5),0,h);
    const old=new Set(this._stack.map(x=>x.clip).filter(Boolean));if(s.clip)old.add(s.clip);
    if((old.size+1)*w*h>MAX_CLIP_BYTES)throw quota('Canvas clip-mask limit exceeded');if((hi-lo)*edges.length>MAX_SCAN_WORK)throw quota('Canvas raster work limit exceeded');
    const mask=new Uint8Array(w*h);
    for(let y=lo;y<hi;y++)for(const [a,b] of spansAt(edges,y+.5,w,rule==='evenodd'?'evenodd':'nonzero')){
      if(!s.clip)mask.fill(1,y*w+a,y*w+b);else for(let x=a;x<b;x++)mask[y*w+x]=s.clip[y*w+x];
    }s.clip=mask;
  }
  isPointInPath(path,x,y,rule){if(!(path instanceof Path2D)){rule=y;y=x;x=path;path=null;}return finite(x,y)&&hit(this._pathParts(path),Number(x),Number(y),rule==='evenodd'?'evenodd':'nonzero');}
  isPointInStroke(path,x,y){if(!(path instanceof Path2D)){y=x;x=path;path=null;}const s=this._state;return finite(x,y)&&hit(strokeParts(this._pathParts(path),s.transform,s),Number(x),Number(y),'nonzero');}
  getTransform(){return new DOMMatrix(this._state.transform);}
  resetTransform(){this._state.transform=I.slice();}
  setTransform(...a){const m=a.length===0?I.slice():a.length===1?matrix(a[0]):a.map(Number);if(m.length===6&&finite(...m))this._state.transform=m;}
  transform(a,b,c,d,e,f){if(finite(a,b,c,d,e,f))this._state.transform=multiply(this._state.transform,[a,b,c,d,e,f].map(Number));}
  translate(x,y){this.transform(1,0,0,1,x,y);}
  scale(x,y){this.transform(x,0,0,y,0,0);}
  rotate(a){if(finite(a)){const c=Math.cos(a),s=Math.sin(a);this.transform(c,s,-s,c,0,0);}}
  setLineDash(values){let a=Array.from(values,Number);if(a.length>256)throw quota('Canvas dash limit exceeded');if(a.some(v=>v<0||!finite(v)))return;if(a.length%2)a=a.concat(a);this._state.dash=a;}
  getLineDash(){return this._state.dash.slice();}
  createLinearGradient(x0,y0,x1,y1){if(!finite(x0,y0,x1,y1))throw new DOMException('Non-finite gradient coordinate','NotSupportedError');return new CanvasGradient('linear',[x0,y0,x1,y1].map(Number),this._state.transform);}
  createRadialGradient(x0,y0,r0,x1,y1,r1){if(!finite(x0,y0,r0,x1,y1,r1))throw new DOMException('Non-finite gradient coordinate','NotSupportedError');if(r0<0||r1<0)throw new DOMException('Negative radius','IndexSizeError');return new CanvasGradient('radial',[x0,y0,r0,x1,y1,r1].map(Number),this._state.transform);}
  createPattern(source,repetition){if(!isSurface(source))throw new DOMException('Only canvas image sources are supported','NotSupportedError');const r=repetition||'repeat';if(!['repeat','repeat-x','repeat-y','no-repeat'].includes(r))throw new DOMException('Invalid repetition','SyntaxError');return new CanvasPattern(source,r);}
  createImageData(w,h,settings){if(w instanceof ImageData)return new ImageData(w.width,w.height,h);return new ImageData(Math.abs(Math.trunc(w)),Math.abs(Math.trunc(h)),settings);}
  getImageData(x,y,w,h,settings){
    imageSettings(settings);
    [x,y,w,h]=[x,y,w,h].map(v=>Math.trunc(Number(v)));if(!finite(x,y,w,h)||!w||!h)throw new DOMException('Invalid ImageData rectangle','IndexSizeError');
    if(w<0){x+=w;w=-w;}if(h<0){y+=h;h=-h;}const image=new ImageData(w,h),p=this.canvas._pixels(),cw=this.canvas.width,ch=this.canvas.height;
    const x0=Math.max(0,-x),x1=Math.min(w,cw-x);if(x1>x0)for(let row=Math.max(0,-y);row<Math.min(h,ch-y);row++)image.data.set(p.subarray(((y+row)*cw+x+x0)*4,((y+row)*cw+x+x1)*4),(row*w+x0)*4);
    return image;
  }
  putImageData(image,x,y,...dirty){
    if(!(image instanceof ImageData))throw new TypeError('Expected ImageData');if(!finite(x,y,...dirty))throw new DOMException('Invalid ImageData rectangle','NotSupportedError');
    x=Math.trunc(x);y=Math.trunc(y);let [dx,dy,dw,dh]=dirty.length===4?dirty.map(Math.trunc):[0,0,image.width,image.height];
    if(dw<0){dx+=dw;dw=-dw;}if(dh<0){dy+=dh;dh=-dh;}
    const w=this.canvas.width,h=this.canvas.height,p=this.canvas._pixels(),left=Math.max(0,dx,-x),right=Math.min(image.width,dx+dw,w-x);if(right<=left)return;
    for(let row=Math.max(0,dy,-y);row<Math.min(image.height,dy+dh,h-y);row++){
      const start=((y+row)*w+x+left)*4;p.set(image.data.subarray((row*image.width+left)*4,(row*image.width+right)*4),start);
      if(!this._alpha)for(let i=start+3;i<start+(right-left)*4;i+=4)p[i]=255;
    }
    publishCanvas(this.canvas);
  }
  drawImage(source,...args){
    if(!isSurface(source))throw new DOMException('Only canvas image sources are supported','NotSupportedError');
    const [sw0,sh0]=surfaceDimensions(source);if(!sw0||!sh0)return;
    let sx=0,sy=0,sw=sw0,sh=sh0,dx,dy,dw=sw0,dh=sh0;
    if(args.length===2)[dx,dy]=args;else if(args.length===4)[dx,dy,dw,dh]=args;else if(args.length===8)[sx,sy,sw,sh,dx,dy,dw,dh]=args;else throw new TypeError('Invalid drawImage arguments');
    [sx,sy,sw,sh,dx,dy,dw,dh]=[sx,sy,sw,sh,dx,dy,dw,dh].map(Number);if(!finite(sx,sy,sw,sh,dx,dy,dw,dh)||!sw||!sh||!dw||!dh)return;
    if(sw<0){sx+=sw;sw=-sw;}if(sh<0){sy+=sh;sh=-sh;}if(dw<0){dx+=dw;dw=-dw;}if(dh<0){dy+=dh;dh=-dh;}
    const lx=Math.max(0,sx),ly=Math.max(0,sy),rx=Math.min(sw0,sx+sw),ry=Math.min(sh0,sy+sh);if(rx<=lx||ry<=ly)return;
    dx+=(lx-sx)*dw/sw;dy+=(ly-sy)*dh/sh;dw*=(rx-lx)/sw;dh*=(ry-ly)/sh;sx=lx;sy=ly;sw=rx-lx;sh=ry-ly;
    const inv=inverse(this._state.transform);if(!inv)return;const pixels=source===this.canvas?sourcePixels(source).slice():sourcePixels(source),smooth=this._state.imageSmoothingEnabled;
    // At equal integral source/destination sizes and identity transform
    // each destination center samples precisely the corresponding texel,
    // irrespective of interpolation mode. Keep the same blend equations.
    const s=this._state;
    if(!s.clip&&s.globalAlpha===1&&s.globalCompositeOperation==='source-over'&&s.transform.every((v,i)=>v===I[i])&&sw===dw&&sh===dh&&[sx,sy,sw,sh,dx,dy].every(Number.isSafeInteger)){
      const target=this.canvas._pixels(),tw=this.canvas.width,th=this.canvas.height;
      const left=Math.max(0,dx),right=Math.min(tw,dx+dw),top=Math.max(0,dy),bottom=Math.min(th,dy+dh);
      const targetWords=new Uint32Array(target.buffer,target.byteOffset,target.byteLength/4);
      const srcWords=pixels.byteOffset%4===0?new Uint32Array(pixels.buffer,pixels.byteOffset,pixels.byteLength/4):null;
      for(let y=top;y<bottom;y++){
        let from=((sy+y-dy)*sw0+sx+left-dx)*4,to=(y*tw+left)*4;
        for(let x=left;x<right;x++,from+=4,to+=4){
          const saByte=pixels[from+3],daByte=target[to+3];
          if(!saByte){if(!this._alpha){if(!daByte)targetWords[to/4]=0xff000000;else if(daByte!==255){const da=daByte/255;for(let j=0;j<3;j++)target[to+j]=target[to+j]*da;target[to+3]=255;}}else if(!daByte)targetWords[to/4]=0;continue;}
          if(saByte===255||this._alpha&&!daByte){
            if(srcWords)targetWords[to/4]=srcWords[from/4];else{target[to]=pixels[from];target[to+1]=pixels[from+1];target[to+2]=pixels[from+2];target[to+3]=saByte;}
            continue;
          }
          const sa=saByte/255,da=daByte/255,g=1-sa,a=Math.min(1,sa+da*g);
          if(!this._alpha){for(let j=0;j<3;j++)target[to+j]=Math.min(255,pixels[from+j]*sa+target[to+j]*da*g);target[to+3]=255;}
          else{for(let j=0;j<3;j++)target[to+j]=Math.min(255,(pixels[from+j]*sa+target[to+j]*da*g)/a);target[to+3]=a*255;}
        }
      }
      publishCanvas(this.canvas);return;
    }
    const style={_sample(x,y){
      [x,y]=point(inv,x,y);const u=sx+(x-dx)*sw/dw,v=sy+(y-dy)*sh/dh;
      if(!smooth){const k=(clamp(Math.floor(v),0,sh0-1)*sw0+clamp(Math.floor(u),0,sw0-1))*4;return Array.from(pixels.subarray(k,k+4));}
      const fx=u-.5,fy=v-.5,x0=Math.floor(fx),y0=Math.floor(fy),tx=fx-x0,ty=fy-y0;const c=[0,0,0,0];
      for(let a=0;a<2;a++)for(let b=0;b<2;b++){const k=(clamp(y0+b,0,sh0-1)*sw0+clamp(x0+a,0,sw0-1))*4,f=(a?tx:1-tx)*(b?ty:1-ty);for(let j=0;j<4;j++)c[j]+=pixels[k+j]*f;}return c;
    }};
    this._draw(this._rect(dx,dy,dw,dh),style);
  }
}
for(const name of commands)CanvasRenderingContext2D.prototype[name]=function(...a){cmd(this._path,this._state.transform,name,a)};
for(const [name,color] of [['fillStyle','fillColor'],['strokeStyle','strokeColor']])Object.defineProperty(CanvasRenderingContext2D.prototype,name,{get(){return this._state[name]},set(v){if(v instanceof CanvasGradient||v instanceof CanvasPattern){this._state[name]=this._state[color]=v;return;}const c=parseColor(v);if(c){this._state[name]=cssColor(c);this._state[color]=c;}}});
const numeric={lineWidth:v=>v>0,miterLimit:v=>v>0,lineDashOffset:v=>true,globalAlpha:v=>v>=0&&v<=1};
for(const [name,valid] of Object.entries(numeric))Object.defineProperty(CanvasRenderingContext2D.prototype,name,{get(){return this._state[name]},set(v){v=Number(v);if(finite(v)&&valid(v))this._state[name]=v;}});
const choices={globalCompositeOperation:COMPOSITES,lineCap:new Set(['butt','round','square']),lineJoin:new Set(['miter','round','bevel']),textAlign:new Set(['start','end','left','right','center']),textBaseline:new Set(['top','hanging','middle','alphabetic','ideographic','bottom']),direction:new Set(['ltr','rtl','inherit'])};
for(const [name,valid] of Object.entries(choices))Object.defineProperty(CanvasRenderingContext2D.prototype,name,{get(){return this._state[name]},set(v){if(valid.has(v))this._state[name]=v;}});
Object.defineProperty(CanvasRenderingContext2D.prototype,'imageSmoothingEnabled',{get(){return this._state.imageSmoothingEnabled},set(v){this._state.imageSmoothingEnabled=!!v;}});
Object.defineProperty(CanvasRenderingContext2D.prototype,'font',{get(){return this._state.font},set(v){const m=String(v).match(/(?:^|\s)(\d+(?:\.\d+)?)px(?:\/[^\s]+)?\s+.+/);if(m&&Number(m[1])>0){this._state.font=String(v);this._state.fontSize=Math.min(Number(m[1]),2048);}}});
// Deterministic 5x7 software glyphs. These are an intentionally basic
// fallback font, not a system-font shaper, Unicode renderer or exact browser
// typography. Unsupported characters render the visible replacement glyph.
const glyphs={
 ' ':'00000000000000','?':'0e110102040004','!':'04040404040004','"':'0a0a0000000000','#':'0a0a1f0a1f0a0a',
 '$':'040f141e051e04','%':'19190204081313','&':'0c12140c15120d',"'":'04040800000000','(':'02040808080402',')':'08040202020408',
 '*':'00150e1f0e1500','+':'0004041f040400',',':'00000000000408','-':'0000001f000000','.':'00000000000004','/':'01010204081010',
 '0':'0e11131519110e','1':'040c040404040e','2':'0e11010204081f','3':'1e01010e01011e','4':'02060a121f0202',
 '5':'1f10101e01011e','6':'0608101e11110e','7':'1f010204080808','8':'0e11110e11110e','9':'0e11110f01020c',
 ':':'00040000040000',';':'00040000040800','<':'02040810080402','=':'00001f001f0000','>':'08040201020408','@':'0e11171517100e',
 'A':'0e11111f111111','B':'1e11111e11111e','C':'0e11101010110e','D':'1e11111111111e','E':'1f10101e10101f','F':'1f10101e101010',
 'G':'0e11101711110f','H':'1111111f111111','I':'0e04040404040e','J':'0702020212120c','K':'11121418141211','L':'1010101010101f',
 'M':'111b1515111111','N':'11191513111111','O':'0e11111111110e','P':'1e11111e101010','Q':'0e11111115120d','R':'1e11111e141211',
 'S':'0f10100e01011e','T':'1f040404040404','U':'1111111111110e','V':'11111111110a04','W':'11111115151b11','X':'11110a040a1111',
 'Y':'11110a04040404','Z':'1f01020408101f','[':'0e08080808080e','\\':'10100804020101',']':'0e02020202020e','^':'040a1100000000','_':'0000000000001f','`':'08040000000000',
 'a':'00000e010f110f','b':'10101e1111111e','c':'00000f1010100f','d':'01010f1111110f','e':'00000e111f100f','f':'0609081e080808',
 'g':'00000f11110f010e','h':'10101e11111111','i':'04000c0404040e','j':'020006020202120c','k':'10101214181412','l':'0c04040404040e',
 'm':'00001a15151515','n':'00001e11111111','o':'00000e1111110e','p':'00001e11111e1010','q':'00000f11110f0101','r':'00001619101010',
 's':'00000f100e011e','t':'08081e08080906','u':'0000111111110f','v':'00001111110a04','w':'0000111115150a','x':'0000110a040a11',
 'y':'00001111110f010e','z':'00001f0204081f','{':'02040408040402','|':'04040404040404','}':'08040402040408','~':'0000000d160000',
};
const replacement='1f11151115111f';
function capturedTextGeometry(run,x,y,state,maxWidth){
  const scale=state.fontSize/run.units,full=run.glyphs.reduce((n,g)=>n+g.advance*scale,0),sx=maxWidth!==undefined&&maxWidth<full?scale*maxWidth/full:scale,width=full*sx/scale;
  if(state.textAlign==='center')x-=width/2;else if(state.textAlign==='right'||state.textAlign==='end'&&state.direction!=='rtl'||state.textAlign==='start'&&state.direction==='rtl')x-=width;
  if(state.textBaseline==='top'||state.textBaseline==='hanging')y+=run.asc*scale;
  else if(state.textBaseline==='middle')y+=(run.asc+run.desc)*scale/2;
  else if(state.textBaseline==='bottom'||state.textBaseline==='ideographic')y+=run.desc*scale;
  const parts=[];
  for(const g of run.glyphs){
    for(const contour of g.contours){
      if(!contour.length)continue;
      const mid=(a,b)=>[(a[0]+b[0])/2,(a[1]+b[1])/2,true];
      const f=contour[0],l=contour.at(-1),start=f[2]?f:l[2]?l:mid(l,f);
      const seq=f[2]?contour.slice(1):l[2]?contour.slice(0,-1):contour.slice();
      seq.push(start);let last=start;const verts=[point(state.transform,x+start[0]*sx,y-start[1]*scale)];
      for(let i=0;i<seq.length;i++){
        let p=seq[i];if(p[2]){verts.push(point(state.transform,x+p[0]*sx,y-p[1]*scale));last=p;continue;}
        const next=seq[i+1]||start,end=next[2]?next:mid(p,next);
        for(let j=1;j<=8;j++){const t=j/8,u=1-t;verts.push(point(state.transform,x+(u*u*last[0]+2*u*t*p[0]+t*t*end[0])*sx,y-(u*u*last[1]+2*u*t*p[1]+t*t*end[1])*scale));}
        last=end;if(next[2])i++;
      }parts.push({points:verts,closed:true});
    }x+=g.advance*sx;
  }return parts;
}
function textGeometry(text,x,y,state,maxWidth){
  const captured=globalThis.__stasisFontGlyphRun?.(state.font,text);if(captured)return capturedTextGeometry(captured,x,y,state,maxWidth);
  const chars=Array.from(String(text));if(chars.length>1024)throw quota('Canvas text length limit exceeded');
  const sx0=state.fontSize/10,sy=state.fontSize/8,full=chars.length*sx0*6;
  const sx=maxWidth!==undefined&&maxWidth<full?sx0*maxWidth/full:sx0,width=chars.length*sx*6;
  if(state.textAlign==='center')x-=width/2;else if(state.textAlign==='right'||state.textAlign==='end'&&state.direction!=='rtl'||state.textAlign==='start'&&state.direction==='rtl')x-=width;
  const rowsHigh=7*sy;
  if(state.textBaseline==='middle')y-=rowsHigh/2;else if(['alphabetic','ideographic','bottom'].includes(state.textBaseline))y-=rowsHigh;
  else if(state.textBaseline==='hanging')y-=sy;
  const result=[];
  for(let n=0;n<chars.length;n++){const rows=glyphs[chars[n]]||replacement;
    for(let j=0;j<7;j++){const bits=parseInt(rows.slice(j*2,j*2+2),16)||0;
      for(let i=0;i<5;i++)if(bits&(1<<(4-i))){
        const l=x+n*sx*6+i*sx,t=y+j*sy,m=state.transform;
        result.push({points:[point(m,l,t),point(m,l+sx,t),point(m,l+sx,t+sy),point(m,l,t+sy)],closed:true});
      }
    }
  }return result;
}
class TextMetrics {
  constructor(width,size){this.width=width;this.actualBoundingBoxLeft=0;this.actualBoundingBoxRight=width;this.actualBoundingBoxAscent=size*7/8;this.actualBoundingBoxDescent=0;this.fontBoundingBoxAscent=size*7/8;this.fontBoundingBoxDescent=size/8;}
}
CanvasRenderingContext2D.prototype.measureText=function(text){const size=this._state.fontSize,run=globalThis.__stasisFontGlyphRun?.(this._state.font,text);if(run){const scale=size/run.units,m=new TextMetrics(run.glyphs.reduce((n,g)=>n+g.advance*scale,0),size);m.fontBoundingBoxAscent=run.asc*scale;m.fontBoundingBoxDescent=-run.desc*scale;let x=0,left=Infinity,right=-Infinity,top=-Infinity,bottom=Infinity;for(const g of run.glyphs){for(const c of g.contours)for(const p of c){left=Math.min(left,x+p[0]*scale);right=Math.max(right,x+p[0]*scale);top=Math.max(top,p[1]*scale);bottom=Math.min(bottom,p[1]*scale);}x+=g.advance*scale;}m.actualBoundingBoxLeft=left===Infinity?0:-left;m.actualBoundingBoxRight=right===-Infinity?0:right;m.actualBoundingBoxAscent=top===-Infinity?0:top;m.actualBoundingBoxDescent=bottom===Infinity?0:-bottom;return m;}return new TextMetrics(Array.from(String(text)).length*size*.6,size);};
CanvasRenderingContext2D.prototype.fillText=function(text,x,y,maxWidth){if(!finite(x,y)||maxWidth!==undefined&&(!finite(maxWidth)||maxWidth<=0))return;const s=this._state;this._draw(textGeometry(text,Number(x),Number(y),s,maxWidth),s.fillColor)};
CanvasRenderingContext2D.prototype.strokeText=function(text,x,y,maxWidth){if(!finite(x,y)||maxWidth!==undefined&&(!finite(maxWidth)||maxWidth<=0))return;const s=this._state;this._draw(strokeParts(textGeometry(text,Number(x),Number(y),s,maxWidth),s.transform,s),s.strokeColor)};

// PNG encoder: filter 0, zlib/DEFLATE stored blocks, correct CRC and Adler32.
// It intentionally uses no fake JPEG/WebP or host renderer. Export size is
// bounded independently of the drawable bitmap to protect serialized replies.
const CRC=(()=>{const t=new Uint32Array(256);for(let i=0;i<256;i++){let v=i;for(let j=0;j<8;j++)v=v&1?0xedb88320^(v>>>1):v>>>1;t[i]=v>>>0;}return t;})();
function put32(out,at,n){out[at]=n>>>24;out[at+1]=n>>>16;out[at+2]=n>>>8;out[at+3]=n;}
function pngChunk(type,data){
  const out=new Uint8Array(data.length+12);put32(out,0,data.length);
  for(let i=0;i<4;i++)out[i+4]=type.charCodeAt(i);out.set(data,8);
  let c=0xffffffff;for(let i=4;i<8+data.length;i++)c=CRC[(c^out[i])&255]^(c>>>8);put32(out,8+data.length,(c^0xffffffff)>>>0);return out;
}
function encodePNG(w,h,pixels){
  if(w*h>2*1024*1024)throw quota('Canvas PNG export size limit exceeded');
  const stride=w*4+1,raw=new Uint8Array(stride*h);
  for(let y=0;y<h;y++)raw.set(pixels.subarray(y*w*4,(y+1)*w*4),y*stride+1);
  const blocks=Math.ceil(raw.length/65535),z=new Uint8Array(raw.length+blocks*5+6);z[0]=0x78;z[1]=0x01;
  let at=2,src=0,adA=1,adB=0;
  while(src<raw.length){
    const n=Math.min(raw.length-src,65535),last=src+n===raw.length;
    z[at++]=last?1:0;z[at++]=n&255;z[at++]=n>>>8;z[at++]=(~n)&255;z[at++]=((~n)>>>8)&255;
    z.set(raw.subarray(src,src+n),at);at+=n;src+=n;
  }
  for(let i=0;i<raw.length;i++){adA=(adA+raw[i])%65521;adB=(adB+adA)%65521;}put32(z,at,(adB<<16)|adA);
  const ihdr=new Uint8Array(13);put32(ihdr,0,w);put32(ihdr,4,h);ihdr[8]=8;ihdr[9]=6;
  const parts=[new Uint8Array([137,80,78,71,13,10,26,10]),pngChunk('IHDR',ihdr),pngChunk('IDAT',z),pngChunk('IEND',new Uint8Array(0))];
  const out=new Uint8Array(parts.reduce((n,x)=>n+x.length,0));at=0;for(const a of parts){out.set(a,at);at+=a.length;}return out;
}
function base64(bytes){
  const abc='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';let all=[],s='';
  for(let i=0;i<bytes.length;i+=3){const a=bytes[i],b=bytes[i+1]||0,c=bytes[i+2]||0,n=(a<<16)|(b<<8)|c;
    s+=abc[(n>>>18)&63]+abc[(n>>>12)&63]+(i+1<bytes.length?abc[(n>>>6)&63]:'=')+(i+2<bytes.length?abc[n&63]:'=');
    if(s.length>=8192){all.push(s);s='';}
  }if(s)all.push(s);return all.join('');
}
const SURFACE=Symbol('stasis canvas surface'),offscreenStates=new WeakMap(),placeholders=new WeakMap(),htmlContexts=new WeakMap(),bitmapStates=new WeakMap();
const graphicsFactories=new Map(),graphics=new WeakMap();
Object.defineProperty(globalThis,'__stasisRegisterSoftwareCanvasContext',{value:(factory,type='webgl')=>{if(!['webgl','webgl2'].includes(type)||graphicsFactories.has(type)||typeof factory!=='function')throw new TypeError('Graphics provider already registered or invalid');graphicsFactories.set(type,factory);}});
const imageRaster=globalThis.__stasisTakeImageRaster?.();
const bitmapSecret={},BITMAP_PIXELS=1024*1024;
function bitmapSize(w,h){checkSize(w,h);if(!w||!h||w*h>BITMAP_PIXELS)throw quota('ImageBitmap dimensions exceed limit');}
function bitmapState(bitmap){const s=bitmapStates.get(bitmap);if(!s)throw new TypeError('Illegal invocation');if(s.closed)throw new DOMException('ImageBitmap is detached','InvalidStateError');return s;}
function detachBitmap(value){const s=bitmapStates.get(value);if(!s)throw new TypeError('Illegal invocation');s.closed=true;s.pixels=null;}
class ImageBitmap {
  constructor(secret,w,h,pixels){if(secret!==bitmapSecret)throw new TypeError('Illegal constructor');bitmapSize(w,h);if(!(pixels instanceof Uint8ClampedArray)||pixels.length!==w*h*4)throw new DOMException('Invalid ImageBitmap pixels','DataCloneError');bitmapStates.set(this,{w,h,pixels,closed:false});}
  get width(){const s=bitmapStates.get(this);if(!s)throw new TypeError('Illegal invocation');return s.closed?0:s.w;}
  get height(){const s=bitmapStates.get(this);if(!s)throw new TypeError('Illegal invocation');return s.closed?0:s.h;}
  close(){detachBitmap(this);}
}
Object.defineProperty(ImageBitmap.prototype,Symbol.toStringTag,{value:'ImageBitmap',configurable:true});
globalThis.ImageBitmap=ImageBitmap;
function sourcePixels(source){if(bitmapStates.has(source))return bitmapState(source).pixels;const img=source&&imageRaster?.(source);if(img)return img.pixels;return source._pixels();}
globalThis.createImageBitmap=async function(source,...args){
  let sw,sh,pixels;
  if(source instanceof ImageData){sw=source.width;sh=source.height;pixels=source.data;}
  else if(isSurface(source)){[sw,sh]=surfaceDimensions(source);pixels=sourcePixels(source);}
  else throw new DOMException('Unsupported or unloaded ImageBitmap source','InvalidStateError');
  if(!sw||!sh||pixels.length!==sw*sh*4)throw new DOMException('Empty or detached ImageBitmap source','InvalidStateError');
  let x=0,y=0,w=sw,h=sh,options={};
  if(args.length===1)options=args[0]??{};
  else if(args.length===4||args.length===5){[x,y,w,h]=args.slice(0,4).map(v=>Math.trunc(Number(v)));options=args[4]??{};if(w<0){x+=w;w=-w;}if(h<0){y+=h;h=-h;}}
  else if(args.length!==0)throw new TypeError('Invalid createImageBitmap arguments');
  if(![x,y,w,h].every(Number.isSafeInteger)||!w||!h||w<0||h<0)throw new DOMException('Invalid ImageBitmap crop','IndexSizeError');
  if(options.premultiplyAlpha&&!['default','none'].includes(options.premultiplyAlpha)||options.colorSpaceConversion&&!['default','none'].includes(options.colorSpaceConversion)||options.imageOrientation&&!['from-image','none','flipY'].includes(options.imageOrientation)||options.resizeQuality&&!['pixelated','low'].includes(options.resizeQuality))throw new DOMException('Unsupported ImageBitmap option','NotSupportedError');
  const dw=options.resizeWidth===undefined?(options.resizeHeight===undefined?w:Math.round(Number(options.resizeHeight)*w/h)):Math.trunc(Number(options.resizeWidth));
  const dh=options.resizeHeight===undefined?(options.resizeWidth===undefined?h:Math.round(Number(options.resizeWidth)*h/w)):Math.trunc(Number(options.resizeHeight));
  bitmapSize(dw,dh);const out=new Uint8ClampedArray(dw*dh*4);
  if(w===dw&&h===dh&&!x&&!y&&w===sw&&h===sh&&options.imageOrientation!=='flipY'){out.set(pixels);return new ImageBitmap(bitmapSecret,dw,dh,out);}
  const sample=(xx,yy)=>xx<0||xx>=sw||yy<0||yy>=sh?[0,0,0,0]:pixels.subarray((yy*sw+xx)*4,(yy*sw+xx+1)*4);
  for(let j=0;j<dh;j++)for(let i=0;i<dw;i++){
    const u=x+(i+.5)*w/dw-.5,v=y+((options.imageOrientation==='flipY'?dh-1-j:j)+.5)*h/dh-.5,k=(j*dw+i)*4;
    if(options.resizeQuality==='pixelated'){out.set(sample(Math.round(u),Math.round(v)),k);continue;}
    const ux=Math.floor(u),vy=Math.floor(v),fx=u-ux,fy=v-vy,c=[0,0,0,0];
    for(let a=0;a<2;a++)for(let b=0;b<2;b++){const p=sample(Math.max(x,Math.min(x+w-1,ux+a)),Math.max(y,Math.min(y+h-1,vy+b))),f=(a?fx:1-fx)*(b?fy:1-fy),alpha=p[3]/255;c[3]+=f*alpha;for(let q=0;q<3;q++)c[q]+=p[q]*f*alpha;}
    if(c[3])for(let q=0;q<3;q++)out[k+q]=c[q]/c[3];out[k+3]=c[3]*255;
  }
  return new ImageBitmap(bitmapSecret,dw,dh,out);
};
// A linked surface publishes actual guest-owned RGBA through a private
// transferred native MessagePort capability. Only one bitmap is in flight;
// further mutations coalesce until the receiving placeholder acknowledges.
const LINK_PIXELS=1536*1024;
let channelCtor,portPost,portClose,portMessage,firstPort,secondPort,enqueue;
const apply=Reflect.apply;
function configureChannels(){
  if(channelCtor)return;
  channelCtor=globalThis.MessageChannel;const pp=globalThis.MessagePort.prototype,cp=channelCtor.prototype;
  portPost=pp.postMessage;portClose=pp.close;portMessage=Object.getOwnPropertyDescriptor(pp,'onmessage').set;
  firstPort=Object.getOwnPropertyDescriptor(cp,'port1').get;secondPort=Object.getOwnPropertyDescriptor(cp,'port2').get;
  enqueue=globalThis.queueMicrotask;
}
function linkSize(w,h){checkSize(w,h);if(w*h>LINK_PIXELS)throw quota('Linked OffscreenCanvas exceeds presentation bitmap limit');}
function offscreenState(canvas){const s=offscreenStates.get(canvas);if(!s)throw new TypeError('Illegal invocation');return s;}
function activeOffscreen(canvas){const s=offscreenState(canvas);if(s.detached)throw new DOMException('OffscreenCanvas is detached','InvalidStateError');return s;}
function surfaceDimensions(canvas){if(bitmapStates.has(canvas)){const s=bitmapState(canvas);return [s.w,s.h];}const img=canvas&&imageRaster?.(canvas);if(img)return [img.width,img.height];if(offscreenStates.has(canvas))activeOffscreen(canvas);const p=placeholders.get(canvas);if(p)return [p.w,p.h];return [canvas.width,canvas.height];}
function connectPublisher(canvas,port){
  const s=activeOffscreen(canvas);s.port=port;
  if(port)apply(portMessage,port,[e=>{if(e.data!==s.sequence||!s.waiting)return;s.waiting=false;if(s.dirty)publishCanvas(canvas);}]);
}
function publishCanvas(canvas){
  const s=offscreenStates.get(canvas);
  if(!s||s.detached||!s.port||(!canvas._context2d&&!graphics.has(canvas)))return;
  s.dirty=true;if(s.scheduled||s.waiting)return;
  s.scheduled=true;
  enqueue(()=>{
    s.scheduled=false;if(s.detached||!s.dirty||s.waiting)return;
    const bytes=canvas._pixels().slice(),sequence=s.sequence+1;
    try{apply(portPost,s.port,[{sequence,w:s.w,h:s.h,bytes},[bytes.buffer]]);s.sequence=sequence;s.waiting=true;s.dirty=false;}
    catch(error){apply(portClose,s.port,[]);s.port=null;s.dirty=false;throw error;}
  });
}
function bindPlaceholder(canvas,offscreen){
  if(typeof channelCtor!=='function')throw new DOMException('Canvas transfer channel unavailable','NotSupportedError');
  linkSize(canvas.width,canvas.height);
  const channel=new channelCtor(),port1=apply(firstPort,channel,[]),port2=apply(secondPort,channel,[]),ref=new WeakRef(canvas),meta={w:canvas.width,h:canvas.height,sequence:0,port:port1};
  placeholders.set(canvas,meta);
  apply(portMessage,port1,[e=>{
    const node=ref.deref();if(!node){apply(portClose,port1,[]);return;}
    const p=e.data;
    if(!p||p.sequence!==meta.sequence+1||!(p.bytes instanceof Uint8ClampedArray))throw new DOMException('Invalid canvas presentation packet','DataCloneError');
    linkSize(p.w,p.h);
    if(p.bytes.length!==p.w*p.h*4)throw new DOMException('Invalid canvas presentation byte count','DataCloneError');
    meta.w=p.w;meta.h=p.h;meta.sequence=p.sequence;node._data=p.bytes;
    apply(portPost,port1,[meta.sequence]);
  }]);
  connectPublisher(offscreen,port2);
}
function isSurface(value){return !!value&&(bitmapStates.has(value)||!!imageRaster?.(value)||value[SURFACE]===true);}
function surfacePixels(canvas){
  if(offscreenStates.has(canvas))activeOffscreen(canvas);
  const gl=graphics.get(canvas);if(gl)return gl.sourcePixels();
  const [w,h]=surfaceDimensions(canvas);checkSize(w,h);
  if(!canvas._data||canvas._data.length!==w*h*4)canvas._data=pxArray(w,h,canvas._context2d?canvas._context2d._alpha:true);
  return canvas._data;
}
function surfaceContext(canvas,type,options={}){
  const offscreen=offscreenStates.has(canvas)?activeOffscreen(canvas):null;
  if(placeholders.has(canvas))throw new DOMException('Canvas is an OffscreenCanvas placeholder','InvalidStateError');
  type=String(type);if(type==='experimental-webgl')type='webgl';const gl=graphics.get(canvas);
  if(gl)return gl.type===type?gl.context:null;
  if(type==='webgl'||type==='webgl2'){
    const factory=graphicsFactories.get(type);if(!factory||offscreen?.context||htmlContexts.has(canvas)||canvas._context2d)return null;
    const readSource=source=>{if(source instanceof ImageData)return {w:source.width,h:source.height,data:new Uint8Array(source.data)};if(!isSurface(source))throw new DOMException('Unsupported texture image source','InvalidStateError');const [w,h]=surfaceDimensions(source),pixels=sourcePixels(source);return {w,h,data:new Uint8Array(pixels),bitmap:bitmapStates.has(source)};};
    const made=factory(canvas,options||{},()=>publishCanvas(canvas),readSource);if(!made)return null;graphics.set(canvas,{...made,type});if(offscreen)offscreen.context=made.context;else htmlContexts.set(canvas,made.context);publishCanvas(canvas);return made.context;
  }
  if(type!=='2d')return null;
  if(offscreen?.context)return offscreen.context;
  if(htmlContexts.has(canvas))return htmlContexts.get(canvas);
  if(canvas._context2d)return canvas._context2d;
  checkSize(canvas.width,canvas.height);if(options==null)options={};
  if(options.colorSpace&&options.colorSpace!=='srgb')throw new DOMException('Only sRGB Canvas is supported','NotSupportedError');
  const ctx=canvas instanceof OffscreenCanvas?new OffscreenCanvasRenderingContext2D(canvas,options):new CanvasRenderingContext2D(canvas,options);canvas._data=pxArray(canvas.width,canvas.height,ctx._alpha);canvas._context2d=ctx;if(offscreen)offscreen.context=ctx;else htmlContexts.set(canvas,ctx);publishCanvas(canvas);return ctx;
}
function checkGraphicsResize(canvas,w,h){graphics.get(canvas)?.resize(w,h,false);}
function resize(canvas){
  if(graphics.has(canvas)){graphics.get(canvas).resize(canvas.width,canvas.height);publishCanvas(canvas);return;}
  if(canvas._context2d){canvas._data=pxArray(canvas.width,canvas.height,canvas._context2d._alpha);canvas._context2d._resetState();}
  else canvas._data=null;
  publishCanvas(canvas);
}
function pngBlob(canvas){
  if(typeof globalThis.Blob!=='function')throw new DOMException('Blob support unavailable','NotSupportedError');
  const [w,h]=surfaceDimensions(canvas);if(!w||!h)throw new DOMException('Empty canvas','IndexSizeError');
  return new Blob([encodePNG(w,h,canvas._pixels())],{type:'image/png'});
}
class OffscreenCanvasRenderingContext2D extends CanvasRenderingContext2D {}
class OffscreenCanvas extends EventTarget {
  constructor(width,height){super();width=Math.trunc(Number(width));height=Math.trunc(Number(height));checkSize(width,height);offscreenStates.set(this,{w:width,h:height,detached:false,port:null,sequence:0,dirty:false,waiting:false,scheduled:false,context:null});this._data=null;this._context2d=null;}
  get [SURFACE](){return true;}
  get width(){const s=offscreenState(this);return s.detached?0:s.w;}
  set width(v){const s=activeOffscreen(this),w=Math.trunc(Number(v));(s.port?linkSize:checkSize)(w,s.h);checkGraphicsResize(this,w,s.h);s.w=w;resize(this);}
  get height(){const s=offscreenState(this);return s.detached?0:s.h;}
  set height(v){const s=activeOffscreen(this),h=Math.trunc(Number(v));(s.port?linkSize:checkSize)(s.w,h);checkGraphicsResize(this,s.w,h);s.h=h;resize(this);}
  _pixels(){activeOffscreen(this);return surfacePixels(this);}
  getContext(type,options){activeOffscreen(this);return surfaceContext(this,type,options);}
  async convertToBlob(){activeOffscreen(this);return pngBlob(this);}
}
globalThis.OffscreenCanvas=OffscreenCanvas;
globalThis.OffscreenCanvasRenderingContext2D=OffscreenCanvasRenderingContext2D;
if(typeof StasisHTMLElement!=='undefined'){
  class HTMLCanvasElement extends StasisHTMLElement {
    constructor(){super();this._data=null;this._context2d=null;}
    get [SURFACE](){return true;}
    get width(){return dimension(this.getAttribute('width'),300);}
    set width(v){const w=Math.trunc(Number(v));checkSize(w,this.height);this.setAttribute('width',String(w));}
    get height(){return dimension(this.getAttribute('height'),150);}
    set height(v){const h=Math.trunc(Number(v));checkSize(this.width,h);this.setAttribute('height',String(h));}
    setAttribute(name,value){const key=String(name).toLowerCase(),changed=key==='width'||key==='height';
      if(changed&&(this._context2d||graphics.has(this))){const w=key==='width'?dimension(value,300):this.width,h=key==='height'?dimension(value,150):this.height;checkSize(w,h);checkGraphicsResize(this,w,h);}
      super.setAttribute(name,value);if(changed&&!placeholders.has(this))resize(this);
    }
    removeAttribute(name){const key=String(name).toLowerCase(),changed=(key==='width'||key==='height')&&this.hasAttribute(key);
      if(changed&&(this._context2d||graphics.has(this))){const w=key==='width'?300:this.width,h=key==='height'?150:this.height;checkSize(w,h);checkGraphicsResize(this,w,h);}
      super.removeAttribute(name);if(changed&&!placeholders.has(this))resize(this);
    }
    _pixels(){return surfacePixels(this);}
    getContext(type,options){return surfaceContext(this,type,options);}
    transferControlToOffscreen(){
      if(this._context2d||htmlContexts.has(this)||placeholders.has(this))throw new DOMException('Canvas already has a context or transferred control','InvalidStateError');
      const offscreen=new OffscreenCanvas(this.width,this.height);bindPlaceholder(this,offscreen);return offscreen;
    }
    toDataURL(){const [w,h]=surfaceDimensions(this);if(!w||!h)return 'data:,';return 'data:image/png;base64,'+base64(encodePNG(w,h,this._pixels()));}
    toBlob(callback){if(typeof callback!=='function')throw new TypeError('Expected canvas blob callback');const [w,h]=surfaceDimensions(this),blob=!w||!h?null:pngBlob(this);setTimeout(()=>callback(blob),0);}
  }
  __stasisElementClasses.CANVAS=HTMLCanvasElement;globalThis.HTMLCanvasElement=HTMLCanvasElement;
}
globalThis.CanvasRenderingContext2D=CanvasRenderingContext2D;
globalThis.CanvasGradient=CanvasGradient;
globalThis.CanvasPattern=CanvasPattern;
globalThis.ImageData=ImageData;
globalThis.Path2D=Path2D;
globalThis.TextMetrics=TextMetrics;
globalThis.DOMMatrix=DOMMatrix;
// Transfer hooks are closed over by the realm's structured-clone codec,
// not exposed to application code as a way to get at the private port.
return {
  configureChannels,
  isImageData:value=>imageDataStates.has(value),
  readImageData(value){const s=readableImageData(value);return {w:s.w,h:s.h,pixels:s.pixels};},
  adoptImageData(w,h,pixels){
    if(!isImageArray(pixels)||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<=0||h<=0||imageArrayLength.call(pixels)!==w*h*4)throw new DOMException('Invalid ImageData clone pixels','DataCloneError');
    return new ImageData(pixels,w,h);
  },
  isBitmap:value=>bitmapStates.has(value),
  readBitmap(value){const s=bitmapState(value);return {w:s.w,h:s.h,pixels:s.pixels};},
  closeBitmap:detachBitmap,
  adoptBitmap(w,h,pixels){return new ImageBitmap(bitmapSecret,w,h,pixels);},
  is:value=>offscreenStates.has(value),
  prepare(value){const s=activeOffscreen(value);if(s.context||value._context2d)throw new DOMException('OffscreenCanvas already has a context','InvalidStateError');return {width:s.w,height:s.h,port:s.port};},
  detach(value){const s=activeOffscreen(value);s.detached=true;s.port=null;value._data=null;},
  adopt(width,height,port){if(port)linkSize(width,height);const c=new OffscreenCanvas(width,height);if(port)connectPublisher(c,port);return c;}
};
}
Object.defineProperty(globalThis,'__stasisTakeCanvasTransferHooks',{configurable:true,value:(()=>{
 const hooks=StasisInstallCanvasRealm();
 return ()=>{delete globalThis.__stasisTakeCanvasTransferHooks;return hooks;};
})()});
