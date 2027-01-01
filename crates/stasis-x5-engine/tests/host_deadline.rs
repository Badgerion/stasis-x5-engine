use serde_json::json;
use stasis_x5_engine::*;
use std::sync::Arc;
use std::time::{Duration, Instant};

fn deadline(ms: u64) -> GuestExecutionPolicy {
    GuestExecutionPolicy::EpochDeadline(Duration::from_millis(ms))
}

#[test]
fn deadline_discards_pooled_guest_and_restores_prior_checkpoint() {
    let host = host_table(vec![]);
    // A frozen browser clock cannot defeat the monotonic native deadline.
    let clock: Clock = Arc::new(|| 0.0);
    let base = create_base_image(host.clone(), clock.clone()).unwrap();
    let pool = Pool::new_with_execution_policy(
        1, host.clone(), clock.clone(), Some(base.clone()),
        GuestResourceLimits::default(), deadline(100),
    ).unwrap();
    pool.warmup(1).unwrap();
    let mut guest = pool.fork().unwrap();
    guest.eval("globalThis.next=(()=>{let x=17;return ()=>++x})();").unwrap();
    assert_eq!(guest.eval("next()").unwrap(), json!(18));
    let saved = guest.try_snapshot_full().unwrap();

    // A healthy idle period must not consume the next operation's budget.
    std::thread::sleep(Duration::from_millis(160));
    assert_eq!(guest.eval("next()").unwrap(), json!(19));
    let started = Instant::now();
    let error = guest.eval("next(); while(true){}").unwrap_err();
    assert_eq!(error.code, "guest-deadline", "{error}");
    assert!(started.elapsed() < Duration::from_secs(5));
    assert!(guest.poisoned());
    assert_eq!(guest.try_snapshot_full().unwrap_err().code, "guest-trap");
    assert_eq!(guest.eval("1").unwrap_err().code, "guest-trap");
    assert_eq!(pool.stats().retained, 0);
    assert_eq!(pool.stats().idle, 0);
    guest.dispose();
    assert_eq!(pool.stats().checkins, 0);

    // Same guest ABI/image, independently selected trusted deadline.
    let mut restored = restore_engine_with_execution_policy(
        &[&saved], None, host, clock, GuestResourceLimits::default(), deadline(500),
    ).unwrap();
    assert_eq!(restored.eval("next()").unwrap(), json!(19));
    restored.eval("setTimeout(()=>{while(true){}},0)").unwrap();
    assert_eq!(restored.tick().unwrap_err().code, "guest-deadline");
    assert!(restored.poisoned());
}

#[test]
fn native_host_callback_is_not_preempted_but_late_result_is_rejected() {
    let host = host_table(vec![("slowHost".into(), Arc::new(|_| {
        std::thread::sleep(Duration::from_millis(250));
        Ok(json!(41))
    }))]);
    let clock = system_clock();
    let checkpoint = create_base_image(host.clone(), clock.clone()).unwrap();
    let mut guest = restore_engine_with_execution_policy(
        &[&checkpoint], None, host, clock, GuestResourceLimits::default(), deadline(100),
    ).unwrap();
    let started = Instant::now();
    let error = guest.eval("slowHost()+1").unwrap_err();
    assert!(started.elapsed() >= Duration::from_millis(250), "Rust host callback was assumed preemptible");
    assert_eq!(error.code, "guest-deadline");
    assert!(guest.poisoned());
}

#[test]
fn policy_validation_and_recoverable_guest_exception() {
    let host = host_table(vec![]);
    let clock = system_clock();
    let invalid = create_engine_with_execution_policy(host.clone(), clock.clone(), GuestResourceLimits::default(), deadline(0));
    assert!(matches!(invalid, Err(e) if e.code == "guest-deadline-policy"));
    let mut guest = create_engine_with_execution_policy(host, clock, GuestResourceLimits::default(), deadline(2000)).unwrap();
    assert_eq!(guest.eval("throw Error('recoverable')").unwrap_err().code, "guest-error");
    assert!(!guest.poisoned());
    assert_eq!(guest.eval("42").unwrap(), json!(42));
}
