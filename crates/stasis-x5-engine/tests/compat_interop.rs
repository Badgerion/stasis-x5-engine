use serde_json::json;
use stasis_x5_engine::*;
use std::{path::Path, process::Command};

fn node(script: &str, args: &[&str]) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let output = Command::new("node")
        .current_dir(root)
        .arg("--input-type=module")
        .arg("-e")
        .arg(script)
        .args(args)
        .output()
        .expect("Node is required for the WASM package interop regression");
    assert!(
        output.status.success(),
        "Node host failed:\n{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn shared_guest_module_and_network_state_crosses_node_and_rust() {
    let dir = std::env::temp_dir().join(format!("stasis-host-interop-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let js_to_rust = dir.join("js-to-rust.bin");
    let rust_to_js = dir.join("rust-to-js.bin");

    node(r#"
        import {createEngine} from './src/index.js';
        import {writeFileSync} from 'node:fs';
        const e=await createEngine();
        const source=`
            export let count=10;
            export function bump(){count++}
            globalThis.readCount=()=>count;
            document.getElementById('b').onclick=bump;
            globalThis.result='waiting';
            fetch('/data').then(r=>r.json()).then(v=>globalThis.result=v.answer);
        `;
        e.eval("globalThis.__stasisNetworkConfigure('https://app.example/page','interop-tab'); document.body.innerHTML='<button id=b>Go</button>'");
        e.eval("__stasisRegisterModules("+JSON.stringify({'./entry.js':source})+",'https://app.example/page'); import('https://app.example/entry.js')");
        if(e.eval('readCount()')!==10)throw new Error('ESM did not execute in Node');
        writeFileSync(process.argv[1],e.snapshotFull());
        e.dispose();
    "#, &[js_to_rust.to_str().unwrap()]);

    let bytes=std::fs::read(&js_to_rust).unwrap();
    assert_eq!(decode_header(&bytes).unwrap().engine_abi.as_deref(),Some(ENGINE_ABI));
    let mut e=restore_engine(&[&bytes],None,host_table(vec![]),system_clock()).unwrap();
    assert_eq!(e.eval("readCount()").unwrap(),json!(10));
    assert_eq!(e.eval("result").unwrap(),json!("waiting"));
    let policy=NetworkPolicy::new("https://app.example/page","interop-tab").unwrap();
    let batch=e.drain_network(&policy).unwrap();
    assert_eq!(batch.requests.len(),1);
    let req=&batch.requests[0];
    assert_eq!(req.url,"https://app.example/data");
    assert!(e.complete_network(&policy,req.sequence,Ok(NetworkResponse {
        status:200,status_text:"OK".into(),headers:vec![("content-type".into(),"application/json".into())],
        body:br#"{"answer":42}"#.to_vec(),url:req.url.clone(),redirected:false,
    })).unwrap());
    e.eval("document.getElementById('b').click()").unwrap();
    assert_eq!(e.eval("[readCount(),result]").unwrap(),json!([11,42]));
    std::fs::write(&rust_to_js,e.snapshot_full()).unwrap();

    node(r#"
        import {restoreEngine} from './src/index.js';
        import {readFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await restoreEngine(readFileSync(process.argv[1]));
        assert.deepEqual(e.eval('[readCount(),result]'),[11,42]);
        e.eval("document.getElementById('b').click()");
        assert.deepEqual(e.eval('[readCount(),result]'),[12,42]);
        assert.deepEqual(e.eval('__stasisNetworkPending()'),[]);
        e.dispose();
    "#, &[rust_to_js.to_str().unwrap()]);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
#[cfg(feature = "host-parse")]
fn native_layout_moves_between_node_and_rust_without_losing_geometry_or_listeners() {
    let dir=std::env::temp_dir().join(format!("stasis-layout-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let first=dir.join("js.bin");
    let second=dir.join("rust.bin");
    node(r#"
        import {createEngine} from './src/index.js';
        import {writeFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await createEngine();
        e.loadNativeDocument('<style>body{margin:0}#row{display:flex}</style><div id=row><button id=a style="width:100px;height:30px">A</button><button id=b style="width:80px;height:30px">B</button></div>',{viewport:{width:800,height:500}});
        e.eval("globalThis.a=document.getElementById('a');globalThis.b=document.getElementById('b');globalThis.n=0;a.onclick=()=>{n++;a.style.width=(100+n*140)+'px'}");
        assert.deepEqual(e.eval('[a.getBoundingClientRect().width,b.getBoundingClientRect().x]'),[100,100]);
        writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[first.to_str().unwrap()]);
    let snap=std::fs::read(&first).unwrap();
    let mut e=restore_engine(&[&snap],None,host_table(vec![]),system_clock()).unwrap();
    assert_eq!(e.eval("a.click(); [a.getBoundingClientRect().width,b.getBoundingClientRect().x,a===document.getElementById('a'),n]").unwrap(),json!([240,240,true,1]));
    std::fs::write(&second,e.snapshot_full()).unwrap();
    node(r#"
        import {restoreEngine} from './src/index.js';
        import {readFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await restoreEngine(readFileSync(process.argv[1]));
        assert.deepEqual(e.eval("a.click();[a.getBoundingClientRect().width,b.getBoundingClientRect().x,a===document.getElementById('a'),n]"),[380,380,true,2]);
        e.dispose();
    "#,&[second.to_str().unwrap()]);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
#[cfg(feature = "host-parse")]
fn canvas_bitmap_and_blob_registry_cross_node_rust_node() {
    let dir=std::env::temp_dir().join(format!("stasis-canvas-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let first=dir.join("js.bin");
    let second=dir.join("rust.bin");
    node(r#"
        import {createEngine} from './src/index.js';
        import {writeFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await createEngine({pool:false});
        e.loadNativeDocument('<canvas id="surface" width="12" height="10"></canvas>',{viewport:{width:100,height:100}});
        e.eval("globalThis.surface=document.getElementById('surface');globalThis.ctx=surface.getContext('2d');ctx.translate(2,1);ctx.fillStyle='#ff0000';ctx.fillRect(0,0,3,3);globalThis.objectUrl=URL.createObjectURL(new Blob(['persisted']));");
        assert.deepEqual(e.eval("Array.from(ctx.getImageData(2,1,1,1).data)"),[255,0,0,255]);
        writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[first.to_str().unwrap()]);
    let snap=std::fs::read(&first).unwrap();
    let mut e=restore_engine(&[&snap],None,host_table(vec![]),system_clock()).unwrap();
    assert_eq!(e.eval("[ctx===surface.getContext('2d'),Array.from(ctx.getImageData(2,1,1,1).data),__stasisReadBlobWorker(objectUrl)]").unwrap(),json!([true,[255,0,0,255],"persisted"]));
    assert_eq!(e.eval("ctx.fillStyle='#0000ff';ctx.fillRect(4,4,2,2);Array.from(ctx.getImageData(6,5,1,1).data)").unwrap(),json!([0,0,255,255]));
    e.eval("URL.revokeObjectURL(objectUrl)").unwrap();
    std::fs::write(&second,e.snapshot_full()).unwrap();
    node(r#"
        import {restoreEngine} from './src/index.js';
        import {readFileSync} from 'node:fs';
        import {inflateSync} from 'node:zlib';
        import assert from 'node:assert/strict';
        const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false});
        assert.deepEqual(e.eval("[ctx===surface.getContext('2d'),Array.from(ctx.getImageData(2,1,1,1).data),Array.from(ctx.getImageData(6,5,1,1).data),__stasisReadBlobWorker(objectUrl)]"),[true,[255,0,0,255],[0,0,255,255],null]);
        const png=Buffer.from(e.eval('surface.toDataURL()').split(',')[1],'base64');
        assert.deepEqual([...png.subarray(0,8)],[137,80,78,71,13,10,26,10]);
        assert.equal(png.readUInt32BE(16),12);assert.equal(png.readUInt32BE(20),10);
        let parts=[];
        for(let i=8;i+12<=png.length;){const len=png.readUInt32BE(i),kind=png.subarray(i+4,i+8).toString('ascii');if(kind==='IDAT')parts.push(png.subarray(i+8,i+8+len));i+=len+12;}
        const raw=inflateSync(Buffer.concat(parts));assert.equal(raw.length,(12*4+1)*10);
        // The guest PNG encoder writes filter 0 RGBA scanlines.
        for(let row=0;row<10;row++)assert.equal(raw[row*49],0);
        assert.deepEqual([...raw.subarray(1*49+1+2*4,1*49+1+2*4+4)],[255,0,0,255]);
        assert.deepEqual([...raw.subarray(5*49+1+6*4,5*49+1+6*4+4)],[0,0,255,255]);
        e.dispose();
    "#,&[second.to_str().unwrap()]);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn blob_worker_private_state_and_queued_messages_cross_node_rust_node() {
    let dir=std::env::temp_dir().join(format!("stasis-worker-interop-{}",&std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let first=dir.join("js.bin");
    let second=dir.join("rust.bin");
    node(r#"
        import {createEngine,NetworkPolicy} from './src/index.js';
        import {writeFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await createEngine({pool:false,clock:()=>100});
        e.configureNetwork(new NetworkPolicy('https://app.example/','blob-worker'));
        e.eval(`globalThis.results=[];
          globalThis.url=URL.createObjectURL(new Blob(["let n=0;onmessage=e=>{n+=e.data;postMessage([n,typeof document])}"],{type:'text/javascript'}));
          globalThis.w=new Worker(url);URL.revokeObjectURL(url);
          w.onmessage=e=>results.push(e.data);w.postMessage(3)`);
        assert.deepEqual(e.eval('results'),[]);
        for(let i=0;i<8&&e.eval('results.length')===0;i++)e.tick();
        assert.deepEqual(e.eval('results'),[[3,'undefined']]);
        e.eval('w.postMessage(4)');
        assert.deepEqual(e.eval('results'),[[3,'undefined']]);
        writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[first.to_str().unwrap()]);
    let bytes=std::fs::read(&first).unwrap();
    let host=host_table(vec![]);
    let clock:Clock=std::sync::Arc::new(||100.0);
    let mut e=restore_engine(&[&bytes],None,host,clock).unwrap();
    assert_eq!(e.eval("results").unwrap(),json!([[3,"undefined"]]));
    for _ in 0..8 {
        if e.eval("results.length").unwrap()==json!(2){break;}
        e.eval("__stasisRunTimers()").unwrap();
    }
    assert_eq!(e.eval("results").unwrap(),json!([[3,"undefined"],[7,"undefined"]]));
    e.eval("w.postMessage(2)").unwrap();
    assert_eq!(e.eval("results.length").unwrap(),json!(2));
    std::fs::write(&second,e.snapshot_full()).unwrap();
    node(r#"
        import {restoreEngine} from './src/index.js';
        import {readFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false,clock:()=>100});
        assert.deepEqual(e.eval('results'),[[3,'undefined'],[7,'undefined']]);
        for(let i=0;i<8&&e.eval('results.length')<3;i++)e.tick();
        assert.deepEqual(e.eval('results'),[[3,'undefined'],[7,'undefined'],[9,'undefined']]);
        assert.equal(e.eval('__stasisReadBlobWorker(url)'),null);
        e.eval('w.terminate()');e.dispose();
    "#,&[second.to_str().unwrap()]);
    std::fs::remove_dir_all(dir).unwrap();
}
