use serde_json::json;
use stasis_x5_engine::*;

#[test]
fn bounded_console_assertion_and_clear_survive_native_restore() {
    let host=host_table(vec![]);
    let mut e=create_engine(host.clone(),system_clock()).unwrap();
    e.eval(r#"globalThis.assertion=console.assert.bind(console);globalThis.clear=console.clear.bind(console);console.log('first');assertion(true,'ignored');assertion(false,'value %s','bad');"#).unwrap();
    assert_eq!(e.eval("__stasisReadConsoleLog()").unwrap(),json!({"records":[{"level":"log","message":"first"},{"level":"error","message":"Assertion failed: value bad"}],"cleared":0,"dropped":0}));
    let snap=e.snapshot_full();
    drop(e);
    let mut e=restore_engine(&[&snap],None,host,system_clock()).unwrap();
    assert_eq!(e.eval("clear();assertion(false,'continued');__stasisReadConsoleLog()").unwrap(),json!({"records":[{"level":"error","message":"Assertion failed: continued"}],"cleared":1,"dropped":0}));
}
