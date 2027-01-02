use serde_json::json;
use stasis_x5_engine::*;
use stasis_x5_engine::format::sha256_hex;

const DOCUMENT:&str="https://page.test/app";
const URL:&str="https://static.test/assets/immutable.wasm";
const SCOPE:&str="raw-test";
fn body()->Vec<u8>{(0..4*1024*1024+257).map(|i|(i%251) as u8).collect()}
fn response(body:Vec<u8>)->NetworkResponse{
    NetworkResponse{status:200,status_text:"OK".into(),headers:vec![("content-type".into(),"application/wasm".into()),("access-control-allow-origin".into(),"https://page.test".into())],body,url:URL.into(),redirected:false}
}
fn policy(bytes:&[u8])->NetworkPolicy{
    NetworkPolicy::new(DOCUMENT,SCOPE).unwrap().allow_large_binary_resource(URL,bytes.len(),&sha256_hex(bytes)).unwrap()
}
#[test]
fn real_raw_response_survives_restore_and_cannot_replay_resource(){
    let bytes=body();
    let p=policy(&bytes);
    let host=host_table(vec![]);
    let mut e=create_engine(host.clone(),system_clock()).unwrap();
    e.configure_network(&p).unwrap();
    e.eval(&format!("globalThis.progress='pending';fetch({}).then(r=>{{globalThis.r=r;progress='resolved'}},e=>progress=e.name)",json!(URL))).unwrap();
    let requests=e.drain_network(&p).unwrap().requests;assert_eq!(requests.len(),1);
    assert_eq!(requests[0].credentials,"omit");
    let seq=requests[0].sequence;
    assert!(e.complete_large_binary_network(&p,seq,response(bytes.clone())).unwrap());
    assert_eq!(e.eval("[progress,r.status,r.bodyUsed,r.type]").unwrap(),json!(["resolved",200,false,"cors"]));
    assert!(!e.complete_large_binary_network(&p,seq,response(bytes.clone())).unwrap());
    let snapshot=e.snapshot_full();drop(e);
    let mut e=restore_engine(&[&snapshot],None,host,system_clock()).unwrap();
    assert_eq!(e.eval("[progress,r.status,r.bodyUsed,r.type]").unwrap(),json!(["resolved",200,false,"cors"]));
    e.eval("globalThis.result=null;r.arrayBuffer().then(b=>{const v=new Uint8Array(b);result=[v.byteLength,v[0],v[v.length-1],r.bodyUsed]})").unwrap();
    assert_eq!(e.eval("result").unwrap(),json!([bytes.len(),0,bytes.last().unwrap(),true]));
    e.eval(&format!("globalThis.second='pending';fetch({}).then(()=>second='bad',e=>second=e.name)",json!(URL))).unwrap();
    let requests=e.drain_network(&p).unwrap().requests;assert_eq!(requests.len(),1);
    assert!(e.complete_large_binary_network(&p,requests[0].sequence,response(bytes)).unwrap());
    assert_eq!(e.eval("second").unwrap(),json!("TypeError"));
}

#[test]
fn raw_binary_policy_and_lease_cross_node_rust_node(){
    use std::{path::Path,process::Command};
    fn node(script:&str,args:&[&str]){
        let root=Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let output=Command::new("node").current_dir(root).args(["--input-type=module","-e",script]).args(args).output().unwrap();
        assert!(output.status.success(),"Node failed: {}",String::from_utf8_lossy(&output.stderr));
    }
    let dir=std::env::temp_dir().join(format!("stasis-raw-net-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();let a=dir.join("node.bin");let b=dir.join("rust.bin");
    let body=body();let digest=sha256_hex(&body);let len=body.len().to_string();
    let args=[a.to_str().unwrap(),&digest,&len];
    node(r#"
      import{createEngine,NetworkPolicy}from'./src/index.js';import{writeFileSync}from'node:fs';import assert from'node:assert/strict';
      const p=new NetworkPolicy('https://page.test/app','raw-test').allowLargeBinaryResource('https://static.test/assets/immutable.wasm',Number(process.argv[3]),process.argv[2]);
      const e=await createEngine({pool:false});e.configureNetwork(p);
      e.eval("globalThis.result='pending';fetch('https://static.test/assets/immutable.wasm').then(r=>{globalThis.r=r;result='ready'},e=>result=e.name)");
      const batch=e.drainNetwork(p);assert.equal(batch.requests.length,1);writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&args);
    let snapshot=std::fs::read(&a).unwrap();let p=policy(&body);
    let mut e=restore_engine(&[&snapshot],None,host_table(vec![]),system_clock()).unwrap();
    assert!(e.drain_network(&p).unwrap().requests.is_empty());
    let seq=e.pending_network().unwrap()[0].sequence;
    assert!(e.complete_large_binary_network(&p,seq,response(body)).unwrap());
    assert_eq!(e.eval("[result,r.bodyUsed]").unwrap(),json!(["ready",false]));
    std::fs::write(&b,e.snapshot_full()).unwrap();drop(e);
    node(r#"
      import{restoreEngine,NetworkPolicy}from'./src/index.js';import{readFileSync}from'node:fs';import assert from'node:assert/strict';
      const p=new NetworkPolicy('https://page.test/app','raw-test').allowLargeBinaryResource('https://static.test/assets/immutable.wasm',Number(process.argv[3]),process.argv[2]);
      const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false});
      assert.equal(e.pendingNetwork().length,0);assert.equal(e.eval('r.bodyUsed'),false);
      e.eval("r.arrayBuffer().then(b=>{const v=new Uint8Array(b);globalThis.marker=[v.length,v[0],v.at(-1),r.bodyUsed]})");
      assert.deepEqual(e.eval('marker'),[Number(process.argv[3]),0,(Number(process.argv[3])-1)%251,true]);
      e.eval("fetch('https://static.test/assets/immutable.wasm').then(()=>globalThis.again='bad',x=>globalThis.again=x.name)");
      const requests=e.drainNetwork(p).requests;assert.equal(requests.length,1);
      const body=Uint8Array.from({length:Number(process.argv[3])},(_,i)=>i%251);
      assert.equal(e.completeLargeBinaryNetwork(p,requests[0].sequence,{status:200,statusText:'OK',headers:[['content-type','application/wasm'],['access-control-allow-origin','https://page.test']],body,url:requests[0].url,redirected:false}),true);
      assert.equal(e.eval('again'),'TypeError');e.dispose();
    "#,&[b.to_str().unwrap(),&digest,&len]);std::fs::remove_dir_all(dir).unwrap();
}
