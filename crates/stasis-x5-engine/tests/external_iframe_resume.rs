use serde_json::json;
use stasis_x5_engine::*;
use std::{path::Path,process::Command,sync::{Arc,Mutex}};
const CHILD:&str="https://child.example/frame.html";
const NEXT:&str="https://child.example/next.html";
fn node(script:&str,args:&[&str]){
    let root=Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let out=Command::new("node").current_dir(root).args(["--input-type=module","-e",script]).args(args).output().unwrap();
    assert!(out.status.success(),"Node host failed:\n{}\n{}",String::from_utf8_lossy(&out.stdout),String::from_utf8_lossy(&out.stderr));
}

#[test]
fn exact_frame_resolver_denies_unauthorized_and_restrictive_capture() {
    let calls=Arc::new(Mutex::new(vec![]));let recorded=calls.clone();
    let (_,resolver)=frame_resolver_host_entry(&[CHILD.into()],Arc::new(move |url|{
        recorded.lock().unwrap().push(url.to_string());
        Some(json!({"url":url,"status":200,"headers":[["content-type","text/html"],[" Content-Security-Policy","frame-ancestors none"]],"html":"<p>blocked</p>"}))
    })).unwrap();
    assert_eq!(resolver(&[json!(NEXT)]).unwrap(),json!(null));
    assert!(resolver(&[json!("http://child.example/frame.html")]).is_err());
    assert!(resolver(&[json!("https://user:pass@child.example/frame.html")]).is_err());
    assert!(calls.lock().unwrap().is_empty());
    assert!(resolver(&[json!(CHILD)]).is_err());
    assert_eq!(calls.lock().unwrap().as_slice(),&[CHILD.to_string()]);
}
#[test]
fn actual_external_frame_cross_node_rust_node_with_new_navigation_authority() {
    let dir=std::env::temp_dir().join(format!("stasis-external-frame-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let a=dir.join("node.bin");let b=dir.join("rust.bin");
    node(r#"
      import {createEngine,frameResolverHostEntry} from './src/index.js';import {writeFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const url='https://child.example/frame.html';
      const host=frameResolverHostEntry([url],url=>({url,status:200,headers:[['content-type','text/html']],allowScripts:true,
        html:'<output>0</output><script>let n=0;addEventListener("message",e=>{document.querySelector("output").textContent=String(++n);parent.postMessage(n,e.origin)})</script>'}));
      const e=await createEngine({pool:false,host});e.runScripts([],'https://parent.example/');
      e.eval(`globalThis.events=[];globalThis.frame=document.createElement('iframe');frame.src=${JSON.stringify(url)};document.body.append(frame);addEventListener('message',e=>events.push([e.data,e.origin,e.source===frame.contentWindow]));`);
      for(let i=0;i<4;i++)e.tick();e.eval("globalThis.proxyBefore=frame.contentWindow;frame.contentWindow.postMessage('first','https://child.example')");e.tick();
      assert.equal(e.evalFrame(e.eval('__stasisFrameIds()[0].id'),'document.querySelector("output").textContent'),'1');
      e.eval("frame.contentWindow.postMessage('queued','https://child.example')");writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[a.to_str().unwrap()]);
    let bytes=std::fs::read(&a).unwrap();
    let calls=Arc::new(Mutex::new(vec![]));let recorded=calls.clone();
    let resolver=frame_resolver_host_entry(&[NEXT.into()],Arc::new(move|url|{
        recorded.lock().unwrap().push(url.to_string());
        Some(json!({"url":url,"status":200,"headers":[["content-type","text/html"]],"html":"<p id='new'>new</p>","allowScripts":true}))
    })).unwrap();
    let mut e=restore_engine(&[&bytes],None,host_table(vec![resolver]),system_clock()).unwrap();
    let id=e.eval("__stasisFrameIds()[0].id").unwrap().as_u64().unwrap() as u32;
    assert_eq!(e.eval("proxyBefore===frame.contentWindow").unwrap(),json!(true));
    assert_eq!(e.eval_frame(id,"document.querySelector('output').textContent").unwrap(),json!("1"));
    e.tick().unwrap();
    assert_eq!(e.eval_frame(id,"document.querySelector('output').textContent").unwrap(),json!("2"));
    assert_eq!(e.eval("events.at(-1)").unwrap(),json!([2,"https://child.example",true]));
    assert!(calls.lock().unwrap().is_empty());
    e.eval_frame(id,"location.assign('./next.html');true").unwrap();
    for _ in 0..5 { e.tick().unwrap(); }
    let new_id=e.eval("__stasisFrameIds()[0].id").unwrap().as_u64().unwrap() as u32;
    assert_ne!(id,new_id);
    assert_eq!(e.eval_frame(new_id,"[document.URL,document.querySelector('#new').textContent]").unwrap(),json!([NEXT,"new"]));
    assert_eq!(calls.lock().unwrap().as_slice(),&[NEXT.to_string()]);
    std::fs::write(&b,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
      import {restoreEngine,frameResolverHostEntry} from './src/index.js';import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
      let calls=0;const host=frameResolverHostEntry([],url=>{calls++;return null});
      const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false,host});
      const id=e.eval('__stasisFrameIds()[0].id');assert.equal(e.evalFrame(id,"document.querySelector('#new').textContent"),'new');
      e.eval("proxyBefore.postMessage('stale','*');frame.src='https://child.example/frame.html'");for(let i=0;i<4;i++)e.tick();
      assert.equal(e.eval('frame.contentWindow'),null);assert.equal(calls,0);e.dispose();
    "#,&[b.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn dedicated_frame_workers_and_pending_messages_cross_node_rust_node() {
    let dir=std::env::temp_dir().join(format!("stasis-frame-workers-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let a=dir.join("node.bin");let b=dir.join("rust.bin");
    node(r#"
      import {createEngine,frameResolverHostEntry} from './src/index.js';import {writeFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const url='https://child.example/frame.html';
      const host=frameResolverHostEntry([url],url=>({url,status:200,headers:[['content-type','text/html']],allowScripts:true,
        html:'<script>globalThis.log=[];globalThis.binary=null;fetch("https://cdn.example/data.bin").then(r=>r.arrayBuffer()).then(b=>binary=Array.from(new Uint8Array(b)));globalThis.worker=new Worker("./worker.js");worker.onmessage=e=>log.push(e.data);worker.postMessage("first")</script>',
        responseResources:{'https://cdn.example/data.bin':{url:'https://cdn.example/data.bin',status:200,headers:[['access-control-allow-origin','*']],bodyBase64:'AH+A/w=='}},
        workerResources:{'https://child.example/worker.js':'let n=0;onmessage=e=>postMessage([++n,e.data])'}}));
      const e=await createEngine({pool:false,host});e.runScripts([],'https://parent.example/');
      e.eval(`globalThis.frame=document.createElement('iframe');frame.src=${JSON.stringify(url)};document.body.append(frame);`);
      for(let i=0;i<6;i++)e.tick();
      const id=e.eval('__stasisFrameIds()[0].id');assert.deepEqual(e.evalFrame(id,'log'),[[1,'first']]);assert.deepEqual(e.evalFrame(id,'binary'),[0,127,128,255]);
      e.evalFrame(id,"globalThis.original=worker;worker.postMessage('queued')");writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[a.to_str().unwrap()]);
    let bytes=std::fs::read(&a).unwrap();
    let calls=Arc::new(Mutex::new(vec![]));let recorded=calls.clone();
    let resolver=frame_resolver_host_entry(&[NEXT.into()],Arc::new(move|url|{
        recorded.lock().unwrap().push(url.to_string());
        Some(json!({"url":url,"status":200,"headers":[["content-type","text/html"]],"html":"<p>new</p>","allowScripts":true}))
    })).unwrap();
    let mut e=restore_engine(&[&bytes],None,host_table(vec![resolver]),system_clock()).unwrap();
    let id=e.eval("__stasisFrameIds()[0].id").unwrap().as_u64().unwrap() as u32;
    assert_eq!(e.eval_frame(id,"original===worker").unwrap(),json!(true));
    for _ in 0..4 {e.tick().unwrap();}
    assert_eq!(e.eval_frame(id,"log").unwrap(),json!([[1,"first"],[2,"queued"]]));
    e.eval_frame(id,"globalThis.fromRustData=null;fetch('https://cdn.example/data.bin').then(r=>r.arrayBuffer()).then(b=>fromRustData=Array.from(new Uint8Array(b)));worker.postMessage('rust');true").unwrap();
    for _ in 0..4 {e.tick().unwrap();}
    assert_eq!(e.eval_frame(id,"log").unwrap(),json!([[1,"first"],[2,"queued"],[3,"rust"]]));
    assert_eq!(e.eval_frame(id,"fromRustData").unwrap(),json!([0,127,128,255]));
    assert!(calls.lock().unwrap().is_empty());
    std::fs::write(&b,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
      import {restoreEngine,frameResolverHostEntry} from './src/index.js';import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
      let calls=0;const host=frameResolverHostEntry([],url=>{calls++;return null});
      const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false,host});
      const id=e.eval('__stasisFrameIds()[0].id');assert.equal(e.evalFrame(id,'original===worker'),true);assert.deepEqual(e.evalFrame(id,'fromRustData'),[0,127,128,255]);
      e.evalFrame(id,"worker.postMessage('node')");for(let i=0;i<4;i++)e.tick();
      assert.deepEqual(e.evalFrame(id,'log'),[[1,'first'],[2,'queued'],[3,'rust'],[4,'node']]);assert.equal(calls,0);e.dispose();
    "#,&[b.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn exact_anon_binary_frame_capture_host_cors_and_body_checks() {
    let url="https://cdn.example/data.bin";
    for (allow,body,expected) in [("*","AH+A/w==",true),("https://child.example","",true),("https://other.example","AA==",false),("*","YR==",false)]{
        let resolver=frame_resolver_host_entry(&[CHILD.into()],Arc::new(move|u|{
            Some(json!({"url":u,"status":200,"headers":[["content-type","text/html"]],"html":"<p>ok</p>","responseResources":{(url):{"url":url,"status":200,"headers":[["access-control-allow-origin",allow],["set-cookie","never"]],"bodyBase64":body}}}))
        })).unwrap();
        let response=(resolver.1)(&[json!(CHILD)]);
        assert_eq!(response.is_ok(),expected,"{allow} {body}");
        if let Ok(capture)=response {
            assert_eq!(capture["responseResources"][url]["bodyBase64"],json!(body));
            assert_eq!(capture["responseResources"][url]["headers"],json!([["access-control-allow-origin",allow]]));
        }
    }
}

#[test]
fn retained_rust_pool_separates_three_frame_worker_and_data_sessions(){
    use std::sync::atomic::{AtomicUsize,Ordering};
    use std::time::Instant;
    let calls=Arc::new(AtomicUsize::new(0));let recorded=calls.clone();
    let resolver=frame_resolver_host_entry(&[CHILD.into()],Arc::new(move|url|{
        recorded.fetch_add(1,Ordering::SeqCst);
        Some(json!({"url":url,"status":200,"headers":[["content-type","text/html"]],"allowScripts":true,"html":"<p>Public</p>",
            "workerResources":{"https://child.example/worker.js":"let n=0;onmessage=e=>postMessage([++n,e.data])"},
            "responseResources":{"https://child.example/data.bin":{"url":"https://child.example/data.bin","status":200,"headers":[],"bodyBase64":"cHVibGlj"}}}))
    })).unwrap();
    let host=host_table(vec![resolver]);
    let base=create_base_image(host.clone(),system_clock()).unwrap();
    let pool=Pool::new(1,host,system_clock(),Some(base));pool.warmup(1).unwrap();
    let mut checkpoints=Vec::new();
    for marker in ["A","B","C"]{
        let start=Instant::now();let mut e=pool.fork().unwrap();
        assert_eq!(e.eval("[typeof marker,__stasisFrameIds()]").unwrap(),json!(["undefined",[]]));
        e.eval(&format!("globalThis.marker='{marker}'; localStorage.setItem('marker',marker);globalThis.frame=document.createElement('iframe');frame.src='{CHILD}';document.body.append(frame);true")).unwrap();
        for _ in 0..4{e.tick().unwrap();}
        let id=e.eval("__stasisFrameIds()[0].id").unwrap().as_u64().unwrap() as u32;
        e.eval_frame(id,&format!("globalThis.log=[];globalThis.bytes='';globalThis.worker=new Worker('./worker.js');worker.onmessage=e=>log.push(e.data);worker.postMessage('{marker}-first');fetch('https://child.example/data.bin').then(r=>r.text()).then(v=>bytes=v);true")).unwrap();
        for _ in 0..4{e.tick().unwrap();}
        assert_eq!(e.eval_frame(id,"[bytes,log]").unwrap(),json!(["public",[[1,format!("{marker}-first")]]]));
        e.eval_frame(id,&format!("worker.postMessage('{marker}-queued');true")).unwrap();
        // Force a same-size delta to exercise the warmed base bucket. A
        // default full rebase intentionally falls back to a separate store.
        let snapshot=e.snapshot_opts(false,false);
        assert_eq!(decode_header(&snapshot).unwrap().kind,"pagediff");
        println!("Rust tenant {marker} setup_ms={} snapshot_bytes={} guest_bytes={}",start.elapsed().as_millis(),snapshot.len(),decode_header(&snapshot).unwrap().memory_size);
        checkpoints.push((marker,id,snapshot));e.dispose();
    }
    for (marker,id,snapshot) in checkpoints.iter().rev(){
        let start=Instant::now();let mut e=pool.restore(&[snapshot.as_slice()]).unwrap();
        for _ in 0..4{e.tick().unwrap();}
        assert_eq!(e.eval("[marker,localStorage.getItem('marker')]").unwrap(),json!([marker,marker]));
        e.eval_frame(*id,&format!("worker.postMessage('{marker}-last');true")).unwrap();
        for _ in 0..4{e.tick().unwrap();}
        assert_eq!(e.eval_frame(*id,"[bytes,log]").unwrap(),json!(["public",[[1,format!("{marker}-first")],[2,format!("{marker}-queued")],[3,format!("{marker}-last")]]]));
        println!("Rust tenant {marker} restore_and_continue_ms={}",start.elapsed().as_millis());e.dispose();
    }
    assert_eq!(calls.load(Ordering::SeqCst),3);
    let stats=pool.stats();assert_eq!(stats.retained,1);assert_eq!(stats.idle,1);assert_eq!(stats.fallbacks,0);assert!(stats.hits>=6);
}

#[test]
fn captured_document_and_worker_source_aggregate_admission(){
    for capture in [json!({"html":"\0".repeat(100_000)}),json!({"html":"x".repeat(512*1024+1)}),
        json!({"workerResources":{"https://child.example/1.js":"x".repeat(6*1024*1024),"https://child.example/2.js":"x".repeat(6*1024*1024),"https://child.example/3.js":"x".repeat(6*1024*1024)}})]{
        let resolver=frame_resolver_host_entry(&[CHILD.into()],Arc::new(move |url|{
            let mut result=json!({"url":url,"status":200,"headers":[["content-type","text/html"]],"html":"<p>ok</p>"});
            result.as_object_mut().unwrap().extend(capture.as_object().unwrap().clone());Some(result)
        })).unwrap();
        assert!((resolver.1)(&[json!(CHILD)]).is_err());
    }
}

#[test]
fn bounded_large_public_frame_capture_checks_encoded_aggregate_first() {
    let url="https://cdn.example/large.bin";
    let second="https://cdn.example/second.bin";
    for (body_len,duplicate,accepted) in [
        (813333usize,false,true), // 2,439,999 decoded bytes
        (1398102usize,false,false), // above 4 MiB
        (1000000usize,true,true), // 8,000,000 encoded bytes, within budget
        (1100000usize,true,false), // 8,800,000 encoded bytes exceeds aggregate
    ]{
        let body="AAAA".repeat(body_len);
        let resolver=frame_resolver_host_entry(&[CHILD.into()],Arc::new(move|u|{
            let data=|key|json!({"url":key,"status":200,"headers":[["access-control-allow-origin","*"]],"bodyBase64":body});
            let mut response_resources=json!({(url):data(url)});
            if duplicate{response_resources[second]=data(second);}
            Some(json!({"url":u,"status":200,"headers":[["content-type","text/html"]],"html":"<p>ok</p>","responseResources":response_resources}))
        })).unwrap();
        let response=(resolver.1)(&[json!(CHILD)]);
        assert_eq!(response.is_ok(),accepted,"body units {body_len}, duplicate {duplicate}");
    }
}
