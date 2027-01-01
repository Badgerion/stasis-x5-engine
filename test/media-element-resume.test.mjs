import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine,NetworkPolicy} from '../src/index.js';

test('media elements have real DOM identity, reflected controls and explicit unsupported playback across resumption',async()=>{
  const policy=new NetworkPolicy('https://app.example/path/doc','media-state');
  let now=0;
  const e=await createEngine({pool:false,clock:()=>now});
  e.loadNativeDocument('<video id="v" width="300" height="200" controls playsinline><source src="clip.webm" type="video/webm"></video><audio id="a"></audio>');
  e.configureNetwork(policy);
  try{
    assert.deepEqual(e.eval(`(()=>{
      const v=document.querySelector('#v'),a=document.querySelector('#a');
      return [v instanceof HTMLVideoElement,v instanceof HTMLMediaElement,v instanceof HTMLElement,
        a instanceof HTMLAudioElement,a instanceof HTMLMediaElement,a instanceof HTMLVideoElement,
        document.createElement('div') instanceof HTMLMediaElement,
        v.firstChild instanceof HTMLSourceElement,v.firstChild.src,v.width,v.height,v.controls,v.playsInline,
        v.canPlayType('video/webm'),v.paused,Number.isNaN(v.duration),v.readyState,v.networkState,v.buffered.length,
        new Audio() instanceof HTMLAudioElement,v.videoWidth]
    })()`),[true,true,true,true,true,false,false,true,'https://app.example/path/clip.webm',300,200,true,true,'',true,true,0,0,0,true,0]);
    e.eval(`globalThis.original=document.querySelector('#v');globalThis.events=[];
      original.onerror=()=>events.push(original.error.code);
      original.onvolumechange=()=>events.push('volume');
      original.volume=.4;original.muted=true;
      original.play().catch(e=>events.push(e.name))`);
    assert.deepEqual(e.eval('[original.paused,original.readyState,original.networkState,original.error,events]'),[true,0,2,null,['NotSupportedError']]);
    assert.deepEqual(e.drainNetwork(policy).requests,[]);
    const snapshot=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snapshot,{pool:false,clock:()=>now});
    try{
      assert.deepEqual(r.eval('[original===document.querySelector("#v"),original.volume,original.muted,original.paused,original.networkState,events]'),[true,.4,true,true,2,['NotSupportedError']]);
      now=3;r.tick();
      assert.deepEqual(r.eval('[original.paused,original.readyState,original.networkState,original.error instanceof MediaError,original.error.code,events]'),[true,0,3,true,4,['NotSupportedError','volume','volume',4]]);
      assert.deepEqual(r.drainNetwork(policy).requests,[]);
      assert.throws(()=>r.eval('original.volume=2'),/IndexSizeError/);
      assert.throws(()=>r.eval('original.buffered.start(0)'),/IndexSizeError/);
      r.eval('original.src="/new.mp4";original.load()');now=6;r.tick();
      assert.deepEqual(r.eval('[original.currentSrc,original.error.code,events.filter(x=>x===4).length]'),['https://app.example/new.mp4',4,2]);
      assert.deepEqual(r.drainNetwork(policy).requests,[]);
    }finally{r.dispose()}
  }finally{e.dispose()}
});
