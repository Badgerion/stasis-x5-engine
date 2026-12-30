//! Host-side HTML parse and one-shot tree transfer into the guest DOM.
//!
//! Architecture B from the borrow evaluation: the vendored parser runs on
//! the host, the resulting tree is serialized once, and the guest JS DOM
//! builds its own nodes from it. The guest stays authoritative for
//! mutation, listeners, and snapshots, so the snapshot format and
//! dirty-page diff are unchanged. Attribution for the vendored crates is
//! in vendor/NOTICE.md.

use apricus_dom::{Document, Namespace, NodeId, NodeKind, QuirksMode};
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
}

fn namespace_name(ns: Namespace) -> Option<&'static str> {
    match ns {
        Namespace::None | Namespace::Html => None,
        Namespace::Svg => Some("http://www.w3.org/2000/svg"),
        Namespace::MathMl => Some("http://www.w3.org/1998/Math/MathML"),
        Namespace::XLink => Some("http://www.w3.org/1999/xlink"),
        Namespace::Xml => Some("http://www.w3.org/XML/1998/namespace"),
        Namespace::Xmlns => Some("http://www.w3.org/2000/xmlns/"),
    }
}

const COMPUTED_PROPS: &[&str] = &[
    "display", "visibility", "opacity", "position", "color", "background-color",
    "font-size", "font-family", "font-weight", "font-style", "line-height",
    "width", "height", "margin", "padding", "overflow", "z-index",
];

fn convert(
    doc: &Document,
    id: NodeId,
    styles: Option<&apricus_css::style::ComputedStyleMap>,
    count: &mut usize,
) -> Option<TransferNode> {
    *count += 1;
    let node = doc.get(id)?;
    let children: Vec<TransferNode> = doc
        .children(id)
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
        NodeKind::DocumentType(doctype) => TransferNode {
            kind: "doctype",
            name: doctype.name.clone(),
            children: Vec::new(),
            ..base
        },
        NodeKind::ProcessingInstruction { target, data } => TransferNode {
            kind: "comment",
            text: Some(format!("?{target} {data}?")),
            children: Vec::new(),
            ..base
        },
        NodeKind::Element(data) => {
            let computed = styles.and_then(|map| map.get(id)).map(|style| {
                COMPUTED_PROPS
                    .iter()
                    .map(|prop| (prop.to_string(), style.get_property(prop)))
                    .filter(|(_, value)| !value.is_empty())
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

/// Parse HTML on the host and serialize the tree for one-shot transfer.
/// Scripting is enabled for tree construction (noscript content follows
/// the scripting-enabled rules); scripts themselves are not executed
/// here. The guest executes them after transfer, in document order, if
/// the caller asks it to.
pub fn parse_html_transfer(html: &str, with_styles: bool) -> TransferTree {
    let doc = apricus_html::parse_document(html, true);
    let styles = if with_styles {
        Some(apricus_css::style::compute_document_styles(&doc))
    } else {
        None
    };
    let mut count = 0usize;
    let children: Vec<TransferNode> = doc
        .children(doc.root())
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
    })
}
