use serde_json::json;
use stasis_x5_engine::*;
use std::{path::Path,process::Command,sync::Arc};

fn node(script:&str,args:&[&str]){
    let root=Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let out=Command::new("node").current_dir(root).args(["--input-type=module","-e",script]).args(args).output().unwrap();
    assert!(out.status.success(),"Node host failed:\n{}\n{}",String::from_utf8_lossy(&out.stdout),String::from_utf8_lossy(&out.stderr));
}

#[test]
fn native_date_clock_cross_node_rust_node(){
    let dir=std::env::temp_dir().join(format!("stasis-date-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let a=dir.join("date-node.bin");let b=dir.join("date-rust.bin");
    node(r#"
      import {createEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const e=await createEngine({pool:false,clock:()=>1700000000123});
      assert.deepEqual(e.eval('globalThis.first=new Date();[Date.now(),first.getTime(),first.toISOString()]'),[1700000000123,1700000000123,'2023-11-14T22:13:20.123Z']);
      fs.writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[a.to_str().unwrap()]);
    let bytes=std::fs::read(&a).unwrap();
    let mut e=restore_engine(&[&bytes],None,host_table(vec![]),Arc::new(||1700000000456.0)).unwrap();
    assert_eq!(e.eval("globalThis.second=new Date();[Date.now(),second.getTime(),first.getTime(),second.toISOString()]").unwrap(),json!([1700000000456u64,1700000000456u64,1700000000123u64,"2023-11-14T22:13:20.456Z"]));
    std::fs::write(&b,e.snapshot_full()).unwrap();e.dispose();
    node(r#"
      import {restoreEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
      const e=await restoreEngine(fs.readFileSync(process.argv[1]),{pool:false,clock:()=>1700000000789});
      assert.deepEqual(e.eval('[Date.now(),new Date().getTime(),first.getTime(),second.getTime()]'),[1700000000789,1700000000789,1700000000123,1700000000456]);
      e.dispose();
    "#,&[b.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}
