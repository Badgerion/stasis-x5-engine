use serde_json::json;
use stasis_x5_engine::*;
use std::{path::Path, process::Command};

fn node(script: &str, arg: &str) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let out = Command::new("node")
        .current_dir(root)
        .args(["--input-type=module", "-e", script, arg])
        .output().unwrap();
    assert!(out.status.success(), "Node host failed:\n{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
}

#[test]
fn indexeddb_staged_commit_and_queued_read_cross_node_rust_node() {
    let dir = std::env::temp_dir().join(format!("stasis-idb-interop-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let js_to_rust = dir.join("js-to-rust.bin");
    let rust_to_js = dir.join("rust-to-js.bin");
    node(r#"
        import {createEngine} from './src/index.js';
        import {writeFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await createEngine({clock:()=>100,pool:false});
        e.runScripts([],'https://idb.example/app/');
        e.eval(`globalThis.events=[];globalThis.opened=indexedDB.open('app',1);
            opened.onupgradeneeded=()=>opened.result.createObjectStore('notes',{keyPath:'id',autoIncrement:true});
            opened.onsuccess=()=>globalThis.db=opened.result;`);
        for(let i=0;i<3;i++) e.tick();
        e.eval(`globalThis.write=db.transaction('notes','readwrite');
            write.objectStore('notes').add({note:'first'}).onsuccess=()=>events.push('staged');
            write.objectStore('notes').add({note:'second'});
            write.oncomplete=()=>events.push('committed');`);
        e.tick();assert.deepEqual(e.eval('events'),['staged']);
        writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#, js_to_rust.to_str().unwrap());
    let before = std::fs::read(&js_to_rust).unwrap();
    let mut e = restore_engine(&[&before], None, host_table(vec![]), system_clock()).unwrap();
    for _ in 0..3 {e.tick().unwrap();}
    assert_eq!(e.eval("events").unwrap(), json!(["staged","committed"]));
    e.eval(r#"globalThis.read=db.transaction('notes').objectStore('notes').getAll();
        read.onsuccess=()=>events.push(read.result.map(x=>[x.id,x.note]));"#).unwrap();
    std::fs::write(&rust_to_js,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
        import {restoreEngine} from './src/index.js';
        import {readFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await restoreEngine(readFileSync(process.argv[1]),{clock:()=>100,pool:false});
        assert.equal(e.eval('read.readyState'),'pending');
        for(let i=0;i<3;i++) e.tick();
        assert.deepEqual(e.eval('events'),['staged','committed',[[1,'first'],[2,'second']]]);
        e.dispose();
    "#, rust_to_js.to_str().unwrap());
    std::fs::remove_dir_all(&dir).unwrap();
}
