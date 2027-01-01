// Optional deterministic host scheduling for expensive real-world probes.
// No application script or clock API is replaced; the engine's ordinary
// host clock advances one fixed amount for each explicit task checkpoint.
import assert from 'node:assert/strict';
export function cooperativeClock(prior,{restoring=false}={}) {
  const amount=process.env.STASIS_REALWORLD_COOPERATIVE_CLOCK_MS;
  if(!amount){
    assert.ok(!prior,'Restore requires the original cooperative clock configuration');
    return {clock:undefined,turn(){},state(){return null;}};
  }
  const stepMs=Number(amount);
  assert.ok(Number.isSafeInteger(stepMs)&&stepMs>=1&&stepMs<=1000,'Invalid cooperative clock step');
  if(restoring)assert.ok(prior,'Cooperative restore requires the clock recorded with the snapshot');
  if(prior)assert.equal(prior.stepMs,stepMs,'Clock step must match snapshot');
  let now=prior?.now??Date.now();
  assert.ok(Number.isSafeInteger(now)&&now>0,'Invalid snapshot clock epoch');
  return {clock:()=>now,turn(){now+=stepMs;},state(){return {stepMs,now};}};
}
