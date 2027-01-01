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

#[test]
fn malformed_snapshot_container_enforces_output_and_page_bounds() {
    use stasis_x5_engine::format::{encode_snapshot, EncodeOptions, sha256_hex, MAX_CHAIN_ARTIFACTS};
    let mut memory = vec![0u8; PAGE_SIZE*2];
    let before=memory.clone();
    let full = encode_snapshot(EncodeOptions {
        kind:"full", memory:&memory, host_table_version:2, host_table_hash:sha256_hex(b"host"),
        base_id:None,base_version:None,chain_depth:0,diff_image:None,page_size:None,
        dirty_page_count:None,image_page_hash:None,rebased_from:None,
    });
    let altered=change_header(&full, |h| h["memorySize"]=json!(1));
    assert_eq!(decode_snapshot(&altered).unwrap_err().code,"decompress-failed");
    let altered=change_header(&full, |h| h["memorySize"]=json!(2147483649u64));
    assert_eq!(decode_snapshot(&altered).unwrap_err().code,"snapshot-memory-limit");
    let altered=change_header(&full, |h| h["memorySha256"]=Value::Null);
    assert_eq!(decode_snapshot(&altered).unwrap_err().code,"checksum-mismatch");
    let mut diff=vec![0u8;2*(4+PAGE_SIZE)];
    diff[8..].fill(0xAA);
    let snap=encode_snapshot(EncodeOptions {
        kind:"pagediff",memory:&memory,host_table_version:2,host_table_hash:sha256_hex(b"host"),
        base_id:None,base_version:None,chain_depth:0,diff_image:Some(diff),page_size:Some(PAGE_SIZE),
        dirty_page_count:Some(2),image_page_hash:Some(sha256_hex(b"image")),rebased_from:None,
    });
    let altered=change_header(&snap, |h| h["pageSize"]=json!(0));
    assert_eq!(decode_snapshot(&altered).unwrap_err().code,"bad-page");
    let altered=change_header(&snap, |h| h["dirtyPageCount"]=json!(9007199254740991u64));
    assert_eq!(decode_snapshot(&altered).unwrap_err().code,"bad-page");
    let (header,image)=decode_snapshot(&snap).unwrap();
    assert_eq!(apply_page_diff(&mut memory,&image,&header,None).unwrap_err().code,"bad-page");
    assert_eq!(memory,before);
    let chain=vec![full.as_slice();MAX_CHAIN_ARTIFACTS+1];
    assert_eq!(materialize_snapshot(&chain).unwrap_err().code,"chain-too-deep");
    let altered=change_header(&full, |h| h["padding"]=json!("x".repeat(65536)));
    assert_eq!(decode_snapshot(&altered).unwrap_err().code,"bad-header");
    let base=create_base_image(host(),system_clock()).unwrap();
    let chain=vec![base.as_slice();MAX_CHAIN_ARTIFACTS+1];
    assert_eq!(restore_engine(&chain,None,host(),system_clock()).err().unwrap().code,"chain-too-deep");
}

#[test]
fn rust_pool_repeated_warmup_and_abandoned_leases_respect_capacity() {
    let base=create_base_image(host(),system_clock()).unwrap();
    let pool=Pool::new(1,host(),system_clock(),Some(base));
    pool.warmup(1).unwrap();
    pool.warmup(1).unwrap();
    assert_eq!(pool.stats().retained,1);
    assert_eq!(pool.stats().idle,1);
    let lease=pool.fork().unwrap();
    pool.warmup(1).unwrap();
    assert_eq!(pool.stats().retained,1);
    assert_eq!(pool.stats().idle,0);
    drop(lease); // no explicit dispose
    assert_eq!(pool.stats().retained,0);
    pool.warmup(1).unwrap();
    assert_eq!(pool.stats().idle,1);
    let mut next=pool.fork().unwrap();
    assert_eq!(next.eval("typeof marker").unwrap(),json!("undefined"));
    next.dispose();
    assert_eq!(pool.stats().idle,1);
}

#[test]
fn guest_outer_memory_ceiling_is_enforced_and_restore_reauthorizes_size() {
    const MIB:usize=1024*1024;
    let low=GuestResourceLimits{max_guest_memory_bytes:16*MIB,..Default::default()};
    let high=GuestResourceLimits{max_guest_memory_bytes:64*MIB,..Default::default()};
    let mut small=create_engine_with_limits(host(),system_clock(),low).unwrap();
    assert!(small.eval("globalThis.large=new ArrayBuffer(32*1024*1024); true").is_err());
    if !small.poisoned(){assert_eq!(small.dirty_pages().1*PAGE_SIZE,16*MIB);}
    small.dispose();
    let mut large=create_engine_with_limits(host(),system_clock(),high).unwrap();
    assert_eq!(large.eval("globalThis.large=new ArrayBuffer(32*1024*1024); large.byteLength").unwrap(),json!(32*MIB));
    let snapshot=large.snapshot_full();
    assert!(decode_header(&snapshot).unwrap().memory_size>16*MIB);
    assert_eq!(restore_engine_with_limits(&[&snapshot],None,host(),system_clock(),low).err().unwrap().code,"guest-memory-limit");
    let mut restored=restore_engine_with_limits(&[&snapshot],None,host(),system_clock(),high).unwrap();
    assert_eq!(restored.eval("large.byteLength").unwrap(),json!(32*MIB));
    assert!(restored.eval("globalThis.second=new ArrayBuffer(64*1024*1024); true").is_err());
    if !restored.poisoned(){assert!(restored.dirty_pages().1*PAGE_SIZE<=64*MIB);}
    let pool=Pool::new_with_limits(1,host(),system_clock(),None,low).unwrap();
    pool.warmup(1).unwrap();
    let mut a=pool.fork().unwrap();
    let mut b=pool.fork().unwrap(); // cold fallback must also honor policy
    assert!(a.eval("new ArrayBuffer(32*1024*1024)").is_err());
    assert!(b.eval("new ArrayBuffer(32*1024*1024)").is_err());
}
