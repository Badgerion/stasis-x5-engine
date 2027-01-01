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
