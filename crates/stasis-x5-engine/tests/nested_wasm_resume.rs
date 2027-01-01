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
    assert_eq!(e.eval("[i.exports.counter.value,i.exports.get(0),i.exports.next(3),log,mem.grow(1),mem.buffer.byteLength,i.exports.put.length,i.exports.trap.length]").unwrap(),json!([9,47,15,[9,12],1,131072,2,0]));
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

#[test]
fn elevated_nested_memory_and_table_refs_cross_node_rust_node() {
    let dir=std::env::temp_dir().join(format!("stasis-nested-policy-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let a=dir.join("node.bin");let b=dir.join("rust.bin");
    const LIMIT:usize=32*1024*1024;
    node(r#"
      import {createEngine,createPool,restoreEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const raw=fs.readFileSync('test/fixtures/nested-wasm-table.wasm');
      const e=await createEngine({pool:false,nestedWasmMemoryBytes:32*1024*1024});
      const memoryModule=[0,97,115,109,1,0,0,0,5,6,1,1,0xd2,2,0x80,8,7,10,1,6,109,101,109,111,114,121,2,0];
      e.eval('globalThis.m=new WebAssembly.Module(Uint8Array.from('+JSON.stringify(memoryModule)+'));globalThis.i=new WebAssembly.Instance(m);globalThis.mem=i.exports.memory;new Uint8Array(mem.buffer)[123456]=57;');
      e.eval('globalThis.tm=new WebAssembly.Module(Uint8Array.from('+JSON.stringify([...raw])+'));globalThis.ti=new WebAssembly.Instance(tm);globalThis.t=ti.exports.refs;globalThis.saved=t.get(0);t.set(0,ti.exports.minus)');
      fs.writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[a.to_str().unwrap()]);
    let bytes=std::fs::read(&a).unwrap();
    let denied=restore_engine(&[&bytes],None,host_table(vec![]),system_clock()).err().unwrap();
    assert_eq!(denied.code,"nested-wasm-memory-policy-mismatch");
    let mut e=restore_engine_with_nested_wasm_memory(&[&bytes],None,host_table(vec![]),system_clock(),LIMIT).unwrap();
    assert_eq!(e.eval("[mem.buffer.byteLength,new Uint8Array(mem.buffer)[123456],saved(8),t.get(0)(8),t.get(0)===ti.exports.minus,saved.length]").unwrap(),json!([22151168,57,9,7,true,1]));
    e.eval("new Uint8Array(mem.buffer)[123456]=89;t.grow(1,saved)").unwrap();
    std::fs::write(&b,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
      import {restoreEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const bytes=fs.readFileSync(process.argv[1]);
      await assert.rejects(restoreEngine(bytes,{pool:false}),e=>e.code==='nested-wasm-memory-policy-mismatch');
      const e=await restoreEngine(bytes,{pool:false,nestedWasmMemoryBytes:32*1024*1024});
      assert.deepEqual(e.eval('[mem.buffer.byteLength,new Uint8Array(mem.buffer)[123456],saved(9),t.get(0)(9),t.get(2)===saved]'),[22151168,89,10,8,true]);e.dispose();
    "#,&[b.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn nested_memory_pool_policy_is_explicit() {
    let base=create_base_image_with_nested_wasm_memory(host_table(vec![]),system_clock(),32*1024*1024).unwrap();
    let pool=Pool::new(1,host_table(vec![]),system_clock(),Some(base.clone()));
    assert_eq!(pool.warmup(1).unwrap_err().code,"nested-wasm-memory-policy-mismatch");
    assert_eq!(pool.fork().err().unwrap().code,"nested-wasm-memory-policy-mismatch");
    let pool=Pool::new_with_nested_wasm_memory(1,host_table(vec![]),system_clock(),Some(base),32*1024*1024).unwrap();
    pool.warmup(1).unwrap();
    let mut e=pool.fork().unwrap();
    assert_eq!(e.eval("2+2").unwrap(),json!(4));e.dispose();
}
