//! Explicit, resumable WebSocket operation/event leases; all socket I/O
//! belongs to the trusted embedder. No ambient Rust network client or
//! implicit reconnection. The same raw guest contract also drives Node.
use crate::format::Result;
use crate::{Engine, StasisSnapshotError};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use url::Url;
const MAX: usize = 1024 * 1024;
const MAX_ID: u64 = 9_007_199_254_740_991;
fn denied(s: &str) -> StasisSnapshotError {
    StasisSnapshotError::new("websocket-policy", s)
}
fn id(v: &Value) -> Result<u64> {
    v.as_u64()
        .filter(|x| *x > 0 && *x <= MAX_ID)
        .ok_or_else(|| denied("invalid WebSocket identifier"))
}
fn string(v: &Value, max: usize) -> Result<&str> {
    v.as_str()
        .filter(|s| s.len() <= max)
        .ok_or_else(|| denied("invalid WebSocket string"))
}
fn canonical(value: &str, schemes: &[&str]) -> Result<Url> {
    if value.is_empty()
        || value.len() > 8192
        || value
            .bytes()
            .any(|x| x <= 0x20 || x == 0x7f || x == b'\\' || x == b'#')
    {
        return Err(denied("invalid socket/document URL"));
    }
    let u = Url::parse(value).map_err(|_| denied("invalid socket/document URL"))?;
    if !schemes.contains(&u.scheme())
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.fragment().is_some()
    {
        return Err(denied("unsupported socket/document URL"));
    }
    Ok(u)
}
fn protocols(v: &Value) -> Result<Vec<String>> {
    let items = v
        .as_array()
        .filter(|x| x.len() <= 16)
        .ok_or_else(|| denied("invalid WebSocket subprotocols"))?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let s = string(item, 256)?;
        if s.is_empty()
            || !s
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
            || !seen.insert(s)
        {
            return Err(denied("invalid WebSocket subprotocols"));
        }
        out.push(s.to_owned());
    }
    Ok(out)
}
fn base64_digit(x: u8) -> Option<u8> {
    match x {
        b'A'..=b'Z' => Some(x - b'A'),
        b'a'..=b'z' => Some(x - b'a' + 26),
        b'0'..=b'9' => Some(x - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}
fn payload_len(encoding: &Value, value: &Value) -> Result<usize> {
    match encoding.as_str() {
        Some("text") => Ok(string(value, MAX)?.len()),
        Some("base64") => {
            let s = string(value, MAX.div_ceil(3) * 4)?.as_bytes();
            let n = s.len();
            if n == 0 {
                return Ok(0);
            }
            if n % 4 != 0 {
                return Err(denied("invalid WebSocket binary payload"));
            }
            let padding = if s.ends_with(b"==") {
                2
            } else if s.ends_with(b"=") {
                1
            } else {
                0
            };
            if s[..n - padding].iter().any(|&b| base64_digit(b).is_none())
                || padding == 2 && base64_digit(s[n - 3]).unwrap_or(255) & 15 != 0
                || padding == 1 && base64_digit(s[n - 2]).unwrap_or(255) & 3 != 0
            {
                return Err(denied("invalid WebSocket binary payload"));
            }
            let bytes = n / 4 * 3 - padding;
            if bytes > MAX {
                return Err(denied("WebSocket message exceeds limit"));
            }
            Ok(bytes)
        }
        _ => Err(denied("invalid WebSocket encoding")),
    }
}
fn close_code(n: u64) -> bool {
    n == 1000 || (3000..=4999).contains(&n)
}
fn observed_code(n: u64) -> bool {
    ((1000..=1014).contains(&n) && n != 1004) || (3000..=4999).contains(&n)
}
/// Host-owned, exact URL allowlist bound to the same durable tab scope as
/// the restored guest. Explicitly supply an independent approved transport.
#[derive(Debug, Clone)]
pub struct WebSocketPolicy {
    document: Url,
    scope: String,
    allowed: HashSet<String>,
}
impl WebSocketPolicy {
    pub fn new(document_url: &str, scope: &str) -> Result<Self> {
        let document = canonical(document_url, &["http", "https"])?;
        if scope.is_empty()
            || scope.len() > 128
            || !scope
                .bytes()
                .all(|x| x.is_ascii_alphanumeric() || x == b'-' || x == b'_')
        {
            return Err(denied("invalid durable WebSocket scope"));
        }
        Ok(Self {
            document,
            scope: scope.into(),
            allowed: HashSet::new(),
        })
    }
    pub fn document_url(&self) -> &str {
        self.document.as_str()
    }
    pub fn scope(&self) -> &str {
        &self.scope
    }
    pub fn origin(&self) -> String {
        self.document.origin().ascii_serialization()
    }
    pub fn fingerprint(&self) -> String {
        let mut urls = self.allowed.iter().collect::<Vec<_>>();
        urls.sort();
        let canonical = json!([self.document_url(), self.scope(), urls]);
        let mut hash = Sha256::new();
        hash.update(b"stasis:websocket-policy:v1\n");
        hash.update(canonical.to_string().as_bytes());
        format!("{:x}", hash.finalize())
    }
    pub fn allow_url(&mut self, value: &str) -> Result<&mut Self> {
        let u = canonical(value, &["ws", "wss"])?;
        if self.document.scheme() == "https" && u.scheme() == "ws" {
            return Err(denied("mixed content WebSocket denied"));
        }
        if !self.allowed.contains(u.as_str()) && self.allowed.len() >= 128 {
            return Err(denied("too many allowed WebSocket URLs"));
        }
        self.allowed.insert(u.into());
        Ok(self)
    }
    pub fn operation_id(&self, n: u64) -> String {
        format!("{}:ws:op:{n}", self.scope)
    }
    pub fn connection_id(&self, n: u64) -> String {
        format!("{}:ws:socket:{n}", self.scope)
    }
    fn check_scope(&self, v: &Value) -> Result<()> {
        if v["scope"].as_str() != Some(self.scope())
            || v["document"].as_str() != Some(self.document_url())
        {
            return Err(denied("WebSocket scope/document mismatch"));
        }
        Ok(())
    }
    fn authorized_url(&self, v: &Value) -> Result<String> {
        let u = canonical(string(v, 8192)?, &["ws", "wss"])?;
        if !self.allowed.contains(u.as_str()) {
            return Err(denied("WebSocket URL is not authorized"));
        }
        Ok(u.into())
    }
    fn socket(&self, v: &Value) -> Result<Value> {
        self.check_scope(v)?;
        let n = id(&v["id"])?;
        let state = v["readyState"]
            .as_u64()
            .filter(|x| *x <= 2)
            .ok_or_else(|| denied("invalid WebSocket state"))?;
        let seq = v["lastEvent"]
            .as_u64()
            .filter(|x| *x <= MAX_ID)
            .ok_or_else(|| denied("invalid WebSocket event sequence"))?;
        let opened = v["opened"]
            .as_bool()
            .ok_or_else(|| denied("invalid WebSocket state"))?;
        Ok(
            json!({"socketId":n,"connectionId":self.connection_id(n),"url":self.authorized_url(&v["url"])?,"origin":self.origin(),"protocols":protocols(&v["protocols"])?,"readyState":state,"lastEvent":seq,"opened":opened}),
        )
    }
    fn op(&self, v: &Value) -> Result<Value> {
        self.check_scope(v)?;
        let n = id(&v["id"])?;
        let s = id(&v["socketId"])?;
        if v["state"] != "leased" || v["ready"] != true {
            return Err(denied("invalid WebSocket operation"));
        }
        let kind = string(&v["kind"], 8)?;
        let mut out = json!({"id":n,"socketId":s,"operationId":self.operation_id(n),"connectionId":self.connection_id(s),"url":self.authorized_url(&v["url"])?,"origin":self.origin(),"kind":kind});
        match kind {
            "open" => out["protocols"] = json!(protocols(&v["protocols"])?),
            "send" => {
                let bytes = payload_len(&v["encoding"], &v["payload"])?;
                if v["bytes"].as_u64() != Some(bytes as u64) {
                    return Err(denied("invalid WebSocket message extent"));
                }
                out["encoding"] = v["encoding"].clone();
                out["payload"] = v["payload"].clone();
                out["bytes"] = json!(bytes);
            }
            "close" => {
                if !v["code"].is_null() && !v["code"].as_u64().is_some_and(close_code) {
                    return Err(denied("invalid WebSocket close code"));
                }
                out["code"] = v["code"].clone();
                out["reason"] = json!(string(&v["reason"], 123)?);
            }
            _ => return Err(denied("unknown WebSocket operation")),
        }
        Ok(out)
    }
    fn event(&self, socket: &Value, event: &Value) -> Result<Value> {
        let seq = id(&event["sequence"])?;
        if socket["lastEvent"].as_u64().and_then(|x| x.checked_add(1)) != Some(seq) {
            return Err(denied("WebSocket event sequence mismatch"));
        }
        let kind = string(&event["type"], 8)?;
        let mut out = json!({"sequence":seq,"type":kind});
        match kind {
            "open" => {
                let p = string(&event["protocol"], 256)?;
                if socket["readyState"] != 0
                    || !p.is_empty() && !protocols(&socket["protocols"])?.iter().any(|x| x == p)
                {
                    return Err(denied("invalid WebSocket open event"));
                }
                out["protocol"] = json!(p);
                out["extensions"] = json!(string(&event["extensions"], 1024)?);
            }
            "message" => {
                if socket["readyState"] != 1 {
                    return Err(denied("WebSocket is not open"));
                }
                payload_len(&event["encoding"], &event["payload"])?;
                out["encoding"] = event["encoding"].clone();
                out["payload"] = event["payload"].clone();
            }
            "close" => {
                let c = event["code"]
                    .as_u64()
                    .filter(|x| observed_code(*x))
                    .ok_or_else(|| denied("invalid WebSocket close event"))?;
                let clean = event["wasClean"]
                    .as_bool()
                    .filter(|x| c != 1006 || !*x)
                    .ok_or_else(|| denied("invalid WebSocket close event"))?;
                out["code"] = json!(c);
                out["reason"] = json!(string(&event["reason"], 123)?);
                out["wasClean"] = json!(clean);
            }
            "failure" => {}
            _ => return Err(denied("unknown WebSocket event")),
        }
        Ok(out)
    }
}
impl Engine {
    pub fn configure_websocket(&mut self, policy: &WebSocketPolicy) -> Result<()> {
        let c = self.eval("globalThis.__stasisNetworkContext()")?;
        if !c["scope"].is_null()
            && (c["document"].as_str() != Some(policy.document_url())
                || c["scope"].as_str() != Some(policy.scope()))
        {
            return Err(denied(
                "WebSocket document or scope differs from configured network document",
            ));
        }
        self.eval(&format!(
            "globalThis.__stasisWebSocketConfigure({},{},{})",
            json!(policy.document_url()),
            json!(policy.scope()),
            json!(policy.fingerprint())
        ))?;
        Ok(())
    }
    fn check_websocket(&mut self, p: &WebSocketPolicy, allow_revocation: bool) -> Result<bool> {
        let c = self.eval("globalThis.__stasisWebSocketContext()")?;
        p.check_scope(&c)?;
        let network = self.eval("globalThis.__stasisNetworkContext()")?;
        let authorised = c["authority"].as_str() == Some(p.fingerprint().as_str())
            && (network["scope"].is_null()
                || network["scope"].as_str() == Some(p.scope())
                    && network["document"].as_str() == Some(p.document_url()));
        if !authorised && !allow_revocation {
            return Err(denied(
                "WebSocket policy configuration does not match restored tab",
            ));
        }
        Ok(authorised)
    }
    fn raw_socket(&mut self, n: u64) -> Result<Value> {
        if n == 0 || n > MAX_ID {
            return Err(denied("invalid WebSocket connection ID"));
        }
        self.eval(&format!("globalThis.__stasisWebSocketSocket({n})"))
    }
    /// Claim queued operations. Persist the updated guest checkpoint and
    /// durable transport ledger before dispatch; never replay leased sends.
    pub fn drain_websocket(&mut self, p: &WebSocketPolicy) -> Result<Vec<Value>> {
        self.check_websocket(p, false)?;
        let raw = self.eval("globalThis.__stasisWebSocketDrain()")?;
        let ops = raw
            .as_array()
            .filter(|x| x.len() <= 16)
            .ok_or_else(|| denied("malformed WebSocket queue"))?;
        let mut out: Vec<Value> = Vec::new();
        for op in ops {
            let s = id(&op["socketId"])?;
            id(&op["id"])?;
            let authorized = p.op(op).and_then(|v| {
                let raw = self.raw_socket(s)?;
                if raw.is_null() || p.socket(&raw)?["url"] != v["url"] {
                    return Err(denied("stale WebSocket connection"));
                }
                Ok(v)
            });
            match authorized {
                Ok(v) => out.push(v),
                Err(_) => {
                    self.interrupt_websocket(p, s)?;
                    out.retain(|v| v["socketId"] != s);
                }
            }
        }
        Ok(out)
    }
    /// Reconcile opaque connection/operation leases before use on restore.
    /// Revoked URLs expose only an unauthorised connection ID.
    pub fn pending_websocket(&mut self, p: &WebSocketPolicy) -> Result<Value> {
        let authorised = self.check_websocket(p, true)?;
        let v = self.eval("globalThis.__stasisWebSocketPending()")?;
        let raw = v["sockets"]
            .as_array()
            .filter(|x| x.len() <= 8)
            .ok_or_else(|| denied("malformed WebSocket socket state"))?;
        let mut sockets = Vec::new();
        let mut ids = HashSet::new();
        for s in raw {
            let n = id(&s["id"])?;
            ids.insert(n);
            match if authorised {
                p.socket(s)
            } else {
                Err(denied("WebSocket policy configuration revoked"))
            } {
                Ok(mut a) => {
                    a["authorized"] = json!(true);
                    sockets.push(a);
                }
                Err(_) => sockets.push(
                    json!({"socketId":n,"connectionId":p.connection_id(n),"authorized":false}),
                ),
            }
        }
        let raw = v["operations"]
            .as_array()
            .filter(|x| x.len() <= 80)
            .ok_or_else(|| denied("malformed WebSocket operation state"))?;
        let mut ops = Vec::new();
        for op in raw {
            let n = id(&op["id"])?;
            let s = id(&op["socketId"])?;
            let kind = string(&op["kind"], 8)?;
            let state = string(&op["state"], 8)?;
            let ready = op["ready"]
                .as_bool()
                .ok_or_else(|| denied("invalid WebSocket operation"))?;
            if !ids.contains(&s)
                || !matches!(kind, "open" | "send" | "close")
                || !matches!(state, "queued" | "leased")
            {
                return Err(denied("invalid WebSocket operation"));
            }
            ops.push(json!({"id":n,"socketId":s,"operationId":p.operation_id(n),"kind":kind,"state":state,"ready":ready}));
        }
        Ok(json!({"sockets":sockets,"operations":ops}))
    }
    pub fn acknowledge_websocket(&mut self, p: &WebSocketPolicy, n: u64) -> Result<bool> {
        self.check_websocket(p, false)?;
        if n == 0 || n > MAX_ID {
            return Err(denied("invalid WebSocket acknowledgement ID"));
        }
        let raw = self.eval(&format!("globalThis.__stasisWebSocketOperation({n})"))?;
        if raw.is_null() {
            return Ok(false);
        }
        let op = p.op(&raw)?;
        if op["kind"] == "open" {
            return Ok(false);
        }
        let s = self.raw_socket(id(&op["socketId"])?)?;
        if s.is_null() || p.socket(&s)?["url"] != op["url"] {
            return Err(denied("stale WebSocket connection"));
        }
        Ok(self.eval(&format!("globalThis.__stasisWebSocketAck({n})"))? == true)
    }
    pub fn deliver_websocket(&mut self, p: &WebSocketPolicy, n: u64, event: Value) -> Result<bool> {
        self.check_websocket(p, false)?;
        let raw = self.raw_socket(n)?;
        if raw.is_null() {
            return Ok(false);
        }
        let s = p.socket(&raw)?;
        if id(&event["sequence"])? > s["lastEvent"].as_u64().unwrap_or(0) {
            let e = p.event(&s, &event)?;
            Ok(self.eval(&format!("globalThis.__stasisWebSocketEvent({n},{e})"))? == true)
        } else {
            Ok(false)
        }
    }
    pub fn interrupt_websocket(&mut self, p: &WebSocketPolicy, n: u64) -> Result<bool> {
        self.check_websocket(p, true)?;
        if n == 0 || n > MAX_ID {
            return Err(denied("invalid WebSocket connection ID"));
        }
        Ok(self.eval(&format!("globalThis.__stasisWebSocketInterrupt({n})"))? == true)
    }
}
