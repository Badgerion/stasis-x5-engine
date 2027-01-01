use serde_json::json;
use stasis_x5_engine::*;
use std::{path::Path,process::Command};

fn node(script:&str,args:&[&str]){
    let output=Command::new("node").current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
        .args(["--input-type=module","-e",script]).args(args).output().unwrap();
    assert!(output.status.success(),"Node host failed:\n{}\n{}",String::from_utf8_lossy(&output.stdout),String::from_utf8_lossy(&output.stderr));
}

#[test]
fn upstream_resizable_buffer_and_worker_queue_cross_node_rust_node(){
    let dir=std::env::temp_dir().join(format!("stasis-rab-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let from_node=dir.join("node.bin");let from_rust=dir.join("rust.bin");
    node(r#"
        import {createEngine} from './src/index.js';
        import {writeFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const base='https://rab.example/app/';const e=await createEngine({pool:false,clock:()=>0});
        e.runScripts([],base);
        e.registerModules({[base+'rab.js']:`let state;onmessage=e=>{if(!state){state=e.data;state.t[0]=8;postMessage([state.b.resizable,state.b.maxByteLength,state.t.buffer===state.b,state.f.length,state.t.length]);return}state.b.resize(e.data);postMessage([state.b.byteLength,state.t.length,state.f.length,state.t[0]])};`},base);
        e.eval(`globalThis.b=new ArrayBuffer(6,{maxByteLength:12});globalThis.t=new Uint8Array(b,2);globalThis.f=new Uint8Array(b,2,4);t[0]=2;b.resize(3);globalThis.s=new Set([1,2]);globalThis.events=[];globalThis.w=new Worker('rab.js');w.onmessage=e=>events.push(e.data);globalThis.wb=new ArrayBuffer(6,{maxByteLength:12});const wt=new Uint8Array(wb,2),wf=new Uint8Array(wb,2,4);wt[0]=5;w.postMessage({b:wb,t:wt,f:wf},[wb]);`);
        assert.deepEqual(e.eval('[b.byteLength,t.length,f.length,wb.detached]'),[3,1,0,true]);
        writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[from_node.to_str().unwrap()]);
    let bytes=std::fs::read(&from_node).unwrap();
    let mut r=restore_engine(&[&bytes],None,host_table(vec![]),system_clock()).unwrap();
    assert_eq!(r.eval("[b.resizable,b.maxByteLength,t.buffer===b,f.buffer===b,t.length,f.length,t[0],wb.detached]").unwrap(),json!([true,12,true,true,1,0,2,true]));
    assert_eq!(r.eval("b.resize(8);[t.length,f.length,...t,...s.union(new Set([3]))]").unwrap(),json!([6,4,2,0,0,0,0,0,1,2,3]));
    for _ in 0..5 { r.tick().unwrap(); }
    assert_eq!(r.eval("events").unwrap(),json!([[true,12,true,4,4]]));
    r.eval("w.postMessage(10)").unwrap(); // leave the second real transfer task queued
    std::fs::write(&from_rust,r.snapshot_full()).unwrap();r.dispose();
    node(r#"
        import {restoreEngine} from './src/index.js';import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
        const r=await restoreEngine(readFileSync(process.argv[1]),{pool:false,clock:()=>0});
        assert.deepEqual(r.eval('[b.resizable,b.byteLength,t.buffer===b,f.buffer===b,t.length,f.length,t[0]]'),[true,8,true,true,6,4,2]);
        for(let i=0;i<5;i++)r.tick();assert.deepEqual(r.eval('events[1]'),[10,8,4,8]);
        r.eval('w.postMessage(5)');for(let i=0;i<5;i++)r.tick();assert.deepEqual(r.eval('events[2]'),[5,3,0,8]);r.dispose();
    "#,&[from_rust.to_str().unwrap()]);
    std::fs::remove_dir_all(dir).unwrap();
}
