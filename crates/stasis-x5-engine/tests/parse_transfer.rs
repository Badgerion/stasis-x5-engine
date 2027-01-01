#![cfg(feature = "host-parse")]
use serde_json::json;
use stasis_x5_engine::parse::{load_transfer_js, parse_html_transfer, parse_html_transfer_with, relayout_host_entry, transfer_stats, TransferOptions};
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

#[test]
fn geometry_transfers_to_guest() {
    use stasis_x5_engine::native::layout::Viewport;
    use stasis_x5_engine::parse::{parse_html_transfer_options, TransferOptions};
    let html = "<!doctype html><style>body{margin:0} #row{display:flex;gap:10px} \
                #a{width:100px;height:40px} #b{flex:1;height:40px} \
                #box{width:50px;height:20px;overflow:auto} #inner{width:200px;height:90px}</style>\
                <div id=row><div id=a></div><div id=b></div></div>\
                <div id=box><div id=inner></div></div>";
    let tree = parse_html_transfer_options(html, TransferOptions {
        with_styles: true,
        viewport: Viewport { width: 800.0, height: 600.0 },
        layout: true,
    }, None);
    assert!(tree.document_height >= 60.0);
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval(&load_transfer_js(&tree)).unwrap();
    assert_eq!(e.eval("innerWidth").unwrap(), json!(800));
    assert_eq!(
        e.eval("const r=document.getElementById('b').getBoundingClientRect(); [r.x, r.width, r.height]")
            .unwrap(),
        json!([110, 690, 40])
    );
    assert_eq!(e.eval("document.getElementById('a').offsetWidth").unwrap(), json!(100));
    assert_eq!(e.eval("document.getElementById('box').scrollWidth").unwrap(), json!(200));
    assert_eq!(e.eval("document.getElementById('box').scrollHeight").unwrap(), json!(90));
    assert_eq!(e.eval("document.getElementById('box').clientWidth").unwrap(), json!(50));
    // Geometry survives snapshot/restore: it lives in guest heap.
    let snap = e.snapshot();
    let mut r = restore_engine(&[&snap], None, no_host(), system_clock()).unwrap();
    assert_eq!(r.eval("document.getElementById('b').offsetWidth").unwrap(), json!(690));
}

#[test]
fn scripts_run_in_order_with_error_isolation() {
    use stasis_x5_engine::parse::{collect_scripts, load_and_run_js};
    let html = "<!doctype html><body><div id=x>hi</div>\
        <script>globalThis.order=['classic1']; document.getElementById('x').textContent='ran';</script>\
        <script defer>order.push('defer')</script>\
        <script>order.push('classic2'); throw new Error('boom')</script>\
        <script async>order.push('async')</script>\
        <script type='application/json'>{\"not\":\"executed\"}</script>\
        <script src='ext.js'></script>\
        <script type=module>order.push('module')</script>\
        <script src='missing.js'></script></body>";
    let tree = parse_html_transfer(html, false);
    let mut resolver = |src: &str| -> Option<String> {
        match src {
            "ext.js" => Some("order.push('external')".to_string()),
            _ => None,
        }
    };
    let entries = collect_scripts(&tree, Some(&mut resolver));
    let kinds: Vec<&str> = entries.iter().map(|e| e.kind).collect();
    assert_eq!(kinds, vec!["classic", "classic", "skipped", "classic", "skipped", "defer", "module", "async"]);
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    let mut resolver = |src: &str| -> Option<String> {
        match src {
            "ext.js" => Some("order.push('external')".to_string()),
            _ => None,
        }
    };
    e.eval(&load_and_run_js(&tree, Some(&mut resolver))).unwrap();
    assert_eq!(
        e.eval("order").unwrap(),
        json!(["classic1", "classic2", "external", "defer", "module", "async"])
    );
    assert_eq!(e.eval("document.getElementById('x').textContent").unwrap(), json!("ran"));
    assert_eq!(
        e.eval("__stasisScriptResults.map(r=>r.status)").unwrap(),
        json!(["ok", "error", "skipped", "ok", "skipped", "ok", "ok", "ok"])
    );
    // Script effects survive snapshot/restore.
    let snap = e.snapshot();
    let mut r = restore_engine(&[&snap], None, no_host(), system_clock()).unwrap();
    assert_eq!(r.eval("order.length").unwrap(), json!(6));
}

#[test]
fn guest_mutation_relayout_in_place() {
    let html = "<!doctype html><style>body{margin:0} #a{height:40px;width:100px}</style>\
                <div id=a></div><button id=b>0</button>";
    let tree = parse_html_transfer(html, true);
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval(&load_transfer_js(&tree)).unwrap();
    assert_eq!(e.eval("document.getElementById('a').getBoundingClientRect().height").unwrap(), json!(40));
    assert_eq!(e.eval("globalThis.__stasisLayoutDirty").unwrap(), json!(false));
    // Mutate: grow #a, append a block, wire a listener with closure state.
    e.eval(
        "globalThis.n=0; const b=document.getElementById('b');\
         b.onclick=()=>{ n++; b.textContent=String(n); }; globalThis.b=b;\
         document.getElementById('a').style.height='90px';\
         const d=document.createElement('div'); d.id='c'; d.style.height='30px';\
         document.body.appendChild(d); globalThis.c=d;",
    ).unwrap();
    assert_eq!(e.eval("globalThis.__stasisLayoutDirty").unwrap(), json!(true));
    // Geometry queries synchronously refresh native layout.
    assert_eq!(e.eval("document.getElementById('a').getBoundingClientRect().height").unwrap(), json!(90));
    let report = e.relayout(TransferOptions::default(), None).unwrap();
    assert_eq!(report["mismatches"], json!(0), "{report}");
    assert_eq!(e.eval("globalThis.__stasisLayoutDirty").unwrap(), json!(false));
    assert_eq!(e.eval("document.getElementById('a').getBoundingClientRect().height").unwrap(), json!(90));
    // Appended node got geometry, below #a and the button.
    let cy = e.eval("document.getElementById('c').getBoundingClientRect().y").unwrap();
    assert!(cy.as_f64().unwrap() >= 90.0, "c.y {cy}");
    assert_eq!(e.eval("document.getElementById('c').getBoundingClientRect().height").unwrap(), json!(30));
    // Identity and listener survived relayout; snapshot keeps geometry.
    assert_eq!(e.eval("c===document.getElementById('c') && b===document.getElementById('b')").unwrap(), json!(true));
    let snap = e.snapshot();
    let mut r = restore_engine(&[&snap], None, no_host(), system_clock()).unwrap();
    assert_eq!(
        r.eval("b.click(); [n, document.getElementById('a').getBoundingClientRect().height]").unwrap(),
        json!([1, 90])
    );
}

#[test]
fn guest_initiated_relayout_via_host_entry() {
    let host = host_table(vec![relayout_host_entry(TransferOptions::default())]);
    let html = "<!doctype html><style>body{margin:0} #a{height:10px}</style><div id=a>hi</div>";
    let tree = parse_html_transfer(html, true);
    let mut e = create_engine(host, system_clock()).unwrap();
    e.eval(&load_transfer_js(&tree)).unwrap();
    e.eval("document.getElementById('a').style.height='55px'").unwrap();
    let report = e.eval("globalThis.__stasisRelayout()").unwrap();
    assert_eq!(report["mismatches"], json!(0), "{report}");
    assert_eq!(e.eval("document.getElementById('a').getBoundingClientRect().height").unwrap(), json!(55));
}

#[test]
fn declarative_shadow_dom_slot_layout_and_encapsulation() {
    // Outer rule must not reach into shadow; :host and ::slotted do.
    let html = "<!doctype html><style>body{margin:0} .inner{height:99px} \
                #host{width:200px}</style>\
                <div id=host><template shadowrootmode=open>\
                <style>:host{display:block} .inner{height:30px} ::slotted(.light){height:12px}</style>\
                <div class=inner id=inner></div><slot></slot></template>\
                <div class=light id=light></div></div>";
    let tree = parse_html_transfer(html, true);
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval(&load_transfer_js(&tree)).unwrap();
    // Template left the light tree; shadow root attached.
    assert_eq!(e.eval("document.querySelector('template') === null").unwrap(), json!(true));
    assert_eq!(e.eval("!!document.getElementById('host').shadowRoot").unwrap(), json!(true));
    assert_eq!(
        e.eval("document.getElementById('host').shadowRoot.querySelector('.inner').getBoundingClientRect().height").unwrap(),
        json!(30)
    );
    // Slotted light child laid out below shadow content, styled by ::slotted.
    assert_eq!(e.eval("document.getElementById('light').getBoundingClientRect().y").unwrap(), json!(30));
    assert_eq!(e.eval("document.getElementById('light').getBoundingClientRect().height").unwrap(), json!(12));
    assert_eq!(e.eval("document.getElementById('light').assignedSlot.tagName").unwrap(), json!("SLOT"));
    assert_eq!(e.eval("document.getElementById('host').getBoundingClientRect().height").unwrap(), json!(42));
}

#[test]
fn shadow_relayout_and_guest_stylesheet_resolver() {
    let host = host_table(vec![relayout_host_entry(TransferOptions::default())]);
    let html = "<!doctype html><link rel=stylesheet href=ext.css>\
                <style>body{margin:0}</style><div id=host></div>";
    let tree = parse_html_transfer(html, true);
    let mut e = create_engine(host, system_clock()).unwrap();
    e.eval(&load_transfer_js(&tree)).unwrap();
    // Attach shadow in guest, mutate it, relayout guest-initiated with
    // a guest-supplied external stylesheet map.
    e.eval(
        "const host=document.getElementById('host');\
         const root=host.attachShadow({mode:'open'});\
         root.innerHTML='<style>.box{height:25px}</style><div class=box id=box></div>';\
         globalThis.box=root.querySelector('.box');",
    ).unwrap();
    let report = e.eval(
        "globalThis.__stasisRelayout({stylesheets:{'ext.css':'#host{height:70px}'}})",
    ).unwrap();
    assert_eq!(report["mismatches"], json!(0), "{report}");
    assert_eq!(e.eval("box.getBoundingClientRect().height").unwrap(), json!(25));
    assert_eq!(e.eval("document.getElementById('host').getBoundingClientRect().height").unwrap(), json!(70));
    // Mutate shadow content and relayout again: identity preserved.
    e.eval("box.style.height='45px'").unwrap();
    let report = e.eval("globalThis.__stasisRelayout()").unwrap();
    assert_eq!(report["mismatches"], json!(0), "{report}");
    assert_eq!(e.eval("box.getBoundingClientRect().height").unwrap(), json!(45));
    assert_eq!(
        e.eval("box===document.getElementById('host').shadowRoot.querySelector('.box')").unwrap(),
        json!(true)
    );
    // Snapshot/restore keeps shadow geometry.
    let snap = e.snapshot();
    let host2 = host_table(vec![relayout_host_entry(TransferOptions::default())]);
    let mut r = restore_engine(&[&snap], None, host2, system_clock()).unwrap();
    assert_eq!(r.eval("box.getBoundingClientRect().height").unwrap(), json!(45));
}

#[test]
fn guest_declarative_shadow_via_innerhtml() {
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval(
        "document.body.innerHTML='<div id=h><template shadowrootmode=open><p id=p>hi</p></template><span>light</span></div>';",
    ).unwrap();
    assert_eq!(e.eval("!!document.getElementById('h').shadowRoot").unwrap(), json!(true));
    assert_eq!(
        e.eval("document.getElementById('h').shadowRoot.querySelector('p').textContent").unwrap(),
        json!("hi")
    );
    assert_eq!(e.eval("document.querySelector('template') === null").unwrap(), json!(true));
}

#[test]
fn compact_styles_roundtrip_and_host_relayout() {
    let mut html = format!("<style>body{{--theme:{}}} span{{color:red;display:inline-block;width:40px}}</style><div>", "abc".repeat(600));
    for _ in 0..100 { html.push_str("<span>word</span>"); }
    html.push_str("</div>");
    let expanded=parse_html_transfer(&html,true);
    let mut compact=expanded.clone();
    compact.compact_styles();
    assert!(serde_json::to_vec(&compact).unwrap().len() < serde_json::to_vec(&expanded).unwrap().len()/3);
    let mut e=create_engine(no_host(),system_clock()).unwrap();
    e.eval(&load_transfer_js(&compact)).unwrap();
    assert_eq!(e.eval("globalThis.a=document.querySelector('span');globalThis.b=a.nextElementSibling; [a.offsetWidth,getComputedStyle(a).getPropertyValue('--theme').length,a._computedStyle===b._computedStyle&&Object.isFrozen(a._computedStyle)]").unwrap(),json!([40,1800,true]));
    e.eval("a.style.width='50px';document.body.style.setProperty('--theme','coral')").unwrap();
    assert_eq!(e.eval("[a.offsetWidth,b.offsetWidth,getComputedStyle(a).getPropertyValue('--theme')]").unwrap(),json!([50,40,"coral"]));
    let snap=e.snapshot_full();
    let mut r=restore_engine(&[&snap],None,no_host(),system_clock()).unwrap();
    assert_eq!(r.eval("a.style.width='60px';[a.offsetWidth,b.offsetWidth,a===document.querySelector('span'),getComputedStyle(b).getPropertyValue('--theme')]").unwrap(),json!([60,40,true,"coral"]));
}
