//! Async guest/host network bridge. All network I/O belongs to the
//! embedder. Polling and completion do not block on, or own, a socket.
//! Request IDs are scoped to a durable browser tab; a drained request
//! stays leased across snapshots and is never implicitly dispatched
//! again on restore.
use crate::{Engine, StasisSnapshotError};
use crate::format::{Result, sha256_hex};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashSet,BTreeMap};
use url::Url;

const MAX_URL: usize = 8192;
const MAX_HEADERS: usize = 64;
const MAX_HEADER: usize = 8192;
const MAX_REQUEST: usize = 1024 * 1024;
const MAX_RESPONSE: usize = 4 * 1024 * 1024;
const MAX_PENDING: usize = 32;

/// Trusted browser-side network policy. The guest cannot grant itself
/// network access by modifying location, an origin string or a request.
/// The embedder must bind this policy to the same durable tab on restore.
#[derive(Debug, Clone)]
pub struct NetworkPolicy {
    document: Url,
    scope: String,
    additional_origins: HashSet<String>,
    allow_mutations: bool,
    allow_worker_network: bool,
    large_resources: BTreeMap<String,(usize,String)>,
}
impl NetworkPolicy {
    /// Same-origin GET/HEAD/OPTIONS by default. The embedder must separately
    /// opt in to mutation methods and any additional CORS origins.
    pub fn new(document_url: &str, durable_tab_scope: &str) -> Result<Self> {
        let document = checked_url(document_url, None)?;
        if durable_tab_scope.is_empty() || durable_tab_scope.len() > 128 ||
            !durable_tab_scope.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
            return Err(denied("invalid durable network scope"));
        }
        Ok(Self { document, scope: durable_tab_scope.to_owned(), additional_origins: HashSet::new(), allow_mutations: false, allow_worker_network: false, large_resources:BTreeMap::new() })
    }
    /// Opt in to POST/PUT/PATCH/DELETE on authorized destinations.
    /// The durable ledger still owns external side-effect reconciliation.
    pub fn allow_mutations(mut self, allowed: bool) -> Self {
        self.allow_mutations = allowed; self
    }
    /// Opt in to dedicated-worker requests under this same tab policy.
    /// A worker inherits no other host capability; all destination/method,
    /// CORS, credential and response checks apply exactly as for the page.
    pub fn allow_worker_network(mut self, allowed: bool) -> Self {
        self.allow_worker_network = allowed; self
    }
    /// Allow an exact HTTP(S) origin, not a wildcard or suffix.
    /// Cross-origin requests are restricted to simple credential-free CORS.
    /// Preflight-required requests are explicitly refused in this release.
    pub fn allow_cors_origin(mut self, origin: &str) -> Result<Self> {
        let url = checked_url(origin, None)?;
        if url.path() != "/" || url.query().is_some() || origin.contains('#') {
            return Err(denied("CORS allowlist entries must be origins"));
        }
        self.additional_origins.insert(origin_of(&url));
        Ok(self)
    }
    /// Admit one immutable, credential-free, exact HTTPS static binary
    /// resource to the explicit raw transfer API. The normal response
    /// limit remains 4 MiB. At most two URLs, 32 MiB each, 64 MiB total.
    pub fn allow_large_binary_resource(mut self,url:&str,length:usize,digest:&str)->Result<Self>{
        let u=checked_url(url,None)?;
        if u.scheme()!="https"||u.as_str()!=url||u.query().is_some()||url.contains('#')||
            length<=MAX_RESPONSE||length>32*1024*1024||digest.len()!=64||
            !digest.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))||
            self.large_resources.len()>=2||self.large_resources.contains_key(url)||
            self.large_resources.values().map(|v|v.0).sum::<usize>()+length>64*1024*1024 {
            return Err(denied("invalid large binary resource or aggregate"));
        }
        self.large_resources.insert(url.to_owned(),(length,digest.to_owned()));Ok(self)
    }
    fn large_manifest(&self)->Value {
        json!(self.large_resources.iter().map(|(u,(n,h))|(u,n,h)).collect::<Vec<_>>())
    }
    fn large_fingerprint(&self)->Option<String>{
        if self.large_resources.is_empty(){None}else{
            let canonical=json!([self.document_url(),self.scope,self.large_manifest()]);
            Some(sha256_hex(canonical.to_string().as_bytes()))
        }
    }
    pub fn document_url(&self) -> &str { self.document.as_str() }
    /// A stable ID for a durable operation ledger. Store request descriptor
    /// digest with the ID, reject mismatched payloads, and consult the ledger
    /// before dispatching even if an older pre-drain checkpoint is restored.
    pub fn operation_id(&self, sequence: u64) -> String { format!("{}:{sequence}", self.scope) }

    /// Validation hook for a trusted transport doing a redirect manually.
    /// Never allow a redirect to escape the initially authorized origin.
    /// The transport must also resolve DNS securely and pin vetted IPs,
    /// enforce redirect/response size/time limits, and disable auto-follow.
    pub fn authorize_redirect(&self, current_url: &str, location: &str) -> Result<String> {
        let current = checked_url(current_url, None)?;
        let destination = checked_url(location, Some(&current))?;
        if origin_of(&current) != origin_of(&destination) || !self.permits_origin(&current) || self.large_resources.contains_key(current.as_str()) {
            return Err(denied("redirect origin is not authorized"));
        }
        Ok(destination.into())
    }
    fn permits_origin(&self, url: &Url) -> bool {
        let origin = origin_of(url);
        origin == origin_of(&self.document) || self.additional_origins.contains(&origin) || self.large_resources.contains_key(url.as_str())
    }
    fn authorize(&self, raw: RawRequest) -> Result<NetworkRequest> {
        if raw.scope != self.scope || raw.sequence == 0 || raw.sequence > 9_007_199_254_740_991 {
            return Err(denied("invalid request sequence"));
        }
        let worker = if let Some(worker) = raw.worker {
            if !self.allow_worker_network || worker.id==0 || worker.url.len()>MAX_URL {
                return Err(denied("worker network is not authorized"));
            }
            let script=checked_url(worker.url.strip_prefix("blob:").unwrap_or(&worker.url),None)?;
            if origin_of(&script)!=origin_of(&self.document) {
                return Err(denied("worker script origin is not authorized"));
            }
            Some(worker)
        } else { None };
        // Worker-relative paths must have been resolved against the worker
        // script URL in its context, never the owning page's base URL.
        let target = checked_url(&raw.url, if worker.is_some(){None}else{Some(&self.document)})?;
        if !self.permits_origin(&target) { return Err(denied("request origin is not authorized")); }
        let method = raw.method.as_str();
        if !matches!(method, "GET"|"HEAD"|"OPTIONS"|"POST"|"PUT"|"PATCH"|"DELETE") ||
            (!self.allow_mutations && !matches!(method, "GET"|"HEAD"|"OPTIONS")) {
            return Err(denied("request method is not authorized"));
        }
        if raw.body.as_ref().is_some_and(|b| b.len() > MAX_REQUEST) ||
            raw.body.is_some() && matches!(method, "GET" | "HEAD") {
            return Err(denied("invalid request body"));
        }
        validate_headers(&raw.headers, true)?;
        if !matches!(raw.credentials.as_str(), "omit" | "same-origin" | "include") ||
            !matches!(raw.mode.as_str(), "cors" | "same-origin") ||
            !matches!(raw.redirect.as_str(), "follow" | "error" | "manual") {
            return Err(denied("unsupported request policy"));
        }
        let cross_origin = origin_of(&target) != origin_of(&self.document);
        let large=self.large_resources.contains_key(target.as_str());
        if large&&(worker.is_some()||method!="GET"||raw.body.is_some()||raw.credentials=="include"||!simple_cors_headers(&raw.headers)) {
            return Err(denied("large binary resource requires a main-realm credential-free GET"));
        }

        if cross_origin && (raw.mode != "cors" || raw.credentials == "include" ||
            !matches!(method, "GET" | "HEAD" | "POST") || !simple_cors_headers(&raw.headers)) {
            return Err(denied("cross-origin request requires unsupported credentials or CORS preflight"));
        }
        let credentials = if cross_origin || large || raw.credentials == "omit" { "omit".to_owned() }
            else { raw.credentials.clone() };
        Ok(NetworkRequest {
            sequence: raw.sequence, operation_id: self.operation_id(raw.sequence),
            url: target.into(), method: raw.method, headers: raw.headers, body: raw.body,
            credentials, mode: raw.mode, redirect: raw.redirect,
            origin: origin_of(&self.document), cross_origin, worker,
        })
    }
}

fn denied(message: &str) -> StasisSnapshotError { StasisSnapshotError::new("network-policy", message) }
fn checked_url(input: &str, base: Option<&Url>) -> Result<Url> {
    if input.is_empty() || input.len() > MAX_URL ||
        input.bytes().any(|c| c.is_ascii_control() || c == b'\\') {
        return Err(denied("invalid URL"));
    }
    let url = if let Some(base) = base { base.join(input) } else { Url::parse(input) }
        .map_err(|_| denied("invalid URL"))?;
    if !matches!(url.scheme(), "http"|"https") || !url.has_host() || !url.username().is_empty() || url.password().is_some() {
        return Err(denied("only HTTP(S) URLs without embedded credentials are allowed"));
    }
    let mut url = url;
    url.set_fragment(None);
    Ok(url)
}
fn origin_of(url: &Url) -> String { url.origin().ascii_serialization() }
fn token(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|c| c.is_ascii_alphanumeric() || b"!#$%&'*+.^_`|~-".contains(&c))
}
fn forbidden(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    matches!(name.as_str(), "accept-charset"|"accept-encoding"|"access-control-request-headers"|"access-control-request-method"|
        "connection"|"content-length"|"cookie"|"cookie2"|"date"|"expect"|"host"|"keep-alive"|"origin"|"referer"|
        "te"|"trailer"|"transfer-encoding"|"upgrade"|"via"|"set-cookie"|"set-cookie2") ||
        name.starts_with("proxy-") || name.starts_with("sec-")
}
fn validate_headers(headers: &[(String,String)], request: bool) -> Result<()> {
    if headers.len() > MAX_HEADERS || headers.iter().map(|(k,v)|k.len()+v.len()).sum::<usize>() > 64*1024 { return Err(denied("too many headers")); }
    for (name, value) in headers {
        if name.len() > 256 || !token(name) || value.len() > MAX_HEADER ||
            value.bytes().any(|c| c.is_ascii_control() && c != b'\t') ||
            request && forbidden(name) {
            return Err(denied("invalid or forbidden header"));
        }
    }
    Ok(())
}
fn simple_cors_headers(headers: &[(String,String)]) -> bool {
    headers.iter().all(|(k,v)| {
        if v.len() > 128 { return false; }
        match k.to_ascii_lowercase().as_str() {
            "accept" => !v.bytes().any(cors_unsafe_byte),
            "accept-language"|"content-language" => v.bytes().all(|c| c.is_ascii_alphanumeric() || b" *,-.;=".contains(&c)),
            "content-type" => !v.bytes().any(cors_unsafe_byte) &&
                matches!(v.split(';').next().unwrap_or("").trim().to_ascii_lowercase().as_str(),
                    "application/x-www-form-urlencoded"|"multipart/form-data"|"text/plain"),
            _ => false,
        }
    })
}
fn cors_unsafe_byte(c: u8) -> bool {
    (c.is_ascii_control() && c != b'\t') || b"\"():<>?@[\\]{}".contains(&c)
}
fn header_value<'a>(headers: &'a [(String,String)], name: &str) -> Option<&'a str> {
    headers.iter().find(|(k,_)| k.eq_ignore_ascii_case(name)).map(|(_,v)| v.as_str())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all="camelCase")]
struct RawRequest {
    sequence: u64,
    scope: String,
    url: String,
    method: String,
    headers: Vec<(String,String)>,
    body: Option<Vec<u8>>,
    credentials: String,
    mode: String,
    redirect: String,
    #[serde(default)]
    worker: Option<WorkerNetworkOrigin>,
}
/// Worker identity from the guest route. The trusted host still checks the tab origin and network policy.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WorkerNetworkOrigin { pub id:u32, pub url:String }
/// Transport input, obtained only after validating guest output.
/// For cross-origin requests add the trusted `origin` header and do
/// not attach cookie jar or other credentials. Treat `operation_id`
/// as scoped ledger identity, not a claim of server-side idempotency.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all="camelCase")]
pub struct NetworkRequest {
    pub sequence: u64,
    pub operation_id: String,
    pub url: String,
    pub method: String,
    pub headers: Vec<(String,String)>,
    pub body: Option<Vec<u8>>,
    pub credentials: String,
    pub mode: String,
    pub redirect: String,
    pub origin: String,
    pub cross_origin: bool,
    #[serde(skip_serializing_if="Option::is_none")]
    pub worker: Option<WorkerNetworkOrigin>,
}
#[derive(Debug, Clone, Serialize)]
pub struct NetworkCancellation { pub sequence: u64, pub operation_id: String }
#[derive(Debug, Default)]
pub struct NetworkBatch { pub requests: Vec<NetworkRequest>, pub cancellations: Vec<NetworkCancellation> }
#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all="lowercase")]
pub enum NetworkState { Queued, Leased }
#[derive(Debug, Deserialize)]
pub struct NetworkPending { pub sequence: u64, pub state: NetworkState }

/// A complete buffered HTTP response, after the trusted transport has
/// enforced time/size/DNS/redirect limits. Do not pass transport handles.
/// Headers are filtered before delivery; Set-Cookie remains host-only.
#[derive(Debug, Clone)]
pub struct NetworkResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String,String)>,
    pub body: Vec<u8>,
    pub url: String,
    pub redirected: bool,
}
#[derive(Debug, Clone, Copy)]
pub enum NetworkFailure { Denied, Transport, Interrupted, Timeout, InvalidResponse }
impl NetworkFailure {
    fn code(self) -> &'static str {
        match self { Self::Denied=>"denied", Self::Transport=>"transport-error", Self::Interrupted=>"interrupted",
            Self::Timeout=>"timeout", Self::InvalidResponse=>"invalid-response" }
    }
}

impl NetworkResponse {
    fn validate(mut self, policy: &NetworkPolicy, request: &NetworkRequest) -> Result<Value> {
        if !(200..=599).contains(&self.status) || self.status_text.len()>1024 ||
            self.status_text.bytes().any(|c| c.is_ascii_control()) || self.body.len()>MAX_RESPONSE {
            return Err(denied("invalid response or response exceeds limit"));
        }
        validate_headers(&self.headers, false)?;
        let initial = checked_url(&request.url, None)?;
        let actual = checked_url(&self.url, None)?;
        if origin_of(&initial) != origin_of(&actual) || !policy.permits_origin(&actual) {
            return Err(denied("response origin is not authorized"));
        }
        if request.redirect == "error" && (self.redirected || matches!(self.status,301|302|303|307|308)) ||
            request.redirect == "manual" && self.redirected ||
            !self.redirected && actual != initial {
            return Err(denied("unexpected redirect"));
        }
        if request.redirect=="manual" && matches!(self.status,301|302|303|307|308) {
            return Ok(json!({"opaqueRedirect":true}));
        }
        if request.cross_origin {
            let allow: Vec<_> = self.headers.iter().filter(|(k,_)| k.eq_ignore_ascii_case("access-control-allow-origin")).map(|(_,v)|v.as_str()).collect();
            if allow.len()!=1 || allow[0]!="*" && allow[0]!=request.origin.as_str() {
                return Err(denied("CORS response did not authorize document origin"));
            }
            let exposed: HashSet<_> = header_value(&self.headers, "access-control-expose-headers")
                .unwrap_or("").split(',').map(|s| s.trim().to_ascii_lowercase()).collect();
            self.headers.retain(|(k,_)| {
                let k = k.to_ascii_lowercase();
                exposed.contains("*") || exposed.contains(&k) || matches!(k.as_str(),
                    "cache-control"|"content-language"|"content-length"|"content-type"|"expires"|"last-modified"|"pragma")
            });
        }
        self.headers.retain(|(k,_)| !k.eq_ignore_ascii_case("set-cookie") && !k.eq_ignore_ascii_case("set-cookie2"));
        if matches!(self.status, 204|205|304) || request.method=="HEAD" { self.body.clear(); }
        Ok(json!({"status":self.status,"statusText":self.status_text,"headers":self.headers,
            "body":self.body,"url":actual.as_str(),"redirected":self.redirected,"type":if request.cross_origin{"cors"}else{"basic"}}))
    }
}

impl Engine {
    /// Set the document URL before running page scripts. The trusted
    /// NetworkPolicy (not this guest-visible location) controls egress.
    pub fn configure_network(&mut self, policy: &NetworkPolicy) -> Result<()> {
        self.eval(&format!("globalThis.__stasisNetworkConfigure({},{},{},{},{})", json!(policy.document_url()), json!(policy.scope), json!(policy.allow_worker_network), json!(policy.large_fingerprint()), policy.large_manifest()))?;
        Ok(())
    }
    /// Claim queued requests. A claimed request is not emitted again
    /// after restoring a snapshot. Before any external dispatch, persist
    /// this updated checkpoint AND durable operation ledger atomically.
    /// An interrupted lease is reconciled or failed explicitly by host.
    pub fn drain_network(&mut self, policy: &NetworkPolicy) -> Result<NetworkBatch> {
        self.check_network_context(policy)?;
        #[derive(Deserialize)]
        struct RawBatch { requests: Vec<Value>, cancellations: Vec<u64> }
        let raw: RawBatch = serde_json::from_value(self.eval("globalThis.__stasisNetworkDrain()")?)
            .map_err(|_| denied("malformed network queue"))?;
        if raw.requests.len()>MAX_PENDING || raw.cancellations.len()>MAX_PENDING { return Err(denied("network queue exceeds limit")); }
        let mut result = NetworkBatch::default();
        for v in raw.requests {
            let sequence = v.get("sequence").and_then(Value::as_u64).ok_or_else(||denied("malformed request identifier"))?;
            let validated = serde_json::from_value::<RawRequest>(v).map_err(|_|denied("malformed request"))
                .and_then(|raw|policy.authorize(raw));
            match validated {
                Ok(req) => result.requests.push(req),
                Err(_) => { self.finish_network(sequence, json!({"error":"denied"}))?; }
            }
        }
        for sequence in raw.cancellations {
            if sequence == 0 || sequence > 9_007_199_254_740_991 { return Err(denied("invalid cancellation identifier")); }
            result.cancellations.push(NetworkCancellation {sequence,operation_id:policy.operation_id(sequence)});
        }
        Ok(result)
    }
    /// Inspect queued/leased request IDs without claiming anything.
    /// Restoring a leased request does not mean a socket survived.
    pub fn pending_network(&mut self) -> Result<Vec<NetworkPending>> {
        serde_json::from_value(self.eval("globalThis.__stasisNetworkPending()")?)
            .map_err(|_| denied("malformed pending network records"))
    }
    /// Deliver buffered transport completion. Promise jobs run through
    /// Engine::eval. Duplicate, stale and aborted completions return false.
    /// Use the same trusted policy and operation scope as on dispatch.
    pub fn complete_network(&mut self, policy: &NetworkPolicy, sequence: u64,
        completion: std::result::Result<NetworkResponse, NetworkFailure>) -> Result<bool> {
        self.check_network_context(policy)?;
        if sequence==0 || sequence>9_007_199_254_740_991 { return Err(denied("invalid completion identifier")); }
        let value=self.eval(&format!("globalThis.__stasisNetworkLeased({sequence})"))?;
        if value.is_null() { return Ok(false); }
        let request=serde_json::from_value::<RawRequest>(value).map_err(|_|denied("malformed leased request"))
            .and_then(|raw|policy.authorize(raw));
        let value=match (request, completion) {
            (Ok(req), Ok(response)) => if policy.large_resources.contains_key(&req.url){json!({"error":"invalid-response"})}else{response.validate(policy,&req).unwrap_or_else(|_|json!({"error":"invalid-response"}))},
            (Ok(_), Err(failure)) => json!({"error":failure.code()}),
            (Err(_), _) => json!({"error":"denied"}),
        };
        self.finish_network(sequence,value)
    }
    /// Dedicated raw byte transfer for an explicitly admitted immutable
    /// static resource. Scope-bound single completion, no ambient egress.
    pub fn complete_large_binary_network(&mut self,policy:&NetworkPolicy,sequence:u64,mut response:NetworkResponse)->Result<bool>{
        self.check_network_context(policy)?;
        if sequence==0||sequence>9_007_199_254_740_991{return Err(denied("invalid completion identifier"));}
        let raw=self.eval(&format!("globalThis.__stasisNetworkLeased({sequence})"))?;
        if raw.is_null(){return Ok(false);}
        let request=serde_json::from_value::<RawRequest>(raw).map_err(|_|denied("malformed leased request")).and_then(|r|policy.authorize(r));
        let req=match request{Ok(r)=>r,Err(_)=>return self.finish_network(sequence,json!({"error":"denied"}))};
        let Some((length,digest))=policy.large_resources.get(&req.url) else{return self.finish_network(sequence,json!({"error":"invalid-response"}));};
        if req.worker.is_some()||req.method!="GET"||req.credentials!="omit"||response.status!=200||response.redirected||
            response.url!=req.url||response.body.len()!=*length||sha256_hex(&response.body)!=*digest||
            self.eval(&format!("globalThis.__stasisNetworkLargeAvailable({sequence},{})",json!(req.url)))?.as_bool()!=Some(true){
            return self.finish_network(sequence,json!({"error":"invalid-response"}));
        }
        let body=std::mem::take(&mut response.body);
        let mut metadata=match response.validate(policy,&req){Ok(v)=>v,Err(_)=>return self.finish_network(sequence,json!({"error":"invalid-response"}))};
        let map=metadata.as_object_mut().ok_or_else(||denied("invalid raw response metadata"))?;
        map.remove("body");map.insert("sequence".into(),json!(sequence));
        map.insert("digest".into(),json!(digest));map.insert("fingerprint".into(),json!(policy.large_fingerprint()));
        self.complete_raw_network_body(&metadata,&body)
    }
    fn check_network_context(&mut self, policy: &NetworkPolicy) -> Result<()> {
        let context=self.eval("globalThis.__stasisNetworkContext()")?;
        if context.get("document").and_then(Value::as_str)!=Some(policy.document_url()) ||
            context.get("scope").and_then(Value::as_str)!=Some(policy.scope.as_str()) ||
            context.get("largeFingerprint")!=Some(&json!(policy.large_fingerprint())) {
            return Err(denied("network policy scope/document does not match restored tab"));
        }
        Ok(())
    }
    fn finish_network(&mut self, sequence: u64, value: Value) -> Result<bool> {
        Ok(self.eval(&format!("globalThis.__stasisNetworkComplete({sequence},{value})"))?.as_bool().unwrap_or(false))
    }
}
