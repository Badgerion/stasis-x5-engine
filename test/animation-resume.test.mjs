import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';

test('bounded Web Animation samples real native opacity and geometry, retains timer/effect/identity and finishes after cold restore',async()=>{
  let now=0;const clock=()=>now;
  const e=await createEngine({pool:false,clock});
  e.loadNativeDocument('<style>body{margin:0}</style><div id=box style="width:100px;height:20px;opacity:.4;transform:translateX(0px)"></div>',{viewport:{width:800,height:500}});
  try{
    e.eval(`globalThis.box=document.querySelector('#box');globalThis.events=[];globalThis.records=[];
      new MutationObserver(ms=>records.push(...ms)).observe(box,{attributes:true});
      globalThis.anim=box.animate([{opacity:0,width:'100px',transform:'translateX(0px)'},{opacity:1,width:'200px',transform:'translateX(20px)'}],{duration:100,fill:'forwards'});
      anim.onfinish=e=>events.push('finish:'+e.currentTime);anim.oncancel=()=>events.push('cancel');anim.finished.then(()=>events.push('promise'));
      globalThis.sample=()=>[anim instanceof Animation,anim.effect instanceof KeyframeEffect,box.getAnimations()[0]===anim,anim.playState,anim.currentTime,
         getComputedStyle(box).opacity,box.offsetWidth,box.getBoundingClientRect().x,box.style.opacity,box.style.width,events.slice(),records.length]`);
    assert.deepEqual(e.eval('sample()'),[true,true,true,'running',0,'0',100,0,'.4','100px',[],0]);
    now=50;e.tick();
    assert.deepEqual(e.eval('sample()'),[true,true,true,'running',50,'0.5',150,10,'.4','100px',[],0]);
    const snapshot=e.snapshotFull();e.dispose();
    const r=await restoreEngine(snapshot,{pool:false,clock});
    try{
      assert.equal(r.eval('anim.effect.target===box&&box===document.querySelector("#box")'),true);
      assert.deepEqual(r.eval('sample()'),[true,true,true,'running',50,'0.5',150,10,'.4','100px',[],0]);
      now=100;r.tick();r.tick();
      assert.deepEqual(r.eval('sample()'),[true,true,true,'finished',100,'1',200,20,'.4','100px',['promise','finish:100'],0]);
      r.eval('anim.cancel()');r.tick();
      assert.deepEqual(r.eval('sample()'),[true,true,false,'idle',null,'.4',100,0,'.4','100px',['promise','finish:100','cancel'],0]);
    }finally{r.dispose()}
  }finally{e.dispose()}
});

test('Web Animation timing-only delay, pause, cancellation and unsupported keyframes have real bounded behavior',async()=>{
  let now=0;const e=await createEngine({pool:false,clock:()=>now});
  e.loadNativeDocument('<div id="box" style="width:50px !important;height:10px"></div>');
  try{
    e.eval(`globalThis.box=document.querySelector('#box');globalThis.events=[];
      globalThis.delay=box.animate([],{duration:30,fill:'forwards'});
      delay.onfinish=()=>events.push('delay finished');
      globalThis.a=box.animate([{opacity:0},{opacity:1}],{duration:100,fill:'both'});
      a.finished.catch(e=>events.push(e.name));
      globalThis.important=box.animate([{width:'100px'},{width:'200px'}],100);
      important.pause()`);
    assert.equal(e.eval('box.offsetWidth'),50);
    now=20;e.tick();e.eval('a.pause()');
    assert.deepEqual(e.eval('[a.currentTime,a.playState,getComputedStyle(box).opacity,events]'),[20,'paused','0.2',[]]);
    now=40;e.tick();e.tick();
    assert.deepEqual(e.eval('[a.currentTime,getComputedStyle(box).opacity,delay.playState,events]'),[20,'0.2','finished',['delay finished']]);
    e.eval('a.play()');now=70;e.tick();
    assert.deepEqual(e.eval('[a.currentTime,getComputedStyle(box).opacity]'),[50,'0.5']);
    e.eval('a.cancel()');e.tick();
    assert.deepEqual(e.eval('[a.playState,a.currentTime,getComputedStyle(box).opacity,events,box.offsetWidth]'),['idle',null,'1',['delay finished','AbortError'],50]);
    assert.throws(()=>e.eval("box.animate([{opacity:0},{opacity:1}],{duration:10,iterations:2})"),/NotSupportedError/);
    assert.throws(()=>e.eval("box.animate([{backgroundImage:'url(https://bad.example/a)'},{backgroundImage:'none'}],10)"),/NotSupportedError/);
    assert.throws(()=>e.eval("box.animate([{transform:'translateX(0px)'},{transform:'rotate(1deg)'}],10)"),/NotSupportedError/);
    assert.throws(()=>e.eval("box.animate([{opacity:0},{opacity:1}],{duration:120001})"),/NotSupportedError/);
    assert.equal(e.eval('box.getAnimations().length'),1);
    e.eval("globalThis.zero=box.animate([],0);zero.onfinish=()=>events.push('zero finished')");
    assert.equal(e.eval('zero.playState'),'running');
    e.tick();e.tick();
    assert.deepEqual(e.eval('[zero.playState,events,box.getAnimations().length]'),['finished',['delay finished','AbortError','zero finished'],1]);
  }finally{e.dispose()}
});

test('animation quotas are enforced and cancellation releases actual effect slots',async()=>{
  const e=await createEngine({pool:false,clock:()=>0});
  try{
    e.eval(`document.body.innerHTML='<div></div><div></div><div></div><div></div><div></div>';
      globalThis.targets=Array.from(document.body.children);globalThis.effects=[];
      for(let i=0;i<4;i++)for(let j=0;j<16;j++)effects.push(targets[i].animate([{opacity:0},{opacity:1}],1000))`);
    assert.throws(()=>e.eval('targets[0].animate([{opacity:0},{opacity:1}],1000)'),/capacity exceeded/);
    assert.throws(()=>e.eval('targets[4].animate([{opacity:0},{opacity:1}],1000)'),/capacity exceeded/);
    assert.deepEqual(e.eval("effects[0].cancel();globalThis.last=targets[4].animate([{opacity:0},{opacity:1}],1000);[targets[0].getAnimations().length,targets[4].getAnimations().length,last.playState]"),[15,1,'running']);
    assert.deepEqual(e.eval("last.effect=null;[last.effect,last.playState,targets[4].getAnimations().length]"),[null,'idle',0]);
  }finally{e.dispose()}
});

test('authored overshooting opacity is valid, computed keyframes clamp and continue after cold restore',async()=>{
  let now=0;const clock=()=>now;let e=await createEngine({pool:false,clock});
  try{
    e.loadNativeDocument('<div id=box style="opacity:.4;width:20px;height:20px"></div>');
    e.eval(`globalThis.box=document.querySelector('#box');globalThis.anim=box.animate([{opacity:-.2},{opacity:'120%'}],{duration:100,fill:'forwards'});globalThis.sample=()=>[getComputedStyle(box).opacity,box.style.opacity,anim.effect.getKeyframes().map(f=>f.opacity),anim.currentTime]`);
    assert.deepEqual(e.eval('sample()'),['0','.4',['-0.2','120%'],0]);
    now=50;e.tick();assert.deepEqual(e.eval('sample()'),['0.5','.4',['-0.2','120%'],50]);
    const image=e.snapshotFull();e.dispose();e=await restoreEngine(image,{pool:false,clock});
    assert.deepEqual(e.eval('sample()'),['0.5','.4',['-0.2','120%'],50]);now=100;e.tick();
    assert.deepEqual(e.eval('sample()'),['1','.4',['-0.2','120%'],100]);
    assert.throws(()=>e.eval("box.animate([{opacity:'9000000%'},{opacity:1}],100)"),/outside bounds/);
    e.eval('anim.cancel()');assert.equal(e.eval('getComputedStyle(box).opacity'),'.4');
  }finally{e.dispose()}
});
