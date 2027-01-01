// Optional, strict host raster-layer gate for genuine OSM app. No tile transport.
// Usage: node bench/realworld/osm-raster.mjs freeze|restore --synthetic-fixture
// or: STASIS_OSM_CAPTURE_MANIFEST=/path/to/approved.json node ... freeze|restore
// Manifest is trusted operator's exact approved tile URL -> local PNG file mapping.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,moduleResolverHostEntry,NetworkPolicy,createCapturedPngStore} from '../../src/index.js';
const mode=process.argv[2],synthetic=process.argv.includes('--synthetic-fixture'),selfRendered=process.argv.includes('--self-rendered-geography');
if(!['freeze','restore'].includes(mode))throw Error('Specify freeze or restore');
const manifestPath=process.env.STASIS_OSM_CAPTURE_MANIFEST;
if(!synthetic&&!manifestPath)throw Error('Approved local tile manifest required (no ambient tile transport)');
if(synthetic&&selfRendered)throw Error('Select only one fixture mode');
if(synthetic&&manifestPath)throw Error('Select only one capture source');
const captures=synthetic?{}:JSON.parse(fs.readFileSync(manifestPath,'utf8'));
const provenance=selfRendered?JSON.parse(fs.readFileSync(path.join(path.dirname(manifestPath),'provenance.json'),'utf8')):null;
if(selfRendered){assert.equal(provenance.scope,'locally rendered geographic land/water only; no provider tile responses');assert.match(provenance.sourceSha256,/^[0-9a-f]{64}$/);assert.match(provenance.license,/OpenStreetMap contributors/);}
const dir=path.resolve('realworld-results/osm'),m=JSON.parse(fs.readFileSync(path.join(dir,'input.json'),'utf8'));
const proofFile=path.join(dir,'host-raster-'+(synthetic?'synthetic':selfRendered?'self-rendered':'approved'));
const page=new URL(m.url),policy=new NetworkPolicy(page.href,'osm-host-raster');
const src=new Map(m.entries.filter(x=>x.src&&x.code).map(x=>[x.src,x.code]));
const hash=s=>createHash('sha256').update(s).digest('hex');
const store=createCapturedPngStore(),added=new Map();
function chunk(name,data) {
  const b=Buffer.concat([Buffer.from(name),data]),len=Buffer.alloc(4),crc=Buffer.alloc(4);
  let n=0xffffffff;for(const v of b){n^=v;for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);}
  len.writeUInt32BE(data.length);crc.writeUInt32BE((n^0xffffffff)>>>0);return Buffer.concat([len,b,crc]);
}
function originalFixture(url) {
  const h=Buffer.alloc(13);h.writeUInt32BE(256);h.writeUInt32BE(256,4);h[8]=8;h[9]=2;
  const rows=Buffer.alloc(769*256),seed=parseInt(hash(url).slice(0,2),16);
  for(let y=0;y<256;y++)for(let x=0;x<256;x++){const i=y*769+1+x*3;rows[i]=x;rows[i+1]=y;rows[i+2]=(x^y^seed);}
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',h),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}
function populate(url) {
  if(added.has(url))return false;
  if(!/^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/.test(url))throw Error('Unexpected tile URL: '+url);
  if(!synthetic&&!Object.hasOwn(captures,url))throw Error('Missing authorized local tile '+url);
  const bytes=synthetic?originalFixture(url):fs.readFileSync(path.resolve(path.dirname(manifestPath),captures[url]));
  const meta=store.add(url,bytes);
  assert.equal(meta.width,256);assert.equal(meta.height,256);
  // Reject the exact provider's denied artwork identified in the capture report.
  assert.notEqual(meta.hash,'ed65ab236c17a3d866bd5e097c7a79b433b8bba2d590c8e5d3ff1649437c7ff1');
  added.set(url,meta);return true;
}
const host={...store.host,...moduleResolverHostEntry(u=>{
  if(new URL(u).origin!==page.origin)return null;
  if(src.has(u))return src.get(u);
  const f=path.join(dir,hash(u));if(fs.existsSync(f))return fs.readFileSync(f,'utf8');
  // Same-origin public app JS only, never tile bytes. No fallback on restore.
  if(mode==='restore')return null;
  const p=spawnSync('curl',['--proto','=https','--max-time','12','--max-filesize','8388608','-fsS',u],{maxBuffer:8400000,timeout:15000});
  if(p.status!==0||!p.stdout.length)return null;fs.writeFileSync(f,p.stdout);return p.stdout.toString();
})};
const helper=process.env.STASIS_REALWORLD_NATIVE_LAYOUT_HELPER;
const layoutProvider=helper?((tree,viewport,extras)=>{
  const q=spawnSync(helper,[],{input:JSON.stringify([tree,viewport,extras]),maxBuffer:64*1024*1024,timeout:90000});
  if(q.status!==0)throw Error(String(q.error||q.stderr));return JSON.parse(q.stdout).v;
}):undefined;
const prior=mode==='restore'?JSON.parse(fs.readFileSync(proofFile+'.json','utf8')):null;
let now=prior?.now??Date.now();
if(prior)for(const meta of prior.sources){populate(meta.url);assert.deepEqual(added.get(meta.url),meta);}
const options={pool:false,host,layoutProvider,clock:()=>now};
const e=prior?await restoreEngine(fs.readFileSync(proofFile+'.bin'),options):await createEngine(options);
function state() {
  return e.eval(`(()=>{const map=document.querySelector('#map'),r=e=>{const x=e.getBoundingClientRect();return {x:x.x,y:x.y,width:x.width,height:x.height}};
  const zoom=Number(location.hash.match(/^#map=(\\d+)/)?.[1]),viewport=map&&r(map);
  const tiles=Array.from(map?.querySelectorAll('.leaflet-tile')||[]).map(t=>({url:t.src,...r(t),className:t.className,visibility:getComputedStyle(t).visibility,
    opacity:Number(getComputedStyle(t).opacity)*Number(getComputedStyle(t.parentElement).opacity),complete:t.complete,widthNatural:t.naturalWidth,heightNatural:t.naturalHeight}))
    .filter(t=>viewport&&t.url.includes('/'+zoom+'/')&&t.x<viewport.x+viewport.width&&t.y<viewport.y+viewport.height&&t.x+t.width>viewport.x&&t.y+t.height>viewport.y);
  return {hash:location.hash,zoom,viewport,tiles,attribution:map?.querySelector('.leaflet-control-attribution')?.textContent,
  mapIdentity:globalThis.__rasterMap===map,controlIdentity:globalThis.__rasterZoom===map?.querySelector('[aria-label="Zoom In"]')};})()`);
}
function draw(s) {
  assert.ok(s.attribution.includes('OpenStreetMap contributors'));assert.ok(s.tiles.length>=4);
  assert.ok(s.tiles.every(t=>t.complete&&t.widthNatural===256&&t.heightNatural===256&&t.className.includes('leaflet-tile-loaded')&&t.visibility==='visible'&&t.opacity>=.99));
  assert.ok(new Set(s.tiles.map(t=>added.get(t.url)?.hash)).size>1,'distinct viewport captures required');
  const result=store.paintLayer(s.viewport,s.tiles);
  assert.ok(result.paintedPixels/(result.width*result.height)>.98,'actual visible tile layer coverage');
  return {hash:hash(result.pixels),width:result.width,height:result.height,paintedPixels:result.paintedPixels};
}
function pump() {
  now+=40;e.tick();
  for(const r of e.drainNetwork(policy).requests||[])e.completeNetwork(policy,r.sequence,'denied');
}
function settle(expected) {
  for(let i=0;i<80;i++){
    pump();const s=state();
    if(s.zoom!==expected||!s.tiles.length)continue;
    let changed=false;for(const t of s.tiles)if(populate(t.url))changed=true;
    if(changed)e.eval('__stasisRefreshImageMetadata()');
    if(s.tiles.every(t=>t.complete&&t.visibility==='visible'&&t.opacity>=.99))return s;
  }
  throw Error('Real map tile layer did not settle: '+JSON.stringify(state()));
}
try {
  if(!prior){
    e.loadNativeDocument(fs.readFileSync(m.html,'utf8'),{viewport:{width:1000,height:640},stylesheets:m.styles});e.configureNetwork(policy);
    e.eval("history.replaceState(null,'','/#map=5/51.5/-0.1');document.readyState='loading'");
    const scripts=e.runScripts(m.entries,page.href);assert.ok(scripts.every(x=>x.status==='ok'));
    e.eval("document.readyState='interactive';document.dispatchEvent(new Event('DOMContentLoaded',{bubbles:true}));document.readyState='complete';window.dispatchEvent(new Event('load'))");
    settle(5);e.eval("globalThis.__rasterMap=document.querySelector('#map');globalThis.__rasterZoom=__rasterMap.querySelector('[aria-label=\"Zoom In\"]')");
    const s=state(),raster=draw(s);assert.ok(s.mapIdentity&&s.controlIdentity);
    const bytes=e.snapshot();fs.writeFileSync(proofFile+'.bin',bytes);
    fs.writeFileSync(proofFile+'.json',JSON.stringify({now,state:s,raster,sources:[...added.values()]}));
    console.log(JSON.stringify({status:'FROZEN',synthetic,selfRendered,provenance,snapshotBytes:bytes.length,state:s,raster}));
  } else {
    const before=state();assert.deepEqual(before,prior.state);assert.deepEqual(draw(before),prior.raster);
    assert.ok(before.mapIdentity&&before.controlIdentity);
    e.eval('__rasterZoom.click()');
    const after=settle(before.zoom+1),raster=draw(after);
    assert.ok(after.mapIdentity&&after.controlIdentity);assert.notEqual(raster.hash,prior.raster.hash);
    assert.notDeepEqual(after.tiles.map(x=>x.url).sort(),before.tiles.map(x=>x.url).sort());
    console.log(JSON.stringify({status:synthetic?'OSM_SYNTHETIC_CAPTURE_COLD_PASS':selfRendered?'OSM_SELF_RENDERED_GEOGRAPHY_COLD_PASS':'OSM_OPERATOR_CAPTURE_RASTER_COLD_PASS',before:prior.raster,after:raster,zoom:after.zoom,provenance,sources:[...added.values()]}));
  }
} finally {e.dispose()}
