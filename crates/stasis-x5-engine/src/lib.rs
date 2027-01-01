//! Stasis X5 Engine: freeze a running JavaScript runtime, revive it in
//! another process. Rust host driving QuickJS in WebAssembly via wasmtime,
//! guest DOM inside snapshotable linear memory, shared base images,
//! dirty-page diffs, instance pooling with tenant-isolated checkout.
pub mod engine;
pub mod network;
pub use network::*;
pub mod websocket;
pub use websocket::*;
#[cfg(feature = "host-parse")]
pub mod native;
#[cfg(feature = "host-parse")]
pub mod parse;
pub mod format;
pub use engine::*;
pub use format::{
    apply_page_diff, decode_header, decode_snapshot, materialize_snapshot, page_hash_index,
    scan_dirty_pages, snapshot_id, Header, StasisSnapshotError, ENGINE_ABI, FORMAT_VERSION,
    MAX_CHAIN_DEPTH, PAGE_SIZE,
};
pub mod frame;
pub use frame::*;
