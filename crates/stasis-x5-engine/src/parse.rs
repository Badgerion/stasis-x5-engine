//! Host-side HTML parse and one-shot tree transfer into the guest DOM.
//!
//! The native Stasis parser runs on the host, the resulting tree is
//! serialized once, and the guest JS DOM builds its own nodes from it.
//! The guest stays authoritative for mutation, listeners, and snapshots,
//! so the snapshot format and dirty-page diff are unchanged.

use crate::native::css::{compute_document_styles_scoped_shared, initial_value, CascadedStyles, CustomStyle, CORE_PROPERTIES};
use crate::native::dom::{Document, Namespace, NodeId, NodeKind, QuirksMode, Doctype};
use crate::native::html::parse_document;
use crate::native::layout::{layout_document, ColumnRule, Geometry, LayoutTree, TextFragment, Viewport};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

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
    #[serde(rename = "computedRef", skip_serializing_if = "Option::is_none")]
    pub computed_ref: Option<usize>,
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
    #[serde(rename = "textFragments", skip_serializing_if = "Vec::is_empty")]
    pub text_fragments: Vec<TextFragment>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TransferTree {
    pub quirks: &'static str,
    pub node_count: usize,
    pub children: Vec<TransferNode>,
    #[serde(rename = "styleTable", skip_serializing_if = "Option::is_none")]
    pub style_table: Option<TransferStyleTable>,
    /// External stylesheet hrefs the host resolver supplied, in order.
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub stylesheets: Vec<String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty", default)]
    pub stylesheet_sources: BTreeMap<String, String>,
    pub viewport: Viewport,
    pub document_height: f64,
}

/// Optional compact transfer dictionary. Pairs and full computed styles are
/// deduplicated independently, in stable tree traversal order. The native
/// public parse API defaults to the original expanded transfer.
#[derive(Debug, Clone, Serialize)]
pub struct TransferStyleTable {
    pub pairs: Vec<(String, String)>,
    pub styles: Vec<Vec<usize>>,
}

impl TransferTree {
    /// Consume duplicate maps before serializing the host response. This
    /// encodes even near-identical styles efficiently when they share long
    /// custom properties, e.g. a theme or embedded CSS asset.
    pub fn compact_styles(&mut self) {
        if self.style_table.is_some() { return; }
        let mut pairs: Vec<(String, String)> = Vec::new();
        let mut pair_ids: HashMap<(String, String), usize> = HashMap::new();
        let mut styles = Vec::new();
        let mut style_ids = HashMap::new();
        fn visit(node: &mut TransferNode, pairs: &mut Vec<(String,String)>,
            pair_ids: &mut HashMap<(String,String),usize>, styles: &mut Vec<Vec<usize>>,
            style_ids: &mut HashMap<Vec<usize>,usize>) {
            if let Some(computed) = node.computed.take() {
                let ids: Vec<_> = computed.into_iter().map(|pair| {
                    *pair_ids.entry(pair.clone()).or_insert_with(|| {
                        let id=pairs.len(); pairs.push(pair); id
                    })
                }).collect();
                node.computed_ref=Some(*style_ids.entry(ids.clone()).or_insert_with(|| {
                    let id=styles.len(); styles.push(ids); id
                }));
            }
            for child in &mut node.children { visit(child,pairs,pair_ids,styles,style_ids); }
            if let Some(template)=&mut node.template { visit(template,pairs,pair_ids,styles,style_ids); }
            if let Some(shadow)=&mut node.shadow { visit(shadow,pairs,pair_ids,styles,style_ids); }
        }
        for child in &mut self.children { visit(child,&mut pairs,&mut pair_ids,&mut styles,&mut style_ids); }
        if !styles.is_empty() { self.style_table=Some(TransferStyleTable { pairs, styles }); }
    }
}

/// Build the compact dictionary directly from shared cascade maps. A
/// large inherited custom-property map is encoded once per identity, not
/// cloned and rehashed for every descendant.
#[derive(Default)]
struct StyleEncoder {
    pairs: Vec<(String,String)>,
    pair_ids: HashMap<String,HashMap<String,usize>>,
    styles: Vec<Vec<usize>>,
    style_ids: HashMap<(usize,Vec<usize>),usize>,
    custom_ids: HashMap<usize,usize>,
    custom_styles: Vec<Vec<usize>>,
    custom_style_ids: HashMap<Vec<usize>,usize>,
}
impl StyleEncoder {
    fn pair(&mut self,p:&str,v:&str)->usize {
        // Borrow existing strings on the frequent lookup path. Only new
        // pairs allocate owned keys and append to the stable wire table.
        if let Some(id)=self.pair_ids.get(p).and_then(|values|values.get(v)) {return *id;}
        let id=self.pairs.len();
        self.pairs.push((p.to_string(),v.to_string()));
        self.pair_ids.entry(p.to_string()).or_default().insert(v.to_string(),id);
        id
    }
    fn custom_style(&mut self,custom:Option<&CustomStyle>)->usize {
        let key=custom.map(|map|CustomStyle::as_ptr(map) as usize);
        if let Some(id)=key.and_then(|key|self.custom_ids.get(&key)) {return *id;}
        let pairs=custom.map(|map|map.iter().map(|(p,v)|self.pair(p,v)).collect::<Vec<_>>()).unwrap_or_default();
        let id=*self.custom_style_ids.entry(pairs.clone()).or_insert_with(||{
            let id=self.custom_styles.len();self.custom_styles.push(pairs);id
        });
        if let Some(key)=key {self.custom_ids.insert(key,id);}
        id
    }
    fn style<'a>(&mut self,ordinary:impl Iterator<Item=(&'a String,&'a String)>,custom:Option<&CustomStyle>)->usize {
        // Intern the immutable custom prefix separately from the ordinary
        // suffix. Different map identities with identical values still
        // deduplicate by pair IDs. Only distinct full styles concatenate
        // the potentially very large inherited custom prefix.
        let custom_id=self.custom_style(custom);
        let ordinary_ids=ordinary.map(|(p,v)|self.pair(p,v)).collect::<Vec<_>>();
        match self.style_ids.entry((custom_id,ordinary_ids)) {
            std::collections::hash_map::Entry::Occupied(entry)=>*entry.get(),
            std::collections::hash_map::Entry::Vacant(entry)=>{
                let id=self.styles.len();
                let mut pairs=self.custom_styles[custom_id].clone();
                pairs.extend_from_slice(&entry.key().1);
                self.styles.push(pairs);entry.insert(id);id
            }
        }
    }
    fn finish(self)->Option<TransferStyleTable>{
        if self.styles.is_empty(){None}else{Some(TransferStyleTable {pairs:self.pairs,styles:self.styles})}
    }
}

/// Display is the only tag-dependent initial value and is always
/// transferred. Build the remaining wire-elision values once per
/// document instead of scanning CORE_PROPERTIES and allocating initial
/// strings on every property of every element.
fn transfer_initial_values()->BTreeMap<&'static str,String> {
    CORE_PROPERTIES.iter().filter(|p|**p!="display")
        .filter_map(|property|initial_value(property,"div").map(|value|(*property,value)))
        .collect()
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
    styles: Option<&CascadedStyles>,
    layout: Option<&LayoutTree>,
    count: &mut usize,
    encoder: &mut Option<StyleEncoder>,
    initials: &BTreeMap<&str,String>,
) -> Option<TransferNode> {
    *count += 1;
    let node = doc.get(id)?;
    let children: Vec<TransferNode> = doc
        .children(id).into_iter()
        .filter_map(|child| convert(doc, child, styles, layout, count,encoder,initials))
        .collect();
    let base = TransferNode {
        kind: "element",
        name: None,
        namespace: None,
        attributes: Vec::new(),
        text: None,
        computed: None,
        computed_ref: None,
        children,
        template: None,
        shadow: None,
        shadow_mode: None,
        column_rules: layout
            .and_then(|tree| tree.column_rules.get(&id).cloned())
            .unwrap_or_default(),
        geometry: layout.and_then(|tree| tree.get(id).copied()),
        text_fragments: layout.and_then(|tree| tree.text_fragments.get(&id).cloned()).unwrap_or_default(),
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
            // Native computed cascade, including initial values and custom properties.
            // Do not let a second guest-side cascade override it.
            let ordinary=styles.and_then(|map|map.ordinary.get(&id));
            let custom=styles.and_then(|map|map.custom.get(&id));
            let included=|(prop,value):&(&String,&String)|initials.get(prop.as_str())!=Some(*value);
            let (computed,computed_ref)=if let Some(encoder)=encoder.as_mut() {
                (None,ordinary.map(|style|encoder.style(style.iter().filter(included),custom)))
            }else{
                let mut computed=ordinary.map(|style|style.iter().filter(included)
                    .map(|(p,v)|(p.clone(),v.clone())).collect::<BTreeMap<_,_>>());
                if let (Some(ordinary),Some(custom))=(&mut computed,custom) {
                    ordinary.extend(custom.iter().map(|(p,v)|(p.clone(),v.clone())));
                }
                (computed,None)
            };
            let template = data
                .template_contents
                .and_then(|contents| convert(doc, contents, styles, layout, count,encoder,initials))
                .map(Box::new);
            let shadow = data
                .shadow_contents
                .and_then(|contents| convert(doc, contents, styles, layout, count,encoder,initials))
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
                computed_ref,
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
    transfer_document(&doc, options, resolver, None,false)
}

/// CSSOM-only data belongs to the live transfer protocol, not the DOM arena.
#[derive(Default)]
struct LiveCss {
    overrides: BTreeMap<NodeId, String>,
    adopted: Vec<(Option<NodeId>, String)>,
}

fn transfer_document(doc: &Document, options: TransferOptions, resolver: Option<&mut StylesheetResolver>, live_css: Option<&LiveCss>,compact_styles:bool) -> TransferTree {
    let mut loaded: Vec<String> = Vec::new();
    let mut stylesheet_sources = BTreeMap::new();
    let mut resolver = resolver;
    let mut cached_resolver = |href: &str| -> Option<String> {
        let css = resolver.as_mut().and_then(|r| r(href));
        if let Some(ref css) = css { stylesheet_sources.insert(href.to_string(), css.clone()); }
        css
    };
    let styles = if options.with_styles || options.layout {
        let sheets = {
            let resolver = &mut cached_resolver;
            let mut sheets: Vec<(Option<NodeId>, String)> = Vec::new();
            for id in doc.descendants(doc.root()) {
                // Template contents are inert. Shadow fragments have a host
                // parent edge; ordinary inert fragments have none.
                let mut root = id;
                while let Some(parent) = doc.parent(root) { root = parent; }
                if root != doc.root() { continue; }
                let modified = live_css.and_then(|css| css.overrides.get(&id));
                match doc.tag_name(id) {
                    Some("style") => {
                        if !media_applies(doc.attribute(id, "media"))
                            || doc.attribute(id, "type").is_some_and(|t| !t.is_empty() && !t.eq_ignore_ascii_case("text/css"))
                        { continue; }
                        let css = modified.cloned().unwrap_or_else(|| doc.text_content(id));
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
                            // Resolve the original source even for an edited
                            // sheet to retain the per-document resource cache;
                            // its CSSOM override is per owner, not per URL.
                            if let Some(css) = resolver(href) {
                                loaded.push(href.to_string());
                                let source = modified.unwrap_or(&css);
                                sheets.push((doc.shadow_host(id),
                                    expand_imports(source, resolver, 0, &mut vec![href.to_string()], &mut loaded)));
                            }
                        }
                    }
                    _ => {}
                }
            }
            if let Some(css) = live_css {
                // Adopted sheets are ordered after all ordinary sheets in
                // each root. Separate roots retain their shadow scope.
                sheets.extend(css.adopted.iter().cloned());
            }
            sheets
        };
        Some(compute_document_styles_scoped_shared(doc, sheets, options.viewport))
    } else {
        None
    };
    let layout = if options.layout {
        styles.as_ref().map(|styles| layout_document(&doc, &styles.ordinary, options.viewport))
    } else {
        None
    };
    let document_height = layout.as_ref().map(|tree| tree.document_height).unwrap_or(0.0);
    let transfer_styles = if options.with_styles { styles.as_ref() } else { None };
    let mut count = 0usize;
    let mut encoder=compact_styles.then(StyleEncoder::default);
    let initials=transfer_initial_values();
    let children: Vec<TransferNode> = doc
        .children(doc.root())
        .into_iter()
        .filter_map(|child| convert(&doc, child, transfer_styles, layout.as_ref(), &mut count,&mut encoder,&initials))
        .collect();
    TransferTree {
        quirks: match doc.quirks_mode() {
            QuirksMode::NoQuirks => "no-quirks",
            QuirksMode::Quirks => "quirks",
            QuirksMode::LimitedQuirks => "limited-quirks",
        },
        node_count: count,
        children,
        style_table: encoder.and_then(StyleEncoder::finish),
        stylesheets: loaded,
        stylesheet_sources,
        viewport: options.viewport,
        document_height,
    }
}

#[cfg(test)]
#[test]
fn guest_initials_match_native_css() {
    let expected:BTreeMap<String,String>=CORE_PROPERTIES.iter()
        .filter_map(|prop|initial_value(prop,"div").map(|v|(prop.to_string(),v))).collect();
    let guest=include_str!("../../../assets/guest.js");
    let literal=guest.split("globalThis.__stasisStyleInitials=").nth(1).unwrap().split(';').next().unwrap();
    let actual:BTreeMap<String,String>=serde_json::from_str(literal).unwrap();
    assert_eq!(actual,expected);
}

#[cfg(test)]
#[test]
fn transfer_initial_elision_preserves_tag_dependent_display_and_noncore_values() {
    let initials=transfer_initial_values();
    for tag in ["div","span","input","table","svg","custom-element","STYLE"] {
        for property in CORE_PROPERTIES.iter().copied().chain(["font-stretch","custom-unrecognized"]) {
            for value in [initial_value(property,tag).unwrap_or_default(),"different".to_string()] {
                let legacy=property=="display" || !CORE_PROPERTIES.contains(&property)
                    || initial_value(property,tag).as_deref()!=Some(value.as_str());
                assert_eq!(initials.get(property)!=Some(&value),legacy,"{tag} {property} {value}");
            }
        }
    }
}

#[cfg(test)]
#[test]
fn compact_encoder_preserves_pair_order_and_exact_prefix_deduplication() {
    let first=CustomStyle::new(BTreeMap::from([("--theme".into(),"red".into()),("--x".into(),"blue".into())]));
    let same=CustomStyle::new((*first).clone());
    let second=CustomStyle::new(BTreeMap::from([("--theme".into(),"red".into()),("--x".into(),"green".into())]));
    let ordinary=BTreeMap::from([("color".to_string(),"red".to_string()),("display".into(),"block".into())]);
    let mut encoder=StyleEncoder::default();
    assert_eq!(encoder.style(ordinary.iter(),Some(&first)),0);
    assert_eq!(encoder.style(ordinary.iter(),Some(&same)),0);
    assert_eq!(encoder.style(ordinary.iter(),Some(&second)),1);
    let mut changed=ordinary.clone();changed.insert("color".into(),"blue".into());
    assert_eq!(encoder.style(changed.iter(),Some(&first)),2);
    assert_eq!(encoder.style(ordinary.iter(),None),3);
    let empty=CustomStyle::new(BTreeMap::new());
    assert_eq!(encoder.style(ordinary.iter(),Some(&empty)),3);
    let table=encoder.finish().unwrap();
    assert_eq!(table.pairs,vec![
        ("--theme".into(),"red".into()),("--x".into(),"blue".into()),("color".into(),"red".into()),
        ("display".into(),"block".into()),("--x".into(),"green".into()),("color".into(),"blue".into()),
    ]);
    assert_eq!(table.styles,vec![vec![0,1,2,3],vec![0,4,2,3],vec![0,1,5,3],vec![2,3]]);
}

/// Build the native arena directly from the live guest tree, never via HTML.
fn live_document(value: &Value) -> Result<(Document, LiveCss), String> {
    fn sheet_list(css: &mut LiveCss, host: Option<NodeId>, input: Option<&Value>) -> Result<(), String> {
        let Some(input) = input else { return Ok(()); };
        for source in input.as_array().ok_or("invalid adopted stylesheet list")? {
            css.adopted.push((host, source.as_str().ok_or("invalid adopted stylesheet source")?.to_owned()));
        }
        Ok(())
    }
    fn children(doc: &mut Document, css: &mut LiveCss, parent: NodeId, value: Option<&Value>, depth: usize, count: &mut usize) -> Result<(), String> {
        if depth > 100 { return Err("live DOM nesting limit exceeded".into()); }
        let Some(value) = value else { return Ok(()); };
        for node in value.as_array().ok_or("invalid live children")? {
            *count += 1;
            if *count > 100_000 { return Err("live DOM node limit exceeded".into()); }
            let text = |key: &str| node.get(key).and_then(Value::as_str).unwrap_or_default();
            let id = match text("kind") {
                "text" => doc.create_text(text("text")),
                "comment" => doc.create_comment(text("text")),
                "doctype" => doc.create_doctype(Doctype { name: Some(text("name").into()), public_id: None, system_id: None }),
                "element" => {
                    let ns = match text("namespace") {
                        "http://www.w3.org/2000/svg" => Namespace::Svg,
                        "http://www.w3.org/1998/Math/MathML" => Namespace::MathMl,
                        "" | "http://www.w3.org/1999/xhtml" => Namespace::Html,
                        _ => Namespace::None,
                    };
                    let attrs = node.get("attributes").and_then(Value::as_array).ok_or("invalid attributes")?
                        .iter().map(|pair| {
                            let a=pair.as_array().ok_or("invalid attribute pair")?;
                            Ok((a.first().and_then(Value::as_str).ok_or("invalid attribute name")?.to_string(),
                                a.get(1).and_then(Value::as_str).ok_or("invalid attribute value")?.to_string()))
                        }).collect::<Result<Vec<_>, String>>()?;
                    doc.create_element(text("name"), ns, attrs)
                },
                _ => return Err("invalid live node kind".into()),
            };
            if let Some(source) = node.get("cssomSource") {
                if !matches!(doc.tag_name(id), Some("style" | "link")) { return Err("stylesheet override on non-sheet".into()); }
                css.overrides.insert(id, source.as_str().ok_or("invalid stylesheet override")?.to_owned());
            }
            doc.append_child(parent, id);
            children(doc, css, id, node.get("children"), depth+1, count)?;
            for (key, shadow) in [("template",false), ("shadow",true)] {
                if let Some(fragment) = node.get(key) {
                    if doc.element(id).is_none() { return Err("fragment on non-element".into()); }
                    let fragment_id = doc.create_fragment();
                    if shadow { doc.set_parent(fragment_id, Some(id)); }
                    let data = doc.element_mut(id).unwrap();
                    if shadow { data.shadow_contents = Some(fragment_id); data.shadow_mode = Some(text("shadowMode").into()); }
                    else { data.template_contents = Some(fragment_id); }
                    children(doc, css, fragment_id, fragment.get("children"), depth+1, count)?;
                    if shadow {
                        // A shadow host inside a template is still inert.
                        let mut root = id;
                        while let Some(parent) = doc.parent(root) { root = parent; }
                        if root == doc.root() {
                            sheet_list(css, Some(id), fragment.get("adoptedStyles"))?;
                        }
                    }
                }
            }
        }
        Ok(())
    }
    let mut doc=Document::new();
    doc.set_quirks_mode(match value.get("quirks").and_then(Value::as_str) {
        Some("no-quirks") => QuirksMode::NoQuirks, Some("limited-quirks") => QuirksMode::LimitedQuirks,
        _ => QuirksMode::Quirks,
    });
    let root=doc.root();
    let mut css=LiveCss::default();
    children(&mut doc, &mut css, root, value.get("children"), 0, &mut 0)?;
    sheet_list(&mut css, None, value.get("adoptedStyles"))?;
    Ok((doc, css))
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

#[cfg(not(target_arch = "wasm32"))]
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

/// Opt in to the private raw source bridge for a finite set of canonical
/// HTTPS top-level module URLs. The byte budget and sorted exact URL set
/// are hashed into the capability name, binding snapshot restore.
#[cfg(not(target_arch = "wasm32"))]
pub fn large_module_resolver_host_entry(
    allowed_urls: Vec<String>,
    resolver: SharedModuleResolver,
    max_source_bytes: usize,
) -> Result<(String, crate::engine::HostFn), String> {
    use crate::engine::{MAX_RAW_MODULE_BYTES, RAW_MODULE_PREFIX};
    if allowed_urls.is_empty() || allowed_urls.len()>128 || max_source_bytes==0 || max_source_bytes>MAX_RAW_MODULE_BYTES {
        return Err("invalid large-module resolver policy".into());
    }
    let mut urls=allowed_urls;
    for value in &urls {
        let parsed=classic_import_url(value,true).map_err(|_|"invalid large-module URL")?;
        if parsed.as_str()!=value {return Err("large-module URL must be exact canonical HTTPS".into());}
    }
    urls.sort();
    let allowed: std::collections::BTreeSet<_>=urls.iter().cloned().collect();
    if allowed.len()!=urls.len(){return Err("duplicate large-module URL".into());}
    let name=format!("{}{}",RAW_MODULE_PREFIX,crate::format::sha256_hex(json!([max_source_bytes,urls]).to_string().as_bytes()));
    let entry:crate::engine::HostFn=std::sync::Arc::new(move |args:&[Value]| {
        let url=args.first().and_then(Value::as_str).ok_or("module URL required")?;
        if args.len()!=1 || !allowed.contains(url) {return Ok(Value::Null);}
        match resolver(url) {
            Some(source) if source.len()<=max_source_bytes=>Ok(Value::String(source)),
            Some(_)=>Err("large-module source exceeds policy".into()),
            None=>Ok(Value::Null),
        }
    });
    Ok((name,entry))
}

/// Exact, credential-free URL validation at the trusted host boundary.
#[cfg(not(target_arch = "wasm32"))]
fn classic_import_url(value: &str, https_only: bool) -> Result<url::Url, String> {
    if value.is_empty() || value.len() > 8192 ||
        value.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\') {
        return Err("invalid classic worker import URL".to_string());
    }
    let parsed = url::Url::parse(value).map_err(|_| "invalid classic worker import URL".to_string())?;
    if (parsed.scheme() != "https" && (https_only || parsed.scheme() != "http")) ||
        !parsed.username().is_empty() || parsed.password().is_some() ||
        parsed.fragment().is_some() || parsed.as_str() != value {
        return Err("classic worker import URL must be canonical and credential-free".to_string());
    }
    Ok(parsed)
}

/// Explicit external classic worker script source capability. No fetch,
/// redirects, ambient credentials or CORS authority is granted by this
/// helper. Each future import consults the currently supplied host entry;
/// already executed code and closures belong to the snapshot itself.
#[cfg(not(target_arch = "wasm32"))]
pub fn classic_worker_import_host_entry(
    document_url: &str, allowed_urls: Vec<String>, resolver: SharedModuleResolver,
) -> Result<(String, crate::engine::HostFn), String> {
    if allowed_urls.len() > 128 {
        return Err("classic worker import allowlist exceeds 128 exact URLs".to_string());
    }
    let origin = classic_import_url(document_url, false)?.origin();
    let mut allowed = std::collections::HashSet::new();
    for value in allowed_urls {
        let parsed = classic_import_url(&value, true)?;
        if parsed.origin() == origin {
            return Err("classic worker import allowlist is for external scripts only".to_string());
        }
        allowed.insert(value);
    }
    let entry: crate::engine::HostFn = std::sync::Arc::new(move |args: &[Value]| {
        if args.len() != 2 { return Err("invalid classic worker import arguments".to_string()); }
        let entry = args[0].as_str().ok_or("worker entry URL required")?;
        let value = args[1].as_str().ok_or("worker script URL required")?;
        if entry.len() > 8192 { return Err("invalid worker entry URL".to_string()); }
        let worker = classic_import_url(entry.strip_prefix("blob:").unwrap_or(entry), false)?;
        let script = classic_import_url(value, true)?;
        if worker.origin() != origin || !allowed.contains(script.as_str()) {
            return Ok(Value::Null);
        }
        match resolver(script.as_str()) {
            Some(text) if text.len() <= 8 * 1024 * 1024 => Ok(Value::String(text)),
            Some(_) => Err("classic worker source exceeds 8 MiB".into()),
            None => Ok(Value::Null),
        }
    });
    Ok(("__stasisResolveClassicWorkerImport".to_string(), entry))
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

/// Optional host-table override for synchronous native live layout. The
/// guest transfers its structured live tree, which is mapped directly to
/// a native arena (no HTML serialization/reparse). The built-in callback
/// handles layout with no external network; register this entry to supply
/// custom options and an explicit stylesheet resolver. Guest-provided
/// stylesheet text (including previously resolved sheets) wins over the
/// optional resolver. Legacy callers passing HTML remain supported.
#[cfg(not(target_arch = "wasm32"))]
pub fn relayout_host_entry(options: TransferOptions) -> (String, crate::engine::HostFn) {
    relayout_host_entry_with_resolver(options, None)
}

#[cfg(not(target_arch = "wasm32"))]
pub fn relayout_host_entry_with_resolver(
    options: TransferOptions,
    resolver: Option<SharedStylesheetResolver>,
) -> (String, crate::engine::HostFn) {
    let entry: crate::engine::HostFn = std::sync::Arc::new(move |args: &[Value]| {
        let mut resolve = |href: &str| resolver.as_ref().and_then(|r| r(href));
        serde_json::to_value(relayout_transfer(args, options, Some(&mut resolve))?).map_err(|e|e.to_string())
    });
    ("__stasisRelayoutHost".to_string(), entry)
}

/// Pure structured layout entry point, shared by Wasmtime and the
/// standalone synchronous browser/Node WebAssembly provider. No networking.
pub fn relayout_transfer(args: &[Value], options: TransferOptions, resolver: Option<&mut StylesheetResolver>) -> Result<TransferTree,String> {
    let input = args.first().ok_or("missing live tree")?;
    // Pure bounded parse under the built-in native callback. No stylesheet
    // resolver, layout, declarative shadow attachment or network requests.
    if args.get(2).and_then(|v| v.get("inertHTML")).and_then(Value::as_bool) == Some(true) {
        let html = input.as_str().ok_or("Expected HTML source for DOMParser")?;
        let doc = crate::native::html::parse_inert_document(html)?;
        return Ok(transfer_document(&doc, TransferOptions {
            with_styles: false, layout: false, ..options
        }, None, None,false));
    }
    let mut opts = options;
    if let Some(viewport) = args.get(1) {
        if let (Some(w), Some(h)) = (
            viewport.get("width").and_then(Value::as_f64),
            viewport.get("height").and_then(Value::as_f64),
        ) {
            if w.is_finite() && h.is_finite() && w >= 0.0 && h >= 0.0 && w <= 100_000.0 && h <= 100_000.0 { opts.viewport = Viewport { width: w, height: h }; }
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
    let mut resolver = resolver;
    let mut resolve = |href: &str| -> Option<String> {
        guest_sheets.get(href).cloned()
            .or_else(|| resolver.as_mut().and_then(|r| r(href)))
    };
    let compact_styles=args.get(2).and_then(|v|v.get("compactStyles")).and_then(Value::as_bool)==Some(true);
    let tree = if let Some(html) = input.as_str() {
        transfer_document(&parse_document(html),opts,Some(&mut resolve),None,compact_styles)
    } else {
        let (doc, css)=live_document(input)?;
        transfer_document(&doc, opts, Some(&mut resolve), Some(&css),compact_styles)
    };
    Ok(tree)
}

#[cfg(not(target_arch = "wasm32"))]
impl crate::engine::Engine {
    /// Recompute layout after guest mutation, in place: transfer the
    /// structured live document and lay out natively on the host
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
        let (doc, css) = live_document(payload.get("tree").ok_or_else(|| crate::format::StasisSnapshotError::new("layout-error", "missing live tree"))?)
            .map_err(|e| crate::format::StasisSnapshotError::new("layout-error", e))?;
        let mut opts = options;
        if let Some(viewport) = payload.get("viewport") {
            if let (Some(w), Some(h)) = (
                viewport.get("width").and_then(Value::as_f64),
                viewport.get("height").and_then(Value::as_f64),
            ) {
                if w.is_finite() && h.is_finite() && w >= 0.0 && h >= 0.0 && w <= 100_000.0 && h <= 100_000.0 { opts.viewport = Viewport { width: w, height: h }; }
            }
        }
        let mut resolver = resolver;
        let cached = payload.get("stylesheets").and_then(Value::as_object);
        let mut resolve = |href: &str| resolver.as_mut().and_then(|r| r(href))
            .or_else(|| cached.and_then(|m| m.get(href)).and_then(Value::as_str).map(str::to_owned));
        let tree = transfer_document(&doc, opts, Some(&mut resolve), Some(&css),true);
        self.eval(&apply_geometry_js(&tree))
    }
}
