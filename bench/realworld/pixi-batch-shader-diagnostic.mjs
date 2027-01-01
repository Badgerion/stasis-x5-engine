// Generate exact GLSL batch source from the actual captured Pixi 8.11 pure
// shader generator and bits. No Pixi renderer or WebGL2 capability is mocked.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createEngine} from '../../src/index.js';
const path=process.argv[2];if(!path)throw Error('provide path to actual captured Pixi bundle');
const source=readFileSync(path,'utf8');if(source.length>2*1024*1024)throw Error('unexpected source size');
const hash=createHash('sha256').update(source).digest('hex');assert.equal(hash,'fecf0509a49c5954fff214a4ca2623f28b67ee7f8234daa34953f8491b0ad2d8','unreviewed shader generator capture');
function slice(start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a&&b-a<10000);return source.slice(a,b);}
// Exact upstream pure generator code, not a handwritten approximation of
// its output. Dr's constructor boundary is used solely to return the
// generated shader strings before WebGL program creation; no GL call occurs.
const generator=[slice('function qs(t,e,r)','const ln={'), 'const '+slice(',un={name:', ';function cn').slice(1)+';',slice('function dn({bits:t,name:e})','const pn='),'const '+slice(',fn={name:',',mn={}').slice(1)+';',slice('const yn={};function vn(t)','const Tn='),'const '+slice(',Sn={name:',',wn={}').slice(1)+';'].join('\n');
const e=await createEngine({pool:false}),dir=mkdtempSync(join(tmpdir(),'pixi-batch-'));
try{
 const generated=e.eval(`(()=>{const Gt=(message)=>{throw Error(message)};class Dr{constructor(config){this.vertex=config.vertex;this.fragment=config.fragment;}}${generator}\nreturn dn({name:'batch',bits:[fn,bn(3),Sn]});})()`);
 assert.ok(generated.vertex.includes('uProjectionMatrix')&&generated.fragment.includes('uTextures[3]')&&generated.fragment.includes('uTextures[2]')&&generated.fragment.includes('else'));
 e.eval(readFileSync(new URL('../../assets/software-shader-stage.js',import.meta.url),'utf8'));
 e.eval(`globalThis.stage=__stasisCreateSoftwareShaderStage(12,8);globalThis.program=stage.compile(${JSON.stringify(generated.vertex)},${JSON.stringify(generated.fragment)});
 globalThis.textures=[[255,0,0,255],[0,255,0,255],[0,0,255,255]].map(color=>stage.uploadRGBA(1,1,new Uint8Array(color)));
 globalThis.draw=()=>{const p=[],uv=[],colors=[],ids=[];for(let j=0;j<3;j++){let x=-1+j*2/3; p.push(x,-1,x+2/3,-1,x,1);uv.push(0,0,1,0,0,1);for(let k=0;k<3;k++){colors.push(1,1,1,1);ids.push(1,j);}}stage.drawTriangles(program,{aPosition:new Float32Array(p),aUV:new Float32Array(uv),aColor:new Float32Array(colors),aTextureIdAndRound:new Float32Array(ids)},{uProjectionMatrix:[1,0,0,0,1,0,0,0,1],uWorldTransformMatrix:[1,0,0,0,1,0,0,0,1],uWorldColorAlpha:[1,1,1,1],uResolution:[12,8]},{uTextures:textures});};
 globalThis.pixel=(x,y)=>Array.from(stage.readRGBA().slice((y*12+x)*4,(y*12+x)*4+4));draw();`);
 const before=e.eval('[pixel(1,1),pixel(5,1),pixel(9,1),pixel(11,7)]');assert.deepEqual(before,[[255,0,0,255],[0,255,0,255],[0,0,255,255],[0,0,0,0]]);
 const snap=e.snapshotFull(),file=join(dir,'tab.bin');writeFileSync(file,snap);
 const child=`import fs from 'node:fs';import assert from 'node:assert/strict';import {restoreEngine} from ${JSON.stringify(new URL('../../src/index.js',import.meta.url).href)};const e=await restoreEngine(fs.readFileSync(${JSON.stringify(file)}),{pool:false});const before=e.eval('[pixel(1,1),pixel(5,1),pixel(9,1),pixel(11,7)]');assert.deepEqual(before,${JSON.stringify(before)});e.eval('stage.updateRGBA(textures[1],new Uint8Array([255,255,0,255]));draw();');const after=e.eval('[pixel(1,1),pixel(5,1),pixel(9,1),pixel(11,7)]');assert.deepEqual(after,[[255,0,0,255],[255,255,0,255],[0,0,255,255],[0,0,0,0]]);assert.equal(e.eval("document.createElement('canvas').getContext('webgl2')===null"),true);console.log(JSON.stringify({before,after,pid:process.pid}));e.dispose();`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',child],{encoding:'utf8',timeout:60000});assert.equal(r.status,0,r.stderr);
 console.log(JSON.stringify({result:'EXACT_CAPTURED_PIXI_GENERATED_BATCH_STAGE_COLD_PASS',bundleSha256:hash,vertexBytes:generated.vertex.length,fragmentBytes:generated.fragment.length,textureCount:3,snapshotBytes:snap.length,initialPid:process.pid,restored:JSON.parse(r.stdout)}));
}finally{e.dispose();rmSync(dir,{recursive:true,force:true});}
