use serde_json::json;
use stasis_x5_engine::*;
use std::{path::Path,process::Command};
fn node(script:&str,args:&[&str]){
    let root=Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let out=Command::new("node").current_dir(root).args(["--input-type=module","-e",script]).args(args).output().unwrap();
    assert!(out.status.success(),"Node host failed:\n{}\n{}",String::from_utf8_lossy(&out.stdout),String::from_utf8_lossy(&out.stderr));
}
#[test]
fn nested_engine_memory_globals_imports_cross_node_rust_node(){
    let dir=std::env::temp_dir().join(format!("stasis-nested-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let a=dir.join("node.bin");let b=dir.join("rust.bin");
    node(r#"
      import {createEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const bytes=fs.readFileSync('test/fixtures/nested-wasm.wasm');const e=await createEngine({pool:false});
      e.eval('globalThis.log=[];globalThis.m=new WebAssembly.Module(Uint8Array.from('+JSON.stringify([...bytes])+'));globalThis.i=new WebAssembly.Instance(m,{env:{notify(n){log.push(n);return i.exports.reenter(n)+2;}}});globalThis.mem=i.exports.memory');
      assert.deepEqual(e.eval('new Uint8Array(mem.buffer)[0]=47;[i.exports.next(2),i.exports.get(0)]'),[12,47]);
      fs.writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[a.to_str().unwrap()]);
    let bytes=std::fs::read(&a).unwrap();let mut e=restore_engine(&[&bytes],None,host_table(vec![]),system_clock()).unwrap();
    assert_eq!(e.eval("[i.exports.counter.value,i.exports.get(0),i.exports.next(3),log,mem.grow(1),mem.buffer.byteLength]").unwrap(),json!([9,47,15,[9,12],1,131072]));
    assert!(e.eval("i.exports.trap()").unwrap_err().message.contains("RuntimeError"));
    assert!(e.eval("i.exports.spin()").unwrap_err().message.to_lowercase().contains("fuel"));
    e.eval("i.exports.put(8,55)").unwrap();
    std::fs::write(&b,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
      import {restoreEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const e=await restoreEngine(fs.readFileSync(process.argv[1]),{pool:false});
      assert.deepEqual(e.eval('[i.exports.counter.value,i.exports.get(0),i.exports.get(8),mem.buffer.byteLength,i.exports.next(1),log]'),[12,47,55,131072,16,[9,12,13]]);
      e.dispose();
    "#,&[b.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}
