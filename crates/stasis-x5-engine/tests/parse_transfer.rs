#![cfg(feature = "host-parse")]
use serde_json::json;
use stasis_x5_engine::parse::{load_transfer_js, parse_html_transfer, parse_html_transfer_with, transfer_stats};
use stasis_x5_engine::*;

fn no_host() -> HostTable {
    host_table(vec![])
}

#[test]
fn host_parse_transfer_builds_guest_dom() {
    // Adoption agency and foster parenting cases the guest parser handles
    // weakly: misnested formatting and table foster parenting.
    let html = "<!doctype html><title>T</title><table><p>fostered</p><tr><td>cell</td></tr></table>\
                <p>one <b>bold <i>both</b> italic</i></p><button id=b onclick='x()'>Go</button>";
    let tree = parse_html_transfer(html, false);
    assert_eq!(tree.quirks, "no-quirks");
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval(&load_transfer_js(&tree)).unwrap();
    assert_eq!(e.eval("document.title").unwrap(), json!("T"));
    assert_eq!(
        e.eval("document.querySelector('td').textContent").unwrap(),
        json!("cell")
    );
    // Fostered paragraph must not stay inside the table.
    assert_eq!(
        e.eval("document.querySelector('table p') === null").unwrap(),
        json!(true)
    );
    assert_eq!(
        e.eval("document.body.textContent.includes('fostered')").unwrap(),
        json!(true)
    );
    assert_eq!(
        e.eval("'onclick' in document.getElementById('b')").unwrap(),
        json!(true)
    );
    assert_eq!(
        e.eval("document.documentElement.tagName + '/' + document.body.tagName").unwrap(),
        json!("HTML/BODY")
    );
}

#[test]
fn transfer_then_snapshot_diff_and_restore() {
    let base = create_base_image(no_host(), system_clock()).unwrap();
    let mut e = fork_engine(&base, no_host(), system_clock()).unwrap();
    let html = "<!doctype html><body><h1 id=h>Hi</h1><button id=b>0</button></body>";
    let tree = parse_html_transfer(html, true);
    e.eval(&load_transfer_js(&tree)).unwrap();
    e.eval(
        "globalThis.n=0; const b=document.getElementById('b'); \
         b.onclick=()=>{ n++; b.textContent=String(n); }; globalThis.b=b; b.click()",
    )
    .unwrap();
    let snap = e.snapshot();
    let stats = transfer_stats(&tree);
    println!("transfer stats {stats}, tab snapshot {} bytes", snap.len());
    // Diff against shared base stays in the small-tab class.
    assert!(snap.len() < 64 * 1024, "snapshot {} bytes", snap.len());
    let mut r = restore_engine(&[&snap], Some(&base), no_host(), system_clock()).unwrap();
    assert_eq!(
        r.eval("b.click(); [n, b.textContent, b===document.getElementById('b'), document.getElementById('h').textContent]")
            .unwrap(),
        json!([2, "2", true, "Hi"])
    );
}

#[test]
fn host_computed_styles_transfer() {
    let html = "<!doctype html><style>#x { color: rgb(255, 0, 0); display: flex; }</style>\
                <div id=x>styled</div>";
    let tree = parse_html_transfer(html, true);
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval(&load_transfer_js(&tree)).unwrap();
    let display = e
        .eval("getComputedStyle(document.getElementById('x')).display")
        .unwrap();
    assert_eq!(display, json!("flex"));
    let color = e
        .eval("getComputedStyle(document.getElementById('x')).color")
        .unwrap();
    println!("computed color {color}");
    assert!(color.as_str().unwrap().contains("255"));
}

#[test]
fn external_stylesheet_via_host_resolver() {
    let html = "<!doctype html><link rel=stylesheet href=base.css>                <style>@import 'theme.css'; #x { color: blue; }</style>                <link rel='alternate stylesheet' href=alt.css>                <link rel=stylesheet href=print.css media=print>                <div id=x>styled</div>";
    let mut resolver = |href: &str| -> Option<String> {
        match href {
            "base.css" => Some("#x { color: red; display: grid; }".to_string()),
            "theme.css" => Some("#x { font-weight: 700; }".to_string()),
            "alt.css" => Some("#x { color: green; }".to_string()),
            "print.css" => Some("#x { color: green; }".to_string()),
            _ => None,
        }
    };
    let tree = parse_html_transfer_with(html, true, Some(&mut resolver));
    assert_eq!(tree.stylesheets, vec!["base.css", "theme.css"]);
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval(&load_transfer_js(&tree)).unwrap();
    // Later style element beats external sheet; import applied.
    assert_eq!(e.eval("getComputedStyle(document.getElementById('x')).color").unwrap(), json!("rgb(0, 0, 255)"));
    assert_eq!(e.eval("getComputedStyle(document.getElementById('x')).display").unwrap(), json!("grid"));
    assert_eq!(e.eval("getComputedStyle(document.getElementById('x')).fontWeight").unwrap(), json!("700"));
    // No resolver: external sheet never fetched, display falls back.
    let tree2 = parse_html_transfer(html, true);
    assert!(tree2.stylesheets.is_empty());
    let mut e2 = create_engine(no_host(), system_clock()).unwrap();
    e2.eval(&load_transfer_js(&tree2)).unwrap();
    assert_eq!(e2.eval("getComputedStyle(document.getElementById('x')).display").unwrap(), json!("block"));
}

#[test]
fn template_content_and_frameset_transfer() {
    let html = "<!doctype html><template id=t><tr><td>cell</td></tr></template><p>hi</p>";
    let tree = parse_html_transfer(html, false);
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval(&load_transfer_js(&tree)).unwrap();
    assert_eq!(e.eval("document.getElementById('t').childNodes.length").unwrap(), json!(0));
    assert_eq!(e.eval("document.getElementById('t').content.querySelector('td').textContent").unwrap(), json!("cell"));
    assert_eq!(e.eval("document.getElementById('t').innerHTML.includes('cell')").unwrap(), json!(true));
    assert_eq!(e.eval("document.getElementById('t').cloneNode(true).content.querySelector('td').textContent").unwrap(), json!("cell"));
    assert_eq!(e.eval("const d=document.createElement('div'); d.innerHTML='<template><span>in</span></template>'; d.querySelector('template').content.querySelector('span').textContent").unwrap(), json!("in"));
    // Template content survives snapshot/restore.
    let snap = e.snapshot();
    let mut r = restore_engine(&[&snap], None, no_host(), system_clock()).unwrap();
    assert_eq!(r.eval("document.getElementById('t').content.querySelector('td').textContent").unwrap(), json!("cell"));

    let tree = parse_html_transfer("<frameset cols='30%,70%'><frame src=a><frame src=b></frameset>", false);
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval(&load_transfer_js(&tree)).unwrap();
    assert_eq!(e.eval("document.body.tagName").unwrap(), json!("FRAMESET"));
    assert_eq!(e.eval("document.querySelectorAll('frame').length").unwrap(), json!(2));
}
