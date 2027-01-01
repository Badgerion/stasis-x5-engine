//! Native CSS engine subset for Stasis: stylesheet parsing, selector
//! matching, cascade with specificity and importance, inheritance,
//! custom properties with var() substitution, and computed styles for
//! the core property set the transfer layer carries. Written from the
//! CSS Syntax, Selectors, and Cascade rules. External stylesheets
//! enter only through a host-supplied resolver (see parse.rs); the
//! core never touches the network itself.

use super::dom::{Document, Namespace, NodeId, NodeKind};
use super::layout::{resolve_css_length, Viewport};
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Declaration {
    pub property: String,
    pub value: String,
    pub important: bool,
}

#[derive(Debug, Clone)]
pub struct Rule {
    pub selectors: Vec<ComplexSelector>,
    pub declarations: Vec<Declaration>,
    pub order: usize,
    /// Shadow host scope: rules from a shadow tree's style elements
    /// only match inside that tree (plus :host / ::slotted).
    pub scope: Option<NodeId>,
    /// Cascade layer index (first-mention order), None unlayered.
    pub layer: Option<usize>,
    /// @scope root/limit selectors.
    pub scope_selector: Option<(Vec<ComplexSelector>, Option<Vec<ComplexSelector>>)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Combinator {
    Descendant,
    Child,
    AdjacentSibling,
    GeneralSibling,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum AttrOp {
    Exists,
    Equals,
    Includes,
    DashMatch,
    Prefix,
    Suffix,
    Substring,
}

#[derive(Debug, Clone)]
struct AttrSelector {
    name: String,
    op: AttrOp,
    value: String,
    case_insensitive: bool,
}

#[derive(Debug, Clone)]
enum Pseudo {
    Root,
    Empty,
    FirstChild,
    LastChild,
    OnlyChild,
    FirstOfType,
    LastOfType,
    OnlyOfType,
    NthChild(i32, i32),
    NthLastChild(i32, i32),
    NthOfType(i32, i32),
    NthLastOfType(i32, i32),
    Not(Vec<ComplexSelector>),
    Is(Vec<ComplexSelector>),
    Where(Vec<ComplexSelector>),
    Has(Vec<(Combinator, ComplexSelector)>),
    Checked,
    Disabled,
    Enabled,
    Required,
    Optional,
    ReadOnly,
    ReadWrite,
    Link,
    AnyLink,
    Lang(String),
    Dir(String),
    Scope,
    Defined,
    PlaceholderShown,
    NthChildOf(i32, i32, Vec<ComplexSelector>, bool),
    Host(Option<Vec<ComplexSelector>>),
    HostContext(Option<Vec<ComplexSelector>>),
    Slotted(Option<Vec<ComplexSelector>>),
    Never,
}

#[derive(Debug, Clone, Default)]
struct Compound {
    tag: Option<String>,
    universal: bool,
    id: Option<String>,
    classes: Vec<String>,
    attributes: Vec<AttrSelector>,
    pseudos: Vec<Pseudo>,
}

#[derive(Debug, Clone)]
pub struct ComplexSelector {
    compounds: Vec<Compound>,
    combinators: Vec<Combinator>,
}

impl ComplexSelector {
    fn specificity(&self) -> (u32, u32, u32) {
        let mut total = (0u32, 0u32, 0u32);
        for compound in &self.compounds {
            let part = compound_specificity(compound);
            total.0 += part.0;
            total.1 += part.1;
            total.2 += part.2;
        }
        total
    }
}

fn compound_specificity(compound: &Compound) -> (u32, u32, u32) {
    let mut spec = (0u32, 0u32, 0u32);
    if compound.id.is_some() {
        spec.0 += 1;
    }
    spec.1 += compound.classes.len() as u32 + compound.attributes.len() as u32;
    if compound.tag.is_some() {
        spec.2 += 1;
    }
    for pseudo in &compound.pseudos {
        match pseudo {
            Pseudo::Where(_) => {}
            Pseudo::NthChildOf(_, _, list, _) => {
                spec.1 += 1;
                let best = list.iter().map(|sel| sel.specificity()).max()
                    .unwrap_or((0, 0, 0));
                spec.0 += best.0;
                spec.1 += best.1;
                spec.2 += best.2;
            }
            Pseudo::Not(list) | Pseudo::Is(list) => {
                let best = list
                    .iter()
                    .map(|selector| selector.specificity())
                    .max()
                    .unwrap_or((0, 0, 0));
                spec.0 += best.0;
                spec.1 += best.1;
                spec.2 += best.2;
            }
            Pseudo::Has(list) => {
                let best = list
                    .iter()
                    .map(|(_, selector)| selector.specificity())
                    .max()
                    .unwrap_or((0, 0, 0));
                spec.0 += best.0;
                spec.1 += best.1;
                spec.2 += best.2;
            }
            Pseudo::Host(inner) | Pseudo::HostContext(inner) | Pseudo::Slotted(inner)
                if inner.is_some() =>
            {
                spec.1 += 1;
                if let Some(list) = inner {
                    let best = list.iter().map(|sel| sel.specificity()).max()
                        .unwrap_or((0, 0, 0));
                    spec.0 += best.0;
                    spec.1 += best.1;
                    spec.2 += best.2;
                }
            }
            _ => spec.1 += 1,
        }
    }
    spec
}

/// Parse a stylesheet into rules. At-rules: grouping rules with a
/// matching media query in the subset are entered, others are skipped
/// as balanced blocks.
pub fn parse_stylesheet(input: &str, order_start: usize) -> Vec<Rule> {
    let mut layers = Vec::new();
    parse_stylesheet_layered(input, order_start, &mut layers)
}

pub fn parse_stylesheet_layered(
    input: &str,
    order_start: usize,
    layers: &mut Vec<String>,
) -> Vec<Rule> {
    parse_stylesheet_layered_viewport(input,order_start,layers,Viewport::default())
}

fn parse_stylesheet_layered_viewport(input:&str,order_start:usize,layers:&mut Vec<String>,viewport:Viewport)->Vec<Rule>{
    let cleaned = strip_comments(input);
    let mut parser = CssParser {
        input: cleaned,
        pos: 0,
        order: order_start,
        layers: std::mem::take(layers),
        layer: None,
        scope_selector: None,
        viewport,
    };
    let rules = parser.rules(false);
    *layers = parser.layers;
    rules
}

pub fn parse_declarations(input: &str) -> Vec<Declaration> {
    let cleaned = strip_comments(input);
    parse_declaration_block(&cleaned)
}

struct CssParser {
    input: String,
    pos: usize,
    order: usize,
    layers: Vec<String>,
    layer: Option<usize>,
    scope_selector: Option<(Vec<ComplexSelector>, Option<Vec<ComplexSelector>>)>,
    viewport: Viewport,
}

impl CssParser {
    fn rest(&self) -> &str {
        &self.input[self.pos..]
    }

    fn skip_space(&mut self) {
        while self
            .rest()
            .chars()
            .next()
            .map(|c| c.is_whitespace())
            .unwrap_or(false)
        {
            self.pos += 1;
        }
    }

    fn rules(&mut self, nested: bool) -> Vec<Rule> {
        let mut rules = Vec::new();
        loop {
            self.skip_space();
            if self.pos >= self.input.len() {
                break;
            }
            if self.rest().starts_with('}') {
                self.pos += 1;
                if nested {
                    break;
                }
                continue;
            }
            if self.rest().starts_with('@') {
                rules.extend(self.at_rule());
                continue;
            }
            let prelude_end = match self.find_top_level(&['{', '}']) {
                Some(end) => end,
                None => break,
            };
            if self.input.as_bytes()[prelude_end] == b'}' {
                self.pos = prelude_end;
                continue;
            }
            let prelude = self.input[self.pos..prelude_end].trim().to_string();
            self.pos = prelude_end + 1;
            let block = self.read_block();
            let selectors = parse_selector_list(&prelude);
            if !selectors.is_empty() {
                let (declarations, nested) = self.expand_nested(&prelude, &block);
                rules.push(Rule {
                    selectors,
                    declarations,
                    order: self.order,
                    scope: None,
                    layer: self.layer,
                    scope_selector: self.scope_selector.clone(),
                });
                self.order += 1;
                rules.extend(nested);
            }
        }
        rules
    }

    fn at_rule(&mut self) -> Vec<Rule> {
        self.pos += 1;
        let name_end = self
            .rest()
            .find(|c: char| !c.is_ascii_alphanumeric() && c != '-')
            .unwrap_or(self.rest().len());
        let name = self.rest()[..name_end].to_ascii_lowercase();
        self.pos += name_end;
        let prelude_end = self.find_top_level(&['{', ';']);
        let Some(prelude_end) = prelude_end else {
            self.pos = self.input.len();
            return Vec::new();
        };
        let prelude = self.input[self.pos..prelude_end].trim().to_string();
        if self.input.as_bytes()[prelude_end] == b';' {
            self.pos = prelude_end + 1;
            if name == "layer" {
                for layer_name in prelude.split(',') {
                    self.register_layer(layer_name.trim());
                }
            }
            return Vec::new();
        }
        self.pos = prelude_end + 1;
        match name.as_str() {
            "media" => {
                if media_matches(&prelude,self.viewport) {
                    self.rules(true)
                } else {
                    self.read_block();
                    Vec::new()
                }
            }
            "supports" => {
                // The subset claims support for ordinary declarations;
                // selector() and font-tech() conditions are not claimed.
                if prelude.contains("selector(") || prelude.contains("font-tech(") {
                    self.read_block();
                    Vec::new()
                } else {
                    self.rules(true)
                }
            }
            "layer" => {
                let index = if prelude.is_empty() {
                    // Anonymous layer: unique each time.
                    let anon = format!("\u{0}anon{}", self.layers.len());
                    self.register_layer(&anon)
                } else {
                    self.register_layer(prelude.split(',').next().unwrap_or("").trim())
                };
                let previous = self.layer;
                self.layer = Some(index);
                let rules = self.rules(true);
                self.layer = previous;
                rules
            }
            "scope" => {
                let parsed = parse_scope_prelude(&prelude);
                let previous = self.scope_selector.take();
                self.scope_selector = parsed;
                let rules = self.rules(true);
                self.scope_selector = previous;
                rules
            }
            _ => {
                self.read_block();
                Vec::new()
            }
        }
    }

    fn register_layer(&mut self, name: &str) -> usize {
        if let Some(index) = self.layers.iter().position(|l| l == name) {
            index
        } else {
            self.layers.push(name.to_string());
            self.layers.len() - 1
        }
    }

    /// Expand a style rule block: declarations for the parent plus
    /// nested rules (& substitution, implicit descendant, nested
    /// @media/@supports/@layer/@scope).
    fn expand_nested(&mut self, parent: &str, block: &str) -> (Vec<Declaration>, Vec<Rule>) {
        let mut declarations = Vec::new();
        let mut rules = Vec::new();
        for item in split_block_items(block) {
            match item {
                BlockItem::Declarations(text) => {
                    declarations.extend(parse_declaration_block(&text));
                }
                BlockItem::Nested { prelude, block } => {
                    let selector_text = expand_nested_selector(parent, &prelude);
                    let selectors = parse_selector_list(&selector_text);
                    if selectors.is_empty() {
                        continue;
                    }
                    let (decls, nested) = self.expand_nested(&selector_text, &block);
                    self.order += 1;
                    rules.push(Rule {
                        selectors,
                        declarations: decls,
                        order: self.order,
                        scope: None,
                        layer: self.layer,
                        scope_selector: self.scope_selector.clone(),
                    });
                    rules.extend(nested);
                }
                BlockItem::At { name, prelude, block } => {
                    match name.as_str() {
                        "media" if media_matches(&prelude,self.viewport) => {
                            let (decls, nested) = self.expand_nested(parent, &block);
                            if !decls.is_empty() {
                                self.order += 1;
                                rules.push(Rule {
                                    selectors: parse_selector_list(parent),
                                    declarations: decls,
                                    order: self.order,
                                    scope: None,
                                    layer: self.layer,
                                    scope_selector: self.scope_selector.clone(),
                                });
                            }
                            rules.extend(nested);
                        }
                        "supports" if !prelude.contains("selector(") => {
                            let (decls, nested) = self.expand_nested(parent, &block);
                            if !decls.is_empty() {
                                self.order += 1;
                                rules.push(Rule {
                                    selectors: parse_selector_list(parent),
                                    declarations: decls,
                                    order: self.order,
                                    scope: None,
                                    layer: self.layer,
                                    scope_selector: self.scope_selector.clone(),
                                });
                            }
                            rules.extend(nested);
                        }
                        "layer" => {
                            let index = if prelude.is_empty() {
                                let anon = format!("\u{0}anon{}", self.layers.len());
                                self.register_layer(&anon)
                            } else {
                                self.register_layer(prelude.trim())
                            };
                            let previous = self.layer;
                            self.layer = Some(index);
                            let (decls, nested) = self.expand_nested(parent, &block);
                            self.layer = previous;
                            if !decls.is_empty() {
                                self.order += 1;
                                rules.push(Rule {
                                    selectors: parse_selector_list(parent),
                                    declarations: decls,
                                    order: self.order,
                                    scope: None,
                                    layer: Some(index),
                                    scope_selector: self.scope_selector.clone(),
                                });
                            }
                            rules.extend(nested);
                        }
                        "scope" => {
                            let previous = self.scope_selector.take();
                            self.scope_selector = parse_scope_prelude(&prelude)
                                .or_else(|| Some((parse_selector_list(parent), None)));
                            let (decls, nested) = self.expand_nested(parent, &block);
                            let scope_selector = self.scope_selector.clone();
                            self.scope_selector = previous;
                            if !decls.is_empty() {
                                self.order += 1;
                                rules.push(Rule {
                                    selectors: parse_selector_list(parent),
                                    declarations: decls,
                                    order: self.order,
                                    scope: None,
                                    layer: self.layer,
                                    scope_selector,
                                });
                            }
                            rules.extend(nested);
                        }
                        _ => {}
                    }
                }
            }
        }
        (declarations, rules)
    }

    fn find_top_level(&self, targets: &[char]) -> Option<usize> {
        let bytes = self.input.as_bytes();
        let mut depth_paren = 0i32;
        let mut depth_bracket = 0i32;
        let mut quote: Option<u8> = None;
        let mut index = self.pos;
        while index < bytes.len() {
            let byte = bytes[index];
            match quote {
                Some(q) => {
                    if byte == b'\\' {
                        index += 1;
                    } else if byte == q {
                        quote = None;
                    }
                }
                None => match byte {
                    b'"' | b'\'' => quote = Some(byte),
                    b'(' => depth_paren += 1,
                    b')' => depth_paren -= 1,
                    b'[' => depth_bracket += 1,
                    b']' => depth_bracket -= 1,
                    _ => {
                        if depth_paren == 0
                            && depth_bracket == 0
                            && targets.contains(&(byte as char))
                        {
                            return Some(index);
                        }
                    }
                },
            }
            index += 1;
        }
        None
    }

    fn read_block(&mut self) -> String {
        let start = self.pos;
        let bytes = self.input.as_bytes();
        let mut depth = 1i32;
        let mut quote: Option<u8> = None;
        let mut index = self.pos;
        while index < bytes.len() {
            let byte = bytes[index];
            match quote {
                Some(q) => {
                    if byte == b'\\' {
                        index += 1;
                    } else if byte == q {
                        quote = None;
                    }
                }
                None => match byte {
                    b'"' | b'\'' => quote = Some(byte),
                    b'{' => depth += 1,
                    b'}' => {
                        depth -= 1;
                        if depth == 0 {
                            let block = self.input[start..index].to_string();
                            self.pos = index + 1;
                            return block;
                        }
                    }
                    _ => {}
                },
            }
            index += 1;
        }
        self.pos = self.input.len();
        self.input[start..].to_string()
    }
}

enum BlockItem {
    Declarations(String),
    Nested { prelude: String, block: String },
    At { name: String, prelude: String, block: String },
}

/// Split a declaration block into declaration runs and nested rules.
fn split_block_items(block: &str) -> Vec<BlockItem> {
    let bytes = block.as_bytes();
    let mut items = Vec::new();
    let mut start = 0usize;
    let mut index = 0usize;
    let mut depth_paren = 0i32;
    let mut depth_bracket = 0i32;
    let mut quote: Option<u8> = None;
    while index < bytes.len() {
        let byte = bytes[index];
        match quote {
            Some(q) => {
                if byte == b'\\' {
                    index += 1;
                } else if byte == q {
                    quote = None;
                }
            }
            None => match byte {
                b'"' | b'\'' => quote = Some(byte),
                b'(' => depth_paren += 1,
                b')' => depth_paren -= 1,
                b'[' => depth_bracket += 1,
                b']' => depth_bracket -= 1,
                b'{' if depth_paren == 0 && depth_bracket == 0 => {
                    // Declarations before the nested rule end at the
                    // last top-level semicolon in this segment.
                    let segment = &block[start..index];
                    let mut last_semi = None;
                    {
                        let mut d_paren = 0i32;
                        let mut d_bracket = 0i32;
                        let mut q: Option<u8> = None;
                        for (offset, b) in segment.bytes().enumerate() {
                            match q {
                                Some(quote) => {
                                    if b == quote { q = None; }
                                }
                                None => match b {
                                    b'"' | b'\'' => q = Some(b),
                                    b'(' => d_paren += 1,
                                    b')' => d_paren -= 1,
                                    b'[' => d_bracket += 1,
                                    b']' => d_bracket -= 1,
                                    b';' if d_paren == 0 && d_bracket == 0 => {
                                        last_semi = Some(offset);
                                    }
                                    _ => {}
                                },
                            }
                        }
                    }
                    let prelude = match last_semi {
                        Some(semi) => {
                            let decls = segment[..semi].trim();
                            if !decls.is_empty() {
                                items.push(BlockItem::Declarations(decls.to_string()));
                            }
                            segment[semi + 1..].trim().to_string()
                        }
                        None => segment.trim().to_string(),
                    };
                    // Custom property with a block value is a declaration.
                    if prelude.starts_with("--") && prelude.contains(':') {
                        // Consume balanced block, keep scanning.
                        let mut depth = 1i32;
                        index += 1;
                        while index < bytes.len() && depth > 0 {
                            match bytes[index] {
                                b'{' => depth += 1,
                                b'}' => depth -= 1,
                                _ => {}
                            }
                            index += 1;
                        }
                        continue;
                    }
                    // Balanced nested block.
                    let block_start = index + 1;
                    let mut depth = 1i32;
                    index += 1;
                    let mut inner_quote: Option<u8> = None;
                    while index < bytes.len() && depth > 0 {
                        let b = bytes[index];
                        match inner_quote {
                            Some(q) => {
                                if b == b'\\' { index += 1; }
                                else if b == q { inner_quote = None; }
                            }
                            None => match b {
                                b'"' | b'\'' => inner_quote = Some(b),
                                b'{' => depth += 1,
                                b'}' => depth -= 1,
                                _ => {}
                            },
                        }
                        index += 1;
                    }
                    let inner = block[block_start..index.saturating_sub(1)].to_string();
                    if let Some(at) = prelude.strip_prefix('@') {
                        let name_end = at.find(|c: char| !c.is_ascii_alphanumeric() && c != '-')
                            .unwrap_or(at.len());
                        items.push(BlockItem::At {
                            name: at[..name_end].to_ascii_lowercase(),
                            prelude: at[name_end..].trim().to_string(),
                            block: inner,
                        });
                    } else if !prelude.is_empty() {
                        items.push(BlockItem::Nested { prelude, block: inner });
                    }
                    start = index;
                    continue;
                }
                _ => {}
            },
        }
        index += 1;
    }
    let tail = block[start..].trim();
    if !tail.is_empty() {
        items.push(BlockItem::Declarations(tail.to_string()));
    }
    items
}

fn expand_nested_selector(parent: &str, nested: &str) -> String {
    let mut out = Vec::new();
    for parent_part in split_top_level(parent, ',') {
        for nested_part in split_top_level(nested, ',') {
            let parent_part = parent_part.trim();
            let nested_part = nested_part.trim();
            if nested_part.contains('&') {
                out.push(nested_part.replace('&', &format!(":is({parent_part})")));
            } else {
                out.push(format!("{parent_part} {nested_part}"));
            }
        }
    }
    out.join(", ")
}

/// @scope prelude: "(root) to (limit)", "(root)", or bare root.
fn parse_scope_prelude(
    prelude: &str,
) -> Option<(Vec<ComplexSelector>, Option<Vec<ComplexSelector>>)> {
    let prelude = prelude.trim();
    if prelude.is_empty() {
        return None;
    }
    let strip_parens = |text: &str| -> String {
        let text = text.trim();
        if text.starts_with('(') && text.ends_with(')') {
            text[1..text.len() - 1].trim().to_string()
        } else {
            text.to_string()
        }
    };
    // Split on top-level " to ".
    let mut depth = 0i32;
    let bytes = prelude.as_bytes();
    let mut split_at = None;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'(' => depth += 1,
            b')' => depth -= 1,
            _ if depth == 0 && prelude[i..].starts_with(" to ") => {
                split_at = Some(i);
                break;
            }
            _ => {}
        }
        i += 1;
    }
    let (root_text, limit_text) = match split_at {
        Some(at) => (&prelude[..at], Some(&prelude[at + 4..])),
        None => (prelude, None),
    };
    let roots = parse_selector_list(&strip_parens(root_text));
    if roots.is_empty() {
        return None;
    }
    let limit = limit_text.map(|text| parse_selector_list(&strip_parens(text)));
    Some((roots, limit))
}

fn media_matches(prelude: &str, viewport: Viewport) -> bool {
    for query in split_top_level(prelude, ',') {
        let query = query.trim().to_ascii_lowercase();
        if query.is_empty() { continue; }
        let negated = query.starts_with("not ");
        let body = query.strip_prefix("not ").or_else(|| query.strip_prefix("only ")).unwrap_or(&query);
        let matches=body.split(" and ").all(|part| {
            let part=part.trim();
            match part {
                "all"|"screen"=>true,
                "print"|"speech"=>false,
                _=>part.strip_prefix('(').and_then(|p|p.strip_suffix(')')).map(|feature|media_feature(feature.trim(),viewport)).unwrap_or(false),
            }
        });
        if matches != negated { return true; }
    }
    false
}

fn media_feature(feature:&str,viewport:Viewport)->bool {
    if let Some((name,value))=feature.split_once(':') {
        let value=value.trim();let name=name.trim();
        if name=="orientation" {return match value {"landscape"=>viewport.width>viewport.height,"portrait"=>viewport.height>=viewport.width,_=>false};}
        let Some(length)=parse_px(value) else{return false};
        return match name {"min-width"=>viewport.width>=length,"max-width"=>viewport.width<=length,"width"=>viewport.width==length,"min-height"=>viewport.height>=length,"max-height"=>viewport.height<=length,"height"=>viewport.height==length,_=>false};
    }
    // Media Queries Level 4 width/height comparisons: both orientations,
    // optionally a bounded monotonic chain, using actual viewport lengths.
    let mut parts=Vec::new();let mut ops=Vec::new();let mut start=0;
    let bytes=feature.as_bytes();let mut i=0;
    while i<bytes.len(){
        if matches!(bytes[i],b'<'|b'>'|b'=') {
            parts.push(feature[start..i].trim());let begin=i;i+=1;
            if bytes[begin]!=b'='&&i<bytes.len()&&bytes[i]==b'=' {i+=1;}
            ops.push(&feature[begin..i]);start=i;
        }else{i+=1;}
    }
    parts.push(feature[start..].trim());
    if ops.is_empty()||ops.len()>2||parts.iter().filter(|p|matches!(**p,"width"|"height")).count()!=1{return false;}
    if ops.len()==2&&(!matches!(parts[1],"width"|"height")||ops[0].as_bytes()[0]!=ops[1].as_bytes()[0]||ops[0]=="="){return false;}
    let values:Option<Vec<f64>>=parts.iter().map(|part|match *part{"width"=>Some(viewport.width),"height"=>Some(viewport.height),length=>parse_px(length)}).collect();
    let Some(values)=values else{return false};
    ops.iter().enumerate().all(|(i,op)|match *op {"<"=>values[i]<values[i+1],"<="=>values[i]<=values[i+1],">"=>values[i]>values[i+1],">="=>values[i]>=values[i+1],"="=>values[i]==values[i+1],_=>false})
}

fn parse_px(value: &str) -> Option<f64> {
    let (number,multiple)=if let Some(v)=value.strip_suffix("rem"){(v,16.0)}else if let Some(v)=value.strip_suffix("em"){(v,16.0)}else if let Some(v)=value.strip_suffix("px"){(v,1.0)}else{(value,1.0)};
    let number:f64=number.parse().ok()?;
    if number.is_finite()&&number>=0.0&&(value.ends_with("px")||value.ends_with("em")||number==0.0){Some(number*multiple)}else{None}
}

fn strip_comments(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut index = 0usize;
    let mut quote: Option<u8> = None;
    while index < bytes.len() {
        match quote {
            Some(q) => {
                out.push(bytes[index] as char);
                if bytes[index] == b'\\' && index + 1 < bytes.len() {
                    index += 1;
                    out.push(bytes[index] as char);
                } else if bytes[index] == q {
                    quote = None;
                }
                index += 1;
            }
            None => {
                if bytes[index] == b'/' && bytes.get(index + 1) == Some(&b'*') {
                    let end = input[index + 2..]
                        .find("*/")
                        .map(|found| index + 2 + found + 2)
                        .unwrap_or(input.len());
                    out.push(' ');
                    index = end;
                } else {
                    if bytes[index] == b'"' || bytes[index] == b'\'' {
                        quote = Some(bytes[index]);
                    }
                    // Push the full UTF-8 char.
                    let ch_len = utf8_len(bytes[index]);
                    out.push_str(&input[index..(index + ch_len).min(input.len())]);
                    index += ch_len;
                }
            }
        }
    }
    out
}

fn utf8_len(first: u8) -> usize {
    if first < 0x80 {
        1
    } else if first >> 5 == 0b110 {
        2
    } else if first >> 4 == 0b1110 {
        3
    } else {
        4
    }
}

fn split_top_level(input: &str, separator: char) -> Vec<String> {
    let mut parts = Vec::new();
    let mut depth_paren = 0i32;
    let mut depth_bracket = 0i32;
    let mut quote: Option<char> = None;
    let mut current = String::new();
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        match quote {
            Some(q) => {
                current.push(ch);
                if ch == '\\' {
                    if let Some(next) = chars.next() {
                        current.push(next);
                    }
                } else if ch == q {
                    quote = None;
                }
            }
            None => match ch {
                '"' | '\'' => {
                    quote = Some(ch);
                    current.push(ch);
                }
                '(' => {
                    depth_paren += 1;
                    current.push(ch);
                }
                ')' => {
                    depth_paren -= 1;
                    current.push(ch);
                }
                '[' => {
                    depth_bracket += 1;
                    current.push(ch);
                }
                ']' => {
                    depth_bracket -= 1;
                    current.push(ch);
                }
                _ if ch == separator && depth_paren == 0 && depth_bracket == 0 => {
                    parts.push(current);
                    current = String::new();
                }
                _ => current.push(ch),
            },
        }
    }
    parts.push(current);
    parts
}

fn parse_declaration_block(block: &str) -> Vec<Declaration> {
    let mut declarations = Vec::new();
    for part in split_top_level(block, ';') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        let Some(colon) = find_declaration_colon(part) else {
            continue;
        };
        let property = part[..colon].trim().to_ascii_lowercase();
        if property.is_empty() {
            continue;
        }
        let mut value = part[colon + 1..].trim().to_string();
        let mut important = false;
        if let Some(stripped) = strip_important(&value) {
            important = true;
            value = stripped;
        }
        // Background is a shorthand: a valid single color or 'none'
        // resets the transferred image/position/size/repeat longhands as
        // well as specifying color. Expand before cascade so specificity,
        // declaration ordering, !important and attribute-selector
        // invalidation apply to each actual longhand. Full layered
        // background/font-image grammar remains outside this subset.
        if property == "background" {
            let lower = value.trim().to_ascii_lowercase();
            let global = matches!(lower.as_str(), "initial" | "inherit" | "unset" | "revert");
            let simple_color = lower == "currentcolor" || parse_color(&lower).is_some()
                && (!lower.starts_with("rgb") || (lower.starts_with("rgb(") || lower.starts_with("rgba("))
                    && lower.ends_with(')') && split_top_level(&lower, ',').len() == 1);
            if global || lower == "none" || simple_color {
                let color = if lower == "none" { "transparent" } else { &lower };
                for (name, initial) in [
                    ("background-color", color),
                    ("background-image", "none"),
                    ("background-position", "0% 0%"),
                    ("background-size", "auto"),
                    ("background-repeat", "repeat"),
                ] {
                    declarations.push(Declaration { property: name.to_string(),
                        value: if global { lower.clone() } else { initial.to_string() }, important });
                }
            }
        }
        // Expand box shorthands the transfer set reads.
        if matches!(property.as_str(), "margin" | "padding" | "border-width" | "border-style" | "border-color" | "inset") {
            let values: Vec<&str> = value.split_whitespace().collect();
            if (1..=4).contains(&values.len()) {
                let (top, right, bottom, left) = match values.len() {
                    1 => (values[0], values[0], values[0], values[0]),
                    2 => (values[0], values[1], values[0], values[1]),
                    3 => (values[0], values[1], values[2], values[1]),
                    _ => (values[0], values[1], values[2], values[3]),
                };
                for (suffix, side) in [
                    ("top", top),
                    ("right", right),
                    ("bottom", bottom),
                    ("left", left),
                ] {
                    let longhand = if property == "inset" {
                        suffix.to_string()
                    } else if let Some(base) = property.strip_prefix("border-") {
                        format!("border-{suffix}-{base}")
                    } else {
                        format!("{property}-{suffix}")
                    };
                    declarations.push(Declaration {
                        property: longhand,
                        value: side.to_string(),
                        important,
                    });
                }
            }
        }
        // Two-value pair shorthands.
        let pair: Option<(&str, &str)> = match property.as_str() {
            "overflow" => Some(("overflow-x", "overflow-y")),
            "gap" => Some(("row-gap", "column-gap")),
            _ => None,
        };
        if let Some((first, second)) = pair {
            let values: Vec<&str> = value.split_whitespace().collect();
            if (1..=2).contains(&values.len()) {
                declarations.push(Declaration { property: first.to_string(), value: values[0].to_string(), important });
                declarations.push(Declaration { property: second.to_string(), value: values.get(1).unwrap_or(&values[0]).to_string(), important });
            }
        }
        if property == "columns" {
            for value in value.split_whitespace() {
                let name = if value.parse::<u32>().is_ok() { "column-count" } else { "column-width" };
                declarations.push(Declaration { property: name.to_string(), value: value.to_string(), important });
            }
        }
        if property == "column-rule" {
            for value in value.split_whitespace() {
                let name = if matches!(value, "none"|"hidden"|"solid"|"dashed"|"dotted"|"double"|"groove"|"ridge"|"inset"|"outset") {
                    "column-rule-style"
                } else if matches!(value, "thin"|"medium"|"thick") || value.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) {
                    "column-rule-width"
                } else { "column-rule-color" };
                declarations.push(Declaration { property: name.to_string(), value: value.to_string(), important });
            }
        }
        if property == "font" {
            // font: [style] [weight] size[/line-height] family...
            let mut rest = value.trim();
            for token in value.split_whitespace() {
                let lower = token.to_ascii_lowercase();
                if matches!(lower.as_str(), "italic"|"oblique") {
                    declarations.push(Declaration { property: "font-style".into(), value: lower, important });
                    rest = rest[token.len()..].trim_start();
                } else if matches!(lower.as_str(), "bold"|"bolder"|"lighter") || lower.parse::<u32>().map(|w| (100..=900).contains(&w)).unwrap_or(false) {
                    declarations.push(Declaration { property: "font-weight".into(), value: lower, important });
                    rest = rest[token.len()..].trim_start();
                } else if lower == "normal" || lower == "small-caps" {
                    rest = rest[token.len()..].trim_start();
                } else { break; }
            }
            if let Some((size_part, family)) = rest.split_once(char::is_whitespace) {
                let (size, lh) = match size_part.split_once('/') {
                    Some((a,b)) => (a, Some(b.to_string())),
                    None => (size_part, None),
                };
                declarations.push(Declaration { property: "font-size".into(), value: size.to_string(), important });
                if let Some(lh) = lh { declarations.push(Declaration { property: "line-height".into(), value: lh, important }); }
                declarations.push(Declaration { property: "font-family".into(), value: family.trim().to_string(), important });
            }
        }
        if property == "flex" {
            let values: Vec<&str> = value.split_whitespace().collect();
            let (grow, shrink, basis) = match values.as_slice() {
                ["none"] => ("0", "0", "auto"),
                ["auto"] => ("1", "1", "auto"),
                [g] => (*g, "1", "0%"),
                [g, sh] if sh.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) => (*g, *sh, "0%"),
                [g, b] => (*g, "1", *b),
                [g, sh, b, ..] => (*g, *sh, *b),
                _ => ("0", "1", "auto"),
            };
            for (name, val) in [("flex-grow", grow), ("flex-shrink", shrink), ("flex-basis", basis)] {
                declarations.push(Declaration { property: name.to_string(), value: val.to_string(), important });
            }
        }
        declarations.push(Declaration {
            property,
            value,
            important,
        });
    }
    declarations
}

fn find_declaration_colon(part: &str) -> Option<usize> {
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    for (index, ch) in part.char_indices() {
        match quote {
            Some(q) => {
                if ch == q {
                    quote = None;
                }
            }
            None => match ch {
                '"' | '\'' => quote = Some(ch),
                '(' | '[' | '{' => depth += 1,
                ')' | ']' | '}' => depth -= 1,
                ':' if depth == 0 => return Some(index),
                _ => {}
            },
        }
    }
    None
}

fn strip_important(value: &str) -> Option<String> {
    let lower = value.to_ascii_lowercase();
    if let Some(at) = lower.rfind("!important") {
        if lower[at + 10..].trim().is_empty() {
            return Some(value[..at].trim().to_string());
        }
    }
    if let Some(at) = lower.rfind("! important") {
        if lower[at + 11..].trim().is_empty() {
            return Some(value[..at].trim().to_string());
        }
    }
    None
}

fn parse_selector_list(input: &str) -> Vec<ComplexSelector> {
    split_top_level(input, ',')
        .iter()
        .filter_map(|part| parse_complex_selector(part.trim()))
        .collect()
}

fn parse_complex_selector(input: &str) -> Option<ComplexSelector> {
    let chars: Vec<char> = input.chars().collect();
    let mut pos = 0usize;
    let mut compounds = Vec::new();
    let mut combinators = Vec::new();
    skip_selector_space(&chars, &mut pos);
    compounds.push(parse_compound(&chars, &mut pos)?);
    loop {
        let had_space = skip_selector_space(&chars, &mut pos);
        if pos >= chars.len() {
            break;
        }
        let combinator = match chars[pos] {
            '>' => {
                pos += 1;
                Combinator::Child
            }
            '+' => {
                pos += 1;
                Combinator::AdjacentSibling
            }
            '~' => {
                pos += 1;
                Combinator::GeneralSibling
            }
            _ if had_space => Combinator::Descendant,
            _ => return None,
        };
        skip_selector_space(&chars, &mut pos);
        combinators.push(combinator);
        compounds.push(parse_compound(&chars, &mut pos)?);
    }
    Some(ComplexSelector {
        compounds,
        combinators,
    })
}

fn skip_selector_space(chars: &[char], pos: &mut usize) -> bool {
    let start = *pos;
    while *pos < chars.len() && chars[*pos].is_whitespace() {
        *pos += 1;
    }
    *pos > start
}

fn read_ident(chars: &[char], pos: &mut usize) -> Option<String> {
    let mut out = String::new();
    while *pos < chars.len() {
        let ch = chars[*pos];
        if ch == '\\' && *pos + 1 < chars.len() {
            // CSS escape: hex form or literal next char.
            let mut index = *pos + 1;
            let mut hex = String::new();
            while index < chars.len() && hex.len() < 6 && chars[index].is_ascii_hexdigit() {
                hex.push(chars[index]);
                index += 1;
            }
            if !hex.is_empty() {
                if index < chars.len() && chars[index].is_whitespace() {
                    index += 1;
                }
                let value = u32::from_str_radix(&hex, 16).unwrap_or(0xfffd);
                out.push(char::from_u32(value).unwrap_or('\u{fffd}'));
                *pos = index;
            } else {
                out.push(chars[*pos + 1]);
                *pos += 2;
            }
        } else if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || (ch as u32) >= 0x80 {
            out.push(ch);
            *pos += 1;
        } else {
            break;
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn parse_compound(chars: &[char], pos: &mut usize) -> Option<Compound> {
    let mut compound = Compound::default();
    let mut any = false;
    while *pos < chars.len() {
        match chars[*pos] {
            '*' => {
                // Namespace prefix form *|tag and |tag collapse to tag.
                if chars.get(*pos + 1) == Some(&'|') {
                    *pos += 2;
                    continue;
                }
                compound.universal = true;
                any = true;
                *pos += 1;
            }
            '|' => {
                *pos += 1;
            }
            '#' => {
                *pos += 1;
                compound.id = read_ident(chars, pos);
                any = true;
            }
            '.' => {
                *pos += 1;
                if let Some(class) = read_ident(chars, pos) {
                    compound.classes.push(class);
                }
                any = true;
            }
            '[' => {
                *pos += 1;
                if let Some(attr) = parse_attr_selector(chars, pos) {
                    compound.attributes.push(attr);
                }
                any = true;
            }
            ':' => {
                *pos += 1;
                if chars.get(*pos) == Some(&':') {
                    *pos += 1;
                    let name = read_ident(chars, pos)
                        .map(|n| n.to_ascii_lowercase()).unwrap_or_default();
                    let argument = if chars.get(*pos) == Some(&'(') {
                        Some(read_parenthesized(chars, pos))
                    } else {
                        None
                    };
                    if name == "slotted" {
                        compound.pseudos.push(Pseudo::Slotted(Some(
                            parse_selector_list(argument.as_deref().unwrap_or("*")),
                        )));
                    } else {
                        // Other pseudo-elements do not match elements.
                        compound.pseudos.push(Pseudo::Never);
                    }
                    any = true;
                    continue;
                }
                let name = read_ident(chars, pos)?.to_ascii_lowercase();
                let argument = if chars.get(*pos) == Some(&'(') {
                    Some(read_parenthesized(chars, pos))
                } else {
                    None
                };
                compound.pseudos.push(parse_pseudo(&name, argument.as_deref()));
                any = true;
            }
            ch if ch.is_ascii_alphabetic() || ch == '-' || ch == '_' || ch == '\\' => {
                let tag = read_ident(chars, pos)?;
                if chars.get(*pos) == Some(&'|') {
                    // Namespace prefix: keep the local name after the bar.
                    *pos += 1;
                    continue;
                }
                compound.tag = Some(tag.to_ascii_lowercase());
                any = true;
            }
            _ => break,
        }
    }
    if any {
        Some(compound)
    } else {
        None
    }
}

fn read_parenthesized(chars: &[char], pos: &mut usize) -> String {
    // Current char is '('.
    *pos += 1;
    let start = *pos;
    let mut depth = 1i32;
    let mut quote: Option<char> = None;
    while *pos < chars.len() {
        let ch = chars[*pos];
        match quote {
            Some(q) => {
                if ch == q {
                    quote = None;
                }
            }
            None => match ch {
                '"' | '\'' => quote = Some(ch),
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        let out: String = chars[start..*pos].iter().collect();
                        *pos += 1;
                        return out;
                    }
                }
                _ => {}
            },
        }
        *pos += 1;
    }
    chars[start..].iter().collect()
}

fn parse_attr_selector(chars: &[char], pos: &mut usize) -> Option<AttrSelector> {
    skip_selector_space(chars, pos);
    let mut name = read_ident(chars, pos)?.to_ascii_lowercase();
    if chars.get(*pos) == Some(&'|') && chars.get(*pos + 1) != Some(&'=') {
        *pos += 1;
        name = read_ident(chars, pos)?.to_ascii_lowercase();
    }
    skip_selector_space(chars, pos);
    if chars.get(*pos) == Some(&']') {
        *pos += 1;
        return Some(AttrSelector {
            name,
            op: AttrOp::Exists,
            value: String::new(),
            case_insensitive: false,
        });
    }
    let op = match (chars.get(*pos), chars.get(*pos + 1)) {
        (Some('='), _) => {
            *pos += 1;
            AttrOp::Equals
        }
        (Some('~'), Some('=')) => {
            *pos += 2;
            AttrOp::Includes
        }
        (Some('|'), Some('=')) => {
            *pos += 2;
            AttrOp::DashMatch
        }
        (Some('^'), Some('=')) => {
            *pos += 2;
            AttrOp::Prefix
        }
        (Some('$'), Some('=')) => {
            *pos += 2;
            AttrOp::Suffix
        }
        (Some('*'), Some('=')) => {
            *pos += 2;
            AttrOp::Substring
        }
        _ => return None,
    };
    skip_selector_space(chars, pos);
    let value = match chars.get(*pos) {
        Some(quote @ ('"' | '\'')) => {
            let quote = *quote;
            *pos += 1;
            let mut out = String::new();
            while *pos < chars.len() && chars[*pos] != quote {
                if chars[*pos] == '\\' && *pos + 1 < chars.len() {
                    *pos += 1;
                }
                out.push(chars[*pos]);
                *pos += 1;
            }
            if *pos < chars.len() {
                *pos += 1;
            }
            out
        }
        _ => read_ident(chars, pos)?,
    };
    skip_selector_space(chars, pos);
    let mut case_insensitive = false;
    if let Some(flag) = chars.get(*pos) {
        if *flag == 'i' || *flag == 'I' {
            case_insensitive = true;
            *pos += 1;
        } else if *flag == 's' || *flag == 'S' {
            *pos += 1;
        }
    }
    skip_selector_space(chars, pos);
    if chars.get(*pos) == Some(&']') {
        *pos += 1;
    }
    Some(AttrSelector {
        name,
        op,
        value,
        case_insensitive,
    })
}

fn parse_nth(argument: &str) -> (i32, i32) {
    let text: String = argument
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();
    // Drop an "of <selector>" suffix; the subset counts all siblings.
    let text = text.split("of").next().unwrap_or("").to_string();
    match text.as_str() {
        "odd" => (2, 1),
        "even" => (2, 0),
        _ => {
            if let Some(n_at) = text.find('n') {
                let a_part = &text[..n_at];
                let a = match a_part {
                    "" | "+" => 1,
                    "-" => -1,
                    other => other.parse().unwrap_or(0),
                };
                let b = if n_at + 1 < text.len() {
                    text[n_at + 1..].parse().unwrap_or(0)
                } else {
                    0
                };
                (a, b)
            } else {
                (0, text.parse().unwrap_or(0))
            }
        }
    }
}

fn parse_pseudo(name: &str, argument: Option<&str>) -> Pseudo {
    match name {
        "root" => Pseudo::Root,
        "empty" => Pseudo::Empty,
        "first-child" => Pseudo::FirstChild,
        "last-child" => Pseudo::LastChild,
        "only-child" => Pseudo::OnlyChild,
        "first-of-type" => Pseudo::FirstOfType,
        "last-of-type" => Pseudo::LastOfType,
        "only-of-type" => Pseudo::OnlyOfType,
        "nth-child" | "nth-last-child" => {
            let arg = argument.unwrap_or("");
            if let Some(of_at) = arg.to_ascii_lowercase().rfind(" of ") {
                let (a, b) = parse_nth(arg[..of_at].trim());
                Pseudo::NthChildOf(a, b, parse_selector_list(arg[of_at + 4..].trim()),
                    name == "nth-last-child")
            } else {
                let (a, b) = parse_nth(arg);
                if name == "nth-child" { Pseudo::NthChild(a, b) }
                else { Pseudo::NthLastChild(a, b) }
            }
        }
        "scope" => Pseudo::Scope,
        "defined" => Pseudo::Defined,
        "placeholder-shown" => Pseudo::PlaceholderShown,
        "nth-of-type" => {
            let (a, b) = parse_nth(argument.unwrap_or(""));
            Pseudo::NthOfType(a, b)
        }
        "nth-last-of-type" => {
            let (a, b) = parse_nth(argument.unwrap_or(""));
            Pseudo::NthLastOfType(a, b)
        }
        "not" => Pseudo::Not(parse_selector_list(argument.unwrap_or(""))),
        "is" | "matches" => Pseudo::Is(parse_selector_list(argument.unwrap_or(""))),
        "where" => Pseudo::Where(parse_selector_list(argument.unwrap_or(""))),
        "has" => {
            let mut list = Vec::new();
            for part in split_top_level(argument.unwrap_or(""), ',') {
                let part = part.trim();
                let (combinator, rest) = if let Some(rest) = part.strip_prefix('>') {
                    (Combinator::Child, rest.trim())
                } else if let Some(rest) = part.strip_prefix('+') {
                    (Combinator::AdjacentSibling, rest.trim())
                } else if let Some(rest) = part.strip_prefix('~') {
                    (Combinator::GeneralSibling, rest.trim())
                } else {
                    (Combinator::Descendant, part)
                };
                if let Some(selector) = parse_complex_selector(rest) {
                    list.push((combinator, selector));
                }
            }
            Pseudo::Has(list)
        }
        "checked" => Pseudo::Checked,
        "disabled" => Pseudo::Disabled,
        "enabled" => Pseudo::Enabled,
        "required" => Pseudo::Required,
        "optional" => Pseudo::Optional,
        "read-only" => Pseudo::ReadOnly,
        "read-write" => Pseudo::ReadWrite,
        "link" => Pseudo::Link,
        "any-link" => Pseudo::AnyLink,
        "lang" => Pseudo::Lang(argument.unwrap_or("").trim().trim_matches('"').to_string()),
        "dir" => Pseudo::Dir(argument.unwrap_or("").trim().to_string()),
        "host" => Pseudo::Host(argument.map(|a| parse_selector_list(a))),
        "host-context" => Pseudo::HostContext(
            Some(parse_selector_list(argument.unwrap_or("")))),
        _ => Pseudo::Never,
    }
}

fn element_siblings(doc: &Document, id: NodeId) -> Vec<NodeId> {
    match doc.parent(id) {
        Some(parent) => doc
            .children(parent)
            .into_iter()
            .filter(|child| doc.is_element(*child))
            .collect(),
        None => vec![id],
    }
}

fn nth_matches(a: i32, b: i32, position: i32) -> bool {
    if a == 0 {
        return position == b;
    }
    let diff = position - b;
    diff % a == 0 && diff / a >= 0
}

fn matches_compound(doc: &Document, id: NodeId, compound: &Compound, scope: Option<NodeId>) -> bool {
    let Some(data) = doc.element(id) else {
        return false;
    };
    let tag = doc.resolve(data.name);
    if let Some(want) = &compound.tag {
        if !tag.eq_ignore_ascii_case(want) {
            return false;
        }
    }
    if let Some(want_id) = &compound.id {
        if doc.attribute(id, "id") != Some(want_id.as_str()) {
            return false;
        }
    }
    if !compound.classes.is_empty() {
        let classes: Vec<&str> = doc
            .attribute(id, "class")
            .unwrap_or("")
            .split_whitespace()
            .collect();
        if compound
            .classes
            .iter()
            .any(|class| !classes.contains(&class.as_str()))
        {
            return false;
        }
    }
    for attr in &compound.attributes {
        let actual = doc.attribute(id, &attr.name);
        let matched = match attr.op {
            AttrOp::Exists => actual.is_some(),
            _ => {
                let Some(actual) = actual else {
                    return false;
                };
                let (actual_cmp, want_cmp) = if attr.case_insensitive {
                    (actual.to_ascii_lowercase(), attr.value.to_ascii_lowercase())
                } else {
                    (actual.to_string(), attr.value.clone())
                };
                match attr.op {
                    AttrOp::Exists => true,
                    AttrOp::Equals => actual_cmp == want_cmp,
                    AttrOp::Includes => {
                        !want_cmp.is_empty()
                            && actual_cmp.split_whitespace().any(|part| part == want_cmp)
                    }
                    AttrOp::DashMatch => {
                        actual_cmp == want_cmp
                            || actual_cmp
                                .strip_prefix(&want_cmp)
                                .map(|rest| rest.starts_with('-'))
                                .unwrap_or(false)
                    }
                    AttrOp::Prefix => !want_cmp.is_empty() && actual_cmp.starts_with(&want_cmp),
                    AttrOp::Suffix => !want_cmp.is_empty() && actual_cmp.ends_with(&want_cmp),
                    AttrOp::Substring => !want_cmp.is_empty() && actual_cmp.contains(&want_cmp),
                }
            }
        };
        if !matched {
            return false;
        }
    }
    compound
        .pseudos
        .iter()
        .all(|pseudo| matches_pseudo(doc, id, pseudo, scope))
}

fn matches_pseudo(doc: &Document, id: NodeId, pseudo: &Pseudo, scope: Option<NodeId>) -> bool {
    let tag = doc.tag_name(id).unwrap_or("");
    match pseudo {
        Pseudo::Root => {
            doc.parent(id) == Some(doc.root()) && tag.eq_ignore_ascii_case("html")
        }
        Pseudo::Empty => doc.children(id).iter().all(|child| {
            matches!(
                doc.get(*child).map(|node| &node.kind),
                Some(NodeKind::Comment(_))
            )
        }),
        Pseudo::FirstChild => element_siblings(doc, id).first() == Some(&id),
        Pseudo::LastChild => element_siblings(doc, id).last() == Some(&id),
        Pseudo::OnlyChild => element_siblings(doc, id).len() == 1,
        Pseudo::FirstOfType => element_siblings(doc, id)
            .into_iter()
            .find(|sibling| doc.tag_name(*sibling) == Some(tag))
            == Some(id),
        Pseudo::LastOfType => element_siblings(doc, id)
            .into_iter()
            .rev()
            .find(|sibling| doc.tag_name(*sibling) == Some(tag))
            == Some(id),
        Pseudo::OnlyOfType => {
            element_siblings(doc, id)
                .into_iter()
                .filter(|sibling| doc.tag_name(*sibling) == Some(tag))
                .count()
                == 1
        }
        Pseudo::NthChild(a, b) => {
            let siblings = element_siblings(doc, id);
            siblings
                .iter()
                .position(|sibling| *sibling == id)
                .map(|index| nth_matches(*a, *b, index as i32 + 1))
                .unwrap_or(false)
        }
        Pseudo::NthLastChild(a, b) => {
            let siblings = element_siblings(doc, id);
            siblings
                .iter()
                .rev()
                .position(|sibling| *sibling == id)
                .map(|index| nth_matches(*a, *b, index as i32 + 1))
                .unwrap_or(false)
        }
        Pseudo::NthOfType(a, b) => {
            let same: Vec<NodeId> = element_siblings(doc, id)
                .into_iter()
                .filter(|sibling| doc.tag_name(*sibling) == Some(tag))
                .collect();
            same.iter()
                .position(|sibling| *sibling == id)
                .map(|index| nth_matches(*a, *b, index as i32 + 1))
                .unwrap_or(false)
        }
        Pseudo::NthLastOfType(a, b) => {
            let same: Vec<NodeId> = element_siblings(doc, id)
                .into_iter()
                .filter(|sibling| doc.tag_name(*sibling) == Some(tag))
                .collect();
            same.iter()
                .rev()
                .position(|sibling| *sibling == id)
                .map(|index| nth_matches(*a, *b, index as i32 + 1))
                .unwrap_or(false)
        }
        Pseudo::Not(list) => !list.iter().any(|selector| matches_complex_scoped(doc, id, selector, scope)),
        Pseudo::Is(list) | Pseudo::Where(list) => {
            list.iter().any(|selector| matches_complex_scoped(doc, id, selector, scope))
        }
        Pseudo::Has(list) => list.iter().any(|(combinator, selector)| {
            let candidates: Vec<NodeId> = match combinator {
                Combinator::Descendant => doc.descendants(id),
                Combinator::Child => doc.children(id),
                Combinator::AdjacentSibling => element_siblings(doc, id)
                    .into_iter()
                    .skip_while(|sibling| *sibling != id)
                    .nth(1)
                    .into_iter()
                    .collect(),
                Combinator::GeneralSibling => element_siblings(doc, id)
                    .into_iter()
                    .skip_while(|sibling| *sibling != id)
                    .skip(1)
                    .collect(),
            };
            candidates
                .into_iter()
                .filter(|candidate| doc.is_element(*candidate))
                .any(|candidate| matches_complex_scoped(doc, candidate, selector, scope))
        }),
        Pseudo::Checked => {
            doc.attribute(id, "checked").is_some() || doc.attribute(id, "selected").is_some()
        }
        Pseudo::Disabled => doc.attribute(id, "disabled").is_some(),
        Pseudo::Enabled => {
            matches!(
                tag,
                "button" | "input" | "select" | "textarea" | "optgroup" | "option" | "fieldset"
            ) && doc.attribute(id, "disabled").is_none()
        }
        Pseudo::Required => doc.attribute(id, "required").is_some(),
        Pseudo::Optional => {
            matches!(tag, "input" | "select" | "textarea")
                && doc.attribute(id, "required").is_none()
        }
        Pseudo::ReadOnly => {
            doc.attribute(id, "readonly").is_some()
                || !matches!(tag, "input" | "textarea")
        }
        Pseudo::ReadWrite => {
            matches!(tag, "input" | "textarea") && doc.attribute(id, "readonly").is_none()
        }
        Pseudo::Link | Pseudo::AnyLink => {
            matches!(tag, "a" | "area" | "link") && doc.attribute(id, "href").is_some()
        }
        Pseudo::Lang(want) => {
            let mut current = Some(id);
            while let Some(node) = current {
                if let Some(lang) = doc.attribute(node, "lang") {
                    return lang.eq_ignore_ascii_case(want)
                        || lang
                            .to_ascii_lowercase()
                            .starts_with(&format!("{}-", want.to_ascii_lowercase()));
                }
                current = doc.parent(node);
            }
            false
        }
        Pseudo::Dir(want) => {
            let mut current = Some(id);
            while let Some(node) = current {
                if let Some(dir) = doc.attribute(node, "dir") {
                    return dir.eq_ignore_ascii_case(want);
                }
                current = doc.parent(node);
            }
            want.eq_ignore_ascii_case("ltr")
        }
        Pseudo::Host(inner) => {
            scope == Some(id)
                && inner.as_ref().map(|list| {
                    list.iter().any(|sel| matches_complex_scoped(doc, id, sel, scope))
                }).unwrap_or(true)
        }
        Pseudo::HostContext(inner) => {
            let Some(host) = scope else { return false };
            if id != host {
                return false;
            }
            let mut current = Some(host);
            while let Some(node) = current {
                if doc.is_element(node)
                    && inner.as_ref().map(|list| {
                        list.iter().any(|sel| matches_complex(doc, node, sel))
                    }).unwrap_or(false)
                {
                    return true;
                }
                current = doc.parent(node);
            }
            false
        }
        Pseudo::Slotted(inner) => {
            let Some(host) = scope else { return false };
            doc.parent(id) == Some(host)
                && inner.as_ref().map(|list| {
                    list.iter().any(|sel| matches_complex(doc, id, sel))
                }).unwrap_or(true)
        }
        Pseudo::Scope => {
            tag.eq_ignore_ascii_case("html") || scope == Some(id)
        }
        Pseudo::Defined => true,
        Pseudo::PlaceholderShown => {
            matches!(tag, "input" | "textarea")
                && doc.attribute(id, "placeholder").is_some()
                && doc.attribute(id, "value").map(|v| v.is_empty()).unwrap_or(true)
        }
        Pseudo::NthChildOf(a, b, list, from_end) => {
            let matching: Vec<NodeId> = element_siblings(doc, id)
                .into_iter()
                .filter(|sibling| list.iter()
                    .any(|sel| matches_complex_scoped(doc, *sibling, sel, scope)))
                .collect();
            if !matching.contains(&id) {
                return false;
            }
            let position = if *from_end {
                matching.iter().rev().position(|sibling| *sibling == id)
            } else {
                matching.iter().position(|sibling| *sibling == id)
            };
            position.map(|index| nth_matches(*a, *b, index as i32 + 1)).unwrap_or(false)
        }
        Pseudo::Never => false,
    }
}

fn matches_complex(doc: &Document, id: NodeId, selector: &ComplexSelector) -> bool {
    matches_complex_scoped(doc, id, selector, None)
}

fn matches_complex_scoped(
    doc: &Document,
    id: NodeId,
    selector: &ComplexSelector,
    scope: Option<NodeId>,
) -> bool {
    matches_from(doc, id, selector, selector.compounds.len() - 1, scope)
}

fn matches_from(doc: &Document, id: NodeId, selector: &ComplexSelector, index: usize, scope: Option<NodeId>) -> bool {
    if !matches_compound(doc, id, &selector.compounds[index], scope) {
        return false;
    }
    if index == 0 {
        return true;
    }
    match selector.combinators[index - 1] {
        Combinator::Child => doc
            .parent(id)
            .filter(|parent| doc.is_element(*parent))
            .map(|parent| matches_from(doc, parent, selector, index - 1, scope))
            .unwrap_or(false),
        Combinator::Descendant => {
            let mut current = doc.parent(id);
            while let Some(parent) = current {
                if doc.is_element(parent) && matches_from(doc, parent, selector, index - 1, scope) {
                    return true;
                }
                current = doc.parent(parent);
            }
            false
        }
        Combinator::AdjacentSibling => element_siblings(doc, id)
            .into_iter()
            .take_while(|sibling| *sibling != id)
            .last()
            .map(|sibling| matches_from(doc, sibling, selector, index - 1, scope))
            .unwrap_or(false),
        Combinator::GeneralSibling => element_siblings(doc, id)
            .into_iter()
            .take_while(|sibling| *sibling != id)
            .any(|sibling| matches_from(doc, sibling, selector, index - 1, scope)),
    }
}

pub type ComputedStyleMap = HashMap<NodeId, BTreeMap<String, String>>;

/// Internal cascade representation: layout reads only ordinary properties,
/// and inherited custom values are shared by immutable map identity until
/// a winning declaration actually changes one. Public style APIs expand
/// these maps only when their callers require the expanded form.
pub(crate) type CustomStyle = std::rc::Rc<BTreeMap<String, String>>;
pub(crate) struct CascadedStyles {
    pub ordinary: ComputedStyleMap,
    pub custom: HashMap<NodeId, CustomStyle>,
}
impl CascadedStyles {
    fn expanded(mut self) -> ComputedStyleMap {
        for (node,style) in &mut self.ordinary {
            if let Some(custom)=self.custom.get(node) { style.extend(custom.iter().map(|(k,v)|(k.clone(),v.clone()))); }
        }
        self.ordinary
    }
}

/// Bounded single-cascade cache of exact custom-property changes. Base
/// identities remain rooted in the cascade's computed/reset maps until
/// completion, and a key includes every changed property and value.
/// Large root themes and unique attacker-controlled declarations can
/// bypass the cache without changing cascade semantics.
#[derive(Default)]
struct CustomDeltaCache {
    entries: HashMap<(usize,Vec<(String,String)>),CustomStyle>,
    key_bytes: usize,
}
impl CustomDeltaCache {
    const MAX_ENTRIES:usize=2048;
    const MAX_KEY_BYTES:usize=2*1024*1024;
    const MAX_DELTA_BYTES:usize=64*1024;
    const MAX_DELTA_PAIRS:usize=64;
    fn apply(&mut self,base:&CustomStyle,delta:&[(&String,&String)])->CustomStyle {
        if delta.is_empty(){return base.clone();}
        let bytes=delta.iter().fold(0usize,|sum,(p,v)|sum.saturating_add(p.len()).saturating_add(v.len()));
        let key=if delta.len()<=Self::MAX_DELTA_PAIRS && bytes<=Self::MAX_DELTA_BYTES {
            Some((CustomStyle::as_ptr(base) as usize,delta.iter().map(|(p,v)|((*p).clone(),(*v).clone())).collect::<Vec<_>>()))
        }else{None};
        if let Some(found)=key.as_ref().and_then(|key|self.entries.get(key)){return found.clone();}
        let mut values=(**base).clone();
        values.extend(delta.iter().map(|(p,v)|((*p).clone(),(*v).clone())));
        let result=CustomStyle::new(values);
        if let Some(key)=key {
            if self.entries.len()<Self::MAX_ENTRIES && self.key_bytes.saturating_add(bytes)<=Self::MAX_KEY_BYTES {
                self.key_bytes+=bytes;self.entries.insert(key,result.clone());
            }
        }
        result
    }
}

const INHERITED: &[&str] = &[
    "color", "font-family", "font-size", "font-style", "font-weight",
    "font-variant", "font-stretch", "line-height", "visibility", "pointer-events",
    "text-align", "text-indent", "text-transform", "letter-spacing",
    "word-spacing", "white-space", "cursor", "direction", "list-style-type",
    "list-style-position", "list-style-image", "border-collapse",
    "border-spacing", "caption-side", "empty-cells", "quotes", "orphans",
    "widows", "tab-size", "hyphens", "overflow-wrap", "word-break",
    "text-shadow", "caret-color", "accent-color", "color-scheme",
    "writing-mode", "text-orientation", "line-break", "ruby-position",
    "font-kerning", "font-variant-ligatures", "font-feature-settings",
];

fn ua_display(tag: &str) -> &'static str {
    match tag {
        "area" | "base" | "basefont" | "datalist" | "head" | "link" | "meta" | "noembed"
        | "noframes" | "param" | "rp" | "script" | "style" | "template" | "title" => "none",
        "slot" | "selectedcontent" => "contents",
        "address" | "article" | "aside" | "blockquote" | "body" | "center" | "dd" | "details"
        | "dialog" | "dir" | "div" | "dl" | "dt" | "fieldset" | "figcaption" | "figure"
        | "footer" | "form" | "frameset" | "frame" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "header" | "hgroup"
        | "hr" | "html" | "legend" | "listing" | "main" | "menu" | "nav" | "ol" | "p" | "pre"
        | "search" | "section" | "ul" => "block",
        "summary" => "list-item",
        "li" => "list-item",
        "table" => "table",
        "caption" => "table-caption",
        "colgroup" => "table-column-group",
        "col" => "table-column",
        "thead" => "table-header-group",
        "tbody" => "table-row-group",
        "tfoot" => "table-footer-group",
        "tr" => "table-row",
        "td" | "th" => "table-cell",
        "button" | "input" | "select" | "textarea" | "img" | "video" | "canvas" | "iframe"
        | "embed" | "object" => "inline-block",
        _ => "inline",
    }
}

/// Computed property set always materialized and transferred.
pub const CORE_PROPERTIES: &[&str] = &[
    "display", "visibility", "opacity", "position", "top", "right",
    "bottom", "left", "inset", "color", "background-color",
    "background-image", "background-position", "background-size",
    "background-repeat", "font-size", "font-family", "font-weight",
    "font-style", "font-variant", "line-height", "text-align",
    "text-decoration-line", "text-transform", "letter-spacing",
    "word-spacing", "white-space", "vertical-align", "width", "height",
    "min-width", "min-height", "max-width", "max-height", "margin",
    "margin-top", "margin-right", "margin-bottom", "margin-left",
    "padding", "padding-top", "padding-right", "padding-bottom",
    "padding-left", "border-top-width", "border-right-width",
    "border-bottom-width", "border-left-width", "border-top-style",
    "border-right-style", "border-bottom-style", "border-left-style",
    "border-top-color", "border-right-color", "border-bottom-color",
    "border-left-color", "border-radius", "box-sizing", "overflow",
    "overflow-x", "overflow-y", "z-index", "float", "clear", "cursor",
    "direction", "flex-direction", "flex-wrap", "flex-grow",
    "flex-shrink", "flex-basis", "justify-content", "align-items",
    "align-content", "align-self", "order", "gap", "row-gap",
    "column-gap", "grid-template-columns", "grid-template-rows",
    "grid-template-areas", "grid-area", "grid-column", "grid-row",
    "grid-column-start", "grid-column-end", "grid-row-start", "grid-row-end",
    "justify-self", "writing-mode", "text-orientation", "direction",
    "column-count", "column-width", "column-span", "column-fill",
    "column-rule-width", "column-rule-style", "column-rule-color",
    "break-inside", "break-before", "break-after",
    "list-style-type", "border-collapse", "table-layout", "transform",
    "transform-origin", "transition-property", "animation-name",
    "pointer-events", "user-select", "object-fit", "aspect-ratio",
    "content", "box-shadow", "text-shadow", "outline-width",
    "font-kerning", "font-variant-ligatures", "font-feature-settings",
    "unicode-bidi", "perspective", "perspective-origin",
    "transform-style", "backface-visibility",
    "outline-style", "outline-color",
];

pub(crate) fn initial_value(property: &str, tag: &str) -> Option<String> {
    Some(
        match property {
            "display" => ua_display(tag),
            "visibility" => "visible",
            "opacity" => "1",
            "position" => "static",
            "top" | "right" | "bottom" | "left" | "inset" => "auto",
            "color" => "rgb(0, 0, 0)",
            "background-color" => "rgba(0, 0, 0, 0)",
            "background-image" => "none",
            "background-position" => "0% 0%",
            "background-size" => "auto",
            "background-repeat" => "repeat",
            "font-size" => "16px",
            "font-family" => "serif",
            "font-weight" => "400",
            "font-style" | "font-variant" => "normal",
            "font-stretch" => "100%",
            "line-height" => "normal",
            "text-align" => "start",
            "text-indent" => "0px",
            "text-transform" | "text-decoration-line" => "none",
            "letter-spacing" | "word-spacing" => "normal",
            "white-space" => "normal",
            "vertical-align" => "baseline",
            "width" | "height" | "min-width" | "min-height" => "auto",
            "max-width" | "max-height" => "none",
            "margin" | "padding" | "margin-top" | "margin-right" | "margin-bottom"
            | "margin-left" | "padding-top" | "padding-right" | "padding-bottom"
            | "padding-left" => "0px",
            "border-top-width" | "border-right-width" | "border-bottom-width"
            | "border-left-width" | "outline-width" => "medium",
            "border-top-style" | "border-right-style" | "border-bottom-style"
            | "border-left-style" | "outline-style" => "none",
            "border-top-color" | "border-right-color" | "border-bottom-color"
            | "border-left-color" | "outline-color" => "currentcolor",
            "border-radius" => "0px",
            "box-sizing" => "content-box",
            "overflow" | "overflow-x" | "overflow-y" => "visible",
            "z-index" => "auto",
            "float" | "clear" => "none",
            "cursor" => "auto",
            "direction" => "ltr",
            "flex-direction" => "row",
            "flex-wrap" => "nowrap",
            "flex-grow" => "0",
            "flex-shrink" => "1",
            "flex-basis" => "auto",
            "justify-content" | "align-content" => "normal",
            "align-items" | "align-self" => "normal",
            "order" => "0",
            "gap" | "row-gap" | "column-gap" => "normal",
            "grid-template-columns" | "grid-template-rows" | "grid-template-areas" => "none",
            "grid-area" | "grid-column" | "grid-row" | "grid-column-start"
            | "grid-column-end" | "grid-row-start" | "grid-row-end" => "auto",
            "justify-self" => "auto",
            "column-count" | "column-width" => "auto",
            "column-span" => "none",
            "column-fill" => "balance",
            "column-rule-width" => "medium",
            "column-rule-style" => "none",
            "column-rule-color" => "currentcolor",
            "break-inside" | "break-before" | "break-after" => "auto",
            "list-style-type" => "disc",
            "list-style-position" => "outside",
            "list-style-image" => "none",
            "border-collapse" => "separate",
            "border-spacing" => "0px",
            "table-layout" => "auto",
            "caption-side" => "top",
            "empty-cells" => "show",
            "transform" => "none",
            "transform-origin" => "50% 50%",
            "transition-property" => "all",
            "animation-name" => "none",
            "pointer-events" => "auto",
            "user-select" => "auto",
            "object-fit" => "fill",
            "aspect-ratio" => "auto",
            "content" => "normal",
            "box-shadow" | "text-shadow" => "none",
            "quotes" => "auto",
            "orphans" | "widows" => "2",
            "tab-size" => "8",
            "hyphens" => "manual",
            "overflow-wrap" | "word-break" | "line-break" => "normal",
            "caret-color" | "accent-color" => "auto",
            "color-scheme" => "normal",
            "writing-mode" => "horizontal-tb",
            "text-orientation" => "mixed",
            "ruby-position" => "alternate",
            "font-kerning" => "auto",
            "font-variant-ligatures" => "normal",
            "font-feature-settings" => "normal",
            "unicode-bidi" => "normal",
            "perspective" => "none",
            "perspective-origin" => "50% 50%",
            "transform-style" => "flat",
            "backface-visibility" => "visible",
            _ => return None,
        }
        .to_string(),
    )
}

#[derive(Clone)]
struct CascadeValue {
    value: String,
    rank: (u8, i64, u32, u32, u32, usize),
}

struct PropertyRegistration {
    inherits: bool,
    initial: Option<String>,
}

/// @property registrations from all sheets (later wins).
fn parse_property_registrations(
    sheets: &[(Option<NodeId>, String)],
) -> BTreeMap<String, PropertyRegistration> {
    let mut out = BTreeMap::new();
    for (_, css) in sheets {
        let cleaned = strip_comments(css);
        let mut rest = cleaned.as_str();
        while let Some(at) = rest.find("@property") {
            rest = &rest[at + "@property".len()..];
            let Some(open) = rest.find('{') else { break };
            let name = rest[..open].trim().to_string();
            let Some(close) = rest[open..].find('}') else { break };
            let block = &rest[open + 1..open + close];
            rest = &rest[open + close + 1..];
            if !name.starts_with("--") {
                continue;
            }
            let mut registration = PropertyRegistration { inherits: true, initial: None };
            for declaration in parse_declaration_block(block) {
                match declaration.property.as_str() {
                    "inherits" => {
                        registration.inherits = declaration.value.trim() != "false";
                    }
                    "initial-value" => {
                        registration.initial = Some(declaration.value.trim().to_string());
                    }
                    _ => {}
                }
            }
            out.insert(name, registration);
        }
    }
    out
}

/// Compute styles for every element: UA defaults, author rules from
/// style elements in document order, inline style, inheritance, and
/// custom property substitution.
pub fn compute_document_styles(doc: &Document) -> ComputedStyleMap {
    compute_document_styles_with(doc, None)
}

/// Like compute_document_styles, but author sheets come from the caller
/// in document order (style elements plus host-resolved external
/// sheets interleaved). None means style elements only.
pub fn compute_document_styles_with(
    doc: &Document,
    sheets: Option<&[String]>,
) -> ComputedStyleMap {
    match sheets {
        Some(sheets) => compute_document_styles_scoped(
            doc,
            sheets.iter().map(|css| (None, css.clone())).collect(),
        ),
        None => {
            let mut scoped: Vec<(Option<NodeId>, String)> = Vec::new();
            for id in doc.descendants(doc.root()) {
                if doc.tag_name(id) == Some("style") {
                    scoped.push((doc.shadow_host(id), doc.text_content(id)));
                }
            }
            compute_document_styles_scoped(doc, scoped)
        }
    }
}

/// Index on one *mandatory* simple selector in each selector's subject
/// (rightmost compound). This is a pruning step only; matches, specificity,
/// scope checks and cascade ranking still use the complete original rule.
/// A selector with no exact mandatory key is always considered. Rule lists
/// may have multiple keys; candidates are deduplicated in original order.
#[derive(Default)]
struct RuleIndex<'a> {
    ids: HashMap<&'a str, Vec<usize>>,
    classes: HashMap<&'a str, Vec<usize>>,
    tags: HashMap<String, Vec<usize>>,
    attrs: HashMap<&'a str, Vec<usize>>,
    unkeyed: Vec<usize>,
}

impl<'a> RuleIndex<'a> {
    fn new(rules: &'a [Rule]) -> Self {
        let mut index = Self::default();
        for (i, rule) in rules.iter().enumerate() {
            for selector in &rule.selectors {
                let Some(subject) = selector.compounds.last() else {
                    index.unkeyed.push(i);
                    continue;
                };
                if let Some(id) = &subject.id {
                    index.ids.entry(id).or_default().push(i);
                } else if let Some(class) = subject.classes.first() {
                    index.classes.entry(class).or_default().push(i);
                } else if let Some(tag) = &subject.tag {
                    index.tags.entry(tag.to_ascii_lowercase()).or_default().push(i);
                } else if let Some(attr) = subject.attributes.first() {
                    index.attrs.entry(&attr.name).or_default().push(i);
                } else {
                    index.unkeyed.push(i);
                }
            }
        }
        index
    }

    fn candidates(&self, doc: &Document, id: NodeId, tag: &str) -> Vec<usize> {
        let mut candidates = self.unkeyed.clone();
        if let Some(value) = doc.attribute(id, "id") {
            if let Some(rules) = self.ids.get(value) { candidates.extend_from_slice(rules); }
        }
        if !self.classes.is_empty() {
            for class in doc.attribute(id, "class").unwrap_or("").split_whitespace() {
                if let Some(rules) = self.classes.get(class) { candidates.extend_from_slice(rules); }
            }
        }
        if let Some(rules) = self.tags.get(tag) { candidates.extend_from_slice(rules); }
        if !self.attrs.is_empty() {
            if let Some(data) = doc.element(id) {
                for attr in &data.attributes {
                    if let Some(rules) = self.attrs.get(doc.resolve(attr.name)) {
                        candidates.extend_from_slice(rules);
                    }
                }
            }
        }
        candidates.sort_unstable();
        candidates.dedup();
        candidates
    }
}

/// Sheets carry their shadow scope: None for document sheets,
/// Some(host) for style elements inside that host's shadow tree.
/// Document rules never match inside a shadow tree; shadow rules
/// match inside it plus :host and ::slotted targets.
pub fn compute_document_styles_scoped(
    doc: &Document,
    sheets: Vec<(Option<NodeId>, String)>,
) -> ComputedStyleMap {
    compute_document_styles_scoped_with_viewport(doc,sheets,Viewport::default())
}

/// Resolve inherited font-relative values in the actual layout viewport.
pub fn compute_document_styles_scoped_with_viewport(
    doc: &Document,
    sheets: Vec<(Option<NodeId>, String)>,
    viewport: Viewport,
) -> ComputedStyleMap {
    compute_document_styles_scoped_shared(doc,sheets,viewport).expanded()
}

pub(crate) fn compute_document_styles_scoped_shared(
    doc: &Document,
    sheets: Vec<(Option<NodeId>, String)>,
    viewport: Viewport,
) -> CascadedStyles {
    #[cfg(target_arch = "wasm32")]
    {
        // A private WASM layout instance can reuse parsed sheets during
        // a single engine lifecycle. The key includes order, exact CSS,
        // and shadow scope IDs (which can change when the arena changes).
        // Media predicates depend on the viewport, so it also forms part
        // of the private parsed cache key. No computed
        // styles, DOM, or geometry are cached.
        return PARSED_SHEETS.with(|cell| {
            let mut cache = cell.borrow_mut();
            if let Some(parsed) = cache.as_ref() {
                if parsed.sheets == sheets && parsed.viewport == viewport {
                    return compute_parsed_styles(doc, parsed, true, viewport);
                }
            }
            // Drop old entry before parsing so repeated replacements
            // don't retain a sequence of large parsed sheets.
            *cache = None;
            let parsed = ParsedStyles::new(sheets,viewport);
            let result = compute_parsed_styles(doc, &parsed, true, viewport);
            if parsed.sheets.len() <= 256 &&
                parsed.sheets.iter().fold(0usize, |len, (_, css)| len.saturating_add(css.len())) <= 2 * 1024 * 1024 &&
                parsed.rules.len() <= 16_384
            {
                *cache = Some(parsed);
            }
            result
        });
    }
    #[cfg(not(target_arch = "wasm32"))]
    compute_parsed_styles(doc, &ParsedStyles::new(sheets,viewport), true, viewport)
}

struct ParsedStyles {
    #[cfg(target_arch = "wasm32")]
    sheets: Vec<(Option<NodeId>, String)>,
    #[cfg(target_arch = "wasm32")]
    viewport: Viewport,
    rules: Vec<Rule>,
    registered: BTreeMap<String, PropertyRegistration>,
}

impl ParsedStyles {
    fn new(sheets: Vec<(Option<NodeId>, String)>,viewport:Viewport) -> Self {
        let mut rules = Vec::new();
        let mut layers = Vec::new();
        for (scope, css) in &sheets {
            let mut parsed = parse_stylesheet_layered_viewport(css, rules.len(), &mut layers,viewport);
            for rule in parsed.iter_mut() {
                rule.scope = *scope;
            }
            rules.extend(parsed);
        }
        let registered = parse_property_registrations(&sheets);
        Self {
            #[cfg(target_arch = "wasm32")]
            sheets,
            #[cfg(target_arch = "wasm32")]
            viewport,
            rules,
            registered,
        }
    }
}

#[cfg(target_arch = "wasm32")]
thread_local! {
    static PARSED_SHEETS: std::cell::RefCell<Option<ParsedStyles>> =
        const { std::cell::RefCell::new(None) };
}

fn compute_styles_scoped_impl(
    doc: &Document,
    sheets: Vec<(Option<NodeId>, String)>,
    indexed: bool,
    viewport: Viewport,
) -> ComputedStyleMap {
    compute_parsed_styles(doc, &ParsedStyles::new(sheets,viewport), indexed, viewport).expanded()
}

fn compute_parsed_styles(
    doc: &Document,
    parsed: &ParsedStyles,
    indexed: bool,
    viewport: Viewport,
) -> CascadedStyles {
    let rules = &parsed.rules;
    let registered = &parsed.registered;
    let rule_index = RuleIndex::new(rules);
    let mut computed: ComputedStyleMap = HashMap::new();
    let mut computed_custom: HashMap<NodeId, CustomStyle> = HashMap::new();
    let custom_initial=CustomStyle::new(registered.iter().filter_map(|(k,r)|r.initial.as_ref().map(|v|(k.clone(),v.clone()))).collect());
    let non_inherited:Vec<_>=registered.iter().filter(|(_,r)|!r.inherits).collect();
    let reset_registered=!non_inherited.is_empty();
    let mut custom_bases: HashMap<usize,CustomStyle> = HashMap::new();
    let mut custom_deltas=CustomDeltaCache::default();
    // Initial styles are independent of document state except for the tag.
    // Cache only within this layout call. Do not retain tenant DOM/CSS.
    let mut initial_by_tag: HashMap<String, BTreeMap<String, String>> = HashMap::new();
    let mut root_font_size = 16.0;
    // Descendants are in document order, parents before children, which
    // is what inheritance needs.
    for id in doc.descendants(doc.root()) {
        if !doc.is_element(id) {
            continue;
        }
        let tag = doc.tag_name(id).unwrap_or("").to_ascii_lowercase();
        let mut winners: HashMap<String, CascadeValue> = HashMap::new();
        let mut consider = |declaration: &Declaration, rank: (u8, i64, u32, u32, u32, usize)| {
            let entry = winners.entry(declaration.property.clone());
            match entry {
                std::collections::hash_map::Entry::Vacant(slot) => {
                    slot.insert(CascadeValue {
                        value: declaration.value.clone(),
                        rank,
                    });
                }
                std::collections::hash_map::Entry::Occupied(mut slot) => {
                    if rank >= slot.get().rank {
                        slot.insert(CascadeValue {
                            value: declaration.value.clone(),
                            rank,
                        });
                    }
                }
            }
        };
        // UA / presentational hints at the lowest rank: hidden,
        // closed details/dialog/popover, input type=hidden, dir.
        let mut hints: Vec<(&str, &str)> = Vec::new();
        if doc.attribute(id, "hidden").is_some() {
            hints.push(("display", "none"));
        }
        if tag == "dialog" && doc.attribute(id, "open").is_none() {
            hints.push(("display", "none"));
        }
        if doc.attribute(id, "popover").is_some() {
            hints.push(("display", "none"));
        }
        if tag == "input"
            && doc.attribute(id, "type").map(|t| t.eq_ignore_ascii_case("hidden")).unwrap_or(false)
        {
            hints.push(("display", "none"));
        }
        if let Some(parent) = doc.parent(id) {
            if doc.tag_name(parent) == Some("details")
                && doc.attribute(parent, "open").is_none()
                && tag != "summary"
            {
                hints.push(("display", "none"));
            }
        }
        match doc.attribute(id, "dir").map(|d| d.to_ascii_lowercase()).as_deref() {
            Some("rtl") => {
                hints.push(("direction", "rtl"));
                hints.push(("unicode-bidi", "isolate"));
            }
            Some("ltr") => {
                hints.push(("direction", "ltr"));
                hints.push(("unicode-bidi", "isolate"));
            }
            Some("auto") => hints.push(("unicode-bidi", "isolate")),
            _ => {}
        }
        if tag == "bdi" {
            hints.push(("unicode-bidi", "isolate"));
        }
        if tag == "bdo" {
            hints.push(("unicode-bidi", "isolate-override"));
        }
        for (property, value) in hints {
            consider(
                &Declaration {
                    property: property.to_string(),
                    value: value.to_string(),
                    important: false,
                },
                (0, 0, 0, 0, 0, 0),
            );
        }
        let shadow_host = doc.shadow_host(id);
        let parent_id = doc.parent(id);
        let candidates = if indexed {
            rule_index.candidates(doc, id, &tag)
        } else {
            (0..rules.len()).collect()
        };
        for i in candidates {
            let rule = &rules[i];
            let applicable = match rule.scope {
                None => shadow_host.is_none(),
                Some(host) => id == host || shadow_host == Some(host) || parent_id == Some(host),
            };
            if !applicable {
                continue;
            }
            if let Some((roots, limit)) = &rule.scope_selector {
                let mut current = Some(id);
                let mut in_scope = false;
                while let Some(node) = current {
                    if node != id {
                        if let Some(limit) = limit {
                            if doc.is_element(node)
                                && limit.iter().any(|sel| matches_complex(doc, node, sel))
                            {
                                break;
                            }
                        }
                    }
                    if doc.is_element(node)
                        && roots.iter().any(|sel| matches_complex(doc, node, sel))
                    {
                        in_scope = true;
                        break;
                    }
                    current = doc.parent(node);
                }
                if !in_scope {
                    continue;
                }
            }
            let best = rule
                .selectors
                .iter()
                .filter(|selector| {
                    // Host itself only via :host in the last compound;
                    // light children only via ::slotted there.
                    if let Some(host) = rule.scope {
                        let last = selector.compounds.last();
                        let has_host = last.map(|c| c.pseudos.iter()
                            .any(|p| matches!(p, Pseudo::Host(_) | Pseudo::HostContext(_))))
                            .unwrap_or(false);
                        let has_slotted = last.map(|c| c.pseudos.iter()
                            .any(|p| matches!(p, Pseudo::Slotted(_))))
                            .unwrap_or(false);
                        if id == host && !has_host {
                            return false;
                        }
                        if parent_id == Some(host)
                            && shadow_host.is_none() && !has_slotted
                        {
                            return false;
                        }
                    }
                    matches_complex_scoped(doc, id, selector, rule.scope)
                })
                .map(|selector| selector.specificity())
                .max();
            if let Some(specificity) = best {
                for declaration in &rule.declarations {
                    let origin = if declaration.important { 3 } else { 1 };
                    // Layer order: normal declarations, unlayered
                    // wins, later layer beats earlier. Important
                    // reverses: earlier layer wins, unlayered last.
                    let layer_score: i64 = match (declaration.important, rule.layer) {
                        (false, None) => 10_000,
                        (false, Some(index)) => index as i64,
                        (true, None) => -10_000,
                        (true, Some(index)) => -(index as i64),
                    };
                    consider(
                        declaration,
                        (
                            origin,
                            layer_score,
                            specificity.0,
                            specificity.1,
                            specificity.2,
                            rule.order,
                        ),
                    );
                }
            }
        }
        if let Some(inline) = doc.attribute(id, "style") {
            for (index, declaration) in parse_declarations(inline).iter().enumerate() {
                let origin = if declaration.important { 4 } else { 2 };
                consider(declaration, (origin, 0, 0, 0, 0, index));
            }
        }

        let parent_node = {
            let mut current = doc.parent(id);
            let mut found = None;
            while let Some(parent) = current {
                if computed.contains_key(&parent) { found = Some(parent); break; }
                current = doc.parent(parent);
            }
            found
        };
        let parent_style=parent_node.and_then(|p|computed.get(&p));

        // Reset registered non-inherited values to their initial values,
        // then inherit everything else. Cache the reset base by immutable
        // parent map identity for only this cascade. All maps remain rooted
        // through computed_custom until the cascade completes.
        let parent_custom=parent_node.and_then(|p|computed_custom.get(&p));
        let custom_base=match parent_custom {
            Some(parent) if !reset_registered=>parent.clone(),
            Some(parent)=>custom_bases.entry(CustomStyle::as_ptr(parent) as usize).or_insert_with(||{
                // Initial values of inherited registrations are already
                // present in the parent's map. Inspect only non-inherited
                // registrations; the common already-reset map needs no
                // full theme clone or equality scan.
                if !non_inherited.iter().any(|(p,r)|parent.get(*p)!=r.initial.as_ref()) {
                    return parent.clone();
                }
                let mut base=(**parent).clone();
                for (p,r) in &non_inherited {
                    if let Some(value)=&r.initial {base.insert((*p).clone(),value.clone());}
                    else {base.remove(*p);}
                }
                CustomStyle::new(base)
            }).clone(),
            None=>custom_initial.clone(),
        };
        let mut delta:Vec<_>=winners.iter().filter(|(p,w)|p.starts_with("--")&&custom_base.get(*p)!=Some(&w.value))
            .map(|(p,w)|(p,&w.value)).collect();
        delta.sort_unstable_by(|(a,_),(b,_)|a.cmp(b));
        let custom=custom_deltas.apply(&custom_base,&delta);
        if reset_registered {
            let any_local=delta.iter().any(|(p,_)|registered.get(*p).is_some_and(|r|!r.inherits));
            let any_inherited=delta.iter().any(|(p,_)|registered.get(*p).is_none_or(|r|r.inherits));
            // If every change is non-inherited, its projection for the
            // next child is exactly the previous base. If no change is
            // non-inherited, the new map is already projected. A mixed
            // change takes the general reset path lazily on first use.
            let projected=if !any_local {Some(custom.clone())}
                else if !any_inherited {Some(custom_base.clone())} else {None};
            if let Some(projected)=projected {
                custom_bases.entry(CustomStyle::as_ptr(&custom) as usize).or_insert(projected);
            }
        }

        // Most properties have no author declaration. Clone a precomputed
        // initial map instead of scanning an expanding property vector and
        // normalizing the same initial value hundreds of times per element.
        // Inheritance and all winners are still evaluated for every node.
        let mut style = initial_by_tag.entry(tag.clone()).or_insert_with(|| {
            INHERITED.iter().chain(CORE_PROPERTIES).filter_map(|property|
                initial_value(property, &tag).map(|v|
                    ((*property).to_string(), normalize_value(property, &v))))
                .collect()
        }).clone();
        if let Some(parent) = parent_style {
            for property in INHERITED {
                if let Some(value) = parent.get(*property) {
                    style.insert((*property).to_string(), normalize_value(property, value));
                }
            }
        }
        for (property, winner) in &winners {
            if property.starts_with("--") { continue; }
            let substituted = substitute_vars(&winner.value, &custom, 0);
            let resolved = resolve_keyword(property, &substituted, parent_style, &tag);
            if let Some(value) = resolved {
                style.insert(property.clone(), normalize_value(property, &value));
            } else {
                style.remove(property);
            }
        }
        if style.get("background-color").is_some_and(|v|v.eq_ignore_ascii_case("currentcolor")) {
            if let Some(color)=style.get("color").cloned() { style.insert("background-color".into(),color); }
        }
        // CSS font-size computes to an absolute length. Inheriting the raw
        // authored percentage or em repeats scaling on every descendant:
        // html{font-size:62.5%} must yield 10px at every inheriting depth,
        // not 10px, 6.25px, 3.9px, ... . Resolve relative lengths exactly
        // once here, before this map becomes a child's inherited style.
        let parent_fs = parent_style.as_ref().and_then(|p| p.get("font-size"))
            .and_then(|v| v.strip_suffix("px"))
            .and_then(|v| v.parse::<f64>().ok()).unwrap_or(16.0);
        let fs = match style.get("font-size").map(|s| s.trim().to_ascii_lowercase()).as_deref().unwrap_or("medium") {
            "xx-small"=>9.0, "x-small"=>10.0, "small"=>13.0, "medium"=>16.0,
            "large"=>18.0, "x-large"=>24.0,"xx-large"=>32.0,"xxx-large"=>48.0,
            "smaller"=>parent_fs/1.2,"larger"=>parent_fs*1.2,
            raw=>resolve_css_length(raw,Some(parent_fs),parent_fs,root_font_size,viewport)
                .filter(|v|v.is_finite()&&*v>=0.0).unwrap_or(parent_fs),
        };
        style.insert("font-size".into(),format!("{fs}px"));
        if doc.parent(id)==Some(doc.root()) { root_font_size=fs; }
        // Unitless line-height is inherited as a multiplier, while a length
        // or percentage is inherited as the computed absolute length.
        if let Some(raw)=style.get("line-height") {
            if raw!="normal"&&raw.parse::<f64>().is_err() {
                if let Some(px)=resolve_css_length(raw,Some(fs),fs,root_font_size,viewport)
                    .filter(|v| v.is_finite()&&*v>=0.0) {
                    style.insert("line-height".into(),format!("{px}px"));
                }
            }
        }
        // Box shorthand reads back as the four sides joined when uniform.
        for base in ["margin", "padding"] {
            if !style.contains_key(base) {
                let sides: Vec<Option<String>> = ["top", "right", "bottom", "left"]
                    .iter()
                    .map(|side| style.get(&format!("{base}-{side}")).cloned())
                    .collect();
                if sides.iter().all(|side| side.is_some()) {
                    let values: Vec<String> =
                        sides.into_iter().map(|side| side.unwrap()).collect();
                    let shorthand = if values.iter().all(|value| *value == values[0]) {
                        values[0].clone()
                    } else {
                        values.join(" ")
                    };
                    style.insert(base.to_string(), shorthand);
                } else {
                    style.insert(base.to_string(), "0px".to_string());
                }
            }
        }
        computed.insert(id, style);
        computed_custom.insert(id,custom);
    }
    CascadedStyles {ordinary:computed,custom:computed_custom}
}

fn resolve_keyword(
    property: &str,
    value: &str,
    parent: Option<&BTreeMap<String, String>>,
    tag: &str,
) -> Option<String> {
    match value.trim().to_ascii_lowercase().as_str() {
        "inherit" => parent
            .and_then(|parent| parent.get(property).cloned())
            .or_else(|| initial_value(property, tag)),
        "initial" => initial_value(property, tag),
        "unset" | "revert" => {
            if INHERITED.contains(&property) {
                parent
                    .and_then(|parent| parent.get(property).cloned())
                    .or_else(|| initial_value(property, tag))
            } else {
                initial_value(property, tag)
            }
        }
        _ => Some(value.trim().to_string()),
    }
}

fn substitute_vars(value: &str, custom: &BTreeMap<String, String>, depth: usize) -> String {
    if depth > 16 || !value.contains("var(") {
        return value.to_string();
    }
    let mut out = String::new();
    let mut rest = value;
    while let Some(at) = rest.find("var(") {
        out.push_str(&rest[..at]);
        let tail = &rest[at + 4..];
        let Some(close) = matching_paren(tail) else {
            out.push_str(&rest[at..]);
            return out;
        };
        let inner = &tail[..close];
        let (name, fallback) = match inner.split_once(',') {
            Some((name, fallback)) => (name.trim(), Some(fallback.trim())),
            None => (inner.trim(), None),
        };
        let replacement = custom
            .get(name)
            .cloned()
            .or_else(|| fallback.map(|fallback| fallback.to_string()))
            .unwrap_or_default();
        out.push_str(&substitute_vars(&replacement, custom, depth + 1));
        rest = &tail[close + 1..];
    }
    out.push_str(rest);
    out
}

fn matching_paren(input: &str) -> Option<usize> {
    let mut depth = 1i32;
    for (index, ch) in input.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return Some(index);
                }
            }
            _ => {}
        }
    }
    None
}

fn normalize_value(property: &str, value: &str) -> String {
    let value = value.trim();
    if property == "color" || property == "background-color" || property.ends_with("-color") {
        if let Some(rgb) = parse_color(value) {
            return rgb;
        }
    }
    if property == "font-weight" {
        return match value.to_ascii_lowercase().as_str() {
            "normal" => "400".to_string(),
            "bold" => "700".to_string(),
            _ => value.to_string(),
        };
    }
    value.to_string()
}

fn parse_color(value: &str) -> Option<String> {
    let lower = value.trim().to_ascii_lowercase();
    if lower.starts_with("rgb") {
        return Some(lower);
    }
    if let Some(hex) = lower.strip_prefix('#') {
        let expanded = if hex.len() == 3 {
            hex.chars().flat_map(|c| [c, c]).collect::<String>()
        } else {
            hex.to_string()
        };
        if expanded.len() == 6 && expanded.chars().all(|c| c.is_ascii_hexdigit()) {
            let r = u8::from_str_radix(&expanded[0..2], 16).ok()?;
            let g = u8::from_str_radix(&expanded[2..4], 16).ok()?;
            let b = u8::from_str_radix(&expanded[4..6], 16).ok()?;
            return Some(format!("rgb({r}, {g}, {b})"));
        }
        return None;
    }
    let rgb = match lower.as_str() {
        "black" => (0, 0, 0),
        "white" => (255, 255, 255),
        "red" => (255, 0, 0),
        "green" => (0, 128, 0),
        "blue" => (0, 0, 255),
        "yellow" => (255, 255, 0),
        "orange" => (255, 165, 0),
        "purple" => (128, 0, 128),
        "pink" => (255, 192, 203),
        "brown" => (165, 42, 42),
        "gray" | "grey" => (128, 128, 128),
        "silver" => (192, 192, 192),
        "maroon" => (128, 0, 0),
        "olive" => (128, 128, 0),
        "lime" => (0, 255, 0),
        "aqua" | "cyan" => (0, 255, 255),
        "teal" => (0, 128, 128),
        "navy" => (0, 0, 128),
        "fuchsia" | "magenta" => (255, 0, 255),
        "transparent" => return Some("rgba(0, 0, 0, 0)".to_string()),
        _ => return None,
    };
    Some(format!("rgb({}, {}, {})", rgb.0, rgb.1, rgb.2))
}

pub fn namespace_is_html(doc: &Document, id: NodeId) -> bool {
    doc.element(id)
        .map(|data| data.namespace == Namespace::Html)
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::super::html::parse_document;
    use super::*;

    fn style_for(html: &str, id_attr: &str) -> BTreeMap<String, String> {
        let doc = parse_document(html);
        let styles = compute_document_styles(&doc);
        let node = doc
            .descendants(doc.root())
            .into_iter()
            .find(|node| doc.attribute(*node, "id") == Some(id_attr))
            .unwrap();
        styles.get(&node).unwrap().clone()
    }

    #[test]
    fn inherited_custom_maps_share_unchanged_values_but_reset_registered_properties() {
        let html="<div id=a style='--theme:red;--local:changed'><span id=b></span><span id=c style='--theme:blue'></span><span id=d></span></div>";
        let css="@property --local { inherits: false; initial-value: green; } span { color: var(--theme); }";
        let doc=parse_document(html);
        let find=|name| doc.descendants(doc.root()).into_iter().find(|n|doc.attribute(*n,"id")==Some(name)).unwrap();
        let (a,b,c,d)=(find("a"),find("b"),find("c"),find("d"));
        let shared=compute_document_styles_scoped_shared(&doc,vec![(None,css.to_owned())],Viewport::default());
        assert_eq!(shared.custom[&a]["--local"],"changed");
        assert_eq!(shared.custom[&b]["--local"],"green");
        assert!(CustomStyle::ptr_eq(&shared.custom[&b],&shared.custom[&d]));
        assert!(!CustomStyle::ptr_eq(&shared.custom[&b],&shared.custom[&c]));
        assert_eq!(shared.ordinary[&b]["color"],"rgb(255, 0, 0)");
        assert_eq!(shared.ordinary[&c]["color"],"rgb(0, 0, 255)");
        let expanded=shared.expanded();
        assert_eq!(expanded[&d]["--theme"],"red");
        assert_eq!(expanded[&d]["--local"],"green");
    }

    #[test]
    fn repeated_custom_deltas_share_maps_and_preserve_registered_reset_rules() {
        let html="<div id=root style='--theme:red;--shared:violet'>\
            <section id=a class=local><span id=ac></span></section>\
            <section id=b class=local><span id=bc></span></section>\
            <section id=c class=mixed><span id=cc></span></section>\
            <section id=d class=mixed><span id=dc></span></section>\
            <section id=e></section></div>";
        let css="@property --local { inherits:false; initial-value:green; }\
            @property --optional { inherits:false; }\
            @property --shared { inherits:true; initial-value:yellow; }\
            .local { --local:blue; --optional:yes; }\
            .mixed { --theme:blue; --local:blue; --optional:yes; }\
            span { color:var(--theme); }";
        let doc=parse_document(html);
        let find=|name| doc.descendants(doc.root()).into_iter().find(|n|doc.attribute(*n,"id")==Some(name)).unwrap();
        let shared=compute_document_styles_scoped_shared(&doc,vec![(None,css.to_owned())],Viewport::default());
        let m=|name|&shared.custom[&find(name)];
        assert!(CustomStyle::ptr_eq(m("a"),m("b")));
        assert!(CustomStyle::ptr_eq(m("c"),m("d")));
        assert!(CustomStyle::ptr_eq(m("root"),m("ac")));
        assert!(CustomStyle::ptr_eq(m("ac"),m("bc")));
        assert!(CustomStyle::ptr_eq(m("ac"),m("e")));
        assert!(CustomStyle::ptr_eq(m("cc"),m("dc")));
        assert!(!CustomStyle::ptr_eq(m("ac"),m("cc")));
        for item in ["a","b","c","d"] {
            assert_eq!(m(item)["--local"],"blue");
            assert_eq!(m(item)["--optional"],"yes");
        }
        for item in ["ac","bc","cc","dc","e"] {
            assert_eq!(m(item)["--local"],"green");
            assert!(!m(item).contains_key("--optional"));
            assert_eq!(m(item)["--shared"],"violet");
        }
        assert_eq!(shared.ordinary[&find("ac")]["color"],"rgb(255, 0, 0)");
        assert_eq!(shared.ordinary[&find("cc")]["color"],"rgb(0, 0, 255)");
    }

    #[test]
    fn indexed_rule_candidates_equal_full_cascade() {
        // Every mandatory-key kind, grouped selectors (including an
        // unkeyed alternative), structural dependency and cascade rank.
        let css = r#"
            * { opacity: .9; }
            #target, .other, :is(.more, [data-flag]) { width: 40px; }
            DIV, .both, #target { height: 10px; }
            #target { height: 15px; }
            :not(.excluded) { visibility: visible; }
            section:has(.flag) > div + [data-kind="hero" i] { width: 60px; }
            section > .both:nth-child(2 of .both) { width: 80px; }
            [data-kind] { --size: 30px; }
            .both ~ .item { padding: var(--size, 2px); }
            @layer base, theme;
            @layer base { .both { color: red !important; } }
            @layer theme { .both { color: blue !important; } }
            @scope (.outer) to (.inner) { .item { height: 24px; } }
            .outer { font-weight: bold; }
            .outer .item { font-weight: inherit; }
            @property --registered { inherits: false; initial-value: 5px; }
            .flag { --registered: 6px; }
            .item { margin: var(--registered); }
        "#;
        let doc = parse_document(r#"<section class=outer><div class="both flag">A</div>
          <div class="both item" id=target data-kind=HERO>B<span class=more>text</span></div>
          <div class="item inner" data-flag><span class=other>text</span></div>
          <svg><linearGradient id="gradient"></linearGradient></svg>
          <div id=host><span slot=a class=item>light</span>
          <template shadowrootmode=open><slot name=a></slot><p class=item>shadow</p></template></div>
          </section>"#);
        let host = doc.descendants(doc.root()).into_iter()
            .find(|id| doc.attribute(*id,"id")==Some("host")).unwrap();
        let sheets = vec![(None, css.to_string()),
            (Some(host), ":host { color: green; } :host-context(section) { width: 45px; } ::slotted(.item) { color: purple; } .item { height: 9px; }".to_string())];
        assert_eq!(compute_styles_scoped_impl(&doc, sheets.clone(), true, Viewport::default()),
            compute_styles_scoped_impl(&doc, sheets, false, Viewport::default()));
        // Prove that the common sparse class workload is actually pruned:
        // full selector matching and dependency checks still run for all
        // candidates returned by this index.
        let many=(0..4000).map(|i|format!(".item{i} {{ color: red; }}")).collect::<String>();
        let rules=parse_stylesheet(&many,0);
        let index=RuleIndex::new(&rules);
        let small=parse_document("<div class=item11 id=item11></div>");
        let id=small.descendants(small.root()).into_iter()
            .find(|id|small.attribute(*id,"id")==Some("item11")).unwrap();
        assert_eq!(index.candidates(&small,id,"div"),vec![11]);
    }

    #[test]
    fn font_size_and_line_height_are_computed_before_inheritance() {
        let html="<style>html{font-size:62.5%;line-height:140%} #a{font-size:2rem} #b{font-size:.8em} #c{font-size:5vw}</style><div><div id=a><div id=b><span id=d>x</span></div></div><div id=c></div></div>";
        let doc=parse_document(html);
        let styles=compute_document_styles_scoped_with_viewport(&doc,
            doc.descendants(doc.root()).iter().filter(|n|doc.tag_name(**n)==Some("style"))
                .map(|n|(None,doc.text_content(*n))).collect(),Viewport{width:400.0,height:200.0});
        let node=|name|doc.descendants(doc.root()).into_iter().find(|n|doc.attribute(*n,"id")==Some(name)).unwrap();
        assert_eq!(styles[&node("a")]["font-size"],"20px");
        assert_eq!(styles[&node("b")]["font-size"],"16px");
        assert_eq!(styles[&node("d")]["font-size"],"16px");
        assert_eq!(styles[&node("c")]["font-size"],"20px");
        assert_eq!(styles[&node("d")]["line-height"],"14px");
    }

    #[test]
    fn cascade_specificity_important_inline() {
        let style = style_for(
            "<style>div { color: blue; } .x { color: green; } #a { color: red; } \
             div { display: inline !important; }</style>\
             <div id=a class=x style='color: yellow'>t</div>",
            "a",
        );
        // Inline normal beats author normal regardless of specificity.
        assert_eq!(style["color"], "rgb(255, 255, 0)");
        assert_eq!(style["display"], "inline");
    }

    #[test]
    fn selectors_and_inheritance_and_var() {
        let style = style_for(
            "<style>:root { --brand: rgb(1, 2, 3); } section > p:nth-child(2) { color: var(--brand); } \
             p:not(.skip) { font-weight: bold; } [data-kind='hero' i] { visibility: hidden; }</style>\
             <section><p>one</p><p id=a data-kind=HERO>two</p></section>",
            "a",
        );
        assert_eq!(style["color"], "rgb(1, 2, 3)");
        assert_eq!(style["font-weight"], "700");
        assert_eq!(style["visibility"], "hidden");
    }

    #[test]
    fn pointer_events_inherits_and_supports_explicit_override() {
        let html = "<style>#parent{pointer-events:none} #on{pointer-events:auto}</style>\
                    <div id=parent><span id=off>off</span><span id=on>on</span></div>";
        assert_eq!(style_for(html, "off")["pointer-events"], "none");
        assert_eq!(style_for(html, "on")["pointer-events"], "auto");
    }

    #[test]
    fn background_single_color_shorthand_participates_in_real_cascade() {
        let style = style_for(
          "<style>#a {background-color:blue;background-image:url(x);background-repeat:no-repeat;background:red} </style><div id=a></div>",
          "a");
        assert_eq!(style["background-color"],"rgb(255, 0, 0)");
        assert_eq!(style["background-image"],"none");
        assert_eq!(style["background-repeat"],"repeat");
        let important = style_for(
          "<style>[style='background: red;'] {background:white !important} </style><div id=a style='background: red;'></div>",
          "a");
        assert_eq!(important["background-color"],"rgb(255, 255, 255)");
        let later = style_for("<div id=a style='background: red; background-color: green;'></div>","a");
        assert_eq!(later["background-color"],"rgb(0, 128, 0)");
        let current = style_for("<div id=a style='color: blue; background: currentColor;'></div>","a");
        assert_eq!(current["background-color"],"rgb(0, 0, 255)");
        let none = style_for("<div id=a style='background-color:red; background:none;'></div>","a");
        assert_eq!(none["background-color"],"rgba(0, 0, 0, 0)");
    }
    #[test]
    fn media_and_shorthand() {
        let style = style_for(
            "<style>@media (min-width: 600px) { #a { margin: 1px 2px; } } \
             @media print { #a { color: red; } }</style><div id=a>t</div>",
            "a",
        );
        assert_eq!(style["margin-top"], "1px");
        assert_eq!(style["margin-left"], "2px");
        assert_eq!(style["color"], "rgb(0, 0, 0)");
    }
    #[test]
    fn viewport_media_ranges_and_legacy_conditions() {
        let desktop=Viewport{width:1280.0,height:800.0};
        let phone=Viewport{width:375.0,height:812.0};
        assert!(media_matches("(width>=40rem)",desktop));
        assert!(!media_matches("(width>=40rem)",phone));
        assert!(media_matches("not all and (width>=40rem)",phone));
        assert!(media_matches("(40rem <= width < 90rem) and (height>=700px)",desktop));
        assert!(media_matches("(90rem > width >= 40rem)",desktop));
        assert!(!media_matches("(40rem <= width > 90rem)",desktop));
        assert!(media_matches("(orientation: portrait) and (max-width: 400px)",phone));
        assert!(!media_matches("(min-width: 700garbage)",desktop));
        let doc=parse_document("<div id='nav' class='hidden sm:flex'></div>");
        let id=doc.descendants(doc.root()).into_iter().find(|id|doc.attribute(*id,"id")==Some("nav")).unwrap();
        let sheets=vec![(None,".hidden{display:none}.sm\\:flex{@media (width>=40rem){display:flex}}".to_string())];
        let wide=compute_document_styles_scoped_with_viewport(&doc,sheets.clone(),desktop);
        let narrow=compute_document_styles_scoped_with_viewport(&doc,sheets,phone);
        assert_eq!(wide[&id]["display"],"flex");assert_eq!(narrow[&id]["display"],"none");
    }
    #[test]
    fn expanded_core_properties() {
        let style = style_for(
            "<style>#a { border-width: 1px 2px; inset: 0 auto; overflow: hidden auto; flex: 2; gap: 4px 8px; }</style><div id=a>t</div>",
            "a",
        );
        assert_eq!(style["border-top-width"], "1px");
        assert_eq!(style["border-right-width"], "2px");
        assert_eq!(style["top"], "0");
        assert_eq!(style["right"], "auto");
        assert_eq!(style["overflow-x"], "hidden");
        assert_eq!(style["overflow-y"], "auto");
        assert_eq!(style["flex-grow"], "2");
        assert_eq!(style["flex-basis"], "0%");
        assert_eq!(style["row-gap"], "4px");
        assert_eq!(style["column-gap"], "8px");
        for prop in CORE_PROPERTIES {
            assert!(style.contains_key(*prop), "missing {prop}");
        }
        assert!(CORE_PROPERTIES.len() >= 90);
    }

    #[test]
    fn nesting_scope_layer_property_and_hints() {
        // Nesting: & and implicit descendant, declarations around nested.
        let style = style_for(
            "<style>.card { color: red; & > .title { font-weight: bold; } \
             .body { visibility: hidden; } }</style>\
             <div class=card><span class=title id=a>t</span><span class=body id=b>b</span></div>",
            "a",
        );
        assert_eq!(style["font-weight"], "700");
        assert_eq!(style["color"], "rgb(255, 0, 0)");
        let style = style_for(
            "<style>.card { .body { visibility: hidden; } }</style>\
             <div class=card><span class=body id=b>b</span></div>",
            "b",
        );
        assert_eq!(style["visibility"], "hidden");
        // @layer: unlayered wins over layered; later layer beats earlier;
        // important reverses layer order.
        let style = style_for(
            "<style>@layer base, theme; @layer theme { #a { color: blue; } } \
             @layer base { #a { color: green; } } #a { visibility: hidden; } \
             @layer base { #a { visibility: visible; } }</style><div id=a>t</div>",
            "a",
        );
        assert_eq!(style["color"], "rgb(0, 0, 255)");
        assert_eq!(style["visibility"], "hidden");
        let style = style_for(
            "<style>@layer base, theme; \
             @layer theme { #a { color: blue !important; } } \
             @layer base { #a { color: green !important; } }</style><div id=a>t</div>",
            "a",
        );
        assert_eq!(style["color"], "rgb(0, 128, 0)");
        // @scope with limit.
        let html = "<style>@scope (.card) to (.inner) { .x { color: red; } }</style>\
            <div class=card><span class=x id=a>a</span>\
            <div class=inner><span class=x id=b>b</span></div></div>";
        assert_eq!(style_for(html, "a")["color"], "rgb(255, 0, 0)");
        assert_ne!(style_for(html, "b")["color"], "rgb(255, 0, 0)");
        // @property initial value and inherits:false.
        let style = style_for(
            "<style>@property --pad { syntax: '<length>'; inherits: false; initial-value: 7px; } \
             #a { width: var(--pad); }</style><div id=a>t</div>",
            "a",
        );
        assert_eq!(style["width"], "7px");
        // nth-child of selector list.
        let style = style_for(
            "<style>li:nth-child(2 of .pick) { color: red; }</style>\
             <ul><li class=pick>1</li><li>skip</li><li class=pick id=a>2</li></ul>",
            "a",
        );
        assert_eq!(style["color"], "rgb(255, 0, 0)");
        // UA hints: closed details hides non-summary, dialog closed,
        // input hidden, dir=rtl direction.
        assert_eq!(style_for(
            "<details><summary id=a>s</summary><div id=b>x</div></details>", "b")["display"],
            "none");
        assert_eq!(style_for(
            "<details open><summary>s</summary><div id=b>x</div></details>", "b")["display"],
            "block");
        assert_eq!(style_for("<dialog id=a>x</dialog>", "a")["display"], "none");
        assert_eq!(style_for("<dialog open id=a>x</dialog>", "a")["display"], "block");
        assert_eq!(style_for("<input type=hidden id=a>", "a")["display"], "none");
        assert_eq!(style_for("<div dir=rtl id=a>x</div>", "a")["direction"], "rtl");
    }
}
