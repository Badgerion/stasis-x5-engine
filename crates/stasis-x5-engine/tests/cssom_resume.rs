#![cfg(feature = "host-parse")]
use serde_json::json;
use stasis_x5_engine::*;
use stasis_x5_engine::parse::{parse_html_transfer,load_transfer_js};

#[test]
fn native_host_scoped_adopted_sheets_and_rule_objects_resume() {
    let mut e=create_engine(vec![],system_clock()).unwrap();
    let html="<!doctype html><style id=owner>.box{width:30px;height:10px;display:block}</style><div class=box></div><section id=host></section>";
    e.eval(&load_transfer_js(&parse_html_transfer(html,true))).unwrap();
    let observed=e.eval(r#"
      globalThis.light=document.querySelector('.box');
      globalThis.root=document.querySelector('#host').attachShadow({mode:'open'});
      root.innerHTML='<style>.box{display:block;width:40px;height:10px}</style><div class=box></div>';
      globalThis.shadow=root.querySelector('.box');
      globalThis.sheet=new CSSStyleSheet();
      sheet.replaceSync('.box{width:66px}');
      root.adoptedStyleSheets=[sheet];
      globalThis.rule=sheet.cssRules[0];
      globalThis.owner=document.querySelector('#owner');
      owner.sheet.insertRule('.box{width:50px}',1);
      [light.offsetWidth,shadow.offsetWidth,owner.textContent]
    "#).unwrap();
    assert_eq!(observed,json!([50,66,".box{width:30px;height:10px;display:block}"]));
    let snap=e.snapshot();
    let mut restored=restore_engine(&[&snap],None,vec![],system_clock()).unwrap();
    assert_eq!(restored.eval("[root.adoptedStyleSheets[0]===sheet,rule===sheet.cssRules[0],light.offsetWidth,shadow.offsetWidth]").unwrap(),json!([true,true,50,66]));
    assert_eq!(restored.eval("rule.style.width='81px';[light.offsetWidth,shadow.offsetWidth]").unwrap(),json!([50,81]));
    // End of shadow sheet, empty collapsible leading blocks: formerly
    // used the light-DOM sibling list and panicked on a shadow-only child.
    assert_eq!(restored.eval("root.innerHTML='<div></div><div></div><div style=\"height:13px\"></div>';__stasisRelayout().mismatches").unwrap(),json!(0));
}
