//! Explicit host-authorized external iframe captures. This is a data-only
//! policy boundary: neither this helper nor the frame runs an HTTP client.
use crate::engine::HostFn;
use serde_json::{json, Map, Value};
use std::{collections::HashSet, sync::Arc};
use url::Url;

const CAPTURE_LIMIT: usize = 512 * 1024;
pub type SharedFrameResolver = Arc<dyn Fn(&str) -> Option<Value> + Send + Sync>;

fn checked_url(value: &str, fragments: bool) -> Result<Url, String> {
    if value.is_empty()
        || value.len() > 8192
        || value.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return Err("invalid frame URL".into());
    }
    let u = Url::parse(value).map_err(|_| "invalid frame URL")?;
    if u.scheme() != "https"
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || (!fragments && u.fragment().is_some())
    {
        return Err("only approved HTTPS frame URLs without credentials or fragments".into());
    }
    Ok(u)
}

fn resources(value: Option<&Value>) -> Result<Map<String, Value>, String> {
    let mut result = Map::new();
    if let Some(value) = value {
        let entries = value.as_object().ok_or("invalid frame resources")?;
        if entries.len() > 128 {
            return Err("frame resource count exceeded".into());
        }
        for (key, source) in entries {
            let normalized = checked_url(key, false)?.to_string();
            if !source.is_string() || result.insert(normalized, source.clone()).is_some() {
                return Err("invalid or duplicate captured frame resource".into());
            }
        }
    }
    Ok(result)
}

fn validate_capture(u: &Url, value: Value) -> Result<Value, String> {
    let url = value.get("url").and_then(Value::as_str).ok_or("frame response URL required")?;
    let html = value.get("html").and_then(Value::as_str).ok_or("frame response HTML required")?;
    let headers = value.get("headers").and_then(Value::as_array).ok_or("frame response headers required")?;
    if checked_url(url, false)? != *u || value.get("status").and_then(Value::as_u64) != Some(200) || headers.len() > 128 {
        return Err("invalid or redirected frame capture".into());
    }
    let mut mime: Option<String> = None;
    let mut header_bytes = 0usize;
    for pair in headers {
        let pair = pair.as_array().filter(|p| p.len() == 2).ok_or("invalid frame response header")?;
        let k = pair[0].as_str().ok_or("invalid frame response header")?;
        let v = pair[1].as_str().ok_or("invalid frame response header")?;
        if k.is_empty() || !k.bytes().all(|b|b.is_ascii_alphanumeric()||b"!#$%&'*+.^_`|~-".contains(&b)) || v.chars().any(char::is_control) {
            return Err("invalid frame response headers".into());
        }
        header_bytes = header_bytes.saturating_add(k.len()).saturating_add(v.len());
        if header_bytes > 65536 {
            return Err("frame headers exceed limit".into());
        }
        match k.to_ascii_lowercase().as_str() {
            "content-type" => {
                if mime.is_some() {
                    return Err("duplicate frame content type".into());
                }
                mime = Some(v.split(';').next().unwrap_or("").trim().to_ascii_lowercase());
            }
            "x-frame-options" | "content-security-policy" | "content-disposition" => {
                return Err("frame embedding response policy unsupported".into());
            }
            _ => {}
        }
    }
    if mime.as_deref() != Some("text/html") {
        return Err("frame capture must be HTML".into());
    }
    let capture = json!({
        "url":u.as_str(),"origin":u.origin().ascii_serialization(),"html":html,
        "allowScripts":value.get("allowScripts").and_then(Value::as_bool)==Some(true),
        "resources":resources(value.get("resources"))?,"stylesheets":resources(value.get("stylesheets"))?,
    });
    if serde_json::to_vec(&capture).map_err(|_| "invalid frame capture")?.len() > CAPTURE_LIMIT {
        return Err("frame capture exceeds 512 KiB".into());
    }
    Ok(capture)
}

/// The callback receives only a canonical URL from the explicit allowlist.
/// Return the exact captured HTTP 200 HTML response including actual headers
/// and host-approved script/stylesheet bytes; no redirects or implicit
/// fetching are performed. Captures must be public and anonymous.
pub fn frame_resolver_host_entry(
    allowed_document_urls: &[String],
    resolver: SharedFrameResolver,
) -> Result<(String, HostFn), String> {
    if allowed_document_urls.len() > 128 {
        return Err("frame document URL allowlist capacity exceeded".into());
    }
    let allowed: HashSet<String> = allowed_document_urls
        .iter()
        .map(|s| checked_url(s, false).map(|u| u.to_string()))
        .collect::<Result<_, _>>()?;
    let entry: HostFn = Arc::new(move |args: &[Value]| {
        if args.len() != 1 {
            return Err("invalid frame resolver arguments".into());
        }
        let mut u = checked_url(args[0].as_str().ok_or("frame document URL required")?, true)?;
        u.set_fragment(None);
        if !allowed.contains(u.as_str()) {
            return Ok(Value::Null);
        }
        match resolver(u.as_str()) {
            Some(value) => validate_capture(&u, value),
            None => Ok(Value::Null),
        }
    });
    Ok(("__stasisResolveFrameDocument".into(), entry))
}
