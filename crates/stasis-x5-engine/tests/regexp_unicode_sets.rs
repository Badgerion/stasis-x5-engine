use serde_json::json;
use stasis_x5_engine::*;

#[test]
fn unicode_sets_class_restrictions_do_not_apply_to_literal_punctuation() {
    let host=host_table(vec![]);
    let mut e=create_engine(host.clone(),system_clock()).unwrap();
    let actual=e.eval(r#"(()=>{const slice=/^(-?\d*):(-?\d*):?(-?\d*)$/v;const d=/;;;|;;/gv;return [slice.exec('-3:8:2').slice(1),';a;;;b;;'.match(d),/[a&&[a-b]]/v.test('a'),/[a&&[a-b]]/v.test('b')]})()"#).unwrap();
    assert_eq!(actual,json!([["-3","8","2"],[";;;",";;"],true,false]));
    for invalid in ["[;;]","[a-]","[()]","[!!]"] {
        assert_eq!(e.eval(&format!("new RegExp({}, 'v')",json!(invalid))).unwrap_err().code,"guest-error");
    }
    let _=e.eval("globalThis.re=/;;;|;;/gv;re.lastIndex=2").unwrap();
    let snap=e.snapshot_full();e.dispose();
    let mut r=restore_engine(&[&snap],None,host,system_clock()).unwrap();
    assert_eq!(r.eval("[re.lastIndex,re.exec(';;a;;;')[0],re.lastIndex]").unwrap(),json!([2,";;;",6]));
}
