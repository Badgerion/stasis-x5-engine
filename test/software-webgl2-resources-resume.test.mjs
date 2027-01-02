import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createEngine} from '../src/index.js';

function nativeOracle(kind){
 const r=spawnSync('python3',[new URL('native-gles-oracle.py',import.meta.url).pathname,kind],{encoding:'utf8',timeout:30000});
 if(r.status!==0&&process.env.STASIS_REQUIRE_GLES_ORACLE!=='1'&&(r.status===77||r.error?.code==='ENOENT'||/OSError: lib(?:EGL|GLESv2).*cannot open shared object/.test(r.stderr||'')))return null;
 assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout)[kind];
}
function cold(snapshot,code) {
 const cmd=`import fs from 'node:fs';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
 const e=await restoreEngine(fs.readFileSync(0),{pool:false,experimentalSoftwareWebGL2:true});try{console.log(JSON.stringify(e.eval(${JSON.stringify(code)})))}finally{e.dispose()}`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',cmd],{input:snapshot,encoding:'utf8',timeout:60000,maxBuffer:1024*1024});
 assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
const block='layout(std140) uniform Params { vec3 rgb; float alpha; vec2 shift; mat3 transform; } params;';
const uboV='#version 300 es\nin vec2 p;'+block+'void main(){vec3 q=params.transform*vec3(p,1.0);gl_Position=vec4(q.xy+params.shift,0.0,1.0);}';
const uboF='#version 300 es\nprecision highp float;'+block+'out vec4 o;void main(){o=vec4(params.rgb,params.alpha);}';
const common=`
globalThis.canvas=document.createElement('canvas');canvas.width=8;canvas.height=8;globalThis.g=canvas.getContext('webgl2',{depth:false,antialias:false,premultipliedAlpha:false});
globalThis.program=(vs,fs)=>{const v=g.createShader(g.VERTEX_SHADER),f=g.createShader(g.FRAGMENT_SHADER);g.shaderSource(v,vs);g.shaderSource(f,fs);g.compileShader(v);g.compileShader(f);if(!g.getShaderParameter(v,g.COMPILE_STATUS)||!g.getShaderParameter(f,g.COMPILE_STATUS))throw Error(g.getShaderInfoLog(v)+' '+g.getShaderInfoLog(f));const p=g.createProgram();g.attachShader(p,v);g.attachShader(p,f);g.linkProgram(p);if(!g.getProgramParameter(p,g.LINK_STATUS))throw Error(g.getProgramInfoLog(p));g.useProgram(p);return p;};
globalThis.attribute=(p,name,values,size,kind=g.FLOAT,integer=false)=>{const b=g.createBuffer();g.bindBuffer(g.ARRAY_BUFFER,b);g.bufferData(g.ARRAY_BUFFER,values,g.STATIC_DRAW);const l=g.getAttribLocation(p,name);g.enableVertexAttribArray(l);if(integer)g.vertexAttribIPointer(l,size,kind,0,0);else g.vertexAttribPointer(l,size,kind,false,0,0);return b;};
globalThis.pixel=(x=2,y=2)=>{const b=new Uint8Array(4);g.readPixels(x,y,1,1,g.RGBA,g.UNSIGNED_BYTE,b);return [...b]};globalThis.full=new Float32Array([-1,-1,3,-1,-1,3]);globalThis.draw=()=>g.drawArrays(g.TRIANGLES,0,3);
`;
test('actual std140 bytes and ranged buffer binding feed linked vertex/fragment uniform blocks across cold restore',async()=>{
 const oracle=nativeOracle('ubo');
 const expected={name:'Params',size:80,binding:3,count:4,alignment:16,before:[51,102,153,204],after:[255,0,0,102]};
 if(oracle)assert.deepEqual(oracle,expected);
 const e=await createEngine({pool:false,experimentalSoftwareWebGL2:true});
 try{
  e.eval(common);
  const first=e.eval(`(()=>{
    globalThis.p=program(${JSON.stringify(uboV)},${JSON.stringify(uboF)});attribute(p,'p',full,2);
    globalThis.blockIndex=g.getUniformBlockIndex(p,'Params');const name=g.getActiveUniformBlockName(p,blockIndex),size=g.getActiveUniformBlockParameter(p,blockIndex,g.UNIFORM_BLOCK_DATA_SIZE);
    const count=g.getActiveUniformBlockParameter(p,blockIndex,g.UNIFORM_BLOCK_ACTIVE_UNIFORMS),alignment=g.getParameter(g.UNIFORM_BUFFER_OFFSET_ALIGNMENT);
    globalThis.offset=32;const raw=new ArrayBuffer(offset+size),v=new DataView(raw);[.2,.4,.6,.8].forEach((x,i)=>v.setFloat32(offset+i*4,x,true));
    for(let i=0;i<3;i++)v.setFloat32(offset+32+16*i+4*i,1,true);
    globalThis.ubo=g.createBuffer();g.bindBuffer(g.UNIFORM_BUFFER,ubo);g.bufferData(g.UNIFORM_BUFFER,new Uint8Array(raw),g.DYNAMIC_DRAW);
    g.bindBufferRange(g.UNIFORM_BUFFER,3,ubo,offset,size);g.uniformBlockBinding(p,blockIndex,3);draw();
    const before=pixel(),binding=g.getActiveUniformBlockParameter(p,blockIndex,g.UNIFORM_BLOCK_BINDING);
    return {name,size,binding,count,alignment,before,blocks:g.getProgramParameter(p,g.ACTIVE_UNIFORM_BLOCKS),unknown:g.getUniformBlockIndex(p,'absent'),location:g.getUniformLocation(p,'Params.rgb'),indexed:g.getIndexedParameter(g.UNIFORM_BUFFER_BINDING,3)===ubo,error:g.getError()};
  })()`);
  assert.deepEqual(first,{name:'Params',size:80,binding:3,count:4,alignment:16,before:[51,102,153,204],blocks:1,unknown:4294967295,location:null,indexed:true,error:0});
  const snap=e.snapshotFull();e.dispose();
  assert.deepEqual(cold(snap,`(()=>{
    const retained=[canvas.getContext('webgl2')===g,g.getIndexedParameter(g.UNIFORM_BUFFER_BINDING,3)===ubo,g.getIndexedParameter(g.UNIFORM_BUFFER_START,3),g.getIndexedParameter(g.UNIFORM_BUFFER_SIZE,3),pixel()];
    // Invalid range is atomic and does not replace the old binding.
    g.bindBufferRange(g.UNIFORM_BUFFER,3,ubo,1,80);const invalid=g.getError();
    g.bufferSubData(g.UNIFORM_BUFFER,offset,new Float32Array([1,0,0,.4]));draw();const after=pixel(),error=g.getError();
    g.bindBufferRange(g.UNIFORM_BUFFER,3,ubo,offset,16);draw();const short=g.getError(),untouched=pixel();
    g.bindBufferBase(g.UNIFORM_BUFFER,3,null);draw();const absent=g.getError();
    return [retained,invalid,after,error,short,untouched,absent];
  })()`),[[true,true,32,80,[51,102,153,204]],1281,[255,0,0,102],0,1282,[255,0,0,102],1282]);
  if(oracle)assert.deepEqual([first.before,expected.after],[oracle.before,oracle.after]);
 }finally{e.dispose()}
});

const mipV='#version 300 es\nin vec2 p;out vec2 uv;void main(){gl_Position=vec4(p,0.0,1.0);uv=(p+1.0)*2.0;}';
const mipF='#version 300 es\nprecision highp float;uniform sampler2D tex;uniform float lod;out vec4 o;void main(){o=textureLod(tex,vec2(.25,.25),lod);}';
const implicitF='#version 300 es\nprecision highp float;in vec2 uv;uniform sampler2D tex;out vec4 o;void main(){o=texture(tex,uv);}';
test('real RGBA8 mip levels generated, selected and interpolated in shader sampling and retained cold',async()=>{
 const expected={explicit:[[240,0,0,255],[180,60,60,255],[120,120,120,255]],updated:[0,80,160,255],immutable:[20,40,60,255],implicit:[100,100,0,255]};
 const oracle=nativeOracle('mip');if(oracle)assert.deepEqual(oracle,expected);
 const e=await createEngine({pool:false,experimentalSoftwareWebGL2:true});
 try{
  e.eval(common);
  const first=e.eval(`(()=>{
    globalThis.p=program(${JSON.stringify(mipV)},${JSON.stringify(mipF)});attribute(p,'p',full,2);globalThis.lod=g.getUniformLocation(p,'lod');
    globalThis.params=(min=g.NEAREST_MIPMAP_LINEAR)=>{g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MIN_FILTER,min);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MAG_FILTER,g.NEAREST);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_S,g.REPEAT);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_T,g.REPEAT)};
    globalThis.bind=tex=>g.bindTexture(g.TEXTURE_2D,tex);
    globalThis.t=g.createTexture();bind(t);params();
    const colors=[[240,0,0,255],[0,240,0,255],[0,0,240,255],[240,240,240,255]],raw=new Uint8Array(64);
    for(let y=0;y<4;y++)for(let x=0;x<4;x++)raw.set(colors[(y>>1)*2+(x>>1)],(y*4+x)*4);
    g.texImage2D(g.TEXTURE_2D,0,g.RGBA,4,4,0,g.RGBA,g.UNSIGNED_BYTE,raw);g.generateMipmap(g.TEXTURE_2D);
    const explicit=[];for(const value of [1,1.5,2]){g.uniform1f(lod,value);draw();explicit.push(pixel());}
    return [explicit,g.getTexParameter(g.TEXTURE_2D,g.TEXTURE_MIN_FILTER)===g.NEAREST_MIPMAP_LINEAR,g.getError()];
  })()`);
  assert.deepEqual(first,[expected.explicit,true,0]);
  const snap=e.snapshotFull();e.dispose();
  const restored=cold(snap,`(()=>{
    const retained=[canvas.getContext('webgl2')===g,pixel(),g.getTexParameter(g.TEXTURE_2D,g.TEXTURE_MIN_FILTER)===g.NEAREST_MIPMAP_LINEAR];
    g.uniform1f(lod,1);draw();const oldLevel=pixel();
    const raw=new Uint8Array(64);for(let i=0;i<16;i++)raw.set([0,80,160,255],i*4);
    g.texSubImage2D(g.TEXTURE_2D,0,0,0,4,4,g.RGBA,g.UNSIGNED_BYTE,raw);g.generateMipmap(g.TEXTURE_2D);g.uniform1f(lod,2);draw();const updated=pixel();
    // Immutable allocation creates real independently addressable level bytes.
    const immutable=g.createTexture();bind(immutable);params();g.texStorage2D(g.TEXTURE_2D,3,g.RGBA8,4,4);
    const level=new Uint8Array(16);for(let i=0;i<4;i++)level.set([20,40,60,255],i*4);
    g.texSubImage2D(g.TEXTURE_2D,1,0,0,2,2,g.RGBA,g.UNSIGNED_BYTE,level);g.uniform1f(lod,1);draw();const immutablePixel=pixel();
    // Affine varying derivatives select a genuinely minified checkerboard level.
    const p2=program(${JSON.stringify(mipV)},${JSON.stringify(implicitF)});attribute(p2,'p',full,2);
    const t2=g.createTexture();bind(t2);params(g.NEAREST_MIPMAP_NEAREST);
    const checker=new Uint8Array(64);for(let y=0;y<4;y++)for(let x=0;x<4;x++)checker.set((x+y)%2?[200,0,0,255]:[0,200,0,255],(y*4+x)*4);
    g.texImage2D(g.TEXTURE_2D,0,g.RGBA,4,4,0,g.RGBA,g.UNSIGNED_BYTE,checker);g.generateMipmap(g.TEXTURE_2D);draw();const implicit=pixel();
    const error=g.getError();
    // WebGL 1 NPOT generation is invalid; WebGL2 NPOT still computes levels.
    const c=document.createElement('canvas'),old=c.getContext('webgl',{antialias:false});old.bindTexture(old.TEXTURE_2D,old.createTexture());old.texImage2D(old.TEXTURE_2D,0,old.RGBA,3,3,0,old.RGBA,old.UNSIGNED_BYTE,new Uint8Array(36));old.generateMipmap(old.TEXTURE_2D);const npot=old.getError();
    return [retained,oldLevel,updated,immutablePixel,implicit,error,npot];
  })()`);
  assert.deepEqual(restored,[[true,expected.explicit[2],true],expected.explicit[0],expected.updated,expected.immutable,expected.implicit,0,1282]);
 }finally{e.dispose()}
});

const integerV='#version 300 es\nlayout(location=0) in vec2 p;layout(location=4) in uvec2 ids;layout(location=5) in ivec2 signedData;uniform uint mask;flat out uint tag;flat out int signedTag;void main(){tag=(ids.x&mask)^ids.y;signedTag=signedData.x+signedData.y;gl_Position=vec4(p,0.0,1.0);}';
const integerF='#version 300 es\nprecision highp float;precision highp int;flat in uint tag;flat in int signedTag;out vec4 o;void main(){if(tag==0xe0d0c0b0u){if(signedTag== -16777214){o=vec4(0,1,0,1);}else{o=vec4(0,0,1,1);}}else{o=vec4(1,0,0,1);}}';
test('genuine integer VAO fetch, 32-bit bitwise arithmetic and flat provoking vertex survive cold restore',async()=>{
 const expected={before:[0,255,0,255],after:[255,0,0,255],unsignedLocation:4,signedLocation:5};
 const oracle=nativeOracle('integer');if(oracle)assert.deepEqual(oracle,expected);
 const e=await createEngine({pool:false,experimentalSoftwareWebGL2:true});
 try{
  e.eval(common);
  assert.deepEqual(e.eval(`(()=>{
    globalThis.p=program(${JSON.stringify(integerV)},${JSON.stringify(integerF)});attribute(p,'p',full,2);
    globalThis.sb=attribute(p,'signedData',new Int32Array([0,0,1,1,-16777217,3]),2,g.INT,true);
    globalThis.ub=attribute(p,'ids',new Uint32Array([0,0,1,1,0xffffffff,0x10203040]),2,g.UNSIGNED_INT,true);
    globalThis.mask=g.getUniformLocation(p,'mask');g.uniform1ui(mask,0xf0f0f0f0);draw();
    const vo=[];for(let i=0;i<g.getProgramParameter(p,g.ACTIVE_ATTRIBUTES);i++)vo.push(g.getActiveAttrib(p,i));
    return [pixel(),g.getAttribLocation(p,'ids'),g.getAttribLocation(p,'signedData'),vo.map(x=>[x.name,x.type]),g.getError()];
  })()`),[expected.before,4,5,[['p',35664],['ids',36294],['signedData',35667]],0]);
  const snap=e.snapshotFull();e.dispose();
  assert.deepEqual(cold(snap,`(()=>{
    const retained=[canvas.getContext('webgl2')===g,pixel()];
    // Float attribute conversion cannot stand in for integer input.
    g.bindBuffer(g.ARRAY_BUFFER,ub);g.vertexAttribPointer(4,2,g.UNSIGNED_INT,false,0,0);draw();const mismatch=g.getError(),unchanged=pixel();
    g.vertexAttribIPointer(4,2,g.UNSIGNED_INT,0,0);g.bufferSubData(g.ARRAY_BUFFER,0,new Uint32Array([0,0,1,1,0xffffffff,0x10203041]));draw();const after=pixel(),error=g.getError();
    return [retained,mismatch,unchanged,after,error];
  })()`),[[true,expected.before],1282,expected.before,expected.after,0]);
 }finally{e.dispose()}
});
