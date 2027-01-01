use serde_json::json;
use stasis_x5_engine::*;
use std::{path::Path, process::Command, sync::Arc};

const BASE:&str="https://worker.example/app/index.html";
fn policy(scope:&str)->NetworkPolicy {
    NetworkPolicy::new(BASE,scope).unwrap().allow_worker_network(true)
}
fn setup(policy:&NetworkPolicy)->Engine {
    let clock:Clock=Arc::new(||0.0);
    let mut e=create_engine(host_table(vec![]),clock).unwrap();
    e.configure_network(policy).unwrap();
    e
}
fn tick(e:&mut Engine,n:usize){for _ in 0..n{e.tick().unwrap();}}
fn response(req:&NetworkRequest,text:&str)->NetworkResponse {
    NetworkResponse {status:200,status_text:"OK".into(),headers:vec![("Content-Type".into(),"application/json".into()),("Set-Cookie".into(),"private=1".into())],
        body:text.as_bytes().to_vec(),url:req.url.clone(),redirected:false}
}
fn node(script:&str,args:&[&str]){
    let root=Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let out=Command::new("node").current_dir(root).args(["--input-type=module","-e",script]).args(args).output().unwrap();
    assert!(out.status.success(),"Node failed:\n{}\n{}",String::from_utf8_lossy(&out.stdout),String::from_utf8_lossy(&out.stderr));
}

#[test]
fn worker_network_leases_share_page_namespace_and_restore_without_replay() {
    let policy=policy("worker-rust");
    let mut e=setup(&policy);
    e.eval(r#"
      globalThis.events=[];globalThis.page='waiting';
      fetch('/page').then(r=>r.text()).then(t=>page=t);
      __stasisRegisterModules({'sub/w.js':"let counter=0;onmessage=async e=>{const n=++counter;const r=await fetch('./data?i='+e.data);postMessage([n,(await r.json()).answer,r.headers.get('set-cookie')]);}"},location.href);
      globalThis.w=new Worker('sub/w.js');w.onmessage=e=>events.push(e.data);w.postMessage(1);
    "#).unwrap();
    tick(&mut e,3);
    let batch=e.drain_network(&policy).unwrap();
    assert_eq!(batch.requests.len(),2);
    let page=&batch.requests[0];let worker=&batch.requests[1];
    assert_eq!(page.operation_id,"worker-rust:1");assert!(page.worker.is_none());
    assert_eq!(worker.operation_id,"worker-rust:2");assert_eq!(worker.url,"https://worker.example/app/sub/data?i=1");
    assert_eq!(worker.worker.as_ref().unwrap().url,"https://worker.example/app/sub/w.js");
    let snap=e.snapshot_full();e.dispose();
    let mut r=restore_engine(&[&snap],None,host_table(vec![]),Arc::new(||0.0)).unwrap();
    assert!(r.drain_network(&policy).unwrap().requests.is_empty());
    assert_eq!(r.pending_network().unwrap().len(),2);
    assert!(r.complete_network(&policy,worker.sequence,Ok(response(worker,r#"{"answer":42}"#))).unwrap());
    assert!(!r.complete_network(&policy,worker.sequence,Ok(response(worker,r#"{"answer":43}"#))).unwrap());
    assert!(r.complete_network(&policy,page.sequence,Ok(response(page,"page done"))).unwrap());
    tick(&mut r,3);
    assert_eq!(r.eval("[page,events]").unwrap(),json!(["page done",[[1,42,null]]]));
    r.eval("w.postMessage(2)").unwrap();tick(&mut r,3);
    let fresh=r.drain_network(&policy).unwrap().requests.remove(0);
    assert_eq!(fresh.operation_id,"worker-rust:3");
    assert!(r.complete_network(&policy,fresh.sequence,Ok(response(&fresh,r#"{"answer":55}"#))).unwrap());
    tick(&mut r,3);
    assert_eq!(r.eval("events.at(-1)").unwrap(),json!([2,55,null]));
}

#[test]
fn worker_network_requires_trusted_opt_in_and_termination_reconciles_lease() {
    let denied_policy=NetworkPolicy::new(BASE,"worker-denied").unwrap();
    let mut e=setup(&denied_policy);
    e.eval(r#"
      __stasisRegisterModules({'w.js':"onmessage=()=>fetch('/x').catch(err=>postMessage(err.name))"},location.href);
      globalThis.events=[];globalThis.w=new Worker('w.js');w.onmessage=e=>events.push(e.data);w.postMessage(1);
    "#).unwrap();tick(&mut e,3);
    assert_eq!(e.eval("events").unwrap(),json!(["NotSupportedError"]));
    assert!(e.drain_network(&denied_policy).unwrap().requests.is_empty());
    e.eval(&format!("__stasisNetworkConfigure({},'worker-denied',true);w.postMessage(2)",json!(BASE))).unwrap();
    tick(&mut e,3);
    assert_eq!(e.pending_network().unwrap().len(),1);
    assert!(e.drain_network(&denied_policy).unwrap().requests.is_empty());tick(&mut e,3);
    assert_eq!(e.eval("events").unwrap(),json!(["NotSupportedError","TypeError"]));
    let allow=policy("worker-denied");
    e.configure_network(&allow).unwrap();
    e.eval("w.postMessage(3)").unwrap();tick(&mut e,3);
    let request=e.drain_network(&allow).unwrap().requests.remove(0);
    e.eval("w.terminate()").unwrap();
    let snap=e.snapshot_full();e.dispose();
    let mut r=restore_engine(&[&snap],None,host_table(vec![]),Arc::new(||0.0)).unwrap();
    let cancellation=r.drain_network(&allow).unwrap();
    assert!(cancellation.requests.is_empty());assert_eq!(cancellation.cancellations.len(),1);
    assert_eq!(cancellation.cancellations[0].operation_id,request.operation_id);
    assert!(!r.complete_network(&allow,request.sequence,Ok(response(&request,"{}"))).unwrap());
    assert!(r.drain_network(&allow).unwrap().cancellations.is_empty());
}

#[test]
fn worker_network_routes_preserve_host_guard_and_cross_node_rust_node() {
    let dir=std::env::temp_dir().join(format!("stasis-worker-network-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let incoming=dir.join("incoming.bin");let outgoing=dir.join("outgoing.bin");
    node(r#"
      import {createEngine,NetworkPolicy} from './src/index.js';
      import {writeFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const doc='https://worker.example/app/index.html',p=new NetworkPolicy(doc,'cross').allowWorkerNetwork();
      const e=await createEngine({clock:()=>0});e.configureNetwork(p);
      e.registerModules({'https://worker.example/app/m.js':
        "const r=await fetch('./initial'); let n=(await r.json()).n;postMessage(n);onmessage=async ({data})=>{const r=await fetch('./next?i='+data);n+=(await r.json()).n;postMessage(n)}"},doc);
      e.eval("globalThis.results=[];globalThis.w=new Worker('m.js',{type:'module'});w.onmessage=e=>results.push(e.data)");
      for(let i=0;i<3;i++)e.tick();
      const q=e.drainNetwork(p).requests;assert.equal(q.length,1);assert.equal(q[0].worker.url,'https://worker.example/app/m.js');
      writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[incoming.to_str().unwrap()]);
    let bytes=std::fs::read(&incoming).unwrap();
    let mut e=restore_engine(&[&bytes],None,host_table(vec![]),Arc::new(||0.0)).unwrap();
    let p=policy("cross");
    assert!(e.drain_network(&p).unwrap().requests.is_empty());
    let sequence=e.pending_network().unwrap()[0].sequence;
    let raw=NetworkResponse {status:200,status_text:"OK".into(),headers:vec![],body:br#"{"n":10}"#.to_vec(),url:"https://worker.example/app/initial".into(),redirected:false};
    assert!(e.complete_network(&p,sequence,Ok(raw)).unwrap());tick(&mut e,3);
    assert_eq!(e.eval("results").unwrap(),json!([10]));
    e.eval("w.postMessage(1)").unwrap();tick(&mut e,3);
    let q=e.drain_network(&p).unwrap();assert_eq!(q.requests.len(),1);
    assert_eq!(q.requests[0].worker.as_ref().unwrap().url,"https://worker.example/app/m.js");
    assert_eq!(q.requests[0].url,"https://worker.example/app/next?i=1");
    std::fs::write(&outgoing,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
      import {restoreEngine,NetworkPolicy} from './src/index.js';
      import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const doc='https://worker.example/app/index.html',p=new NetworkPolicy(doc,'cross').allowWorkerNetwork();
      const e=await restoreEngine(readFileSync(process.argv[1]),{clock:()=>0});
      assert.equal(e.drainNetwork(p).requests.length,0);
      const seq=e.pendingNetwork()[0].sequence;
      const response={status:200,statusText:'OK',headers:[],body:Buffer.from('{"n":5}'),url:'https://worker.example/app/next?i=1',redirected:false};
      assert.ok(e.completeNetwork(p,seq,response));assert.equal(e.completeNetwork(p,seq,response),false);
      for(let i=0;i<4;i++)e.tick();
      assert.deepEqual(e.eval('results'),[10,15]);e.dispose();
    "#,&[outgoing.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}
