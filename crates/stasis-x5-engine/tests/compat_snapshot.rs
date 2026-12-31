use serde_json::{json, Value};
use stasis_x5_engine::*;

fn host() -> HostTable { host_table(vec![]) }

fn change_header(snapshot: &[u8], change: impl FnOnce(&mut Value)) -> Vec<u8> {
    let len = u32::from_le_bytes(snapshot[8..12].try_into().unwrap()) as usize;
    let mut header: Value = serde_json::from_slice(&snapshot[12..12 + len]).unwrap();
    change(&mut header);
    let header = serde_json::to_vec(&header).unwrap();
    let mut altered = snapshot[..8].to_vec();
    altered.extend_from_slice(&(header.len() as u32).to_le_bytes());
    altered.extend_from_slice(&header);
    altered.extend_from_slice(&snapshot[12 + len..]);
    altered
}

#[test]
fn native_snapshot_pins_guest_binary_and_bootstrap() {
    let base = create_base_image(host(), system_clock()).unwrap();
    let h = decode_header(&base).unwrap();
    assert_eq!(h.engine_abi.as_deref(), Some(ENGINE_ABI));
    assert_eq!(h.guest_image_sha256.as_ref().unwrap().len(), 64);

    let outdated = change_header(&base, |h| h["engineAbi"] = json!("rust-wasmtime-quickjs-1"));
    assert_eq!(restore_engine(&[&outdated], None, host(), system_clock()).err().unwrap().code, "engine-abi-mismatch");

    let wrong_build = change_header(&base, |h| h["guestImageSha256"] = json!("0".repeat(64)));
    assert_eq!(restore_engine(&[&wrong_build], None, host(), system_clock()).err().unwrap().code, "guest-image-mismatch");
    let mut tab = fork_engine(&base, host(), system_clock()).unwrap();
    tab.eval("globalThis.sample = 42").unwrap();
    let diff = tab.snapshot();
    let wrong = change_header(&diff, |h| h["guestImageSha256"] = json!("0".repeat(64)));
    assert_eq!(restore_engine(&[&wrong], Some(&base), host(), system_clock()).err().unwrap().code, "guest-image-mismatch");
    assert_eq!(compact_chain(&[&base, &wrong], &host()).err().unwrap().code, "guest-image-mismatch");
    assert_eq!(restore_engine(&[], None, host(), system_clock()).err().unwrap().code, "empty-chain");
}

#[test]
fn grown_guest_rebases_and_restores_in_fresh_instance() {
    let base = create_base_image(host(), system_clock()).unwrap();
    let mut tab = fork_engine(&base, host(), system_clock()).unwrap();
    // Larger-than-initial-memory module/network payload. Keep it live through
    // the snapshot; a tiny synthetic heap would not exercise WASM growth.
    tab.eval("globalThis.big = new Uint8Array(24*1024*1024); big[0]=17; big[big.length-1]=93").unwrap();
    assert!(tab.memory_image().len() > DEFAULT_MEMORY_BYTES);
    assert_eq!(tab.snapshot_incremental(&[&base]).err().unwrap().code, "memory-size-changed");
    let snap = tab.snapshot();
    let h = decode_header(&snap).unwrap();
    assert_eq!(h.kind, "full");
    assert!(h.memory_size > DEFAULT_MEMORY_BYTES);
    drop(tab);
    let mut restored = restore_engine(&[&snap], None, host(), system_clock()).unwrap();
    assert_eq!(restored.eval("[big.length,big[0],big[big.length-1]]").unwrap(), json!([24*1024*1024,17,93]));
}

#[test]
fn expanded_pool_instance_is_not_reused_as_default_size() {
    let base = create_base_image(host(), system_clock()).unwrap();
    let pool = Pool::new(1, host(), system_clock(), Some(base));
    pool.warmup(1).unwrap();
    let mut tab = pool.fork().unwrap();
    tab.eval("globalThis.big = new Uint8Array(24*1024*1024); big[0] = 177").unwrap();
    tab.dispose();
    let mut clean = pool.fork().unwrap();
    assert_eq!(clean.memory_image().len(), DEFAULT_MEMORY_BYTES);
    assert_eq!(clean.eval("typeof big").unwrap(), json!("undefined"));
}

#[test]
fn cached_base_multidelta_chain_uses_current_page_index() {
    let base = create_base_image(host(), system_clock()).unwrap();
    let mut tab = fork_engine(&base, host(), system_clock()).unwrap();
    tab.eval("globalThis.bytes = new Uint8Array(262144); bytes[5000]=17").unwrap();
    let one = tab.snapshot_opts(false, false);
    tab.eval("bytes[195000]=93").unwrap();
    let two = tab.snapshot_incremental(&[&base, &one]).unwrap();
    drop(tab);
    let mut restored = restore_engine(&[&base,&one,&two],None,host(),system_clock()).unwrap();
    assert_eq!(restored.eval("[bytes[5000],bytes[195000]]").unwrap(),json!([17,93]));
}
