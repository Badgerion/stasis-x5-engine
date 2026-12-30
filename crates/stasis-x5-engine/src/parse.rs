//! Host-side HTML parse and one-shot tree transfer into the guest DOM.
//!
//! The native Stasis parser runs on the host, the resulting tree is
//! serialized once, and the guest JS DOM builds its own nodes from it.
//! The guest stays authoritative for mutation, listeners, and snapshots,
//! so the snapshot format and dirty-page diff are unchanged.

use crate::native::css::{compute_document_styles_with, ComputedStyleMap, CORE_PROPERTIES};
use crate::native::dom::{Document, Namespace, NodeId, NodeKind, QuirksMode};
use crate::native::html::parse_document;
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
}

#[derive(Debug, Clone, Serialize)]
pub struct TransferTree {
    pub quirks: &'static str,
    pub node_count: usize,
    pub children: Vec<TransferNode>,
    /// External stylesheet hrefs the host resolver supplied, in order.
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub stylesheets: Vec<String>,
}

fn namespace_name(ns: Namespace) -> Option<&'static str> {
    ns.uri()
}


fn convert(
    doc: &Document,
    id: NodeId,
    styles: Option<&ComputedStyleMap>,
    count: &mut usize,
) -> Option<TransferNode> {
    *count += 1;
    let node = doc.get(id)?;
    let children: Vec<TransferNode> = doc
        .children(id).into_iter()
        .filter_map(|child| convert(doc, child, styles, count))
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
            let computed = styles.and_then(|map| map.get(&id)).map(|style| {
                CORE_PROPERTIES
                    .iter()
                    .filter_map(|prop| {
                        style
                            .get(*prop)
                            .map(|value| (prop.to_string(), value.clone()))
                    })
                    .collect::<BTreeMap<_, _>>()
            });
            let template = data
                .template_contents
                .and_then(|contents| convert(doc, contents, styles, count))
                .map(Box::new);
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
    let doc = parse_document(html);
    let mut loaded: Vec<String> = Vec::new();
    let styles = if with_styles {
        let sheets = resolver.map(|resolver| {
            let mut sheets: Vec<String> = Vec::new();
            for id in doc.descendants(doc.root()) {
                match doc.tag_name(id) {
                    Some("style") => {
                        let css = doc.text_content(id);
                        sheets.push(expand_imports(&css, resolver, 0, &mut Vec::new(), &mut loaded));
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
                                sheets.push(expand_imports(&css, resolver, 0, &mut vec![href.to_string()], &mut loaded));
                            }
                        }
                    }
                    _ => {}
                }
            }
            sheets
        });
        Some(compute_document_styles_with(&doc, sheets.as_deref()))
    } else {
        None
    };
    let mut count = 0usize;
    let children: Vec<TransferNode> = doc
        .children(doc.root())
        .into_iter()
        .filter_map(|child| convert(&doc, child, styles.as_ref(), &mut count))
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
    })
}
