use stasis_x5_engine::*;
use serde_json::json;

#[test]
fn intl_uses_shared_guest_locale_data_and_restores_formatter_closures() {
    let host = host_table(vec![]);
    let mut engine = create_engine(host.clone(), system_clock()).unwrap();
    assert_eq!(engine.eval(r#"new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(1234.567)"#).unwrap(),json!("$1,234.57"));
    assert_eq!(engine.eval(r#"new Intl.DateTimeFormat('en-US',{dateStyle:'full',timeStyle:'long'}).format(Date.UTC(2003,1,3,15,4,5))"#).unwrap(),json!("Monday, February 3, 2003 at 3:04:05 PM UTC"));
    assert_eq!(engine.eval(r#"Intl.NumberFormat.supportedLocalesOf(['fr-FR','en-GB'])"#).unwrap(),json!(["en-GB"]));
    engine.eval(r#"globalThis.f=new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'});globalThis.format=f.format;globalThis.p=new Intl.PluralRules('en',{type:'ordinal'});globalThis.segments=new Intl.Segmenter('en').segment('A👨‍👩‍👧‍👦B');globalThis.resume=()=>[format(1234.56),p.select(23),segments.containing(3).segment,f.format===format]"#).unwrap();
    let snap = engine.snapshot_full();
    drop(engine);
    let mut restored = restore_engine(&[&snap],None,host,system_clock()).unwrap();
    assert_eq!(restored.eval("resume()").unwrap(),json!(["£1,234.56","few","👨‍👩‍👧‍👦",true]));
}

#[test]
fn mixed_timestamp_skeleton_and_bound_closure_restore() {
    let host=host_table(vec![]);
    let mut engine=create_engine(host.clone(),system_clock()).unwrap();
    let source=r#"globalThis.mixed=new Intl.DateTimeFormat('en-US',{year:'numeric',month:'2-digit',day:'2-digit',hour:'numeric',minute:'2-digit',hour12:true,timeZone:'UTC'});globalThis.format=mixed.format;globalThis.check=()=>[format(Date.UTC(2003,1,3,15,4)),mixed.format===format];check()"#;
    assert_eq!(engine.eval(source).unwrap(),json!(["02/03/2003, 3:04 PM",true]));
    let snap=engine.snapshot_full();drop(engine);
    let mut restored=restore_engine(&[&snap],None,host,system_clock()).unwrap();
    assert_eq!(restored.eval("check()").unwrap(),json!(["02/03/2003, 3:04 PM",true]));
}
