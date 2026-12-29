use serde_json::{json, Value};
use stasis_x5_engine::*;
use std::sync::Arc;

fn no_host() -> HostTable {
    host_table(vec![])
}
fn ping_host() -> HostTable {
    host_table(vec![(
        "ping".to_string(),
        Arc::new(|args: &[Value]| Ok(json!(format!("pong:{}", args[0].as_str().unwrap_or(""))))) as HostFn,
    )])
}

#[test]
fn counter_listener_dom_identity_100_cycles() {
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval("globalThis.n=0; document.body.innerHTML='<button id=b>Go</button>'; document.getElementById('b').addEventListener('click',()=>n++); globalThis.el=document.getElementById('b')").unwrap();
    let mut snap = e.snapshot_full();
    for i in 1..=100 {
        let mut r = restore_engine(&[&snap], None, no_host(), system_clock()).unwrap();
        let v = r.eval("el.click(); [n, el===document.getElementById('b')]").unwrap();
        assert_eq!(v, json!([i, true]));
        snap = r.snapshot_full();
    }
}

#[test]
fn onclick_idl_property_and_preact_detection() {
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    // Preact probes 'onclick' in element to identify standard DOM events.
    assert_eq!(e.eval("'onclick' in document.createElement('button')").unwrap(), json!(true));
    assert_eq!(e.eval("'oninput' in document.createElement('input') && 'onsubmit' in document.createElement('form')").unwrap(), json!(true));
    assert_eq!(e.eval("document.createElement('button').onclick").unwrap(), Value::Null);
    e.eval("globalThis.hits=[]; const b=document.createElement('button'); document.body.appendChild(b); b.onclick=()=>hits.push('handler'); b.addEventListener('click',()=>hits.push('listener')); globalThis.b=b").unwrap();
    assert_eq!(e.eval("b.click(); hits").unwrap(), json!(["handler", "listener"]));
    // Replace keeps one handler, null removes.
    e.eval("b.onclick=()=>hits.push('replaced'); b.click()").unwrap();
    assert_eq!(e.eval("hits").unwrap(), json!(["handler", "listener", "replaced", "listener"]));
    e.eval("b.onclick=null; b.click()").unwrap();
    assert_eq!(e.eval("hits.length").unwrap(), json!(5));
    // Handler function is guest heap state and survives snapshot/restore.
    e.eval("b.onclick=()=>hits.push('survived')").unwrap();
    let snap = e.snapshot_full();
    let mut r = restore_engine(&[&snap], None, no_host(), system_clock()).unwrap();
    assert_eq!(r.eval("typeof b.onclick").unwrap(), json!("function"));
    r.eval("b.click()").unwrap();
    assert_eq!(r.eval("hits[hits.length-1]").unwrap(), json!("survived"));
}

#[test]
fn preact_onclick() {
    let preact = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../node_modules/preact/dist/preact.umd.js"))
        .expect("preact umd present in repo node_modules");
    let hooks = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../node_modules/preact/hooks/dist/hooks.umd.js")).unwrap();
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval(&preact).unwrap();
    e.eval(&hooks).unwrap();
    e.eval(r#"
      preact.options.debounceRendering = (cb) => cb();
      globalThis.clicks = 0;
      function App() {
        const [count, setCount] = preactHooks.useState(10);
        return preact.h('button', { id: 'c', onClick: () => { clicks++; setCount(count + 1); } }, 'count:' + count);
      }
      const root = document.createElement('div');
      document.body.appendChild(root);
      preact.render(preact.h(App), root);
      globalThis.root = root;
    "#).unwrap();
    assert_eq!(e.eval("document.getElementById('c').textContent").unwrap(), json!("count:10"));
    e.eval("document.getElementById('c').click()").unwrap();
    assert_eq!(e.eval("[clicks, document.getElementById('c').textContent]").unwrap(), json!([1, "count:11"]));
    let snap = e.snapshot_full();
    let mut r = restore_engine(&[&snap], None, no_host(), system_clock()).unwrap();
    r.eval("document.getElementById('c').click()").unwrap();
    assert_eq!(r.eval("[clicks, document.getElementById('c').textContent]").unwrap(), json!([2, "count:12"]));
}

#[test]
fn form_custom_shadow_restore() {
    let mut e = create_engine(no_host(), system_clock()).unwrap();
    e.eval(r#"
      document.body.innerHTML = '<form id=f><input id=i value="x"></form><x-el id=x></x-el>';
      document.getElementById('i').value = 'typed';
      class XEl extends HTMLElement { constructor(){ super(); this.state=7; this.attachShadow({mode:'open'}).innerHTML='<span>shadow</span>'; } }
      customElements.define('x-el', XEl);
      const x = document.createElement('x-el'); x.id='x2'; document.body.appendChild(x);
    "#).unwrap();
    let snap = e.snapshot_full();
    let mut r = restore_engine(&[&snap], None, no_host(), system_clock()).unwrap();
    assert_eq!(r.eval("document.getElementById('i').value").unwrap(), json!("typed"));
    assert_eq!(r.eval("document.getElementById('x2').state").unwrap(), json!(7));
    assert_eq!(r.eval("document.getElementById('x2').shadowRoot.textContent").unwrap(), json!("shadow"));
}

#[test]
fn host_functions_and_mismatch() {
    let mut e = create_engine(ping_host(), system_clock()).unwrap();
    assert_eq!(e.eval("ping('hi')").unwrap(), json!("pong:hi"));
    let snap = e.snapshot_full();
    let err = restore_engine(&[&snap], None, no_host(), system_clock()).err().unwrap();
    assert_eq!(err.code, "host-table-mismatch");
    let mut r = restore_engine(&[&snap], None, ping_host(), system_clock()).unwrap();
    assert_eq!(r.eval("ping('again')").unwrap(), json!("pong:again"));
}

#[test]
fn base_diff_and_corruption() {
    let base = create_base_image(no_host(), system_clock()).unwrap();
    let mut tab = fork_engine(&base, no_host(), system_clock()).unwrap();
    tab.eval("globalThis.n=5; document.body.innerHTML='<p>hi</p>'").unwrap();
    let diff = tab.snapshot();
    assert_eq!(decode_header(&diff).unwrap().kind, "pagediff");
    assert!(diff.len() < base.len());
    let mut r = restore_engine(&[&diff], Some(&base), no_host(), system_clock()).unwrap();
    assert_eq!(r.eval("[n, document.body.textContent]").unwrap(), json!([5, "hi"]));
    let mut bad = diff.clone();
    let last = bad.len() - 1;
    bad[last] ^= 0xff;
    let err = restore_engine(&[&bad], Some(&base), no_host(), system_clock()).err().unwrap();
    assert_eq!(err.code, "checksum-mismatch");
    // Missing base refused.
    let err = restore_engine(&[&diff], None, no_host(), system_clock()).err().unwrap();
    assert!(["missing-base", "base-mismatch"].contains(&err.code), "{}", err.code);
}

#[test]
fn pool_tenant_isolation() {
    let base = create_base_image(no_host(), system_clock()).unwrap();
    let pool = Pool::new(1, no_host(), system_clock(), Some(base.clone()));
    pool.warmup(1).unwrap();
    let mut a = pool.fork().unwrap();
    a.eval("globalThis.secret='tenant-a'; localStorage.setItem('k','a'); document.body.innerHTML='<p>a</p>'").unwrap();
    a.dispose();
    let mut b = pool.fork().unwrap();
    assert_eq!(b.eval("typeof secret").unwrap(), json!("undefined"));
    assert_eq!(b.eval("localStorage.getItem('k')").unwrap(), Value::Null);
    assert_eq!(b.eval("document.body.textContent").unwrap(), json!(""));
    b.dispose();
    assert!(pool.stats().hits >= 1);
}

#[test]
fn timers_and_promise_across_restore() {
    let clock: Clock = Arc::new(|| 1000.0);
    let mut e = create_engine(no_host(), clock.clone()).unwrap();
    e.eval("globalThis.fired=0; setTimeout(()=>fired++, 10); globalThis.p=Promise.resolve(3); p.then(v=>globalThis.pv=v)").unwrap();
    let snap = e.snapshot_full();
    let later: Clock = Arc::new(|| 2000.0);
    let mut r = restore_engine(&[&snap], None, no_host(), later).unwrap();
    r.tick().unwrap();
    assert_eq!(r.eval("[fired, pv]").unwrap(), json!([1, 3]));
}

#[test]
fn js_snapshot_container_decodes_image_refused() {
    let bytes = include_bytes!("fixtures/js-snapshot.bin");
    // Container format is shared: header and payload decode and materialize.
    let (header, memory) = materialize_snapshot(&[bytes]).unwrap();
    assert_eq!(header.kind, "full");
    assert_eq!(memory.len(), header.memory_size);
    assert!(header.engine_abi.is_none());
    // Memory image belongs to the Emscripten guest binary: restore refused.
    let err = restore_engine(&[bytes], None, no_host(), system_clock()).err().unwrap();
    assert_eq!(err.code, "engine-abi-mismatch");
}

#[test]
fn cross_process_cli() {
    let bin = env!("CARGO_BIN_EXE_stasis-x5");
    let dir = std::env::temp_dir().join(format!("stasis-x5-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let base = dir.join("base.bin");
    let diff = dir.join("diff.bin");
    let run = |args: &[&str]| {
        let out = std::process::Command::new(bin).args(args).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    run(&["base", base.to_str().unwrap()]);
    run(&["fork", base.to_str().unwrap(), diff.to_str().unwrap(), "globalThis.n=9; document.body.innerHTML='<button id=b onclick=void(0)>x</button>'; document.getElementById('b').onclick=()=>n++"]);
    let out = run(&["restore-diff", base.to_str().unwrap(), diff.to_str().unwrap(), "document.getElementById('b').click(); n"]);
    assert_eq!(out, "10");
}
