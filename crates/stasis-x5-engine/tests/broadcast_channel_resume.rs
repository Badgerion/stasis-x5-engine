use serde_json::json;
use stasis_x5_engine::*;

#[test]
fn guest_local_broadcast_snapshot_preserves_queued_clone_and_membership() {
    let host=host_table(vec![]);
    let mut e=create_engine(host.clone(),system_clock()).unwrap();
    e.eval(r#"
      __stasisRunScripts([], 'https://editor.example/');
      globalThis.a=new BroadcastChannel('config');
      globalThis.b=new BroadcastChannel('config');
      globalThis.results=[];
      a.onmessage=()=>results.push('unexpected sender');
      b.onmessage=e=>results.push([e.origin,e.data.n,e.data===e.data.self]);
      const p={n:7};p.self=p;a.postMessage(p);p.n=9;
    "#).unwrap();
    assert_eq!(e.eval("results").unwrap(),json!([]));
    let snap=e.snapshot_full();e.dispose();
    let mut r=restore_engine(&[&snap],None,host,system_clock()).unwrap();
    assert_eq!(r.eval("results").unwrap(),json!([]));
    r.tick().unwrap();
    assert_eq!(r.eval("results").unwrap(),json!([["https://editor.example",7,true]]));
    r.eval("b.close();a.postMessage({n:10})").unwrap();
    r.tick().unwrap();
    assert_eq!(r.eval("results.length").unwrap(),json!(1));
}
