use serde_json::json;
use stasis_x5_engine::*;
use std::{path::Path,process::Command};

fn node(script:&str,args:&[&str]){
    let root=Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let out=Command::new("node").current_dir(root).args(["--input-type=module","-e",script]).args(args).output().unwrap();
    assert!(out.status.success(),"Node host failed:\n{}\n{}",String::from_utf8_lossy(&out.stdout),String::from_utf8_lossy(&out.stderr));
}
#[test]
fn opaque_inline_frame_cross_node_rust_node(){
    let dir=std::env::temp_dir().join(format!("stasis-frame-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let a=dir.join("node.bin");let b=dir.join("rust.bin");
    node(r#"
      import {createEngine} from './src/index.js';import {writeFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const e=await createEngine({pool:false});e.runScripts([],'https://parent.example/');
      e.eval(`globalThis.messages=[];globalThis.frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-scripts');
        frame.srcdoc="<script>let n=0; addEventListener('message',e=>{document.body.textContent=String(++n);parent.postMessage(n,e.origin)});</script><p>ready</p>";
        document.body.appendChild(frame);addEventListener('message',e=>messages.push([e.data,e.origin,e.source===frame.contentWindow]));`);
      e.tick();e.eval("globalThis.proxyBefore=frame.contentWindow;frame.contentWindow.postMessage('first','*')");e.tick();
      assert.equal(e.evalFrame(e.eval('__stasisFrameIds()[0].id'),'document.body.textContent'),'1');
      e.eval("frame.contentWindow.postMessage('queued','*')");writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[a.to_str().unwrap()]);
    let bytes=std::fs::read(&a).unwrap();
    let mut e=restore_engine(&[&bytes],None,host_table(vec![]),system_clock()).unwrap();
    let id=e.eval("__stasisFrameIds()[0].id").unwrap().as_u64().unwrap() as u32;
    assert_eq!(e.eval("proxyBefore===frame.contentWindow").unwrap(),json!(true));
    assert_eq!(e.eval_frame(id,"document.body.textContent").unwrap(),json!("1"));
    e.tick().unwrap();
    assert_eq!(e.eval_frame(id,"document.body.textContent").unwrap(),json!("2"));
    assert_eq!(e.eval("messages.at(-1)").unwrap(),json!([2,"null",true]));
    assert_eq!(e.eval_frame(id,"typeof __stasisWorkerNetworkSubmit").unwrap(),json!("undefined"));
    e.eval("frame.contentWindow.postMessage('third','*')").unwrap();
    std::fs::write(&b,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
      import {restoreEngine} from './src/index.js';import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false});const id=e.eval('__stasisFrameIds()[0].id');
      assert.equal(e.evalFrame(id,'document.body.textContent'),'2');e.tick();assert.equal(e.evalFrame(id,'document.body.textContent'),'3');
      e.eval('frame.remove()');assert.throws(()=>e.evalFrame(id,'document.body.textContent'),/frame context is unavailable/);e.dispose();
    "#,&[b.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}
