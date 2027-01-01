import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createEngine} from '../src/index.js';

const source=readFileSync(new URL('../assets/software-webgl.js',import.meta.url),'utf8');
test('bounded software graphics primitive compiles real strict shaders, paints triangles, and survives a fresh process',async()=>{
 const e=await createEngine({pool:false}),dir=mkdtempSync(join(tmpdir(),'stasis-raster-'));
 try{
  // Explicit application-independent experimental primitive; does not
  // claim browser WebGL availability or replace getContext() feature checks.
  e.eval(source);
  e.eval(`
    globalThis.gl=__stasisCreateSoftwareRasterContext(16,16);
    globalThis.program=(name,color)=>{
      const v=gl.createShader(gl.VERTEX_SHADER),f=gl.createShader(gl.FRAGMENT_SHADER);
      gl.shaderSource(v,'attribute vec4 '+name+'; void main() { /* direct clip-space input */ gl_Position = '+name+'; }');
      gl.shaderSource(f,'precision mediump float; void main(){gl_FragColor=vec4('+color.join(',')+');}');
      gl.compileShader(v);gl.compileShader(f);
      if(!gl.getShaderParameter(v,gl.COMPILE_STATUS)||!gl.getShaderParameter(f,gl.COMPILE_STATUS))throw Error('compiler refused supported shader');
      const p=gl.createProgram();gl.attachShader(p,v);gl.attachShader(p,f);gl.linkProgram(p);
      if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error('link failed');
      return p;
    };
    globalThis.p=program('position',[1,0,0,1]);gl.useProgram(p);
    globalThis.buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1]),gl.STATIC_DRAW);
    gl.enableVertexAttribArray(gl.getAttribLocation(p,'position'));
    gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES,0,3);
    globalThis.pixel=(x,y)=>{const out=new Uint8Array(4);gl.readPixels(x,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,out);return Array.from(out)};
  `);
  assert.deepEqual(e.eval('[pixel(1,1),pixel(14,14)]'),[[255,0,0,255],[0,0,0,0]]);
  assert.equal(e.eval(`(()=>{const f=gl.createShader(gl.FRAGMENT_SHADER);gl.shaderSource(f,'precision mediump float; void main(){gl_FragColor=texture2D(texture,uv);}');gl.compileShader(f);return gl.getShaderParameter(f,gl.COMPILE_STATUS)})()`),false);
  assert.equal(e.eval(`(()=>{const v=gl.createShader(gl.VERTEX_SHADER);gl.shaderSource(v,'attribute vec4 position; void main(){gl_Position=position+vec4(1,0,0,0);}');gl.compileShader(v);return gl.getShaderParameter(v,gl.COMPILE_STATUS)})()`),false);
  assert.throws(()=>e.eval("(()=>{const other=__stasisCreateSoftwareRasterContext(2,2);gl.bindBuffer(gl.ARRAY_BUFFER,other.createBuffer())})()"),/another context/);
  assert.throws(()=>e.eval("__stasisCreateSoftwareRasterContext(2049,1)"),/invalid graphics integer/);
  assert.throws(()=>e.eval("gl.drawArrays(gl.TRIANGLES,0,6)"),/vertex fetch outside buffer/);
  assert.deepEqual(e.eval('pixel(1,1)'),[255,0,0,255]);
  assert.throws(()=>e.eval("gl.bufferData(gl.ARRAY_BUFFER,new Uint8Array(4194305),gl.STATIC_DRAW)"),/buffer byte cap/);
  const file=join(dir,'tab.bin');writeFileSync(file,e.snapshotFull());
  const child=`
    import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../src/index.js',import.meta.url).href)};
    const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false});
    assert.deepEqual(e.eval('[pixel(1,1),pixel(14,14)]'),[[255,0,0,255],[0,0,0,0]]);
    e.eval(\`globalThis.second=program('other',[0,1,0.5,1]);gl.useProgram(second);gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([1,1,-1,1,1,-1]),gl.STATIC_DRAW);gl.drawArrays(gl.TRIANGLES,0,3)\`);
    assert.deepEqual(e.eval('[pixel(1,1),pixel(14,14)]'),[[255,0,0,255],[0,255,128,255]]);
    assert.equal(e.eval("document.createElement('canvas').getContext('webgl')===null"),true);
    e.dispose();
  `;
  const r=spawnSync(process.execPath,['--input-type=module','-e',child],{encoding:'utf8',timeout:60000});assert.equal(r.status,0,r.stderr);
 }finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
});
