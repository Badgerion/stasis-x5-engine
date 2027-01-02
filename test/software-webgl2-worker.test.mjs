import test from 'node:test';import assert from 'node:assert/strict';import {createEngine,restoreEngine} from '../src/index.js';import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {spawnSync} from 'node:child_process';
test('host-selected experimental WebGL2 worker owns transferred real pixels and cold continuation',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'stasis-webgl2-worker-')),e=await createEngine({pool:false,clock:()=>0,experimentalSoftwareWebGL2:true});
 try{
  assert.equal(e.eval("typeof WebGL2RenderingContext==='function'&&typeof __stasisDedicatedGraphicsBootstrap==='undefined'"),true);
  const base='https://gl.example/app';e.runScripts([],base);e.registerModules({'https://gl.example/render.js':`let canvas,g,p,b;
   onmessage=ev=>{if(ev.data.kind==='init'){canvas=ev.data.canvas;g=canvas.getContext('webgl2',{antialias:false});
   const v=g.createShader(g.VERTEX_SHADER),f=g.createShader(g.FRAGMENT_SHADER);g.shaderSource(v,'in vec2 p;void main(){gl_Position=vec4(p,0.0,1.0);}');g.shaderSource(f,'precision mediump float;uniform vec4 color;out vec4 o;void main(){o=color;}');g.compileShader(v);g.compileShader(f);p=g.createProgram();g.attachShader(p,v);g.attachShader(p,f);g.linkProgram(p);g.useProgram(p);b=g.createBuffer();g.bindBuffer(g.ARRAY_BUFFER,b);const l=g.getAttribLocation(p,'p');g.enableVertexAttribArray(l);g.vertexAttribPointer(l,2,g.FLOAT,false,0,0);g.bufferData(g.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1]),g.STATIC_DRAW);g.uniform4f(g.getUniformLocation(p,'color'),1,0,0,1);g.drawArrays(g.TRIANGLES,0,3);postMessage({stage:'first',identity:g===canvas.getContext('webgl2'),brand:g instanceof WebGL2RenderingContext,error:g.getError()});}
   else{g.bufferData(g.ARRAY_BUFFER,new Float32Array([1,1,-1,1,1,-1]),g.STATIC_DRAW);g.uniform4f(g.getUniformLocation(p,'color'),0,0,1,1);g.drawArrays(g.TRIANGLES,0,3);postMessage({stage:'second',identity:g===canvas.getContext('webgl2'),error:g.getError()});}};`},base);
  e.eval(`globalThis.html=document.createElement('canvas');html.width=8;html.height=8;document.body.append(html);globalThis.off=html.transferControlToOffscreen();globalThis.w=new Worker('render.js');globalThis.messages=[];w.onmessage=e=>messages.push(e.data);globalThis.copy=document.createElement('canvas');copy.width=8;copy.height=8;globalThis.cx=copy.getContext('2d');globalThis.pixel=(x,y)=>{cx.clearRect(0,0,8,8);cx.drawImage(html,0,0);return [...cx.getImageData(x,y,1,1).data]};w.postMessage({kind:'init',canvas:off},[off]);`);
  assert.equal(e.eval('off.width'),0);
  for(let i=0;i<20;i++)e.tick();assert.deepEqual(e.eval('messages[0]'),{stage:'first',identity:true,brand:true,error:0});assert.deepEqual(e.eval('[pixel(1,6),pixel(6,1)]'),[[255,0,0,255],[0,0,0,0]]);
  const file=join(dir,'tab.bin');writeFileSync(file,e.snapshotFull());
  await assert.rejects(restoreEngine(e.snapshotFull(),{pool:false}),/fingerprint|guest/i);
  const child=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false,clock:()=>0,experimentalSoftwareWebGL2:true});assert.deepEqual(e.eval('[pixel(1,6),pixel(6,1)]'),[[255,0,0,255],[0,0,0,0]]);e.eval("w.postMessage({kind:'next'})");for(let i=0;i<20;i++)e.tick();assert.deepEqual(e.eval('messages.at(-1)'),{stage:'second',identity:true,error:0});assert.deepEqual(e.eval('[pixel(1,6),pixel(6,1)]'),[[255,0,0,255],[0,0,255,255]]);e.dispose();`;
  const r=spawnSync(process.execPath,['--input-type=module','-e',child],{encoding:'utf8',timeout:60000});assert.equal(r.status,0,r.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});

test('actual transferred ImageBitmap becomes a real worker WebGL2 texture, not metadata',async()=>{
 const e=await createEngine({pool:false,clock:()=>0,experimentalSoftwareWebGL2:true});
 try{
  const base='https://gl.example/app';e.runScripts([],base);e.registerModules({'https://gl.example/bitmap.js':`onmessage=ev=>{const {canvas,bitmap}=ev.data,g=canvas.getContext('webgl2',{antialias:false});const v=g.createShader(g.VERTEX_SHADER),f=g.createShader(g.FRAGMENT_SHADER);g.shaderSource(v,'in vec2 p;void main(){gl_Position=vec4(p,0.0,1.0);}');g.shaderSource(f,'precision mediump float;uniform sampler2D tex;out vec4 o;void main(){o=texture(tex,vec2(0.25,0.25));}');g.compileShader(v);g.compileShader(f);const p=g.createProgram();g.attachShader(p,v);g.attachShader(p,f);g.linkProgram(p);g.useProgram(p);const t=g.createTexture();g.bindTexture(g.TEXTURE_2D,t);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MIN_FILTER,g.NEAREST);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MAG_FILTER,g.NEAREST);g.texImage2D(g.TEXTURE_2D,0,g.RGBA8,2,2,0,g.RGBA,g.UNSIGNED_BYTE,bitmap);g.texSubImage2D(g.TEXTURE_2D,0,0,0,1,1,g.RGBA,g.UNSIGNED_BYTE,bitmap);g.texImage2D(g.TEXTURE_2D,0,g.RGBA8,3,3,0,g.RGBA,g.UNSIGNED_BYTE,bitmap);const bad=g.getError();bitmap.close();const b=g.createBuffer();g.bindBuffer(g.ARRAY_BUFFER,b);g.bufferData(g.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),g.STATIC_DRAW);const l=g.getAttribLocation(p,'p');g.enableVertexAttribArray(l);g.vertexAttribPointer(l,2,g.FLOAT,false,0,0);g.drawArrays(g.TRIANGLES,0,3);const pixel=new Uint8Array(4);g.readPixels(1,1,1,1,g.RGBA,g.UNSIGNED_BYTE,pixel);postMessage({pixel:[...pixel],error:g.getError(),bitmapClosed:bitmap.width===0,bad});};`},base);
  e.eval(`globalThis.html=document.createElement('canvas');html.width=4;html.height=4;globalThis.off=html.transferControlToOffscreen();globalThis.w=new Worker('bitmap.js');globalThis.result=null;w.onmessage=e=>result=e.data;globalThis.bitmap=null;createImageBitmap(new ImageData(new Uint8ClampedArray([255,0,0,255,0,255,0,255,0,0,255,255,255,255,0,255]),2,2)).then(x=>{bitmap=x;w.postMessage({canvas:off,bitmap:x},[off,x]);});globalThis.copy=document.createElement('canvas');copy.width=4;copy.height=4;globalThis.cx=copy.getContext('2d');`);
  for(let i=0;i<24;i++)e.tick();assert.deepEqual(e.eval('result'),{pixel:[255,0,0,255],error:0,bitmapClosed:true,bad:1282});assert.deepEqual(e.eval('cx.drawImage(html,0,0);[...cx.getImageData(1,1,1,1).data]'),[255,0,0,255]);assert.equal(e.eval('bitmap.width'),0);
 }finally{e.dispose();}
});

test('graphics extension is engine-only, ordinary worker byte cap unchanged and no frame authority expansion',async()=>{
 for(const graphics of [false,true]){
  const e=await createEngine({pool:false,clock:()=>0,experimentalSoftwareWebGL2:graphics});
  try{
   const base='https://gl.example/app';e.runScripts([],base);
   assert.equal(e.eval("typeof __stasisNativeInstallGraphicsSource"),'undefined');
   assert.throws(()=>e.eval("__stasisNativeWorkerCreate('https://gl.example/oversized.js','',' '.repeat(256*1024+1),false)"),/worker source exceeds limits/);
   const workerSource="postMessage([typeof WebGL2RenderingContext,typeof __stasisNativeInstallGraphicsSource,typeof __stasisNativeWebGLSampleColor]);";
   e.registerModules({'https://gl.example/scope.js':workerSource},base);
   e.eval("globalThis.result=null;globalThis.w=new Worker('scope.js');w.onmessage=e=>result=e.data;const f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts');f.srcdoc='<p>scope</p>';document.body.append(f)");
   for(let i=0;i<10;i++)e.tick();
   assert.deepEqual(e.eval('result'),[graphics?'function':'undefined','undefined','undefined']);
   const id=e.eval('__stasisFrameIds()[0].id');
   e.evalFrame(id,`globalThis.result=null;const b=URL.createObjectURL(new Blob([${JSON.stringify(workerSource)}]));globalThis.w=new Worker(b);w.onmessage=e=>result=e.data;`);
   for(let i=0;i<10;i++)e.tick();
   assert.deepEqual(e.evalFrame(id,'result'),['undefined','undefined','undefined']);
  }finally{e.dispose();}
 }
});
