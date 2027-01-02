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

#[test]
fn typed_import_adapter_destination_table_cross_node_rust_node(){
    let dir=std::env::temp_dir().join(format!("stasis-nested-adapter-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let a=dir.join("node.bin");let b=dir.join("rust.bin");
    node(r#"
      import {createEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const section=(id,payload)=>[id,payload.length,...payload],name=s=>[s.length,...Buffer.from(s)];
      const target=[0,97,115,109,1,0,0,0,...section(1,[2,96,1,127,1,127,96,2,127,127,1,127]),...section(3,[2,0,1]),...section(4,[1,112,1,2,4]),...section(5,[1,0,1]),...section(7,[4,...name('plus'),0,0,...name('dispatch'),0,1,...name('refs'),1,0,...name('memory'),2,0]),...section(10,[2,7,0,32,0,65,1,106,11,9,0,32,1,32,0,17,0,0,11])];
      const adapter=[0,97,115,109,1,0,0,0,1,6,1,96,1,127,1,127,2,7,1,1,101,1,102,0,0,7,5,1,1,102,0,0];
      const e=await createEngine({pool:false});
      e.eval('globalThis.i=new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from('+JSON.stringify(target)+')));globalThis.count=0;globalThis.a=new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from('+JSON.stringify(adapter)+')),{e:{f:n=>{count++;new Uint8Array(i.exports.memory.buffer)[0]=n;return i.exports.plus(n)+count}}}).exports.f;i.exports.refs.set(0,a)');
      assert.deepEqual(e.eval('[i.exports.refs.get(0)===a,i.exports.dispatch(0,7),count,new Uint8Array(i.exports.memory.buffer)[0]]'),[true,9,1,7]);
      fs.writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[a.to_str().unwrap()]);
    let bytes=std::fs::read(&a).unwrap();let mut e=restore_engine(&[&bytes],None,host_table(vec![]),system_clock()).unwrap();
    assert_eq!(e.eval("[i.exports.refs.get(0)===a,i.exports.dispatch(0,8),count,new Uint8Array(i.exports.memory.buffer)[0]]").unwrap(),json!([true,11,2,8]));
    std::fs::write(&b,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
      import {restoreEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const e=await restoreEngine(fs.readFileSync(process.argv[1]),{pool:false});
      assert.deepEqual(e.eval('[i.exports.refs.get(0)===a,i.exports.dispatch(0,9),count,new Uint8Array(i.exports.memory.buffer)[0]]'),[true,13,3,9]);
      e.dispose();
    "#,&[b.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn imported_memory_and_large_profile_cross_node_rust_node() {
    let dir=std::env::temp_dir().join(format!("stasis-owned-memory-profile-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let a=dir.join("node.bin"); let b=dir.join("rust.bin");
    node(r#"
      import {createEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const e=await createEngine({pool:false,maxGuestMemoryBytes:512*1024*1024,experimentalLargeNestedWasm:true});
      const raw=[0,97,115,109,1,0,0,0,2,13,1,3,101,110,118,1,109,2,1,1,128,128,4,7,5,1,1,109,2,0];
      e.eval('globalThis.mem=new WebAssembly.Memory({initial:1,maximum:65536});globalThis.old=new Uint8Array(mem.buffer);old[23]=47;globalThis.m=new WebAssembly.Module(Uint8Array.from('+JSON.stringify(raw)+'));globalThis.i=new WebAssembly.Instance(m,{env:{m:mem}})');
      assert.deepEqual(e.eval('[i.exports.m===mem,old.buffer===mem.buffer,old[23]]'),[true,true,47]);
      fs.writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[a.to_str().unwrap()]);
    let bytes=std::fs::read(&a).unwrap();
    let denied=restore_engine(&[&bytes],None,host_table(vec![]),system_clock()).err().unwrap();
    assert_eq!(denied.code,"nested-wasm-large-policy-mismatch");
    let limits=GuestResourceLimits{max_guest_memory_bytes:512*1024*1024,experimental_large_nested_wasm:true,..Default::default()};
    let mut e=restore_engine_with_limits(&[&bytes],None,host_table(vec![]),system_clock(),limits).unwrap();
    assert_eq!(e.eval("[i.exports.m===mem,old.buffer===mem.buffer,old[23],mem.grow(1),old.byteLength,mem.buffer.byteLength]").unwrap(),json!([true,true,47,1,0,131072]));
    e.eval("new Uint8Array(mem.buffer)[25]=59").unwrap();
    std::fs::write(&b,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
      import {restoreEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const bytes=fs.readFileSync(process.argv[1]);
      await assert.rejects(restoreEngine(bytes,{pool:false}),e=>e.code==='nested-wasm-large-policy-mismatch');
      const e=await restoreEngine(bytes,{pool:false,maxGuestMemoryBytes:512*1024*1024,experimentalLargeNestedWasm:true});
      assert.deepEqual(e.eval('[i.exports.m===mem,old.byteLength,mem.buffer.byteLength,new Uint8Array(mem.buffer)[23],new Uint8Array(mem.buffer)[25]]'),[true,0,131072,47,59]);e.dispose();
    "#,&[b.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}


#[test]
fn legacy_wabt_execution_cross_node_rust_node() {
    let dir=std::env::temp_dir().join(format!("stasis-legacy-wabt-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap(); let a=dir.join("node.bin");let b=dir.join("rust.bin");
    node(r#"
      import {createEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const raw=[0,97,115,109,1,0,0,0,1,10,2,96,1,127,1,127,96,1,127,0,2,24,2,3,101,110,118,1,102,0,0,3,101,110,118,6,109,101,109,111,114,121,2,1,1,4,3,2,1,0,13,3,1,0,1,7,16,2,3,114,117,110,0,1,6,109,101,109,111,114,121,2,0,10,25,1,23,0,65,0,32,0,16,0,54,2,0,6,127,32,0,8,0,7,0,65,1,106,11,11];
      const e=await createEngine({pool:false,maxGuestMemoryBytes:768*1024*1024,experimentalLargeNestedWasm:true,experimentalLegacyNestedWasm:true,experimentalLegacyNestedWasmExecution:true});
      e.eval('globalThis.log=[];globalThis.mem=new WebAssembly.Memory({initial:1,maximum:4});globalThis.m=new WebAssembly.Module(Uint8Array.from('+JSON.stringify(raw)+'));globalThis.i=new WebAssembly.Instance(m,{env:{memory:mem,f(n){log.push(n);if(n<0)throw Infinity;return n*2}}})');
      assert.deepEqual(e.eval('[i.exports.run(17),new Int32Array(mem.buffer)[0],i.exports.memory===mem,log]'),[18,34,true,[17]]);
      fs.writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[a.to_str().unwrap()]);
    let bytes=std::fs::read(&a).unwrap();
    let mut limits=GuestResourceLimits{max_guest_memory_bytes:768*1024*1024,experimental_large_nested_wasm:true,experimental_legacy_nested_wasm:true,..Default::default()};
    assert_eq!(restore_engine_with_limits(&[&bytes],None,host_table(vec![]),system_clock(),limits).err().unwrap().code,"nested-wasm-legacy-execution-policy-mismatch");
    limits.experimental_legacy_nested_wasm_execution=true;
    let mut e=restore_engine_with_limits(&[&bytes],None,host_table(vec![]),system_clock(),limits).unwrap();
    assert_eq!(e.eval("[i.exports.memory===mem,i.exports.run(19),new Int32Array(mem.buffer)[0],log]").unwrap(),json!([true,20,38,[17,19]]));
    assert_eq!(e.eval("(()=>{try{i.exports.run(-1)}catch(x){return x===Infinity}})()").unwrap(),json!(true));
    e.eval("new Int32Array(mem.buffer)[1]=71").unwrap();std::fs::write(&b,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
      import {restoreEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const e=await restoreEngine(fs.readFileSync(process.argv[1]),{pool:false,maxGuestMemoryBytes:768*1024*1024,experimentalLargeNestedWasm:true,experimentalLegacyNestedWasm:true,experimentalLegacyNestedWasmExecution:true});
      assert.deepEqual(e.eval('[i.exports.memory===mem,new Int32Array(mem.buffer)[0],new Int32Array(mem.buffer)[1],i.exports.run(21),log]'),[true,38,71,22,[17,19,-1,21]]);e.dispose();
    "#,&[b.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}
