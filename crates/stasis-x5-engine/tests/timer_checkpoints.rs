use serde_json::json;
use stasis_x5_engine::*;
use std::sync::{Arc, atomic::{AtomicU64, Ordering}};

fn host()->HostTable { host_table(vec![]) }

#[test]
fn bounded_timer_tasks_microtasks_and_cold_restore() {
    let clock:Clock=Arc::new(||1000.0);
    let mut e=create_engine(host(),clock.clone()).unwrap();
    e.eval("globalThis.turns=[];for(let i=0;i<20;i++)setTimeout(()=>{turns.push(i);if(i===0){Promise.resolve().then(()=>turns.push('micro'));setTimeout(()=>turns.push('nested'),0)}},0)").unwrap();
    assert_eq!(e.tick().unwrap(),json!(16));
    assert_eq!(e.eval("turns").unwrap(),json!([0,"micro",1,2,3,4,5,6,7,8,9,10,11,12,13,14,15]));
    let snapshot=e.snapshot_full();drop(e);
    let mut r=restore_engine(&[&snapshot],None,host(),clock).unwrap();
    assert_eq!(r.tick().unwrap(),json!(5));
    assert_eq!(r.eval("turns").unwrap(),json!([0,"micro",1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,"nested"]));
    assert_eq!(r.tick().unwrap(),json!(0));
    r.eval("setTimeout(()=>{turns.push('failed');throw new Error('timer boom')},0);setTimeout(()=>turns.push('later'),0)").unwrap();
    assert!(r.tick().unwrap_err().message.contains("timer boom"));
    assert_eq!(r.eval("turns.at(-1)").unwrap(),json!("failed"));
    assert_eq!(r.tick().unwrap(),json!(1));
    assert_eq!(r.eval("turns.at(-1)").unwrap(),json!("later"));
}

#[test]
fn timer_callbacks_preserve_port_fairness() {
    let mut e=create_engine(host(),Arc::new(||1000.0)).unwrap();
    e.eval("globalThis.turns=[];globalThis.ch=new MessageChannel();ch.port1.onmessage=ev=>turns.push(ev.data);ch.port2.postMessage('portA');ch.port2.postMessage('portB');setTimeout(()=>{turns.push('timer');Promise.resolve().then(()=>turns.push('micro'))},0)").unwrap();
    assert_eq!(e.tick().unwrap(),json!(1));assert_eq!(e.eval("turns").unwrap(),json!(["portA"]));
    assert_eq!(e.tick().unwrap(),json!(1));assert_eq!(e.eval("turns").unwrap(),json!(["portA","timer","micro"]));
    assert_eq!(e.tick().unwrap(),json!(1));assert_eq!(e.eval("turns").unwrap(),json!(["portA","timer","micro","portB"]));
}

#[test]
fn raf_relative_timer_scheduler_survives_epoch_clock_and_cold_resume() {
    let epoch=1_700_000_000_000u64;
    let time=Arc::new(AtomicU64::new(epoch));
    let t=time.clone();let clock:Clock=Arc::new(move||t.load(Ordering::SeqCst)as f64);
    let mut e=create_engine(host(),clock.clone()).unwrap();
    e.eval("globalThis.origin=performance.timeOrigin;globalThis.frames=[];requestAnimationFrame(t=>{frames.push([t,performance.now()]);let next=(Math.floor(t*60/1000)+1)*1000/60;setTimeout(()=>requestAnimationFrame(t2=>frames.push([t2,performance.now()])),Math.max(0,Math.ceil(next-performance.now())))})").unwrap();
    time.store(epoch+16,Ordering::SeqCst);e.tick().unwrap();
    assert_eq!(e.eval("frames").unwrap(),json!([[16,16]]));
    let snapshot=e.snapshot_full();drop(e);
    let mut r=restore_engine(&[&snapshot],None,host(),clock).unwrap();
    time.store(epoch+10,Ordering::SeqCst);assert_eq!(r.eval("performance.now()").unwrap(),json!(16));
    time.store(epoch+17,Ordering::SeqCst);r.tick().unwrap();
    time.store(epoch+33,Ordering::SeqCst);r.tick().unwrap();
    assert_eq!(r.eval("frames").unwrap(),json!([[16,16],[33,33]]));
}

#[test]
fn timer_batch_ignores_inherited_to_json_across_cold_restore() {
    let clock:Clock=Arc::new(||1000.0);
    let mut e=create_engine(host(),clock.clone()).unwrap();
    e.eval("globalThis.turns=[];for(let i=0;i<18;i++)setTimeout(()=>{turns.push(i);if(i===0)Promise.resolve().then(()=>turns.push('micro'))},0);Array.prototype.toJSON=()=>['forged'];Object.prototype.toJSON=()=>({forged:true})").unwrap();
    assert_eq!(e.tick().unwrap(),json!(16));
    assert_eq!(e.eval("turns.join(',')").unwrap(),json!("0,micro,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15"));
    let snapshot=e.snapshot_full();drop(e);
    let mut r=restore_engine(&[&snapshot],None,host(),clock).unwrap();
    assert_eq!(r.tick().unwrap(),json!(2));
    assert_eq!(r.eval("turns.join(',')").unwrap(),json!("0,micro,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17"));
    assert_eq!(r.tick().unwrap(),json!(0));
}
