#![cfg(feature="host-parse")]
use serde_json::json;
use stasis_x5_engine::*;
use stasis_x5_engine::parse::{parse_html_transfer,load_transfer_js};
use std::sync::{Arc,atomic::{AtomicU64,Ordering}};

#[test]
fn animation_samples_native_geometry_and_finishes_after_cold_restore() {
    let timestamp=Arc::new(AtomicU64::new(0));
    let source=timestamp.clone();
    let clock:Clock=Arc::new(move||source.load(Ordering::SeqCst) as f64);
    let mut e=create_engine(vec![],clock.clone()).unwrap();
    e.eval(&load_transfer_js(&parse_html_transfer("<style>body{margin:0}</style><div id='box' style='width:100px;height:20px;opacity:.4'></div>",true))).unwrap();
    e.eval("globalThis.box=document.querySelector('#box');globalThis.events=[];globalThis.anim=box.animate([{opacity:0,width:'100px'},{opacity:1,width:'200px'}],{duration:100,fill:'forwards'});anim.onfinish=()=>events.push('finished')").unwrap();
    timestamp.store(50,Ordering::SeqCst);e.tick().unwrap();
    assert_eq!(e.eval("[anim.currentTime,anim.playState,box.offsetWidth,getComputedStyle(box).opacity,box.style.width]").unwrap(),json!([50,"running",150,"0.5","100px"]));
    let snapshot=e.snapshot_full();
    let mut r=restore_engine(&[&snapshot],None,vec![],clock).unwrap();
    assert_eq!(r.eval("[anim.effect.target===box,box.getAnimations()[0]===anim,anim.currentTime,box.offsetWidth]").unwrap(),json!([true,true,50,150]));
    timestamp.store(100,Ordering::SeqCst);r.tick().unwrap();r.tick().unwrap();
    assert_eq!(r.eval("[anim.playState,box.offsetWidth,getComputedStyle(box).opacity,events]").unwrap(),json!(["finished",200,"1",["finished"]]));
    r.eval("anim.cancel()").unwrap();
    assert_eq!(r.eval("[anim.playState,box.offsetWidth,getComputedStyle(box).opacity,box.style.width]").unwrap(),json!(["idle",100,".4","100px"]));
}
