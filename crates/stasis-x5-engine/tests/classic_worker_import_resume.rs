use serde_json::json;
use stasis_x5_engine::*;
use stasis_x5_engine::parse::classic_worker_import_host_entry;
use std::{path::Path, process::Command, sync::{Arc, Mutex}};

const BASE:&str="https://page.example/app/";
const FIRST:&str="https://cdn.example/pinned/first.js";
const NEXT:&str="https://cdn.example/pinned/next.js";

fn node(script: &str, file: &Path) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let out = Command::new("node").current_dir(root)
        .args(["--input-type=module", "-e", script]).arg(file).output().unwrap();
    assert!(out.status.success(), "Node host failed:\n{}\n{}",
        String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
}
#[test]
fn classic_worker_imports_reauthorize_across_node_rust_node() {
    let dir = std::env::temp_dir().join(format!("stasis-classic-worker-import-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let first = dir.join("node-rust.bin");
    let second = dir.join("rust-node.bin");
    node(r#"
        import {createEngine,classicWorkerImportHostEntry} from './src/index.js';
        import fs from 'node:fs';
        import assert from 'node:assert/strict';
        const base='https://page.example/app/',first='https://cdn.example/pinned/first.js';
        const host=classicWorkerImportHostEntry(base,[first],()=> 'globalThis.counter=1;');
        const e=await createEngine({clock:()=>0,pool:false,host});
        e.runScripts([],base);
        const code=`importScripts(${JSON.stringify(first)});onmessage=({data:x})=>{
          if(x==='state'){postMessage(counter);return}
          try{importScripts(x);postMessage(counter)}catch(e){postMessage(e.name)}
        };`;
        e.eval(`globalThis.log=[];globalThis.w=new Worker(URL.createObjectURL(new Blob([${JSON.stringify(code)}])));w.onmessage=e=>log.push(e.data);w.postMessage('state')`);
        for(let i=0;i<5;i++)e.tick();
        assert.deepEqual(e.eval('log'),[1]);
        fs.writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#, &first);
    let hits = Arc::new(Mutex::new(Vec::<String>::new()));
    let capture = hits.clone();
    let entry = classic_worker_import_host_entry(BASE,vec![NEXT.into()],Arc::new(move |u|{
        capture.lock().unwrap().push(u.to_string());
        Some("globalThis.counter+=10;".into())
    })).unwrap();
    assert_eq!((entry.1)(&[json!("https://other.example/worker.js"),json!(NEXT)]).unwrap(),json!(null));
    assert!((entry.1)(&[json!(BASE),json!("https://u:p@cdn.example/pinned/next.js")]).is_err());
    let bytes = std::fs::read(&first).unwrap();
    let mut e=restore_engine(&[&bytes], None,host_table(vec![entry]),Arc::new(||0.0)).unwrap();
    e.eval(&format!("w.postMessage({});w.postMessage({});w.postMessage('state')",json!(FIRST),json!(NEXT))).unwrap();
    for _ in 0..12 {e.tick().unwrap();}
    assert_eq!(e.eval("log").unwrap(),json!([1,"TypeError",11,11]));
    assert_eq!(*hits.lock().unwrap(),vec![NEXT.to_string()]);
    std::fs::write(&second,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
        import {restoreEngine,classicWorkerImportHostEntry} from './src/index.js';
        import fs from 'node:fs';
        import assert from 'node:assert/strict';
        const base='https://page.example/app/',first='https://cdn.example/pinned/first.js';
        const host=classicWorkerImportHostEntry(base,[first],()=> 'globalThis.counter+=100;');
        const e=await restoreEngine(fs.readFileSync(process.argv[1]),{clock:()=>0,pool:false,host});
        assert.deepEqual(e.eval('log'),[1,'TypeError',11,11]);
        e.eval(`w.postMessage('https://cdn.example/pinned/next.js');w.postMessage(${JSON.stringify(first)});w.postMessage('state')`);
        for(let i=0;i<12;i++)e.tick();
        assert.deepEqual(e.eval('log'),[1,'TypeError',11,11,'TypeError',111,111]);
        e.dispose();
    "#, &second);
    std::fs::remove_dir_all(&dir).unwrap();
}
