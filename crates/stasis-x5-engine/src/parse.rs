//! Host-side HTML parse and one-shot tree transfer into the guest DOM.
//!
//! The native Stasis parser runs on the host, the resulting tree is
//! serialized once, and the guest JS DOM builds its own nodes from it.
//! The guest stays authoritative for mutation, listeners, and snapshots,
//! so the snapshot format and dirty-page diff are unchanged.

use crate::native::css::{compute_document_styles_scoped, initial_value, ComputedStyleMap, CORE_PROPERTIES};
use crate::native::dom::{Document, Namespace, NodeId, NodeKind, QuirksMode};
use crate::native::html::parse_document;
use crate::native::layout::{layout_document, ColumnRule, Geometry, LayoutTree, Viewport};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize)]
pub struct TransferNode {
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub namespace: Option<&'static str>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub attributes: Vec<(String, String)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub computed: Option<BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<TransferNode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub template: Option<Box<TransferNode>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shadow: Option<Box<TransferNode>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shadow_mode: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub column_rules: Vec<ColumnRule>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub geometry: Option<Geometry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TransferTree {
    pub quirks: &'static str,
    pub node_count: usize,
    pub children: Vec<TransferNode>,
    /// External stylesheet hrefs the host resolver supplied, in order.
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub stylesheets: Vec<String>,
    pub viewport: Viewport,
    pub document_height: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct TransferOptions {
    pub with_styles: bool,
    pub viewport: Viewport,
    pub layout: bool,
}

impl Default for TransferOptions {
    fn default() -> Self {
        Self { with_styles: true, viewport: Viewport::default(), layout: true }
    }
}

fn namespace_name(ns: Namespace) -> Option<&'static str> {
    ns.uri()
}


fn convert(
    doc: &Document,
    id: NodeId,
    styles: Option<&ComputedStyleMap>,
    layout: Option<&LayoutTree>,
    count: &mut usize,
) -> Option<TransferNode> {
    *count += 1;
    let node = doc.get(id)?;
    let children: Vec<TransferNode> = doc
        .children(id).into_iter()
        .filter_map(|child| convert(doc, child, styles, layout, count))
        .collect();
    let base = TransferNode {
        kind: "element",
        name: None,
        namespace: None,
        attributes: Vec::new(),
        text: None,
        computed: None,
        children,
        template: None,
        shadow: None,
        shadow_mode: None,
        column_rules: layout
            .and_then(|tree| tree.column_rules.get(&id).cloned())
            .unwrap_or_default(),
        geometry: layout.and_then(|tree| tree.get(id).copied()),
    };
    Some(match &node.kind {
        NodeKind::Document => TransferNode { kind: "document", ..base },
        NodeKind::DocumentFragment => TransferNode { kind: "fragment", ..base },
        NodeKind::Text(text) => TransferNode {
            kind: "text",
            text: Some(text.clone()),
            children: Vec::new(),
            ..base
        },
        NodeKind::Comment(text) => TransferNode {
            kind: "comment",
            text: Some(text.clone()),
            children: Vec::new(),
            ..base
        },
        NodeKind::Doctype(doctype) => TransferNode {
            kind: "doctype",
            name: doctype.name.clone(),
            children: Vec::new(),
            ..base
        },
        NodeKind::Element(data) => {
            // Transfer only computed values that differ from the
            // property initial value; the guest fills initials back in
            // getComputedStyle. Keeps transfer and snapshot diff small.
            let tag = doc.resolve(data.name).to_string();
            let computed = styles.and_then(|map| map.get(&id)).map(|style| {
                CORE_PROPERTIES
                    .iter()
                    .filter_map(|prop| {
                        style.get(*prop).and_then(|value| {
                            if initial_value(prop, &tag).as_deref() == Some(value.as_str()) {
                                None
                            } else {
                                Some((prop.to_string(), value.clone()))
                            }
                        })
                    })
                    .collect::<BTreeMap<_, _>>()
            });
            let template = data
                .template_contents
                .and_then(|contents| convert(doc, contents, styles, layout, count))
                .map(Box::new);
            let shadow = data
                .shadow_contents
                .and_then(|contents| convert(doc, contents, styles, layout, count))
                .map(Box::new);
            let shadow_mode = data.shadow_mode.clone();
            TransferNode {
                kind: "element",
                name: Some(doc.resolve(data.name).to_string()),
                namespace: namespace_name(data.namespace),
                attributes: data
                    .attributes
                    .iter()
                    .map(|attr| (doc.resolve(attr.name).to_string(), attr.value.clone()))
                    .collect(),
                computed,
                template,
                shadow,
                shadow_mode,
                ..base
            }
        }
    })
}

/// Host callback that supplies external stylesheet text by href.
/// The core never fetches: the host shell owns network, cache, and
/// policy (allowlist, size caps, credentials). Returning None skips
/// the sheet, exactly like a failed load.
pub type StylesheetResolver<'a> = dyn FnMut(&str) -> Option<String> + 'a;

fn media_applies(media: Option<&str>) -> bool {
    match media {
        None => true,
        Some(media) => media.split(',').any(|q| {
            let q = q.trim().to_ascii_lowercase();
            q.is_empty() || q == "all" || q == "screen"
                || q.starts_with("screen ") || q.starts_with("all ")
        }),
    }
}

/// Expand leading @import rules through the resolver, depth and cycle
/// bounded. Imports after other rules are left for the CSS parser,
/// which drops them, matching cascade rules.
fn expand_imports(
    css: &str,
    resolver: &mut StylesheetResolver,
    depth: usize,
    seen: &mut Vec<String>,
    loaded: &mut Vec<String>,
) -> String {
    if depth > 8 {
        return css.to_string();
    }
    let mut out = String::new();
    let mut rest = css;
    loop {
        let trimmed = rest.trim_start();
        let Some(after) = trimmed.strip_prefix("@import") else { break };
        let Some(semi) = after.find(';') else { break };
        let prelude = after[..semi].trim();
        let href = prelude
            .strip_prefix("url(")
            .and_then(|v| v.strip_suffix(')'))
            .map(|v| v.trim().trim_matches(['"', '\'']).to_string())
            .or_else(|| {
                let quote = prelude.chars().next()?;
                if quote != '"' && quote != '\'' { return None; }
                prelude[1..].find(quote).map(|end| prelude[1..1 + end].to_string())
            });
        rest = &after[semi + 1..];
        if let Some(href) = href {
            if !seen.contains(&href) {
                if let Some(text) = resolver(&href) {
                    seen.push(href.clone());
                    loaded.push(href);
                    out.push_str(&expand_imports(&text, resolver, depth + 1, seen, loaded));
                    out.push('\n');
                }
            }
        }
    }
    out.push_str(rest);
    out
}

/// Parse HTML on the host and serialize the tree for one-shot transfer.
/// Scripting is enabled for tree construction; scripts are not executed
/// here. The guest executes them after transfer if the caller asks.
pub fn parse_html_transfer(html: &str, with_styles: bool) -> TransferTree {
    parse_html_transfer_with(html, with_styles, None)
}

/// Like parse_html_transfer, with external stylesheets supplied by a
/// host resolver: link rel=stylesheet in document order interleaved
/// with style elements, plus @import expansion. No resolver means no
/// external sheets, never implicit network access.
pub fn parse_html_transfer_with(
    html: &str,
    with_styles: bool,
    resolver: Option<&mut StylesheetResolver>,
) -> TransferTree {
    parse_html_transfer_options(
        html,
        TransferOptions { with_styles, ..Default::default() },
        resolver,
    )
}

/// Full form: viewport size for layout and percentage/vw/vh resolution,
/// layout on or off. Geometry is computed natively on the host and
/// transferred with the tree; the guest exposes it through
/// getBoundingClientRect, offset*, client*, and scroll*.
pub fn parse_html_transfer_options(
    html: &str,
    options: TransferOptions,
    resolver: Option<&mut StylesheetResolver>,
) -> TransferTree {
    let doc = parse_document(html);
    let mut loaded: Vec<String> = Vec::new();
    let styles = if options.with_styles || options.layout {
        let sheets = resolver.map(|resolver| {
            let mut sheets: Vec<(Option<NodeId>, String)> = Vec::new();
            for id in doc.descendants(doc.root()) {
                match doc.tag_name(id) {
                    Some("style") => {
                        let css = doc.text_content(id);
                        sheets.push((doc.shadow_host(id),
                            expand_imports(&css, resolver, 0, &mut Vec::new(), &mut loaded)));
                    }
                    Some("link") => {
                        let rel = doc.attribute(id, "rel").unwrap_or("");
                        if !rel.split_whitespace().any(|t| t.eq_ignore_ascii_case("stylesheet"))
                            || rel.split_whitespace().any(|t| t.eq_ignore_ascii_case("alternate"))
                            || !media_applies(doc.attribute(id, "media"))
                        {
                            continue;
                        }
                        if let Some(href) = doc.attribute(id, "href") {
                            if let Some(css) = resolver(href) {
                                loaded.push(href.to_string());
                                sheets.push((doc.shadow_host(id),
                                    expand_imports(&css, resolver, 0, &mut vec![href.to_string()], &mut loaded)));
                            }
                        }
                    }
                    _ => {}
                }
            }
            sheets
        });
        Some(match sheets {
            Some(sheets) => compute_document_styles_scoped(&doc, sheets),
            None => {
                let scoped = doc.descendants(doc.root()).into_iter()
                    .filter(|id| doc.tag_name(*id) == Some("style"))
                    .map(|id| (doc.shadow_host(id), doc.text_content(id)))
                    .collect();
                compute_document_styles_scoped(&doc, scoped)
            }
        })
    } else {
        None
    };
    let layout = if options.layout {
        styles.as_ref().map(|styles| layout_document(&doc, styles, options.viewport))
    } else {
        None
    };
    let document_height = layout.as_ref().map(|tree| tree.document_height).unwrap_or(0.0);
    let transfer_styles = if options.with_styles { styles.as_ref() } else { None };
    let mut count = 0usize;
    let children: Vec<TransferNode> = doc
        .children(doc.root())
        .into_iter()
        .filter_map(|child| convert(&doc, child, transfer_styles, layout.as_ref(), &mut count))
        .collect();
    TransferTree {
        quirks: match doc.quirks_mode() {
            QuirksMode::NoQuirks => "no-quirks",
            QuirksMode::Quirks => "quirks",
            QuirksMode::LimitedQuirks => "limited-quirks",
        },
        node_count: count,
        children,
        stylesheets: loaded,
        viewport: options.viewport,
        document_height,
    }
}

/// Guest bootstrap code that loads a transfer tree into the guest DOM.
/// Returns a JS expression evaluating to the number of top-level nodes.
pub fn load_transfer_js(tree: &TransferTree) -> String {
    let payload = serde_json::to_string(tree).expect("transfer tree serializes");
    format!("globalThis.__stasisLoadTransfer({payload})")
}

/// Convenience for hosts driving an Engine: parse, transfer, report.
pub fn transfer_stats(tree: &TransferTree) -> Value {
    json!({
        "quirks": tree.quirks,
        "nodeCount": tree.node_count,
        "transferBytes": serde_json::to_string(tree).map(|s| s.len()).unwrap_or(0),
        "stylesheets": tree.stylesheets,
        "viewport": {"width": tree.viewport.width, "height": tree.viewport.height},
        "documentHeight": tree.document_height,
    })
}

/// One script collected from a transfer tree, in execution order.
#[derive(Debug, Clone, Serialize)]
pub struct ScriptEntry {
    /// Document-order index among script elements.
    pub index: usize,
    /// classic | defer | module | async | skipped
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub src: Option<String>,
    /// Source to execute; None when skipped (non-JS type, or external
    /// script with no host resolver supplying it).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
}

/// Host callback supplying external script text by src. Like stylesheets,
/// the core never fetches; the host shell owns network and policy.
pub type ScriptResolver<'a> = dyn FnMut(&str) -> Option<String> + 'a;

fn collect_script_nodes<'a>(nodes: &'a [TransferNode], out: &mut Vec<&'a TransferNode>) {
    for node in nodes {
        if node.kind == "element" && node.name.as_deref() == Some("script") {
            out.push(node);
        }
        // Template contents are inert: scripts inside do not execute.
        if node.name.as_deref() != Some("template") {
            collect_script_nodes(&node.children, out);
        }
    }
}

/// Collect scripts in deterministic execution order: classic scripts in
/// document order first, then defer and module scripts in document
/// order, then async scripts in document order. A real browser may run
/// an async script earlier if it arrives first; Stasis chooses a
/// reproducible order and documents it. Non-JavaScript types
/// (application/json, importmap, text/plain, ...) are reported skipped.
pub fn collect_scripts(
    tree: &TransferTree,
    resolver: Option<&mut ScriptResolver>,
) -> Vec<ScriptEntry> {
    let mut nodes = Vec::new();
    collect_script_nodes(&tree.children, &mut nodes);
    let mut resolver = resolver;
    let mut classic = Vec::new();
    let mut deferred = Vec::new();
    let mut asynchronous = Vec::new();
    for (index, node) in nodes.into_iter().enumerate() {
        let attr = |name: &str| {
            node.attributes
                .iter()
                .find(|(n, _)| n == name)
                .map(|(_, v)| v.clone())
        };
        let has = |name: &str| node.attributes.iter().any(|(n, _)| n == name);
        let script_type = attr("type").unwrap_or_default().trim().to_ascii_lowercase();
        let is_module = script_type == "module";
        let is_js = script_type.is_empty()
            || matches!(
                script_type.as_str(),
                "text/javascript" | "application/javascript" | "text/ecmascript"
                    | "application/ecmascript" | "module"
            );
        let src = attr("src").filter(|s| !s.trim().is_empty());
        if !is_module && is_js && has("nomodule") {
            classic.push(ScriptEntry {
                index, kind: "skipped", src, code: None,
                reason: Some("nomodule-in-module-capable-runtime"),
            });
            continue;
        }
        if !is_js {
            classic.push(ScriptEntry {
                index, kind: "skipped", src, code: None,
                reason: Some("non-javascript-type"),
            });
            continue;
        }
        let code = match &src {
            Some(src) => match resolver.as_deref_mut().and_then(|resolve| resolve(src)) {
                Some(code) => Some(code),
                // A module may be supplied lazily by the durable guest source
                // registry or explicitly registered module-resolver host entry.
                None if is_module => None,
                None => {
                    classic.push(ScriptEntry {
                        index, kind: "skipped", src: Some(src.clone()), code: None,
                        reason: Some("no-resolver-supplied-source"),
                    });
                    continue;
                }
            },
            None => Some(node.children.iter().filter_map(|c| c.text.clone()).collect()),
        };
        let entry = ScriptEntry {
            index,
            kind: if is_module {
                "module"
            } else if has("async") {
                "async"
            } else if has("defer") {
                "defer"
            } else {
                "classic"
            },
            src,
            code,
            reason: None,
        };
        match entry.kind {
            "defer" | "module" => deferred.push(entry),
            "async" => asynchronous.push(entry),
            _ => classic.push(entry),
        }
    }
    classic.extend(deferred);
    classic.extend(asynchronous);
    classic
}

/// Guest code executing collected scripts with per-script error
/// isolation. Returns a JS expression evaluating to the results array,
/// also stored on globalThis.__stasisScriptResults. Each script runs in
/// global scope with document.currentScript set, like a parser-inserted
/// script, except the full DOM is already present because transfer
/// happens after parsing.
pub fn run_scripts_js(tree: &TransferTree, resolver: Option<&mut ScriptResolver>) -> String {
    let entries = collect_scripts(tree, resolver);
    let payload = serde_json::to_string(&entries).expect("script entries serialize");
    format!("globalThis.__stasisRunScripts({payload})")
}

/// Integrated load: transfer the tree, then execute its scripts in
/// order. This is the one-call host entry for a parsed page.
pub fn load_and_run_js(tree: &TransferTree, resolver: Option<&mut ScriptResolver>) -> String {
    format!("{}; {}", load_transfer_js(tree), run_scripts_js(tree, resolver))
}

/// URL-aware entry point for a real document. The host supplies the actual
/// document URL after navigation, so inline module metadata, import-map
/// targets, and relative specifiers resolve against the right resource.
pub fn run_scripts_js_with_url(
    tree: &TransferTree,
    resolver: Option<&mut ScriptResolver>,
    document_url: &str,
) -> String {
    let entries = collect_scripts(tree, resolver);
    let payload = serde_json::to_string(&entries).expect("script entries serialize");
    let url = serde_json::to_string(document_url).expect("URL serializes");
    format!("globalThis.__stasisRunScripts({payload}, {url})")
}

pub fn load_and_run_js_with_url(
    tree: &TransferTree,
    resolver: Option<&mut ScriptResolver>,
    document_url: &str,
) -> String {
    format!("{}; {}", load_transfer_js(tree), run_scripts_js_with_url(tree, resolver, document_url))
}

/// Explicitly registered host resolver for module sources. It receives a
/// normalized absolute URL and may return JavaScript text or refuse. It
/// does not fetch by default. Register the same entry name/table when
/// restoring a snapshot; the guest caches successfully loaded sources.
pub type SharedModuleResolver = std::sync::Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

pub fn module_resolver_host_entry(resolver: SharedModuleResolver) -> (String, crate::engine::HostFn) {
    let entry: crate::engine::HostFn = std::sync::Arc::new(move |args: &[Value]| {
        let url = args.first().and_then(Value::as_str).ok_or("module URL required")?;
        // The resolver is an explicit host policy boundary. Reject malformed
        // inputs even if guest JS calls the host entry outside normal imports.
        // The host callback still owns DNS/egress/origin authorization.
        let authority = url.strip_prefix("https://")
            .or_else(|| url.strip_prefix("http://"))
            .and_then(|rest| rest.split(['/', '?', '#']).next())
            .filter(|a| !a.is_empty() && !a.contains('@'));
        if url.len() > 8192 || authority.is_none() || url.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\') {
            return Err("invalid or unsupported external module URL".to_string());
        }
        match resolver(url) {
            Some(source) if source.len() <= 8 * 1024 * 1024 => Ok(Value::String(source)),
            Some(_) => Err("module source exceeds 8 MiB".into()),
            None => Ok(Value::Null),
        }
    });
    ("__stasisResolveModuleSource".to_string(), entry)
}

/// Guest code applying a transfer tree's geometry onto existing guest
/// nodes after mutation, preserving identity/listeners/state.
pub fn apply_geometry_js(tree: &TransferTree) -> String {
    let payload = serde_json::to_string(tree).expect("transfer tree serializes");
    format!("globalThis.__stasisApplyGeometry({payload})")
}

/// Host-driven relayout code for a serialized guest document: parse
/// and lay out on the host, return guest code that applies the fresh
/// geometry in place. Pair with __stasisSerializeForRelayout in guest.
pub fn relayout_js(
    html: &str,
    options: TransferOptions,
    resolver: Option<&mut StylesheetResolver>,
) -> String {
    let tree = parse_html_transfer_options(html, options, resolver);
    apply_geometry_js(&tree)
}

/// Host callback supplying external stylesheet text for guest-driven
/// relayout. Send + Sync because it lives in the host table.
pub type SharedStylesheetResolver =
    std::sync::Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

/// Host-table entry enabling guest-initiated __stasisRelayout(): the
/// guest sends its serialized document (shadow trees included as
/// declarative templates), the host re-parses and lays out natively
/// and returns the transfer tree as JSON. Register it in the host
/// table before creating/forking the engine; the name is part of the
/// host table hash like every host function.
///
/// External stylesheets resolve, in order: a guest-supplied map
/// (__stasisRelayout({stylesheets: {href: css}})) passed as the third
/// argument, then the host resolver from
/// relayout_host_entry_with_resolver when registered.
pub fn relayout_host_entry(options: TransferOptions) -> (String, crate::engine::HostFn) {
    relayout_host_entry_with_resolver(options, None)
}

pub fn relayout_host_entry_with_resolver(
    options: TransferOptions,
    resolver: Option<SharedStylesheetResolver>,
) -> (String, crate::engine::HostFn) {
    let entry: crate::engine::HostFn = std::sync::Arc::new(move |args: &[Value]| {
        let html = args.first().and_then(Value::as_str).unwrap_or_default();
        let mut opts = options;
        if let Some(viewport) = args.get(1) {
            if let (Some(w), Some(h)) = (
                viewport.get("width").and_then(Value::as_f64),
                viewport.get("height").and_then(Value::as_f64),
            ) {
                opts.viewport = Viewport { width: w, height: h };
            }
        }
        let guest_sheets: std::collections::HashMap<String, String> = args
            .get(2)
            .and_then(|v| v.get("stylesheets"))
            .and_then(Value::as_object)
            .map(|map| {
                map.iter()
                    .filter_map(|(k, v)| v.as_str().map(|css| (k.clone(), css.to_string())))
                    .collect()
            })
            .unwrap_or_default();
        let host_resolver = resolver.clone();
        let mut resolve = |href: &str| -> Option<String> {
            guest_sheets.get(href).cloned()
                .or_else(|| host_resolver.as_ref().and_then(|r| r(href)))
        };
        let tree = parse_html_transfer_options(html, opts, Some(&mut resolve));
        serde_json::to_value(&tree).map_err(|e| e.to_string())
    });
    ("__stasisRelayoutHost".to_string(), entry)
}

impl crate::engine::Engine {
    /// Recompute layout after guest mutation, in place: serialize the
    /// live guest document, re-parse and lay out natively on the host
    /// (stylesheet resolver honored), apply fresh geometry/computed
    /// styles onto the existing guest nodes. Identity, listeners,
    /// closures, and snapshot state are preserved. Returns the guest
    /// apply report {applied, mismatches, dirty}.
    pub fn relayout(
        &mut self,
        options: TransferOptions,
        resolver: Option<&mut StylesheetResolver>,
    ) -> crate::format::Result<Value> {
        let payload = self.eval("globalThis.__stasisSerializeForRelayout()")?;
        let html = payload.get("html").and_then(Value::as_str).unwrap_or_default().to_string();
        let mut opts = options;
        if let Some(viewport) = payload.get("viewport") {
            if let (Some(w), Some(h)) = (
                viewport.get("width").and_then(Value::as_f64),
                viewport.get("height").and_then(Value::as_f64),
            ) {
                opts.viewport = Viewport { width: w, height: h };
            }
        }
        let tree = parse_html_transfer_options(&html, opts, resolver);
        self.eval(&apply_geometry_js(&tree))
    }
}
