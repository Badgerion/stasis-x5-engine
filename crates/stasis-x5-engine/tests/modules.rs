#![cfg(feature = "host-parse")]
use serde_json::json;
use stasis_x5_engine::*;
use stasis_x5_engine::parse::{load_and_run_js_with_url, module_resolver_host_entry, parse_html_transfer};
use std::sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}};

#[test]
fn native_module_graph_live_bindings_cycles_and_cache_survive_restore() {
    let calls = Arc::new(Mutex::new(Vec::<String>::new()));
    let calls_for_resolver = calls.clone();
    let unrelated: HostFn = Arc::new(|_| Ok(json!("unrelated")));
    let host = host_table(vec![("AAAFirstHost".to_string(), unrelated),module_resolver_host_entry(Arc::new(move |url| {
        calls_for_resolver.lock().unwrap().push(url.to_string());
        let code = match url {
            "https://app.example/main/entry.js" => r#"
                import value, {counter, bump} from "lib";
                import {cycle} from "./cycle-a.js";
                globalThis.executions=(globalThis.executions||0)+1;
                globalThis.moduleUrl=import.meta.url; globalThis.resolvedUrl=import.meta.resolve('lib');
                globalThis.readState=()=>[value,counter,cycle()];
                document.getElementById('btn').onclick=()=>bump();
                globalThis.dynamic=()=>import("lib").then(ns=>{
                    if(globalThis.namespace) globalThis.sameNamespace=globalThis.namespace===ns;
                    globalThis.namespace=ns;globalThis.dynamicValue=ns.counter;
                });
                "#,
            "https://app.example/shared/counter.js" => r#"
                export default 'native';
                export let counter = 0;
                export function bump(){ counter++; }
                globalThis.counterUrl=import.meta.url;
                "#,
            "https://app.example/main/cycle-a.js" => r#"
                import { b } from "./cycle-b.js";
                export function a(){return "A"}
                export function cycle(){return a()+b()}
                "#,
            "https://app.example/main/cycle-b.js" => r#"
                import {a} from "./cycle-a.js";
                export function b(){return a()+"B"}
                "#,
            _ => return None,
        };
        Some(code.to_string())
    }))]);
    let html = r#"<!doctype html><button id="btn">go</button>
        <script type="importmap">{"imports":{"lib":"../shared/counter.js"}}</script>
        <script nomodule>throw Error('nomodule must not execute')</script>
        <script type="module" src="./entry.js"></script>
        <script type="module" src="./entry.js"></script>
        <script type="module">globalThis.inlineUrl=import.meta.url</script>
        <script type="module">globalThis.inlineRan=true</script>"#;
    let tree = parse_html_transfer(html, false);
    let mut engine = create_engine(host.clone(), system_clock()).unwrap();
    engine.eval(&load_and_run_js_with_url(&tree, None, "https://app.example/main/page.html")).unwrap();
    assert_eq!(engine.eval("JSON.stringify(__stasisScriptResults.map(r=>r.status))").unwrap(),
        json!("[\"skipped\",\"skipped\",\"ok\",\"ok\",\"ok\",\"ok\"]"));
    assert_eq!(engine.eval("readState()").unwrap(),json!(["native",0,"AAB"]));
    assert_eq!(engine.eval("[executions,moduleUrl,counterUrl,inlineUrl,inlineRan,resolvedUrl,location.href]").unwrap(),
        json!([1,"https://app.example/main/entry.js","https://app.example/shared/counter.js","https://app.example/main/page.html",true,"https://app.example/shared/counter.js","https://app.example/main/page.html"]));
    engine.eval("document.getElementById('btn').click(); dynamic()").unwrap();
    let snap = engine.snapshot();
    engine.dispose();
    let mut r = restore_engine(&[&snap], None, host, system_clock()).unwrap();
    r.eval("document.getElementById('btn').click(); dynamic()").unwrap();
    assert_eq!(r.eval("[readState(),sameNamespace,dynamicValue,executions]").unwrap(),
        json!([["native",2,"AAB"],true,2,1]));
    let fetched = calls.lock().unwrap();
    assert_eq!(fetched.iter().filter(|u|u.ends_with("entry.js")).count(),1);
    assert_eq!(fetched.iter().filter(|u|u.ends_with("counter.js")).count(),1);
}

#[test]
fn pending_top_level_await_and_failed_import_survive_cold_restore() {
    let time = Arc::new(AtomicU64::new(1000));
    let t = time.clone();
    let clock: Clock = Arc::new(move || t.load(Ordering::SeqCst) as f64);
    let host = host_table(vec![module_resolver_host_entry(Arc::new(|u| {
        if u == "https://app.example/wait.js" {
            Some("export const value=await new Promise(r=>setTimeout(()=>r(42),100)); globalThis.answer=value;".into())
        } else { None }
    }))]);
    let html = r#"<script type="module">import { value } from "./wait.js"; globalThis.loaded=value;</script>
                  <script type="module">import missing from "./missing.js";</script>
                  <script defer>globalThis.afterError=true</script>"#;
    let tree = parse_html_transfer(html, false);
    let mut e = create_engine(host.clone(), clock.clone()).unwrap();
    e.eval(&load_and_run_js_with_url(&tree,None,"https://app.example/page.html")).unwrap();
    assert_eq!(e.eval("__stasisScriptResults.map(r=>r.status)").unwrap(),json!(["pending"]));
    let snap=e.snapshot();
    e.dispose();
    let mut r=restore_engine(&[&snap],None,host,clock).unwrap();
    time.store(1200,Ordering::SeqCst);
    r.tick().unwrap();
    assert_eq!(r.eval("[answer,loaded,afterError]").unwrap(),json!([42,42,true]));
    assert_eq!(r.eval("__stasisScriptResults.map(r=>r.status)").unwrap(),json!(["ok","error","ok"]));
    assert!(r.eval("__stasisScriptResults[1].error").unwrap().as_str().unwrap().contains("Module source unavailable"));
}

#[test]
fn guest_preloaded_sources_scoped_import_map_and_stable_identity() {
    let url = "https://app.example/app/index.html";
    let html = r#"<script type="importmap">{
        "imports":{"pkg/":"../pkg/","blocked":null},
        "scopes":{"./feature/":{"pkg/":"../feature-pkg/"}}
    }</script><script type="module" src="./feature/entry.js"></script>
    <script type="module">import * as ns from "pkg/data.js"; globalThis.defaultPackage=ns.value;</script>
    <script type="module">import "blocked";</script>"#;
    let tree = parse_html_transfer(html, false);
    let h = host_table(vec![]);
    let mut e = create_engine(h.clone(),system_clock()).unwrap();
    e.eval(r#"__stasisRegisterModules({
       "./feature/entry.js":"import {value} from 'pkg/data.js'; globalThis.featurePackage=value;",
       "../pkg/data.js":"export const value='default';",
       "../feature-pkg/data.js":"export const value='scoped';"
    },'https://app.example/app/index.html')"#).unwrap();
    e.eval(&load_and_run_js_with_url(&tree,None,url)).unwrap();
    assert_eq!(e.eval("[featurePackage,defaultPackage]").unwrap(),json!(["scoped","default"]));
    assert_eq!(e.eval("__stasisScriptResults.map(r=>r.status)").unwrap(),json!(["skipped","ok","ok","error"]));
    assert!(e.eval("__stasisScriptResults[3].error").unwrap().as_str().unwrap().contains("blocked"));
    assert!(e.eval("__stasisRegisterModules({'../pkg/data.js':'different'},'https://app.example/app/index.html')").is_err());
}

#[test]
fn json_module_native_default_export_and_cache_type_isolation() {
    let h = host_table(vec![]);
    let mut e = create_engine(h.clone(),system_clock()).unwrap();
    let page = "https://app.example/page.html";
    e.eval(r#"__stasisRegisterModules({"./data.json":"{\"answer\":42,\"__proto__\":{\"own\":true}}"},'https://app.example/page.html')"#).unwrap();
    let tree = parse_html_transfer(r#"<script type="module">
         import data from './data.json' with {type:'json'};
         globalThis.data=data;
         globalThis.reimport=()=>import('./data.json',{with:{type:'json'}}).then(m=>{globalThis.identical=m.default===data});
         </script>
         <script type="module">import data from './data.json'; globalThis.plainAliased=data;</script>
         <script type="module">import data from './data.json' with {type:'unsupported'};</script>"#,false);
    e.eval(&load_and_run_js_with_url(&tree,None,page)).unwrap();
    assert_eq!(e.eval("__stasisScriptResults.map(r=>r.status)").unwrap(),json!(["ok","error","error"]));
    assert_eq!(e.eval("[data.answer,Object.hasOwn(data,'__proto__'),data.__proto__.own,typeof plainAliased]").unwrap(),json!([42,true,true,"undefined"]));
    let snap=e.snapshot();
    e.dispose();
    let mut r=restore_engine(&[&snap],None,h,system_clock()).unwrap();
    r.eval("reimport()").unwrap();
    assert_eq!(r.eval("identical").unwrap(),json!(true));
}
