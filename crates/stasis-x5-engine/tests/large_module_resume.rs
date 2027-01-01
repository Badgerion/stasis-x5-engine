#![cfg(feature = "host-parse")]
use serde_json::json;
use stasis_x5_engine::*;
use stasis_x5_engine::parse::{large_module_resolver_host_entry,module_resolver_host_entry};
use std::sync::{Arc,atomic::{AtomicUsize,Ordering}};

#[test]
fn raw_source_policy_bounded_and_portable() {
    const ENTRY:&str="https://large.example/entry.js";
    const DEP:&str="https://large.example/dep.js";
    let count=Arc::new(AtomicUsize::new(0));
    let calls=count.clone();
    let raw=large_module_resolver_host_entry(vec![ENTRY.into()],Arc::new(move |_|{
        calls.fetch_add(1,Ordering::SeqCst);
        Some(format!("/*{}*/ import {{initial}} from './dep.js'; export let count=initial; export function bump(){{return ++count}}; export const unicode='😀猫';","x".repeat(9*1024*1024)))
    }),32*1024*1024).unwrap();
    let host=host_table(vec![raw,module_resolver_host_entry(Arc::new(|u|if u==DEP{Some("export const initial=40".into())}else{None}))]);
    let mut e=create_engine(host.clone(),system_clock()).unwrap();
    e.eval(&format!("import({:?}).then(m=>globalThis.ns=m)",ENTRY)).unwrap();
    assert_eq!(e.eval("[ns.count,ns.bump(),ns.unicode]").unwrap(),json!([40,41,"😀猫"]));
    assert_eq!(count.load(Ordering::SeqCst),1);
    let snapshot=e.snapshot_full();
    drop(e);
    let changed=host_table(vec![
        large_module_resolver_host_entry(vec![ENTRY.into()],Arc::new(|_|None),16*1024*1024).unwrap(),
        module_resolver_host_entry(Arc::new(|_|None))]);
    assert_eq!(restore_engine(&[&snapshot],None,changed,system_clock()).err().unwrap().code,"host-table-mismatch");
    let mut e=restore_engine(&[&snapshot],None,host,system_clock()).unwrap();
    assert_eq!(e.eval("[ns.count,ns.bump(),ns.unicode]").unwrap(),json!([41,42,"😀猫"]));
    e.eval(&format!("import({:?}).then(m=>globalThis.cached=m===ns)",ENTRY)).unwrap();
    assert_eq!(e.eval("cached").unwrap(),json!(true));
    assert_eq!(count.load(Ordering::SeqCst),1);
    // Browser-independent exact host policy digest and raw cache pointer
    // survive Wasmtime -> Node portable guest image, not just a Rust instance.
    let dir=std::env::temp_dir().join(format!("stasis-raw-module-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file=dir.join("rust.bin");
    std::fs::write(&file,e.snapshot_full()).unwrap();
    let output=std::process::Command::new("node")
        .current_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
        .args(["--input-type=module","-e",r#"
          import assert from 'node:assert/strict';
          import {readFileSync} from 'node:fs';
          import {restoreEngine,largeModuleResolverHostEntry,moduleResolverHostEntry} from './src/index.js';
          const host={...largeModuleResolverHostEntry(['https://large.example/entry.js'],()=>{throw Error('unexpected raw callback')}),...moduleResolverHostEntry(()=>{throw Error('unexpected module callback')})};
          const e=await restoreEngine(readFileSync(process.argv[1]),{host,pool:false});
          assert.deepEqual(e.eval('[ns.count,ns.bump(),ns.unicode]'),[42,43,'😀猫']);
          e.eval('import("https://large.example/entry.js").then(m=>globalThis.cached=m===ns)');
          assert.equal(e.eval('cached'),true);
          e.dispose();
        "#,file.to_str().unwrap()]).output().unwrap();
    std::fs::remove_dir_all(dir).unwrap();
    assert!(output.status.success(),"Node restore failed: {}",String::from_utf8_lossy(&output.stderr));
}
