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

fn canonical_base64_size(text:&str)->Option<usize>{
    let bytes=text.as_bytes();
    if bytes.len()%4!=0{return None;}
    let n=bytes.len();
    if n==0{return Some(0);}
    fn sextet(b:u8)->Option<u8>{
        match b { b'A'..=b'Z'=>Some(b-b'A'), b'a'..=b'z'=>Some(b-b'a'+26),
            b'0'..=b'9'=>Some(b-b'0'+52), b'+'=>Some(62), b'/'=>Some(63), _=>None }
    }
    let pad=if bytes[n-1]==b'=' {if bytes[n-2]==b'=' {2}else{1}}else{0};
    if bytes[..n-pad].iter().any(|b|sextet(*b).is_none()){return None;}
    if pad==2 && sextet(bytes[n-3])?&15!=0 || pad==1 && sextet(bytes[n-2])?&3!=0{return None;}
    Some(n/4*3-pad)
}
fn response_resources(value:&Value,document_url:&Url)->Result<Map<String,Value>,String>{
    let entries=value.as_object().ok_or("invalid captured frame data responses")?;
    if entries.len()>64{return Err("captured frame data response count exceeded".into());}
    let mut result=Map::new();
    for (key,response) in entries {
        let address=checked_url(key,false)?;
        let canonical=address.as_str();
        let response_url=response.get("url").and_then(Value::as_str).ok_or("missing captured frame data URL")?;
        let body=response.get("bodyBase64").and_then(Value::as_str).ok_or("missing captured frame data body")?;
        let headers=response.get("headers").and_then(Value::as_array).ok_or("missing captured frame data headers")?;
        if result.contains_key(canonical)||checked_url(response_url,false)?!=address||
            response.get("status").and_then(Value::as_u64)!=Some(200)||headers.len()>64||
            body.len()>((1024*1024+2)/3)*4||canonical_base64_size(body).filter(|n|*n<=1024*1024).is_none(){
            return Err("invalid, oversized or redirected captured frame data response".into());
        }
        let mut allow_origin=None;
        let mut clean=Vec::new();
        let mut header_bytes=0usize;
        for pair in headers{
            let pair=pair.as_array().filter(|p|p.len()==2).ok_or("invalid captured frame data headers")?;
            let name=pair[0].as_str().ok_or("invalid captured frame data header name")?;
            let val=pair[1].as_str().ok_or("invalid captured frame data header value")?;
            if name.is_empty()||!name.bytes().all(|b|b.is_ascii_alphanumeric()||b"!#$%&'*+.^_`|~-".contains(&b))||val.chars().any(char::is_control){
                return Err("invalid captured frame data response header".into());
            }
            header_bytes=header_bytes.saturating_add(name.len()).saturating_add(val.len());
            if header_bytes>65536{return Err("captured frame data response headers exceed limit".into());}
            let key=name.to_ascii_lowercase();
            if key=="access-control-allow-origin" {
                if allow_origin.is_some(){return Err("duplicate captured frame data CORS origin".into());}
                allow_origin=Some(val.trim());
            }
            let lower=val.to_ascii_lowercase();
            if key=="vary"&&(lower.contains("cookie")||lower.contains("authorization"))||
                key=="cache-control"&&lower.split(|c:char|!c.is_ascii_alphanumeric()&&c!='_').any(|s|s=="private"){
                return Err("captured frame data must be public and credential-independent".into());
            }
            if !["set-cookie","set-cookie2","content-encoding","transfer-encoding","content-length"].contains(&key.as_str()){
                clean.push(json!([key,val]));
            }
        }
        if address.origin()!=document_url.origin()&&allow_origin!=Some("*")&&allow_origin!=Some(document_url.origin().ascii_serialization().as_str()){
            return Err("captured frame data CORS origin not authorized".into());
        }
        result.insert(canonical.into(),json!({"url":canonical,"status":200,"headers":clean,"allowOrigin":allow_origin,"bodyBase64":body}));
    }
    if serde_json::to_vec(&result).map_err(|_|"invalid captured frame data response")?.len()>8*1024*1024{
        return Err("captured frame data response capacity exceeded".into());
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
    let mut capture = json!({
        "url":u.as_str(),"origin":u.origin().ascii_serialization(),"html":html,
        "allowScripts":value.get("allowScripts").and_then(Value::as_bool)==Some(true),
        "resources":resources(value.get("resources"))?,"stylesheets":resources(value.get("stylesheets"))?,
    });
    if serde_json::to_vec(&capture).map_err(|_| "invalid frame capture")?.len() > CAPTURE_LIMIT {
        return Err("frame capture exceeds 512 KiB".into());
    }
    if let Some(value)=value.get("workerResources") {
        let workers=resources(Some(value))?;
        if workers.len()>32 || workers.values().any(|v|v.as_str().unwrap_or("").len()>8*1024*1024) ||
            serde_json::to_vec(&workers).map_err(|_|"invalid frame worker capture")?.len()>16*1024*1024 {
            return Err("captured frame worker resources exceed capacity".into());
        }
        capture["workerResources"]=Value::Object(workers);
    }
    if let Some(value)=value.get("responseResources"){
        capture["responseResources"]=Value::Object(response_resources(value,u)?);
    }
    let extra=json!({"workers":capture.get("workerResources").cloned().unwrap_or_else(||json!({})),
        "data":capture.get("responseResources").cloned().unwrap_or_else(||json!({}))});
    if serde_json::to_vec(&extra).map_err(|_|"invalid combined frame resources")?.len()>16*1024*1024{
        return Err("combined frame worker and data capture exceeds 16 MiB".into());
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

/// Opt-in module sources for generated sandboxed srcdoc documents of one
/// exact HTTPS embedding page. A requested same-origin sandbox is still
/// an opaque isolated realm, and no DOM alias or ambient I/O is granted.
pub fn inline_frame_capture_host_entry(parent_document_url:&str,capture:Value)->Result<(String,HostFn),String>{
    let parent=checked_url(parent_document_url,false)?.to_string();
    if !capture.is_object(){return Err("invalid inline frame capture".into());}
    let modules=resources(capture.get("resources"))?;
    let styles=resources(capture.get("stylesheets"))?;
    if modules.len()>32 || modules.values().any(|v|v.as_str().unwrap_or("").len()>8*1024*1024) ||
        serde_json::to_vec(&modules).map_err(|_|"invalid inline module capture")?.len()>8*1024*1024{
        return Err("inline frame module capture exceeds capacity".into());
    }
    if serde_json::to_vec(&styles).map_err(|_|"invalid inline stylesheet capture")?.len()>CAPTURE_LIMIT{
        return Err("inline frame stylesheet capture exceeds capacity".into());
    }
    let result=json!({"parentUrl":parent,"allowScripts":capture.get("allowScripts").and_then(Value::as_bool)==Some(true),
        "allowSameOriginAsIsolated":capture.get("allowSameOriginAsIsolated").and_then(Value::as_bool)==Some(true),
        "allowParentRootClass":capture.get("allowSameOriginAsIsolated").and_then(Value::as_bool)==Some(true)&&capture.get("allowParentRootClass").and_then(Value::as_bool)==Some(true),
        "resources":modules,"stylesheets":styles});
    let entry:HostFn=Arc::new(move |args:&[Value]|{
        if args.len()!=1{return Err("invalid inline frame resolver arguments".into());}
        let mut u=checked_url(args[0].as_str().ok_or("inline frame parent URL required")?,true)?;
        u.set_fragment(None);
        Ok(if u.as_str()==parent {result.clone()}else{Value::Null})
    });
    Ok(("__stasisResolveInlineFrameResources".into(),entry))
}

#[cfg(test)]
mod inline_tests {
    use super::*;
    #[test]
    fn inline_module_capture_is_exact_parent_and_bounded() {
        let (_,entry)=inline_frame_capture_host_entry("https://parent.example/app",json!({
            "allowScripts":true,"allowSameOriginAsIsolated":true,
            "resources":{"https://cdn.example/entry.js":"export const x=1"}
        })).unwrap();
        assert!(entry(&[json!("https://other.example/app")]).unwrap().is_null());
        let accepted=entry(&[json!("https://parent.example/app#preview")]).unwrap();
        assert_eq!(accepted["parentUrl"],"https://parent.example/app");
        assert_eq!(accepted["resources"]["https://cdn.example/entry.js"],"export const x=1");
        assert!(inline_frame_capture_host_entry("https://parent.example/app",json!({
            "resources":{"https://user:pass@cdn.example/entry.js":"x"}
        })).is_err());
    }
}
