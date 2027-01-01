// Deterministic one-shot reference provider for accelerated local integration
// probes. The default public Node module still uses bundled layout.wasm.
use std::io::{self,Read};
use serde_json::{json,Value};
fn main(){
    let mut input=Vec::new();io::stdin().take(16*1024*1024+1).read_to_end(&mut input).unwrap();
    if input.len()>16*1024*1024{println!("{}",json!({"e":"layout input exceeds limit"}));return}
    let value=match serde_json::from_slice::<Vec<Value>>(&input){
        Ok(args)=>match stasis_x5_engine::parse::relayout_transfer(&args,stasis_x5_engine::parse::TransferOptions::default(),None){
            Ok(tree)=>json!({"v":tree}),Err(e)=>json!({"e":e})
        },Err(e)=>json!({"e":e.to_string()})
    };println!("{value}");
}
