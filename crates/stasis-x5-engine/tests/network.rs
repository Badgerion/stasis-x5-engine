use serde_json::json;
use stasis_x5_engine::*;

fn engine(policy: &NetworkPolicy) -> Engine {
    let mut engine=create_engine(host_table(vec![]),system_clock()).unwrap();
    engine.configure_network(policy).unwrap();
    engine
}
fn response(url: &str, body: &[u8]) -> NetworkResponse {
    NetworkResponse { status:200,status_text:"OK".into(),
        headers:vec![("Content-Type".into(),"application/json".into()),("Set-Cookie".into(),"secret=private".into())],
        body:body.to_vec(),url:url.into(),redirected:false }
}
fn policy() -> NetworkPolicy {
    NetworkPolicy::new("https://example.test/app/index.html","tab-1").unwrap().allow_mutations(true)
}

#[test]
fn pending_fetch_survives_cold_restore_without_resending_post() {
    let policy=policy();
    let mut e=engine(&policy);
    e.eval(r#"
      globalThis.result='waiting';
      document.body.innerHTML='<p id="output">waiting</p>';
      globalThis.node=document.getElementById('output');
      fetch('../api?raw=a%20b', {method:'POST',headers:{'content-type':'application/json'},body:'{"n":1}'})
        .then(async res => {
          const data=await res.json(); node.textContent=data.answer;
          result=[res.status,res.ok,res.headers.get('Content-Type'),res.headers.get('Set-Cookie'),node===document.getElementById('output'),data.answer];
        }, err => {result=err.name+':'+err.message});
    "#).unwrap();
    assert_eq!(e.eval("result").unwrap(),json!("waiting"));
    let queued=e.pending_network().unwrap();
    assert_eq!(queued[0].state,NetworkState::Queued);
    let batch=e.drain_network(&policy).unwrap();
    let request=&batch.requests[0];
    assert_eq!(request.url,"https://example.test/api?raw=a%20b");
    assert_eq!(request.method,"POST");
    assert_eq!(request.body.as_deref(),Some(br#"{"n":1}"#.as_slice()));
    assert_eq!(request.operation_id,"tab-1:1");
    let key=request.sequence;
    let url=request.url.clone();
    let snapshot=e.snapshot_full(); drop(e);
    let mut restored=restore_engine(&[&snapshot],None,host_table(vec![]),system_clock()).unwrap();
    assert_eq!(restored.pending_network().unwrap()[0].state,NetworkState::Leased);
    assert!(restored.drain_network(&policy).unwrap().requests.is_empty());
    assert!(restored.complete_network(&policy,key,Ok(response(&url,br#"{"answer":"restored"}"#))).unwrap());
    assert_eq!(restored.eval("result").unwrap(),json!([200,true,"application/json",null,true,"restored"]));
    assert_eq!(restored.eval("node.textContent").unwrap(),json!("restored"));
    assert!(!restored.complete_network(&policy,key,Ok(response(&url,br#"{"answer":"duplicate"}"#))).unwrap());
    assert_eq!(restored.eval("node.textContent").unwrap(),json!("restored"));
}

#[test]
fn queued_request_and_aborted_lease_survive_snapshot() {
    let policy=policy(); let mut e=engine(&policy);
    e.eval("globalThis.finished='pending'; globalThis.controller=new AbortController(); fetch('/api',{signal:controller.signal}).catch(err=>finished=err.name)").unwrap();
    let snap=e.snapshot_full(); drop(e);
    let mut e=restore_engine(&[&snap],None,host_table(vec![]),system_clock()).unwrap();
    let batch=e.drain_network(&policy).unwrap();
    assert_eq!(batch.requests.len(),1); let req=&batch.requests[0];
    e.eval("controller.abort()").unwrap();
    assert_eq!(e.eval("finished").unwrap(),json!("AbortError"));
    let snap=e.snapshot_full(); drop(e);
    let mut e=restore_engine(&[&snap],None,host_table(vec![]),system_clock()).unwrap();
    let batch=e.drain_network(&policy).unwrap();
    assert!(batch.requests.is_empty()); assert_eq!(batch.cancellations[0].operation_id,req.operation_id);
    assert!(e.drain_network(&policy).unwrap().cancellations.is_empty());
    assert!(!e.complete_network(&policy,req.sequence,Ok(response(&req.url,b"{}"))).unwrap());
    assert!(e.pending_network().unwrap().is_empty());
}

#[test]
fn xhr_ready_states_body_headers_and_async_completion() {
    let policy=policy();let mut e=engine(&policy);
    e.eval(r#"
      globalThis.states=[]; globalThis.events=[];
      globalThis.x=new XMLHttpRequest();
      x.onreadystatechange=()=>states.push(x.readyState);
      x.addEventListener('load',()=>events.push('load'));
      x.addEventListener('loadend',()=>events.push('loadend'));
      x.open('PUT','/api/item');x.responseType='json';
      x.setRequestHeader('content-type','application/json'); x.send('{"item":"a"}');
    "#).unwrap();
    assert_eq!(e.eval("[x.readyState,x.status,states]").unwrap(),json!([1,0,[1]]));
    let batch=e.drain_network(&policy).unwrap();
    let request=&batch.requests[0];
    assert_eq!(request.method,"PUT");
    assert_eq!(request.body.as_deref(),Some(br#"{"item":"a"}"#.as_slice()));
    assert!(e.complete_network(&policy,request.sequence,Ok(response(&request.url,br#"{"ok":true}"#))).unwrap());
    assert_eq!(e.eval("[x.readyState,x.status,x.response.ok,x.getResponseHeader('Content-Type'),states,events]").unwrap(),json!([4,200,true,"application/json",[1,2,3,4],["load","loadend"]]));
}

#[test]
fn policy_denials_and_wrong_restore_scope_never_dispatch() {
    let policy=NetworkPolicy::new("https://example.test/path","tab-a").unwrap();
    let mut e=engine(&policy);
    e.eval(r#"
      globalThis.errors=[];
      for(const [url,opts] of [
        ['https://example.test.evil.test/',{}],['https://example.test:444/',{}],
        ['https://user:pw@example.test/',{}],['/mutate',{method:'POST'}],
        ['/forbidden',{headers:{host:'evil.test'}}],['file:///secret',{}]
      ]) fetch(url,opts).catch(err=>errors.push(err.name));
      fetch('/valid').catch(err=>errors.push(err.name));
    "#).unwrap();
    let wrong=NetworkPolicy::new("https://example.test/path","tab-b").unwrap();
    assert_eq!(e.drain_network(&wrong).unwrap_err().code,"network-policy");
    let batch=e.drain_network(&policy).unwrap();
    assert_eq!(batch.requests.len(),1);assert_eq!(batch.requests[0].url,"https://example.test/valid");
    assert_eq!(e.eval("errors.length").unwrap(),json!(6));
    assert_eq!(policy.authorize_redirect("https://example.test/path","/next").unwrap(),"https://example.test/next");
    assert!(policy.authorize_redirect("https://example.test/path","//other.test/next").is_err());
    assert!(e.complete_network(&policy,batch.requests[0].sequence,Err(NetworkFailure::Interrupted)).unwrap());
    assert_eq!(e.eval("errors.length").unwrap(),json!(7));
}

#[test]
fn cors_allowlist_requires_simple_requests_and_explicit_response_permission() {
    let policy=policy().allow_cors_origin("https://api.example.test").unwrap();
    let mut e=engine(&policy);
    e.eval(r#"
      globalThis.cross=[]; globalThis.crossErrors=[];
      fetch('https://api.example.test/data').then(async r=>cross=[await r.json(),r.headers.get('x-hidden'),r.headers.get('x-exposed')]).catch(err=>crossErrors.push(err.name));
      fetch('https://api.example.test/no-cors').catch(err=>crossErrors.push(err.name));
      fetch('https://api.example.test/preflight',{method:'PUT'}).catch(err=>crossErrors.push(err.name));
      fetch('https://api.example.test/credential',{credentials:'include'}).catch(err=>crossErrors.push(err.name));
    "#).unwrap();
    let batch=e.drain_network(&policy).unwrap();
    assert_eq!(batch.requests.len(),2);
    let first=&batch.requests[0]; assert!(first.cross_origin);
    assert_eq!(first.credentials,"omit");
    let mut res=response(&first.url,br#"{"data":42}"#);
    res.headers.extend([("Access-Control-Allow-Origin".into(),"https://example.test".into()),("Access-Control-Expose-Headers".into(),"X-Exposed".into()),("X-Exposed".into(),"yes".into()),("X-Hidden".into(),"no".into())]);
    e.complete_network(&policy,first.sequence,Ok(res)).unwrap();
    let second=&batch.requests[1];
    e.complete_network(&policy,second.sequence,Ok(response(&second.url,b"{}"))).unwrap();
    assert_eq!(e.eval("cross").unwrap(),json!([{"data":42},null,"yes"]));
    assert_eq!(e.eval("crossErrors.length").unwrap(),json!(3));
}

#[test]
fn binary_body_and_response_clone() {
    let policy=policy();let mut e=engine(&policy);
    e.eval(r#"
      globalThis.binary='waiting';
      const req=new Request('/binary',{method:'POST',body:new Uint8Array([0,1,128,255])});
      const copy=req.clone();
      fetch(req).then(async r=> { const clone=r.clone(), a=Array.from(new Uint8Array(await r.arrayBuffer())); binary=[a,Array.from(new Uint8Array(await clone.arrayBuffer())),req.bodyUsed,r.bodyUsed,copy.bodyUsed]; });
    "#).unwrap();
    let batch=e.drain_network(&policy).unwrap();
    assert_eq!(batch.requests[0].body.as_deref(),Some([0,1,128,255].as_slice()));
    e.complete_network(&policy,batch.requests[0].sequence,Ok(response(&batch.requests[0].url,&[255,0,5]))).unwrap();
    assert_eq!(e.eval("binary").unwrap(),json!([[255,0,5],[255,0,5],true,true,false]));
}

#[test]
fn explicit_loopback_transport_fixture_across_destroyed_guest() {
    // Only a fixture server bound to loopback, not a generic URL fetcher.
    // The embedder owns the socket and the guest is destroyed while I/O runs.
    use std::io::{Read,Write};
    use std::net::{TcpListener,TcpStream};
    use std::thread;
    let listener=TcpListener::bind("127.0.0.1:0").unwrap();
    let address=listener.local_addr().unwrap();
    let policy=NetworkPolicy::new(&format!("http://{address}/index"),"fixture").unwrap();
    let mut e=engine(&policy);
    e.eval("globalThis.data='waiting'; fetch('/mock').then(r=>r.text()).then(text=>data=text)").unwrap();
    let batch=e.drain_network(&policy).unwrap();
    let req=batch.requests.into_iter().next().unwrap();
    assert_eq!(req.url,format!("http://{address}/mock"));
    let snapshot=e.snapshot_full();drop(e);
    let server=thread::spawn(move || {
        let (mut socket,_)=listener.accept().unwrap();let mut request=Vec::new();let mut byte=[0u8;1];
        while !request.ends_with(b"\r\n\r\n") && request.len()<4096 { socket.read_exact(&mut byte).unwrap();request.push(byte[0]); }
        assert!(String::from_utf8_lossy(&request).starts_with("GET /mock HTTP/1.1"));
        socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello").unwrap();
    });
    let mut socket=TcpStream::connect(address).unwrap();
    socket.write_all(format!("GET /mock HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n").as_bytes()).unwrap();
    let mut incoming=Vec::new();socket.read_to_end(&mut incoming).unwrap();server.join().unwrap();
    let body=incoming.splitn(5,|b| *b==b'\n').last().unwrap().to_vec();
    assert_eq!(body,b"hello");
    let mut e=restore_engine(&[&snapshot],None,host_table(vec![]),system_clock()).unwrap();
    assert!(e.drain_network(&policy).unwrap().requests.is_empty());
    e.complete_network(&policy,req.sequence,Ok(response(&req.url,&body))).unwrap();
    assert_eq!(e.eval("data").unwrap(),json!("hello"));
}

#[test]
fn xhr_timeout_after_restore_cancels_leased_request() {
    use std::sync::{Arc,atomic::{AtomicU64,Ordering}};
    let now=Arc::new(AtomicU64::new(1000));
    let clock:Clock={let now=now.clone();Arc::new(move||now.load(Ordering::SeqCst) as f64)};
    let policy=policy();
    let mut e=create_engine(host_table(vec![]),clock.clone()).unwrap();
    e.configure_network(&policy).unwrap();
    e.eval("globalThis.events=[]; globalThis.xhr=new XMLHttpRequest(); xhr.open('GET','/slow'); xhr.timeout=50; xhr.ontimeout=()=>events.push('timeout'); xhr.onload=()=>events.push('load'); xhr.onloadend=()=>events.push('end'); xhr.send()").unwrap();
    let req=e.drain_network(&policy).unwrap().requests.remove(0);
    let snap=e.snapshot_full();drop(e);
    now.store(1060,Ordering::SeqCst);
    let mut e=restore_engine(&[&snap],None,host_table(vec![]),clock).unwrap();
    e.tick().unwrap();
    assert_eq!(e.eval("[xhr.status,events]").unwrap(),json!([0,["timeout","end"]]));
    assert_eq!(e.drain_network(&policy).unwrap().cancellations[0].operation_id,req.operation_id);
    assert!(!e.complete_network(&policy,req.sequence,Ok(response(&req.url,b"{}"))).unwrap());
}

#[test]
fn non_success_http_status_resolves_but_manual_redirect_is_opaque() {
    let policy=policy();let mut e=engine(&policy);
    e.eval("globalThis.http=[]; fetch('/404').then(async r=>http=[r.status,r.ok,await r.text()]); globalThis.manual=[]; fetch('/redirect',{redirect:'manual'}).then(async r=>manual=[r.status,r.type,r.ok,r.headers.get('location'),await r.text()])").unwrap();
    let batch=e.drain_network(&policy).unwrap();
    let mut not_found=response(&batch.requests[0].url,b"not found");not_found.status=404;not_found.status_text="Not Found".into();
    e.complete_network(&policy,batch.requests[0].sequence,Ok(not_found)).unwrap();
    let mut redirect=response(&batch.requests[1].url,b"private redirect");redirect.status=302;redirect.status_text="Found".into();redirect.headers.push(("Location".into(),"/private".into()));
    e.complete_network(&policy,batch.requests[1].sequence,Ok(redirect)).unwrap();
    assert_eq!(e.eval("http").unwrap(),json!([404,false,"not found"]));
    assert_eq!(e.eval("manual").unwrap(),json!([0,"opaqueredirect",false,null,""]));
}
