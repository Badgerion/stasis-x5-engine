use serde_json::json;
use stasis_x5_engine::*;
use std::{path::Path, process::Command, sync::Arc};

fn node(script: &str, file: &Path) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let out = Command::new("node").current_dir(root)
        .args(["--input-type=module", "-e", script]).arg(file).output().unwrap();
    assert!(out.status.success(), "Node host failed:\n{}\n{}",
        String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
}

#[test]
fn transferred_worker_endpoint_and_queued_port_data_cross_node_rust_node() {
    let dir = std::env::temp_dir().join(format!("stasis-transferred-port-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let first = dir.join("node-rust.bin");
    let second = dir.join("rust-node.bin");
    node(r#"
        import {createEngine} from './src/index.js';
        import fs from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await createEngine({clock:()=>0,pool:false});
        e.runScripts([],'https://ports.example/');
        e.registerModules({'https://ports.example/worker.js':`
          let count=0;
          onmessage=ev=>{
            const port=ev.ports[0];
            if(!(port instanceof MessagePort)||port!==ev.data.port)throw Error('lost port identity');
            port.onmessage=msg=>port.postMessage({count:++count,value:Array.from(msg.data),isolated:typeof document==='undefined'});
          };
        `},'https://ports.example/');
        e.eval(`globalThis.log=[];globalThis.channel=new MessageChannel;
          globalThis.original=channel.port1;
          original.onmessage=ev=>log.push([ev.data.count,ev.data.value,ev.data.isolated,ev.target===original]);
          globalThis.firstBuffer=new Uint8Array([17,29]);original.postMessage(firstBuffer,[firstBuffer.buffer]);
          globalThis.worker=new Worker('worker.js');worker.postMessage({port:channel.port2},[channel.port2]);`);
        assert.equal(e.eval('firstBuffer.byteLength'),0);
        assert.throws(()=>e.eval('structuredClone(channel.port2,{transfer:[channel.port2]})'),/DataCloneError/);
        assert.deepEqual(e.eval('log'),[]);
        fs.writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#, &first);
    let bytes = std::fs::read(&first).unwrap();
    let mut e = restore_engine(&[&bytes], None, host_table(vec![]), Arc::new(||0.0)).unwrap();
    for _ in 0..12 { e.tick().unwrap(); }
    assert_eq!(e.eval("log").unwrap(), json!([[1,[17,29],true,true]]));
    e.eval("original.postMessage(new Uint8Array([42]))").unwrap();
    assert_eq!(e.eval("log.length").unwrap(),json!(1));
    std::fs::write(&second,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
        import {restoreEngine} from './src/index.js';
        import fs from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await restoreEngine(fs.readFileSync(process.argv[1]),{clock:()=>0,pool:false});
        assert.deepEqual(e.eval('log'),[[1,[17,29],true,true]]);
        assert.equal(e.eval('channel.port1===original'),true);
        for(let i=0;i<12;i++)e.tick();
        assert.deepEqual(e.eval('log'),[[1,[17,29],true,true],[2,[42],true,true]]);
        e.eval('original.postMessage(new Uint8Array([99]))');
        for(let i=0;i<12;i++)e.tick();
        assert.deepEqual(e.eval('log.at(-1)'),[3,[99],true,true]);
        e.dispose();
    "#, &second);
    std::fs::remove_dir_all(&dir).unwrap();
}
