use serde_json::json;
use stasis_x5_engine::*;
use std::{path::Path, process::Command};

fn node(script: &str, args: &[&str]) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let output = Command::new("node")
        .current_dir(root)
        .arg("--input-type=module")
        .arg("-e")
        .arg(script)
        .args(args)
        .output()
        .expect("Node is required for the WASM package interop regression");
    assert!(
        output.status.success(),
        "Node host failed:\n{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn shared_guest_module_and_network_state_crosses_node_and_rust() {
    let dir = std::env::temp_dir().join(format!("stasis-host-interop-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let js_to_rust = dir.join("js-to-rust.bin");
    let rust_to_js = dir.join("rust-to-js.bin");

    node(r#"
        import {createEngine} from './src/index.js';
        import {writeFileSync} from 'node:fs';
        const e=await createEngine();
        const source=`
            export let count=10;
            export function bump(){count++}
            globalThis.readCount=()=>count;
            document.getElementById('b').onclick=bump;
            globalThis.result='waiting';
            fetch('/data').then(r=>r.json()).then(v=>globalThis.result=v.answer);
        `;
        e.eval("globalThis.__stasisNetworkConfigure('https://app.example/page','interop-tab'); document.body.innerHTML='<button id=b>Go</button>'");
        e.eval("__stasisRegisterModules("+JSON.stringify({'./entry.js':source})+",'https://app.example/page'); import('https://app.example/entry.js')");
        if(e.eval('readCount()')!==10)throw new Error('ESM did not execute in Node');
        writeFileSync(process.argv[1],e.snapshotFull());
        e.dispose();
    "#, &[js_to_rust.to_str().unwrap()]);

    let bytes=std::fs::read(&js_to_rust).unwrap();
    assert_eq!(decode_header(&bytes).unwrap().engine_abi.as_deref(),Some(ENGINE_ABI));
    let mut e=restore_engine(&[&bytes],None,host_table(vec![]),system_clock()).unwrap();
    assert_eq!(e.eval("readCount()").unwrap(),json!(10));
    assert_eq!(e.eval("result").unwrap(),json!("waiting"));
    let policy=NetworkPolicy::new("https://app.example/page","interop-tab").unwrap();
    let batch=e.drain_network(&policy).unwrap();
    assert_eq!(batch.requests.len(),1);
    let req=&batch.requests[0];
    assert_eq!(req.url,"https://app.example/data");
    assert!(e.complete_network(&policy,req.sequence,Ok(NetworkResponse {
        status:200,status_text:"OK".into(),headers:vec![("content-type".into(),"application/json".into())],
        body:br#"{"answer":42}"#.to_vec(),url:req.url.clone(),redirected:false,
    })).unwrap());
    e.eval("document.getElementById('b').click()").unwrap();
    assert_eq!(e.eval("[readCount(),result]").unwrap(),json!([11,42]));
    std::fs::write(&rust_to_js,e.snapshot_full()).unwrap();

    node(r#"
        import {restoreEngine} from './src/index.js';
        import {readFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await restoreEngine(readFileSync(process.argv[1]));
        assert.deepEqual(e.eval('[readCount(),result]'),[11,42]);
        e.eval("document.getElementById('b').click()");
        assert.deepEqual(e.eval('[readCount(),result]'),[12,42]);
        assert.deepEqual(e.eval('__stasisNetworkPending()'),[]);
        e.dispose();
    "#, &[rust_to_js.to_str().unwrap()]);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
#[cfg(feature = "host-parse")]
fn native_layout_moves_between_node_and_rust_without_losing_geometry_or_listeners() {
    let dir=std::env::temp_dir().join(format!("stasis-layout-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let first=dir.join("js.bin");
    let second=dir.join("rust.bin");
    node(r#"
        import {createEngine} from './src/index.js';
        import {writeFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await createEngine();
        e.loadNativeDocument('<style>body{margin:0}#row{display:flex}</style><div id=row><button id=a style="width:100px;height:30px">A</button><button id=b style="width:80px;height:30px">B</button></div>',{viewport:{width:800,height:500}});
        e.eval("globalThis.a=document.getElementById('a');globalThis.b=document.getElementById('b');globalThis.n=0;a.onclick=()=>{n++;a.style.width=(100+n*140)+'px'}");
        assert.deepEqual(e.eval('[a.getBoundingClientRect().width,b.getBoundingClientRect().x]'),[100,100]);
        writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[first.to_str().unwrap()]);
    let snap=std::fs::read(&first).unwrap();
    let mut e=restore_engine(&[&snap],None,host_table(vec![]),system_clock()).unwrap();
    assert_eq!(e.eval("a.click(); [a.getBoundingClientRect().width,b.getBoundingClientRect().x,a===document.getElementById('a'),n]").unwrap(),json!([240,240,true,1]));
    std::fs::write(&second,e.snapshot_full()).unwrap();
    node(r#"
        import {restoreEngine} from './src/index.js';
        import {readFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await restoreEngine(readFileSync(process.argv[1]));
        assert.deepEqual(e.eval("a.click();[a.getBoundingClientRect().width,b.getBoundingClientRect().x,a===document.getElementById('a'),n]"),[380,380,true,2]);
        e.dispose();
    "#,&[second.to_str().unwrap()]);
    std::fs::remove_dir_all(dir).unwrap();
}
