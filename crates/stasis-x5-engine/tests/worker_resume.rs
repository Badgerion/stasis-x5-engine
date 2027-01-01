use serde_json::json;
use stasis_x5_engine::*;
use std::{path::Path, process::Command, sync::{Arc, atomic::{AtomicU64,Ordering}}};

const URL: &str = "https://worker.example/app/";
fn setup(e: &mut Engine) {
    e.eval("__stasisRunScripts([], 'https://worker.example/app/')").unwrap();
}
fn tick(e: &mut Engine, times: usize) {
    for _ in 0..times { e.tick().unwrap(); }
}
fn node(script:&str,args:&[&str]) {
    let root=Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let out=Command::new("node").current_dir(root).args(["--input-type=module","-e",script]).args(args).output().unwrap();
    assert!(out.status.success(),"Node host failed:\n{}\n{}",String::from_utf8_lossy(&out.stdout),String::from_utf8_lossy(&out.stderr));
}

#[test]
fn worker_state_and_timer_resume_after_rust_checkpoint() {
    let time=Arc::new(AtomicU64::new(100));
    let t=time.clone();
    let clock:Clock=Arc::new(move ||t.load(Ordering::SeqCst) as f64);
    let mut e=create_engine(host_table(vec![]),clock.clone()).unwrap();
    setup(&mut e);
    e.eval(r#"
        globalThis.events=[];globalThis.secret=42;
        __stasisRegisterModules({'./worker.js': 'let counter=10; postMessage([typeof document,typeof secret]); onmessage=e=>{const count=++counter;setTimeout(()=>postMessage([count,e.data]),25)};'},location.href);
        globalThis.worker=new Worker('./worker.js');worker.onmessage=e=>events.push(e.data);worker.postMessage('before');
    "#).unwrap();
    tick(&mut e,2);
    assert_eq!(e.eval("events").unwrap(),json!([["undefined","undefined"]]));
    e.eval("worker.postMessage('queued')").unwrap();
    let snapshot=e.snapshot_full();
    e.dispose();
    let mut restored=restore_engine(&[&snapshot],None,host_table(vec![]),clock).unwrap();
    tick(&mut restored,3);
    assert_eq!(restored.eval("events").unwrap(),json!([["undefined","undefined"]]));
    time.store(130,Ordering::SeqCst);
    tick(&mut restored,5);
    assert_eq!(restored.eval("events").unwrap(),json!([["undefined","undefined"],[11,"before"],[12,"queued"]]));
    restored.eval("worker.postMessage('after')").unwrap();
    tick(&mut restored,3);
    time.store(170,Ordering::SeqCst);
    tick(&mut restored,4);
    assert_eq!(restored.eval("events.at(-1)").unwrap(),json!([13,"after"]));
}

#[test]
fn real_worker_module_graph_and_queued_transfer_cross_node_rust_node() {
    let dir=std::env::temp_dir().join(format!("stasis-worker-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let js_to_rust=dir.join("js-to-rust.bin");let rust_to_js=dir.join("rust-to-js.bin");
    node(r#"
       import {createEngine} from './src/index.js';
       import {writeFileSync} from 'node:fs';
       import assert from 'node:assert/strict';
       const e=await createEngine({clock:()=>100});
       e.runScripts([],'https://worker.example/app/');
       e.registerModules({'https://worker.example/app/worker.js':
         "import {initial} from './dep.js';let n=initial;onmessage=({data:x})=>{const count=++n;setTimeout(()=>{x[0]+=count;postMessage(x,[x.buffer]);},20)}",
         'https://worker.example/app/dep.js':"export const initial=3;"},'https://worker.example/app/');
       e.eval("globalThis.results=[];globalThis.w=new Worker('worker.js',{type:'module'});w.onmessage=e=>results.push(e.data);globalThis.buf=new Uint8Array([10]);w.postMessage(buf,[buf.buffer])");
       assert.equal(e.eval('buf.byteLength'),0);
       // Snapshot BEFORE module startup and native delivery. Both source and
       // transferred graph are already queued in isolated guest state.
       writeFileSync(process.argv[1],e.snapshotFull());
       e.dispose();
    "#,&[js_to_rust.to_str().unwrap()]);
    let time=Arc::new(AtomicU64::new(100));let t=time.clone();
    let clock:Clock=Arc::new(move||t.load(Ordering::SeqCst) as f64);
    let bytes=std::fs::read(&js_to_rust).unwrap();
    let mut r=restore_engine(&[&bytes],None,host_table(vec![]),clock).unwrap();
    tick(&mut r,5);
    assert_eq!(r.eval("results.length").unwrap(),json!(0));
    time.store(130,Ordering::SeqCst);tick(&mut r,5);
    assert_eq!(r.eval("Array.from(results[0])").unwrap(),json!([14]));
    assert_eq!(r.eval("results[0] instanceof Uint8Array").unwrap(),json!(true));
    r.eval("globalThis.two=new Uint8Array([20]);w.postMessage(two,[two.buffer])").unwrap();
    assert_eq!(r.eval("two.byteLength").unwrap(),json!(0));
    tick(&mut r,2); // second worker message consumed, captured timer pending
    std::fs::write(&rust_to_js,r.snapshot_full()).unwrap();
    r.dispose();
    node(r#"
        import {restoreEngine} from './src/index.js';
        import {readFileSync} from 'node:fs';
        import assert from 'node:assert/strict';
        let time=160;const e=await restoreEngine(readFileSync(process.argv[1]),{clock:()=>time});
        for(let i=0;i<6;i++)e.tick();
        assert.deepEqual(e.eval("results.map(x=>Array.from(x))"),[[14],[25]]);
        e.eval("w.postMessage(new Uint8Array([30]))");for(let i=0;i<3;i++)e.tick();
        time=190;for(let i=0;i<4;i++)e.tick();
        assert.deepEqual(e.eval("results.map(x=>Array.from(x))"),[[14],[25],[36]]);
        e.dispose();
    "#,&[rust_to_js.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn worker_source_and_io_cannot_cross_main_origin_or_host_boundary() {
    use std::sync::Mutex;
    let calls=Arc::new(Mutex::new(Vec::new()));let recorded=calls.clone();
    let host=host_table(vec![
        ("__stasisResolveModuleSource".to_owned(),Arc::new(move |args:&[serde_json::Value]| {
            let url=args[0].as_str().unwrap_or_default();
            recorded.lock().unwrap().push(url.to_owned());
            Ok(if url==format!("{URL}worker.js"){
                json!("onmessage=async()=>{let a;try{await fetch('/api')}catch(e){a=e.name};let b;try{await import('https://bad.example/mod.js')}catch(e){b=e.name};postMessage([a,b,typeof secretHost]);}")
            }else{serde_json::Value::Null})
        }) as HostFn),
        ("secretHost".to_owned(),Arc::new(|_:&[serde_json::Value]|Ok(json!(42))) as HostFn)
    ]);
    let mut e=create_engine(host,system_clock()).unwrap();
    setup(&mut e);
    e.eval("globalThis.results=[];globalThis.w=new Worker('worker.js');w.onmessage=e=>results.push(e.data);w.postMessage(1)").unwrap();
    tick(&mut e,5);
    assert_eq!(e.eval("results").unwrap(),json!([["NotSupportedError","TypeError","undefined"]]));
    assert_eq!(*calls.lock().unwrap(),vec![format!("{URL}worker.js")]);
}

#[test]
fn local_message_channel_queue_cross_node_rust_node() {
    let dir=std::env::temp_dir().join(format!("stasis-channel-interop-{}",std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let a=dir.join("js-to-rust.bin");let b=dir.join("rust-to-js.bin");
    node(r#"
       import {createEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
       const e=await createEngine({clock:()=>12345,pool:false});
       e.eval("globalThis.started=new MessageChannel;globalThis.paused=new MessageChannel;globalThis.log=[];globalThis.saved=started.port2;started.port2.onmessage=e=>log.push([Array.from(e.data),e.target===saved]);paused.port2.addEventListener('message',e=>log.push(e.data));globalThis.buf=new Uint8Array([42]);started.port1.postMessage(buf,[buf.buffer]);paused.port1.postMessage('paused')");
       assert.deepEqual(e.eval('[buf.byteLength,log.length]'),[0,0]);
       fs.writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,&[a.to_str().unwrap()]);
    let bytes=std::fs::read(&a).unwrap();
    let mut r=restore_engine(&[&bytes],None,host_table(vec![]),Arc::new(||0.0)).unwrap();
    tick(&mut r,2);
    assert_eq!(r.eval("log").unwrap(),json!([[[42],true]]));
    r.eval("paused.port2.start();started.port1.postMessage(new Uint8Array([43]))").unwrap();
    std::fs::write(&b,r.snapshot_full()).unwrap();r.dispose();
    node(r#"
       import {restoreEngine} from './src/index.js';import fs from 'node:fs';import assert from 'node:assert/strict';
       const e=await restoreEngine(fs.readFileSync(process.argv[1]),{clock:()=>0,pool:false});
       assert.deepEqual(e.eval('log'),[[[42],true]]);assert.equal(e.eval('started.port2===saved'),true);
       e.tick();assert.deepEqual(e.eval('log.at(-1)'),'paused');
       e.tick();assert.deepEqual(e.eval('log.at(-1)'),[[43],true]);
       e.eval('started.port1.postMessage(new Uint8Array([44]))');e.tick();
       assert.deepEqual(e.eval('log.at(-1)'),[[44],true]);e.dispose();
    "#,&[b.to_str().unwrap()]);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn bounded_worker_pressure_preserves_microtask_order_in_rust_after_checkpoint() {
    let clock:Clock=Arc::new(||0.0);
    let mut e=create_engine(host_table(vec![]),clock.clone()).unwrap();
    setup(&mut e);
    e.eval(r#"
        __stasisRegisterModules({'./pressure.js':"onmessage=({data})=>{postMessage([data,'direct']);Promise.resolve().then(()=>postMessage([data,'microtask']));}"},location.href);
        globalThis.events=[];globalThis.w=new Worker('./pressure.js');w.onmessage=e=>events.push(e.data);
        for(let i=0;i<80;i++)w.postMessage(i);
    "#).unwrap();
    assert_eq!(e.eval("events.length").unwrap(),json!(0));
    let snapshot=e.snapshot_full();e.dispose();
    let mut r=restore_engine(&[&snapshot],None,host_table(vec![]),clock).unwrap();
    let work=r.tick().unwrap().as_i64().unwrap();
    assert!(work>1&&work<=18,"bounded pressure checkpoints: {work}");
    for _ in 0..220 {
        if r.eval("events.length").unwrap()==json!(160){break;}
        r.tick().unwrap();
    }
    let expected:Vec<_>=(0..80).flat_map(|i|[json!([i,"direct"]),json!([i,"microtask"])]).collect();
    assert_eq!(r.eval("events").unwrap(),json!(expected));
    assert_eq!(r.eval("typeof stasis_worker_pressure").unwrap(),json!("undefined"));
}

#[test]
fn parent_promise_burst_preserves_rust_eval_and_worker_fifo() {
    let clock:Clock=Arc::new(||0.0);
    let mut e=create_engine(host_table(vec![]),clock.clone()).unwrap();
    setup(&mut e);
    e.eval(r#"
        __stasisRegisterModules({'./jobs.js':"onmessage=({data:i})=>{postMessage([i,'direct']);Promise.resolve().then(()=>postMessage([i,'microtask']));}"},location.href);
        globalThis.events=[];globalThis.jobs=[];globalThis.w=new Worker('./jobs.js');w.onmessage=e=>events.push(e.data);
    "#).unwrap();
    e.tick().unwrap();
    e.eval("for(let i=0;i<140;i++)Promise.resolve().then(()=>{jobs.push(i);w.postMessage(i)})").unwrap();
    assert_eq!(e.eval("jobs").unwrap(),json!((0..140).collect::<Vec<_>>()));
    assert_eq!(e.eval("events.length").unwrap(),json!(0));
    let image=e.snapshot_full();e.dispose();
    let mut r=restore_engine(&[&image],None,host_table(vec![]),clock).unwrap();
    for _ in 0..350 {
        if r.eval("events.length").unwrap()==json!(280){break;}
        r.tick().unwrap();
    }
    let expected:Vec<_>=(0..140).flat_map(|i|[json!([i,"direct"]),json!([i,"microtask"])]).collect();
    assert_eq!(r.eval("events").unwrap(),json!(expected));
}

#[test]
fn default_rust_guest_hides_native_raster_in_main_and_worker_across_restore() {
    let clock:Clock=Arc::new(||100.0);
    let mut e=create_engine(host_table(vec![]),clock.clone()).unwrap();setup(&mut e);
    assert_eq!(e.eval("typeof globalThis.__stasisNativeWebGLSampleColor").unwrap(),json!("undefined"));
    e.eval(r#"__stasisRegisterModules({'./private.js':'postMessage(typeof globalThis.__stasisNativeWebGLSampleColor);onmessage=()=>postMessage(typeof globalThis.__stasisNativeWebGLSampleColor)'},location.href);globalThis.privateValues=[];globalThis.privateWorker=new Worker('./private.js');privateWorker.onmessage=e=>privateValues.push(e.data);"#).unwrap();
    tick(&mut e,3);assert_eq!(e.eval("privateValues").unwrap(),json!(["undefined"]));
    e.eval("privateWorker.postMessage('cold')").unwrap();let image=e.snapshot_full();e.dispose();
    let mut r=restore_engine(&[&image],None,host_table(vec![]),clock).unwrap();tick(&mut r,3);
    assert_eq!(r.eval("typeof globalThis.__stasisNativeWebGLSampleColor").unwrap(),json!("undefined"));
    assert_eq!(r.eval("privateValues").unwrap(),json!(["undefined","undefined"]));
}
