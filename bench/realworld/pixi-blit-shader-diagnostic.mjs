// Diagnose the actual captured Pixi 8.11 back-buffer blit source without
// loading it as an app, modifying source, or registering browser WebGL2.
// Input is the already captured, locally accessible public Pixi bundle.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createEngine} from '../../src/index.js';
const path=process.argv[2];if(!path)throw Error('provide path to actual captured Pixi bundle');
const source=readFileSync(path,'utf8');
if(source.length>2*1024*1024)throw Error('unexpected source size');
const match=/vertex:("(?:\\.|[^"\\])*"),fragment:("(?:\\.|[^"\\])*"),name:"big-triangle"/.exec(source);assert.ok(match,'actual named back-buffer shader not captured');
const vertex=JSON.parse(match[1]),fragment=JSON.parse(match[2]);
const geometry=/\bhh=new Xs\(\{attributes:\{aPosition:(\[[\d,\-]+\])\}\}\)/.exec(source);assert.ok(geometry,'actual full-screen triangle not captured');
const positions=JSON.parse(geometry[1]);
const e=await createEngine({pool:false}),dir=mkdtempSync(join(tmpdir(),'pixi-blit-'));
try{
 e.eval(readFileSync(new URL('../../assets/software-shader-stage.js',import.meta.url),'utf8'));
 e.eval(`globalThis.stage=__stasisCreateSoftwareShaderStage(8,8);globalThis.program=stage.compile(${JSON.stringify(vertex)},${JSON.stringify(fragment)});globalThis.positions=new Float32Array(${JSON.stringify(positions)});globalThis.texture=stage.uploadRGBA(2,2,new Uint8Array([255,0,0,255,0,255,0,255,0,0,255,255,255,255,0,255]));stage.drawTriangles(program,{aPosition:positions},{},{uTexture:texture});globalThis.pixel=(x,y)=>Array.from(stage.readRGBA().slice((y*8+x)*4,(y*8+x)*4+4));`);
 const before=e.eval('[pixel(1,1),pixel(6,1),pixel(1,6),pixel(6,6)]');assert.deepEqual(before,[[0,0,255,255],[255,255,0,255],[255,0,0,255],[0,255,0,255]]);
 const snapshot=e.snapshotFull(),file=join(dir,'tab.bin');writeFileSync(file,snapshot);
 const child=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../../src/index.js',import.meta.url).href)};const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false});const before=e.eval('[pixel(1,1),pixel(6,1),pixel(1,6),pixel(6,6)]');assert.deepEqual(before,${JSON.stringify(before)});e.eval('stage.updateRGBA(texture,new Uint8Array([0,255,255,255,255,0,255,255,255,255,255,255,0,0,0,255]));stage.drawTriangles(program,{aPosition:positions},{},{uTexture:texture});');const after=e.eval('[pixel(1,1),pixel(6,1),pixel(1,6),pixel(6,6)]');assert.deepEqual(after,[[255,255,255,255],[0,0,0,255],[0,255,255,255],[255,0,255,255]]);assert.equal(e.eval("document.createElement('canvas').getContext('webgl2')===null"),true);console.log(JSON.stringify({before,after,pid:process.pid}));e.dispose();`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',child],{encoding:'utf8',timeout:60000});assert.equal(r.status,0,r.stderr);
 console.log(JSON.stringify({result:'EXACT_CAPTURED_PIXI_BLIT_STAGE_COLD_PASS',bundleSha256:createHash('sha256').update(source).digest('hex'),vertexBytes:vertex.length,fragmentBytes:fragment.length,positions,snapshotBytes:snapshot.length,initialPid:process.pid,restored:JSON.parse(r.stdout)}));
}finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
