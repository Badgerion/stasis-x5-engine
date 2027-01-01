use serde_json::json;
use stasis_x5_engine::*;
use std::sync::Arc;

#[test]
fn deep_recursion_and_interrupted_execution_are_recoverable() {
    let clock: Clock = Arc::new(|| 0.0);
    let mut e = create_engine(host_table(vec![]), clock.clone()).unwrap();
    e.eval("globalThis.retained=17; function descend(n){return n===0?1:descend(n-1)+1}").unwrap();
    assert_eq!(e.eval("descend(256)").unwrap(), json!(257));
    let overflow = e.eval("descend(100000)").unwrap_err();
    assert_eq!(overflow.code, "guest-error");
    assert!(overflow.message.contains("stack overflow"), "{overflow}");
    assert!(!e.poisoned());
    assert_eq!(e.eval("retained").unwrap(), json!(17));
    let snapshot=e.snapshot_full();
    let mut r=restore_engine(&[&snapshot], None, host_table(vec![]), clock).unwrap();
    assert_eq!(r.eval("descend(320)").unwrap(),json!(321));
    assert!(r.eval("descend(100000)").unwrap_err().message.contains("stack overflow"));
    assert!(r.eval("while(true){}").unwrap_err().message.contains("interrupted"));
    assert_eq!(r.eval("++retained").unwrap(), json!(18));
}

#[test]
fn host_trap_drops_pooled_instance() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let fail=Arc::new(AtomicBool::new(false));
    let f=fail.clone();
    let clock: Clock=Arc::new(move || if f.load(Ordering::SeqCst) {
        panic!("clock trap fixture")
    } else { 12.0 });
    let pool=Pool::new(1, host_table(vec![]), clock, None);
    pool.warmup(1).unwrap();
    let mut e=pool.fork().unwrap();
    fail.store(true,Ordering::SeqCst);
    assert_eq!(e.eval("__stasisNow()").unwrap_err().code, "guest-trap");
    assert!(e.poisoned());
    assert_eq!(e.eval("1").unwrap_err().code, "guest-trap");
    assert_eq!(e.snapshot_incremental(&[]).unwrap_err().code, "guest-trap");
    assert_eq!(e.try_snapshot_full().unwrap_err().code,"guest-trap");
    assert_eq!(e.try_snapshot().unwrap_err().code,"guest-trap");
    e.dispose();
    fail.store(false,Ordering::SeqCst);
    let mut healthy=pool.fork().unwrap();
    assert_eq!(healthy.eval("__stasisNow()").unwrap(),json!(12));
    assert!(!healthy.poisoned());
    assert_eq!(pool.stats().fallbacks,1, "poisoned instance must not return to checkout pool");
}

#[test]
fn rejection_diagnostics_survive_snapshot_and_exclude_handled_promises() {
    let mut e=create_engine(host_table(vec![]),system_clock()).unwrap();
    e.eval("globalThis.p=Promise.reject(new Error('persist')); Promise.reject('handled').catch(()=>{})").unwrap();
    let snapshot=e.snapshot_full();
    let mut r=restore_engine(&[&snapshot],None,host_table(vec![]),system_clock()).unwrap();
    assert_eq!(r.eval("__stasisTakeUnhandledRejections().rejections.map(x=>[x.promise===p,x.reason.message])").unwrap(),json!([[true,"persist"]]));
    assert_eq!(r.eval("__stasisTakeUnhandledRejections().rejections.length").unwrap(),json!(0));
}

#[test]
fn host_response_limit_rejects_oversized_json_and_preserves_engine() {
    use std::sync::atomic::{AtomicUsize,Ordering};
    let calls=std::sync::Arc::new(AtomicUsize::new(0));
    let captured=calls.clone();
    let host=host_table(vec![
        ("tooLarge".into(),std::sync::Arc::new(move |_|{captured.fetch_add(1,Ordering::Relaxed);Ok(serde_json::json!("x".repeat(64*1024*1024)))})),
        ("small".into(),std::sync::Arc::new(|_|Ok(serde_json::json!(42)))),
    ]);
    let mut engine=create_engine(host,system_clock()).unwrap();
    let error=engine.eval("tooLarge()").unwrap_err();
    assert!(error.message.contains("host response size invalid"),"{error}");
    assert_eq!(calls.load(Ordering::Relaxed),1);
    assert!(!engine.poisoned());
    assert_eq!(engine.eval("small()").unwrap(),serde_json::json!(42));
}

#[test]
fn host_registration_rejects_ambiguous_names_and_reserved_native_capabilities(){
    let f:HostFn=Arc::new(|_|Ok(json!(1)));
    for name in ["bad\0name","__stasisNow","__stasisNativeLayout","__stasisRandomBytes"]{
        let result=create_engine(host_table(vec![(name.into(),f.clone())]),system_clock());
        assert!(matches!(result,Err(e) if e.code=="guest-init"),"accepted forbidden name {name:?}");
    }
    let result=create_engine(host_table(vec![("duplicate".into(),f.clone()),("duplicate".into(),f)]),system_clock());
    assert!(matches!(result,Err(e) if e.code=="guest-init"));
}

#[test]
fn panicking_application_host_callback_retires_its_pooled_store(){
    use std::sync::atomic::{AtomicBool,Ordering};
    let fail=Arc::new(AtomicBool::new(false));let flag=fail.clone();
    let f:HostFn=Arc::new(move |_|{if flag.load(Ordering::SeqCst){panic!("application callback fixture")};Ok(json!(42))});
    let pool=Pool::new(1,host_table(vec![("callback".into(),f)]),system_clock(),None);
    pool.warmup(1).unwrap();let mut e=pool.fork().unwrap();
    assert_eq!(e.eval("callback()").unwrap(),json!(42));
    fail.store(true,Ordering::SeqCst);
    assert_eq!(e.eval("callback()").unwrap_err().code,"guest-trap");
    assert!(e.poisoned());assert_eq!(pool.stats().retained,0);
    e.dispose();fail.store(false,Ordering::SeqCst);
    pool.warmup(1).unwrap();let mut healthy=pool.fork().unwrap();
    assert_eq!(healthy.eval("callback()").unwrap(),json!(42));healthy.dispose();
    assert_eq!(pool.stats().retained,1);
}
