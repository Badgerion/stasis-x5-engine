// Stasis X5 engine core, Rust host.
//
// Guest: QuickJS compiled to WebAssembly (guest/shim.c over vendored
// QuickJS, built as a WASI reactor). The entire guest heap lives in WASM
// linear memory. snapshot() serializes that memory with the shared v2
// header, as a full image or a dirty-page diff against a shared base.
// restore creates or checks out a WASM instance, re-registers host
// functions in identical deterministic order, verifies the host table hash
// and engine ABI, then overwrites linear memory with the snapshot image.
//
// Host boundary: host functions are not in the snapshot. The guest heap
// stores host ids, so registration order is part of the format. The table
// is sorted by name, internal primitives first, hashed into the header.
// Restore with a different table is refused with a named error.
//
// Why wasmtime plus our own QuickJS WASM build, not rquickjs native:
// native QuickJS heap objects live in host process memory with host
// pointers, so there is no linear memory image to serialize. The snapshot
// mechanism requires the guest heap inside WASM linear memory. Driving the
// old Emscripten module through wasmtime was rejected: its imports and
// exports are minified and its runtime glue is JavaScript, so the Rust
// host would reimplement an undocumented ABI. Our shim exports named
// functions and imports exactly two host primitives.
use crate::format::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{self, Write};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use wasmtime::{Caller, Engine as WasmEngine, Linker, Memory, MemoryType, Module, Store, StoreLimits, StoreLimitsBuilder, TypedFunc};

const MAX_HOST_BRIDGE_BYTES: usize = 64 * 1024 * 1024;
pub(crate) const RAW_MODULE_PREFIX: &str = "__stasisResolveLargeModule_";
pub(crate) const MAX_RAW_MODULE_BYTES: usize = 32 * 1024 * 1024;
fn is_raw_module_host(name: &str) -> bool {
    name.strip_prefix(RAW_MODULE_PREFIX).is_some_and(|s| s.len()==64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}
struct BoundedHostOutput(Vec<u8>);
impl Write for BoundedHostOutput {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > MAX_HOST_BRIDGE_BYTES.saturating_sub(self.0.len()) {
            return Err(io::Error::new(io::ErrorKind::InvalidData,"host response size invalid"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> { Ok(()) }
}
pub const HOST_TABLE_VERSION: u32 = 2;
pub const BASE_VERSION: u32 = 2;
pub const DEFAULT_MEMORY_BYTES: usize = 16 * 1024 * 1024;
pub const DEFAULT_NESTED_WASM_MEMORY_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_NESTED_WASM_MEMORY_BYTES: usize = 64 * 1024 * 1024;
fn validate_nested_wasm_memory(bytes: usize) -> Result<()> {
    if !(DEFAULT_NESTED_WASM_MEMORY_BYTES..=MAX_NESTED_WASM_MEMORY_BYTES).contains(&bytes) || bytes % 65536 != 0 {
        return Err(StasisSnapshotError::new("nested-wasm-memory-policy", "nested Wasm memory must be page-aligned between 16 and 64 MiB"));
    }
    Ok(())
}

/// Trusted host-selected outer and nested Wasm memory admission limits.
#[derive(Debug, Clone, Copy)]
pub struct GuestResourceLimits {
    pub max_guest_memory_bytes: usize,
    pub nested_wasm_memory_bytes: usize,
    /// Explicit bounded large nested-module profile (restore reauthorization required).
    pub experimental_large_nested_wasm: bool,
    /// Separately admitted legacy-EH validation profile.
    pub experimental_legacy_nested_wasm: bool,
    /// Separately admitted legacy-EH execution.
    pub experimental_legacy_nested_wasm_execution: bool,
}
impl Default for GuestResourceLimits {
    fn default() -> Self { Self { max_guest_memory_bytes: MAX_SNAPSHOT_MEMORY_BYTES, nested_wasm_memory_bytes: DEFAULT_NESTED_WASM_MEMORY_BYTES, experimental_large_nested_wasm:false,experimental_legacy_nested_wasm:false,experimental_legacy_nested_wasm_execution:false } }
}
impl GuestResourceLimits {
    fn validate(self) -> Result<()> {
        validate_nested_wasm_memory(self.nested_wasm_memory_bytes)?;
        if self.experimental_legacy_nested_wasm_execution&&(!self.experimental_legacy_nested_wasm||self.max_guest_memory_bytes<768*1024*1024){return Err(StasisSnapshotError::new("nested-wasm-legacy-execution-policy","legacy nested Wasm execution requires legacy authorization and 768 MiB admitted outer memory"));}
        if self.experimental_legacy_nested_wasm&&!self.experimental_large_nested_wasm{return Err(StasisSnapshotError::new("nested-wasm-legacy-policy","legacy nested Wasm profile requires large nested Wasm authorization"));}
        if self.experimental_large_nested_wasm && self.max_guest_memory_bytes<512*1024*1024 {return Err(StasisSnapshotError::new("nested-wasm-large-policy", "large nested Wasm profile requires at least 512 MiB admitted outer memory"));}
        if !(DEFAULT_MEMORY_BYTES..=MAX_SNAPSHOT_MEMORY_BYTES).contains(&self.max_guest_memory_bytes) || self.max_guest_memory_bytes % 65536 != 0 {
            return Err(StasisSnapshotError::new("guest-memory-policy", "outer Wasm memory must be page-aligned between 16 MiB and 2 GiB"));
        }
        Ok(())
    }
}
/// Opt-in wall-clock deadline for Wasmtime guest execution. Host callbacks
/// cannot be interrupted while they execute in native Rust.
#[derive(Debug, Clone, Copy, Default)]
pub enum GuestExecutionPolicy {
    #[default]
    Cooperative,
    EpochDeadline(Duration),
}
impl GuestExecutionPolicy {
    fn validate(self) -> Result<()> {
        if let Self::EpochDeadline(duration) = self {
            if duration.is_zero() || duration > Duration::from_secs(86400) {
                return Err(StasisSnapshotError::new("guest-deadline-policy", "guest deadline must be positive and no longer than 24 hours"));
            }
        }
        Ok(())
    }
    fn instrumented(self) -> bool { matches!(self, Self::EpochDeadline(_)) }
}
const GUEST_WASM: &[u8] = include_bytes!("../../../assets/guest.wasm");
const GUEST_BOOTSTRAP: &str = include_str!("../../../assets/guest.js");
#[cfg(not(feature = "host-parse"))]
const INTERNAL_HOST: &[&str] = &["__stasisNow", "__stasisRandomBytes"];
#[cfg(feature = "host-parse")]
const INTERNAL_HOST: &[&str] = &["__stasisNow", "__stasisNativeLayout", "__stasisRandomBytes"];

pub type HostFn = Arc<dyn Fn(&[Value]) -> std::result::Result<Value, String> + Send + Sync>;
pub type Clock = Arc<dyn Fn() -> f64 + Send + Sync>;
pub type HostTable = Vec<(String, HostFn)>;

pub fn host_table(mut entries: Vec<(String, HostFn)>) -> HostTable {
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    entries
}
pub fn system_clock() -> Clock {
    Arc::new(|| {
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
    })
}

pub fn host_table_description(host: &HostTable) -> Value {
    json!({
        "version": HOST_TABLE_VERSION,
        "internal": INTERNAL_HOST,
        "user": host.iter().map(|(n, _)| n.clone()).collect::<Vec<_>>(),
    })
}
pub fn host_table_hash(host: &HostTable) -> String {
    sha256_hex(host_table_description(host).to_string().as_bytes())
}

struct HostState {
    host: HostTable,
    clock: Clock,
    cache: Option<(i32, i32, Vec<u8>)>,
    limits: StoreLimits,
    deadline: Option<Instant>,
}

fn wasm_engine(epoch: bool) -> &'static WasmEngine {
    static ENGINE: OnceLock<WasmEngine> = OnceLock::new();
    static EPOCH_ENGINE: OnceLock<WasmEngine> = OnceLock::new();
    let slot = if epoch { &EPOCH_ENGINE } else { &ENGINE };
    slot.get_or_init(|| {
        let mut config = wasmtime::Config::new();
        // Leave native Wasm frames enough room for the guest's own 256 KiB
        // checked linear C stack; the native ceiling remains below the
        // ordinary 2 MiB Rust thread stack. Guest recursion must throw,
        // not trap the outer Wasm instance before its guard fires.
        config.max_wasm_stack(1024 * 1024);
        config.epoch_interruption(epoch);
        let engine = WasmEngine::new(&config).expect("wasmtime engine");
        if epoch {
            // One shared ticker, not a sleeper thread for every evaluation.
            // The store callback uses monotonic time so concurrent stores
            // can have independent deadlines despite sharing this epoch.
            let ticker = engine.clone();
            std::thread::Builder::new().name("stasis-epoch".into()).spawn(move || loop {
                std::thread::sleep(Duration::from_millis(5));
                ticker.increment_epoch();
            }).expect("stasis epoch ticker");
        }
        engine
    })
}
#[cfg(unix)]
#[path="compiled_cache.rs"]
mod compiled_cache;

fn guest_module(epoch: bool) -> &'static Module {
    static MODULE: OnceLock<Module> = OnceLock::new();
    static EPOCH_MODULE: OnceLock<Module> = OnceLock::new();
    let slot = if epoch { &EPOCH_MODULE } else { &MODULE };
    slot.get_or_init(|| {
        // Serialized Wasmtime modules are native executable artifacts,
        // not snapshots or ordinary untrusted cached data. On Unix only
        // an admitted private directory and opened, verified file are used.
        #[cfg(unix)]
        let cache = {
            let key=compiled_cache::envelope_key(GUEST_WASM,wasm_engine(epoch),epoch);
            let name=format!("guest-{}{}-checked-v1.cwasm",&sha256_hex(&key)[..16],if epoch {"-epoch"}else{""});
            match compiled_cache::CacheDirectory::from_environment() {
                Some(dir)=>match dir.read(&name){
                    Ok(Some(bytes))=>{
                        // SAFETY: a verified private opened artifact with
                        // expected identity, exact length and payload SHA256
                        // guards against path substitution and accidental
                        // corruption. The same user/trusted host can forge
                        // a digest and remains outside this boundary.
                        if let Some(payload)=compiled_cache::decode_envelope(&key,&bytes){
                            if let Ok(module)=unsafe{Module::deserialize(wasm_engine(epoch),payload)}{return module;}
                        }
                        Some((dir,name,key))
                    }
                    Ok(None)=>Some((dir,name,key)),
                    Err(_)=>None, // uncertain cache: do not read or publish
                },
                None=>None,
            }
        };
        let module = Module::new(wasm_engine(epoch), GUEST_WASM).expect("guest module");
        #[cfg(unix)]
        if let Some((dir,name,key))=cache {
            if let Ok(payload)=module.serialize(){if let Ok(bytes)=compiled_cache::encode_envelope(&key,&payload){let _=dir.publish(&name,&bytes);}}
        }
        module
    })
}

struct Instance {
    store: Store<HostState>,
    memory: Memory,
    eval_fn: TypedFunc<(i32, i32), i32>,
    eval_frame_fn: TypedFunc<(i32, i32, i32), i32>,
    raw_network_fn: TypedFunc<(i32,i32,i32,i32),i32>,
    alloc_fn: TypedFunc<i32, i32>,
    free_fn: TypedFunc<i32, ()>,
    result_ptr_fn: TypedFunc<(), i32>,
    result_len_fn: TypedFunc<(), i32>,
    register_fn: TypedFunc<(i32, i32, i32), i32>,
    set_nested_wasm_memory_fn: TypedFunc<i32, i32>,
    nested_wasm_memory_fn: TypedFunc<(), i32>,
    set_large_nested_wasm_fn: TypedFunc<i32, i32>,
    large_nested_wasm_fn: TypedFunc<(), i32>,
    set_legacy_nested_wasm_fn: TypedFunc<i32,i32>,
    legacy_nested_wasm_fn: TypedFunc<(),i32>,
    set_legacy_nested_wasm_execution_fn: TypedFunc<i32,i32>,
    legacy_nested_wasm_execution_fn: TypedFunc<(),i32>,
    worker_pressure_fn: TypedFunc<(), i32>,
}

fn secure_random_entry() -> (String, HostFn) {
    ("__stasisRandomBytes".into(), Arc::new(|args| {
        let n = match args {
            [n] => n.as_u64().filter(|n| *n <= 65536).ok_or("invalid entropy request")?,
            _ => return Err("invalid entropy request".into()),
        };
        let mut bytes = vec![0u8; n as usize];
        getrandom::fill(&mut bytes).map_err(|_| "OS entropy unavailable".to_string())?;
        Ok(json!(bytes))
    }))
}

fn configure_epoch_store(store: &mut Store<HostState>) {
    store.set_epoch_deadline(1);
    store.epoch_deadline_callback(|ctx| {
        if ctx.data().deadline.is_some_and(|deadline| Instant::now() >= deadline) {
            Err(wasmtime::Trap::Interrupt.into())
        } else {
            Ok(wasmtime::UpdateDeadline::Continue(1))
        }
    });
}

fn make_instance(host: HostTable, clock: Clock, memory_limit: usize, policy: GuestExecutionPolicy) -> Result<Instance> {
    let epoch = policy.instrumented();
    let engine = wasm_engine(epoch);
    let mut linker = Linker::new(engine);
    linker
        .func_wrap("env", "stasis_now", |caller: Caller<'_, HostState>| -> wasmtime::Result<f64> {
            // User-provided clocks are arbitrary host code. Convert an
            // unwinding panic to a guest trap so the instance is discarded.
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (caller.data().clock)()))
                .map_err(|_| wasmtime::Error::msg("guest clock callback panicked"))
        })
        .map_err(wrap_err)?;
    linker
        .func_wrap(
            "env",
            "stasis_host_call",
            |mut caller: Caller<'_, HostState>, seq: i32, id: i32, args_ptr: i32, args_len: i32, out_ptr: i32, out_cap: i32| -> i32 {
                if args_len < 0 || args_len as usize > MAX_HOST_BRIDGE_BYTES { return -1; }
                let raw=caller.data().host.get(id as usize).is_some_and(|(name,_)|is_raw_module_host(name));
                if raw && out_cap == -1 {
                    if caller.data().cache.as_ref().is_some_and(|(s,i,_)|*s==seq && *i==id){caller.data_mut().cache=None;}
                    return 0;
                }
                if out_cap<0 {return -1;}
                let Some(memory)=caller.get_export("memory").and_then(|e|e.into_memory()) else { return -1; };
                if caller.data().cache.as_ref().is_some_and(|(cached_seq,cached_id,_)|*cached_seq==seq && *cached_id==id) {
                    if out_cap==0 { return caller.data().cache.as_ref().unwrap().2.len() as i32; }
                    let (_,_,bytes)=caller.data_mut().cache.take().unwrap();
                    if raw && out_cap as usize!=bytes.len(){return -1;}
                    let n=bytes.len().min(out_cap as usize);
                    if out_ptr<0 || memory.write(&mut caller,out_ptr as usize,&bytes[..n]).is_err() {return -1;}
                    return n as i32;
                }
                caller.data_mut().cache=None;
                if out_cap!=0 || args_ptr<0 || (args_ptr as usize).checked_add(args_len as usize).is_none_or(|end|end>memory.data_size(&caller)){return -1;}
                if raw && (args_len<1 || args_len>8192 || out_ptr<0 || out_ptr as usize>MAX_RAW_MODULE_BYTES){return -1;}
                let mut buf=vec![0u8;args_len as usize];
                if memory.read(&caller,args_ptr as usize,&mut buf).is_err(){return -1;}
                if raw {
                    let Ok(url)=String::from_utf8(buf) else{return -1;};
                    let Some((_,f))=caller.data().host.get(id as usize) else{return -1;};
                    let Ok(Ok(result))=std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(&[Value::String(url)]))) else{return -1;};
                    let bytes=match result {
                        Value::Null=>return -2,
                        Value::String(text) if text.len()<=out_ptr as usize && text.len()<=MAX_RAW_MODULE_BYTES=>text.into_bytes(),
                        _=>return -1,
                    };
                    let len=bytes.len() as i32;
                    caller.data_mut().cache=Some((seq,id,bytes));
                    return len;
                }
                let Ok(args)=serde_json::from_slice::<Vec<Value>>(&buf) else {return -1;};
                #[cfg(feature = "host-parse")]
                let internal = if id == -2 { Some(secure_random_entry()) } else if id == -1 {
                    Some(crate::parse::relayout_host_entry(crate::parse::TransferOptions::default()))
                } else { None };
                #[cfg(not(feature = "host-parse"))]
                let internal = if id == -2 { Some(secure_random_entry()) } else { None };
                let result = match internal.as_ref().or_else(|| caller.data().host.get(id as usize)) {
                    Some((_, f)) => match f(&args) {
                        Ok(v) if v.is_null() && false => json!({"u": 1}),
                        Ok(v) => json!({"v": v}),
                        Err(e) => json!({"e": e}),
                    },
                    None => json!({"e": format!("unknown host id {id}")}),
                };
                // Serialize directly through a bounded writer rather than
                // allocating an unbounded String before checking its size.
                let mut writer=BoundedHostOutput(Vec::new());
                if serde_json::to_writer(&mut writer,&result).is_err(){return -1;}
                let len=writer.0.len() as i32;
                caller.data_mut().cache=Some((seq,id,writer.0));
                len
            },
        )
        .map_err(wrap_err)?;
    // Minimal WASI stubs: the guest only needs these four imports.
    linker.func_wrap("wasi_snapshot_preview1", "fd_write", |_: Caller<'_, HostState>, _: i32, _: i32, _: i32, _: i32| -> i32 { 0 }).map_err(wrap_err)?;
    // No preopened filesystem directories are provided to the nested interpreter.
    linker.func_wrap("wasi_snapshot_preview1", "fd_prestat_get", |_: Caller<'_, HostState>, _: i32, _: i32| -> i32 { 8 }).map_err(wrap_err)?;
    linker.func_wrap("wasi_snapshot_preview1", "fd_prestat_dir_name", |_: Caller<'_, HostState>, _: i32, _: i32, _: i32| -> i32 { 8 }).map_err(wrap_err)?;
    linker.func_wrap("wasi_snapshot_preview1", "fd_close", |_: Caller<'_, HostState>, _: i32| -> i32 { 0 }).map_err(wrap_err)?;
    linker.func_wrap("wasi_snapshot_preview1", "fd_seek", |_: Caller<'_, HostState>, _: i32, _: i64, _: i32, _: i32| -> i32 { 0 }).map_err(wrap_err)?;
    // QuickJS Date uses WASI CLOCK_REALTIME. Expose only the embedder's
    // explicit epoch clock, with the same semantics as the Node host.
    linker.func_wrap("wasi_snapshot_preview1", "clock_time_get", |mut c: Caller<'_, HostState>, id: i32, _: i64, pointer: i32| -> i32 {
        if id != 0 { return if (1..=3).contains(&id) {58} else {28}; }
        let Some(memory) = c.get_export("memory").and_then(|e| e.into_memory()) else { return 21; };
        let offset=pointer as u32 as usize;
        if offset.checked_add(8).is_none_or(|end| end>memory.data_size(&c)) { return 21; }
        let Ok(ms)=std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (c.data().clock)())) else { return 29; };
        if !ms.is_finite() || ms<0.0 { return 28; }
        let whole=ms.floor();
        // Split the conversion to preserve millisecond boundaries at the
        // current epoch; reject values beyond the WASI u64 timestamp range.
        if whole>u64::MAX as f64/1_000_000.0 { return 61; }
        let Some(ns)=(whole as u64).checked_mul(1_000_000).and_then(|n| n.checked_add(((ms-whole)*1_000_000.0).floor() as u64)) else { return 61; };
        if memory.write(&mut c,offset,&ns.to_le_bytes()).is_err() { return 21; }
        0
    }).map_err(wrap_err)?;

    linker.func_wrap("wasi_snapshot_preview1", "environ_get", |_: Caller<'_, HostState>, _: i32, _: i32| -> i32 { 0 }).map_err(wrap_err)?;
    linker.func_wrap("wasi_snapshot_preview1", "environ_sizes_get", |mut c: Caller<'_, HostState>, count: i32, size: i32| -> i32 {
        let Some(memory) = c.get_export("memory").and_then(|e| e.into_memory()) else { return 21; };
        if memory.write(&mut c, count as usize, &0i32.to_le_bytes()).is_err() ||
           memory.write(&mut c, size as usize, &0i32.to_le_bytes()).is_err() { return 21; }
        0
    }).map_err(wrap_err)?;
    linker.func_wrap("wasi_snapshot_preview1", "poll_oneoff", |_: Caller<'_, HostState>, _: i32, _: i32, _: i32, _: i32| -> i32 { 52 }).map_err(wrap_err)?;
    linker.func_wrap("wasi_snapshot_preview1", "proc_exit", |_: Caller<'_, HostState>, code: i32| -> wasmtime::Result<()> {
        Err(wasmtime::Error::msg(format!("guest requested process exit {code}")))
    }).map_err(wrap_err)?;

    let mut store = Store::new(engine, HostState { host, clock, cache: None, limits: StoreLimitsBuilder::new().memory_size(memory_limit).build(), deadline: None });
    if epoch {
        configure_epoch_store(&mut store);
    }
    store.limiter(|state| &mut state.limits);
    let module=guest_module(epoch);
    if module.imports().any(|import| import.module()=="env" && import.name()=="memory") {
        let memory=Memory::new(&mut store,MemoryType::new((DEFAULT_MEMORY_BYTES/65536) as u32,Some((memory_limit/65536) as u32))).map_err(wrap_err)?;
        linker.define(&store,"env","memory",memory).map_err(wrap_err)?;
    }
    let instance = linker.instantiate(&mut store, module).map_err(wrap_err)?;
    if let Ok(init) = instance.get_typed_func::<(), ()>(&mut store, "_initialize") {
        init.call(&mut store, ()).map_err(wrap_err)?;
    }
    let memory = instance.get_memory(&mut store, "memory").ok_or_else(|| StasisSnapshotError::new("bad-guest", "guest has no memory export"))?;
    let init_fn: TypedFunc<(), i32> = instance.get_typed_func(&mut store, "stasis_init").map_err(wrap_err)?;
    let eval_fn: TypedFunc<(i32, i32), i32> = instance.get_typed_func(&mut store, "stasis_eval").map_err(wrap_err)?;
    let eval_frame_fn: TypedFunc<(i32, i32, i32), i32> = instance.get_typed_func(&mut store, "stasis_eval_frame").map_err(wrap_err)?;
    let raw_network_fn: TypedFunc<(i32,i32,i32,i32),i32> = instance.get_typed_func(&mut store,"stasis_network_raw_complete").map_err(wrap_err)?;
    let alloc_fn: TypedFunc<i32, i32> = instance.get_typed_func(&mut store, "stasis_alloc").map_err(wrap_err)?;
    let free_fn: TypedFunc<i32, ()> = instance.get_typed_func(&mut store, "stasis_free").map_err(wrap_err)?;
    let result_ptr_fn: TypedFunc<(), i32> = instance.get_typed_func(&mut store, "stasis_result_ptr").map_err(wrap_err)?;
    let result_len_fn: TypedFunc<(), i32> = instance.get_typed_func(&mut store, "stasis_result_len").map_err(wrap_err)?;
    let register_fn: TypedFunc<(i32, i32, i32), i32> = instance.get_typed_func(&mut store, "stasis_register_host").map_err(wrap_err)?;
    if init_fn.call(&mut store, ()).map_err(wrap_err)? != 0 {
        return Err(StasisSnapshotError::new("guest-init", "guest initialization failed"));
    }
    let set_nested_wasm_memory_fn = instance.get_typed_func(&mut store, "stasis_set_nested_wasm_memory_limit").map_err(wrap_err)?;
    let nested_wasm_memory_fn = instance.get_typed_func(&mut store, "stasis_nested_wasm_memory_limit").map_err(wrap_err)?;
    let set_large_nested_wasm_fn=instance.get_typed_func(&mut store,"stasis_set_large_nested_wasm").map_err(wrap_err)?;
    let large_nested_wasm_fn=instance.get_typed_func(&mut store,"stasis_large_nested_wasm").map_err(wrap_err)?;
    let set_legacy_nested_wasm_fn=instance.get_typed_func(&mut store,"stasis_set_legacy_nested_wasm").map_err(wrap_err)?;
    let legacy_nested_wasm_fn=instance.get_typed_func(&mut store,"stasis_legacy_nested_wasm").map_err(wrap_err)?;
    let set_legacy_nested_wasm_execution_fn=instance.get_typed_func(&mut store,"stasis_set_legacy_nested_wasm_execution").map_err(wrap_err)?;
    let legacy_nested_wasm_execution_fn=instance.get_typed_func(&mut store,"stasis_legacy_nested_wasm_execution").map_err(wrap_err)?;
    let worker_pressure_fn = instance.get_typed_func(&mut store, "stasis_worker_pressure").map_err(wrap_err)?;
    let mut inst = Instance { store, memory, eval_fn, eval_frame_fn, raw_network_fn, alloc_fn, free_fn, result_ptr_fn, result_len_fn, register_fn, set_nested_wasm_memory_fn, nested_wasm_memory_fn, set_large_nested_wasm_fn, large_nested_wasm_fn, set_legacy_nested_wasm_fn,legacy_nested_wasm_fn,set_legacy_nested_wasm_execution_fn,legacy_nested_wasm_execution_fn,worker_pressure_fn };
    register_host(&mut inst)?;
    Ok(inst)
}

fn configure_nested_wasm_memory(inst: &mut Instance, bytes: usize, large:bool, legacy:bool,exec:bool) -> Result<()> {
    validate_nested_wasm_memory(bytes)?;
    if inst.set_nested_wasm_memory_fn.call(&mut inst.store, bytes as i32).map_err(wrap_err)? != 0 {
        return Err(StasisSnapshotError::new("nested-wasm-memory-policy", "could not configure nested Wasm memory policy"));
    }
    if inst.set_large_nested_wasm_fn.call(&mut inst.store,large as i32).map_err(wrap_err)? !=0 {return Err(StasisSnapshotError::new("nested-wasm-large-policy", "could not configure large nested Wasm profile"));}
    if inst.set_legacy_nested_wasm_fn.call(&mut inst.store,legacy as i32).map_err(wrap_err)?!=0{return Err(StasisSnapshotError::new("nested-wasm-legacy-policy","could not configure legacy nested Wasm profile"));}
    if inst.set_legacy_nested_wasm_execution_fn.call(&mut inst.store,exec as i32).map_err(wrap_err)?!=0{return Err(StasisSnapshotError::new("nested-wasm-legacy-execution-policy","could not configure legacy nested Wasm execution"));}
    Ok(())
}
fn authorize_nested_wasm_restore(inst: &mut Instance, bytes: usize,large:bool,legacy:bool,exec:bool) -> Result<()> {
    validate_nested_wasm_memory(bytes)?;
    let actual = inst.nested_wasm_memory_fn.call(&mut inst.store, ()).map_err(wrap_err)? as usize;
    if actual != bytes {
        return Err(StasisSnapshotError::new("nested-wasm-memory-policy-mismatch", "snapshot nested Wasm memory policy does not match supplied host authorization"));
    }
    if inst.large_nested_wasm_fn.call(&mut inst.store,()).map_err(wrap_err)?!=large as i32{return Err(StasisSnapshotError::new("nested-wasm-large-policy-mismatch","snapshot large nested Wasm profile does not match host authorization"));}
    if inst.legacy_nested_wasm_fn.call(&mut inst.store,()).map_err(wrap_err)?!=legacy as i32{return Err(StasisSnapshotError::new("nested-wasm-legacy-policy-mismatch","snapshot legacy nested Wasm profile does not match host authorization"));}
    if inst.legacy_nested_wasm_execution_fn.call(&mut inst.store,()).map_err(wrap_err)?!=exec as i32{return Err(StasisSnapshotError::new("nested-wasm-legacy-execution-policy-mismatch","snapshot legacy nested Wasm execution does not match host authorization"));}
    Ok(())
}

fn wrap_err(e: impl std::fmt::Display) -> StasisSnapshotError {
    StasisSnapshotError::new("guest-error", e.to_string())
}

fn register_host(inst: &mut Instance) -> Result<()> {
    // The native registration API accepts C strings; reject aliases and
    // reserved IDs before registration, including duplicate Rust entries.
    let mut names_seen=std::collections::HashSet::new();
    let mut raw_module_hosts=0;
    for (name,_) in &inst.store.data().host {
        if name.starts_with(RAW_MODULE_PREFIX) {
            raw_module_hosts+=1;
            if raw_module_hosts>1||!is_raw_module_host(name) {
                return Err(StasisSnapshotError::new("guest-init","invalid or duplicate large-module policy"));
            }
        }
        if name.is_empty() || name.len()>255 || name.contains('\0') ||
            ["__stasisNow","__stasisNativeLayout","__stasisRandomBytes"].contains(&name.as_str()) ||
            !names_seen.insert(name.as_str()) {
            return Err(StasisSnapshotError::new("guest-init", "invalid, duplicate or reserved host function name"));
        }
    }
    let mut names: Vec<(i32, String)> = inst.store.data().host.iter().enumerate().map(|(i, (n, _))| (i as i32,n.clone())).collect();
    #[cfg(feature = "host-parse")]
    names.push((-1, "__stasisNativeLayout".into()));
    names.push((-2, "__stasisRandomBytes".into()));
    for (id, name) in names {
        if name.is_empty() || name.len() > 255 {
            return Err(StasisSnapshotError::new("guest-init", "invalid host function name"));
        }
        let ptr = inst.alloc_fn.call(&mut inst.store, name.len() as i32).map_err(wrap_err)?;
        if ptr == 0 { return Err(StasisSnapshotError::new("guest-out-of-memory", "cannot register host function")); }
        inst.memory.write(&mut inst.store, ptr as usize, name.as_bytes()).map_err(wrap_err)?;
        let status = inst.register_fn.call(&mut inst.store, (id as i32, ptr, name.len() as i32)).map_err(wrap_err)?;
        inst.free_fn.call(&mut inst.store, ptr).map_err(wrap_err)?;
        if status != 0 { return Err(StasisSnapshotError::new("guest-init", "host registration failed")); }
    }
    Ok(())
}

fn bootstrap_phases() -> [String;3] {
    let main=GUEST_BOOTSTRAP
        .lines()
        .chain(include_str!("../../../assets/network.js").lines())
        .chain(include_str!("../../../assets/fonts.js").lines())
        .chain(include_str!("../../../assets/crypto.js").lines())
        .chain(include_str!("../../../assets/timing.js").lines())
        .chain(include_str!("../../../assets/image.js").lines())
        .chain(include_str!("../../../assets/blob.js").lines())
        .chain(include_str!("../../../assets/websocket.js").lines())
        .chain(include_str!("../../../assets/eventsource.js").lines())
        .chain(include_str!("../../../assets/regexp-legacy.js").lines())
        .chain(include_str!("../../../assets/canvas.js").lines())
        .chain(include_str!("../../../assets/svg-raster.js").lines())
        .chain(include_str!("../../../assets/input.js").lines())
        .chain(include_str!("../../../assets/nested-wasm.js").lines())
        .chain(include_str!("../../../assets/workers.js").lines())
        .chain(include_str!("../../../assets/indexeddb.js").lines())
        .chain(include_str!("../../../assets/intl-data.js").lines())
        .chain(include_str!("../../../assets/intl.js").lines())
        .filter(|line| !line.trim_start().starts_with("//"))
        .map(|line| line.trim_start())
        .collect::<Vec<_>>()
        .join("\n");
    let frame=GUEST_BOOTSTRAP.lines()
        .chain(include_str!("../../../assets/fonts.js").lines())
        .chain(include_str!("../../../assets/crypto.js").lines())
        .chain(include_str!("../../../assets/timing.js").lines())
        .chain(include_str!("../../../assets/image.js").lines())
        .chain(include_str!("../../../assets/regexp-legacy.js").lines())
        .chain(include_str!("../../../assets/canvas.js").lines())
        .chain(include_str!("../../../assets/svg-raster.js").lines())
        .chain(include_str!("../../../assets/input.js").lines())
        .filter(|line| !line.trim_start().starts_with("//"))
        .map(|line| line.trim_start()).collect::<Vec<_>>().join("\n");
    let intl=include_str!("../../../assets/intl-data.js").lines()
        .chain(include_str!("../../../assets/intl.js").lines())
        .filter(|line| !line.trim_start().starts_with("//"))
        .map(|line| line.trim_start()).collect::<Vec<_>>().join("\n");
    // Source-heavy native Intl/frame enrollment is evaluated separately from
    // the main bootstrap, releasing transient parser and input allocations.
    [main,
     format!(";globalThis.__stasisNativeInstallIntlSource({});delete globalThis.__stasisNativeInstallIntlSource;", serde_json::to_string(&intl).expect("worker Intl bootstrap JSON")),
     format!(";globalThis.__stasisInstallFrames({});\n;delete globalThis.__stasisNativeWebGLSampleColor;",serde_json::to_string(&frame).expect("frame bootstrap JSON"))]
}

/// Raw guest memory contains compiled function and native table references.
/// Pin both the exact WASM and the effective JS bootstrap for this build.
pub(crate) fn guest_image_fingerprint() -> &'static str {
    static HASH: OnceLock<String> = OnceLock::new();
    HASH.get_or_init(|| {
        let bootstrap = serde_json::to_string(&bootstrap_phases()).expect("bootstrap phase fingerprint");
        sha256_hex(format!("stasis:guest-image:v3\n{}\n{}", sha256_hex(GUEST_WASM), sha256_hex(bootstrap.as_bytes())).as_bytes())
    })
}

fn verify_guest_image(header: &Header) -> Result<()> {
    if header.engine_abi.as_deref() != Some(ENGINE_ABI) {
        return Err(StasisSnapshotError::new("engine-abi-mismatch",
            format!("snapshot image ABI {:?} does not match this host ({ENGINE_ABI}); restore refused", header.engine_abi)));
    }
    if header.guest_image_sha256.as_deref() != Some(guest_image_fingerprint()) {
        return Err(StasisSnapshotError::new("guest-image-mismatch",
            "snapshot belongs to a different native guest binary or bootstrap; restore refused"));
    }
    Ok(())
}

// Shared base cache, cap 4, one materialized image plus page index per base.
struct BaseInfo {
    id: String,
    bytes_len: usize,
    header: Header,
    memory: Vec<u8>,
    page_hashes: Vec<u64>,
}
fn base_cache() -> &'static Mutex<Vec<Arc<BaseInfo>>> {
    static CACHE: OnceLock<Mutex<Vec<Arc<BaseInfo>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Vec::new()))
}
fn base_info_from_bytes(bytes: &[u8]) -> Result<Arc<BaseInfo>> {
    let id = snapshot_id(bytes);
    {
        let cache = base_cache().lock().unwrap();
        if let Some(found) = cache.iter().find(|b| b.id == id) {
            return Ok(found.clone());
        }
    }
    let header = decode_header(bytes)?;
    verify_guest_image(&header)?;
    let (header, image) = decode_snapshot(bytes)?;
    if header.kind != "base" && header.kind != "full" {
        return Err(StasisSnapshotError::new("bad-kind", format!("shared base must be a base or full snapshot, got {}", header.kind)));
    }
    let info = Arc::new(BaseInfo {
        id,
        bytes_len: bytes.len(),
        page_hashes: page_hash_index(&image, PAGE_SIZE),
        header,
        memory: image,
    });
    let mut cache = base_cache().lock().unwrap();
    cache.retain(|b| b.id != info.id);
    cache.push(info.clone());
    while cache.len() > 4 {
        cache.remove(0);
    }
    Ok(info)
}

#[derive(Debug, Clone, Default)]
pub struct FreezeStats {
    pub kind: String,
    pub bytes: usize,
    pub dirty_page_count: Option<usize>,
    pub total_pages: usize,
    pub freeze_ms: f64,
}

pub struct Engine {
    inst: Option<Instance>,
    host: HostTable,
    base: Option<Arc<BaseInfo>>,
    pool_record: Option<Box<PoolRecord>>,
    execution_policy: GuestExecutionPolicy,
    pub last_freeze_stats: Option<FreezeStats>,
}

impl Engine {
    /// True after an unrecoverable WASM trap. Restore a prior checkpoint
    /// into a new engine; this instance has been permanently discarded.
    pub fn poisoned(&self) -> bool { self.inst.is_none() }

    pub fn eval(&mut self, code: &str) -> Result<Value> {
        self.eval_target(code,None)
    }
    /// Trusted embedding operation: evaluate in a live opaque inline frame.
    /// This function is not exposed as a page/iframe JavaScript capability.
    pub fn eval_frame(&mut self,id:u32, code:&str)->Result<Value>{
        if id==0 {return Err(StasisSnapshotError::new("guest-error","invalid frame id"));}
        self.eval_target(code,Some(id))
    }
    fn eval_target(&mut self,code:&str,frame:Option<u32>)->Result<Value>{
        self.execution_scope(|engine| engine.eval_inner(code, frame))
    }

    // Only outermost public execution arms a deadline; tick's internal
    // evaluations and pressure drains share the same wall-clock budget.
    // Native host calls cannot be preempted, but a late return is rejected.
    fn execution_scope<T>(&mut self, action: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        let armed = match (self.execution_policy, self.inst.as_mut()) {
            (GuestExecutionPolicy::EpochDeadline(duration), Some(inst)) if inst.store.data().deadline.is_none() => {
                let deadline = Instant::now() + duration;
                inst.store.data_mut().deadline = Some(deadline);
                inst.store.set_epoch_deadline(1);
                Some(deadline)
            }
            _ => None,
        };
        // Wasmtime can resume a trusted host callback panic. The abruptly
        // unwound native guest frame must never be snapshotted or reused.
        let mut result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| action(self)))
            .unwrap_or_else(|_| Err(StasisSnapshotError::new("guest-trap", "host callback panicked; instance discarded")));
        if let Some(deadline) = armed {
            if let Some(inst) = self.inst.as_mut() {
                inst.store.data_mut().deadline = None;
            }
            if Instant::now() >= deadline {
                result = Err(StasisSnapshotError::new("guest-deadline", "guest execution deadline exceeded; instance discarded"));
            }
        }
        if result.as_ref().err().is_some_and(|e| e.code == "guest-trap" || e.code == "guest-deadline") {
            self.inst.take();
            if let Some(record) = self.pool_record.take() { record.pool.release(); }
        }
        result
    }

    pub(crate) fn complete_raw_network_body(&mut self,metadata:&Value,body:&[u8])->Result<bool>{
        let meta=metadata.to_string();
        if meta.len()>262144||body.len()<=4*1024*1024||body.len()>32*1024*1024{
            return Err(StasisSnapshotError::new("guest-input-limit","raw network input exceeds limit"));
        }
        self.execution_scope(|engine|{
            fn trap(e:impl std::fmt::Display)->StasisSnapshotError{StasisSnapshotError::new("guest-trap",format!("guest trapped; instance discarded: {e}"))}
            let inst=engine.inst.as_mut().ok_or_else(||trap("guest unavailable"))?;
            let mp=inst.alloc_fn.call(&mut inst.store,(meta.len()+1) as i32).map_err(trap)?;
            if mp==0{return Err(StasisSnapshotError::new("guest-out-of-memory","cannot allocate raw network metadata"));}
            let bp=inst.alloc_fn.call(&mut inst.store,body.len() as i32).map_err(trap)?;
            if bp==0{inst.free_fn.call(&mut inst.store,mp).map_err(trap)?;return Err(StasisSnapshotError::new("guest-out-of-memory","cannot allocate raw network bytes"));}
            inst.memory.write(&mut inst.store,mp as usize,meta.as_bytes()).map_err(trap)?;
            inst.memory.write(&mut inst.store,mp as usize+meta.len(),&[0]).map_err(trap)?;
            inst.memory.write(&mut inst.store,bp as usize,body).map_err(trap)?;
            // C owns and frees/adopts the body allocation on every normal return.
            let status=inst.raw_network_fn.call(&mut inst.store,(mp,meta.len() as i32,bp,body.len() as i32)).map_err(trap)?;
            inst.free_fn.call(&mut inst.store,mp).map_err(trap)?;
            let ptr=inst.result_ptr_fn.call(&mut inst.store,()).map_err(trap)?;
            let len=inst.result_len_fn.call(&mut inst.store,()).map_err(trap)?;
            if ptr<=0||len<0||(ptr as usize).checked_add(len as usize).is_none_or(|end|end>inst.memory.data_size(&inst.store)){return Err(trap("invalid guest result"));}
            let mut bytes=vec![0u8;len as usize];inst.memory.read(&inst.store,ptr as usize,&mut bytes).map_err(trap)?;
            let envelope:Value=serde_json::from_slice(&bytes).map_err(trap)?;
            if status!=0||envelope.get("e").is_some(){return Err(StasisSnapshotError::new("guest-error",envelope.get("e").and_then(Value::as_str).unwrap_or("raw network completion failed")));}
            Ok(envelope.get("v").and_then(Value::as_bool)==Some(true))
        })
    }

    fn eval_inner(&mut self, code: &str, frame: Option<u32>) -> Result<Value> {
        fn trap(error: impl std::fmt::Display) -> StasisSnapshotError {
            StasisSnapshotError::new("guest-trap", format!("guest trapped; instance discarded: {error}"))
        }
        let inst = self.inst.as_mut().ok_or_else(|| StasisSnapshotError::new(
            "guest-trap", "guest trapped; restore an earlier checkpoint or create a new engine"))?;
        let len = i32::try_from(code.len()).ok().filter(|n| *n < i32::MAX)
            .ok_or_else(|| StasisSnapshotError::new("guest-input-limit", "guest input exceeds ABI length"))?;
        let ptr = inst.alloc_fn.call(&mut inst.store, len + 1).map_err(trap)?;
        if ptr == 0 {
            return Err(StasisSnapshotError::new("guest-out-of-memory", "cannot allocate guest input"));
        }
        let mut buf = code.as_bytes().to_vec(); buf.push(0);
        inst.memory.write(&mut inst.store, ptr as usize, &buf).map_err(trap)?;
        let status=match frame {
            Some(id)=>inst.eval_frame_fn.call(&mut inst.store,(id as i32,ptr,len)),
            None=>inst.eval_fn.call(&mut inst.store,(ptr,len)),
        }.map_err(trap)?;
        inst.free_fn.call(&mut inst.store, ptr).map_err(trap)?;
        let rptr = inst.result_ptr_fn.call(&mut inst.store, ()).map_err(trap)?;
        let rlen = inst.result_len_fn.call(&mut inst.store, ()).map_err(trap)?;
        if rptr <= 0 || rlen < 0 ||
            (rptr as usize).checked_add(rlen as usize).is_none_or(|end| end > inst.memory.data_size(&inst.store)) {
            return Err(trap("invalid guest result"));
        }
        let mut buf = vec![0u8; rlen as usize];
        inst.memory.read(&inst.store, rptr as usize, &mut buf).map_err(trap)?;
        let envelope: Value = serde_json::from_slice(&buf).map_err(trap)?;
        if status != 0 || envelope.get("e").is_some() {
            let msg = envelope.get("e").and_then(|v| v.as_str()).unwrap_or("guest error").to_string();
            return Err(StasisSnapshotError::new("guest-error", format!("guest error: {msg}")));
        }
        if envelope.get("u").is_some() {
            return Ok(Value::Null);
        }
        Ok(envelope.get("v").cloned().unwrap_or(Value::Null))
    }

    fn worker_pressure(&mut self) -> Result<i32> {
        let inst=self.inst.as_mut().ok_or_else(||StasisSnapshotError::new("guest-trap","guest trapped; restore an earlier checkpoint"))?;
        inst.worker_pressure_fn.call(&mut inst.store,()).map_err(|e| StasisSnapshotError::new("guest-trap", format!("guest trapped; instance discarded: {e}")))
    }

    fn drain_worker_pressure(&mut self,budget:&mut u32,extra:&mut i64)->Result<()> {
        while *budget>0&&self.worker_pressure()?>=32 {
            *budget-=1;
            let worked=self.eval("__stasisDrainWorkerPressure()")?.as_i64().unwrap_or(0);
            if worked<=0 {break;}
            *extra+=worked;
        }
        Ok(())
    }

    pub fn tick(&mut self) -> Result<Value> {
        self.execution_scope(Self::tick_inner)
    }
    fn tick_inner(&mut self) -> Result<Value> {
        let mut budget=8;
        let mut extra=0;
        self.drain_worker_pressure(&mut budget,&mut extra)?;
        if extra>0&&self.worker_pressure()?>=64{return Ok(json!(extra));}
        let normal=self.tick_timer_tasks()?;
        self.drain_worker_pressure(&mut budget,&mut extra)?;
        Ok(if extra==0 {normal}else{json!(extra+normal.as_i64().unwrap_or(0))})
    }
    fn tick_timer_tasks(&mut self)->Result<Value>{
        let batch=self.eval("typeof __stasisTakeTimerTasks==='function'?__stasisTakeTimerTasks():null")?;
        if batch.is_null(){return self.eval("__stasisRunTimers()");}
        let invalid=||StasisSnapshotError::new("guest-error","invalid timer task batch");
        let cutoff=batch.get("cutoff").and_then(Value::as_f64).filter(|n|n.is_finite()).ok_or_else(invalid)?;
        let other=batch.get("other").and_then(Value::as_bool).ok_or_else(invalid)?;
        let ids=batch.get("ids").and_then(Value::as_array).filter(|ids|ids.len()<=16).ok_or_else(invalid)?;
        let mut fired=0i64;
        for id in ids {
            let id=id.as_u64().filter(|id|*id>0&&*id<=9007199254740991).ok_or_else(invalid)?;
            // Each real timer task receives its own guest job checkpoint;
            // the outer execution_scope still bounds the entire host tick.
            let work=self.eval(&format!("__stasisRunTimerTask({id},{cutoff})"))?.as_i64()
                .filter(|work|*work==0||*work==1).ok_or_else(||StasisSnapshotError::new("guest-error","invalid timer task result"))?;
            fired+=work;
        }
        let turn=json!({"skipTimers":true,"forceOther":other,"priorTimerCount":fired});
        let rest=self.eval(&format!("__stasisRunTimers({turn})"))?.as_i64()
            .filter(|work|*work>=0).ok_or_else(||StasisSnapshotError::new("guest-error","invalid task pump result"))?;
        Ok(json!(fired+rest))
    }

    fn memory_view(&self) -> &[u8] {
        let inst = self.inst.as_ref().expect("guest trapped; cannot snapshot corrupted memory");
        inst.memory.data(&inst.store)
    }
    pub fn memory_image(&self) -> Vec<u8> {
        self.memory_view().to_vec()
    }

    pub fn dirty_pages(&self) -> (usize, usize) {
        let memory = self.memory_view();
        match &self.base {
            Some(base) if base.memory.len() == memory.len() => {
                let (dirty, index) = scan_dirty_pages(memory, &base.memory, &base.page_hashes);
                (dirty.len(), index.len())
            }
            _ => {
                let total = memory.len().div_ceil(PAGE_SIZE);
                (total, total)
            }
        }
    }

    /// Fallible checkpoint entry point for callers evaluating untrusted work.
    pub fn try_snapshot_full(&mut self) -> Result<Vec<u8>> {
        if self.poisoned() {
            return Err(StasisSnapshotError::new("guest-trap", "cannot snapshot a trapped engine"));
        }
        Ok(self.snapshot_full())
    }

    pub fn snapshot_full(&mut self) -> Vec<u8> {
        self.snapshot_full_kind("full", None)
    }
    fn snapshot_full_kind(&mut self, kind: &str, rebased_from: Option<String>) -> Vec<u8> {
        let started = Instant::now();
        let memory = self.memory_image();
        let bytes = encode_snapshot(EncodeOptions {
            kind,
            memory: &memory,
            host_table_version: HOST_TABLE_VERSION,
            host_table_hash: host_table_hash(&self.host),
            base_id: None,
            base_version: if kind == "base" { Some(BASE_VERSION) } else { None },
            chain_depth: 0,
            diff_image: None,
            page_size: None,
            dirty_page_count: None,
            image_page_hash: None,
            rebased_from,
        });
        self.last_freeze_stats = Some(FreezeStats {
            kind: kind.to_string(),
            bytes: bytes.len(),
            dirty_page_count: None,
            total_pages: memory.len().div_ceil(PAGE_SIZE),
            freeze_ms: started.elapsed().as_secs_f64() * 1000.0,
        });
        bytes
    }

    /// Default snapshot: dirty-page diff against the shared base, rebasing
    /// to a fresh full image past the thresholds.
    /// Fallible dirty-page checkpoint; refuses a trapped engine.
    pub fn try_snapshot(&mut self) -> Result<Vec<u8>> {
        if self.poisoned() {
            return Err(StasisSnapshotError::new("guest-trap", "cannot snapshot a trapped engine"));
        }
        Ok(self.snapshot())
    }
    pub fn snapshot(&mut self) -> Vec<u8> {
        self.snapshot_opts(false, true)
    }
    pub fn snapshot_opts(&mut self, full: bool, rebase: bool) -> Vec<u8> {
        let base = match (&self.base, full) {
            (Some(b), false) => b.clone(),
            _ => return self.snapshot_full(),
        };
        let started = Instant::now();
        let memory = self.memory_image();
        // A page-diff requires equal-sized images. A real bundle or network
        // response may grow WASM memory; rebase rather than index past base.
        if memory.len() != base.memory.len() {
            self.base = None;
            return self.snapshot_full_kind("full", Some(base.id.clone()));
        }
        let (dirty, index) = scan_dirty_pages(&memory, &base.memory, &base.page_hashes);
        if rebase && dirty.len() as f64 / index.len() as f64 > REBASE_DIRTY_FRACTION {
            let rebased_from = base.id.clone();
            self.base = None;
            return self.snapshot_full_kind("full", Some(rebased_from));
        }
        let bytes = encode_snapshot(EncodeOptions {
            kind: "pagediff",
            memory: &memory,
            host_table_version: HOST_TABLE_VERSION,
            host_table_hash: host_table_hash(&self.host),
            base_id: Some(base.id.clone()),
            base_version: base.header.base_version,
            chain_depth: 0,
            diff_image: Some(encode_page_diff(&memory, &base.memory, &dirty)),
            page_size: Some(PAGE_SIZE),
            dirty_page_count: Some(dirty.len()),
            image_page_hash: Some(page_index_hash(&index)),
            rebased_from: None,
        });
        if rebase && bytes.len() as f64 > REBASE_PAYLOAD_FRACTION * base.bytes_len as f64 {
            let rebased_from = base.id.clone();
            self.base = None;
            return self.snapshot_full_kind("full", Some(rebased_from));
        }
        self.last_freeze_stats = Some(FreezeStats {
            kind: "pagediff".to_string(),
            bytes: bytes.len(),
            dirty_page_count: Some(dirty.len()),
            total_pages: index.len(),
            freeze_ms: started.elapsed().as_secs_f64() * 1000.0,
        });
        bytes
    }

    pub fn snapshot_incremental(&mut self, base_chain: &[&[u8]]) -> Result<Vec<u8>> {
        if self.poisoned() { return Err(StasisSnapshotError::new("guest-trap", "cannot snapshot a trapped engine")); }
        check_restore_headers(base_chain, &self.host)?;
        let (base_header, base_memory) = materialize_snapshot(base_chain)?;
        if base_header.host_table_hash != host_table_hash(&self.host) {
            return Err(StasisSnapshotError::new("host-table-mismatch", "incremental base was taken with a different host table"));
        }
        let chain_depth = base_header.chain_depth + 1;
        if chain_depth > MAX_CHAIN_DEPTH {
            return Err(StasisSnapshotError::new("chain-too-deep", format!("incremental chain depth {chain_depth} exceeds limit {MAX_CHAIN_DEPTH}: compact the chain or take a fresh full snapshot")));
        }
        let memory = self.memory_image();
        if memory.len() != base_memory.len() {
            return Err(StasisSnapshotError::new("memory-size-changed",
                "incremental base has a different memory size; take a fresh full snapshot"));
        }
        let (dirty, index) = scan_dirty_pages(&memory, &base_memory, &page_hash_index(&base_memory, PAGE_SIZE));
        Ok(encode_snapshot(EncodeOptions {
            kind: "pagediff",
            memory: &memory,
            host_table_version: HOST_TABLE_VERSION,
            host_table_hash: host_table_hash(&self.host),
            base_id: Some(snapshot_id(base_chain[base_chain.len() - 1])),
            base_version: base_header.base_version,
            chain_depth,
            diff_image: Some(encode_page_diff(&memory, &base_memory, &dirty)),
            page_size: Some(PAGE_SIZE),
            dirty_page_count: Some(dirty.len()),
            image_page_hash: Some(page_index_hash(&index)),
            rebased_from: None,
        }))
    }

    /// Checkin to pool if pooled, else drop. The instance is never handed
    /// out again without a full memory overwrite at checkout.
    pub fn dispose(mut self) {
        if let (Some(record), Some(inst)) = (self.pool_record.take(), self.inst.take()) {
            let pool = record.pool.clone(); pool.checkin(record, inst);
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        // An abandoned lease must not permanently consume warm pool
        // capacity. Never return an implicitly dropped/trapped store.
        if let Some(record) = self.pool_record.take() {
            record.pool.release();
        }
    }
}

pub fn create_engine(host: HostTable, clock: Clock) -> Result<Engine> {
    create_engine_with_nested_wasm_memory(host, clock, DEFAULT_NESTED_WASM_MEMORY_BYTES)
}

/// Trusted host-selected per-instance nested-memory ceiling; total reservation remains 64 MiB.
pub fn create_engine_with_nested_wasm_memory(host: HostTable, clock: Clock, nested_wasm_memory_bytes: usize) -> Result<Engine> {
    create_engine_with_limits(host,clock,GuestResourceLimits{nested_wasm_memory_bytes,..Default::default()})
}
pub fn create_engine_with_limits(host: HostTable, clock: Clock, limits: GuestResourceLimits) -> Result<Engine> {
    create_engine_with_execution_policy(host, clock, limits, GuestExecutionPolicy::Cooperative)
}
pub fn create_engine_with_execution_policy(host: HostTable, clock: Clock, limits: GuestResourceLimits, policy: GuestExecutionPolicy) -> Result<Engine> {
    limits.validate()?;
    policy.validate()?;
    let mut inst = make_instance(host.clone(), clock, limits.max_guest_memory_bytes, policy)?;
    configure_nested_wasm_memory(&mut inst, limits.nested_wasm_memory_bytes,limits.experimental_large_nested_wasm,limits.experimental_legacy_nested_wasm,limits.experimental_legacy_nested_wasm_execution)?;
    let mut engine = Engine { inst: Some(inst), host, base: None, pool_record: None, execution_policy: policy, last_freeze_stats: None };
    for phase in bootstrap_phases() { engine.eval(&phase)?; }
    Ok(engine)
}

pub fn create_base_image(host: HostTable, clock: Clock) -> Result<Vec<u8>> {
    create_base_image_with_nested_wasm_memory(host, clock, DEFAULT_NESTED_WASM_MEMORY_BYTES)
}

pub fn create_base_image_with_nested_wasm_memory(host: HostTable, clock: Clock, nested_wasm_memory_bytes: usize) -> Result<Vec<u8>> {
    create_base_image_with_limits(host,clock,GuestResourceLimits{nested_wasm_memory_bytes,..Default::default()})
}
pub fn create_base_image_with_limits(host: HostTable, clock: Clock, limits: GuestResourceLimits) -> Result<Vec<u8>> {
    let mut engine = create_engine_with_limits(host, clock, limits)?;
    let bytes = engine.snapshot_full_kind("base", None);
    base_info_from_bytes(&bytes)?;
    Ok(bytes)
}

pub fn fork_engine(base: &[u8], host: HostTable, clock: Clock) -> Result<Engine> {
    restore_engine(&[base], None, host, clock)
}

fn check_restore_headers(chain: &[&[u8]], host: &HostTable) -> Result<(Header, Header)> {
    if chain.is_empty() {
        return Err(StasisSnapshotError::new("empty-chain", "snapshot chain is empty"));
    }
    if chain.len() > MAX_CHAIN_ARTIFACTS {
        return Err(StasisSnapshotError::new("chain-too-deep", "snapshot chain contains too many artifacts"));
    }
    let first = decode_header(chain[0])?;
    let last = decode_header(chain[chain.len() - 1])?;
    for bytes in chain {
        let h = decode_header(bytes)?;
        verify_guest_image(&h)?;
        if h.host_table_version != HOST_TABLE_VERSION || h.host_table_hash != host_table_hash(host) {
            return Err(StasisSnapshotError::new("host-table-mismatch", "snapshot host table does not match the supplied host functions: restore refused rather than binding host ids to the wrong functions"));
        }
        if h.memory_size < DEFAULT_MEMORY_BYTES || h.memory_size > MAX_SNAPSHOT_MEMORY_BYTES || h.memory_size % 65536 != 0 {
            return Err(StasisSnapshotError::new("size-mismatch", "invalid declared guest Wasm memory size"));
        }
        if first.kind == "base" && h.kind == "pagediff" && h.base_version != first.base_version {
            return Err(StasisSnapshotError::new("base-version-mismatch", "pagediff base version does not match supplied base"));
        }
    }
    if chain.len() == 2 && last.kind == "pagediff" && last.base_id.as_deref() != Some(&snapshot_id(chain[0])) {
        return Err(StasisSnapshotError::new("base-mismatch", "pagediff baseId does not match the supplied base artifact"));
    }
    if last.kind == "pagediff" && first.kind == "base" && last.base_version != first.base_version {
        return Err(StasisSnapshotError::new("base-version-mismatch", "pagediff base version does not match supplied base"));
    }
    Ok((first, last))
}

fn enforce_restore_limit(chain: &[&[u8]], limit: usize) -> Result<()> {
    for bytes in chain {
        if decode_header(bytes)?.memory_size > limit {
            return Err(StasisSnapshotError::new("guest-memory-limit", "snapshot exceeds supplied guest memory ceiling"));
        }
    }
    Ok(())
}

pub fn restore_engine(chain_in: &[&[u8]], base: Option<&[u8]>, host: HostTable, clock: Clock) -> Result<Engine> {
    restore_engine_with_nested_wasm_memory(chain_in, base, host, clock, DEFAULT_NESTED_WASM_MEMORY_BYTES)
}

/// Restore only if the image uses the explicitly supplied trusted nested-memory policy.
pub fn restore_engine_with_nested_wasm_memory(chain_in: &[&[u8]], base: Option<&[u8]>, host: HostTable, clock: Clock, nested_wasm_memory_bytes: usize) -> Result<Engine> {
    restore_engine_with_limits(chain_in,base,host,clock,GuestResourceLimits{nested_wasm_memory_bytes,..Default::default()})
}
pub fn restore_engine_with_limits(chain_in: &[&[u8]], base: Option<&[u8]>, host: HostTable, clock: Clock, limits: GuestResourceLimits) -> Result<Engine> {
    restore_engine_with_execution_policy(chain_in, base, host, clock, limits, GuestExecutionPolicy::Cooperative)
}
pub fn restore_engine_with_execution_policy(chain_in: &[&[u8]], base: Option<&[u8]>, host: HostTable, clock: Clock, limits: GuestResourceLimits, policy: GuestExecutionPolicy) -> Result<Engine> {
    limits.validate()?;
    policy.validate()?;
    let mut chain: Vec<&[u8]> = chain_in.to_vec();
    if let Some(base) = base {
        if chain.len() == 1 && decode_header(chain[0])?.kind == "pagediff" {
            chain = vec![base, chain[0]];
        }
    }
    let (first, _last) = check_restore_headers(&chain, &host)?;
    enforce_restore_limit(&chain,limits.max_guest_memory_bytes)?;
    let engine_base = if first.kind == "base" { Some(base_info_from_bytes(chain[0])?) } else { None };
    let memory = materialize_for_restore(&chain, engine_base.as_deref())?;
    let mut inst = make_instance(host.clone(), clock,limits.max_guest_memory_bytes, policy)?;
    overwrite_memory(&mut inst, &memory)?;
    authorize_nested_wasm_restore(&mut inst, limits.nested_wasm_memory_bytes,limits.experimental_large_nested_wasm,limits.experimental_legacy_nested_wasm,limits.experimental_legacy_nested_wasm_execution)?;
    Ok(Engine { inst: Some(inst), host, base: engine_base, pool_record: None, execution_policy: policy, last_freeze_stats: None })
}

// Materialize reusing the cached base image instead of re-decompressing
// the base artifact on every restore.
fn materialize_for_restore(chain: &[&[u8]], engine_base: Option<&BaseInfo>) -> Result<Vec<u8>> {
    if let Some(info) = engine_base {
        if chain.len() == 1 {
            return Ok(info.memory.clone());
        }
        let mut memory = info.memory.clone();
        let mut last_id = info.id.clone();
        let mut page_index = info.page_hashes.clone();
        for bytes in &chain[1..] {
            let (header, image) = decode_snapshot(bytes)?;
            if header.kind != "pagediff" {
                return Err(StasisSnapshotError::new("bad-chain", "non-pagediff after base"));
            }
            if header.chain_depth > MAX_CHAIN_DEPTH {
                return Err(StasisSnapshotError::new("chain-too-deep", "snapshot chain too deep"));
            }
            if header.base_id.as_deref() != Some(&last_id) {
                return Err(StasisSnapshotError::new("base-mismatch", "pagediff baseId does not match the supplied base artifact"));
            }
            if header.memory_size != memory.len() {
                return Err(StasisSnapshotError::new("size-mismatch", "pagediff memory size does not match base memory size"));
            }
            page_index = apply_page_diff(&mut memory, &image, &header, Some(&page_index))?;
            last_id = snapshot_id(bytes);
        }
        return Ok(memory);
    }
    Ok(materialize_snapshot(chain)?.1)
}

fn overwrite_memory(inst: &mut Instance, memory: &[u8]) -> Result<()> {
    let heap_len = inst.memory.data_size(&inst.store);
    const WASM_PAGE: usize = 65536;
    if memory.len() < heap_len || memory.len() % WASM_PAGE != 0 {
        return Err(StasisSnapshotError::new("size-mismatch", format!("instance memory {heap_len} cannot restore snapshot memory {}", memory.len())));
    }
    if memory.len() > heap_len {
        inst.memory.grow(&mut inst.store, ((memory.len() - heap_len) / WASM_PAGE) as u64)
            .map_err(wrap_err)?;
    }
    // Full overwrite, every byte, before any guest eval: the tenant
    // isolation boundary for pooled reuse.
    inst.memory.data_mut(&mut inst.store).copy_from_slice(memory);
    Ok(())
}

pub fn compact_chain(chain: &[&[u8]], host: &HostTable) -> Result<Vec<u8>> {
    check_restore_headers(chain, host)?;
    if chain.len() < 2 {
        return Ok(chain[0].to_vec());
    }
    let base = base_info_from_bytes(chain[0])?;
    let (header, memory) = materialize_snapshot(chain)?;
    if header.host_table_hash != host_table_hash(host) {
        return Err(StasisSnapshotError::new("host-table-mismatch", "chain was taken with a different host table"));
    }
    let (dirty, index) = scan_dirty_pages(&memory, &base.memory, &base.page_hashes);
    if dirty.len() as f64 / index.len() as f64 > REBASE_DIRTY_FRACTION {
        return Ok(encode_snapshot(EncodeOptions {
            kind: "full", memory: &memory, host_table_version: HOST_TABLE_VERSION,
            host_table_hash: host_table_hash(host), base_id: None, base_version: None,
            chain_depth: 0, diff_image: None, page_size: None, dirty_page_count: None,
            image_page_hash: None, rebased_from: Some(base.id.clone()),
        }));
    }
    let bytes = encode_snapshot(EncodeOptions {
        kind: "pagediff", memory: &memory, host_table_version: HOST_TABLE_VERSION,
        host_table_hash: host_table_hash(host), base_id: Some(base.id.clone()),
        base_version: base.header.base_version, chain_depth: 0,
        diff_image: Some(encode_page_diff(&memory, &base.memory, &dirty)),
        page_size: Some(PAGE_SIZE), dirty_page_count: Some(dirty.len()),
        image_page_hash: Some(page_index_hash(&index)), rebased_from: None,
    });
    if bytes.len() as f64 > REBASE_PAYLOAD_FRACTION * base.bytes_len as f64 {
        return Ok(encode_snapshot(EncodeOptions {
            kind: "full", memory: &memory, host_table_version: HOST_TABLE_VERSION,
            host_table_hash: host_table_hash(host), base_id: None, base_version: None,
            chain_depth: 0, diff_image: None, page_size: None, dirty_page_count: None,
            image_page_hash: None, rebased_from: Some(base.id.clone()),
        }));
    }
    Ok(bytes)
}

// ---------------------------------------------------------------------------
// Instance pooling. Buckets segregated by host table hash, base id, memory
// size. Checkout overwrites full linear memory and rebinds host closures
// before any guest eval. Exhaustion falls back cold, never mismatched,
// never blocks. Pooling helps a warm process; cold serverless pays warmup.
// ---------------------------------------------------------------------------

pub struct PoolRecord {
    pool: Arc<PoolInner>,
    key: String,
    pristine_base_id: Option<String>,
}

struct PoolInner {
    size: usize,
    idle: Mutex<HashMap<String, Vec<(Instance, Option<String>)>>>,
    total: Mutex<usize>,
    stats: Mutex<PoolStats>,
}
#[derive(Debug, Clone, Default)]
pub struct PoolStats {
    pub hits: usize,
    pub misses: usize,
    pub fallbacks: usize,
    pub checkouts: usize,
    pub checkins: usize,
    pub created: usize,
    pub retained: usize,
    pub idle: usize,
}
impl PoolInner {
    fn reserve(&self) -> bool {
        let mut total = self.total.lock().unwrap();
        if *total >= self.size { return false; }
        *total += 1;
        true
    }
    fn release(&self) {
        let mut total = self.total.lock().unwrap();
        *total = total.saturating_sub(1);
    }
    fn checkin(&self, record: Box<PoolRecord>, mut inst: Instance) {
        // Drop tenant closures at checkin.
        inst.store.data_mut().host = Vec::new();
        inst.store.data_mut().clock = system_clock();
        inst.store.data_mut().cache = None;
        self.stats.lock().unwrap().checkins += 1;
        // Wasm memory cannot shrink; never place an expanded instance
        // back into the default-size bucket used by other tenants.
        if inst.memory.data_size(&inst.store) != DEFAULT_MEMORY_BYTES {
            self.release();
            return;
        }
        let mut idle = self.idle.lock().unwrap();
        let idle_count: usize = idle.values().map(|v| v.len()).sum();
        if idle_count >= self.size {
            self.release();
            return;
        }
        idle.entry(record.key.clone()).or_default().push((inst, None));
    }
}

pub struct Pool {
    inner: Arc<PoolInner>,
    host: HostTable,
    clock: Clock,
    base: Option<Vec<u8>>,
    bootstrap_base: Mutex<Option<Vec<u8>>>,
    limits: GuestResourceLimits,
    execution_policy: GuestExecutionPolicy,
}

impl Pool {
    pub fn new(size: usize, host: HostTable, clock: Clock, base: Option<Vec<u8>>) -> Pool {
        Self::new_with_nested_wasm_memory(size, host, clock, base, DEFAULT_NESTED_WASM_MEMORY_BYTES)
            .expect("default nested Wasm memory policy")
    }

    pub fn new_with_nested_wasm_memory(size: usize, host: HostTable, clock: Clock, base: Option<Vec<u8>>, nested_wasm_memory_bytes: usize) -> Result<Pool> {
        Self::new_with_limits(size,host,clock,base,GuestResourceLimits{nested_wasm_memory_bytes,..Default::default()})
    }
    pub fn new_with_limits(size: usize,host: HostTable,clock: Clock,base: Option<Vec<u8>>,limits: GuestResourceLimits) -> Result<Pool> {
        Self::new_with_execution_policy(size, host, clock, base, limits, GuestExecutionPolicy::Cooperative)
    }
    pub fn new_with_execution_policy(size: usize, host: HostTable, clock: Clock, base: Option<Vec<u8>>, limits: GuestResourceLimits, policy: GuestExecutionPolicy) -> Result<Pool> {
        limits.validate()?;
        policy.validate()?;
        Ok(Pool {
            inner: Arc::new(PoolInner {
                size,
                idle: Mutex::new(HashMap::new()),
                total: Mutex::new(0),
                stats: Mutex::new(PoolStats::default()),
            }),
            host,
            clock,
            base,
            bootstrap_base: Mutex::new(None),
            limits,
            execution_policy: policy,
        })
    }

    fn bucket_key(&self, host: &HostTable, base_id: Option<&str>) -> String {
        format!("{}|{}|{}|{}|{}|{}|{}|{}", host_table_hash(host), base_id.unwrap_or("none"), DEFAULT_MEMORY_BYTES, self.limits.nested_wasm_memory_bytes, self.limits.max_guest_memory_bytes,self.limits.experimental_large_nested_wasm,self.limits.experimental_legacy_nested_wasm,self.limits.experimental_legacy_nested_wasm_execution)
    }

    pub fn warmup(&self, count: usize) -> Result<()> {
        let base_bytes = self.effective_base()?;
        check_restore_headers(&[base_bytes.as_slice()], &self.host)?;
        enforce_restore_limit(&[base_bytes.as_slice()],self.limits.max_guest_memory_bytes)?;
        let info = base_info_from_bytes(&base_bytes)?;
        let key = self.bucket_key(&self.host, Some(&info.id));
        let idle_count: usize = self.inner.idle.lock().unwrap().values().map(|v| v.len()).sum();
        for _ in idle_count..count.min(self.inner.size) {
            if !self.inner.reserve() { break; }
            let created = (|| -> Result<Instance> {
                let mut inst=make_instance(self.host.clone(),self.clock.clone(),self.limits.max_guest_memory_bytes,self.execution_policy)?;
                overwrite_memory(&mut inst,&info.memory)?;
                authorize_nested_wasm_restore(&mut inst,self.limits.nested_wasm_memory_bytes,self.limits.experimental_large_nested_wasm,self.limits.experimental_legacy_nested_wasm,self.limits.experimental_legacy_nested_wasm_execution)?;
                Ok(inst)
            })();
            let mut inst=match created {
                Ok(inst)=>inst,
                Err(error)=>{self.inner.release();return Err(error);}
            };
            if inst.memory.data_size(&inst.store) != DEFAULT_MEMORY_BYTES {
                self.inner.release();
                break;
            }
            inst.store.data_mut().host=Vec::new();
            inst.store.data_mut().clock=system_clock();
            inst.store.data_mut().cache=None;
            self.inner.stats.lock().unwrap().created += 1;
            self.inner.idle.lock().unwrap().entry(key.clone()).or_default().push((inst, Some(info.id.clone())));
        }
        Ok(())
    }

    fn effective_base(&self) -> Result<Vec<u8>> {
        if let Some(base) = &self.base {
            return Ok(base.clone());
        }
        let mut slot = self.bootstrap_base.lock().unwrap();
        if slot.is_none() {
            let mut engine = create_engine_with_execution_policy(self.host.clone(), self.clock.clone(), self.limits, self.execution_policy)?;
            let bytes = engine.snapshot_full_kind("base", None);
            base_info_from_bytes(&bytes)?;
            *slot = Some(bytes);
        }
        Ok(slot.clone().unwrap())
    }

    fn checkout(&self, host: &HostTable, clock: Clock, base_id: Option<&str>) -> Option<(Instance, Option<String>, String)> {
        let key = self.bucket_key(host, base_id);
        let mut idle = self.inner.idle.lock().unwrap();
        let mut stats = self.inner.stats.lock().unwrap();
        if let Some(records) = idle.get_mut(&key) {
            if let Some((mut inst, pristine)) = records.pop() {
                stats.hits += 1;
                stats.checkouts += 1;
                inst.store.data_mut().host = host.clone();
                inst.store.data_mut().clock = clock;
                inst.store.data_mut().cache = None;
                return Some((inst, pristine, key));
            }
        }
        stats.misses += 1;
        None
    }

    pub fn fork(&self) -> Result<Engine> {
        let base_bytes = self.effective_base()?;
        check_restore_headers(&[base_bytes.as_slice()], &self.host)?;
        enforce_restore_limit(&[base_bytes.as_slice()],self.limits.max_guest_memory_bytes)?;
        let info = base_info_from_bytes(&base_bytes)?;
        let expose = self.base.is_some();
        match self.checkout(&self.host, self.clock.clone(), Some(&info.id)) {
            Some((mut inst, pristine, key)) => {
                let prepared=(|| -> Result<()> {
                    if pristine.as_deref()!=Some(&info.id) {overwrite_memory(&mut inst,&info.memory)?;}
                    authorize_nested_wasm_restore(&mut inst,self.limits.nested_wasm_memory_bytes,self.limits.experimental_large_nested_wasm,self.limits.experimental_legacy_nested_wasm,self.limits.experimental_legacy_nested_wasm_execution)
                })();
                if let Err(error)=prepared {self.inner.release();return Err(error);}
                Ok(Engine {
                    inst: Some(inst),
                    host: self.host.clone(),
                    base: if expose { Some(info) } else { None },
                    pool_record: Some(Box::new(PoolRecord { pool: self.inner.clone(), key, pristine_base_id: None })),
                    execution_policy: self.execution_policy,
                    last_freeze_stats: None,
                })
            }
            None => {
                self.inner.stats.lock().unwrap().fallbacks += 1;
                if expose {
                    restore_engine_with_execution_policy(&[&base_bytes], None, self.host.clone(), self.clock.clone(), self.limits, self.execution_policy)
                } else {
                    create_engine_with_execution_policy(self.host.clone(), self.clock.clone(), self.limits, self.execution_policy)
                }
            }
        }
    }

    pub fn restore(&self, chain_in: &[&[u8]]) -> Result<Engine> {
        let mut chain: Vec<&[u8]> = chain_in.to_vec();
        if let Some(base) = &self.base {
            if chain.len() == 1 && decode_header(chain[0])?.kind == "pagediff" {
                chain = vec![base.as_slice(), chain[0]];
            }
        }
        let (first, last) = check_restore_headers(&chain, &self.host)?;
        enforce_restore_limit(&chain,self.limits.max_guest_memory_bytes)?;
        let engine_base = if first.kind == "base" { Some(base_info_from_bytes(chain[0])?) } else { None };
        let base_id = engine_base.as_ref().map(|b| b.id.clone());
        match self.checkout(&self.host, self.clock.clone(), base_id.as_deref()) {
            Some((mut inst, pristine, key)) => {
                let prepared=(|| -> Result<()> {
                    let pristine_base=base_id.is_some() && pristine.as_deref()==base_id.as_deref();
                    if pristine_base && chain.len()==2 && last.kind=="pagediff" {
                        // Diff in place on the pristine base image.
                        let (_h,image)=decode_snapshot(chain[1])?;
                        let info=engine_base.as_ref().unwrap();
                        let memory=inst.memory.data_mut(&mut inst.store);
                        apply_page_diff(memory,&image,&last,Some(&info.page_hashes))?;
                    } else if !(pristine_base && chain.len()==1) {
                        let memory=materialize_for_restore(&chain,engine_base.as_deref())?;
                        overwrite_memory(&mut inst,&memory)?;
                    }
                    authorize_nested_wasm_restore(&mut inst,self.limits.nested_wasm_memory_bytes,self.limits.experimental_large_nested_wasm,self.limits.experimental_legacy_nested_wasm,self.limits.experimental_legacy_nested_wasm_execution)
                })();
                if let Err(error)=prepared {self.inner.release();return Err(error);}
                Ok(Engine {
                    inst: Some(inst),
                    host: self.host.clone(),
                    base: engine_base,
                    pool_record: Some(Box::new(PoolRecord { pool: self.inner.clone(), key, pristine_base_id: None })),
                    execution_policy: self.execution_policy,
                    last_freeze_stats: None,
                })
            }
            None => {
                self.inner.stats.lock().unwrap().fallbacks += 1;
                restore_engine_with_execution_policy(&chain, None, self.host.clone(), self.clock.clone(), self.limits, self.execution_policy)
            }
        }
    }

    pub fn stats(&self) -> PoolStats {
        let mut stats=self.inner.stats.lock().unwrap().clone();
        stats.retained=*self.inner.total.lock().unwrap();
        stats.idle=self.inner.idle.lock().unwrap().values().map(|v|v.len()).sum();
        stats
    }
}


#[cfg(test)]
mod epoch_deadline_tests {
    use super::*;

    #[test]
    fn epoch_traps_a_native_wasm_loop_without_cooperative_polling() {
        // (module (func (export "spin") (loop (br 0))))
        // No host imports, callbacks, QuickJS hooks or guest fuel.
        let wasm = [0,97,115,109,1,0,0,0,
            1,4,1,96,0,0, 3,2,1,0,
            7,8,1,4,115,112,105,110,0,0,
            10,9,1,7,0,3,64,12,0,11,11];
        let engine = wasm_engine(true);
        let module = Module::new(engine, wasm).unwrap();
        let mut store = Store::new(engine, HostState {
            host: vec![], clock: system_clock(), cache: None,
            limits: StoreLimitsBuilder::new().build(), deadline: None,
        });
        configure_epoch_store(&mut store);
        let instance = wasmtime::Instance::new(&mut store, &module, &[]).unwrap();
        let spin = instance.get_typed_func::<(), ()>(&mut store, "spin").unwrap();
        let started = Instant::now();
        store.data_mut().deadline = Some(started + Duration::from_millis(25));
        store.set_epoch_deadline(1);
        let trap = spin.call(&mut store, ()).unwrap_err();
        assert_eq!(trap.downcast_ref::<wasmtime::Trap>(), Some(&wasmtime::Trap::Interrupt));
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
