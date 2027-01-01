import test from 'node:test';
import assert from 'node:assert/strict';
import {cooperativeClock} from './cooperative-clock.mjs';

test('optional probe host clock advances by explicit turn and preserves snapshot epoch',()=>{
 const key='STASIS_REALWORLD_COOPERATIVE_CLOCK_MS',old=process.env[key];
 try{
  delete process.env[key];const wall=cooperativeClock();assert.equal(wall.clock,undefined);assert.equal(wall.state(),null);
  process.env[key]='30';
  const first=cooperativeClock(),initial=first.clock();
  assert.equal(first.clock(),initial);
  first.turn();first.turn();
  assert.equal(first.clock(),initial+60);
  const saved=first.state(),restored=cooperativeClock(saved,{restoring:true});
  assert.equal(restored.clock(),first.clock());
  restored.turn();assert.equal(restored.clock(),initial+90);
  assert.throws(()=>cooperativeClock(null,{restoring:true}),/requires the clock/);
  process.env[key]='60';assert.throws(()=>cooperativeClock(saved,{restoring:true}),/must match/);
  delete process.env[key];assert.throws(()=>cooperativeClock(saved,{restoring:true}),/requires the original/);
 }finally{if(old===undefined)delete process.env[key];else process.env[key]=old;}
});
