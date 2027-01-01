use stasis_x5_engine::*;
use serde_json::json;

#[test]
fn secure_entropy_is_fresh_after_snapshot_forks() {
    let host = host_table(vec![]);
    let mut tab = create_engine(host.clone(), system_clock()).unwrap();
    let original = tab.eval("globalThis.original = crypto.randomUUID()").unwrap();
    assert_eq!(tab.eval("crypto instanceof Crypto").unwrap(),json!(true));
    assert_eq!(tab.eval("try { crypto.getRandomValues(new Float32Array(1)); } catch(e) { e.name; }").unwrap(),json!("TypeMismatchError"));
    assert_eq!(tab.eval("try { crypto.getRandomValues(new Uint8Array(65537)); } catch(e) { e.name; }").unwrap(),json!("QuotaExceededError"));
    let snapshot = tab.snapshot_full();
    let mut a = restore_engine(&[&snapshot], None, host.clone(), system_clock()).unwrap();
    let mut b = restore_engine(&[&snapshot], None, host, system_clock()).unwrap();
    assert_eq!(a.eval("original").unwrap(),original);
    assert_eq!(b.eval("original").unwrap(),original);
    let one = a.eval("crypto.randomUUID()").unwrap();
    let two = b.eval("crypto.randomUUID()").unwrap();
    assert_ne!(one,two);
    assert_ne!(one,original);
    assert_ne!(two,original);
    for value in [one,two] {
        let uuid = value.as_str().unwrap();
        assert_eq!(uuid.len(),36);
        assert_eq!(&uuid[14..15],"4");
        assert!(matches!(&uuid[19..20],"8"|"9"|"a"|"b"));
    }
}
