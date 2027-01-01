// Initial bounded software graphics primitive, deliberately not registered
// as a browser WebGLRenderingContext. The actual Pixi renderer needs more
// WebGL APIs and GLSL than this compiler/rasterizer implements.
// All objects and pixels are owned by the JS guest and can be snapshotted.
(()=>{
'use strict';
const MAX_SIDE=2048,MAX_PIXELS=4*1024*1024,MAX_BUFFER_BYTES=4*1024*1024;
const MAX_VERTICES=65536,MAX_RASTER_WORK=16*1024*1024,MAX_RESOURCES=512;
const K={VERTEX_SHADER:0x8b31,FRAGMENT_SHADER:0x8b30,COMPILE_STATUS:0x8b81,LINK_STATUS:0x8b82,
 ARRAY_BUFFER:0x8892,STATIC_DRAW:0x88e4,FLOAT:0x1406,COLOR_BUFFER_BIT:0x4000,TRIANGLES:4,
 RGBA:0x1908,UNSIGNED_BYTE:0x1401};
const ident='[A-Za-z][A-Za-z0-9_]*',num='[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?';
function quota(s){throw new DOMException(s,'QuotaExceededError');}
function integer(v,min,max){v=Number(v);if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError('invalid graphics integer');return v;}
const forbiddenNames=new Set(('attribute const uniform varying break continue do for while if else in out inout float int void bool true false lowp mediump highp precision invariant discard return mat2 mat3 mat4 vec2 vec3 vec4 ivec2 ivec3 ivec4 bvec2 bvec3 bvec4 sampler2D samplerCube struct asm class union enum typedef template this packed goto switch default inline noinline volatile public static extern external interface long short double half fixed unsigned superp input output hvec2 hvec3 hvec4 dvec2 dvec3 dvec4 fvec2 fvec3 fvec4 sampler1D sampler3D sampler1DShadow sampler2DShadow sampler2DRect sampler3DRect sampler2DRectShadow sizeof cast namespace using row_major main').split(' '));
function validName(s){return !forbiddenNames.has(s)&&!s.startsWith('gl_')&&!s.includes('__');}
function compileSource(type,src){
 if(typeof src!=='string'||src.length>16384)return null;
 src=src.replace(/\/\*[\s\S]*?\*\//g,' ').replace(/\/\/[^\r\n]*/g,' ').trim();
 // Strict complete GLSL ES 1.00 subsets, not string matching arbitrary
 // shaders to a hard-coded application. All other shaders fail compilation.
 if(type===K.VERTEX_SHADER){
   const m=src.match(new RegExp('^attribute\\s+vec4\\s+('+ident+')\\s*;\\s*void\\s+main\\s*\\(\\s*\\)\\s*\\{\\s*gl_Position\\s*=\\s*('+ident+')\\s*;\\s*\\}$'));
   return m&&m[1]===m[2]&&validName(m[1])?{attribute:m[1]}:null;
 }
 if(type===K.FRAGMENT_SHADER){
   const n='('+num+')';
   const m=src.match(new RegExp('^precision\\s+(?:lowp|mediump|highp)\\s+float\\s*;\\s*void\\s+main\\s*\\(\\s*\\)\\s*\\{\\s*gl_FragColor\\s*=\\s*vec4\\s*\\(\\s*'+n+'\\s*,\\s*'+n+'\\s*,\\s*'+n+'\\s*,\\s*'+n+'\\s*\\)\\s*;\\s*\\}$'));
   if(!m)return null;
   const values=m.slice(1).map(Number);
   return values.every(Number.isFinite)?{color:values.map(x=>Math.round(Math.max(0,Math.min(1,x))*255))}:null;
 }
 return null;
}
function createSoftwareRasterContext(width,height){
 width=integer(width,1,MAX_SIDE);height=integer(height,1,MAX_SIDE);
 if(width*height>MAX_PIXELS)quota('software graphics framebuffer too large');
 const pixels=new Uint8Array(width*height*4),resources=new Map();
 let next=1,active=null,bound=null,attribute=null,enabled=false,allocated=0,clear=[0,0,0,0];
 let viewport=[0,0,width,height];
 function resource(kind,data={}){if(resources.size>=MAX_RESOURCES)quota('software graphics resource cap');const handle=Object.freeze({id:next++});resources.set(handle,{kind,...data});return handle;}
 function lookup(o,kind){const v=resources.get(o);if(!v||v.kind!==kind)throw new TypeError('graphics resource belongs to another context or wrong type');return v;}
 function edge(a,b,x,y){return (x-a[0])*(b[1]-a[1])-(y-a[1])*(b[0]-a[0]);}
 const api={
  ...K,
  get drawingBufferWidth(){return width;},get drawingBufferHeight(){return height;},
  createShader(type){if(type!==K.VERTEX_SHADER&&type!==K.FRAGMENT_SHADER)throw new RangeError('invalid shader type');return resource('shader',{type,source:'',compiled:null});},
  shaderSource(s,text){const x=lookup(s,'shader');text=String(text);if(text.length>16384)quota('shader source limit');x.source=text;x.compiled=null;},
  compileShader(s){const x=lookup(s,'shader');x.compiled=compileSource(x.type,x.source);},
  getShaderParameter(s,p){if(p!==K.COMPILE_STATUS)throw new RangeError('unsupported shader query');return !!lookup(s,'shader').compiled;},
  getShaderInfoLog(s){return lookup(s,'shader').compiled?'':'Shader is outside the supported pass-through/constant-color GLSL subset';},
  createProgram(){return resource('program',{shaders:[],linked:null});},
  attachShader(p,s){const x=lookup(p,'program');lookup(s,'shader');if(!x.shaders.includes(s)){if(x.shaders.length>=2)throw new RangeError('one vertex and one fragment shader supported');x.shaders.push(s);}},
  linkProgram(p){const x=lookup(p,'program'),ss=x.shaders.map(s=>lookup(s,'shader'));const v=ss.find(s=>s.type===K.VERTEX_SHADER)?.compiled,f=ss.find(s=>s.type===K.FRAGMENT_SHADER)?.compiled;x.linked=v&&f?{attribute:v.attribute,color:f.color.slice()}:null;},
  getProgramParameter(p,k){if(k!==K.LINK_STATUS)throw new RangeError('unsupported program query');return !!lookup(p,'program').linked;},
  useProgram(p){if(p===null){active=null;return;}if(!lookup(p,'program').linked)throw new Error('program is not linked');active=p;},
  getAttribLocation(p,name){return lookup(p,'program').linked?.attribute===name?0:-1;},
  createBuffer(){return resource('buffer',{data:new Uint8Array(0)});},
  bindBuffer(target,b){if(target!==K.ARRAY_BUFFER)throw new RangeError('only ARRAY_BUFFER supported');if(b!==null)lookup(b,'buffer');bound=b;},
  bufferData(target,data,usage){if(target!==K.ARRAY_BUFFER||usage!==K.STATIC_DRAW||!bound||!ArrayBuffer.isView(data))throw new TypeError('unsupported bufferData arguments');const b=lookup(bound,'buffer');if(allocated-b.data.byteLength+data.byteLength>MAX_BUFFER_BYTES)quota('graphics buffer byte cap');allocated+=data.byteLength-b.data.byteLength;b.data=new Uint8Array(data.buffer,data.byteOffset,data.byteLength).slice();},
  enableVertexAttribArray(i){if(i!==0)throw new RangeError('unsupported attribute location');enabled=true;},
  vertexAttribPointer(i,size,type,normalized,stride,offset){if(i!==0||size<2||size>4||type!==K.FLOAT||normalized||!bound)throw new TypeError('unsupported vertex attribute');size=integer(size,2,4);stride=integer(stride,0,255);offset=integer(offset,0,MAX_BUFFER_BYTES);if(stride%4||offset%4||(stride&&stride<size*4))throw new RangeError('invalid FLOAT vertex alignment');attribute={buffer:bound,size,stride:stride||size*4,offset};},
  viewport(x,y,w,h){viewport=[integer(x,-MAX_SIDE,MAX_SIDE),integer(y,-MAX_SIDE,MAX_SIDE),integer(w,0,MAX_SIDE),integer(h,0,MAX_SIDE)];},
  clearColor(...rgba){if(rgba.length!==4||!rgba.every(x=>Number.isFinite(Number(x))))throw new TypeError('invalid clear color');clear=rgba.map(x=>Math.round(Math.max(0,Math.min(1,Number(x)))*255));},
  clear(mask){if(mask!==K.COLOR_BUFFER_BIT)throw new RangeError('only COLOR_BUFFER_BIT supported');for(let i=0;i<pixels.length;i+=4)pixels.set(clear,i);},
  drawArrays(mode,first,count){
    if(mode!==K.TRIANGLES||!active||!enabled||!attribute)throw new Error('only configured TRIANGLES draws supported');
    first=integer(first,0,MAX_VERTICES);count=integer(count,0,MAX_VERTICES-first);if(count%3)throw new RangeError('complete triangles required');
    const prog=lookup(active,'program').linked,b=lookup(attribute.buffer,'buffer').data,{size,stride,offset}=attribute;
    if(!prog)throw new Error('program is not linked');
    if(count&&offset+stride*(first+count-1)+size*4>b.length)throw new RangeError('vertex fetch outside buffer');
    const view=new DataView(b.buffer,b.byteOffset,b.byteLength),points=[];
    for(let i=first;i<first+count;i++){const p=offset+i*stride;
      const x=view.getFloat32(p,true),y=view.getFloat32(p+4,true),z=size>2?view.getFloat32(p+8,true):0,w=size>3?view.getFloat32(p+12,true):1;
      // This first rasterizer supports already normalized clip-space input.
      // General clipping / perspective are a separate explicit capability.
      if(![x,y,z,w].every(Number.isFinite)||w!==1||Math.abs(x)>1||Math.abs(y)>1||Math.abs(z)>1)throw new RangeError('only normalized in-volume vertices supported');
      points.push([viewport[0]+(x+1)*viewport[2]/2,viewport[1]+(y+1)*viewport[3]/2]);
    }
    const jobs=[];let work=0;
    for(let i=0;i<points.length;i+=3){const a=points[i],b=points[i+1],c=points[i+2],area=edge(a,b,c[0],c[1]);if(area===0)continue;
      const left=Math.max(0,Math.floor(Math.min(a[0],b[0],c[0]))),right=Math.min(width,Math.ceil(Math.max(a[0],b[0],c[0])));
      const bottom=Math.max(0,Math.floor(Math.min(a[1],b[1],c[1]))),top=Math.min(height,Math.ceil(Math.max(a[1],b[1],c[1])));
      work+=Math.max(0,right-left)*Math.max(0,top-bottom);if(work>MAX_RASTER_WORK)quota('graphics raster work cap');
      jobs.push({a,b,c,area,left,right,bottom,top});
    }
    for(const {a,b,c,area,left,right,bottom,top} of jobs)for(let y=bottom;y<top;y++)for(let x=left;x<right;x++){
      // Evaluate actual edge functions at pixel centers. Coverage includes
      // boundary centers (subpixel/top-left tie perfection remains open).
      const sign=area>0?1:-1;
      if(edge(a,b,x+.5,y+.5)*sign>=0&&edge(b,c,x+.5,y+.5)*sign>=0&&edge(c,a,x+.5,y+.5)*sign>=0)pixels.set(prog.color,4*(y*width+x));
    }
  },
  readPixels(x,y,w,h,format,type,dest){
    x=integer(x,0,width);y=integer(y,0,height);w=integer(w,0,width-x);h=integer(h,0,height-y);
    if(format!==K.RGBA||type!==K.UNSIGNED_BYTE||!(dest instanceof Uint8Array)||dest.length<w*h*4)throw new TypeError('unsupported readPixels arguments');
    for(let row=0;row<h;row++)dest.set(pixels.subarray(4*((y+row)*width+x),4*((y+row)*width+x+w)),row*w*4);
  }
 };
 return Object.freeze(api);
}
Object.defineProperty(globalThis,'__stasisCreateSoftwareRasterContext',{value:createSoftwareRasterContext});
})();
