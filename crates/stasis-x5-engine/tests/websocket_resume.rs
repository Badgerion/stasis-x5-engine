use serde_json::json;
use stasis_x5_engine::*;
fn policy() -> WebSocketPolicy {
    let mut p = WebSocketPolicy::new("https://example.test/app", "tab").unwrap();
    p.allow_url("wss://example.test/echo").unwrap();
    p
}
#[test]
fn websocket_secure_leases_preserve_guest_identity_and_pending_messages() {
    let p = policy();
    assert_eq!(
        p.fingerprint(),
        "0652b3df07ad5ef479917cd3eb95d7ac106f0c85c9d25829e01a687d7d12744d"
    );
    let mut e = create_engine(host_table(vec![]), system_clock()).unwrap();
    e.configure_websocket(&p).unwrap();
    e.eval("globalThis.ws=new WebSocket('wss://example.test/echo','chat');globalThis.same=ws;globalThis.events=[];ws.onopen=()=>{events.push('open');ws.send('abc');ws.send(new Uint8Array([1,2]));};ws.binaryType='arraybuffer';ws.onmessage=e=>events.push(typeof e.data==='string'?e.data:Array.from(new Uint8Array(e.data)));ws.onerror=()=>events.push('error');ws.onclose=e=>events.push(e.code);").unwrap();
    assert_eq!(
        e.drain_websocket(&p).unwrap(),
        vec![
            json!({"id":1,"socketId":1,"operationId":"tab:ws:op:1","connectionId":"tab:ws:socket:1","url":"wss://example.test/echo","origin":"https://example.test","kind":"open","protocols":["chat"]})
        ]
    );
    assert!(e
        .deliver_websocket(
            &p,
            1,
            json!({"sequence":1,"type":"open","protocol":"chat","extensions":""})
        )
        .unwrap());
    let ops = e.drain_websocket(&p).unwrap();
    assert_eq!(ops.len(), 2);
    assert_eq!(ops[1]["payload"], "AQI=");
    assert_eq!(e.eval("ws.bufferedAmount").unwrap(), 5);
    let snap = e.snapshot_full();
    drop(e);
    let mut e = restore_engine(&[&snap], None, host_table(vec![]), system_clock()).unwrap();
    assert!(e.drain_websocket(&p).unwrap().is_empty());
    assert_eq!(e.eval("ws===same&&ws.readyState===1").unwrap(), true);
    assert!(e
        .deliver_websocket(
            &p,
            1,
            json!({"sequence":2,"type":"message","encoding":"text","payload":"echo"})
        )
        .unwrap());
    assert!(!e
        .deliver_websocket(
            &p,
            1,
            json!({"sequence":2,"type":"message","encoding":"text","payload":"duplicate"})
        )
        .unwrap());
    assert!(e
        .deliver_websocket(
            &p,
            1,
            json!({"sequence":3,"type":"message","encoding":"base64","payload":"AQI="})
        )
        .unwrap());
    assert!(e.acknowledge_websocket(&p, 2).unwrap());
    assert!(e.acknowledge_websocket(&p, 3).unwrap());
    assert_eq!(e.eval("ws.bufferedAmount").unwrap(), 0);
    assert!(e
        .deliver_websocket(
            &p,
            1,
            json!({"sequence":4,"type":"close","code":1000,"reason":"done","wasClean":true})
        )
        .unwrap());
    assert_eq!(
        e.eval("events").unwrap(),
        json!(["open", "echo", [1, 2], 1000])
    );
    assert_eq!(
        e.pending_websocket(&p).unwrap(),
        json!({"sockets":[],"operations":[]})
    );
}
#[test]
fn websocket_policy_revocation_and_bounds_are_explicit() {
    let p = policy();
    let mut e = create_engine(host_table(vec![]), system_clock()).unwrap();
    e.configure_websocket(&p).unwrap();
    e.eval("globalThis.denied=new WebSocket('wss://example.test/other');globalThis.failures=[];denied.onerror=()=>failures.push('error');denied.onclose=e=>failures.push(e.code)").unwrap();
    assert!(e.drain_websocket(&p).unwrap().is_empty());
    assert_eq!(e.eval("failures").unwrap(), json!(["error", 1006]));
    e.eval("globalThis.ws=new WebSocket('wss://example.test/echo');ws.onclose=e=>failures.push(e.code)").unwrap();
    e.drain_websocket(&p).unwrap();
    assert!(e
        .deliver_websocket(
            &p,
            2,
            json!({"sequence":1,"type":"open","protocol":"","extensions":""})
        )
        .unwrap());
    assert!(e
        .deliver_websocket(
            &p,
            2,
            json!({"sequence":2,"type":"message","encoding":"base64","payload":"AR=="})
        )
        .is_err());
    assert!(e
        .deliver_websocket(
            &p,
            2,
            json!({"sequence":3,"type":"message","encoding":"text","payload":"gap"})
        )
        .is_err());
    let revoked = WebSocketPolicy::new("https://example.test/app", "tab").unwrap();
    assert_eq!(
        e.pending_websocket(&revoked).unwrap()["sockets"],
        json!([{"socketId":2,"connectionId":"tab:ws:socket:2","authorized":false}])
    );
    assert!(e.interrupt_websocket(&revoked, 2).unwrap());
    assert_eq!(e.eval("failures").unwrap(), json!(["error", 1006, 1006]));
}

#[test]
fn websocket_leases_and_policy_cross_node_and_rust_hosts() {
    use std::{fs, path::Path, process::Command};
    fn node(script: &str, file: &Path) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let output = Command::new("node")
            .current_dir(root)
            .args(["--input-type=module", "-e", script])
            .arg(file)
            .output()
            .expect("Node required for cross-host snapshot gate");
        assert!(
            output.status.success(),
            "Node interop failed:\n{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let dir = std::env::temp_dir().join(format!("stasis-websocket-interop-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let one = dir.join("node.bin");
    let two = dir.join("rust.bin");
    node(
        r#"
      import {createEngine,WebSocketPolicy} from './src/index.js';import {writeFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const e=await createEngine({pool:false}),p=new WebSocketPolicy('https://example.test/app','tab').allowURL('wss://example.test/echo');e.configureWebSocket(p);
      e.eval(`globalThis.ws=new WebSocket('wss://example.test/echo','chat');globalThis.same=ws;globalThis.events=[];ws.binaryType='arraybuffer';ws.onopen=()=>{events.push('open');ws.send('first')};ws.onmessage=e=>{if(typeof e.data==='string'){events.push(e.data);ws.send(new Uint8Array([1,2]))}else events.push(Array.from(new Uint8Array(e.data)))};ws.onclose=e=>events.push(e.code);`);
      assert.equal(e.drainWebSocket(p)[0].kind,'open');assert.equal(e.deliverWebSocket(p,1,{sequence:1,type:'open',protocol:'chat',extensions:''}),true);
      assert.equal(e.drainWebSocket(p)[0].payload,'first');writeFileSync(process.argv[1],e.snapshotFull());e.dispose();
    "#,
        &one,
    );
    let bytes = fs::read(&one).unwrap();
    let p = policy();
    let mut e = restore_engine(&[&bytes], None, host_table(vec![]), system_clock()).unwrap();
    assert_eq!(e.eval("same===ws&&ws.readyState===1").unwrap(), true);
    assert!(e.drain_websocket(&p).unwrap().is_empty());
    assert_eq!(
        e.pending_websocket(&p).unwrap()["operations"][0]["state"],
        "leased"
    );
    assert!(e.acknowledge_websocket(&p, 2).unwrap());
    assert!(e
        .deliver_websocket(
            &p,
            1,
            json!({"sequence":2,"type":"message","encoding":"text","payload":"first"})
        )
        .unwrap());
    let op = e.drain_websocket(&p).unwrap();
    assert_eq!(op[0]["id"], 3);
    assert_eq!(op[0]["payload"], "AQI=");
    fs::write(&two, e.snapshot_full()).unwrap();
    drop(e);
    node(
        r#"
      import {restoreEngine,WebSocketPolicy} from './src/index.js';import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
      const e=await restoreEngine(readFileSync(process.argv[1]),{pool:false}),p=new WebSocketPolicy('https://example.test/app','tab').allowURL('wss://example.test/echo');
      assert.deepEqual(e.drainWebSocket(p),[]);assert.equal(e.eval('same===ws&&ws.bufferedAmount===2'),true);assert.deepEqual(e.eval('events'),['open','first']);
      assert.equal(e.acknowledgeWebSocket(p,3),true);assert.equal(e.deliverWebSocket(p,1,{sequence:3,type:'message',encoding:'base64',payload:'AQI='}),true);
      e.eval(`ws.close(1000,'done')`);assert.equal(e.drainWebSocket(p)[0].kind,'close');assert.equal(e.acknowledgeWebSocket(p,4),true);assert.equal(e.deliverWebSocket(p,1,{sequence:4,type:'close',code:1000,reason:'done',wasClean:true}),true);
      assert.deepEqual(e.eval('events'),['open','first',[1,2],1000]);assert.deepEqual(e.pendingWebSocket(p),{sockets:[],operations:[]});e.dispose();
    "#,
        &two,
    );
    fs::remove_dir_all(dir).unwrap();
}
