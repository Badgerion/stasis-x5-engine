//! Native HTML parser for Stasis, written from the WHATWG HTML syntax and
//! tree-construction rules. This is a progressing subset, not a claim of
//! full conformance: tokenizer states for data, RCDATA, raw text, script
//! data, comments, doctypes and CDATA in foreign content; tree building
//! with implied html/head/body, optional end tags, active formatting
//! reconstruction, adoption-agency handling for misnested formatting,
//! table foster parenting, templates, and SVG/MathML foreign content.

use super::dom::{Document, Doctype, Namespace, NodeId, NodeKind, QuirksMode};

#[derive(Debug, Clone, PartialEq, Eq)]
enum Token {
    Doctype(Doctype),
    Start {
        name: String,
        attributes: Vec<(String, String)>,
        self_closing: bool,
    },
    End {
        name: String,
    },
    Text(String),
    Comment(String),
    Eof,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum TextMode {
    Data,
    RcData(String),
    RawText(String),
    ScriptData,
    PlainText,
}

struct Tokenizer<'a> {
    input: &'a str,
    pos: usize,
    mode: TextMode,
    allow_cdata: bool,
    pending: Option<Token>,
}

impl<'a> Tokenizer<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            input,
            pos: 0,
            mode: TextMode::Data,
            allow_cdata: false,
            pending: None,
        }
    }

    fn rest(&self) -> &'a str {
        &self.input[self.pos..]
    }

    fn starts_with(&self, text: &str) -> bool {
        self.rest().starts_with(text)
    }

    fn starts_with_ci(&self, text: &str) -> bool {
        self.rest()
            .get(..text.len())
            .map(|head| head.eq_ignore_ascii_case(text))
            .unwrap_or(false)
    }

    fn bump(&mut self, count: usize) {
        self.pos = (self.pos + count).min(self.input.len());
    }

    fn next_token(&mut self) -> Token {
        if let Some(token) = self.pending.take() {
            return token;
        }
        match self.mode.clone() {
            TextMode::Data => self.data_token(),
            TextMode::RcData(tag) => self.raw_token(&tag, true),
            TextMode::RawText(tag) => self.raw_token(&tag, false),
            TextMode::ScriptData => self.raw_token("script", false),
            TextMode::PlainText => {
                if self.pos >= self.input.len() {
                    Token::Eof
                } else {
                    let text = self.rest().to_string();
                    self.pos = self.input.len();
                    Token::Text(text)
                }
            }
        }
    }

    fn data_token(&mut self) -> Token {
        if self.pos >= self.input.len() {
            return Token::Eof;
        }
        if self.starts_with("<!--") {
            return self.comment_token();
        }
        if self.allow_cdata && self.starts_with("<![CDATA[") {
            self.bump(9);
            let end = self.rest().find("]]>").unwrap_or(self.rest().len());
            let text = self.rest()[..end].to_string();
            self.bump(end + if end < self.rest().len() { 3 } else { 0 });
            return if text.is_empty() {
                self.data_token()
            } else {
                Token::Text(text)
            };
        }
        if self.starts_with_ci("<!doctype") {
            return self.doctype_token();
        }
        if self.starts_with("<!") || self.starts_with("<?") {
            return self.bogus_comment_token();
        }
        if self.starts_with("</") {
            let after = &self.rest()[2..];
            if after.starts_with('>') {
                self.bump(3);
                return self.data_token();
            }
            if after.chars().next().map(|c| c.is_ascii_alphabetic()).unwrap_or(false) {
                return self.tag_token(true);
            }
            return self.bogus_comment_token();
        }
        if self.starts_with("<")
            && self
                .rest()[1..]
                .chars()
                .next()
                .map(|c| c.is_ascii_alphabetic())
                .unwrap_or(false)
        {
            return self.tag_token(false);
        }
        self.text_token()
    }

    fn text_token(&mut self) -> Token {
        let start = self.pos;
        let bytes = self.input.as_bytes();
        let mut index = self.pos;
        while index < bytes.len() {
            if bytes[index] == b'<' {
                let tail = &self.input[index..];
                let next = tail[1..].chars().next();
                if tail.starts_with("<!--")
                    || tail.starts_with("<!")
                    || tail.starts_with("<?")
                    || tail.starts_with("</")
                    || next.map(|c| c.is_ascii_alphabetic()).unwrap_or(false)
                {
                    break;
                }
            }
            index += 1;
        }
        if index == start {
            index += 1;
        }
        self.pos = index;
        Token::Text(decode_entities(&self.input[start..index], false))
    }

    fn comment_token(&mut self) -> Token {
        self.bump(4);
        if self.starts_with(">") {
            self.bump(1);
            return Token::Comment(String::new());
        }
        if self.starts_with("->") {
            self.bump(2);
            return Token::Comment(String::new());
        }
        let end = self.rest().find("-->").unwrap_or(self.rest().len());
        let text = self.rest()[..end].to_string();
        self.bump(end);
        if self.starts_with("-->") {
            self.bump(3);
        } else {
            self.pos = self.input.len();
        }
        Token::Comment(text)
    }

    fn bogus_comment_token(&mut self) -> Token {
        self.bump(2);
        let end = self.rest().find('>').unwrap_or(self.rest().len());
        let text = self.rest()[..end].to_string();
        self.bump(end);
        if self.starts_with(">") {
            self.bump(1);
        }
        Token::Comment(text)
    }

    fn doctype_token(&mut self) -> Token {
        self.bump(9);
        self.skip_spaces();
        let name = self.read_word().map(|word| word.to_ascii_lowercase());
        self.skip_spaces();
        let mut public_id = None;
        let mut system_id = None;
        if self.starts_with_ci("public") {
            self.bump(6);
            self.skip_spaces();
            public_id = self.read_quoted();
            self.skip_spaces();
            system_id = self.read_quoted();
        } else if self.starts_with_ci("system") {
            self.bump(6);
            self.skip_spaces();
            system_id = self.read_quoted();
        }
        if let Some(end) = self.rest().find('>') {
            self.bump(end + 1);
        } else {
            self.pos = self.input.len();
        }
        Token::Doctype(Doctype {
            name,
            public_id,
            system_id,
        })
    }

    fn skip_spaces(&mut self) {
        while self
            .rest()
            .chars()
            .next()
            .map(|c| c.is_ascii_whitespace())
            .unwrap_or(false)
        {
            self.bump(1);
        }
    }

    fn read_word(&mut self) -> Option<String> {
        let end = self
            .rest()
            .find(|c: char| c.is_ascii_whitespace() || c == '>')
            .unwrap_or(self.rest().len());
        if end == 0 {
            return None;
        }
        let word = self.rest()[..end].to_string();
        self.bump(end);
        Some(word)
    }

    fn read_quoted(&mut self) -> Option<String> {
        let quote = self.rest().chars().next()?;
        if quote != '"' && quote != '\'' {
            return self.read_word();
        }
        self.bump(1);
        let end = self.rest().find(quote).unwrap_or(self.rest().len());
        let value = self.rest()[..end].to_string();
        self.bump(end);
        if self.starts_with(&quote.to_string()) {
            self.bump(1);
        }
        Some(value)
    }

    fn tag_token(&mut self, end_tag: bool) -> Token {
        self.bump(if end_tag { 2 } else { 1 });
        let name_end = self
            .rest()
            .find(|c: char| c.is_ascii_whitespace() || c == '/' || c == '>')
            .unwrap_or(self.rest().len());
        let name = self.rest()[..name_end].to_ascii_lowercase();
        self.bump(name_end);
        let mut attributes: Vec<(String, String)> = Vec::new();
        let mut self_closing = false;
        loop {
            self.skip_spaces();
            if self.pos >= self.input.len() {
                break;
            }
            if self.starts_with("/>") {
                self_closing = true;
                self.bump(2);
                break;
            }
            if self.starts_with(">") {
                self.bump(1);
                break;
            }
            if self.starts_with("/") {
                self.bump(1);
                continue;
            }
            let attr_end = self
                .rest()
                .find(|c: char| c.is_ascii_whitespace() || c == '=' || c == '/' || c == '>')
                .unwrap_or(self.rest().len());
            if attr_end == 0 {
                self.bump(1);
                continue;
            }
            let attr_name = self.rest()[..attr_end].to_ascii_lowercase();
            self.bump(attr_end);
            self.skip_spaces();
            let mut value = String::new();
            if self.starts_with("=") {
                self.bump(1);
                self.skip_spaces();
                if let Some(quote) = self.rest().chars().next().filter(|c| *c == '"' || *c == '\'') {
                    self.bump(1);
                    let end = self.rest().find(quote).unwrap_or(self.rest().len());
                    value = decode_entities(&self.rest()[..end], true);
                    self.bump(end);
                    if self.starts_with(&quote.to_string()) {
                        self.bump(1);
                    }
                } else {
                    let end = self
                        .rest()
                        .find(|c: char| c.is_ascii_whitespace() || c == '>')
                        .unwrap_or(self.rest().len());
                    value = decode_entities(&self.rest()[..end], true);
                    self.bump(end);
                }
            }
            if !end_tag && !attributes.iter().any(|(existing, _)| existing == &attr_name) {
                attributes.push((attr_name, value));
            }
        }
        if end_tag {
            Token::End { name }
        } else {
            Token::Start {
                name,
                attributes,
                self_closing,
            }
        }
    }

    fn raw_token(&mut self, tag: &str, decode: bool) -> Token {
        if self.pos >= self.input.len() {
            self.mode = TextMode::Data;
            return Token::Eof;
        }
        let close = format!("</{tag}");
        let lower = self.rest().to_ascii_lowercase();
        if tag == "script" {
            // Script data escaped states: <!-- enters escaped, a nested
            // <script> enters double-escaped where </script> only exits
            // back to escaped, and --> leaves escaped. Only a </script>
            // outside double-escaped closes the element.
            #[derive(PartialEq)]
            enum Esc { Normal, Escaped, Double }
            let mut state = Esc::Normal;
            let mut at = 0usize;
            let boundary = |pos: usize, len: usize| {
                lower[pos + len..]
                    .chars()
                    .next()
                    .map(|c| c.is_ascii_whitespace() || c == '/' || c == '>')
                    .unwrap_or(true)
            };
            let close_at = loop {
                let candidates: [(&str, u8); 4] = [
                    ("<!--", 0), ("<script", 1), ("</script", 2), ("-->", 3),
                ];
                let mut next: Option<(usize, u8)> = None;
                for (needle, kind) in candidates {
                    if let Some(found) = lower[at..].find(needle) {
                        let pos = at + found;
                        if (kind == 1 || kind == 2) && !boundary(pos, needle.len()) {
                            continue;
                        }
                        if next.map(|(best, _)| pos < best).unwrap_or(true) {
                            next = Some((pos, kind));
                        }
                    }
                }
                match next {
                    None => break None,
                    Some((pos, 0)) => {
                        if state == Esc::Normal { state = Esc::Escaped; }
                        at = pos + 4;
                    }
                    Some((pos, 1)) => {
                        if state == Esc::Escaped { state = Esc::Double; }
                        at = pos + 7;
                    }
                    Some((pos, 2)) => {
                        if state == Esc::Double {
                            state = Esc::Escaped;
                            at = pos + 8;
                        } else {
                            break Some(pos);
                        }
                    }
                    Some((pos, _)) => {
                        if state == Esc::Escaped { state = Esc::Normal; }
                        at = pos + 3;
                    }
                }
            };
            return self.raw_close(tag, decode, close_at);
        }
        let mut search_from = 0usize;
        let close_at = loop {
            match lower[search_from..].find(&close) {
                Some(found) => {
                    let at = search_from + found;
                    let after = lower[at + close.len()..].chars().next();
                    if after
                        .map(|c| c.is_ascii_whitespace() || c == '/' || c == '>')
                        .unwrap_or(true)
                    {
                        break Some(at);
                    }
                    search_from = at + close.len();
                }
                None => break None,
            }
        };
        self.raw_close(tag, decode, close_at)
    }

    fn raw_close(&mut self, _tag: &str, decode: bool, close_at: Option<usize>) -> Token {
        match close_at {
            Some(0) => {
                self.mode = TextMode::Data;
                self.tag_token(true)
            }
            Some(at) => {
                let raw = &self.rest()[..at];
                let text = if decode {
                    decode_entities(raw, false)
                } else {
                    raw.to_string()
                };
                self.bump(at);
                Token::Text(text)
            }
            None => {
                let raw = self.rest().to_string();
                self.pos = self.input.len();
                self.mode = TextMode::Data;
                Token::Text(if decode {
                    decode_entities(&raw, false)
                } else {
                    raw
                })
            }
        }
    }
}

fn decode_entities(input: &str, in_attribute: bool) -> String {
    if !input.contains('&') {
        return input.replace('\0', "\u{fffd}");
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let tail = &rest[at + 1..];
        if let Some(stripped) = tail.strip_prefix('#') {
            let hex_prefix = stripped.starts_with('x') || stripped.starts_with('X');
            let (digits, radix) = if let Some(hex) = stripped
                .strip_prefix('x')
                .or_else(|| stripped.strip_prefix('X'))
            {
                (
                    hex.chars()
                        .take_while(|c| c.is_ascii_hexdigit())
                        .collect::<String>(),
                    16,
                )
            } else {
                (
                    stripped
                        .chars()
                        .take_while(|c| c.is_ascii_digit())
                        .collect::<String>(),
                    10,
                )
            };
            if digits.is_empty() {
                out.push('&');
                rest = tail;
                continue;
            }
            let consumed = tail.len() - stripped.len() + digits.len() + usize::from(hex_prefix);
            let mut after = &tail[consumed..];
            if after.starts_with(';') {
                after = &after[1..];
            }
            let value = u32::from_str_radix(&digits, radix).unwrap_or(0xfffd);
            let ch = match value {
                0 => '\u{fffd}',
                0x80..=0x9f => windows_1252(value),
                _ => char::from_u32(value).unwrap_or('\u{fffd}'),
            };
            out.push(ch);
            rest = after;
            continue;
        }
        // Longest-prefix match against the full named reference table.
        // Keys carry their semicolon when required; legacy keys without
        // one match too, except in attributes before alphanumerics/=.
        let limit = tail.len().min(32);
        let mut matched: Option<(usize, &str)> = None;
        for len in (1..=limit).rev() {
            if !tail.is_char_boundary(len) { continue; }
            if let Some(value) = super::entities::lookup(&tail[..len]) {
                matched = Some((len, value));
                break;
            }
        }
        if let Some((len, value)) = matched {
            let key = &tail[..len];
            let after = &tail[len..];
            let blocked = in_attribute && !key.ends_with(';')
                && after.chars().next().map(|c| c.is_ascii_alphanumeric() || c == '=').unwrap_or(false);
            if !blocked {
                out.push_str(value);
                rest = after;
                continue;
            }
        }
        out.push('&');
        rest = tail;
    }
    out.push_str(rest);
    out.replace('\0', "\u{fffd}")
}

fn windows_1252(value: u32) -> char {
    match value {
        0x80 => '\u{20ac}',
        0x82 => '\u{201a}',
        0x83 => '\u{0192}',
        0x84 => '\u{201e}',
        0x85 => '\u{2026}',
        0x86 => '\u{2020}',
        0x87 => '\u{2021}',
        0x88 => '\u{02c6}',
        0x89 => '\u{2030}',
        0x8a => '\u{0160}',
        0x8b => '\u{2039}',
        0x8c => '\u{0152}',
        0x8e => '\u{017d}',
        0x91 => '\u{2018}',
        0x92 => '\u{2019}',
        0x93 => '\u{201c}',
        0x94 => '\u{201d}',
        0x95 => '\u{2022}',
        0x96 => '\u{2013}',
        0x97 => '\u{2014}',
        0x98 => '\u{02dc}',
        0x99 => '\u{2122}',
        0x9a => '\u{0161}',
        0x9b => '\u{203a}',
        0x9c => '\u{0153}',
        0x9e => '\u{017e}',
        0x9f => '\u{0178}',
        _ => char::from_u32(value).unwrap_or('\u{fffd}'),
    }
}

const VOID: &[&str] = &[
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param",
    "source", "track", "wbr",
];
const FORMATTING: &[&str] = &[
    "a", "b", "big", "code", "em", "font", "i", "nobr", "s", "small", "strike", "strong", "tt",
    "u",
];
const SPECIAL: &[&str] = &[
    "address", "applet", "area", "article", "aside", "base", "basefont", "bgsound",
    "blockquote", "body", "br", "button", "caption", "center", "col", "colgroup", "dd",
    "details", "dir", "div", "dl", "dt", "embed", "fieldset", "figcaption", "figure", "footer",
    "form", "frame", "frameset", "h1", "h2", "h3", "h4", "h5", "h6", "head", "header", "hgroup",
    "hr", "html", "iframe", "img", "input", "isindex", "li", "link", "listing", "main",
    "marquee", "menu", "meta", "nav", "noembed", "noframes", "noscript", "object", "ol", "p",
    "param", "plaintext", "pre", "script", "search", "section", "select", "source", "style",
    "summary", "table", "tbody", "td", "template", "textarea", "tfoot", "th", "thead", "title",
    "tr", "track", "ul", "wbr", "xmp",
];
const HEAD_ELEMENTS: &[&str] = &[
    "base", "basefont", "bgsound", "link", "meta", "noframes", "noscript", "script", "style",
    "template", "title",
];
const P_CLOSERS: &[&str] = &[
    "address", "article", "aside", "blockquote", "center", "details", "dialog", "dir", "div",
    "dl", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5",
    "h6", "header", "hgroup", "hr", "listing", "main", "menu", "nav", "ol", "p", "pre", "search", "section",
    "summary", "table", "ul",
];
const IMPLIED_END: &[&str] = &[
    "dd", "dt", "li", "optgroup", "option", "p", "rb", "rp", "rt", "rtc",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Active {
    Marker,
    Element(NodeId),
}

struct TreeBuilder {
    doc: Document,
    stack: Vec<NodeId>,
    active: Vec<Active>,
    html: Option<NodeId>,
    head: Option<NodeId>,
    body: Option<NodeId>,
    form: Option<NodeId>,
    foster: bool,
    frameset: Option<NodeId>,
    strip_first_newline: bool,
    seen_doctype: bool,
    /// Declarative shadow templates: template node -> (host, mode).
    shadow_templates: std::collections::HashMap<NodeId, (NodeId, String)>,
    declarative_shadow: bool,
    scripting: bool,
}

pub fn parse_document(input: &str) -> Document {
    parse_document_mode(input, false).expect("unbounded document parser")
}

/// Detached DOMParser document: scripting disabled, declarative shadow
/// templates preserved as inert template nodes, no layout or resources.
pub fn parse_inert_document(input: &str) -> Result<Document, String> {
    if input.len() > 4 * 1024 * 1024 { return Err("DOMParser HTML input limit exceeded".into()); }
    parse_document_mode(input, true)
}

fn parse_document_mode(input: &str, inert: bool) -> Result<Document, String> {
    let normalized = input.replace("\r\n", "\n").replace('\r', "\n");
    let mut tokenizer = Tokenizer::new(&normalized);
    let mut builder = TreeBuilder {
        doc: Document::new(),
        stack: Vec::new(),
        active: Vec::new(),
        html: None,
        head: None,
        body: None,
        form: None,
        foster: false,
        frameset: None,
        strip_first_newline: false,
        seen_doctype: false,
        shadow_templates: std::collections::HashMap::new(),
        declarative_shadow: !inert,
        scripting: !inert,
    };
    loop {
        tokenizer.allow_cdata = builder.in_foreign_content();
        let token = tokenizer.next_token();
        if token == Token::Eof {
            break;
        }
        builder.process(token, &mut tokenizer);
        if inert && builder.stack.len() > 256 { return Err("DOMParser HTML depth limit exceeded".into()); }
    }
    builder.ensure_html();
    builder.ensure_head();
    if builder.frameset.is_none() { builder.ensure_body(); }
    Ok(builder.doc)
}

impl TreeBuilder {
    fn tag(&self, id: NodeId) -> &str {
        self.doc.tag_name(id).unwrap_or("")
    }

    fn current(&self) -> Option<NodeId> {
        self.stack.last().copied()
    }

    fn current_tag(&self) -> &str {
        self.current().map(|id| self.tag(id)).unwrap_or("")
    }

    fn namespace_of(&self, id: NodeId) -> Namespace {
        self.doc
            .element(id)
            .map(|data| data.namespace)
            .unwrap_or(Namespace::None)
    }

    fn ensure_html(&mut self) -> NodeId {
        if let Some(html) = self.html {
            return html;
        }
        let html = self.doc.create_element("html", Namespace::Html, Vec::new());
        let root = self.doc.root();
        self.doc.append_child(root, html);
        self.html = Some(html);
        self.stack.push(html);
        html
    }

    fn ensure_head(&mut self) -> NodeId {
        let html = self.ensure_html();
        if let Some(head) = self.head {
            return head;
        }
        let head = self.doc.create_element("head", Namespace::Html, Vec::new());
        match self.body {
            Some(body) => self.doc.insert_before(html, head, Some(body)),
            None => self.doc.append_child(html, head),
        }
        self.head = Some(head);
        head
    }

    fn ensure_body(&mut self) -> NodeId {
        if let Some(frameset) = self.frameset { return frameset; }
        let html = self.ensure_html();
        self.ensure_head();
        if let Some(body) = self.body {
            return body;
        }
        // Close anything still open above html before the body starts.
        while self.stack.len() > 1 {
            self.stack.pop();
        }
        if self.stack.is_empty() {
            self.stack.push(html);
        }
        let body = self.doc.create_element("body", Namespace::Html, Vec::new());
        self.doc.append_child(html, body);
        self.body = Some(body);
        self.stack.push(body);
        body
    }

    fn merge_attributes(&mut self, id: NodeId, attributes: &[(String, String)]) {
        for (name, value) in attributes {
            if self.doc.attribute(id, name).is_none() {
                self.doc.set_attribute(id, name, value);
            }
        }
    }

    fn insertion_parent(&self) -> NodeId {
        match self.current() {
            Some(current) => {
                if self.tag(current) == "template" {
                    if let Some(contents) =
                        self.doc.element(current).and_then(|data| data.template_contents)
                    {
                        return contents;
                    }
                }
                current
            }
            None => self.body.or(self.html).unwrap_or_else(|| self.doc.root()),
        }
    }

    fn appropriate_place(&self) -> (NodeId, Option<NodeId>) {
        let parent = self.insertion_parent();
        if self.foster {
            if let Some(table) = self.nearest_table() {
                if let Some(table_parent) = self.doc.parent(table) {
                    return (table_parent, Some(table));
                }
                // Table has no parent in the tree (inside a template
                // fragment edge): append into the element below it in the
                // stack, matching the foster parenting fallback.
                if let Some(position) = self.stack.iter().position(|id| *id == table) {
                    if position > 0 {
                        return (self.stack[position - 1], None);
                    }
                }
            }
        }
        (parent, None)
    }

    fn nearest_table(&self) -> Option<NodeId> {
        self.stack
            .iter()
            .rev()
            .copied()
            .find(|id| self.tag(*id) == "table")
    }

    fn insert_node(&mut self, node: NodeId) {
        let (parent, reference) = self.appropriate_place();
        self.doc.insert_before(parent, node, reference);
    }

    fn insert_element(
        &mut self,
        name: &str,
        namespace: Namespace,
        attributes: Vec<(String, String)>,
        push: bool,
    ) -> NodeId {
        let element = self.doc.create_element(name, namespace, attributes);
        self.insert_node(element);
        if push {
            self.stack.push(element);
        }
        element
    }

    fn insert_text(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let (parent, reference) = self.appropriate_place();
        // Merge with an adjacent text sibling at the insertion point.
        let adjacent = match reference {
            Some(reference) => self
                .doc
                .get(reference)
                .and_then(|node| node.prev_sibling),
            None => self.doc.get(parent).and_then(|node| node.last_child),
        };
        if let Some(adjacent) = adjacent {
            if let Some(node) = self.doc.get_mut(adjacent) {
                if let NodeKind::Text(existing) = &mut node.kind {
                    existing.push_str(text);
                    return;
                }
            }
        }
        let node = self.doc.create_text(text);
        self.doc.insert_before(parent, node, reference);
    }

    fn insert_comment(&mut self, text: String) {
        let node = self.doc.create_comment(text);
        if self.html.is_none() {
            let root = self.doc.root();
            self.doc.append_child(root, node);
        } else {
            self.insert_node(node);
        }
    }

    fn process(&mut self, token: Token, tokenizer: &mut Tokenizer) {
        match token {
            Token::Doctype(doctype) => {
                if self.html.is_none() && !self.seen_doctype {
                    self.seen_doctype = true;
                    self.doc.set_quirks_mode(quirks_for(&doctype));
                    let node = self.doc.create_doctype(doctype);
                    let root = self.doc.root();
                    self.doc.append_child(root, node);
                }
            }
            Token::Comment(text) => self.insert_comment(text),
            Token::Text(text) => self.text(text),
            Token::Start {
                name,
                attributes,
                self_closing,
            } => self.start_tag(name, attributes, self_closing, tokenizer),
            Token::End { name } => self.end_tag(&name),
            Token::Eof => {}
        }
    }

    fn text(&mut self, mut text: String) {
        if self.frameset.is_some() && !matches!(self.current_tag(), "noframes" | "script" | "style" | "template") {
            // In frameset: whitespace inserts, other text is dropped.
            if text.trim().is_empty() && self.stack.iter().any(|id| self.tag(*id) == "frameset") {
                self.insert_text(&text);
            }
            return;
        }
        if self.strip_first_newline {
            self.strip_first_newline = false;
            if text.starts_with('\n') {
                text.remove(0);
            }
            if text.is_empty() {
                return;
            }
        }
        if self.body.is_none() {
            if text.trim().is_empty() {
                // Whitespace before the body is dropped, except inside
                // head elements such as title/style/script where the
                // current node collects it.
                if matches!(self.current_tag(), "title" | "style" | "script" | "noscript" | "textarea") {
                    self.insert_text(&text);
                }
                return;
            }
            if !matches!(self.current_tag(), "title" | "style" | "script" | "noscript" | "textarea" | "template")
                && !self.stack.iter().any(|id| self.tag(*id) == "template")
            {
                self.ensure_body();
            }
        }
        let in_table_context = matches!(
            self.current_tag(),
            "table" | "tbody" | "thead" | "tfoot" | "tr"
        );
        if in_table_context {
            if text.trim().is_empty() {
                self.insert_text(&text);
            } else {
                let was_foster = self.foster;
                self.foster = true;
                self.reconstruct_formatting();
                self.insert_text(&text);
                self.foster = was_foster;
            }
            return;
        }
        if !matches!(self.current_tag(), "style" | "script" | "title" | "textarea")
            && !self.in_select()
        {
            self.reconstruct_formatting();
        }
        self.insert_text(&text);
    }

    fn in_select(&self) -> bool {
        // Select insertion mode applies unless a template opened inside
        // the select (template contents use their own insertion mode).
        let mut seen_select = false;
        for id in &self.stack {
            match self.tag(*id) {
                "select" => seen_select = true,
                "template" if seen_select => return false,
                _ => {}
            }
        }
        seen_select
    }

    fn in_frameset(&self) -> bool {
        self.stack.iter().any(|id| self.tag(*id) == "frameset")
    }

    fn start_tag(
        &mut self,
        name: String,
        attributes: Vec<(String, String)>,
        self_closing: bool,
        tokenizer: &mut Tokenizer,
    ) {
        if self.in_frameset() && !matches!(name.as_str(), "frameset" | "frame" | "noframes" | "script" | "template" | "html") {
            return;
        }
        if self.frameset.is_some() && !self.in_frameset()
            && !matches!(name.as_str(), "noframes" | "html" | "frameset")
            && !matches!(self.current_tag(), "noframes" | "template")
        {
            // After frameset: only noframes content is processed.
            return;
        }
        if self.in_select() {
            match name.as_str() {
                "script" | "template" => {
                    if self.current_tag() == "option" { self.stack.pop(); }
                    if self.current_tag() == "optgroup" { self.stack.pop(); }
                }
                "html" | "option" | "optgroup" | "hr" => {}
                "select" => { self.end_tag("select"); return; }
                "input" | "keygen" | "textarea" => {
                    self.pop_until_tag("select");
                }
                "caption" | "table" | "tbody" | "tfoot" | "thead" | "tr" | "td" | "th" => {
                    self.pop_until_tag("select");
                }
                _ => return,
            }
        }
        // In column group: anything but col/html pops the colgroup and
        // is reprocessed (foster parenting then applies in the table).
        if self.current_tag() == "colgroup"
            && !matches!(name.as_str(), "col" | "html" | "template" | "script" | "style")
        {
            self.stack.pop();
            self.start_tag(name, attributes, self_closing, tokenizer);
            return;
        }
        // In a table context, content that does not belong in the table
        // is foster parented before the table.
        const TABLE_ALLOWED: &[&str] = &[
            "caption", "colgroup", "col", "tbody", "thead", "tfoot", "tr", "td", "th",
            "table", "style", "script", "template", "form", "input", "html", "head", "body",
        ];
        let in_table_context = matches!(
            self.current_tag(),
            "table" | "tbody" | "thead" | "tfoot" | "tr"
        );
        if in_table_context && !TABLE_ALLOWED.contains(&name.as_str()) {
            let was_foster = self.foster;
            self.foster = true;
            self.start_tag_inner(name, attributes, self_closing, tokenizer);
            self.foster = was_foster;
            return;
        }
        self.start_tag_inner(name, attributes, self_closing, tokenizer);
    }

    fn start_tag_inner(
        &mut self,
        name: String,
        attributes: Vec<(String, String)>,
        self_closing: bool,
        tokenizer: &mut Tokenizer,
    ) {
        let name = if name == "image" { "img".to_string() } else { name };
        match name.as_str() {
            "html" => {
                let html = self.ensure_html();
                self.merge_attributes(html, &attributes);
                return;
            }
            "head" => {
                if self.body.is_none() {
                    let head = self.ensure_head();
                    self.merge_attributes(head, &attributes);
                    if !self.stack.contains(&head) {
                        self.stack.push(head);
                    }
                }
                return;
            }
            "body" => {
                if self.frameset.is_some() {
                    return;
                }
                if self.body.is_none() {
                    self.ensure_head();
                    let body = self.ensure_body();
                    self.merge_attributes(body, &attributes);
                } else if let Some(body) = self.body {
                    self.merge_attributes(body, &attributes);
                }
                return;
            }
            "frameset" => {
                if self.in_frameset() {
                    self.insert_element("frameset", Namespace::Html, attributes, true);
                    return;
                }
                // A frameset replaces an empty body; with real body
                // content already parsed it is ignored (frameset-ok flag).
                let body_empty = match self.body {
                    None => true,
                    Some(body) => self.doc.children(body).iter().all(|id| {
                        matches!(&self.doc.get(*id).map(|n| &n.kind), Some(NodeKind::Text(t)) if t.trim().is_empty())
                            || matches!(&self.doc.get(*id).map(|n| &n.kind), Some(NodeKind::Comment(_)))
                    }),
                };
                if !body_empty {
                    return;
                }
                self.ensure_head();
                if let Some(body) = self.body.take() {
                    self.doc.detach(body);
                    self.stack.retain(|id| *id != body);
                }
                while self.stack.len() > 1 { self.stack.pop(); }
                let html = self.ensure_html();
                if self.stack.is_empty() { self.stack.push(html); }
                let frameset = self.doc.create_element("frameset", Namespace::Html, attributes);
                self.doc.append_child(html, frameset);
                self.frameset = Some(frameset);
                self.body = Some(frameset);
                self.stack.push(frameset);
                return;
            }
            "frame" => {
                if self.in_frameset() {
                    self.insert_element("frame", Namespace::Html, attributes, false);
                }
                return;
            }
            "noframes" if self.frameset.is_some() => {
                self.insert_element("noframes", Namespace::Html, attributes, true);
                tokenizer.mode = TextMode::RawText("noframes".to_string());
                return;
            }
            _ => {}
        }

        if self.body.is_none() && HEAD_ELEMENTS.contains(&name.as_str()) {
            let head = self.ensure_head();
            if !self.stack.contains(&head) {
                self.stack.push(head);
            }
            self.head_element(&name, attributes, self_closing, tokenizer);
            return;
        }
        if self.body.is_none() && !self.stack.iter().any(|id| self.tag(*id) == "template") {
            self.ensure_body();
        }

        // Foreign content: SVG/MathML subtrees keep their namespace and
        // honor self-closing syntax until an integration point.
        if self.in_foreign_content() && !self.at_integration_point() {
            self.foreign_start(&name, attributes, self_closing, tokenizer);
            return;
        }

        match name.as_str() {
            "base" | "basefont" | "bgsound" | "link" | "meta" | "title" | "noscript"
            | "noframes" | "script" | "style" | "template" => {
                self.head_element(&name, attributes, self_closing, tokenizer);
            }
            "svg" | "math" => {
                self.reconstruct_formatting();
                let namespace = if name == "svg" {
                    Namespace::Svg
                } else {
                    Namespace::MathMl
                };
                let attributes = adjust_foreign_attributes(attributes);
                self.insert_element(
                    &adjust_foreign_tag(&name),
                    namespace,
                    attributes,
                    !self_closing,
                );
            }
            "table" => {
                if self.has_in_scope(&["p"], Scope::Button) {
                    self.close_p();
                }
                // A table start inside a table (outside a cell) closes the
                // earlier table first.
                if self.nearest_table().is_some()
                    && !matches!(self.current_tag(), "td" | "th" | "caption")
                    && self.in_table_scope_context()
                {
                    self.pop_until_tag("table");
                    self.clear_active_to_marker();
                    self.start_tag(name, attributes, self_closing, tokenizer);
                    return;
                }
                self.insert_element("table", Namespace::Html, attributes, true);
                self.foster = false;
            }
            "caption" | "colgroup" | "tbody" | "thead" | "tfoot" => {
                if self.nearest_table().is_none() && self.stack.iter().any(|id| self.tag(*id) == "template") {
                    self.insert_element(&name, Namespace::Html, attributes, true);
                } else if self.nearest_table().is_some() {
                    self.clear_stack_to(&["table", "template", "html"]);
                    self.active.push(Active::Marker);
                    self.insert_element(&name, Namespace::Html, attributes, true);
                }
            }
            "col" => {
                if self.current_tag() != "colgroup" && self.nearest_table().is_some() {
                    // Bare col in a table implies a colgroup wrapper.
                    self.clear_stack_to(&["table", "template", "html"]);
                    self.active.push(Active::Marker);
                    self.insert_element("colgroup", Namespace::Html, Vec::new(), true);
                }
                if self.current_tag() == "colgroup" {
                    self.insert_element("col", Namespace::Html, attributes, false);
                }
            }
            "tr" => {
                if self.nearest_table().is_none() && self.stack.iter().any(|id| self.tag(*id) == "template") {
                    self.insert_element("tr", Namespace::Html, attributes, true);
                } else if self.nearest_table().is_some() {
                    self.clear_stack_to(&["tbody", "thead", "tfoot", "table", "template", "html"]);
                    if self.current_tag() == "table" {
                        self.insert_element("tbody", Namespace::Html, Vec::new(), true);
                    }
                    self.active.push(Active::Marker);
                    self.insert_element("tr", Namespace::Html, attributes, true);
                }
            }
            "td" | "th" => {
                if self.nearest_table().is_none() && self.stack.iter().any(|id| self.tag(*id) == "template") {
                    self.insert_element(&name, Namespace::Html, attributes, true);
                } else if self.nearest_table().is_some() {
                    self.clear_stack_to(&["tr", "table", "template", "html"]);
                    if self.current_tag() == "table" {
                        self.insert_element("tbody", Namespace::Html, Vec::new(), true);
                        self.insert_element("tr", Namespace::Html, Vec::new(), true);
                    }
                    self.active.push(Active::Marker);
                    self.insert_element(&name, Namespace::Html, attributes, true);
                }
            }
            "rb" | "rtc" | "rt" | "rp" => {
                // Ruby annotations close an open annotation first.
                if self.has_in_scope(&["ruby"], Scope::Default) {
                    while matches!(self.current_tag(), "rb" | "rtc" | "rt" | "rp") {
                        self.stack.pop();
                    }
                    self.insert_element(&name, Namespace::Html, attributes, true);
                }
            }
            "form" => {
                if self.form.is_some() && !self.stack.iter().any(|id| self.tag(*id) == "template") {
                    return;
                }
                if self.has_in_scope(&["p"], Scope::Button) {
                    self.close_p();
                }
                let in_table = matches!(
                    self.current_tag(),
                    "table" | "tbody" | "thead" | "tfoot" | "tr"
                );
                let form = self.insert_element("form", Namespace::Html, attributes, !in_table);
                self.form = Some(form);
            }
            "plaintext" => {
                if self.has_in_scope(&["p"], Scope::Button) {
                    self.close_p();
                }
                self.insert_element("plaintext", Namespace::Html, attributes, true);
                tokenizer.mode = TextMode::PlainText;
            }
            "isindex" => {
                // Obsolete isindex expands to a form with a labelled
                // search input between two rules.
                if self.form.is_none() {
                    if self.has_in_scope(&["p"], Scope::Button) {
                        self.close_p();
                    }
                    let prompt = attributes
                        .iter()
                        .find(|(n, _)| n == "prompt")
                        .map(|(_, v)| v.clone())
                        .unwrap_or_else(|| "This is a searchable index. Enter search keywords: ".to_string());
                    let action = attributes
                        .iter()
                        .find(|(n, _)| n == "action")
                        .map(|(_, v)| v.clone());
                    let input_attrs: Vec<(String, String)> = attributes
                        .into_iter()
                        .filter(|(n, _)| !matches!(n.as_str(), "name" | "action" | "prompt"))
                        .chain([("name".to_string(), "isindex".to_string())])
                        .collect();
                    let form_attrs = action
                        .map(|a| vec![("action".to_string(), a)])
                        .unwrap_or_default();
                    let form = self.insert_element("form", Namespace::Html, form_attrs, true);
                    self.form = Some(form);
                    self.insert_element("hr", Namespace::Html, Vec::new(), false);
                    self.insert_element("label", Namespace::Html, Vec::new(), true);
                    self.insert_text(&prompt);
                    self.insert_element("input", Namespace::Html, input_attrs, false);
                    self.pop_until_tag("label");
                    self.insert_element("hr", Namespace::Html, Vec::new(), false);
                    self.pop_until_tag("form");
                    self.form = None;
                }
            }
            "textarea" => {
                self.reconstruct_formatting();
                self.insert_element("textarea", Namespace::Html, attributes, true);
                self.strip_first_newline = true;
                tokenizer.mode = TextMode::RcData("textarea".to_string());
            }
            "xmp" | "iframe" | "noembed" => {
                if self.has_in_scope(&["p"], Scope::Button) {
                    self.close_p();
                }
                self.reconstruct_formatting();
                self.insert_element(&name, Namespace::Html, attributes, true);
                tokenizer.mode = TextMode::RawText(name.clone());
            }
            "select" => {
                self.reconstruct_formatting();
                self.insert_element("select", Namespace::Html, attributes, true);
            }
            "option" => {
                if self.current_tag() == "option" {
                    self.stack.pop();
                }
                self.reconstruct_formatting();
                self.insert_element("option", Namespace::Html, attributes, true);
            }
            "optgroup" => {
                if self.current_tag() == "option" {
                    self.stack.pop();
                }
                if self.current_tag() == "optgroup" {
                    self.stack.pop();
                }
                self.reconstruct_formatting();
                self.insert_element("optgroup", Namespace::Html, attributes, true);
            }
            "input" | "keygen" => {
                if self.current_tag() == "select" {
                    self.pop_until_tag("select");
                }
                let in_table_context = matches!(
                    self.current_tag(),
                    "table" | "tbody" | "thead" | "tfoot" | "tr"
                );
                let hidden = attributes.iter().any(|(n, v)| {
                    n == "type" && v.eq_ignore_ascii_case("hidden")
                });
                if in_table_context && !hidden {
                    // Foster parented before the table; hidden inputs
                    // stay inside it.
                    let was_foster = self.foster;
                    self.foster = true;
                    self.insert_element(&name, Namespace::Html, attributes, false);
                    self.foster = was_foster;
                } else {
                    self.reconstruct_formatting();
                    self.insert_element(&name, Namespace::Html, attributes, false);
                }
            }
            "hr" => {
                if self.in_select() {
                    if self.current_tag() == "option" { self.stack.pop(); }
                    if self.current_tag() == "optgroup" { self.stack.pop(); }
                    self.insert_element("hr", Namespace::Html, attributes, false);
                    return;
                }
                if self.has_in_scope(&["p"], Scope::Button) {
                    self.close_p();
                }
                self.insert_element("hr", Namespace::Html, attributes, false);
            }
            "br" | "area" | "embed" | "img" | "param" | "source" | "track" | "wbr" => {
                self.reconstruct_formatting();
                self.insert_element(&name, Namespace::Html, attributes, false);
            }
            "li" => {
                self.close_list_item(&["li"]);
                if self.has_in_scope(&["p"], Scope::Button) {
                    self.close_p();
                }
                self.insert_element("li", Namespace::Html, attributes, true);
            }
            "dd" | "dt" => {
                self.close_list_item(&["dd", "dt"]);
                if self.has_in_scope(&["p"], Scope::Button) {
                    self.close_p();
                }
                self.insert_element(&name, Namespace::Html, attributes, true);
            }
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                if self.has_in_scope(&["p"], Scope::Button) {
                    self.close_p();
                }
                if matches!(self.current_tag(), "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
                    self.stack.pop();
                }
                self.insert_element(&name, Namespace::Html, attributes, true);
            }
            "a" => {
                if self.active_formatting_contains("a") {
                    self.adoption_agency("a");
                    self.remove_active_tag("a");
                    self.remove_from_stack_tag("a");
                }
                self.reconstruct_formatting();
                let element = self.insert_element("a", Namespace::Html, attributes, true);
                self.push_active(element);
            }
            "nobr" => {
                self.reconstruct_formatting();
                if self.has_in_scope(&["nobr"], Scope::Button) {
                    self.adoption_agency("nobr");
                    self.reconstruct_formatting();
                }
                let element = self.insert_element("nobr", Namespace::Html, attributes, true);
                self.push_active(element);
            }
            "button" => {
                if self.has_in_scope(&["button"], Scope::Default) {
                    self.generate_implied_end_tags();
                    self.pop_until_tag("button");
                }
                self.reconstruct_formatting();
                self.insert_element("button", Namespace::Html, attributes, true);
            }
            "applet" | "marquee" | "object" => {
                self.reconstruct_formatting();
                self.insert_element(&name, Namespace::Html, attributes, true);
                self.active.push(Active::Marker);
            }
            _ if FORMATTING.contains(&name.as_str()) => {
                self.reconstruct_formatting();
                let element = self.insert_element(&name, Namespace::Html, attributes, true);
                self.push_active(element);
            }
            _ if P_CLOSERS.contains(&name.as_str()) => {
                if self.has_in_scope(&["p"], Scope::Button) {
                    self.close_p();
                }
                self.insert_element(&name, Namespace::Html, attributes, true);
                if matches!(name.as_str(), "pre" | "listing") {
                    self.strip_first_newline = true;
                }
            }
            _ => {
                // Anything else, including unknown and custom elements.
                // Inside a table context, stray content is foster parented.
                let in_table_context = matches!(
                    self.current_tag(),
                    "table" | "tbody" | "thead" | "tfoot" | "tr"
                );
                if in_table_context {
                    let was_foster = self.foster;
                    self.foster = true;
                    self.reconstruct_formatting();
                    self.insert_element(&name, Namespace::Html, attributes, !VOID.contains(&name.as_str()));
                    self.foster = was_foster;
                } else {
                    self.reconstruct_formatting();
                    self.insert_element(&name, Namespace::Html, attributes, !VOID.contains(&name.as_str()));
                }
            }
        }
    }

    fn head_element(
        &mut self,
        name: &str,
        attributes: Vec<(String, String)>,
        _self_closing: bool,
        tokenizer: &mut Tokenizer,
    ) {
        match name {
            "base" | "basefont" | "bgsound" | "link" | "meta" => {
                self.insert_element(name, Namespace::Html, attributes, false);
            }
            "title" => {
                self.insert_element("title", Namespace::Html, attributes, true);
                tokenizer.mode = TextMode::RcData("title".to_string());
            }
            "style" | "noframes" => {
                self.insert_element(name, Namespace::Html, attributes, true);
                tokenizer.mode = TextMode::RawText(name.to_string());
            }
            "script" => {
                self.insert_element("script", Namespace::Html, attributes, true);
                tokenizer.mode = TextMode::ScriptData;
            }
            "noscript" => {
                // Scripting is enabled in Stasis: head noscript is raw
                // text, body noscript content is parsed but inert in the
                // guest. Raw text keeps both simple and honest.
                self.insert_element("noscript", Namespace::Html, attributes, true);
                if self.scripting { tokenizer.mode = TextMode::RawText("noscript".to_string()); }
            }
            "template" => {
                // Declarative shadow DOM: <template shadowrootmode>
                // as a child of an element attaches a shadow root to
                // that element; the template itself leaves the tree.
                let shadow_mode = attributes.iter()
                    .find(|(n, _)| n == "shadowrootmode")
                    .map(|(_, v)| v.to_ascii_lowercase())
                    .filter(|v| v == "open" || v == "closed");
                let host = self.current().filter(|host| {
                    self.doc.is_element(*host)
                        && self.doc.element(*host)
                            .map(|d| d.shadow_contents.is_none())
                            .unwrap_or(false)
                });
                let template = self.insert_element("template", Namespace::Html, attributes, true);
                let contents = self.doc.create_fragment();
                if let Some(data) = self.doc.element_mut(template) {
                    data.template_contents = Some(contents);
                }
                if self.declarative_shadow { if let (Some(mode), Some(host)) = (shadow_mode, host) {
                    self.shadow_templates.insert(template, (host, mode));
                }}
                self.active.push(Active::Marker);
            }
            _ => {}
        }
    }

    fn foreign_start(
        &mut self,
        name: &str,
        attributes: Vec<(String, String)>,
        self_closing: bool,
        tokenizer: &mut Tokenizer,
    ) {
        // Breakout elements close foreign content and reprocess as HTML.
        const BREAKOUT: &[&str] = &[
            "b", "big", "blockquote", "body", "br", "center", "code", "dd", "div", "dl", "dt",
            "em", "embed", "h1", "h2", "h3", "h4", "h5", "h6", "head", "hr", "i", "img", "li",
            "listing", "menu", "meta", "nobr", "ol", "p", "pre", "ruby", "s", "small", "span",
            "strong", "strike", "sub", "sup", "table", "tt", "u", "ul", "var",
        ];
        if BREAKOUT.contains(&name)
            || (name == "font"
                && attributes
                    .iter()
                    .any(|(attr, _)| matches!(attr.as_str(), "color" | "face" | "size")))
        {
            while let Some(current) = self.current() {
                if self.namespace_of(current) == Namespace::Html {
                    break;
                }
                self.stack.pop();
            }
            self.start_tag(name.to_string(), attributes, self_closing, tokenizer);
            return;
        }
        let namespace = self
            .current()
            .map(|id| self.namespace_of(id))
            .unwrap_or(Namespace::Html);
        let tag = adjust_foreign_tag(name);
        let attributes = adjust_foreign_attributes(attributes);
        self.insert_element(&tag, namespace, attributes, !self_closing);
    }

    fn in_foreign_content(&self) -> bool {
        match self.current() {
            Some(current) => {
                let namespace = self.namespace_of(current);
                namespace != Namespace::Html && namespace != Namespace::None
            }
            None => false,
        }
    }

    fn at_integration_point(&self) -> bool {
        let Some(current) = self.current() else {
            return false;
        };
        let tag = self.tag(current);
        match self.namespace_of(current) {
            Namespace::Svg => matches!(tag, "foreignObject" | "desc" | "title"),
            Namespace::MathMl => {
                matches!(tag, "mi" | "mo" | "mn" | "ms" | "mtext" | "mglyph" | "malignmark")
                    || (tag == "annotation-xml"
                        && self
                            .doc
                            .attribute(current, "encoding")
                            .map(|value| {
                                value.eq_ignore_ascii_case("text/html")
                                    || value.eq_ignore_ascii_case("application/xhtml+xml")
                            })
                            .unwrap_or(false))
            }
            _ => false,
        }
    }

    fn in_table_scope_context(&self) -> bool {
        // True when the nearest table is not inside a cell or caption.
        for id in self.stack.iter().rev() {
            match self.tag(*id) {
                "td" | "th" | "caption" => return false,
                "table" => return true,
                _ => {}
            }
        }
        false
    }

    fn end_tag(&mut self, name: &str) {
        if self.in_select() {
            match name {
                "option" | "optgroup" | "select" | "template" | "script" => {}
                "caption" | "table" | "tbody" | "tfoot" | "thead" | "tr" | "td" | "th" => {
                    // In select in table: pop the select, reprocess.
                    if self.nearest_table().is_some() {
                        self.pop_until_tag("select");
                    } else {
                        return;
                    }
                }
                _ => return,
            }
        }
        if self.in_frameset() && !matches!(name, "frameset" | "noframes" | "script" | "template" | "body" | "html") {
            return;
        }
        if self.frameset.is_some() && !self.in_frameset()
            && !matches!(name, "noframes" | "body" | "html")
            && !matches!(self.current_tag(), "noframes" | "template")
        {
            return;
        }
        match name {
            "frameset" => {
                if self.current_tag() == "frameset" {
                    self.stack.pop();
                } else if self.in_frameset() {
                    self.pop_until_tag("frameset");
                }
            }
            "body" | "html" => {
                // Content after body end still lands in the body in the
                // subset; only the stack unwinds.
                if self.body.is_some() && self.has_in_scope(&["body"], Scope::Default) {
                    // Leave the stack for trailing content handling.
                }
            }
            "head" => {
                if let Some(head) = self.head {
                    if self.stack.contains(&head) {
                        self.pop_until(head);
                    }
                }
            }
            "br" => {
                // An end tag for br is treated as a br start tag.
                if self.body.is_none() {
                    self.ensure_body();
                }
                self.reconstruct_formatting();
                self.insert_element("br", Namespace::Html, Vec::new(), false);
            }
            "form" => {
                if let Some(form) = self.form.take() {
                    if self.stack.contains(&form) {
                        self.generate_implied_end_tags();
                        self.remove_from_stack(form);
                    }
                }
            }
            "p" => {
                if self.body.is_none() {
                    self.ensure_body();
                }
                if !self.has_in_scope(&["p"], Scope::Button) {
                    // Stray paragraph end creates then closes an empty p.
                    self.insert_element("p", Namespace::Html, Vec::new(), true);
                }
                self.close_p();
            }
            "li" => {
                if self.has_in_scope(&["li"], Scope::ListItem) {
                    self.generate_implied_end_tags_except("li");
                    self.pop_until_tag("li");
                }
            }
            "dd" | "dt" => {
                if self.has_in_scope(&[name], Scope::Default) {
                    self.generate_implied_end_tags_except(name);
                    self.pop_until_tag(name);
                }
            }
            "option" => {
                if self.current_tag() == "option" {
                    self.stack.pop();
                }
            }
            "optgroup" => {
                if self.current_tag() == "option"
                    && self
                        .stack
                        .get(self.stack.len().saturating_sub(2))
                        .map(|id| self.tag(*id))
                        == Some("optgroup")
                {
                    self.stack.pop();
                }
                if self.current_tag() == "optgroup" {
                    self.stack.pop();
                }
            }
            "select" => {
                if self.stack.iter().any(|id| self.tag(*id) == "select") {
                    self.pop_until_tag("select");
                }
            }
            "table" => {
                if self.nearest_table().is_some() {
                    self.pop_until_tag("table");
                    self.clear_active_to_marker();
                }
            }
            "tbody" | "thead" | "tfoot" => {
                if self.has_in_scope(&[name], Scope::Table) {
                    self.clear_stack_to(&["tbody", "thead", "tfoot", "table", "html"]);
                    self.stack.pop();
                    self.clear_active_to_marker();
                }
            }
            "tr" => {
                if self.has_in_scope(&["tr"], Scope::Table) {
                    self.clear_stack_to(&["tr", "table", "html"]);
                    self.stack.pop();
                    self.clear_active_to_marker();
                }
            }
            "td" | "th" => {
                if self.has_in_scope(&[name], Scope::Table) {
                    self.generate_implied_end_tags();
                    self.pop_until_tag(name);
                    self.clear_active_to_marker();
                }
            }
            "caption" => {
                if self.has_in_scope(&["caption"], Scope::Table) {
                    self.generate_implied_end_tags();
                    self.pop_until_tag("caption");
                    self.clear_active_to_marker();
                }
            }
            "colgroup" => {
                if self.current_tag() == "colgroup" {
                    self.stack.pop();
                }
            }
            "template" => {
                if self.stack.iter().any(|id| self.tag(*id) == "template") {
                    self.generate_implied_end_tags();
                    let template = self.stack.iter().rev().copied()
                        .find(|id| self.tag(*id) == "template");
                    self.pop_until_tag("template");
                    self.clear_active_to_marker();
                    if let Some(template) = template {
                        if let Some((host, mode)) = self.shadow_templates.remove(&template) {
                            let contents = self.doc.element(template)
                                .and_then(|d| d.template_contents);
                            if let Some(contents) = contents {
                                self.doc.set_parent(contents, Some(host));
                                if let Some(data) = self.doc.element_mut(host) {
                                    data.shadow_contents = Some(contents);
                                    data.shadow_mode = Some(mode);
                                }
                            }
                            self.doc.detach(template);
                        }
                    }
                }
            }
            "applet" | "marquee" | "object" => {
                if self.has_in_scope(&[name], Scope::Default) {
                    self.generate_implied_end_tags();
                    self.pop_until_tag(name);
                    self.clear_active_to_marker();
                }
            }
            "address" | "article" | "aside" | "blockquote" | "center" | "details"
            | "dialog" | "dir" | "div" | "dl" | "fieldset" | "figcaption" | "figure"
            | "footer" | "header" | "hgroup" | "listing" | "main" | "menu" | "nav" | "ol"
            | "pre" | "section" | "summary" | "ul" => {
                if self.has_in_scope(&[name], Scope::Default) {
                    self.generate_implied_end_tags();
                    self.pop_until_tag(name);
                }
            }
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                if self.has_in_scope(&["h1", "h2", "h3", "h4", "h5", "h6"], Scope::Default) {
                    self.generate_implied_end_tags();
                    while let Some(id) = self.stack.pop() {
                        if matches!(self.tag(id), "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
                            break;
                        }
                    }
                }
            }
            "sarcasm" => self.generic_end_tag(name),
            _ if FORMATTING.contains(&name) => self.adoption_agency(name),
            _ => self.generic_end_tag(name),
        }
    }

    fn generic_end_tag(&mut self, name: &str) {
        // Walk down the stack: a match closes through implied end tags,
        // a special element with a different name stops the search.
        let mut index = self.stack.len();
        while index > 0 {
            index -= 1;
            let id = self.stack[index];
            let tag = self.tag(id).to_string();
            if tag.eq_ignore_ascii_case(name) {
                self.generate_implied_end_tags_except(&tag);
                self.pop_until(id);
                return;
            }
            if SPECIAL.contains(&tag.as_str()) {
                return;
            }
        }
    }

    fn close_list_item(&mut self, names: &[&str]) {
        let mut index = self.stack.len();
        while index > 0 {
            index -= 1;
            let id = self.stack[index];
            let tag = self.tag(id).to_string();
            if names.contains(&tag.as_str()) {
                self.generate_implied_end_tags_except(&tag);
                self.pop_until(id);
                return;
            }
            if SPECIAL.contains(&tag.as_str())
                && !matches!(tag.as_str(), "address" | "div" | "p")
            {
                return;
            }
        }
    }

    fn close_p(&mut self) {
        self.generate_implied_end_tags_except("p");
        self.pop_until_tag("p");
    }

    fn generate_implied_end_tags(&mut self) {
        while IMPLIED_END.contains(&self.current_tag()) {
            self.stack.pop();
        }
    }

    fn generate_implied_end_tags_except(&mut self, except: &str) {
        while IMPLIED_END.contains(&self.current_tag()) && self.current_tag() != except {
            self.stack.pop();
        }
    }

    fn pop_until(&mut self, target: NodeId) {
        while let Some(id) = self.stack.pop() {
            if id == target {
                break;
            }
        }
    }

    fn pop_until_tag(&mut self, name: &str) {
        while let Some(id) = self.stack.pop() {
            if self.tag(id) == name {
                break;
            }
        }
    }

    fn remove_from_stack(&mut self, target: NodeId) {
        self.stack.retain(|id| *id != target);
    }

    fn remove_from_stack_tag(&mut self, name: &str) {
        if let Some(position) = self
            .stack
            .iter()
            .rposition(|id| self.tag(*id) == name)
        {
            self.stack.remove(position);
        }
    }

    fn clear_stack_to(&mut self, names: &[&str]) {
        while let Some(current) = self.current() {
            if names.contains(&self.tag(current)) {
                break;
            }
            self.stack.pop();
        }
    }

    fn has_in_scope(&self, names: &[&str], scope: Scope) -> bool {
        for id in self.stack.iter().rev() {
            let tag = self.tag(*id);
            if names.contains(&tag) {
                return true;
            }
            if scope_boundary(tag, scope) {
                return false;
            }
        }
        false
    }

    fn active_formatting_contains(&self, name: &str) -> bool {
        for entry in self.active.iter().rev() {
            match entry {
                Active::Marker => return false,
                Active::Element(id) => {
                    if self.tag(*id) == name {
                        return true;
                    }
                }
            }
        }
        false
    }

    fn push_active(&mut self, element: NodeId) {
        // Noah's Ark: at most three identical formatting entries after
        // the last marker; the earliest is dropped.
        let name = self.tag(element).to_string();
        let attributes = self
            .doc
            .element(element)
            .map(|data| {
                data.attributes
                    .iter()
                    .map(|attr| (self.doc.resolve(attr.name).to_string(), attr.value.clone()))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let mut identical = Vec::new();
        for (index, entry) in self.active.iter().enumerate().rev() {
            match entry {
                Active::Marker => break,
                Active::Element(id) => {
                    if self.tag(*id) == name {
                        let other = self
                            .doc
                            .element(*id)
                            .map(|data| {
                                data.attributes
                                    .iter()
                                    .map(|attr| {
                                        (
                                            self.doc.resolve(attr.name).to_string(),
                                            attr.value.clone(),
                                        )
                                    })
                                    .collect::<Vec<_>>()
                            })
                            .unwrap_or_default();
                        if other == attributes {
                            identical.push(index);
                        }
                    }
                }
            }
        }
        if identical.len() >= 3 {
            let earliest = *identical.last().unwrap();
            self.active.remove(earliest);
        }
        self.active.push(Active::Element(element));
    }

    fn remove_active_tag(&mut self, name: &str) {
        for index in (0..self.active.len()).rev() {
            match self.active[index] {
                Active::Marker => return,
                Active::Element(id) => {
                    if self.tag(id) == name {
                        self.active.remove(index);
                        return;
                    }
                }
            }
        }
    }

    fn clear_active_to_marker(&mut self) {
        while let Some(entry) = self.active.pop() {
            if entry == Active::Marker {
                break;
            }
        }
    }

    fn reconstruct_formatting(&mut self) {
        if self.active.is_empty() {
            return;
        }
        let mut index = self.active.len() - 1;
        match self.active[index] {
            Active::Marker => return,
            Active::Element(id) => {
                if self.stack.contains(&id) {
                    return;
                }
            }
        }
        while index > 0 {
            index -= 1;
            match self.active[index] {
                Active::Marker => {
                    index += 1;
                    break;
                }
                Active::Element(id) => {
                    if self.stack.contains(&id) {
                        index += 1;
                        break;
                    }
                }
            }
        }
        while index < self.active.len() {
            if let Active::Element(id) = self.active[index] {
                let clone = self.doc.clone_shallow(id);
                self.insert_node(clone);
                self.stack.push(clone);
                self.active[index] = Active::Element(clone);
            }
            index += 1;
        }
    }

    /// Adoption agency, the algorithm that repairs misnested formatting
    /// elements such as `<b><i></b></i>` and `<a><div></a>`. Implemented
    /// from the tree-construction rules: find the formatting element,
    /// find the furthest block below it, clone the formatting chain
    /// around that block, and move nodes so formatting wraps the block
    /// contents instead of crossing it.
    fn adoption_agency(&mut self, name: &str) {
        for _outer in 0..8 {
            // Current node is the named element and not in active list:
            // simple pop.
            if let Some(current) = self.current() {
                if self.tag(current) == name
                    && !self
                        .active
                        .iter()
                        .any(|entry| *entry == Active::Element(current))
                {
                    self.stack.pop();
                    return;
                }
            }
            // Formatting element: last matching active entry after marker.
            let mut formatting_index = None;
            for index in (0..self.active.len()).rev() {
                match self.active[index] {
                    Active::Marker => break,
                    Active::Element(id) => {
                        if self.tag(id) == name {
                            formatting_index = Some(index);
                            break;
                        }
                    }
                }
            }
            let Some(formatting_index) = formatting_index else {
                self.generic_end_tag(name);
                return;
            };
            let formatting = match self.active[formatting_index] {
                Active::Element(id) => id,
                Active::Marker => return,
            };
            let Some(formatting_stack_pos) =
                self.stack.iter().position(|id| *id == formatting)
            else {
                self.active.remove(formatting_index);
                return;
            };
            if !self.has_in_scope(&[name], Scope::Default) {
                return;
            }
            // Furthest block: first special element below formatting.
            let furthest_pos = (formatting_stack_pos + 1..self.stack.len()).find(|pos| {
                SPECIAL.contains(&self.tag(self.stack[*pos]))
            });
            let Some(furthest_pos) = furthest_pos else {
                // No block in the way: pop up to and including formatting.
                while self.stack.len() > formatting_stack_pos {
                    self.stack.pop();
                }
                self.active.remove(formatting_index);
                return;
            };
            let furthest_block = self.stack[furthest_pos];
            let common_ancestor = self.stack[formatting_stack_pos - 1];
            let mut bookmark = formatting_index;
            let mut node_pos = furthest_pos;
            let mut last = furthest_block;
            for _inner in 0..3 {
                if node_pos == 0 {
                    break;
                }
                node_pos -= 1;
                let node = self.stack[node_pos];
                if node == formatting {
                    break;
                }
                let active_pos = self
                    .active
                    .iter()
                    .position(|entry| *entry == Active::Element(node));
                let Some(active_pos) = active_pos else {
                    self.stack.remove(node_pos);
                    continue;
                };
                let clone = self.doc.clone_shallow(node);
                self.active[active_pos] = Active::Element(clone);
                self.stack[node_pos] = clone;
                if last == furthest_block {
                    bookmark = active_pos + 1;
                }
                self.doc.append_child(clone, last);
                last = clone;
            }
            // Move the rebuilt chain under the common ancestor, foster
            // parenting when the ancestor is a table context.
            if matches!(
                self.tag(common_ancestor),
                "table" | "tbody" | "thead" | "tfoot" | "tr"
            ) {
                if let Some(table) = self.nearest_table() {
                    if let Some(parent) = self.doc.parent(table) {
                        self.doc.insert_before(parent, last, Some(table));
                    } else {
                        self.doc.append_child(common_ancestor, last);
                    }
                } else {
                    self.doc.append_child(common_ancestor, last);
                }
            } else {
                self.doc.append_child(common_ancestor, last);
            }
            // Clone formatting, move furthest block children into it.
            let clone = self.doc.clone_shallow(formatting);
            for child in self.doc.children(furthest_block) {
                self.doc.append_child(clone, child);
            }
            self.doc.append_child(furthest_block, clone);
            self.active.remove(formatting_index);
            let insert_at = bookmark.min(self.active.len());
            self.active.insert(insert_at, Active::Element(clone));
            self.remove_from_stack(formatting);
            let furthest_now = self
                .stack
                .iter()
                .position(|id| *id == furthest_block)
                .unwrap_or(self.stack.len());
            self.stack.insert(furthest_now + 1, clone);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Scope {
    Default,
    ListItem,
    Button,
    Table,
}

fn scope_boundary(tag: &str, scope: Scope) -> bool {
    const BASE: &[&str] = &[
        "applet", "caption", "html", "table", "td", "th", "marquee", "object", "template",
    ];
    match scope {
        Scope::Default => BASE.contains(&tag),
        Scope::ListItem => BASE.contains(&tag) || matches!(tag, "ol" | "ul"),
        Scope::Button => BASE.contains(&tag) || tag == "button",
        Scope::Table => matches!(tag, "html" | "table" | "template"),
    }
}

fn quirks_for(doctype: &Doctype) -> QuirksMode {
    let name = doctype.name.as_deref().unwrap_or("");
    if name != "html" {
        return QuirksMode::Quirks;
    }
    let public = doctype
        .public_id
        .as_deref()
        .unwrap_or("")
        .to_ascii_lowercase();
    let system = doctype.system_id.as_deref();
    const QUIRKS_PUBLIC_EXACT: &[&str] = &[
        "-//w3o//dtd w3 html strict 3.0//en//",
        "-/w3c/dtd html 4.0 transitional/en",
        "html",
    ];
    const QUIRKS_PUBLIC_PREFIX: &[&str] = &[
        "+//silmaril//dtd html pro v0r11 19970101//",
        "-//advasoft ltd//dtd html 3.0 aswedit + extensions//",
        "-//as//dtd html 3.0 aswedit + extensions//",
        "-//ietf//dtd html 2.0 level 1//",
        "-//ietf//dtd html 2.0 level 2//",
        "-//ietf//dtd html 2.0 strict level 1//",
        "-//ietf//dtd html 2.0 strict level 2//",
        "-//ietf//dtd html 2.0 strict//",
        "-//ietf//dtd html 2.0//",
        "-//ietf//dtd html 2.1e//",
        "-//ietf//dtd html 3.0//",
        "-//ietf//dtd html 3.2 final//",
        "-//ietf//dtd html 3.2//",
        "-//ietf//dtd html 3//",
        "-//ietf//dtd html level 0//",
        "-//ietf//dtd html level 1//",
        "-//ietf//dtd html level 2//",
        "-//ietf//dtd html level 3//",
        "-//ietf//dtd html strict level 0//",
        "-//ietf//dtd html strict level 1//",
        "-//ietf//dtd html strict level 2//",
        "-//ietf//dtd html strict level 3//",
        "-//ietf//dtd html strict//",
        "-//ietf//dtd html//",
        "-//metrius//dtd metrius presentational//",
        "-//microsoft//dtd internet explorer 2.0 html strict//",
        "-//microsoft//dtd internet explorer 2.0 html//",
        "-//microsoft//dtd internet explorer 2.0 tables//",
        "-//microsoft//dtd internet explorer 3.0 html strict//",
        "-//microsoft//dtd internet explorer 3.0 html//",
        "-//microsoft//dtd internet explorer 3.0 tables//",
        "-//netscape comm. corp.//dtd html//",
        "-//netscape comm. corp.//dtd strict html//",
        "-//o'reilly and associates//dtd html 2.0//",
        "-//o'reilly and associates//dtd html extended 1.0//",
        "-//o'reilly and associates//dtd html extended relaxed 1.0//",
        "-//sq//dtd html 2.0 hotmetal + extensions//",
        "-//softquad software//dtd hotmetal pro 6.0::19990601::extensions to html 4.0//",
        "-//softquad//dtd hotmetal pro 4.0::19971010::extensions to html 4.0//",
        "-//spyglass//dtd html 2.0 extended//",
        "-//sun microsystems corp.//dtd hotjava html//",
        "-//sun microsystems corp.//dtd hotjava strict html//",
        "-//w3c//dtd html 3 1995-03-24//",
        "-//w3c//dtd html 3.2 draft//",
        "-//w3c//dtd html 3.2 final//",
        "-//w3c//dtd html 3.2//",
        "-//w3c//dtd html 3.2s draft//",
        "-//w3c//dtd html 4.0 frameset//",
        "-//w3c//dtd html 4.0 transitional//",
        "-//w3c//dtd html experimental 19960712//",
        "-//w3c//dtd html experimental 970421//",
        "-//w3c//dtd w3 html//",
        "-//w3o//dtd w3 html 3.0//",
        "-//webtechs//dtd mozilla html 2.0//",
        "-//webtechs//dtd mozilla html//",
    ];
    if QUIRKS_PUBLIC_EXACT.contains(&public.as_str())
        || QUIRKS_PUBLIC_PREFIX
            .iter()
            .any(|prefix| public.starts_with(prefix))
        || (system.is_none()
            && (public.starts_with("-//w3c//dtd html 4.01 frameset//")
                || public.starts_with("-//w3c//dtd html 4.01 transitional//")))
        || system
            .map(|value| value.eq_ignore_ascii_case("http://www.ibm.com/data/dtd/v11/ibmxhtml1-transitional.dtd"))
            .unwrap_or(false)
    {
        return QuirksMode::Quirks;
    }
    if public.starts_with("-//w3c//dtd xhtml 1.0 frameset//")
        || public.starts_with("-//w3c//dtd xhtml 1.0 transitional//")
        || (system.is_some()
            && (public.starts_with("-//w3c//dtd html 4.01 frameset//")
                || public.starts_with("-//w3c//dtd html 4.01 transitional//")))
    {
        return QuirksMode::LimitedQuirks;
    }
    QuirksMode::NoQuirks
}

fn adjust_foreign_tag(name: &str) -> String {
    match name {
        "altglyph" => "altGlyph",
        "altglyphdef" => "altGlyphDef",
        "altglyphitem" => "altGlyphItem",
        "animatecolor" => "animateColor",
        "animatemotion" => "animateMotion",
        "animatetransform" => "animateTransform",
        "clippath" => "clipPath",
        "feblend" => "feBlend",
        "fecolormatrix" => "feColorMatrix",
        "fecomponenttransfer" => "feComponentTransfer",
        "fecomposite" => "feComposite",
        "feconvolvematrix" => "feConvolveMatrix",
        "fediffuselighting" => "feDiffuseLighting",
        "fedisplacementmap" => "feDisplacementMap",
        "fedistantlight" => "feDistantLight",
        "fedropshadow" => "feDropShadow",
        "feflood" => "feFlood",
        "fefunca" => "feFuncA",
        "fefuncb" => "feFuncB",
        "fefuncg" => "feFuncG",
        "fefuncr" => "feFuncR",
        "fegaussianblur" => "feGaussianBlur",
        "feimage" => "feImage",
        "femerge" => "feMerge",
        "femergenode" => "feMergeNode",
        "femorphology" => "feMorphology",
        "feoffset" => "feOffset",
        "fepointlight" => "fePointLight",
        "fespecularlighting" => "feSpecularLighting",
        "fespotlight" => "feSpotLight",
        "fetile" => "feTile",
        "feturbulence" => "feTurbulence",
        "foreignobject" => "foreignObject",
        "glyphref" => "glyphRef",
        "lineargradient" => "linearGradient",
        "radialgradient" => "radialGradient",
        "textpath" => "textPath",
        other => other,
    }
    .to_string()
}

fn adjust_foreign_attributes(
    attributes: Vec<(String, String)>,
) -> Vec<(String, String)> {
    attributes
        .into_iter()
        .map(|(name, value)| {
            let adjusted = match name.as_str() {
                "attributename" => "attributeName",
                "attributetype" => "attributeType",
                "basefrequency" => "baseFrequency",
                "baseprofile" => "baseProfile",
                "calcmode" => "calcMode",
                "clippathunits" => "clipPathUnits",
                "diffuseconstant" => "diffuseConstant",
                "edgemode" => "edgeMode",
                "filterunits" => "filterUnits",
                "glyphref" => "glyphRef",
                "gradienttransform" => "gradientTransform",
                "gradientunits" => "gradientUnits",
                "kernelmatrix" => "kernelMatrix",
                "kernelunitlength" => "kernelUnitLength",
                "keypoints" => "keyPoints",
                "keysplines" => "keySplines",
                "keytimes" => "keyTimes",
                "lengthadjust" => "lengthAdjust",
                "limitingconeangle" => "limitingConeAngle",
                "markerheight" => "markerHeight",
                "markerunits" => "markerUnits",
                "markerwidth" => "markerWidth",
                "maskcontentunits" => "maskContentUnits",
                "maskunits" => "maskUnits",
                "numoctaves" => "numOctaves",
                "pathlength" => "pathLength",
                "patterncontentunits" => "patternContentUnits",
                "patterntransform" => "patternTransform",
                "patternunits" => "patternUnits",
                "pointsatx" => "pointsAtX",
                "pointsaty" => "pointsAtY",
                "pointsatz" => "pointsAtZ",
                "preservealpha" => "preserveAlpha",
                "preserveaspectratio" => "preserveAspectRatio",
                "primitiveunits" => "primitiveUnits",
                "refx" => "refX",
                "refy" => "refY",
                "repeatcount" => "repeatCount",
                "repeatdur" => "repeatDur",
                "requiredextensions" => "requiredExtensions",
                "requiredfeatures" => "requiredFeatures",
                "specularconstant" => "specularConstant",
                "specularexponent" => "specularExponent",
                "spreadmethod" => "spreadMethod",
                "startoffset" => "startOffset",
                "stddeviation" => "stdDeviation",
                "stitchtiles" => "stitchTiles",
                "surfacescale" => "surfaceScale",
                "systemlanguage" => "systemLanguage",
                "tablevalues" => "tableValues",
                "targetx" => "targetX",
                "targety" => "targetY",
                "textlength" => "textLength",
                "viewbox" => "viewBox",
                "viewtarget" => "viewTarget",
                "xchannelselector" => "xChannelSelector",
                "ychannelselector" => "yChannelSelector",
                "zoomandpan" => "zoomAndPan",
                other => other,
            };
            (adjusted.to_string(), value)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body_children(doc: &Document) -> Vec<String> {
        let html = doc
            .children(doc.root())
            .into_iter()
            .find(|id| doc.tag_name(*id) == Some("html"))
            .unwrap();
        let body = doc
            .children(html)
            .into_iter()
            .find(|id| doc.tag_name(*id) == Some("body"))
            .unwrap();
        doc.children(body)
            .iter()
            .map(|id| match &doc.get(*id).unwrap().kind {
                NodeKind::Element(_) => doc.tag_name(*id).unwrap().to_string(),
                NodeKind::Text(text) => format!("text:{text}"),
                NodeKind::Comment(text) => format!("comment:{text}"),
                _ => "other".to_string(),
            })
            .collect()
    }

    #[test]
    fn entities_rawtext_rcdata() {
        let doc = parse_document(
            "<!doctype html><title>a &amp; b</title><script>if (a<b) { x = '</p>'; }</script>\
             <p>&copy; &#65; &#x42; &unknown;</p><textarea>\nhello &lt;tag&gt;</textarea>",
        );
        assert_eq!(doc.quirks_mode(), QuirksMode::NoQuirks);
        let text = doc.text_content(doc.root());
        assert!(text.contains("a & b"));
        assert!(text.contains("if (a<b)"));
        assert!(text.contains("\u{00a9} A B &unknown;"), "text={text:?}");
        assert!(text.contains("hello <tag>"));
    }

    #[test]
    fn optional_end_tags_and_void() {
        let doc = parse_document("<ul><li>one<li>two</ul><p>first<p>second<br>line");
        assert_eq!(body_children(&doc), vec!["ul", "p", "p"]);
        let text = doc.text_content(doc.root());
        assert!(text.contains("onetwo"));
        assert!(text.contains("firstsecondline"));
    }

    #[test]
    fn foster_parenting() {
        let doc = parse_document(
            "<table><p>fostered</p>stray<tr><td>cell</td></tr></table>",
        );
        let children = body_children(&doc);
        assert!(children.iter().any(|child| child == "p"), "children={children:?} text={:?}", doc.text_content(doc.root()));
        assert!(children.iter().any(|child| child == "table"));
        assert!(doc.text_content(doc.root()).contains("stray"));
    }

    #[test]
    fn adoption_agency_misnested() {
        let doc = parse_document("<p>one <b>bold <i>both</b> italic</i></p>");
        assert_eq!(doc.text_content(doc.root()), "one bold both italic");
        let children = body_children(&doc);
        assert_eq!(children, vec!["p"]);
    }

    #[test]
    fn foreign_content_and_template() {
        let doc = parse_document(
            "<svg viewbox='0 0 1 1'><foreignobject><div>html</div></foreignobject><circle/></svg>\
             <template><tr><td>in</td></tr></template>",
        );
        let svg = doc
            .descendants(doc.root())
            .into_iter()
            .find(|id| doc.tag_name(*id) == Some("svg"))
            .unwrap();
        assert_eq!(doc.attribute(svg, "viewBox"), Some("0 0 1 1"));
        assert!(doc.text_content(doc.root()).contains("html"));
        assert!(doc.text_content(doc.root()).contains("in"));
    }
    #[test]
    fn full_named_entities() {
        assert_eq!(super::super::entities::NAMED_REFERENCES.len(), 2231);
        let doc = parse_document("<p>&CounterClockwiseContourIntegral; &ThickSpace;x &fjlig; &NotEqualTilde; &ampx &copy=1</p><a title='&copy=1 &copyx &ampx'>t</a>");
        let text = doc.text_content(doc.root());
        assert!(text.contains("\u{2233}"), "{text:?}");
        assert!(text.contains("\u{205f}\u{200a}x"));
        assert!(text.contains("fj"));
        assert!(text.contains("&x"), "legacy amp without semicolon: {text:?}");
        let a = doc.descendants(doc.root()).into_iter().find(|id| doc.tag_name(*id) == Some("a")).unwrap();
        assert_eq!(doc.attribute(a, "title"), Some("&copy=1 &copyx &ampx"));
    }

    #[test]
    fn frameset_document() {
        let doc = parse_document("<!doctype html><title>t</title><frameset cols='20%,80%'><frame src=a><frameset rows='50%,50%'><frame src=b><frame src=c></frameset><noframes>no</noframes></frameset><p>late</p>");
        let tags: Vec<_> = doc.descendants(doc.root()).into_iter().filter_map(|id| doc.tag_name(id).map(str::to_string)).collect();
        assert!(tags.contains(&"frameset".to_string()) && !tags.contains(&"body".to_string()) && !tags.contains(&"p".to_string()), "{tags:?}");
        assert_eq!(tags.iter().filter(|t| *t == "frame").count(), 3);
        assert!(doc.text_content(doc.root()).contains("no"));
        // Frameset after body content is ignored.
        let doc2 = parse_document("<p>hi</p><frameset><frame></frameset>");
        assert!(doc2.descendants(doc2.root()).into_iter().all(|id| doc2.tag_name(id) != Some("frameset")));
    }

    #[test]
    fn select_insertion_mode() {
        let doc = parse_document("<select><option>a<div>drop</div><option>b<script>1</script><hr><option>c<input id=after><p>after</p>");
        let select = doc.descendants(doc.root()).into_iter().find(|id| doc.tag_name(*id) == Some("select")).unwrap();
        let kids: Vec<_> = doc.children(select).iter().filter_map(|id| doc.tag_name(*id).map(str::to_string)).collect();
        assert_eq!(kids, vec!["option", "option", "script", "hr", "option"], "{kids:?}");
        assert!(doc.descendants(select).into_iter().all(|id| doc.tag_name(id) != Some("div")));
        // input popped the select and landed in body.
        assert!(doc.descendants(doc.root()).into_iter().any(|id| doc.attribute(id, "id") == Some("after")));
        // Nested select acts as end tag; table inside select pops it.
        let doc2 = parse_document("<select><option>a<select><p>x</p>");
        assert_eq!(doc2.descendants(doc2.root()).into_iter().filter(|id| doc2.tag_name(*id) == Some("select")).count(), 1);
        assert!(doc2.text_content(doc2.root()).contains("x"));
    }

    #[test]
    fn spec_edge_hardening() {
        // Adoption agency: misnested formatting around a block.
        let doc = parse_document("<b><p>text</b>more");
        assert_eq!(body_children(&doc), vec!["b", "p"]);
        let p = doc.descendants(doc.root()).into_iter().find(|id| doc.tag_name(*id) == Some("p")).unwrap();
        assert_eq!(doc.children(p).iter().filter_map(|id| doc.tag_name(*id)).collect::<Vec<_>>(), vec!["b"]);
        let doc = parse_document("<a href=x><div>link</a>after");
        assert_eq!(body_children(&doc), vec!["a", "div"]);
        // Formatting reconstruction across paragraphs, Noah's Ark cap.
        let doc = parse_document("<p><b id=1><b id=1><b id=1><b id=1>one<p>two");
        let ps: Vec<_> = doc.descendants(doc.root()).into_iter().filter(|id| doc.tag_name(*id) == Some("p")).collect();
        let second_b = doc.descendants(ps[1]).into_iter().filter(|id| doc.tag_name(*id) == Some("b")).count();
        assert_eq!(second_b, 3);
        // Stray end tags land in body.
        let doc = parse_document("</p>hello</br>world");
        assert_eq!(body_children(&doc), vec!["p", "text:hello", "br", "text:world"]);
        // Table form/input: input foster parented, hidden stays.
        let doc = parse_document("<table><form><input id=i><input type=hidden id=h><tr><td>x</td></tr></table>");
        assert_eq!(body_children(&doc)[0], "input");
        let table = doc.descendants(doc.root()).into_iter().find(|id| doc.tag_name(*id) == Some("table")).unwrap();
        assert!(doc.descendants(table).into_iter().any(|id| doc.attribute(id, "id") == Some("h")));
        // Listing strips first newline like pre.
        let doc = parse_document("<listing>\nworld</listing>");
        assert!(doc.text_content(doc.root()).contains("world"));
        assert!(!doc.text_content(doc.root()).contains("\nworld"));
        // Script double-escape.
        let doc = parse_document("<script><!--<script>nested</script>-->after</script><p>x");
        assert!(doc.text_content(doc.root()).contains("<!--<script>nested</script>-->after"));
        // isindex expansion.
        let doc = parse_document("<isindex prompt=Search>");
        let tags: Vec<_> = doc.descendants(doc.root()).into_iter().filter_map(|id| doc.tag_name(id).map(str::to_string)).collect();
        assert!(tags.contains(&"form".to_string()) && tags.contains(&"label".to_string()) && tags.contains(&"input".to_string()));
        assert!(!tags.contains(&"isindex".to_string()));
        // Button scope, heading siblings, orphan cell, nested anchor.
        let doc = parse_document("<button><p>one<button>two");
        assert_eq!(body_children(&doc), vec!["button", "button"]);
        let doc = parse_document("<h1>a<h2>b");
        assert_eq!(body_children(&doc), vec!["h1", "h2"]);
        let doc = parse_document("<td>orphan</td><p>after");
        assert_eq!(body_children(&doc), vec!["text:orphan", "p"]);
        let doc = parse_document("<a id=1>one<a id=2>two");
        assert_eq!(body_children(&doc), vec!["a", "a"]);
        // Foreign breakout and integration point.
        let doc = parse_document("<svg><p>breakout</p></svg><p>after");
        assert_eq!(body_children(&doc), vec!["svg", "p", "p"]);
    }
    #[test]
    fn spec_hardening_colgroup_ruby() {
        // Bare col implies colgroup.
        let doc = parse_document("<table><col span=2><tr><td>x</table>");
        let table = doc.descendants(doc.root()).into_iter().find(|id| doc.tag_name(*id) == Some("table")).unwrap();
        let kids: Vec<_> = doc.children(table).iter().filter_map(|id| doc.tag_name(*id)).collect();
        assert_eq!(kids, vec!["colgroup", "tbody"]);
        // Non-col content pops colgroup and foster-parents.
        let doc = parse_document("<table><colgroup><col><div>hi</div><tr><td>x</table>");
        assert_eq!(body_children(&doc), vec!["div", "table"]);
        let colgroup = doc.descendants(doc.root()).into_iter().find(|id| doc.tag_name(*id) == Some("colgroup")).unwrap();
        assert_eq!(doc.children(colgroup).len(), 1);
        // Ruby annotations are siblings, not nested.
        let doc = parse_document("<ruby>base<rt>note<rp>(</rp><rt>two</ruby>");
        let ruby = doc.descendants(doc.root()).into_iter().find(|id| doc.tag_name(*id) == Some("ruby")).unwrap();
        let kids: Vec<_> = doc.children(ruby).iter().filter_map(|id| doc.tag_name(*id)).collect();
        assert_eq!(kids, vec!["rt", "rp", "rt"]);
        // Quirks: HTML 4.01 transitional without system is quirks,
        // with system limited-quirks, strict is no-quirks.
        let doc = parse_document("<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 4.01 Transitional//EN\"><p>x");
        assert_eq!(doc.quirks_mode(), QuirksMode::Quirks);
        let doc = parse_document("<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 4.01 Transitional//EN\" \"http://www.w3.org/TR/html4/loose.dtd\"><p>x");
        assert_eq!(doc.quirks_mode(), QuirksMode::LimitedQuirks);
        let doc = parse_document("<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 4.01//EN\"><p>x");
        assert_eq!(doc.quirks_mode(), QuirksMode::NoQuirks);
    }
}
