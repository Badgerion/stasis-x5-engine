use stasis_x5_engine::*;
use serde_json::json;
#[test]
fn icu4x_guest_collation_and_bound_identity_survive_native_restore(){
    let host=host_table(vec![]);
    let mut e=create_engine(host.clone(),system_clock()).unwrap();
    assert_eq!(e.eval(r#"globalThis.c=new Intl.Collator('tr',{numeric:true,sensitivity:'base'});globalThis.compare=c.compare;globalThis.check=()=>[c.compare===compare,compare('item2','item10'),compare('I','ı'),compare('I','i')];check()"#).unwrap(),json!([true,-1,0,-1]));
    let snap=e.snapshot_full();drop(e);
    let mut e=restore_engine(&[&snap],None,host,system_clock()).unwrap();
    assert_eq!(e.eval("check()").unwrap(),json!([true,-1,0,-1]));
}
