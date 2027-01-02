use serde_json::json;
use stasis_x5_engine::*;
use std::{fs, path::Path, process::Command};

fn node(script: &str, file: &Path) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let output = Command::new("node")
        .current_dir(root)
        .args(["--input-type=module", "-e", script])
        .arg(file)
        .output()
        .expect("Node required for cross-host snapshot gate");
    assert!(
        output.status.success(),
        "Node interop failed:\n{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn eventsource_surface_is_same_and_unconfigured_transport_denied_in_rust() {
    let mut e = create_engine(host_table(vec![]), system_clock()).unwrap();
    assert_eq!(
        e.eval("[typeof EventSource,EventSource.CONNECTING,EventSource.OPEN,EventSource.CLOSED]").unwrap(),
        json!(["function",0,1,2])
    );
    e.eval("globalThis.events=[];globalThis.es=new EventSource('https://example.invalid/events');globalThis.original=es;es.onerror=()=>events.push(es.readyState);").unwrap();
    assert_eq!(e.eval("[es===original,es.readyState,es.withCredentials]").unwrap(),json!([true,0,false]));
    e.tick().unwrap();
    assert_eq!(e.eval("[es.readyState,events,__stasisEventSourcePending().length]").unwrap(),json!([2,[2],0]));
    let snap=e.snapshot_full();drop(e);
    let mut revived=restore_engine(&[&snap],None,host_table(vec![]),system_clock()).unwrap();
    revived.tick().unwrap();
    assert_eq!(revived.eval("[es===original,es.readyState,events]").unwrap(),json!([true,2,[2]]));
}

#[test]
fn eventsource_denial_and_surface_cross_node_and_rust_snapshots() {
    let dir=std::env::temp_dir().join(format!("stasis-eventsource-interop-{}",std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let one=dir.join("node.bin");let two=dir.join("rust.bin");
    node(r#"
        import {createEngine} from './src/index.js';
        import {writeFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await createEngine({pool:false});
        e.eval("globalThis.events=[];globalThis.es=new EventSource('https://example.invalid/events');globalThis.original=es;es.onerror=()=>events.push(es.readyState);");
        assert.deepEqual(e.eval('[es===original,es.readyState]'),[true,0]);
        writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&one);
    let bytes=fs::read(&one).unwrap();
    let mut e=restore_engine(&[&bytes],None,host_table(vec![]),system_clock()).unwrap();
    assert_eq!(e.eval("[es===original,es.readyState,events]").unwrap(),json!([true,0,[]]));
    e.tick().unwrap();
    assert_eq!(e.eval("[es.readyState,events,__stasisEventSourcePending().length]").unwrap(),json!([2,[2],0]));
    fs::write(&two,e.snapshot_full()).unwrap();drop(e);
    node(r#"
        import {restoreEngine} from './src/index.js';
        import {readFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false});
        e.tick();
        assert.deepEqual(e.eval('[es===original,es.readyState,events,typeof EventSource]'),[true,2,[2],'function']);
        e.dispose();
    "#,&two);
    fs::remove_dir_all(dir).unwrap();
}
