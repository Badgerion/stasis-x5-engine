use stasis_x5_engine::*;
use serde_json::json;
use std::sync::Arc;

#[test]
fn local_blob_url_and_pending_filereader_resume_without_host_io() {
    let host=host_table(vec![]);
    let clock: Clock=Arc::new(||100.0);
    let mut e=create_engine(host.clone(),clock.clone()).unwrap();
    e.eval("globalThis.b=new Blob(['hello'],{type:'text/plain'});globalThis.url=URL.createObjectURL(b);globalThis.out=[];globalThis.reader=new FileReader();reader.onload=()=>out.push(reader.result);reader.readAsText(b);").unwrap();
    let snap=e.snapshot_full();
    let mut r=restore_engine(&[&snap],None,host,clock).unwrap();
    assert_eq!(r.eval("[b.size,reader.readyState,out.length]").unwrap(),json!([5,1,0]));
    r.eval("__stasisRunTimers()").unwrap();
    assert_eq!(r.eval("[reader.readyState,out[0],__stasisReadBlobWorker(url)]").unwrap(),json!([2,"hello","hello"]));
    r.eval("URL.revokeObjectURL(url)").unwrap();
    assert_eq!(r.eval("__stasisReadBlobWorker(url)").unwrap(),json!(null));
}
