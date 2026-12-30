//! Native CSS engine subset for Stasis: stylesheet parsing, selector
//! matching, cascade with specificity and importance, inheritance,
//! custom properties with var() substitution, and computed styles for
//! the core property set the transfer layer carries. Written from the
//! CSS Syntax, Selectors, and Cascade rules. External stylesheets
//! enter only through a host-supplied resolver (see parse.rs); the
//! core never touches the network itself.

use super::dom::{Document, Namespace, NodeId, NodeKind};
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
            _ => spec.1 += 1,
        }
    }
    spec
}

/// Parse a stylesheet into rules. At-rules: grouping rules with a
/// matching media query in the subset are entered, others are skipped
/// as balanced blocks.
pub fn parse_stylesheet(input: &str, order_start: usize) -> Vec<Rule> {
    let cleaned = strip_comments(input);
    let mut parser = CssParser {
        input: cleaned,
        pos: 0,
        order: order_start,
    };
    parser.rules(false)
}

pub fn parse_declarations(input: &str) -> Vec<Declaration> {
    let cleaned = strip_comments(input);
    parse_declaration_block(&cleaned)
}

struct CssParser {
    input: String,
    pos: usize,
    order: usize,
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
                rules.push(Rule {
                    selectors,
                    declarations: parse_declaration_block(&block),
                    order: self.order,
                });
                self.order += 1;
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
            return Vec::new();
        }
        self.pos = prelude_end + 1;
        match name.as_str() {
            "media" => {
                if media_matches(&prelude) {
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
            "layer" => self.rules(true),
            _ => {
                self.read_block();
                Vec::new()
            }
        }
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

fn media_matches(prelude: &str) -> bool {
    // Subset: all/screen match, print/speech do not, width features are
    // evaluated against a 1280px default viewport.
    for query in split_top_level(prelude, ',') {
        let query = query.trim().to_ascii_lowercase();
        if query.is_empty() {
            continue;
        }
        let negated = query.starts_with("not ");
        let body = query
            .strip_prefix("not ")
            .or_else(|| query.strip_prefix("only "))
            .unwrap_or(&query);
        let mut matches = true;
        for part in body.split(" and ") {
            let part = part.trim();
            match part {
                "all" | "screen" => {}
                "print" | "speech" => matches = false,
                _ => {
                    if let Some(feature) = part.strip_prefix('(').and_then(|p| p.strip_suffix(')')) {
                        if let Some((name, value)) = feature.split_once(':') {
                            let px = parse_px(value.trim());
                            matches &= match name.trim() {
                                "min-width" => px.map(|v| 1280.0 >= v).unwrap_or(false),
                                "max-width" => px.map(|v| 1280.0 <= v).unwrap_or(false),
                                "width" => px.map(|v| (1280.0 - v).abs() < 0.5).unwrap_or(false),
                                "orientation" => value.trim() == "landscape",
                                _ => false,
                            };
                        } else {
                            matches = false;
                        }
                    } else if !part.is_empty() {
                        matches = false;
                    }
                }
            }
        }
        if matches != negated {
            return true;
        }
    }
    false
}

fn parse_px(value: &str) -> Option<f64> {
    let number: String = value
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
        .collect();
    let base: f64 = number.parse().ok()?;
    if value.ends_with("em") || value.ends_with("rem") {
        Some(base * 16.0)
    } else {
        Some(base)
    }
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
                    let _ = read_ident(chars, pos);
                    // Pseudo-elements do not match real elements here.
                    compound.pseudos.push(Pseudo::Never);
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
        "nth-child" => {
            let (a, b) = parse_nth(argument.unwrap_or(""));
            Pseudo::NthChild(a, b)
        }
        "nth-last-child" => {
            let (a, b) = parse_nth(argument.unwrap_or(""));
            Pseudo::NthLastChild(a, b)
        }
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

fn matches_compound(doc: &Document, id: NodeId, compound: &Compound) -> bool {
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
        .all(|pseudo| matches_pseudo(doc, id, pseudo))
}

fn matches_pseudo(doc: &Document, id: NodeId, pseudo: &Pseudo) -> bool {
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
        Pseudo::Not(list) => !list.iter().any(|selector| matches_complex(doc, id, selector)),
        Pseudo::Is(list) | Pseudo::Where(list) => {
            list.iter().any(|selector| matches_complex(doc, id, selector))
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
                .any(|candidate| matches_complex(doc, candidate, selector))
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
        Pseudo::Never => false,
    }
}

fn matches_complex(doc: &Document, id: NodeId, selector: &ComplexSelector) -> bool {
    matches_from(doc, id, selector, selector.compounds.len() - 1)
}

fn matches_from(doc: &Document, id: NodeId, selector: &ComplexSelector, index: usize) -> bool {
    if !matches_compound(doc, id, &selector.compounds[index]) {
        return false;
    }
    if index == 0 {
        return true;
    }
    match selector.combinators[index - 1] {
        Combinator::Child => doc
            .parent(id)
            .filter(|parent| doc.is_element(*parent))
            .map(|parent| matches_from(doc, parent, selector, index - 1))
            .unwrap_or(false),
        Combinator::Descendant => {
            let mut current = doc.parent(id);
            while let Some(parent) = current {
                if doc.is_element(parent) && matches_from(doc, parent, selector, index - 1) {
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
            .map(|sibling| matches_from(doc, sibling, selector, index - 1))
            .unwrap_or(false),
        Combinator::GeneralSibling => element_siblings(doc, id)
            .into_iter()
            .take_while(|sibling| *sibling != id)
            .any(|sibling| matches_from(doc, sibling, selector, index - 1)),
    }
}

pub type ComputedStyleMap = HashMap<NodeId, BTreeMap<String, String>>;

const INHERITED: &[&str] = &[
    "color", "font-family", "font-size", "font-style", "font-weight",
    "font-variant", "font-stretch", "line-height", "visibility",
    "text-align", "text-indent", "text-transform", "letter-spacing",
    "word-spacing", "white-space", "cursor", "direction", "list-style-type",
    "list-style-position", "list-style-image", "border-collapse",
    "border-spacing", "caption-side", "empty-cells", "quotes", "orphans",
    "widows", "tab-size", "hyphens", "overflow-wrap", "word-break",
    "text-shadow", "caret-color", "accent-color", "color-scheme",
    "writing-mode", "text-orientation", "line-break", "ruby-position",
];

fn ua_display(tag: &str) -> &'static str {
    match tag {
        "base" | "basefont" | "datalist" | "head" | "link" | "meta" | "noembed" | "noframes"
        | "param" | "rp" | "script" | "style" | "template" | "title" => "none",
        "address" | "article" | "aside" | "blockquote" | "body" | "center" | "dd" | "details"
        | "dialog" | "dir" | "div" | "dl" | "dt" | "fieldset" | "figcaption" | "figure"
        | "footer" | "form" | "frameset" | "frame" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "header" | "hgroup"
        | "hr" | "html" | "legend" | "listing" | "main" | "menu" | "nav" | "ol" | "p" | "pre"
        | "search" | "section" | "summary" | "ul" => "block",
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
            _ => return None,
        }
        .to_string(),
    )
}

#[derive(Clone)]
struct CascadeValue {
    value: String,
    rank: (u8, u32, u32, u32, usize),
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
    let mut rules: Vec<Rule> = Vec::new();
    match sheets {
        Some(sheets) => {
            for css in sheets {
                rules.extend(parse_stylesheet(css, rules.len()));
            }
        }
        None => {
            for id in doc.descendants(doc.root()) {
                if doc.tag_name(id) == Some("style") {
                    let css = doc.text_content(id);
                    rules.extend(parse_stylesheet(&css, rules.len()));
                }
            }
        }
    }
    let mut computed: ComputedStyleMap = HashMap::new();
    // Descendants are in document order, parents before children, which
    // is what inheritance needs.
    for id in doc.descendants(doc.root()) {
        if !doc.is_element(id) {
            continue;
        }
        let tag = doc.tag_name(id).unwrap_or("").to_ascii_lowercase();
        let mut winners: HashMap<String, CascadeValue> = HashMap::new();
        let mut consider = |declaration: &Declaration, rank: (u8, u32, u32, u32, usize)| {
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
        // Presentational hint: hidden attribute maps to display none at
        // the lowest author rank.
        if doc.attribute(id, "hidden").is_some() {
            consider(
                &Declaration {
                    property: "display".to_string(),
                    value: "none".to_string(),
                    important: false,
                },
                (0, 0, 0, 0, 0),
            );
        }
        for rule in &rules {
            let best = rule
                .selectors
                .iter()
                .filter(|selector| matches_complex(doc, id, selector))
                .map(|selector| selector.specificity())
                .max();
            if let Some(specificity) = best {
                for declaration in &rule.declarations {
                    let origin = if declaration.important { 3 } else { 1 };
                    consider(
                        declaration,
                        (
                            origin,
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
                consider(declaration, (origin, 0, 0, 0, index));
            }
        }

        let parent_style = doc
            .parent(id)
            .and_then(|parent| computed.get(&parent))
            .cloned();

        // Custom properties first: inherited, then own winners.
        let mut custom: BTreeMap<String, String> = BTreeMap::new();
        if let Some(parent) = &parent_style {
            for (property, value) in parent {
                if property.starts_with("--") {
                    custom.insert(property.clone(), value.clone());
                }
            }
        }
        for (property, winner) in &winners {
            if property.starts_with("--") {
                custom.insert(property.clone(), winner.value.clone());
            }
        }

        let mut style: BTreeMap<String, String> = BTreeMap::new();
        for (property, value) in &custom {
            style.insert(property.clone(), value.clone());
        }
        let mut properties: Vec<String> = winners.keys().cloned().collect();
        for inherited in INHERITED {
            if !properties.iter().any(|property| property == inherited) {
                properties.push(inherited.to_string());
            }
        }
        for core in CORE_PROPERTIES {
            if !properties.iter().any(|property| property == core) {
                properties.push((*core).to_string());
            }
        }
        for property in properties {
            if property.starts_with("--") {
                continue;
            }
            let resolved = match winners.get(&property) {
                Some(winner) => {
                    let substituted = substitute_vars(&winner.value, &custom, 0);
                    resolve_keyword(
                        &property,
                        &substituted,
                        parent_style.as_ref(),
                        &tag,
                    )
                }
                None => {
                    if INHERITED.contains(&property.as_str()) {
                        parent_style
                            .as_ref()
                            .and_then(|parent| parent.get(&property).cloned())
                            .or_else(|| initial_value(&property, &tag))
                    } else {
                        initial_value(&property, &tag)
                    }
                }
            };
            if let Some(value) = resolved {
                style.insert(property.clone(), normalize_value(&property, &value));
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
    }
    computed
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
}
