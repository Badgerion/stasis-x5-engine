// Exact captured Pixi particle shader, isolated from application renderer.
// Original synthetic vertices, uniforms and texture exercise its real source.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createEngine} from '../../src/index.js';
const path=process.argv[2];if(!path)throw Error('provide path to actual captured Pixi bundle');
const source=readFileSync(path,'utf8');if(source.length>2*1024*1024)throw Error('unexpected source size');
const match=/class oc extends Jr\{constructor\(\)\{super\(\{glProgram:Dr\.from\(\{vertex:("(?:\\.|[^"\\])*"),fragment:("(?:\\.|[^"\\])*")\}\)/.exec(source);assert.ok(match,'actual captured particle shader not found');
const vertex=JSON.parse(match[1]),fragment=JSON.parse(match[2]);assert.ok(vertex.includes('roundPixels')&&fragment.includes('texture2D'));
const e=await createEngine({pool:false}),dir=mkdtempSync(join(tmpdir(),'pixi-particle-'));
try{
 e.eval(readFileSync(new URL('../../assets/software-shader-stage.js',import.meta.url),'utf8'));
 e.eval(`globalThis.stage=__stasisCreateSoftwareShaderStage(8,8);globalThis.program=stage.compile(${JSON.stringify(vertex)},${JSON.stringify(fragment)});globalThis.texture=stage.uploadRGBA(1,1,new Uint8Array([200,100,50,255]));
 globalThis.draw=(rotation,position,color,translation,tint,round)=>stage.drawTriangles(program,{aVertex:new Float32Array([-.5,-.5,.5,-.5,-.5,.5]),aUV:new Float32Array([0,0,1,0,0,1]),aColor:new Float32Array([...color,...color,...color]),aPosition:new Float32Array([...position,...position,...position]),aRotation:new Float32Array([rotation,rotation,rotation])},{uTranslationMatrix:[1,0,0,0,1,0,...translation,1],uRound:round,uResolution:[8,8],uColor:tint},{uTexture:texture});
 globalThis.pixel=(x,y)=>Array.from(stage.readRGBA().slice((y*8+x)*4,(y*8+x)*4+4));draw(Math.PI/2,[.1,.1],[.8,.5,1,.5],[.1,0],[1,.5,1,.5],1);`);
 const before=e.eval('[pixel(5,3),pixel(1,3),pixel(7,7)]');assert.deepEqual(before,[[80,13,25,64],[0,0,0,0],[0,0,0,0]]);
 const snapshot=e.snapshotFull(),file=join(dir,'tab.bin');writeFileSync(file,snapshot);
 const child=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../../src/index.js',import.meta.url).href)};const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false});const before=e.eval('[pixel(5,3),pixel(1,3),pixel(7,7)]');assert.deepEqual(before,${JSON.stringify(before)});e.eval('stage.updateRGBA(texture,new Uint8Array([40,200,100,255]));draw(0,[0,0],[1,1,1,1],[-.5,0],[1,1,.5,1],0);');const after=e.eval('[pixel(5,3),pixel(1,3),pixel(7,7)]');assert.deepEqual(after,[[80,13,25,64],[40,200,50,255],[0,0,0,0]]);assert.equal(e.eval("document.createElement('canvas').getContext('webgl2')===null"),true);console.log(JSON.stringify({before,after,pid:process.pid}));e.dispose();`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',child],{encoding:'utf8',timeout:60000});assert.equal(r.status,0,r.stderr);
 console.log(JSON.stringify({result:'EXACT_CAPTURED_PIXI_PARTICLE_STAGE_COLD_PASS',bundleSha256:createHash('sha256').update(source).digest('hex'),vertexBytes:vertex.length,fragmentBytes:fragment.length,snapshotBytes:snapshot.length,initialPid:process.pid,restored:JSON.parse(r.stdout)}));
}finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
