//! Native arena DOM for Stasis.
//!
//! Nodes live in one contiguous arena and refer to each other by small
//! integer ids. Parent, child, and sibling links are intrusive, so moving
//! a subtree is pointer surgery on ids rather than allocation or reference
//! counting. Element and attribute names are interned once per document.

use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct NodeId(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Symbol(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Namespace {
    None,
    Html,
    Svg,
    MathMl,
    XLink,
    Xml,
    Xmlns,
}

impl Namespace {
    pub fn uri(self) -> Option<&'static str> {
        match self {
            Namespace::None | Namespace::Html => None,
            Namespace::Svg => Some("http://www.w3.org/2000/svg"),
            Namespace::MathMl => Some("http://www.w3.org/1998/Math/MathML"),
            Namespace::XLink => Some("http://www.w3.org/1999/xlink"),
            Namespace::Xml => Some("http://www.w3.org/XML/1998/namespace"),
            Namespace::Xmlns => Some("http://www.w3.org/2000/xmlns/"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuirksMode {
    NoQuirks,
    LimitedQuirks,
    Quirks,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attribute {
    pub name: Symbol,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ElementData {
    pub name: Symbol,
    pub namespace: Namespace,
    pub attributes: Vec<Attribute>,
    pub template_contents: Option<NodeId>,
    /// Declarative shadow root contents (fragment) and mode.
    pub shadow_contents: Option<NodeId>,
    pub shadow_mode: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Doctype {
    pub name: Option<String>,
    pub public_id: Option<String>,
    pub system_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NodeKind {
    Document,
    DocumentFragment,
    Element(ElementData),
    Text(String),
    Comment(String),
    Doctype(Doctype),
}

#[derive(Debug, Clone)]
pub struct Node {
    pub kind: NodeKind,
    pub parent: Option<NodeId>,
    pub first_child: Option<NodeId>,
    pub last_child: Option<NodeId>,
    pub next_sibling: Option<NodeId>,
    pub prev_sibling: Option<NodeId>,
}

impl Node {
    fn new(kind: NodeKind) -> Self {
        Self {
            kind,
            parent: None,
            first_child: None,
            last_child: None,
            next_sibling: None,
            prev_sibling: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Document {
    nodes: Vec<Node>,
    root: NodeId,
    symbols: Vec<String>,
    symbol_ids: HashMap<String, Symbol>,
    quirks: QuirksMode,
}

impl Default for Document {
    fn default() -> Self {
        Self::new()
    }
}

impl Document {
    pub fn new() -> Self {
        let mut doc = Self {
            nodes: Vec::new(),
            root: NodeId(0),
            symbols: Vec::new(),
            symbol_ids: HashMap::new(),
            quirks: QuirksMode::Quirks,
        };
        doc.root = doc.push(NodeKind::Document);
        doc
    }

    fn push(&mut self, kind: NodeKind) -> NodeId {
        let id = NodeId(self.nodes.len() as u32);
        self.nodes.push(Node::new(kind));
        id
    }

    pub fn root(&self) -> NodeId {
        self.root
    }

    pub fn quirks_mode(&self) -> QuirksMode {
        self.quirks
    }

    pub fn set_quirks_mode(&mut self, mode: QuirksMode) {
        self.quirks = mode;
    }

    pub fn intern(&mut self, name: &str) -> Symbol {
        if let Some(symbol) = self.symbol_ids.get(name) {
            return *symbol;
        }
        let symbol = Symbol(self.symbols.len() as u32);
        self.symbols.push(name.to_string());
        self.symbol_ids.insert(name.to_string(), symbol);
        symbol
    }

    pub fn resolve(&self, symbol: Symbol) -> &str {
        self.symbols
            .get(symbol.0 as usize)
            .map(String::as_str)
            .unwrap_or("")
    }

    pub fn get(&self, id: NodeId) -> Option<&Node> {
        self.nodes.get(id.0 as usize)
    }

    pub fn get_mut(&mut self, id: NodeId) -> Option<&mut Node> {
        self.nodes.get_mut(id.0 as usize)
    }

    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    pub fn create_element(
        &mut self,
        name: &str,
        namespace: Namespace,
        attributes: Vec<(String, String)>,
    ) -> NodeId {
        let name = self.intern(name);
        let attributes = attributes
            .into_iter()
            .map(|(name, value)| Attribute {
                name: self.intern(&name),
                value,
            })
            .collect();
        self.push(NodeKind::Element(ElementData {
            name,
            namespace,
            attributes,
            template_contents: None,
            shadow_contents: None,
            shadow_mode: None,
        }))
    }

    pub fn create_text(&mut self, text: impl Into<String>) -> NodeId {
        self.push(NodeKind::Text(text.into()))
    }

    pub fn create_comment(&mut self, text: impl Into<String>) -> NodeId {
        self.push(NodeKind::Comment(text.into()))
    }

    pub fn create_fragment(&mut self) -> NodeId {
        self.push(NodeKind::DocumentFragment)
    }

    pub fn create_doctype(&mut self, doctype: Doctype) -> NodeId {
        self.push(NodeKind::Doctype(doctype))
    }

    pub fn is_element(&self, id: NodeId) -> bool {
        matches!(self.get(id).map(|node| &node.kind), Some(NodeKind::Element(_)))
    }

    pub fn element(&self, id: NodeId) -> Option<&ElementData> {
        match self.get(id).map(|node| &node.kind) {
            Some(NodeKind::Element(data)) => Some(data),
            _ => None,
        }
    }

    pub fn element_mut(&mut self, id: NodeId) -> Option<&mut ElementData> {
        match self.get_mut(id).map(|node| &mut node.kind) {
            Some(NodeKind::Element(data)) => Some(data),
            _ => None,
        }
    }

    pub fn tag_name(&self, id: NodeId) -> Option<&str> {
        self.element(id).map(|data| self.resolve(data.name))
    }

    pub fn attribute(&self, id: NodeId, name: &str) -> Option<&str> {
        let data = self.element(id)?;
        data.attributes
            .iter()
            .find(|attr| self.resolve(attr.name) == name)
            .map(|attr| attr.value.as_str())
    }

    pub fn set_attribute(&mut self, id: NodeId, name: &str, value: &str) {
        let symbol = self.intern(name);
        if let Some(data) = self.element_mut(id) {
            if let Some(attr) = data.attributes.iter_mut().find(|attr| attr.name == symbol) {
                attr.value = value.to_string();
            } else {
                data.attributes.push(Attribute {
                    name: symbol,
                    value: value.to_string(),
                });
            }
        }
    }

    /// Set parent link without child-list membership (shadow root
    /// fragment points at its host for inheritance/selector walks).
    pub fn set_parent(&mut self, id: NodeId, parent: Option<NodeId>) {
        if let Some(node) = self.get_mut(id) {
            node.parent = parent;
        }
    }

    /// Host element if this node is inside a shadow tree.
    pub fn shadow_host(&self, id: NodeId) -> Option<NodeId> {
        let mut current = Some(id);
        while let Some(node) = current {
            if let Some(parent) = self.parent(node) {
                if matches!(self.get(parent).map(|n| &n.kind), Some(NodeKind::DocumentFragment)) {
                    if let Some(host) = self.parent(parent) {
                        if self.element(host).and_then(|d| d.shadow_contents) == Some(parent) {
                            return Some(host);
                        }
                    }
                }
                current = Some(parent);
            } else {
                return None;
            }
        }
        None
    }

    pub fn parent(&self, id: NodeId) -> Option<NodeId> {
        self.get(id).and_then(|node| node.parent)
    }

    pub fn children(&self, id: NodeId) -> Vec<NodeId> {
        let mut out = Vec::new();
        let mut current = self.get(id).and_then(|node| node.first_child);
        while let Some(child) = current {
            out.push(child);
            current = self.get(child).and_then(|node| node.next_sibling);
        }
        out
    }

    pub fn descendants(&self, id: NodeId) -> Vec<NodeId> {
        let mut out = Vec::new();
        let mut stack = self.children(id);
        stack.reverse();
        while let Some(current) = stack.pop() {
            out.push(current);
            if let Some(data) = self.element(current) {
                if let Some(contents) = data.template_contents {
                    let mut inner = self.children(contents);
                    inner.reverse();
                    stack.extend(inner);
                }
                if let Some(contents) = data.shadow_contents {
                    let mut inner = self.children(contents);
                    inner.reverse();
                    stack.extend(inner);
                }
            }
            let mut children = self.children(current);
            children.reverse();
            stack.extend(children);
        }
        out
    }

    pub fn text_content(&self, id: NodeId) -> String {
        let mut out = String::new();
        if let Some(NodeKind::Text(text)) = self.get(id).map(|node| &node.kind) {
            out.push_str(text);
        }
        for descendant in self.descendants(id) {
            if let Some(NodeKind::Text(text)) = self.get(descendant).map(|node| &node.kind) {
                out.push_str(text);
            }
        }
        out
    }

    /// Detach a node from its parent and siblings. The arena slot and the
    /// node's own subtree links stay intact.
    pub fn detach(&mut self, id: NodeId) {
        let (parent, prev, next) = match self.get(id) {
            Some(node) => (node.parent, node.prev_sibling, node.next_sibling),
            None => return,
        };
        if let Some(prev) = prev {
            if let Some(node) = self.get_mut(prev) {
                node.next_sibling = next;
            }
        }
        if let Some(next) = next {
            if let Some(node) = self.get_mut(next) {
                node.prev_sibling = prev;
            }
        }
        if let Some(parent) = parent {
            if let Some(node) = self.get_mut(parent) {
                if node.first_child == Some(id) {
                    node.first_child = next;
                }
                if node.last_child == Some(id) {
                    node.last_child = prev;
                }
            }
        }
        if let Some(node) = self.get_mut(id) {
            node.parent = None;
            node.prev_sibling = None;
            node.next_sibling = None;
        }
    }

    pub fn append_child(&mut self, parent: NodeId, child: NodeId) {
        self.insert_before(parent, child, None);
    }

    pub fn insert_before(&mut self, parent: NodeId, child: NodeId, reference: Option<NodeId>) {
        if parent == child {
            return;
        }
        self.detach(child);
        let reference = reference.filter(|reference| self.parent(*reference) == Some(parent));
        match reference {
            Some(reference) => {
                let prev = self.get(reference).and_then(|node| node.prev_sibling);
                if let Some(node) = self.get_mut(child) {
                    node.parent = Some(parent);
                    node.prev_sibling = prev;
                    node.next_sibling = Some(reference);
                }
                if let Some(prev) = prev {
                    if let Some(node) = self.get_mut(prev) {
                        node.next_sibling = Some(child);
                    }
                } else if let Some(node) = self.get_mut(parent) {
                    node.first_child = Some(child);
                }
                if let Some(node) = self.get_mut(reference) {
                    node.prev_sibling = Some(child);
                }
            }
            None => {
                let last = self.get(parent).and_then(|node| node.last_child);
                if let Some(node) = self.get_mut(child) {
                    node.parent = Some(parent);
                    node.prev_sibling = last;
                    node.next_sibling = None;
                }
                if let Some(last) = last {
                    if let Some(node) = self.get_mut(last) {
                        node.next_sibling = Some(child);
                    }
                } else if let Some(node) = self.get_mut(parent) {
                    node.first_child = Some(child);
                }
                if let Some(node) = self.get_mut(parent) {
                    node.last_child = Some(child);
                }
            }
        }
    }

    pub fn clone_shallow(&mut self, id: NodeId) -> NodeId {
        let kind = self
            .get(id)
            .map(|node| node.kind.clone())
            .unwrap_or(NodeKind::DocumentFragment);
        let kind = match kind {
            NodeKind::Element(mut data) => {
                data.template_contents = None;
                data.shadow_contents = None;
                data.shadow_mode = None;
                NodeKind::Element(data)
            }
            other => other,
        };
        self.push(kind)
    }

    pub fn clone_deep(&mut self, id: NodeId) -> NodeId {
        let clone = self.clone_shallow(id);
        for child in self.children(id) {
            let child_clone = self.clone_deep(child);
            self.append_child(clone, child_clone);
        }
        if let Some(contents) = self.element(id).and_then(|data| data.template_contents) {
            let contents_clone = self.clone_deep(contents);
            if let Some(data) = self.element_mut(clone) {
                data.template_contents = Some(contents_clone);
            }
        }
        if let Some(contents) = self.element(id).and_then(|data| data.shadow_contents) {
            let contents_clone = self.clone_deep(contents);
            let mode = self.element(id).and_then(|data| data.shadow_mode.clone());
            self.set_parent(contents_clone, Some(clone));
            if let Some(data) = self.element_mut(clone) {
                data.shadow_contents = Some(contents_clone);
                data.shadow_mode = mode;
            }
        }
        clone
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arena_links_and_interning() {
        let mut doc = Document::new();
        let root = doc.root();
        let div = doc.create_element("div", Namespace::Html, vec![("id".into(), "x".into())]);
        let span = doc.create_element("span", Namespace::Html, vec![]);
        let text = doc.create_text("hello");
        doc.append_child(root, div);
        doc.append_child(div, span);
        doc.append_child(span, text);
        assert_eq!(doc.children(div), vec![span]);
        assert_eq!(doc.parent(text), Some(span));
        assert_eq!(doc.attribute(div, "id"), Some("x"));
        assert_eq!(doc.text_content(div), "hello");
        let a = doc.intern("div");
        let b = doc.intern("div");
        assert_eq!(a, b);

        let p = doc.create_element("p", Namespace::Html, vec![]);
        doc.insert_before(div, p, Some(span));
        assert_eq!(doc.children(div), vec![p, span]);
        doc.detach(p);
        assert_eq!(doc.children(div), vec![span]);
        assert_eq!(doc.parent(p), None);
    }
}
