import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createEngine} from '../src/index.js';

const setup=`
function buildContext(kind,stencil,depth){
 const canvas=document.createElement('canvas');canvas.width=8;canvas.height=8;
 const g=canvas.getContext(kind,{stencil,depth,antialias:false,premultipliedAlpha:false});
 const v=g.createShader(g.VERTEX_SHADER),f=g.createShader(g.FRAGMENT_SHADER);
 if(kind==='webgl2'){
  g.shaderSource(v,'in vec2 p;uniform float z;void main(){gl_Position=vec4(p,z,1.0);}');
  g.shaderSource(f,'precision mediump float;uniform vec4 color;out vec4 o;void main(){o=color;}');
 }else{
  g.shaderSource(v,'attribute vec2 p;uniform float z;void main(){gl_Position=vec4(p,z,1.0);}');
  g.shaderSource(f,'precision mediump float;uniform vec4 color;void main(){gl_FragColor=color;}');
 }
 g.compileShader(v);g.compileShader(f);const p=g.createProgram();g.attachShader(p,v);g.attachShader(p,f);g.linkProgram(p);g.useProgram(p);
 if(!g.getProgramParameter(p,g.LINK_STATUS))throw Error(g.getProgramInfoLog(p));
 const buf=g.createBuffer();g.bindBuffer(g.ARRAY_BUFFER,buf);const l=g.getAttribLocation(p,'p');g.enableVertexAttribArray(l);g.vertexAttribPointer(l,2,g.FLOAT,false,0,0);
 const draw=(points,color,z=0)=>{g.bufferData(g.ARRAY_BUFFER,new Float32Array(points),g.STATIC_DRAW);g.uniform4fv(g.getUniformLocation(p,'color'),new Float32Array(color));g.uniform1f(g.getUniformLocation(p,'z'),z);g.drawArrays(g.TRIANGLES,0,points.length/2);};
 const pixel=(x,y)=>{const b=new Uint8Array(4);g.readPixels(x,y,1,1,g.RGBA,g.UNSIGNED_BYTE,b);return [...b]};
 return {g,canvas,p,v,f,draw,pixel};
}
globalThis.full=[-1,-1,3,-1,-1,3];globalThis.frontTri=[-1,-1,0,-1,-1,1];globalThis.backTri=[0,-1,0,1,1,-1];
`;

function cold(snapshot,code) {
 const cmd=`import fs from 'node:fs';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
 const e=await restoreEngine(fs.readFileSync(0),{pool:false,experimentalSoftwareWebGL2:true});try{console.log(JSON.stringify(e.eval(${JSON.stringify(code)})))}finally{e.dispose()}`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',cmd],{input:snapshot,encoding:'utf8',timeout:60000,maxBuffer:1024*1024});
 assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}

test('constant blend coefficients really mix destination/source and flush is synchronous across a cold process',async()=>{
 const e=await createEngine({pool:false,experimentalSoftwareWebGL2:true});
 try{
  e.eval(setup);
  assert.deepEqual(e.eval(`(()=>{
    globalThis.mix=buildContext('webgl2',false,false);const {g,draw,pixel,canvas}=mix;
    const initial=Array.from(g.getParameter(g.BLEND_COLOR));g.clearColor(0,0,1,1);g.clear(g.COLOR_BUFFER_BIT);
    g.blendColor(.25,.5,.75,.25);g.enable(g.BLEND);g.blendFuncSeparate(g.CONSTANT_COLOR,g.ONE_MINUS_CONSTANT_COLOR,g.CONSTANT_ALPHA,g.ONE_MINUS_CONSTANT_ALPHA);
    const returned=g.getParameter(g.BLEND_COLOR);returned[0]=1;
    draw(full,[1,1,0,.5]);const before=pixel(2,2);g.flush();const after=pixel(2,2);
    const c=document.createElement('canvas');c.width=8;c.height=8;const cx=c.getContext('2d');cx.drawImage(canvas,0,0);
    const presented=Array.from(cx.getImageData(2,5,1,1).data);
    // WebGL forbids mixing constant-color and constant-alpha RGB factors.
    g.blendFuncSeparate(g.CONSTANT_COLOR,g.CONSTANT_ALPHA,g.ONE,g.ZERO);const error=g.getError();
    g.blendFunc(g.CONSTANT_ALPHA,g.ONE_MINUS_CONSTANT_COLOR);const secondError=g.getError();
    return [initial,Array.from(g.getParameter(g.BLEND_COLOR)),returned instanceof Float32Array,before,after,presented,error,secondError,
      g.getParameter(g.BLEND_SRC_RGB)===g.CONSTANT_COLOR,g.getParameter(g.BLEND_DST_RGB)===g.ONE_MINUS_CONSTANT_COLOR,g.getError()];
  })()`),[[0,0,0,0],[.25,.5,.75,.25],true,[64,128,64,223],[64,128,64,223],[64,128,64,223],1282,1282,true,true,0]);
  const snap=e.snapshotFull();e.dispose();
  assert.deepEqual(cold(snap,`(()=>{
    const {g,pixel,draw,canvas}=mix;
    const retained=[canvas.getContext('webgl2')===g,pixel(2,2),Array.from(g.getParameter(g.BLEND_COLOR)),g.getParameter(g.BLEND_SRC_ALPHA)===g.CONSTANT_ALPHA];
    g.clearColor(0,0,1,1);g.clear(g.COLOR_BUFFER_BIT);g.blendFuncSeparate(g.CONSTANT_ALPHA,g.ONE_MINUS_CONSTANT_ALPHA,g.ONE,g.ZERO);draw(full,[1,0,0,.5]);g.flush();
    const second=pixel(2,2);g.blendColor(-2,2,.5,3);const clamped=Array.from(g.getParameter(g.BLEND_COLOR));g.getExtension('WEBGL_lose_context').loseContext();g.getExtension('WEBGL_lose_context').restoreContext();
    return [retained,second,clamped,Array.from(g.getParameter(g.BLEND_COLOR)),g.getError()];
  })()`),[[true,[64,128,64,223],[.25,.5,.75,.25],true],[64,0,191,128],[0,1,.5,1],[0,0,0,0],0]);
 }finally{e.dispose()}
});

test('separate front/back stencil functions and fail/depth-fail/pass operations choose real triangle winding',async()=>{
 const e=await createEngine({pool:false,experimentalSoftwareWebGL2:true});
 try{
  e.eval(setup);
  assert.deepEqual(e.eval(`(()=>{
    globalThis.proof=buildContext('webgl2',true,true);const {g,draw,pixel}=proof;
    g.enable(g.STENCIL_TEST);g.clearStencil(0);g.clear(g.COLOR_BUFFER_BIT|g.DEPTH_BUFFER_BIT|g.STENCIL_BUFFER_BIT);
    g.colorMask(false,false,false,false);g.stencilFunc(g.ALWAYS,1,255);
    g.stencilOpSeparate(g.FRONT,g.KEEP,g.KEEP,g.REPLACE);g.stencilOpSeparate(g.BACK,g.KEEP,g.KEEP,g.INVERT);
    draw(frontTri,[1,1,1,1]);draw(backTri,[1,1,1,1]);g.colorMask(true,true,true,true);
    g.stencilOp(g.KEEP,g.KEEP,g.KEEP);g.stencilFunc(g.EQUAL,1,255);draw(full,[1,0,0,1]);g.stencilFunc(g.EQUAL,255,255);draw(full,[0,1,0,1]);
    const pass=[pixel(1,1),pixel(5,1),pixel(7,7)];
    // Both read masks and refs remain equal; only comparison function differs.
    g.stencilFuncSeparate(g.FRONT,g.NEVER,1,255);g.stencilFuncSeparate(g.BACK,g.ALWAYS,1,255);
    draw(frontTri,[0,0,1,1]);draw(backTri,[0,0,1,1]);const face=[pixel(1,1),pixel(5,1)];
    // Wrong effective masks or refs must fail atomically with no pixels changed.
    g.stencilMaskSeparate(g.BACK,15);draw(backTri,[1,1,0,1]);const writeError=g.getError();g.stencilMaskSeparate(g.BACK,255);
    g.stencilFuncSeparate(g.BACK,g.ALWAYS,2,255);draw(backTri,[1,1,0,1]);const refError=g.getError();g.stencilFuncSeparate(g.BACK,g.ALWAYS,1,15);draw(backTri,[1,1,0,1]);const readError=g.getError();
    // Upper mask bits outside the actual eight-bit attachment do not affect draw validity.
    g.stencilFuncSeparate(g.BACK,g.ALWAYS,1,0xffffffff);g.stencilMaskSeparate(g.FRONT,255);g.stencilMaskSeparate(g.BACK,0xffffffff);
    draw(backTri,[0,0,1,1]);const noError=g.getError();
    g.frontFace(g.CW);draw(frontTri,[1,0,1,1]);draw(backTri,[1,0,1,1]);const flipped=[pixel(1,1),pixel(5,1)];
    return [pass,face,writeError,refError,readError,noError,flipped,g.getParameter(g.STENCIL_FUNC)===g.NEVER,g.getParameter(g.STENCIL_BACK_FUNC)===g.ALWAYS,g.getParameter(g.STENCIL_BACK_VALUE_MASK),g.getParameter(g.STENCIL_BACK_WRITEMASK),g.getError()];
  })()`),[[[255,0,0,255],[0,255,0,255],[0,0,0,0]],[[255,0,0,255],[0,0,255,255]],1282,1282,1282,0,[[255,0,255,255],[0,0,255,255]],true,true,4294967295,4294967295,0]);
  const snap=e.snapshotFull();e.dispose();
  assert.deepEqual(cold(snap,`(()=>{
    const {g,draw,pixel,canvas}=proof;
    const retained=[canvas.getContext('webgl2')===g,g.getParameter(g.FRONT_FACE)===g.CW,g.getParameter(g.STENCIL_FUNC)===g.NEVER,g.getParameter(g.STENCIL_BACK_FUNC)===g.ALWAYS,pixel(1,1),pixel(5,1)];
    draw(frontTri,[1,1,0,1]);draw(backTri,[1,1,0,1]);const continued=[pixel(1,1),pixel(5,1)];
    g.frontFace(g.CCW);g.stencilMask(255);g.stencilFunc(g.ALWAYS,0,255);g.clearStencil(0);g.clearColor(0,0,0,0);g.clear(g.COLOR_BUFFER_BIT|g.STENCIL_BUFFER_BIT);
    // Clear uses only front write mask, even while separate state differs.
    g.stencilMaskSeparate(g.FRONT,15);g.stencilMaskSeparate(g.BACK,240);g.clearStencil(255);g.clear(g.STENCIL_BUFFER_BIT);g.stencilMask(255);
    g.stencilFunc(g.EQUAL,15,255);draw(full,[1,1,1,1]);const clearMask=[pixel(1,1),pixel(7,7)];
    // The original front stencil-fail and back depth-fail paths write different regions.
    g.clearStencil(0);g.clearColor(0,0,0,0);g.clearDepth(0);g.clear(g.COLOR_BUFFER_BIT|g.DEPTH_BUFFER_BIT|g.STENCIL_BUFFER_BIT);
    g.enable(g.DEPTH_TEST);g.depthFunc(g.LESS);g.stencilFuncSeparate(g.FRONT,g.NEVER,7,255);g.stencilFuncSeparate(g.BACK,g.ALWAYS,7,255);
    g.stencilOpSeparate(g.FRONT,g.REPLACE,g.KEEP,g.KEEP);g.stencilOpSeparate(g.BACK,g.KEEP,g.INVERT,g.KEEP);
    draw(frontTri,[1,1,1,1]);draw(backTri,[1,1,1,1]);const neither=[pixel(1,1),pixel(5,1)];
    g.disable(g.DEPTH_TEST);g.stencilOp(g.KEEP,g.KEEP,g.KEEP);g.stencilFunc(g.EQUAL,7,255);draw(full,[1,0,0,1]);g.stencilFunc(g.EQUAL,255,255);draw(full,[0,1,0,1]);
    const actual=[pixel(1,1),pixel(5,1)];
    return [retained,continued,clearMask,neither,actual,g.getError()];
  })()`),[[true,true,true,true,[255,0,255,255],[0,0,255,255]],[[255,255,0,255],[0,0,255,255]],[[255,255,255,255],[255,255,255,255]],[[0,0,0,0],[0,0,0,0]],[[255,0,0,255],[0,255,0,255]],0]);
 }finally{e.dispose()}
});

test('attached shader query exposes actual retained shader identities including pending destruction',async()=>{
 const e=await createEngine({pool:false,experimentalSoftwareWebGL2:true});
 try{
  e.eval(setup);
  assert.deepEqual(e.eval(`(()=>{
    globalThis.resource=buildContext('webgl',false,false);const {g,p,v,f,draw,pixel}=resource;
    const queried=g.getAttachedShaders(p);queried.pop();const fresh=g.getAttachedShaders(p);
    g.deleteShader(v);g.deleteShader(f);g.deleteProgram(p);draw(full,[0,1,0,1]);
    const attached=g.getAttachedShaders(p);
    return [fresh.length,fresh[0]===v,fresh[1]===f,queried!==fresh,g.getShaderParameter(v,g.DELETE_STATUS),g.getShaderParameter(f,g.DELETE_STATUS),g.getProgramParameter(p,g.DELETE_STATUS),g.getProgramParameter(p,g.ATTACHED_SHADERS),attached[0]===v,attached[1]===f,pixel(2,2),g.getError()];
  })()`),[2,true,true,true,true,true,true,2,true,true,[0,255,0,255],0]);
  const snap=e.snapshotFull();e.dispose();
  assert.deepEqual(cold(snap,`(()=>{
    const {g,p,v,f,draw,pixel}=resource;
    const before=[g.getAttachedShaders(p)[0]===v,g.getAttachedShaders(p)[1]===f,g.getProgramParameter(p,g.DELETE_STATUS)];
    g.detachShader(p,v);const after=g.getAttachedShaders(p);draw(full,[1,0,0,1]);const frame=pixel(2,2);g.useProgram(null);
    g.deleteShader(v);g.deleteShader(f);g.deleteProgram(p);const error=g.getError();
    const missing=g.getAttachedShaders(p),err=g.getError();
    return [before,after.length,after[0]===f,frame,error,missing,err];
  })()`),[[true,true,true],1,true,[255,0,0,255],0,null,1282]);
 }finally{e.dispose()}
});
