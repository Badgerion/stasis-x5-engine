#![cfg(feature = "host-parse")]
// Cross-process, production Preact ESM + native module loader + asynchronous
// host I/O. No network access to third parties; the host supplies deterministic
// transport results in the same way a browser shell would supply HTTP replies.
use serde_json::json;
use stasis_x5_engine::parse::{load_and_run_js_with_url, module_resolver_host_entry, parse_html_transfer};
use stasis_x5_engine::*;
use std::{path::{Path, PathBuf}, sync::Arc};

const URL: &str = "https://app.example/page";
const CATALOG: &str = "https://app.example/api/catalog";
const UPDATE: &str = "https://app.example/api/update";
const APP: &str = r#"
    import {h, render, options} from 'preact';
    import {useState} from 'preact/hooks';
    options.debounceRendering = fn => fn();
    globalThis.appModuleUrl = import.meta.url;
    const initial = await fetch('/api/catalog').then(r => r.json());
    function App() {
        const [count, setCount] = useState(initial.count);
        const [busy, setBusy] = useState(false);
        return h('button', {id:'action', onClick: async () => {
            setBusy(true);
            const response = await fetch('/api/update', {
                method:'POST', headers:{'content-type':'application/json'},
                body:JSON.stringify({count: count+1})
            });
            const next = await response.json();
            setCount(next.count); setBusy(false);
        }}, busy ? 'Updating' : 'Count: ' + count);
    }
    render(h(App), document.getElementById('root'));
"#;
fn modules() -> HostTable {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let preact = std::fs::read_to_string(root.join("node_modules/preact/dist/preact.module.js")).expect("npm ci first");
    let hooks = std::fs::read_to_string(root.join("node_modules/preact/hooks/dist/hooks.module.js")).unwrap();
    host_table(vec![module_resolver_host_entry(Arc::new(move |url| match url {
        "https://app.example/app.js" => Some(APP.to_string()),
        "https://app.example/preact.js" => Some(preact.clone()),
        "https://app.example/hooks.js" => Some(hooks.clone()),
        _ => None,
    }))])
}
fn policy() -> NetworkPolicy {
    NetworkPolicy::new(URL, "preact-compat-test").unwrap().allow_mutations(true)
}
fn response(url: &str, count: u32) -> NetworkResponse {
    NetworkResponse {
        status: 200,
        status_text: "OK".into(),
        headers: vec![("content-type".into(), "application/json".into())],
        body: json!({"count":count}).to_string().into_bytes(),
        url: url.into(),
        redirected: false,
    }
}
fn write_checkpoint(dir: &Path, name: &str, e: &mut Engine, seq: u64) {
    let started = std::time::Instant::now();
    let snapshot = e.snapshot();
    let h = decode_header(&snapshot).unwrap();
    println!("compat {name}: {} snapshot, {} bytes, freeze {:.1}ms", h.kind, snapshot.len(), started.elapsed().as_secs_f64()*1000.0);
    std::fs::write(dir.join(format!("{name}.bin")), snapshot).unwrap();
    std::fs::write(dir.join(format!("{name}.seq")), seq.to_string()).unwrap();
}
fn read_checkpoint(dir: &Path, name: &str) -> (Engine, u64) {
    let snapshot = std::fs::read(dir.join(format!("{name}.bin"))).unwrap();
    let seq = std::fs::read_to_string(dir.join(format!("{name}.seq"))).unwrap().parse().unwrap();
    let base = std::fs::read(dir.join("base.bin")).unwrap();
    let started = std::time::Instant::now();
    let restored = restore_engine(&[&snapshot], Some(&base), modules(), system_clock()).unwrap();
    println!("compat {name}: restore {:.1}ms", started.elapsed().as_secs_f64()*1000.0);
    (restored, seq)
}

#[test]
fn module_async_preact_across_processes() {
    // The same compiled test executable is invoked as a fresh process for
    // the middle action. A new WASM instance alone is not the only proof.
    if let Some(dir) = std::env::var_os("STASIS_COMPAT_WORKFLOW_CHILD") {
        let dir = PathBuf::from(dir);
        let policy = policy();
        let (mut e, seq) = read_checkpoint(&dir, "catalog");
        assert!(e.drain_network(&policy).unwrap().requests.is_empty(), "leased GET replayed");
        e.complete_network(&policy, seq, Ok(response(CATALOG, 4))).unwrap();
        assert_eq!(e.eval("document.getElementById('action').textContent").unwrap(), json!("Count: 4"));
        assert_eq!(e.eval("appModuleUrl").unwrap(), json!("https://app.example/app.js"));
        e.eval("document.getElementById('action').click()").unwrap();
        assert_eq!(e.eval("document.getElementById('action').textContent").unwrap(), json!("Updating"));
        let batch = e.drain_network(&policy).unwrap();
        assert_eq!(batch.requests.len(), 1);
        let request = &batch.requests[0];
        assert_eq!(request.url, UPDATE);
        assert_eq!(request.method, "POST");
        assert_eq!(serde_json::from_slice::<serde_json::Value>(request.body.as_ref().unwrap()).unwrap(), json!({"count":5}));
        write_checkpoint(&dir, "mutation", &mut e, request.sequence);
        return;
    }

    let dir = std::env::temp_dir().join(format!("stasis-compat-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
    std::fs::create_dir_all(&dir).unwrap();
    let policy = policy();
    let base = create_base_image(modules(), system_clock()).unwrap();
    println!("compat shared base: {} bytes", base.len());
    std::fs::write(dir.join("base.bin"), &base).unwrap();
    let mut e = fork_engine(&base, modules(), system_clock()).unwrap();
    e.configure_network(&policy).unwrap();
    let html = r#"<html><head><script type="importmap">{"imports":{"preact":"/preact.js","preact/hooks":"/hooks.js"}}</script></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>"#;
    e.eval(&load_and_run_js_with_url(&parse_html_transfer(html, true), None, URL)).unwrap();
    let batch = e.drain_network(&policy).unwrap();
    assert_eq!(batch.requests.len(), 1);
    assert_eq!(batch.requests[0].url, CATALOG);
    assert_eq!(batch.requests[0].method, "GET");
    assert!(e.eval("document.getElementById('action') === null").unwrap() == json!(true), "TLA should await host response");
    write_checkpoint(&dir, "catalog", &mut e, batch.requests[0].sequence);
    drop(e);

    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "module_async_preact_across_processes", "--nocapture"])
        .env("STASIS_COMPAT_WORKFLOW_CHILD", &dir)
        .output().unwrap();
    assert!(child.status.success(), "child failed:\n{}\n{}", String::from_utf8_lossy(&child.stdout), String::from_utf8_lossy(&child.stderr));

    print!("{}", String::from_utf8_lossy(&child.stdout));
    let (mut restored, seq) = read_checkpoint(&dir, "mutation");
    assert!(restored.drain_network(&policy).unwrap().requests.is_empty(), "leased POST replayed");
    assert!(restored.complete_network(&policy, seq, Ok(response(UPDATE, 5))).unwrap());
    assert!(!restored.complete_network(&policy, seq, Ok(response(UPDATE, 99))).unwrap());
    assert_eq!(restored.eval("document.getElementById('action').textContent").unwrap(), json!("Count: 5"));
    assert!(restored.drain_network(&policy).unwrap().requests.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}
