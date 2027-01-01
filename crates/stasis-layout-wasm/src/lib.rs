//! Standalone native Stasis layout provider. The source modules are shared
//! by path with the Rust engine; this target has no Wasmtime/QuickJS/network.
#![cfg(target_arch = "wasm32")]
#[path = "../../stasis-x5-engine/src/native/mod.rs"]
mod native;
#[path = "../../stasis-x5-engine/src/parse.rs"]
mod parse;

use serde_json::{json,Value};
use std::cell::RefCell;
const MAX_INPUT: usize=16*1024*1024;
const MAX_OUTPUT: usize=64*1024*1024;
thread_local! {
    static RESULT: RefCell<Vec<u8>>=const {RefCell::new(Vec::new())};
}

#[no_mangle]
pub extern "C" fn stasis_layout_alloc(len: u32) -> *mut u8 {
    if len as usize>MAX_INPUT {return std::ptr::null_mut();}
    Box::into_raw(vec![0u8;len as usize].into_boxed_slice()) as *mut u8
}

/// Caller owns exactly the pointer and length returned by alloc.
#[no_mangle]
pub unsafe extern "C" fn stasis_layout_free(ptr: *mut u8,len:u32) {
    if !ptr.is_null() {drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr,len as usize)));}
}

/// Returns JSON {v: TransferTree} or {e: error}. Result buffer stays valid
/// until the next call. Calling code must copy it before issuing another call.
#[no_mangle]
pub unsafe extern "C" fn stasis_layout_call(ptr:*const u8,len:u32) -> i32 {
    let response = if ptr.is_null() || len as usize>MAX_INPUT {json!({"e":"invalid layout input"})}
    else {
        let input=std::slice::from_raw_parts(ptr,len as usize);
        match serde_json::from_slice::<Vec<Value>>(input) {
            Ok(args)=>match parse::relayout_transfer(&args,parse::TransferOptions::default(),None) {
                Ok(tree)=>json!({"v":tree}),
                Err(e)=>json!({"e":e}),
            },
            Err(e)=>json!({"e":format!("invalid layout JSON: {e}")}),
        }
    };
    let mut bytes=serde_json::to_vec(&response).unwrap_or_else(|_|b"{\"e\":\"serialization failed\"}".to_vec());
    if bytes.len()>MAX_OUTPUT {bytes=b"{\"e\":\"layout output exceeds limit\"}".to_vec();}
    RESULT.with(|r|{*r.borrow_mut()=bytes;});
    if response.get("e").is_some(){1}else{0}
}

#[no_mangle]
pub extern "C" fn stasis_layout_result_ptr()->*const u8 {RESULT.with(|r|r.borrow().as_ptr())}
#[no_mangle]
pub extern "C" fn stasis_layout_result_len()->u32 {RESULT.with(|r|r.borrow().len() as u32)}


// Drop the returned DOM/geometry JSON after the synchronous host copied it.
// The per-instance optimization retains only parsed stylesheet data.
#[no_mangle]
pub extern "C" fn stasis_layout_clear_result() {
    RESULT.with(|r| {*r.borrow_mut()=Vec::new();});
}
