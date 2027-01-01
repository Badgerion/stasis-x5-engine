use serde_json::json;
use stasis_x5_engine::*;
use std::sync::Arc;

#[test]
fn media_control_state_and_unsupported_selection_resume_without_egress() {
    let host=host_table(vec![]);
    let clock: Clock=Arc::new(||0.0);
    let policy=NetworkPolicy::new("https://app.example/page","media-test").unwrap();
    let mut e=create_engine(host.clone(),clock.clone()).unwrap();
    e.configure_network(&policy).unwrap();
    e.eval("document.body.innerHTML='<video controls><source src=\"clip.webm\"></video>';globalThis.video=document.querySelector('video');globalThis.events=[];video.onerror=()=>events.push(video.error.code);video.volume=.25;video.play().catch(e=>events.push(e.name))").unwrap();
    assert_eq!(e.eval("[video instanceof HTMLVideoElement,video instanceof HTMLMediaElement,video.paused,video.readyState,video.networkState,events]").unwrap(),json!([true,true,true,0,2,["NotSupportedError"]]));
    assert!(e.drain_network(&policy).unwrap().requests.is_empty());
    let snapshot=e.snapshot_full();
    let mut r=restore_engine(&[&snapshot],None,host,clock).unwrap();
    assert_eq!(r.eval("[video===document.querySelector('video'),video.volume,video.controls,video.error]").unwrap(),json!([true,0.25,true,null]));
    r.tick().unwrap();
    assert_eq!(r.eval("[video.paused,video.readyState,video.networkState,video.error.code,events]").unwrap(),json!([true,0,3,4,["NotSupportedError",4]]));
    assert!(r.drain_network(&policy).unwrap().requests.is_empty());
}
