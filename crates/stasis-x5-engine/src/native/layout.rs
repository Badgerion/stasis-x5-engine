//! Native deterministic layout for Stasis.
//!
//! Block, inline, flex, grid, and table layout over the arena DOM and
//! computed styles, with absolute/fixed/relative positioning, floats,
//! overflow extents, replaced elements, and framesets. Text measurement
//! is a deterministic approximation: per-character advance factors times
//! font size, no font files, so the same document always lays out to the
//! same geometry on every machine. That is the point for a snapshotable
//! runtime: geometry is reproducible, not font-dependent.
//!
//! Geometry is the border box in document coordinates, plus content and
//! client (padding) sizes and scroll extents for overflow reporting.

use super::css::ComputedStyleMap;
use super::font::{self, Family, TextStyle};
use super::dom::{Document, NodeId, NodeKind};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Viewport {
    pub width: f64,
    pub height: f64,
}

impl Default for Viewport {
    fn default() -> Self {
        Self { width: 1024.0, height: 768.0 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Geometry {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub content_width: f64,
    pub content_height: f64,
    pub client_width: f64,
    pub client_height: f64,
    pub scroll_width: f64,
    pub scroll_height: f64,
    pub overflow_x: bool,
    pub overflow_y: bool,
    /// Axis-aligned bounding box size after transforms; equals
    /// width/height when untransformed. x/y are the AABB origin, while
    /// width/height stay the layout border box (offsetWidth semantics).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub rect_width: f64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub rect_height: f64,
    /// Effective 2D affine matrix [a,b,c,d,e,f] of this element's own
    /// transform about its transform-origin, when transformed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transform: Option<[f64; 6]>,
}

fn is_zero(v: &f64) -> bool { *v == 0.0 }

#[derive(Debug, Clone)]
pub struct LayoutTree {
    pub viewport: Viewport,
    pub boxes: HashMap<NodeId, Geometry>,
    pub document_height: f64,
}

impl LayoutTree {
    pub fn get(&self, id: NodeId) -> Option<&Geometry> {
        self.boxes.get(&id)
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Debug, Clone, Copy, Default)]
struct Edges {
    top: f64,
    right: f64,
    bottom: f64,
    left: f64,
}

impl Edges {
    fn horizontal(&self) -> f64 { self.left + self.right }
    fn vertical(&self) -> f64 { self.top + self.bottom }
}

#[derive(Debug, Clone, Copy, Default)]
struct Opts {
    forced_content_w: Option<f64>,
    forced_content_h: Option<f64>,
    shrink_to_fit: bool,
}

const REPLACED: &[&str] = &[
    "img", "video", "canvas", "iframe", "embed", "object", "input", "select",
    "textarea", "button", "svg", "audio", "meter", "progress",
];

pub fn layout_document(doc: &Document, styles: &ComputedStyleMap, viewport: Viewport) -> LayoutTree {
    let mut ctx = Ctx {
        doc,
        styles,
        viewport,
        boxes: HashMap::new(),
        fragments: HashMap::new(),
        abs_queue: Vec::new(),
        pending_subgrid: None,
    };
    let html = doc
        .children(doc.root())
        .into_iter()
        .find(|id| doc.tag_name(*id) == Some("html"));
    let mut document_height = 0.0;
    if let Some(html) = html {
        let (_, h) = ctx.layout_box(html, 0.0, 0.0, viewport.width, Some(viewport.height), Opts {
            forced_content_w: Some(viewport.width),
            ..Default::default()
        });
        document_height = h;
    }
    ctx.process_abs();
    if let Some(html) = html {
        if let Some(g) = ctx.boxes.get(&html) {
            document_height = document_height.max(g.height);
        }
    }
    LayoutTree { viewport, boxes: ctx.boxes, document_height }
}

struct Ctx<'a> {
    doc: &'a Document,
    styles: &'a ComputedStyleMap,
    viewport: Viewport,
    boxes: HashMap<NodeId, Geometry>,
    fragments: HashMap<NodeId, Vec<Rect>>,
    /// (node, containing block element or None for viewport)
    abs_queue: Vec<(NodeId, Option<NodeId>)>,
    /// Track sizes handed from a parent grid to a subgrid item:
    /// (column widths for its column span, row heights for its row span).
    pending_subgrid: Option<(Vec<f64>, Vec<f64>)>,
}

impl<'a> Ctx<'a> {
    fn style(&self, id: NodeId, prop: &str) -> &str {
        self.styles
            .get(&id)
            .and_then(|map| map.get(prop))
            .map(String::as_str)
            .unwrap_or("")
    }

    fn tag(&self, id: NodeId) -> &str {
        self.doc.tag_name(id).unwrap_or("")
    }

    fn display(&self, id: NodeId) -> &str {
        let d = self.style(id, "display");
        if d.is_empty() { "inline" } else { d }
    }

    fn font_size(&self, id: NodeId) -> f64 {
        let raw = self.style(id, "font-size").trim().to_ascii_lowercase();
        let parent = self
            .doc
            .parent(id)
            .filter(|p| self.doc.is_element(*p))
            .map(|p| self.font_size(p))
            .unwrap_or(16.0);
        match raw.as_str() {
            "" | "medium" => parent,
            "xx-small" => 9.0,
            "x-small" => 10.0,
            "small" => 13.0,
            "large" => 18.0,
            "x-large" => 24.0,
            "xx-large" => 32.0,
            "smaller" => parent / 1.2,
            "larger" => parent * 1.2,
            _ => self.length(&raw, Some(parent), parent).unwrap_or(parent),
        }
    }

    fn line_height(&self, id: NodeId) -> f64 {
        let fs = self.font_size(id);
        let raw = self.style(id, "line-height").trim().to_ascii_lowercase();
        if raw.is_empty() || raw == "normal" {
            return fs * font::metrics(self.text_style(id).family).line_height_normal();
        }
        if let Ok(n) = raw.parse::<f64>() {
            return n * fs;
        }
        self.length(&raw, Some(fs), fs).unwrap_or(fs * font::metrics(self.text_style(id).family).line_height_normal())
    }

    fn text_style(&self, id: NodeId) -> TextStyle {
        let weight_raw = self.style(id, "font-weight").trim().to_ascii_lowercase();
        let weight = match weight_raw.as_str() {
            "bold" | "bolder" => 700,
            "lighter" => 300,
            "normal" | "" => 400,
            other => other.parse().unwrap_or(400),
        };
        TextStyle {
            family: font::resolve_family(self.style(id, "font-family")),
            size: self.font_size(id),
            weight,
            italic: matches!(self.style(id, "font-style").trim(), "italic" | "oblique"),
            kerning: self.style(id, "font-kerning").trim() != "none",
            letter_spacing: self.length(self.style(id, "letter-spacing"), None, self.font_size(id)).unwrap_or(0.0),
            word_spacing: self.length(self.style(id, "word-spacing"), None, self.font_size(id)).unwrap_or(0.0),
        }
    }

    fn measure_text(&self, id: NodeId, text: &str) -> f64 {
        font::measure(text, &self.text_style(id))
    }

    /// Length with font-relative units resolved against the element's
    /// own metrics: ch (zero advance), ex (x-height), cap, ic, lh.
    fn len(&self, id: NodeId, raw: &str, basis: Option<f64>, fs: f64) -> Option<f64> {
        let v = raw.trim().to_ascii_lowercase();
        if let Some((num, unit)) = split_number_unit(&v) {
            let m = font::metrics(self.text_style(id).family);
            return Some(match unit {
                "ch" => num * fs * m.zero_advance / m.units_per_em,
                "ex" => num * fs * m.x_height / m.units_per_em,
                "cap" => num * fs * m.cap_height / m.units_per_em,
                "ic" => num * fs,
                "lh" => num * self.line_height(id),
                "rlh" => num * 16.0 * m.line_height_normal(),
                _ => return self.length(raw, basis, fs),
            });
        }
        self.length(raw, basis, fs)
    }

    /// Resolve a CSS length. `basis` is the percentage basis, `fs` the
    /// element font size for em. Supports px/em/rem/%/vw/vh/pt/pc/cm/mm/in,
    /// unitless zero, and calc()/min()/max()/clamp() over + and - terms.
    fn length(&self, raw: &str, basis: Option<f64>, fs: f64) -> Option<f64> {
        let v = raw.trim().to_ascii_lowercase();
        if v.is_empty() || v == "auto" || v == "none" || v == "normal" {
            return None;
        }
        for (name, _) in [("calc(", 0), ("min(", 1), ("max(", 2), ("clamp(", 3)] {
            if let Some(inner) = v.strip_prefix(name).and_then(|s| s.strip_suffix(')')) {
                let args: Vec<f64> = split_top_level(inner, ',')
                    .iter()
                    .filter_map(|a| self.length(a, basis, fs))
                    .collect();
                if args.is_empty() {
                    return None;
                }
                return Some(match name {
                    "min(" => args.iter().cloned().fold(f64::INFINITY, f64::min),
                    "max(" => args.iter().cloned().fold(f64::NEG_INFINITY, f64::max),
                    "clamp(" if args.len() >= 3 => args[1].clamp(args[0], args[2]),
                    _ => args[0],
                });
            }
        }
        // calc body without wrapper, or plain sum of terms.
        if v.contains('+') || (v.contains('-') && !v.starts_with('-')) {
            let mut total = 0.0;
            let mut sign = 1.0;
            let mut term = String::new();
            let mut depth = 0i32;
            let mut any = false;
            for ch in v.chars() {
                match ch {
                    '(' => { depth += 1; term.push(ch); }
                    ')' => { depth -= 1; term.push(ch); }
                    '+' | '-' if depth == 0 && !term.trim().is_empty() => {
                        total += sign * self.length(term.trim(), basis, fs)?;
                        any = true;
                        sign = if ch == '+' { 1.0 } else { -1.0 };
                        term.clear();
                    }
                    _ => term.push(ch),
                }
            }
            if any || sign < 0.0 {
                total += sign * self.length(term.trim(), basis, fs)?;
                return Some(total);
            }
        }
        let (num, unit) = split_number_unit(&v)?;
        Some(match unit {
            "" | "px" => num,
            "em" => num * fs,
            "rem" => num * 16.0,
            "%" => num / 100.0 * basis?,
            "vw" => num / 100.0 * self.viewport.width,
            "vh" => num / 100.0 * self.viewport.height,
            "vmin" => num / 100.0 * self.viewport.width.min(self.viewport.height),
            "vmax" => num / 100.0 * self.viewport.width.max(self.viewport.height),
            "pt" => num * 96.0 / 72.0,
            "pc" => num * 16.0,
            "in" => num * 96.0,
            "cm" => num * 96.0 / 2.54,
            "mm" => num * 96.0 / 25.4,
            "ch" => num * fs * 0.5,
            "ex" => num * fs * 0.5,
            _ => return None,
        })
    }

    fn edges(&self, id: NodeId, kind: &str, cbw: f64) -> Edges {
        let fs = self.font_size(id);
        let get = |side: &str| {
            self.length(self.style(id, &format!("{kind}-{side}")), Some(cbw), fs)
                .unwrap_or(0.0)
                .max(0.0)
        };
        Edges { top: get("top"), right: get("right"), bottom: get("bottom"), left: get("left") }
    }

    fn margins(&self, id: NodeId, cbw: f64) -> (Edges, bool, bool) {
        let fs = self.font_size(id);
        let raw = |side: &str| self.style(id, &format!("margin-{side}")).trim().to_ascii_lowercase();
        let val = |side: &str| self.length(&raw(side), Some(cbw), fs).unwrap_or(0.0);
        (
            Edges { top: val("top"), right: val("right"), bottom: val("bottom"), left: val("left") },
            raw("left") == "auto",
            raw("right") == "auto",
        )
    }

    fn borders(&self, id: NodeId) -> Edges {
        let fs = self.font_size(id);
        let get = |side: &str| {
            let style = self.style(id, &format!("border-{side}-style"));
            if style.is_empty() || style == "none" || style == "hidden" {
                return 0.0;
            }
            match self.style(id, &format!("border-{side}-width")).trim() {
                "thin" => 1.0,
                "medium" | "" => 3.0,
                "thick" => 5.0,
                raw => self.length(raw, None, fs).unwrap_or(0.0).max(0.0),
            }
        };
        Edges { top: get("top"), right: get("right"), bottom: get("bottom"), left: get("left") }
    }

    fn is_replaced(&self, id: NodeId) -> bool {
        REPLACED.contains(&self.tag(id))
    }

    fn intrinsic_size(&self, id: NodeId) -> (f64, f64) {
        let attr = |name: &str| {
            self.doc
                .attribute(id, name)
                .and_then(|v| v.trim().trim_end_matches("px").parse::<f64>().ok())
        };
        let (dw, dh) = match self.tag(id) {
            "img" | "video" | "canvas" | "iframe" | "embed" | "object" | "svg" => (300.0, 150.0),
            "input" => match self.doc.attribute(id, "type").unwrap_or("text") {
                "checkbox" | "radio" => (13.0, 13.0),
                "hidden" => (0.0, 0.0),
                "submit" | "button" | "reset" => {
                    let label = self.doc.attribute(id, "value").unwrap_or("Submit");
                    (self.measure_text(id, label) + 16.0, 24.0)
                }
                _ => (170.0, 24.0),
            },
            "button" => {
                let label = self.doc.text_content(id);
                (self.measure_text(id, label.trim()) + 16.0, 24.0)
            }
            "select" => (140.0, 24.0),
            "textarea" => {
                let cols = attr("cols").unwrap_or(20.0);
                let rows = attr("rows").unwrap_or(2.0);
                (cols * self.font_size(id) * font::metrics(Family::Mono).zero_advance / 1000.0 + 8.0, rows * self.line_height(id) + 8.0)
            }
            "audio" => (300.0, 40.0),
            "meter" | "progress" => (160.0, 16.0),
            _ => (0.0, 0.0),
        };
        (attr("width").unwrap_or(dw), attr("height").unwrap_or(dh))
    }

    fn aspect_ratio(&self, id: NodeId) -> Option<f64> {
        let raw = self.style(id, "aspect-ratio").trim().to_ascii_lowercase();
        if raw.is_empty() || raw == "auto" {
            if self.is_replaced(id) {
                let (w, h) = self.intrinsic_size(id);
                if w > 0.0 && h > 0.0 {
                    return Some(w / h);
                }
            }
            return None;
        }
        let raw = raw.strip_prefix("auto ").unwrap_or(&raw);
        if let Some((a, b)) = raw.split_once('/') {
            let a: f64 = a.trim().parse().ok()?;
            let b: f64 = b.trim().parse().ok()?;
            if b != 0.0 {
                return Some(a / b);
            }
            return None;
        }
        raw.parse().ok()
    }

    fn clamp_size(&self, id: NodeId, w: f64, h: Option<f64>, cbw: f64, cbh: Option<f64>) -> (f64, Option<f64>) {
        let fs = self.font_size(id);
        let mut w = w.max(0.0);
        if let Some(min) = self.length(self.style(id, "min-width"), Some(cbw), fs) {
            w = w.max(min);
        }
        if let Some(max) = self.length(self.style(id, "max-width"), Some(cbw), fs) {
            w = w.min(max);
        }
        let h = h.map(|mut h| {
            h = h.max(0.0);
            if let Some(min) = self.length(self.style(id, "min-height"), cbh, fs) {
                h = h.max(min);
            }
            if let Some(max) = self.length(self.style(id, "max-height"), cbh, fs) {
                h = h.min(max);
            }
            h
        });
        (w, h)
    }

    /// Max-content width approximation (border box), deterministic.
    fn measure_max_content(&self, id: NodeId) -> f64 {
        let fs = self.font_size(id);
        let pad = self.edges(id, "padding", 0.0);
        let border = self.borders(id);
        let extra = pad.horizontal() + border.horizontal();
        if let Some(w) = self.length(self.style(id, "width"), None, fs) {
            return if self.style(id, "box-sizing") == "border-box" { w } else { w + extra };
        }
        if self.display(id) == "none" {
            return 0.0;
        }
        if self.is_replaced(id) {
            return self.intrinsic_size(id).0 + extra;
        }
        let display = self.display(id).to_string();
        let children: Vec<NodeId> = self.doc.children(id);
        let child_outer = |ctx: &Self, child: NodeId| -> f64 {
            match &ctx.doc.get(child).map(|n| &n.kind) {
                Some(NodeKind::Text(text)) => {
                    let _ = fs;
                    text.split('\n').map(|line| ctx.measure_text(id, line.trim())).fold(0.0, f64::max)
                }
                Some(NodeKind::Element(_)) => {
                    if ctx.display(child) == "none"
                        || matches!(ctx.style(child, "position"), "absolute" | "fixed")
                    {
                        0.0
                    } else {
                        let (m, _, _) = ctx.margins(child, 0.0);
                        ctx.measure_max_content(child) + m.horizontal()
                    }
                }
                _ => 0.0,
            }
        };
        let inner = if display.contains("flex") && !self.style(id, "flex-direction").starts_with("column") {
            children.iter().map(|c| child_outer(self, *c)).sum::<f64>()
                + self.gap(id, "column-gap") * children.len().saturating_sub(1) as f64
        } else if display.contains("grid") {
            let tracks = parse_tracks(self.style(id, "grid-template-columns"));
            let fixed: f64 = tracks
                .iter()
                .map(|t| match t {
                    Track::Fixed(v) => *v,
                    _ => 0.0,
                })
                .sum();
            if fixed > 0.0 {
                fixed
            } else {
                children.iter().map(|c| child_outer(self, *c)).fold(0.0, f64::max)
            }
        } else if display == "table" || self.tag(id) == "table" {
            // Sum of widest cell per column.
            let mut cols: Vec<f64> = Vec::new();
            for row in self.table_rows(id) {
                for (i, cell) in self.row_cells(row).into_iter().enumerate() {
                    let w = child_outer(self, cell);
                    if i >= cols.len() {
                        cols.resize(i + 1, 0.0);
                    }
                    cols[i] = cols[i].max(w);
                }
            }
            cols.iter().sum()
        } else if display == "inline" || display == "inline-block" {
            children.iter().map(|c| child_outer(self, *c)).sum()
        } else {
            // Block: inline runs sum, block children take the max.
            let mut best = 0.0f64;
            let mut run = 0.0f64;
            for child in &children {
                let is_block = self.doc.is_element(*child)
                    && is_block_level(self.display(*child))
                    && !matches!(self.style(*child, "position"), "absolute" | "fixed");
                if is_block {
                    best = best.max(run);
                    run = 0.0;
                    best = best.max(child_outer(self, *child));
                } else {
                    run += child_outer(self, *child);
                }
            }
            best.max(run)
        };
        let (w, _) = self.clamp_size(id, inner + extra, None, 0.0, None);
        w
    }

    fn gap(&self, id: NodeId, prop: &str) -> f64 {
        let raw = self.style(id, prop);
        let raw = if raw.is_empty() || raw == "normal" { self.style(id, "gap") } else { raw };
        let first = raw.split_whitespace().next().unwrap_or("");
        self.length(first, None, self.font_size(id)).unwrap_or(0.0).max(0.0)
    }

    fn zero_subtree(&mut self, id: NodeId, x: f64, y: f64) {
        self.boxes.insert(id, Geometry { x, y, ..Default::default() });
        for child in self.doc.children(id) {
            self.zero_subtree(child, x, y);
        }
        if let Some(contents) = self.doc.element(id).and_then(|d| d.template_contents) {
            self.zero_subtree(contents, x, y);
        }
    }

    fn shift_subtree(&mut self, id: NodeId, dx: f64, dy: f64) {
        if dx == 0.0 && dy == 0.0 {
            return;
        }
        let mut all = vec![id];
        all.extend(self.doc.descendants(id));
        for node in all {
            if let Some(g) = self.boxes.get_mut(&node) {
                g.x += dx;
                g.y += dy;
            }
            if let Some(frags) = self.fragments.get_mut(&node) {
                for f in frags {
                    f.x += dx;
                    f.y += dy;
                }
            }
        }
    }

    fn clear_fragments_subtree(&mut self, id: NodeId) {
        self.fragments.remove(&id);
        for d in self.doc.descendants(id) {
            self.fragments.remove(&d);
        }
    }

    /// Lay out one element with its border box at (x, y). Returns border
    /// box size. Containing block width/height drive percentages.
    fn layout_box(&mut self, id: NodeId, x: f64, y: f64, cbw: f64, cbh: Option<f64>, opts: Opts) -> (f64, f64) {
        self.clear_fragments_subtree(id);
        if self.display(id) == "none" || self.tag(id) == "template" {
            self.zero_subtree(id, x, y);
            return (0.0, 0.0);
        }
        let fs = self.font_size(id);
        let pad = self.edges(id, "padding", cbw);
        let border = self.borders(id);
        let (margin, _, _) = self.margins(id, cbw);
        let border_box = self.style(id, "box-sizing") == "border-box";
        let extra_w = pad.horizontal() + border.horizontal();
        let extra_h = pad.vertical() + border.vertical();

        // Content width.
        let css_w = self.len(id, self.style(id, "width"), Some(cbw), fs)
            .map(|w| if border_box { (w - extra_w).max(0.0) } else { w });
        let mut content_w = if let Some(w) = opts.forced_content_w {
            w.max(0.0)
        } else if let Some(w) = css_w {
            w
        } else if self.is_replaced(id) {
            self.intrinsic_size(id).0
        } else if opts.shrink_to_fit || self.display(id) == "inline-block" {
            (self.measure_max_content(id) - extra_w).max(0.0).min((cbw - margin.horizontal() - extra_w).max(0.0))
        } else {
            (cbw - margin.horizontal() - extra_w).max(0.0)
        };
        let css_h = self.len(id, self.style(id, "height"), cbh, fs)
            .map(|h| if border_box { (h - extra_h).max(0.0) } else { h });
        let mut content_h = opts.forced_content_h.or(css_h);
        if let Some(ratio) = self.aspect_ratio(id) {
            if content_h.is_none() && (css_w.is_some() || opts.forced_content_w.is_some() || self.is_replaced(id)) {
                content_h = Some(content_w / ratio);
            } else if css_w.is_none() && opts.forced_content_w.is_none() {
                if let Some(h) = content_h {
                    content_w = h * ratio;
                }
            }
        }
        let (clamped_w, clamped_h) = self.clamp_size(
            id,
            if border_box { content_w + extra_w } else { content_w },
            content_h.map(|h| if border_box { h + extra_h } else { h }),
            cbw,
            cbh,
        );
        content_w = if border_box { (clamped_w - extra_w).max(0.0) } else { clamped_w };
        content_h = clamped_h.map(|h| if border_box { (h - extra_h).max(0.0) } else { h });

        let content_x = x + border.left + pad.left;
        let content_y = y + border.top + pad.top;
        // Placeholder so absolutely positioned descendants can find us.
        self.boxes.insert(id, Geometry {
            x, y,
            width: content_w + extra_w,
            height: content_h.unwrap_or(0.0) + extra_h,
            content_width: content_w,
            content_height: content_h.unwrap_or(0.0),
            client_width: content_w + pad.horizontal(),
            client_height: content_h.unwrap_or(0.0) + pad.vertical(),
            ..Default::default()
        });

        let auto_h = if self.is_replaced(id) && !matches!(self.tag(id), "button") {
            if content_h.is_none() {
                content_h = Some(self.intrinsic_size(id).1);
            }
            content_h.unwrap_or(0.0)
        } else if self.tag(id) == "frameset" {
            self.layout_frameset(id, content_x, content_y, content_w, content_h.unwrap_or(cbh.unwrap_or(self.viewport.height)))
        } else {
            self.layout_children(id, content_x, content_y, content_w, content_h)
        };
        let final_content_h = content_h.unwrap_or(auto_h);
        let (_, clamped) = self.clamp_size(id, content_w, Some(final_content_h), cbw, cbh);
        let final_content_h = clamped.unwrap_or(final_content_h);

        let width = content_w + extra_w;
        let height = final_content_h + extra_h;
        let client_w = content_w + pad.horizontal();
        let client_h = final_content_h + pad.vertical();
        // Scroll extents from descendant border boxes, relative to the
        // padding box origin.
        let mut scroll_w = client_w;
        let mut scroll_h = client_h;
        for d in self.doc.descendants(id) {
            if let Some(g) = self.boxes.get(&d) {
                if g.width > 0.0 || g.height > 0.0 {
                    scroll_w = scroll_w.max(g.x + g.rect_width.max(g.width) - (x + border.left));
                    scroll_h = scroll_h.max(g.y + g.rect_height.max(g.height) - (y + border.top));
                }
            }
        }
        self.boxes.insert(id, Geometry {
            x, y, width, height,
            content_width: content_w,
            content_height: final_content_h,
            client_width: client_w,
            client_height: client_h,
            scroll_width: scroll_w.max(client_w),
            scroll_height: scroll_h.max(client_h),
            overflow_x: scroll_w > client_w + 0.5,
            overflow_y: scroll_h > client_h + 0.5,
            rect_width: 0.0,
            rect_height: 0.0,
            transform: None,
        });

        // Relative positioning and translate transforms shift the painted
        // box without affecting flow.
        let mut dx = 0.0;
        let mut dy = 0.0;
        if matches!(self.style(id, "position"), "relative" | "sticky") {
            if let Some(left) = self.length(self.style(id, "left"), Some(cbw), fs) {
                dx += left;
            } else if let Some(right) = self.length(self.style(id, "right"), Some(cbw), fs) {
                dx -= right;
            }
            if let Some(top) = self.length(self.style(id, "top"), cbh, fs) {
                dy += top;
            } else if let Some(bottom) = self.length(self.style(id, "bottom"), cbh, fs) {
                dy -= bottom;
            }
        }
        if dx != 0.0 || dy != 0.0 {
            self.shift_subtree(id, dx, dy);
        }
        // Full 2D transform list as one affine matrix about
        // transform-origin. Painted geometry (x/y/rect size) becomes
        // the axis-aligned bounding box; layout size is preserved.
        if let Some(matrix) = self.transform_matrix(id, width, height) {
            let origin = self.transform_origin(id, width, height);
            let current = self.boxes.get(&id).copied().unwrap_or_default();
            let ox = current.x + origin.0;
            let oy = current.y + origin.1;
            let effective = mat_mul(
                [1.0, 0.0, 0.0, 1.0, ox, oy],
                mat_mul(matrix, [1.0, 0.0, 0.0, 1.0, -ox, -oy]),
            );
            if let Some(g) = self.boxes.get_mut(&id) {
                g.transform = Some(effective);
            }
            self.apply_matrix_subtree(id, effective);
        }
        (width, height)
    }


    fn transform_origin(&self, id: NodeId, w: f64, h: f64) -> (f64, f64) {
        let raw = self.style(id, "transform-origin").trim().to_ascii_lowercase();
        let fs = self.font_size(id);
        let mut x = w / 2.0;
        let mut y = h / 2.0;
        let mut seen_x = false;
        for token in raw.split_whitespace() {
            match token {
                "left" => { x = 0.0; seen_x = true; }
                "right" => { x = w; seen_x = true; }
                "top" => { y = 0.0; }
                "bottom" => { y = h; }
                "center" => {
                    if !seen_x { x = w / 2.0; seen_x = true; } else { y = h / 2.0; }
                }
                other => {
                    if !seen_x {
                        x = self.length(other, Some(w), fs).unwrap_or(x);
                        seen_x = true;
                    } else {
                        y = self.length(other, Some(h), fs).unwrap_or(y);
                    }
                }
            }
        }
        (x, y)
    }

    /// Parse a CSS transform list into one affine matrix [a,b,c,d,e,f]
    /// mapping (x,y) to (a*x + c*y + e, b*x + d*y + f). Supports
    /// translate/scale/rotate/skew/matrix/matrix3d (2D projection),
    /// rotateX/rotateY as cosine foreshortening, perspective as identity
    /// (no 3D projection in the geometry model).
    fn transform_matrix(&self, id: NodeId, w: f64, h: f64) -> Option<[f64; 6]> {
        let raw = self.style(id, "transform").trim().to_ascii_lowercase();
        if raw.is_empty() || raw == "none" {
            return None;
        }
        let fs = self.font_size(id);
        let len_x = |v: &str| self.length(v.trim(), Some(w), fs).unwrap_or(0.0);
        let len_y = |v: &str| self.length(v.trim(), Some(h), fs).unwrap_or(0.0);
        let angle = |v: &str| -> f64 {
            let v = v.trim();
            if let Some(n) = v.strip_suffix("deg") { n.parse::<f64>().unwrap_or(0.0).to_radians() }
            else if let Some(n) = v.strip_suffix("rad") { n.parse().unwrap_or(0.0) }
            else if let Some(n) = v.strip_suffix("turn") { n.parse::<f64>().unwrap_or(0.0) * std::f64::consts::TAU }
            else if let Some(n) = v.strip_suffix("grad") { n.parse::<f64>().unwrap_or(0.0) * std::f64::consts::PI / 200.0 }
            else { v.parse::<f64>().unwrap_or(0.0).to_radians() }
        };
        let num = |v: &str| v.trim().trim_end_matches('%').parse::<f64>().unwrap_or(0.0)
            / if v.trim().ends_with('%') { 100.0 } else { 1.0 };
        let mut result = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
        let mut rest = raw.as_str();
        let mut any = false;
        while let Some(open) = rest.find('(') {
            let name = rest[..open].trim().rsplit(char::is_whitespace).next().unwrap_or("");
            let Some(close) = rest[open..].find(')') else { break };
            let args: Vec<&str> = rest[open + 1..open + close].split(',').collect();
            let arg = |i: usize| args.get(i).copied().unwrap_or("0");
            let m: [f64; 6] = match name {
                "translate" | "translate3d" => [1.0, 0.0, 0.0, 1.0, len_x(arg(0)), len_y(arg(1))],
                "translatex" => [1.0, 0.0, 0.0, 1.0, len_x(arg(0)), 0.0],
                "translatey" => [1.0, 0.0, 0.0, 1.0, 0.0, len_y(arg(0))],
                "scale" | "scale3d" => {
                    let sx = num(arg(0));
                    let sy = if args.len() > 1 { num(arg(1)) } else { sx };
                    [sx, 0.0, 0.0, sy, 0.0, 0.0]
                }
                "scalex" => [num(arg(0)), 0.0, 0.0, 1.0, 0.0, 0.0],
                "scaley" => [1.0, 0.0, 0.0, num(arg(0)), 0.0, 0.0],
                "rotate" | "rotatez" => {
                    let a = angle(arg(0));
                    [a.cos(), a.sin(), -a.sin(), a.cos(), 0.0, 0.0]
                }
                "rotatex" => [1.0, 0.0, 0.0, angle(arg(0)).cos(), 0.0, 0.0],
                "rotatey" => [angle(arg(0)).cos(), 0.0, 0.0, 1.0, 0.0, 0.0],
                "skew" => [1.0, angle(arg(1)).tan(), angle(arg(0)).tan(), 1.0, 0.0, 0.0],
                "skewx" => [1.0, 0.0, angle(arg(0)).tan(), 1.0, 0.0, 0.0],
                "skewy" => [1.0, angle(arg(0)).tan(), 0.0, 1.0, 0.0, 0.0],
                "matrix" => [num(arg(0)), num(arg(1)), num(arg(2)), num(arg(3)), num(arg(4)), num(arg(5))],
                "matrix3d" => [num(arg(0)), num(arg(1)), num(arg(4)), num(arg(5)), num(arg(12)), num(arg(13))],
                "perspective" => [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                _ => [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            };
            result = mat_mul(result, m);
            any = true;
            rest = &rest[open + close + 1..];
        }
        if any && result != [1.0, 0.0, 0.0, 1.0, 0.0, 0.0] {
            Some(result)
        } else {
            None
        }
    }

    fn apply_matrix_subtree(&mut self, id: NodeId, m: [f64; 6]) {
        let mut all = vec![id];
        all.extend(self.doc.descendants(id));
        for node in all {
            if let Some(g) = self.boxes.get_mut(&node) {
                if g.width > 0.0 || g.height > 0.0 {
                    let rw = if g.rect_width > 0.0 { g.rect_width } else { g.width };
                    let rh = if g.rect_height > 0.0 { g.rect_height } else { g.height };
                    let corners = [
                        (g.x, g.y), (g.x + rw, g.y), (g.x, g.y + rh), (g.x + rw, g.y + rh),
                    ];
                    let mut min_x = f64::INFINITY;
                    let mut min_y = f64::INFINITY;
                    let mut max_x = f64::NEG_INFINITY;
                    let mut max_y = f64::NEG_INFINITY;
                    for (px, py) in corners {
                        let tx = m[0] * px + m[2] * py + m[4];
                        let ty = m[1] * px + m[3] * py + m[5];
                        min_x = min_x.min(tx); max_x = max_x.max(tx);
                        min_y = min_y.min(ty); max_y = max_y.max(ty);
                    }
                    g.x = min_x;
                    g.y = min_y;
                    g.rect_width = max_x - min_x;
                    g.rect_height = max_y - min_y;
                }
            }
            if let Some(frags) = self.fragments.get_mut(&node) {
                for f in frags.iter_mut() {
                    let corners = [(f.x, f.y), (f.x + f.w, f.y), (f.x, f.y + f.h), (f.x + f.w, f.y + f.h)];
                    let mut min_x = f64::INFINITY;
                    let mut min_y = f64::INFINITY;
                    let mut max_x = f64::NEG_INFINITY;
                    let mut max_y = f64::NEG_INFINITY;
                    for (px, py) in corners {
                        let tx = m[0] * px + m[2] * py + m[4];
                        let ty = m[1] * px + m[3] * py + m[5];
                        min_x = min_x.min(tx); max_x = max_x.max(tx);
                        min_y = min_y.min(ty); max_y = max_y.max(ty);
                    }
                    *f = Rect { x: min_x, y: min_y, w: max_x - min_x, h: max_y - min_y };
                }
            }
        }
    }

    fn layout_children(&mut self, id: NodeId, cx: f64, cy: f64, cw: f64, ch: Option<f64>) -> f64 {
        // Outermost vertical writing-mode container: lay out in virtual
        // horizontal coordinates, then transpose the subtree. Nested
        // vertical containers inherit and are already in virtual space.
        let writing = self.style(id, "writing-mode").to_string();
        if writing.starts_with("vertical") || writing.starts_with("sideways") {
            let parent_vertical = self.doc.parent(id)
                .map(|parent| {
                    let pw = self.style(parent, "writing-mode");
                    pw.starts_with("vertical") || pw.starts_with("sideways")
                })
                .unwrap_or(false);
            if !parent_vertical {
                return self.layout_vertical(id, cx, cy, cw, ch, &writing);
            }
        }
        if self.is_multicol(id) {
            return self.layout_multicol(id, cx, cy, cw, ch);
        }
        let display = self.display(id).to_string();
        if display.contains("flex") {
            return self.layout_flex(id, cx, cy, cw, ch);
        }
        if display.contains("grid") {
            return self.layout_grid(id, cx, cy, cw, ch);
        }
        if display == "table" || self.tag(id) == "table" {
            return self.layout_table(id, cx, cy, cw, ch);
        }
        self.layout_block_children(id, cx, cy, cw, ch)
    }


    fn is_multicol(&self, id: NodeId) -> bool {
        if !matches!(self.display(id), "block" | "flow-root" | "list-item") {
            return false;
        }
        let count = self.style(id, "column-count").trim();
        let width = self.style(id, "column-width").trim();
        (count.parse::<u32>().map(|n| n > 1).unwrap_or(false))
            || (!width.is_empty() && width != "auto")
    }

    /// Multi-column layout: segments (block children, inline runs) are
    /// measured at column width, balanced across columns with
    /// break-inside avoidance per segment, column-span: all breaks the
    /// column row at full width. Inline runs do not split mid-run.
    fn layout_multicol(&mut self, id: NodeId, cx: f64, cy: f64, cw: f64, ch: Option<f64>) -> f64 {
        let fs = self.font_size(id);
        let gap = {
            let raw = self.style(id, "column-gap").trim().to_string();
            if raw.is_empty() || raw == "normal" {
                fs // column-gap: normal is 1em in multicol
            } else {
                self.length(&raw, Some(cw), fs).unwrap_or(fs).max(0.0)
            }
        };
        let count_cap = self.style(id, "column-count").trim().parse::<usize>().ok();
        let width_cap = self.len(id, self.style(id, "column-width"), Some(cw), fs);
        let mut n = count_cap.unwrap_or(usize::MAX);
        if let Some(w) = width_cap {
            if w > 0.0 {
                n = n.min((((cw + gap) / (w + gap)).floor() as usize).max(1));
            }
        }
        if n == usize::MAX {
            n = 1;
        }
        let n = n.clamp(1, 64);
        let col_w = ((cw - gap * (n - 1) as f64) / n as f64).max(0.0);

        // Segment the children: inline runs together, block children
        // alone, spanners alone at full width.
        struct Segment { nodes: Vec<NodeId>, span_all: bool, break_before: bool }
        let children = self.doc.children(id);
        let mut segments: Vec<Segment> = Vec::new();
        let mut index = 0;
        while index < children.len() {
            let child = children[index];
            let is_block = self.doc.is_element(child)
                && self.display(child) != "none"
                && is_block_level(self.display(child))
                && !matches!(self.style(child, "position"), "absolute" | "fixed");
            if is_block {
                segments.push(Segment {
                    nodes: vec![child],
                    span_all: self.style(child, "column-span") == "all",
                    break_before: matches!(self.style(child, "break-before"), "column" | "page" | "all"),
                });
                index += 1;
            } else {
                let mut run = Vec::new();
                while index < children.len() {
                    let node = children[index];
                    let node_block = self.doc.is_element(node)
                        && self.display(node) != "none"
                        && is_block_level(self.display(node))
                        && !matches!(self.style(node, "position"), "absolute" | "fixed");
                    if node_block {
                        break;
                    }
                    run.push(node);
                    index += 1;
                }
                if !run.is_empty() {
                    segments.push(Segment { nodes: run, span_all: false, break_before: false });
                }
            }
        }

        let mut total_h = 0.0f64;
        let mut group: Vec<Segment> = Vec::new();
        let flush_group = |ctx: &mut Ctx, group: &mut Vec<Segment>, total_h: &mut f64| {
            if group.is_empty() {
                return;
            }
            // Measure each segment at column width (provisional origin).
            let mut heights: Vec<f64> = Vec::new();
            for segment in group.iter() {
                let h = ctx.layout_block_children_of(id, &segment.nodes, 0.0, 0.0, col_w, ch);
                heights.push(h);
            }
            let fill_auto = ctx.style(id, "column-fill") == "auto" && ch.is_some();
            let target = if fill_auto {
                ch.unwrap()
            } else {
                // Balance: smallest column height that packs into n
                // columns (greedy, break-before forces a new column).
                let total: f64 = heights.iter().sum();
                let mut lo = heights.iter().cloned().fold(0.0, f64::max);
                let mut hi = total.max(lo);
                let packs = |limit: f64, group: &[Segment], heights: &[f64]| -> usize {
                    let mut cols = 1usize;
                    let mut used = 0.0f64;
                    for (i, h) in heights.iter().enumerate() {
                        if (group[i].break_before && used > 0.0)
                            || (used > 0.0 && used + h > limit + 0.5)
                        {
                            cols += 1;
                            used = 0.0;
                        }
                        used += h;
                    }
                    cols
                };
                for _ in 0..40 {
                    let mid = (lo + hi) / 2.0;
                    if packs(mid, group, &heights) <= n {
                        hi = mid;
                    } else {
                        lo = mid;
                    }
                }
                hi
            };
            let mut col = 0usize;
            let mut col_used = 0.0f64;
            let mut max_used = 0.0f64;
            for (i, segment) in group.drain(..).enumerate() {
                let h = heights[i];
                if (segment.break_before && col_used > 0.0)
                    || (col_used > 0.0 && col_used + h > target + 0.5)
                {
                    col += 1;
                    col_used = 0.0;
                }
                let dx = cx + col as f64 * (col_w + gap);
                let dy = cy + *total_h + col_used;
                for node in &segment.nodes {
                    ctx.shift_subtree(*node, dx, dy);
                }
                col_used += h;
                max_used = max_used.max(col_used);
            }
            *total_h += if fill_auto { target } else { max_used };
        };
        for segment in segments {
            if segment.span_all {
                flush_group(self, &mut group, &mut total_h);
                let h = self.layout_block_children_of(id, &segment.nodes, cx, cy + total_h, cw, ch);
                total_h += h;
            } else {
                group.push(segment);
            }
        }
        flush_group(self, &mut group, &mut total_h);
        total_h
    }

    /// Vertical writing mode basics: virtual horizontal layout (inline
    /// direction = physical vertical, block direction = physical
    /// horizontal), then transpose descendant geometry. vertical-rl
    /// stacks columns right to left, vertical-lr left to right.
    fn layout_vertical(&mut self, id: NodeId, cx: f64, cy: f64, cw: f64, ch: Option<f64>, writing: &str) -> f64 {
        let virtual_w = ch.unwrap_or_else(|| {
            self.measure_max_content(id).clamp(0.0, self.viewport.height)
        });
        let display = self.display(id).to_string();
        let virtual_h = if display.contains("flex") {
            self.layout_flex(id, 0.0, 0.0, virtual_w, Some(cw))
        } else if display.contains("grid") {
            self.layout_grid(id, 0.0, 0.0, virtual_w, Some(cw))
        } else {
            self.layout_block_children(id, 0.0, 0.0, virtual_w, Some(cw))
        };
        let rl = writing.contains("rl");
        for node in self.doc.descendants(id) {
            if let Some(g) = self.boxes.get_mut(&node) {
                let (vx, vy) = (g.x, g.y);
                let (vw, vh) = (g.width, g.height);
                let (vrw, vrh) = (
                    if g.rect_width > 0.0 { g.rect_width } else { vw },
                    if g.rect_height > 0.0 { g.rect_height } else { vh },
                );
                g.x = if rl { cx + cw - (vy + vrh) } else { cx + vy };
                g.y = cy + vx;
                g.width = vh;
                g.height = vw;
                g.rect_width = vrh;
                g.rect_height = vrw;
                std::mem::swap(&mut g.content_width, &mut g.content_height);
                std::mem::swap(&mut g.client_width, &mut g.client_height);
                std::mem::swap(&mut g.scroll_width, &mut g.scroll_height);
                std::mem::swap(&mut g.overflow_x, &mut g.overflow_y);
            }
            if let Some(frags) = self.fragments.get_mut(&node) {
                for f in frags.iter_mut() {
                    let old = *f;
                    f.x = if rl { cx + cw - (old.y + old.h) } else { cx + old.y };
                    f.y = cy + old.x;
                    f.w = old.h;
                    f.h = old.w;
                }
            }
        }
        let _ = virtual_h;
        ch.unwrap_or(virtual_w)
    }

    fn containing_block_for(&self, id: NodeId) -> Option<NodeId> {
        let mut current = self.doc.parent(id);
        while let Some(node) = current {
            if self.doc.is_element(node)
                && matches!(self.style(node, "position"), "relative" | "absolute" | "fixed" | "sticky")
            {
                return Some(node);
            }
            current = self.doc.parent(node);
        }
        None
    }

    fn queue_abs(&mut self, id: NodeId) {
        let cb = if self.style(id, "position") == "fixed" {
            None
        } else {
            self.containing_block_for(id)
        };
        self.abs_queue.retain(|(queued, _)| *queued != id);
        self.abs_queue.push((id, cb));
    }

    fn process_abs(&mut self) {
        let mut index = 0;
        while index < self.abs_queue.len() {
            let (id, cb) = self.abs_queue[index];
            index += 1;
            if self.display(id) == "none" {
                self.zero_subtree(id, 0.0, 0.0);
                continue;
            }
            let (cb_x, cb_y, cb_w, cb_h) = match cb.and_then(|cb| self.boxes.get(&cb).map(|g| (cb, *g))) {
                Some((cb_id, g)) => {
                    let b = self.borders(cb_id);
                    (g.x + b.left, g.y + b.top, g.width - b.horizontal(), g.height - b.vertical())
                }
                None => (0.0, 0.0, self.viewport.width, self.viewport.height),
            };
            let fs = self.font_size(id);
            let (margin, _, _) = self.margins(id, cb_w);
            let left = self.length(self.style(id, "left"), Some(cb_w), fs);
            let right = self.length(self.style(id, "right"), Some(cb_w), fs);
            let top = self.length(self.style(id, "top"), Some(cb_h), fs);
            let bottom = self.length(self.style(id, "bottom"), Some(cb_h), fs);
            let pad = self.edges(id, "padding", cb_w);
            let border = self.borders(id);
            let extra_w = pad.horizontal() + border.horizontal();
            let extra_h = pad.vertical() + border.vertical();
            let mut opts = Opts { shrink_to_fit: true, ..Default::default() };
            if self.length(self.style(id, "width"), Some(cb_w), fs).is_none() {
                if let (Some(l), Some(r)) = (left, right) {
                    opts.forced_content_w = Some((cb_w - l - r - margin.horizontal() - extra_w).max(0.0));
                    opts.shrink_to_fit = false;
                }
            }
            if self.length(self.style(id, "height"), Some(cb_h), fs).is_none() {
                if let (Some(t), Some(b)) = (top, bottom) {
                    opts.forced_content_h = Some((cb_h - t - b - margin.vertical() - extra_h).max(0.0));
                }
            }
            let (w, h) = self.layout_box(id, 0.0, 0.0, cb_w, Some(cb_h), opts);
            let x = if let Some(l) = left {
                cb_x + l + margin.left
            } else if let Some(r) = right {
                cb_x + cb_w - r - margin.right - w
            } else {
                cb_x + margin.left
            };
            let y = if let Some(t) = top {
                cb_y + t + margin.top
            } else if let Some(b) = bottom {
                cb_y + cb_h - b - margin.bottom - h
            } else {
                cb_y + margin.top
            };
            let current = self.boxes.get(&id).copied().unwrap_or_default();
            self.shift_subtree(id, x - current.x, y - current.y);
        }
    }


    fn establishes_bfc(&self, id: NodeId) -> bool {
        !matches!(self.style(id, "overflow"), "" | "visible")
            || !matches!(self.style(id, "overflow-x"), "" | "visible")
            || !matches!(self.style(id, "overflow-y"), "" | "visible")
            || matches!(self.style(id, "float"), "left" | "right")
            || matches!(self.style(id, "position"), "absolute" | "fixed")
            || matches!(self.display(id), "flow-root" | "inline-block" | "table-cell" | "table-caption")
            || self.style(id, "contain").contains("layout")
            || self
                .doc
                .parent(id)
                .map(|parent| {
                    let d = self.display(parent);
                    d.contains("flex") || d.contains("grid")
                })
                .unwrap_or(false)
    }

    fn collapses_through_top(&self, id: NodeId, cbw: f64) -> bool {
        self.tag(id) != "html"
            && is_block_level(self.display(id))
            && !self.establishes_bfc(id)
            && self.borders(id).top == 0.0
            && self.edges(id, "padding", cbw).top == 0.0
            && matches!(self.style(id, "clear"), "" | "none")
    }

    fn collapses_through_bottom(&self, id: NodeId, cbw: f64) -> bool {
        let fs = self.font_size(id);
        self.tag(id) != "html"
            && is_block_level(self.display(id))
            && !self.establishes_bfc(id)
            && self.borders(id).bottom == 0.0
            && self.edges(id, "padding", cbw).bottom == 0.0
            && self.len(id, self.style(id, "height"), None, fs).is_none()
            && self.len(id, self.style(id, "min-height"), None, fs).map(|v| v <= 0.0).unwrap_or(true)
    }

    /// First in-flow block child, or None when inline content, a float
    /// clearance, or nothing precedes it (margin cannot collapse through).
    fn first_inflow_block(&self, id: NodeId) -> Option<NodeId> {
        for child in self.doc.children(id) {
            match &self.doc.get(child).map(|n| &n.kind) {
                Some(NodeKind::Text(text)) => {
                    if !text.trim().is_empty() {
                        return None;
                    }
                }
                Some(NodeKind::Element(_)) => {
                    if self.display(child) == "none"
                        || matches!(self.style(child, "position"), "absolute" | "fixed")
                        || matches!(self.style(child, "float"), "left" | "right")
                    {
                        continue;
                    }
                    if is_block_level(self.display(child)) {
                        return Some(child);
                    }
                    return None;
                }
                _ => {}
            }
        }
        None
    }

    fn last_inflow_block(&self, id: NodeId) -> Option<NodeId> {
        for child in self.doc.children(id).into_iter().rev() {
            match &self.doc.get(child).map(|n| &n.kind) {
                Some(NodeKind::Text(text)) => {
                    if !text.trim().is_empty() {
                        return None;
                    }
                }
                Some(NodeKind::Element(_)) => {
                    if self.display(child) == "none"
                        || matches!(self.style(child, "position"), "absolute" | "fixed")
                        || matches!(self.style(child, "float"), "left" | "right")
                    {
                        continue;
                    }
                    if is_block_level(self.display(child)) {
                        return Some(child);
                    }
                    return None;
                }
                _ => {}
            }
        }
        None
    }

    fn is_empty_collapsible(&self, id: NodeId, cbw: f64) -> bool {
        let fs = self.font_size(id);
        if !is_block_level(self.display(id))
            || self.establishes_bfc(id)
            || self.len(id, self.style(id, "height"), None, fs).is_some()
            || self.len(id, self.style(id, "min-height"), None, fs).map(|v| v > 0.0).unwrap_or(false)
        {
            return false;
        }
        let pad = self.edges(id, "padding", cbw);
        let border = self.borders(id);
        if pad.vertical() > 0.0 || border.vertical() > 0.0 {
            return false;
        }
        self.doc.children(id).into_iter().all(|child| match &self.doc.get(child).map(|n| &n.kind) {
            Some(NodeKind::Text(text)) => text.trim().is_empty(),
            Some(NodeKind::Element(_)) => {
                self.display(child) == "none"
                    || matches!(self.style(child, "position"), "absolute" | "fixed")
                    || matches!(self.style(child, "float"), "left" | "right")
                    || self.is_empty_collapsible(child, cbw)
            }
            _ => true,
        })
    }

    /// Margin that actually separates this box from a preceding sibling
    /// or its parent's border edge, after parent-child and empty-block
    /// collapsing through leading descendants.
    fn effective_top_margin(&self, id: NodeId, cbw: f64) -> f64 {
        let (margin, _, _) = self.margins(id, cbw);
        let mut result = margin.top;
        if self.is_empty_collapsible(id, cbw) {
            result = collapse_margins(result, margin.bottom);
        }
        if self.collapses_through_top(id, cbw) {
            // Walk leading empty blocks plus the first solid block:
            // all their top margins adjoin.
            let mut current = id;
            loop {
                let Some(child) = self.first_inflow_block(current) else { break };
                result = collapse_margins(result, self.effective_top_margin(child, cbw));
                if self.is_empty_collapsible(child, cbw) {
                    // Continue to the next sibling after the empty block.
                    let siblings = self.doc.children(current);
                    let pos = siblings.iter().position(|n| *n == child).unwrap_or(0);
                    let next = siblings[pos + 1..].iter().copied().find(|n| {
                        self.doc.is_element(*n)
                            && self.display(*n) != "none"
                            && !matches!(self.style(*n, "position"), "absolute" | "fixed")
                            && !matches!(self.style(*n, "float"), "left" | "right")
                    });
                    match next {
                        Some(next) if is_block_level(self.display(next)) => {
                            result = collapse_margins(result, self.effective_top_margin(next, cbw));
                            if !self.is_empty_collapsible(next, cbw) {
                                break;
                            }
                            // Rare chains of empties: keep scanning via a
                            // synthetic step on the same parent.
                            current = next;
                            if self.first_inflow_block(current).is_none() {
                                break;
                            }
                        }
                        _ => break,
                    }
                } else {
                    break;
                }
            }
        }
        result
    }

    fn effective_bottom_margin(&self, id: NodeId, cbw: f64) -> f64 {
        let (margin, _, _) = self.margins(id, cbw);
        let mut result = margin.bottom;
        if self.is_empty_collapsible(id, cbw) {
            result = collapse_margins(result, margin.top);
        }
        if self.collapses_through_bottom(id, cbw) {
            if let Some(child) = self.last_inflow_block(id) {
                result = collapse_margins(result, self.effective_bottom_margin(child, cbw));
            }
        }
        result
    }

    fn layout_block_children(&mut self, id: NodeId, cx: f64, cy: f64, cw: f64, ch: Option<f64>) -> f64 {
        let children = self.doc.children(id);
        self.layout_block_children_of(id, &children, cx, cy, cw, ch)
    }

    fn layout_block_children_of(&mut self, id: NodeId, children_in: &[NodeId], cx: f64, cy: f64, cw: f64, ch: Option<f64>) -> f64 {
        let children: Vec<NodeId> = children_in.to_vec();
        let mut cursor = cy;
        let mut pending_margin: Option<f64> = None;
        // Leading margins that collapsed through this container's top
        // edge were already accounted for when the container itself was
        // placed (its parent used effective_top_margin), so leading
        // empty blocks and the first solid block sit at the content top.
        let mut leading_collapse = self.collapses_through_top(id, cw);
        let mut floats: Vec<(bool, f64, f64)> = Vec::new(); // (is_left, bottom, width)
        let mut index = 0;
        while index < children.len() {
            let child = children[index];
            match &self.doc.get(child).map(|n| &n.kind) {
                Some(NodeKind::Text(_)) | Some(NodeKind::Element(_)) => {}
                _ => {
                    self.zero_subtree(child, cx, cursor);
                    index += 1;
                    continue;
                }
            }
            if self.doc.is_element(child) {
                if self.display(child) == "none" {
                    self.zero_subtree(child, cx, cursor);
                    index += 1;
                    continue;
                }
                if matches!(self.style(child, "position"), "absolute" | "fixed") {
                    self.queue_abs(child);
                    index += 1;
                    continue;
                }
                let float = self.style(child, "float").to_string();
                if float == "left" || float == "right" {
                    let (margin, _, _) = self.margins(child, cw);
                    let (w, h) = self.layout_box(child, 0.0, 0.0, cw, ch, Opts { shrink_to_fit: true, ..Default::default() });
                    let fx = if float == "left" {
                        cx + margin.left
                    } else {
                        cx + cw - margin.right - w
                    };
                    let fy = cursor + margin.top;
                    self.shift_subtree(child, fx, fy);
                    floats.push((float == "left", fy + h + margin.bottom, w + margin.horizontal()));
                    index += 1;
                    continue;
                }
            }
            let is_block = self.doc.is_element(child) && is_block_level(self.display(child));
            if !is_block {
                // Gather an inline run.
                let mut run = Vec::new();
                while index < children.len() {
                    let node = children[index];
                    let inline = match &self.doc.get(node).map(|n| &n.kind) {
                        Some(NodeKind::Text(_)) => true,
                        Some(NodeKind::Element(_)) => {
                            self.display(node) != "none"
                                && !is_block_level(self.display(node))
                                && !matches!(self.style(node, "position"), "absolute" | "fixed")
                                && !matches!(self.style(node, "float"), "left" | "right")
                        }
                        _ => false,
                    };
                    if !inline {
                        break;
                    }
                    run.push(node);
                    index += 1;
                }
                leading_collapse = false;
                if let Some(m) = pending_margin.take() {
                    cursor += m;
                }
                let height = self.layout_inline_run(id, &run, cx, cursor, cw, &floats);
                cursor += height;
                continue;
            }
            // Block-level child with sibling margin collapsing.
            let (margin, auto_left, auto_right) = self.margins(child, cw);
            let clear = self.style(child, "clear").to_string();
            if clear != "none" && !clear.is_empty() {
                for (is_left, bottom, _) in &floats {
                    if clear == "both" || (clear == "left" && *is_left) || (clear == "right" && !*is_left) {
                        cursor = cursor.max(*bottom);
                    }
                }
            }
            let eff_top = self.effective_top_margin(child, cw);
            let eff_bottom = self.effective_bottom_margin(child, cw);
            let empty_collapsible = self.is_empty_collapsible(child, cw);
            let collapsed = match pending_margin {
                Some(prev) => collapse_margins(prev, eff_top),
                None => eff_top,
            };
            let y = if leading_collapse { cursor } else { cursor + collapsed };
            let (w, h) = self.layout_box(child, cx + margin.left, y, cw, ch, Opts::default());
            if auto_left || auto_right {
                let free = (cw - w - margin.horizontal()).max(0.0);
                let shift = match (auto_left, auto_right) {
                    (true, true) => free / 2.0,
                    (true, false) => free,
                    _ => 0.0,
                };
                self.shift_subtree(child, shift, 0.0);
            }
            if empty_collapsible {
                // Margins collapse through the empty box: it takes no
                // space and its combined margin adjoins the next box.
                if leading_collapse {
                    pending_margin = None;
                } else {
                    pending_margin = Some(collapse_margins(collapsed, eff_bottom));
                }
            } else {
                cursor = y + h;
                pending_margin = Some(eff_bottom);
                leading_collapse = false;
            }
            index += 1;
        }
        let mut height = cursor - cy;
        if let Some(m) = pending_margin {
            // Trailing margin stays inside only when it cannot collapse
            // through the bottom edge (border/padding/BFC/fixed height).
            if ch.is_some() || !self.collapses_through_bottom(id, cw) {
                height += m;
            }
        }
        // Floats extend the container only when it establishes a BFC
        // (overflow other than visible, or floated/absolutely positioned).
        let bfc = self.establishes_bfc(id);
        if bfc {
            for (_, bottom, _) in &floats {
                height = height.max(bottom - cy);
            }
        }
        height.max(0.0)
    }

    fn layout_inline_run(
        &mut self,
        container: NodeId,
        run: &[NodeId],
        x: f64,
        y: f64,
        width: f64,
        floats: &[(bool, f64, f64)],
    ) -> f64 {
        #[derive(Clone)]
        enum Item {
            Word { #[allow(dead_code)] text: String, w: f64, h: f64, owners: Vec<NodeId> },
            Space { w: f64, owners: Vec<NodeId> },
            Atomic { id: NodeId, w: f64, h: f64, owners: Vec<NodeId> },
            Break,
        }
        fn collect(
            ctx: &mut Ctx,
            node: NodeId,
            owners: &mut Vec<NodeId>,
            items: &mut Vec<Item>,
            container: NodeId,
            width: f64,
        ) {
            match &ctx.doc.get(node).map(|n| n.kind.clone()) {
                Some(NodeKind::Text(text)) => {
                    let parent = owners.last().copied().unwrap_or(container);
                    let fs = ctx.font_size(parent);
                    let lh = ctx.line_height(parent);
                    let tstyle = ctx.text_style(parent);
                    let space_w = font::measure(" ", &tstyle);
                    let ws = ctx.style(parent, "white-space").to_string();
                    let preserve = matches!(ws.as_str(), "pre" | "pre-wrap" | "break-spaces");
                    let mut word = String::new();
                    let flush = |word: &mut String, items: &mut Vec<Item>| {
                        if !word.is_empty() {
                            let w = font::measure(word, &tstyle);
                            items.push(Item::Word { text: std::mem::take(word), w, h: lh, owners: owners.clone() });
                        }
                    };
                    for ch in text.chars() {
                        if ch == '\n' && (preserve || ws == "pre-line") {
                            flush(&mut word, items);
                            items.push(Item::Break);
                        } else if ch.is_whitespace() {
                            flush(&mut word, items);
                            if preserve {
                                items.push(Item::Space { w: space_w, owners: owners.clone() });
                            } else if !matches!(items.last(), Some(Item::Space { .. }) | Some(Item::Break) | None) {
                                items.push(Item::Space { w: space_w, owners: owners.clone() });
                            }
                        } else {
                            word.push(ch);
                        }
                    }
                    flush(&mut word, items);
                }
                Some(NodeKind::Element(_)) => {
                    if ctx.display(node) == "none" {
                        ctx.zero_subtree(node, x_zero(), 0.0);
                        return;
                    }
                    if ctx.tag(node) == "br" {
                        items.push(Item::Break);
                        ctx.boxes.insert(node, Geometry { x: 0.0, y: 0.0, width: 0.0, height: ctx.line_height(container), ..Default::default() });
                        return;
                    }
                    let display = ctx.display(node).to_string();
                    if display == "inline" && !ctx.is_replaced(node) {
                        owners.push(node);
                        for child in ctx.doc.children(node) {
                            collect(ctx, child, owners, items, container, width);
                        }
                        owners.pop();
                    } else {
                        // Atomic inline-level box.
                        let (margin, _, _) = ctx.margins(node, width);
                        let (w, h) = ctx.layout_box(node, 0.0, 0.0, width, None, Opts { shrink_to_fit: true, ..Default::default() });
                        items.push(Item::Atomic {
                            id: node,
                            w: w + margin.horizontal(),
                            h: h + margin.vertical(),
                            owners: owners.clone(),
                        });
                    }
                }
                _ => {}
            }
        }
        fn x_zero() -> f64 { 0.0 }

        let mut items: Vec<Item> = Vec::new();
        for node in run {
            let mut owners = vec![*node];
            if matches!(self.doc.get(*node).map(|n| &n.kind), Some(NodeKind::Text(_))) {
                collect(self, *node, &mut owners, &mut items, container, width);
            } else {
                let mut empty = Vec::new();
                collect(self, *node, &mut empty, &mut items, container, width);
            }
        }
        let nowrap = matches!(self.style(container, "white-space"), "nowrap" | "pre");
        let align = self.style(container, "text-align").to_string();
        let mut cursor_y = y;
        let mut line: Vec<Item> = Vec::new();
        let mut line_w = 0.0f64;

        let flush_line = |ctx: &mut Ctx, line: &mut Vec<Item>, line_w: f64, cursor_y: f64, last: bool| -> f64 {
            while matches!(line.last(), Some(Item::Space { .. })) {
                line.pop();
            }
            if line.is_empty() {
                return 0.0;
            }
            let line_h = line
                .iter()
                .map(|item| match item {
                    Item::Word { h, .. } => *h,
                    Item::Atomic { h, .. } => *h,
                    _ => 0.0,
                })
                .fold(ctx.line_height(container), f64::max);
            let (avail_x, avail_w) = float_intrusion(floats, cursor_y, line_h, x, width);
            let mut start_x = avail_x;
            let spaces = line.iter().filter(|i| matches!(i, Item::Space { .. })).count();
            let mut extra_space = 0.0;
            let rtl = ctx.style(container, "direction") == "rtl";
            match align.as_str() {
                "center" => start_x += ((avail_w - line_w) / 2.0).max(0.0),
                "right" => start_x += (avail_w - line_w).max(0.0),
                "end" if !rtl => start_x += (avail_w - line_w).max(0.0),
                "start" | "left" if rtl => start_x += (avail_w - line_w).max(0.0),
                "justify" if !last && spaces > 0 && line_w < avail_w => {
                    extra_space = (avail_w - line_w) / spaces as f64;
                }
                _ => {}
            }
            let mut cx = start_x;
            for item in line.drain(..) {
                match item {
                    Item::Word { w, h, owners, .. } => {
                        let rect = Rect { x: cx, y: cursor_y + line_h - h, w, h };
                        for owner in owners {
                            ctx.fragments.entry(owner).or_default().push(rect);
                        }
                        cx += w;
                    }
                    Item::Space { w, owners } => {
                        let rect = Rect { x: cx, y: cursor_y, w: w + extra_space, h: line_h };
                        for owner in owners {
                            ctx.fragments.entry(owner).or_default().push(rect);
                        }
                        cx += w + extra_space;
                    }
                    Item::Atomic { id, w, h, owners } => {
                        let (margin, _, _) = ctx.margins(id, width);
                        let valign = ctx.style(id, "vertical-align").to_string();
                        let iy = match valign.as_str() {
                            "top" => cursor_y + margin.top,
                            "middle" => cursor_y + (line_h - h) / 2.0 + margin.top,
                            _ => cursor_y + line_h - h + margin.top,
                        };
                        let current = ctx.boxes.get(&id).copied().unwrap_or_default();
                        ctx.shift_subtree(id, cx + margin.left - current.x, iy - current.y);
                        let rect = Rect { x: cx, y: iy, w, h };
                        for owner in owners {
                            ctx.fragments.entry(owner).or_default().push(rect);
                        }
                        cx += w;
                    }
                    Item::Break => {}
                }
            }
            line_h
        };

        for item in items {
            match item {
                Item::Break => {
                    let h = flush_line(self, &mut line, line_w, cursor_y, true);
                    cursor_y += if h == 0.0 { self.line_height(container) } else { h };
                    line_w = 0.0;
                }
                Item::Space { .. } if line.is_empty() => {}
                item => {
                    let item_w = match &item {
                        Item::Word { w, .. } | Item::Space { w, .. } | Item::Atomic { w, .. } => *w,
                        Item::Break => 0.0,
                    };
                    let (_, avail_w) = float_intrusion(floats, cursor_y, self.line_height(container), x, width);
                    if !nowrap && !line.is_empty() && line_w + item_w > avail_w + 0.5 {
                        let h = flush_line(self, &mut line, line_w, cursor_y, false);
                        cursor_y += h;
                        line_w = 0.0;
                        if matches!(item, Item::Space { .. }) {
                            continue;
                        }
                    }
                    line_w += item_w;
                    line.push(item);
                }
            }
        }
        let h = flush_line(self, &mut line, line_w, cursor_y, true);
        cursor_y += h;

        // Inline element geometry is the union of its fragments.
        let mut owners_seen: Vec<NodeId> = Vec::new();
        for node in run {
            owners_seen.push(*node);
            owners_seen.extend(self.doc.descendants(*node));
        }
        for owner in owners_seen {
            if let Some(frags) = self.fragments.get(&owner).cloned() {
                if frags.is_empty() {
                    continue;
                }
                let is_atomic = self.doc.is_element(owner)
                    && (self.display(owner) != "inline" || self.is_replaced(owner));
                if is_atomic {
                    continue;
                }
                let min_x = frags.iter().map(|f| f.x).fold(f64::INFINITY, f64::min);
                let min_y = frags.iter().map(|f| f.y).fold(f64::INFINITY, f64::min);
                let max_x = frags.iter().map(|f| f.x + f.w).fold(f64::NEG_INFINITY, f64::max);
                let max_y = frags.iter().map(|f| f.y + f.h).fold(f64::NEG_INFINITY, f64::max);
                self.boxes.insert(owner, Geometry {
                    x: min_x, y: min_y,
                    width: max_x - min_x, height: max_y - min_y,
                    content_width: max_x - min_x, content_height: max_y - min_y,
                    client_width: max_x - min_x, client_height: max_y - min_y,
                    scroll_width: max_x - min_x, scroll_height: max_y - min_y,
                    overflow_x: false, overflow_y: false,
                    rect_width: 0.0, rect_height: 0.0,
                    transform: None,
                });
            }
        }
        (cursor_y - y).max(0.0)
    }

    fn flex_items(&mut self, id: NodeId) -> Vec<NodeId> {
        let mut items = Vec::new();
        for child in self.doc.children(id) {
            match &self.doc.get(child).map(|n| &n.kind) {
                Some(NodeKind::Element(_)) => {
                    if self.display(child) == "none" {
                        self.zero_subtree(child, 0.0, 0.0);
                    } else if matches!(self.style(child, "position"), "absolute" | "fixed") {
                        self.queue_abs(child);
                    } else {
                        items.push(child);
                    }
                }
                Some(NodeKind::Text(text)) if !text.trim().is_empty() => items.push(child),
                _ => {}
            }
        }
        items.sort_by_key(|item| {
            self.style(*item, "order").trim().parse::<i32>().unwrap_or(0)
        });
        items
    }

    fn layout_flex(&mut self, id: NodeId, cx: f64, cy: f64, cw: f64, ch: Option<f64>) -> f64 {
        let direction = self.style(id, "flex-direction").to_string();
        let row = !direction.starts_with("column");
        let reverse = direction.ends_with("reverse")
            || (row && self.style(id, "direction") == "rtl");
        let wrap = matches!(self.style(id, "flex-wrap"), "wrap" | "wrap-reverse");
        let main_gap = if row { self.gap(id, "column-gap") } else { self.gap(id, "row-gap") };
        let cross_gap = if row { self.gap(id, "row-gap") } else { self.gap(id, "column-gap") };
        let justify = self.style(id, "justify-content").to_string();
        let align_items = self.style(id, "align-items").to_string();
        let items = self.flex_items(id);
        if items.is_empty() {
            return 0.0;
        }
        let container_main = if row { Some(cw) } else { ch };
        let container_cross = if row { ch } else { Some(cw) };

        // Base main sizes (border box).
        let mut base: Vec<f64> = Vec::new();
        for item in &items {
            if !self.doc.is_element(*item) {
                let text = self.doc.text_content(*item);
                base.push(self.measure_text(id, text.trim()));
                continue;
            }
            let fs = self.font_size(*item);
            let basis_raw = self.style(*item, "flex-basis").to_string();
            let basis = if basis_raw.is_empty() || basis_raw == "auto" || basis_raw == "content" {
                None
            } else {
                self.length(&basis_raw, container_main, fs)
            };
            let specified = basis.or_else(|| {
                self.length(self.style(*item, if row { "width" } else { "height" }), container_main, fs)
            });
            let pad = self.edges(*item, "padding", cw);
            let border = self.borders(*item);
            let extra = if row { pad.horizontal() + border.horizontal() } else { pad.vertical() + border.vertical() };
            let size = match specified {
                Some(v) => if self.style(*item, "box-sizing") == "border-box" { v } else { v + extra },
                None => {
                    if row {
                        self.measure_max_content(*item)
                    } else {
                        // Content height at natural width.
                        let (_, h) = self.layout_box(*item, 0.0, 0.0, cw, ch, Opts { shrink_to_fit: true, ..Default::default() });
                        h
                    }
                }
            };
            base.push(size.max(0.0));
        }
        let margins: Vec<Edges> = items
            .iter()
            .map(|item| if self.doc.is_element(*item) { self.margins(*item, cw).0 } else { Edges::default() })
            .collect();
        let outer = |i: usize, size: f64| {
            size + if row { margins[i].horizontal() } else { margins[i].vertical() }
        };

        // Lines.
        let mut lines: Vec<Vec<usize>> = vec![Vec::new()];
        let mut line_main = 0.0f64;
        for i in 0..items.len() {
            let item_outer = outer(i, base[i]);
            if wrap {
                if let Some(limit) = container_main {
                    if !lines.last().unwrap().is_empty() && line_main + main_gap + item_outer > limit + 0.5 {
                        lines.push(Vec::new());
                        line_main = 0.0;
                    }
                }
            }
            if !lines.last().unwrap().is_empty() {
                line_main += main_gap;
            }
            line_main += item_outer;
            lines.last_mut().unwrap().push(i);
        }

        let mut cross_cursor = 0.0f64;
        for line in &lines {
            // Grow / shrink within the line.
            let mut sizes: Vec<f64> = line.iter().map(|i| base[*i]).collect();
            if let Some(limit) = container_main {
                let total: f64 = line.iter().enumerate().map(|(j, i)| outer(*i, sizes[j])).sum::<f64>()
                    + main_gap * line.len().saturating_sub(1) as f64;
                let free = limit - total;
                if free > 0.0 {
                    let grow: Vec<f64> = line
                        .iter()
                        .map(|i| self.style(items[*i], "flex-grow").trim().parse().unwrap_or(0.0))
                        .collect();
                    let total_grow: f64 = grow.iter().sum();
                    if total_grow > 0.0 {
                        for (j, g) in grow.iter().enumerate() {
                            sizes[j] += free * g / total_grow;
                        }
                    }
                } else if free < 0.0 {
                    let shrink: Vec<f64> = line
                        .iter()
                        .enumerate()
                        .map(|(j, i)| {
                            let factor: f64 = self.style(items[*i], "flex-shrink").trim().parse().unwrap_or(1.0);
                            factor * sizes[j]
                        })
                        .collect();
                    let total_shrink: f64 = shrink.iter().sum();
                    if total_shrink > 0.0 {
                        for (j, s) in shrink.iter().enumerate() {
                            sizes[j] = (sizes[j] + free * s / total_shrink).max(0.0);
                        }
                    }
                }
            }
            // Lay out items at provisional origin with resolved main size.
            let mut cross_sizes: Vec<f64> = Vec::new();
            for (j, i) in line.iter().enumerate() {
                let item = items[*i];
                if !self.doc.is_element(item) {
                    let h = self.line_height(id);
                    self.boxes.insert(item, Geometry {
                        x: 0.0, y: 0.0, width: sizes[j], height: h,
                        content_width: sizes[j], content_height: h,
                        client_width: sizes[j], client_height: h,
                        scroll_width: sizes[j], scroll_height: h,
                        ..Default::default()
                    });
                    cross_sizes.push(if row { h } else { sizes[j] });
                    continue;
                }
                let pad = self.edges(item, "padding", cw);
                let border = self.borders(item);
                let opts = if row {
                    Opts {
                        forced_content_w: Some((sizes[j] - pad.horizontal() - border.horizontal()).max(0.0)),
                        ..Default::default()
                    }
                } else {
                    // Cross size is width: stretch to container when auto.
                    let align = self.effective_align(item, &align_items);
                    let stretch = align == "stretch"
                        && self.length(self.style(item, "width"), Some(cw), self.font_size(item)).is_none();
                    Opts {
                        forced_content_w: if stretch {
                            Some((cw - margins[*i].horizontal() - pad.horizontal() - border.horizontal()).max(0.0))
                        } else {
                            None
                        },
                        forced_content_h: Some((sizes[j] - pad.vertical() - border.vertical()).max(0.0)),
                        shrink_to_fit: !stretch,
                    }
                };
                let (w, h) = self.layout_box(item, 0.0, 0.0, cw, ch, opts);
                cross_sizes.push(if row { h + margins[*i].vertical() } else { w + margins[*i].horizontal() });
            }
            let line_cross = if lines.len() == 1 {
                container_cross
                    .unwrap_or_else(|| cross_sizes.iter().cloned().fold(0.0, f64::max))
                    .max(cross_sizes.iter().cloned().fold(0.0, f64::max).min(container_cross.unwrap_or(f64::INFINITY)))
            } else {
                cross_sizes.iter().cloned().fold(0.0, f64::max)
            };
            // Main-axis distribution.
            let total_main: f64 = line.iter().enumerate().map(|(j, i)| outer(*i, sizes[j])).sum::<f64>()
                + main_gap * line.len().saturating_sub(1) as f64;
            let free_main = container_main.map(|limit| (limit - total_main).max(0.0)).unwrap_or(0.0);
            let (mut main_cursor, extra_gap) = match justify.as_str() {
                "center" => (free_main / 2.0, 0.0),
                "flex-end" | "end" | "right" => (free_main, 0.0),
                "space-between" if line.len() > 1 => (0.0, free_main / (line.len() - 1) as f64),
                "space-around" if !line.is_empty() => {
                    let unit = free_main / line.len() as f64;
                    (unit / 2.0, unit)
                }
                "space-evenly" => {
                    let unit = free_main / (line.len() + 1) as f64;
                    (unit, unit)
                }
                _ => (0.0, 0.0),
            };
            for (j, i) in line.iter().enumerate() {
                let item = items[*i];
                let align = self.effective_align(item, &align_items);
                // Stretch on the cross axis for row direction.
                if row && align == "stretch" && self.doc.is_element(item)
                    && self.length(self.style(item, "height"), ch, self.font_size(item)).is_none()
                {
                    let pad = self.edges(item, "padding", cw);
                    let border = self.borders(item);
                    let target = (line_cross - margins[*i].vertical() - pad.vertical() - border.vertical()).max(0.0);
                    self.layout_box(item, 0.0, 0.0, cw, ch, Opts {
                        forced_content_w: Some((sizes[j] - pad.horizontal() - border.horizontal()).max(0.0)),
                        forced_content_h: Some(target),
                        ..Default::default()
                    });
                }
                let item_cross_outer = cross_sizes[j];
                let cross_offset = match align.as_str() {
                    "center" => (line_cross - item_cross_outer) / 2.0,
                    "flex-end" | "end" | "self-end" => line_cross - item_cross_outer,
                    _ => 0.0,
                };
                let main_pos = if reverse {
                    container_main.unwrap_or(total_main) - main_cursor - outer(*i, sizes[j])
                } else {
                    main_cursor
                };
                let (fx, fy) = if row {
                    (cx + main_pos + margins[*i].left, cy + cross_cursor + cross_offset + margins[*i].top)
                } else {
                    (cx + cross_cursor + cross_offset + margins[*i].left, cy + main_pos + margins[*i].top)
                };
                let current = self.boxes.get(&item).copied().unwrap_or_default();
                self.shift_subtree(item, fx - current.x, fy - current.y);
                main_cursor += outer(*i, sizes[j]) + main_gap + extra_gap;
            }
            cross_cursor += line_cross + cross_gap;
        }
        let total_cross = (cross_cursor - cross_gap).max(0.0);
        if row {
            total_cross
        } else {
            // Column: height is main axis total.
            let total_main: f64 = lines
                .iter()
                .map(|line| {
                    line.iter().map(|i| outer(*i, base[*i])).sum::<f64>()
                        + main_gap * line.len().saturating_sub(1) as f64
                })
                .fold(0.0, f64::max);
            container_main.unwrap_or(total_main).max(total_main.min(container_main.unwrap_or(total_main)))
        }
    }

    fn effective_align(&self, item: NodeId, align_items: &str) -> String {
        let self_align = self.style(item, "align-self");
        if !self_align.is_empty() && self_align != "auto" && self_align != "normal" {
            return self_align.to_string();
        }
        if align_items.is_empty() || align_items == "normal" {
            "stretch".to_string()
        } else {
            align_items.to_string()
        }
    }

    fn layout_grid(&mut self, id: NodeId, cx: f64, cy: f64, cw: f64, ch: Option<f64>) -> f64 {
        let items = self.flex_items(id);
        if items.is_empty() {
            return 0.0;
        }
        let col_gap = self.gap(id, "column-gap");
        let row_gap = self.gap(id, "row-gap");
        let areas = parse_grid_areas(self.style(id, "grid-template-areas"));
        let area_cols = areas.values().map(|a| a.1 + a.3).max().unwrap_or(0);
        let area_rows = areas.values().map(|a| a.0 + a.2).max().unwrap_or(0);
        // Subgrid: inherit the parent grid's track sizes for the span
        // this item occupies there (handed over by the parent).
        let subgrid_cols = self.style(id, "grid-template-columns").contains("subgrid");
        let subgrid_rows = self.style(id, "grid-template-rows").contains("subgrid");
        let inherited = if subgrid_cols || subgrid_rows {
            self.pending_subgrid.take()
        } else {
            None
        };
        let mut col_tracks = if subgrid_cols {
            inherited.as_ref().map(|(cols, _)| cols.iter().map(|w| Track::Fixed(*w)).collect()).unwrap_or_default()
        } else {
            parse_tracks(self.style(id, "grid-template-columns"))
        };
        let mut row_tracks = if subgrid_rows {
            inherited.as_ref().map(|(_, rows)| rows.iter().map(|h| Track::Fixed(*h)).collect()).unwrap_or_default()
        } else {
            parse_tracks(self.style(id, "grid-template-rows"))
        };
        if col_tracks.is_empty() && area_cols > 0 {
            col_tracks = vec![Track::Fr(1.0); area_cols];
        }
        if col_tracks.is_empty() {
            col_tracks = vec![Track::Fr(1.0)];
        }
        while col_tracks.len() < area_cols {
            col_tracks.push(Track::Fr(1.0));
        }
        // Placement per item: explicit area/lines first, then auto-flow.
        struct Place { row: Option<usize>, col: Option<usize>, row_span: usize, col_span: usize }
        let mut places: Vec<Place> = Vec::new();
        for item in &items {
            let area_name = self.style(*item, "grid-area").trim().to_string();
            if let Some(&(r, c, rs, cs)) = areas.get(area_name.as_str()) {
                places.push(Place { row: Some(r), col: Some(c), row_span: rs, col_span: cs });
                continue;
            }
            // grid-area: row-start / col-start / row-end / col-end
            let area_parts: Vec<&str> = area_name.split('/').map(str::trim).collect();
            let (mut row, mut col, mut row_span, mut col_span) = (None, None, 1usize, 1usize);
            if area_parts.len() >= 2 && area_parts.iter().all(|part| {
                part.parse::<i64>().is_ok() || part.starts_with("span") || *part == "auto"
            }) {
                let (r, rs) = parse_axis(area_parts[0], area_parts.get(2).copied(), row_tracks.len().max(area_rows));
                let (c, cs) = parse_axis(area_parts[1], area_parts.get(3).copied(), col_tracks.len().max(area_cols));
                row = r; col = c; row_span = rs; col_span = cs;
            } else {
                let (c, cs) = parse_axis(self.style(*item, "grid-column"), None, col_tracks.len().max(area_cols));
                let (r, rs) = parse_axis(self.style(*item, "grid-row"), None, row_tracks.len().max(area_rows));
                col = c; col_span = cs; row = r; row_span = rs;
                // Longhands override the shorthand start/end.
                let cs_raw = self.style(*item, "grid-column-start").trim().to_string();
                if !cs_raw.is_empty() && cs_raw != "auto" {
                    let (c, _) = parse_axis(&cs_raw, Some(self.style(*item, "grid-column-end")), col_tracks.len().max(area_cols));
                    if c.is_some() { col = c; }
                    let (_, cs2) = parse_axis(&cs_raw, Some(self.style(*item, "grid-column-end")), col_tracks.len().max(area_cols));
                    col_span = cs2;
                }
                let rs_raw = self.style(*item, "grid-row-start").trim().to_string();
                if !rs_raw.is_empty() && rs_raw != "auto" {
                    let (r, rs2) = parse_axis(&rs_raw, Some(self.style(*item, "grid-row-end")), row_tracks.len().max(area_rows));
                    if r.is_some() { row = r; }
                    row_span = rs2;
                }
                // Named lines from areas: grid-column: header-start / header-end
                for (name, &(ar, ac, ars, acs)) in &areas {
                    if self.style(*item, "grid-column").contains(&format!("{name}-start")) {
                        col = Some(ac);
                        if self.style(*item, "grid-column").contains(&format!("{name}-end")) {
                            col_span = acs;
                        }
                    }
                    if self.style(*item, "grid-row").contains(&format!("{name}-start")) {
                        row = Some(ar);
                        if self.style(*item, "grid-row").contains(&format!("{name}-end")) {
                            row_span = ars;
                        }
                    }
                }
            }
            places.push(Place { row, col, row_span: row_span.max(1), col_span: col_span.max(1) });
        }
        // Implicit tracks for explicit placement beyond the template.
        let need_cols = places.iter().filter_map(|pl| pl.col.map(|c| c + pl.col_span)).max().unwrap_or(0);
        let auto_col = parse_tracks(self.style(id, "grid-auto-columns")).into_iter().next().unwrap_or(Track::Auto);
        while col_tracks.len() < need_cols {
            col_tracks.push(auto_col);
        }
        let cols = col_tracks.len();
        let spans: Vec<(usize, usize)> = places.iter().map(|pl| (pl.col_span.min(cols).max(1), pl.row_span)).collect();
        let dense = self.style(id, "grid-auto-flow").contains("dense");
        let mut placements: Vec<Option<(usize, usize)>> = vec![None; items.len()];
        let mut occupied: Vec<Vec<bool>> = Vec::new();
        let mark = |occupied: &mut Vec<Vec<bool>>, row: usize, col: usize, rs: usize, cs: usize| {
            while occupied.len() < row + rs {
                occupied.push(vec![false; cols]);
            }
            for r in 0..rs {
                for c in 0..cs {
                    if col + c < cols {
                        occupied[row + r][col + c] = true;
                    }
                }
            }
        };
        for (index, place) in places.iter().enumerate() {
            if let (Some(row), Some(col)) = (place.row, place.col) {
                mark(&mut occupied, row, col, spans[index].1, spans[index].0);
                placements[index] = Some((row, col));
            }
        }
        let mut cursor = (0usize, 0usize);
        for index in 0..items.len() {
            if placements[index].is_some() {
                continue;
            }
            let (col_span, row_span) = spans[index];
            let fixed_col = places[index].col;
            let fixed_row = places[index].row;
            let (mut row, mut col) = if dense { (0, 0) } else { cursor };
            if let Some(r) = fixed_row { row = r; }
            if let Some(c) = fixed_col { col = c; }
            'search: loop {
                while occupied.len() <= row + row_span {
                    occupied.push(vec![false; cols]);
                }
                let col_range: Vec<usize> = match fixed_col {
                    Some(c) => vec![c.min(cols - col_span)],
                    None => (col..=cols - col_span).collect(),
                };
                for candidate in col_range {
                    let free = (0..row_span).all(|r| {
                        (0..col_span).all(|c| !occupied[row + r][candidate + c])
                    });
                    if free {
                        mark(&mut occupied, row, candidate, row_span, col_span);
                        placements[index] = Some((row, candidate));
                        if !dense {
                            cursor = (row, candidate + col_span);
                            if cursor.1 >= cols {
                                cursor = (row + 1, 0);
                            }
                        }
                        break 'search;
                    }
                }
                if fixed_row.is_some() {
                    // Locked row full: place at its start anyway (overlap).
                    let candidate = fixed_col.unwrap_or(0).min(cols - col_span);
                    mark(&mut occupied, row, candidate, row_span, col_span);
                    placements[index] = Some((row, candidate));
                    break 'search;
                }
                row += 1;
                col = fixed_col.unwrap_or(0);
            }
        }
        let placements: Vec<(usize, usize)> = placements.into_iter().map(|p| p.unwrap_or((0, 0))).collect();
        let rows = placements
            .iter()
            .zip(spans.iter())
            .map(|((row, _), (_, row_span))| row + row_span)
            .max()
            .unwrap_or(0)
            .max(area_rows);
        let auto_row = parse_tracks(self.style(id, "grid-auto-rows")).into_iter().next();
        while row_tracks.len() < rows {
            row_tracks.push(auto_row.unwrap_or(Track::Auto));
        }
        // Column widths.
        let mut col_widths = vec![0.0; cols];
        let mut fr_total = 0.0;
        let mut fixed_total = col_gap * cols.saturating_sub(1) as f64;
        for (i, track) in col_tracks.iter().enumerate() {
            match track {
                Track::Fixed(v) => {
                    col_widths[i] = *v;
                    fixed_total += v;
                }
                Track::Percent(p) => {
                    col_widths[i] = cw * p / 100.0;
                    fixed_total += col_widths[i];
                }
                Track::Auto => {
                    let mut w = 0.0f64;
                    for (j, item) in items.iter().enumerate() {
                        if placements[j].1 == i && spans[j].0 == 1 && self.doc.is_element(*item) {
                            w = w.max(self.measure_max_content(*item));
                        }
                    }
                    col_widths[i] = w;
                    fixed_total += w;
                }
                Track::Fr(f) => fr_total += f,
                Track::MinMax(min, max) => {
                    col_widths[i] = *min;
                    fixed_total += min;
                    if let Some(f) = max {
                        fr_total += f;
                    }
                }
            }
        }
        if fr_total > 0.0 {
            let remaining = (cw - fixed_total).max(0.0);
            for (i, track) in col_tracks.iter().enumerate() {
                match track {
                    Track::Fr(f) => col_widths[i] = remaining * f / fr_total,
                    Track::MinMax(_, Some(f)) => col_widths[i] += remaining * f / fr_total,
                    _ => {}
                }
            }
        }
        let col_x: Vec<f64> = {
            let mut xs = Vec::new();
            let mut acc = cx;
            for w in &col_widths {
                xs.push(acc);
                acc += w + col_gap;
            }
            xs
        };
        // Lay items out at provisional origin, measure row heights.
        let mut item_sizes: Vec<(f64, f64)> = Vec::new();
        for (j, item) in items.iter().enumerate() {
            let (row, col) = placements[j];
            let _ = row;
            let span_w: f64 = col_widths[col..col + spans[j].0.min(cols - col)].iter().sum::<f64>()
                + col_gap * spans[j].0.saturating_sub(1) as f64;
            if !self.doc.is_element(*item) {
                let h = self.line_height(id);
                self.boxes.insert(*item, Geometry {
                    x: 0.0, y: 0.0, width: span_w, height: h,
                    content_width: span_w, content_height: h,
                    client_width: span_w, client_height: h,
                    scroll_width: span_w, scroll_height: h,
                    ..Default::default()
                });
                item_sizes.push((span_w, h));
                continue;
            }
            let (margin, _, _) = self.margins(*item, cw);
            let pad = self.edges(*item, "padding", cw);
            let border = self.borders(*item);
            let justify_self = self.style(*item, "justify-self").to_string();
            let shrink = matches!(justify_self.as_str(), "start" | "center" | "end" | "self-start" | "self-end")
                || self.length(self.style(*item, "width"), Some(cw), self.font_size(*item)).is_some();
            let opts = if shrink {
                Opts { shrink_to_fit: true, ..Default::default() }
            } else {
                Opts {
                    forced_content_w: Some((span_w - margin.horizontal() - pad.horizontal() - border.horizontal()).max(0.0)),
                    ..Default::default()
                }
            };
            // Hand this item's spanned tracks to a possible subgrid.
            let spanned_cols: Vec<f64> = col_widths[col..col + spans[j].0.min(cols - col)].to_vec();
            let spanned_rows: Vec<f64> = (0..spans[j].1)
                .map(|r| match row_tracks.get(row + r) {
                    Some(Track::Fixed(v)) => *v,
                    Some(Track::Percent(p)) => ch.unwrap_or(0.0) * p / 100.0,
                    _ => 0.0,
                })
                .collect();
            self.pending_subgrid = Some((spanned_cols, spanned_rows));
            let (w, h) = self.layout_box(*item, 0.0, 0.0, cw, ch, opts);
            self.pending_subgrid = None;
            item_sizes.push((w + margin.horizontal(), h + margin.vertical()));
        }
        // Row heights: template tracks, else tallest item.
        let mut row_heights = vec![0.0; rows];
        let mut fr_rows = 0.0;
        let mut fixed_rows = row_gap * rows.saturating_sub(1) as f64;
        for r in 0..rows {
            match row_tracks.get(r) {
                Some(Track::Fixed(v)) => {
                    row_heights[r] = *v;
                    fixed_rows += v;
                }
                Some(Track::Percent(p)) => {
                    row_heights[r] = ch.unwrap_or(0.0) * p / 100.0;
                    fixed_rows += row_heights[r];
                }
                Some(Track::Fr(f)) => fr_rows += f,
                _ => {
                    let mut h = 0.0f64;
                    for (j, _) in items.iter().enumerate() {
                        if placements[j].0 == r && spans[j].1 == 1 {
                            h = h.max(item_sizes[j].1);
                        }
                    }
                    row_heights[r] = h;
                    fixed_rows += h;
                }
            }
        }
        if fr_rows > 0.0 {
            let remaining = (ch.unwrap_or(fixed_rows) - fixed_rows).max(0.0);
            for r in 0..rows {
                if let Some(Track::Fr(f)) = row_tracks.get(r) {
                    row_heights[r] = remaining * f / fr_rows;
                }
            }
        }
        // Rowspan distribution: an item taller than its spanned rows
        // grows the growable (auto/fr/minmax) rows equally.
        for (j, _) in items.iter().enumerate() {
            let (row, _) = placements[j];
            let span = spans[j].1;
            if span > 1 && row + span <= rows {
                let spanned: f64 = row_heights[row..row + span].iter().sum::<f64>()
                    + row_gap * span.saturating_sub(1) as f64;
                let excess = item_sizes[j].1 - spanned;
                if excess > 0.5 {
                    let growable: Vec<usize> = (row..row + span)
                        .filter(|r| matches!(row_tracks.get(*r), Some(Track::Auto) | Some(Track::Fr(_)) | Some(Track::MinMax(_, _)) | None))
                        .collect();
                    if !growable.is_empty() {
                        let each = excess / growable.len() as f64;
                        for r in growable {
                            row_heights[r] += each;
                        }
                    }
                }
            }
        }
        let row_y: Vec<f64> = {
            let mut ys = Vec::new();
            let mut acc = cy;
            for h in &row_heights {
                ys.push(acc);
                acc += h + row_gap;
            }
            ys
        };
        let align_items = self.style(id, "align-items").to_string();
        for (j, item) in items.iter().enumerate() {
            let (row, col) = placements[j];
            let span_w: f64 = col_widths[col..col + spans[j].0.min(cols - col)].iter().sum::<f64>()
                + col_gap * spans[j].0.saturating_sub(1) as f64;
            let span_h: f64 = row_heights[row..row + spans[j].1.min(rows - row)].iter().sum::<f64>()
                + row_gap * spans[j].1.saturating_sub(1) as f64;
            let (margin, _, _) = if self.doc.is_element(*item) {
                self.margins(*item, cw)
            } else {
                (Edges::default(), false, false)
            };
            let align = self.effective_align(*item, &align_items);
            // Stretch height when auto.
            if align == "stretch" && self.doc.is_element(*item)
                && self.length(self.style(*item, "height"), ch, self.font_size(*item)).is_none()
                && (item_sizes[j].1 - margin.vertical() - span_h).abs() > 0.5
            {
                let pad = self.edges(*item, "padding", cw);
                let border = self.borders(*item);
                let current_w = self.boxes.get(item).map(|g| g.content_width).unwrap_or(0.0);
                self.layout_box(*item, 0.0, 0.0, cw, ch, Opts {
                    forced_content_w: Some(current_w),
                    forced_content_h: Some((span_h - margin.vertical() - pad.vertical() - border.vertical()).max(0.0)),
                    ..Default::default()
                });
                item_sizes[j].1 = span_h;
            }
            let justify_self = self.style(*item, "justify-self").to_string();
            let x_offset = match justify_self.as_str() {
                "center" => (span_w - item_sizes[j].0) / 2.0,
                "end" | "self-end" | "right" => span_w - item_sizes[j].0,
                _ => 0.0,
            };
            let y_offset = match align.as_str() {
                "center" => (span_h - item_sizes[j].1) / 2.0,
                "end" | "self-end" | "flex-end" => span_h - item_sizes[j].1,
                _ => 0.0,
            };
            let mut fx = col_x[col] + x_offset.max(0.0) + margin.left;
            if self.style(id, "direction") == "rtl" {
                fx = cx + cw - (fx - cx) - item_sizes[j].0 + margin.horizontal();
            }
            let fy = row_y[row] + y_offset.max(0.0) + margin.top;
            let current = self.boxes.get(item).copied().unwrap_or_default();
            self.shift_subtree(*item, fx - current.x, fy - current.y);
        }
        row_heights.iter().sum::<f64>() + row_gap * rows.saturating_sub(1) as f64
    }

    fn table_rows(&self, table: NodeId) -> Vec<NodeId> {
        let mut rows = Vec::new();
        for child in self.doc.children(table) {
            match self.tag(child) {
                "tr" => rows.push(child),
                "thead" | "tbody" | "tfoot" => {
                    for grandchild in self.doc.children(child) {
                        if self.tag(grandchild) == "tr" {
                            rows.push(grandchild);
                        }
                    }
                }
                _ => {}
            }
        }
        rows
    }

    fn row_cells(&self, row: NodeId) -> Vec<NodeId> {
        self.doc
            .children(row)
            .into_iter()
            .filter(|id| matches!(self.tag(*id), "td" | "th"))
            .collect()
    }

    fn layout_table(&mut self, id: NodeId, cx: f64, cy: f64, cw: f64, ch: Option<f64>) -> f64 {
        let collapse = self.style(id, "border-collapse") == "collapse";
        let spacing = if collapse {
            0.0
        } else {
            self.length(self.style(id, "border-spacing"), None, self.font_size(id)).unwrap_or(2.0)
        };
        let mut cursor = cy;
        // Caption first.
        for child in self.doc.children(id) {
            if self.tag(child) == "caption" {
                let (_, h) = self.layout_box(child, cx, cursor, cw, ch, Opts::default());
                cursor += h;
            } else if !matches!(self.tag(child), "thead" | "tbody" | "tfoot" | "tr" | "colgroup" | "col") {
                if self.doc.is_element(child) && self.display(child) != "none" {
                    if matches!(self.style(child, "position"), "absolute" | "fixed") {
                        self.queue_abs(child);
                    }
                } else {
                    self.zero_subtree(child, cx, cursor);
                }
            }
        }
        let rows = self.table_rows(id);
        if rows.is_empty() {
            return cursor - cy;
        }
        let span_of = |ctx: &Self, cell: NodeId, attr: &str| -> usize {
            ctx.doc
                .attribute(cell, attr)
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(1)
                .clamp(1, 64)
        };
        let cols = {
            // Simulate occupancy so rowspan reservations count.
            let mut occupied: Vec<Vec<bool>> = Vec::new();
            let mut width = 0usize;
            for (r, row) in rows.iter().enumerate() {
                while occupied.len() <= r {
                    occupied.push(Vec::new());
                }
                let mut col = 0usize;
                for cell in self.row_cells(*row) {
                    while occupied[r].get(col).copied().unwrap_or(false) {
                        col += 1;
                    }
                    let colspan = span_of(self, cell, "colspan");
                    let rowspan = span_of(self, cell, "rowspan");
                    for rr in r..r + rowspan {
                        while occupied.len() <= rr {
                            occupied.push(Vec::new());
                        }
                        if occupied[rr].len() < col + colspan {
                            occupied[rr].resize(col + colspan, false);
                        }
                        for cc in col..col + colspan {
                            occupied[rr][cc] = true;
                        }
                    }
                    width = width.max(col + colspan);
                    col += colspan;
                }
            }
            width
        };
        if cols == 0 {
            return cursor - cy;
        }
        // Column widths: col elements, specified cell widths, max-content.
        let mut col_widths = vec![0.0f64; cols];
        let mut specified = vec![false; cols];
        let fixed_layout = self.style(id, "table-layout") == "fixed";
        for child in self.doc.children(id) {
            if self.tag(child) == "colgroup" {
                for (i, col) in self.doc.children(child).into_iter().filter(|c| self.tag(*c) == "col").enumerate() {
                    if i < cols {
                        if let Some(w) = self.length(self.style(col, "width"), Some(cw), self.font_size(col))
                            .or_else(|| self.doc.attribute(col, "width").and_then(|v| v.parse().ok()))
                        {
                            col_widths[i] = w;
                            specified[i] = true;
                        }
                    }
                }
            }
        }
        for row in &rows {
            let mut col = 0usize;
            for cell in self.row_cells(*row) {
                let span = span_of(self, cell, "colspan");
                if span == 1 && col < cols {
                    if let Some(w) = self.length(self.style(cell, "width"), Some(cw), self.font_size(cell)) {
                        let pad = self.edges(cell, "padding", cw);
                        let border = self.borders(cell);
                        let total = if self.style(cell, "box-sizing") == "border-box" {
                            w
                        } else {
                            w + pad.horizontal() + border.horizontal()
                        };
                        col_widths[col] = col_widths[col].max(total);
                        specified[col] = true;
                    } else if !fixed_layout {
                        col_widths[col] = col_widths[col].max(self.measure_max_content(cell));
                    }
                }
                col += span;
            }
        }
        let total_spacing = spacing * (cols + 1) as f64;
        let specified_total: f64 = col_widths.iter().sum();
        if specified_total + total_spacing < cw {
            let unspecified = specified.iter().filter(|s| !**s).count();
            if unspecified > 0 {
                // Leftover space is shared equally by unspecified columns
                // on top of their max-content widths.
                let each = (cw - total_spacing - specified_total) / unspecified as f64;
                for i in 0..cols {
                    if !specified[i] {
                        col_widths[i] += each;
                    }
                }
            }
        }
        // Place cells on an occupancy grid so rowspan cells reserve
        // their slots in later rows, lay each out at its column width,
        // then distribute rowspan excess height across spanned rows.
        struct PlacedCell { cell: NodeId, row: usize, col: usize, rowspan: usize, h: f64 }
        let mut placed: Vec<PlacedCell> = Vec::new();
        let mut occupied: Vec<Vec<bool>> = vec![vec![false; cols]; rows.len()];
        for (r, row) in rows.iter().enumerate() {
            let mut col = 0usize;
            for cell in self.row_cells(*row) {
                while col < cols && occupied[r][col] {
                    col += 1;
                }
                if col >= cols {
                    self.zero_subtree(cell, cx, cursor);
                    continue;
                }
                let colspan = span_of(self, cell, "colspan").min(cols - col);
                let rowspan = span_of(self, cell, "rowspan").min(rows.len() - r).max(1);
                for rr in r..r + rowspan {
                    for cc in col..col + colspan {
                        occupied[rr][cc] = true;
                    }
                }
                let cell_w: f64 = col_widths[col..col + colspan].iter().sum::<f64>()
                    + spacing * colspan.saturating_sub(1) as f64;
                let pad = self.edges(cell, "padding", cw);
                let border = self.borders(cell);
                let (_, h) = self.layout_box(cell, 0.0, 0.0, cw, ch, Opts {
                    forced_content_w: Some((cell_w - pad.horizontal() - border.horizontal()).max(0.0)),
                    ..Default::default()
                });
                placed.push(PlacedCell { cell, row: r, col, rowspan, h });
                col += colspan;
            }
        }
        let mut row_heights = vec![0.0f64; rows.len()];
        for (r, row) in rows.iter().enumerate() {
            if let Some(h) = self.len(*row, self.style(*row, "height"), ch, self.font_size(*row)) {
                row_heights[r] = h;
            }
        }
        for pc in &placed {
            if pc.rowspan == 1 {
                row_heights[pc.row] = row_heights[pc.row].max(pc.h);
            }
        }
        // Rowspan distribution: excess over spanned rows (plus spacing
        // between them) grows those rows equally.
        for pc in &placed {
            if pc.rowspan > 1 {
                let spanned: f64 = row_heights[pc.row..pc.row + pc.rowspan].iter().sum::<f64>()
                    + spacing * pc.rowspan.saturating_sub(1) as f64;
                let excess = pc.h - spanned;
                if excess > 0.5 {
                    let each = excess / pc.rowspan as f64;
                    for rr in pc.row..pc.row + pc.rowspan {
                        row_heights[rr] += each;
                    }
                }
            }
        }
        let mut row_ys = Vec::new();
        let mut y = cursor;
        for h in &row_heights {
            y += spacing;
            row_ys.push(y);
            y += h;
        }
        for pc in &placed {
            let cell_x = cx + spacing + col_widths[..pc.col].iter().sum::<f64>()
                + spacing * pc.col as f64;
            let span_h: f64 = row_heights[pc.row..pc.row + pc.rowspan].iter().sum::<f64>()
                + spacing * pc.rowspan.saturating_sub(1) as f64;
            let current = self.boxes.get(&pc.cell).copied().unwrap_or_default();
            self.shift_subtree(pc.cell, cell_x - current.x, row_ys[pc.row] - current.y);
            if let Some(g) = self.boxes.get_mut(&pc.cell) {
                if g.height < span_h {
                    let extra = span_h - g.height;
                    g.height = span_h;
                    g.content_height += extra;
                    g.client_height += extra;
                    g.scroll_height = g.scroll_height.max(span_h);
                    g.rect_height = g.rect_height.max(span_h);
                }
            }
        }
        for (r, row) in rows.iter().enumerate() {
            self.boxes.insert(*row, Geometry {
                x: cx, y: row_ys[r], width: cw, height: row_heights[r],
                content_width: cw, content_height: row_heights[r],
                client_width: cw, client_height: row_heights[r],
                scroll_width: cw, scroll_height: row_heights[r],
                ..Default::default()
            });
        }
        cursor = y + spacing;
        // Row group geometry as union of rows.
        for child in self.doc.children(id) {
            if matches!(self.tag(child), "thead" | "tbody" | "tfoot" | "colgroup") {
                let kids: Vec<Geometry> = self
                    .doc
                    .children(child)
                    .iter()
                    .filter_map(|k| self.boxes.get(k).copied())
                    .collect();
                if kids.is_empty() {
                    self.zero_subtree(child, cx, cy);
                } else {
                    let min_y = kids.iter().map(|g| g.y).fold(f64::INFINITY, f64::min);
                    let max_y = kids.iter().map(|g| g.y + g.height).fold(f64::NEG_INFINITY, f64::max);
                    self.boxes.insert(child, Geometry {
                        x: cx, y: min_y, width: cw, height: max_y - min_y,
                        content_width: cw, content_height: max_y - min_y,
                        client_width: cw, client_height: max_y - min_y,
                        scroll_width: cw, scroll_height: max_y - min_y,
                        ..Default::default()
                    });
                }
            }
        }
        cursor - cy
    }

    fn layout_frameset(&mut self, id: NodeId, cx: f64, cy: f64, cw: f64, ch: f64) -> f64 {
        let parse_sizes = |raw: Option<&str>, total: f64| -> Vec<f64> {
            let Some(raw) = raw else { return vec![total] };
            let parts: Vec<&str> = raw.split(',').map(str::trim).collect();
            let mut sizes = vec![0.0; parts.len()];
            let mut stars = 0.0;
            let mut used = 0.0;
            for (i, part) in parts.iter().enumerate() {
                if let Some(star) = part.strip_suffix('*') {
                    stars += star.parse::<f64>().unwrap_or(1.0);
                } else if let Some(pct) = part.strip_suffix('%') {
                    sizes[i] = total * pct.parse::<f64>().unwrap_or(0.0) / 100.0;
                    used += sizes[i];
                } else {
                    sizes[i] = part.parse::<f64>().unwrap_or(0.0);
                    used += sizes[i];
                }
            }
            if stars > 0.0 {
                let remaining = (total - used).max(0.0);
                for (i, part) in parts.iter().enumerate() {
                    if let Some(star) = part.strip_suffix('*') {
                        sizes[i] = remaining * star.parse::<f64>().unwrap_or(1.0) / stars;
                    }
                }
            }
            sizes
        };
        let cols = parse_sizes(self.doc.attribute(id, "cols"), cw);
        let rows = parse_sizes(self.doc.attribute(id, "rows"), ch);
        let children: Vec<NodeId> = self
            .doc
            .children(id)
            .into_iter()
            .filter(|c| matches!(self.tag(*c), "frame" | "frameset"))
            .collect();
        let mut index = 0;
        let mut y = cy;
        for row_h in &rows {
            let mut x = cx;
            for col_w in &cols {
                if index >= children.len() {
                    break;
                }
                let child = children[index];
                index += 1;
                self.layout_box(child, x, y, *col_w, Some(*row_h), Opts {
                    forced_content_w: Some(*col_w),
                    forced_content_h: Some(*row_h),
                    ..Default::default()
                });
                x += col_w;
            }
            y += row_h;
        }
        ch
    }
}

/// CSS margin collapsing: largest positive plus most negative.
fn collapse_margins(a: f64, b: f64) -> f64 {
    a.max(b).max(0.0) + a.min(b).min(0.0)
}

fn mat_mul(m: [f64; 6], n: [f64; 6]) -> [f64; 6] {
    [
        m[0] * n[0] + m[2] * n[1],
        m[1] * n[0] + m[3] * n[1],
        m[0] * n[2] + m[2] * n[3],
        m[1] * n[2] + m[3] * n[3],
        m[0] * n[4] + m[2] * n[5] + m[4],
        m[1] * n[4] + m[3] * n[5] + m[5],
    ]
}

fn is_block_level(display: &str) -> bool {
    matches!(
        display,
        "block" | "list-item" | "flex" | "grid" | "table" | "flow-root"
            | "inline-flex" | "inline-grid" | "inline-table"
    ) || display.contains("flex") && !display.starts_with("inline")
        || display.contains("grid") && !display.starts_with("inline")
}

/// Deterministic text advance from the embedded metric tables
/// (sans class; layout itself resolves the element font-family).
pub fn text_width(text: &str, font_size: f64, bold: bool) -> f64 {
    font::measure(text, &TextStyle {
        family: Family::Sans,
        size: font_size,
        weight: if bold { 700 } else { 400 },
        ..Default::default()
    })
}

fn split_number_unit(v: &str) -> Option<(f64, &str)> {
    let mut end = 0;
    for (i, ch) in v.char_indices() {
        if ch.is_ascii_digit() || ch == '.' || (i == 0 && (ch == '-' || ch == '+')) {
            end = i + ch.len_utf8();
        } else {
            break;
        }
    }
    if end == 0 {
        return None;
    }
    Some((v[..end].parse().ok()?, v[end..].trim()))
}

fn split_top_level(s: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut current = String::new();
    for ch in s.chars() {
        match ch {
            '(' => { depth += 1; current.push(ch); }
            ')' => { depth -= 1; current.push(ch); }
            c if c == sep && depth == 0 => {
                out.push(std::mem::take(&mut current));
            }
            _ => current.push(ch),
        }
    }
    if !current.trim().is_empty() {
        out.push(current);
    }
    out
}

fn float_intrusion(floats: &[(bool, f64, f64)], y: f64, h: f64, x: f64, width: f64) -> (f64, f64) {
    let mut left: f64 = 0.0;
    let mut right: f64 = 0.0;
    for (is_left, bottom, w) in floats {
        if *bottom > y && y + h > y {
            if *is_left {
                left = left.max(*w);
            } else {
                right = right.max(*w);
            }
        }
    }
    (x + left, (width - left - right).max(0.0))
}

#[derive(Debug, Clone, Copy)]
enum Track {
    Fixed(f64),
    Percent(f64),
    Fr(f64),
    Auto,
    MinMax(f64, Option<f64>),
}

fn parse_tracks(raw: &str) -> Vec<Track> {
    let raw = raw.trim();
    if raw.is_empty() || raw == "none" {
        return Vec::new();
    }
    // Split on top-level whitespace.
    let mut parts: Vec<String> = Vec::new();
    let mut depth = 0i32;
    let mut current = String::new();
    for ch in raw.chars() {
        match ch {
            '(' => { depth += 1; current.push(ch); }
            ')' => { depth -= 1; current.push(ch); }
            c if c.is_whitespace() && depth == 0 => {
                if !current.is_empty() {
                    parts.push(std::mem::take(&mut current));
                }
            }
            _ => current.push(ch),
        }
    }
    if !current.is_empty() {
        parts.push(current);
    }
    let mut tracks = Vec::new();
    for part in parts {
        let lower = part.to_ascii_lowercase();
        if let Some(inner) = lower.strip_prefix("repeat(").and_then(|s| s.strip_suffix(')')) {
            let args = split_top_level(inner, ',');
            if args.len() >= 2 {
                let count: usize = args[0].trim().parse().unwrap_or(1);
                let inner_tracks = parse_tracks(&args[1..].join(","));
                for _ in 0..count.min(64) {
                    tracks.extend(inner_tracks.iter().copied());
                }
                continue;
            }
        }
        if let Some(inner) = lower.strip_prefix("minmax(").and_then(|s| s.strip_suffix(')')) {
            let args = split_top_level(inner, ',');
            if args.len() >= 2 {
                let min = track_length(args[0].trim()).unwrap_or(0.0);
                let max_fr = args[1].trim().strip_suffix("fr").and_then(|v| v.parse().ok());
                tracks.push(Track::MinMax(min, max_fr));
                continue;
            }
        }
        if lower == "auto" || lower.starts_with("fit-content") {
            tracks.push(Track::Auto);
        } else if let Some(fr) = lower.strip_suffix("fr") {
            tracks.push(Track::Fr(fr.parse().unwrap_or(1.0)));
        } else if let Some(pct) = lower.strip_suffix('%') {
            tracks.push(Track::Percent(pct.parse().unwrap_or(0.0)));
        } else if let Some(v) = track_length(&lower) {
            tracks.push(Track::Fixed(v));
        } else {
            tracks.push(Track::Auto);
        }
    }
    tracks
}

fn track_length(raw: &str) -> Option<f64> {
    let (num, unit) = split_number_unit(raw)?;
    Some(match unit {
        "" | "px" => num,
        "em" | "rem" => num * 16.0,
        _ => return None,
    })
}

/// grid-template-areas: quoted row strings of cell names ('.' = empty).
/// Returns name -> (row, col, row_span, col_span); non-rectangular or
/// ragged definitions are dropped, per spec invalidity.
fn parse_grid_areas(raw: &str) -> std::collections::HashMap<String, (usize, usize, usize, usize)> {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut rest = raw.trim();
    while let Some(start) = rest.find(['"', '\'']) {
        let quote = rest.as_bytes()[start] as char;
        let Some(end) = rest[start + 1..].find(quote) else { break };
        let row = &rest[start + 1..start + 1 + end];
        rows.push(row.split_whitespace().map(str::to_string).collect());
        rest = &rest[start + 1 + end + 1..];
    }
    let mut out = std::collections::HashMap::new();
    if rows.is_empty() || rows.iter().any(|r| r.len() != rows[0].len()) {
        return out;
    }
    for (r, row) in rows.iter().enumerate() {
        for (c, name) in row.iter().enumerate() {
            if name == "." || name.chars().all(|ch| ch == '.') {
                continue;
            }
            let entry = out.entry(name.clone()).or_insert((r, c, 1, 1));
            entry.2 = entry.2.max(r + 1 - entry.0);
            entry.3 = entry.3.max(c + 1 - entry.1);
            entry.0 = entry.0.min(r);
            entry.1 = entry.1.min(c);
        }
    }
    // Verify rectangularity; drop names that do not fill their box.
    out.retain(|name, &mut (r, c, rs, cs)| {
        (r..r + rs).all(|rr| (c..c + cs).all(|cc| rows[rr][cc] == *name))
    });
    out
}

/// Parse one axis placement: "2", "2 / 4", "span 2", "2 / span 3",
/// "-1" (from the end), "auto". Returns (start index, span).
fn parse_axis(raw: &str, end_raw: Option<&str>, track_count: usize) -> (Option<usize>, usize) {
    let raw = raw.trim().to_ascii_lowercase();
    let (start_part, end_part) = match raw.split_once('/') {
        Some((a, b)) => (a.trim().to_string(), Some(b.trim().to_string())),
        None => (raw.clone(), end_raw.map(|e| e.trim().to_ascii_lowercase())),
    };
    let line = |part: &str| -> Option<i64> {
        let n: i64 = part.trim().parse().ok()?;
        if n > 0 {
            Some(n - 1)
        } else if n < 0 {
            Some((track_count as i64 + 1 + n).max(0))
        } else {
            None
        }
    };
    let span_of = |part: &str| -> Option<usize> {
        part.strip_prefix("span")
            .and_then(|rest| rest.trim().parse::<usize>().ok())
            .map(|n| n.max(1))
    };
    if let Some(span) = span_of(&start_part) {
        // "span 2 / 4": end line given, start derived.
        if let Some(end) = end_part.as_deref().and_then(line) {
            return (Some((end - span as i64).max(0) as usize), span);
        }
        return (None, span);
    }
    let start = line(&start_part);
    if let Some(end) = end_part.as_deref() {
        if let Some(span) = span_of(end) {
            return (start.map(|s| s.max(0) as usize), span);
        }
        if let (Some(s), Some(e)) = (start, line(end)) {
            if e > s {
                return (Some(s as usize), (e - s) as usize);
            }
        }
    }
    (start.map(|s| s.max(0) as usize), 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native::css::compute_document_styles;
    use crate::native::html::parse_document;

    fn layout(html: &str) -> (Document, LayoutTree) {
        let doc = parse_document(html);
        let styles = compute_document_styles(&doc);
        let tree = layout_document(&doc, &styles, Viewport { width: 800.0, height: 600.0 });
        (doc, tree)
    }

    fn by_id<'a>(doc: &Document, tree: &'a LayoutTree, id: &str) -> &'a Geometry {
        let node = doc
            .descendants(doc.root())
            .into_iter()
            .find(|n| doc.attribute(*n, "id") == Some(id))
            .unwrap_or_else(|| panic!("no #{id}"));
        tree.get(node).unwrap_or_else(|| panic!("no geometry for #{id}"))
    }

    #[test]
    fn block_stacking_margins_and_centering() {
        let (doc, tree) = layout(
            "<style>body{margin:0} #a{width:200px;height:50px;margin:10px auto} \
             #b{height:30px;margin-top:20px} #c{height:10px;margin-top:5px}</style>\
             <div id=a></div><div id=b></div><div id=c></div>",
        );
        let a = by_id(&doc, &tree, "a");
        assert_eq!((a.x, a.y, a.width, a.height), (300.0, 10.0, 200.0, 50.0));
        let b = by_id(&doc, &tree, "b");
        // Margin collapse: max(10 bottom of a via auto? a margin-bottom 10, b top 20) = 20.
        assert_eq!(b.y, 80.0);
        assert_eq!(b.width, 800.0);
        let c = by_id(&doc, &tree, "c");
        assert_eq!(c.y, 115.0);
    }


    #[test]
    fn parent_child_and_empty_margin_collapsing() {
        // Child margin collapses through parent top: both at 30.
        let (doc, tree) = layout(
            "<style>body{margin:0} #p{margin-top:10px} #c{margin-top:30px;height:10px}</style>             <div id=p><div id=c></div></div>",
        );
        assert_eq!(by_id(&doc, &tree, "p").y, 30.0);
        assert_eq!(by_id(&doc, &tree, "c").y, 30.0);
        // Padding blocks collapse: parent 10, child 10+1+30.
        let (doc, tree) = layout(
            "<style>body{margin:0} #p{margin-top:10px;padding-top:1px} #c{margin-top:30px;height:10px}</style>             <div id=p><div id=c></div></div>",
        );
        assert_eq!(by_id(&doc, &tree, "p").y, 10.0);
        assert_eq!(by_id(&doc, &tree, "c").y, 41.0);
        // Bottom collapse: gap to next sibling is max(40, 10, 5) = 40,
        // and parent height excludes the collapsed margin.
        let (doc, tree) = layout(
            "<style>body{margin:0} #p{margin-bottom:10px} #c{height:10px;margin-bottom:40px}              #n{height:5px;margin-top:5px}</style><div id=p><div id=c></div></div><div id=n></div>",
        );
        assert_eq!(by_id(&doc, &tree, "p").height, 10.0);
        assert_eq!(by_id(&doc, &tree, "n").y, 50.0);
        // Empty block self-collapses: gap = max(10, 20, 30, 5) = 30.
        let (doc, tree) = layout(
            "<style>body{margin:0} #a{height:10px;margin-bottom:10px}              #e{margin-top:20px;margin-bottom:30px} #b{height:10px;margin-top:5px}</style>             <div id=a></div><div id=e></div><div id=b></div>",
        );
        assert_eq!(by_id(&doc, &tree, "b").y, 40.0);
        // Negative margins: 30 + (-10) = 20 gap.
        let (doc, tree) = layout(
            "<style>body{margin:0} #a{height:10px;margin-bottom:30px}              #b{height:10px;margin-top:-10px}</style><div id=a></div><div id=b></div>",
        );
        assert_eq!(by_id(&doc, &tree, "b").y, 30.0);
        // BFC (overflow hidden) contains child margins.
        let (doc, tree) = layout(
            "<style>body{margin:0} #p{margin-top:10px;overflow:hidden} #c{margin-top:30px;height:10px}</style>             <div id=p><div id=c></div></div>",
        );
        assert_eq!(by_id(&doc, &tree, "p").y, 10.0);
        assert_eq!(by_id(&doc, &tree, "c").y, 40.0);
    }


    #[test]
    fn transforms_full_matrix() {
        // Rotate 90deg about center: 100x40 box AABB becomes 40x100,
        // layout size preserved.
        let (doc, tree) = layout(
            "<style>body{margin:0} #r{width:100px;height:40px;transform:rotate(90deg)}</style><div id=r></div>",
        );
        let r = by_id(&doc, &tree, "r");
        assert_eq!((r.width, r.height), (100.0, 40.0));
        assert!((r.rect_width - 40.0).abs() < 0.01, "{}", r.rect_width);
        assert!((r.rect_height - 100.0).abs() < 0.01);
        assert!((r.x - 30.0).abs() < 0.01 && (r.y + 30.0).abs() < 0.01, "{} {}", r.x, r.y);
        assert!(r.transform.is_some());
        // Scale + translate with origin at top left.
        let (doc, tree) = layout(
            "<style>body{margin:0} #s{width:50px;height:20px;transform-origin:0 0;transform:translate(10px,5px) scale(2)}</style><div id=s></div>",
        );
        let s = by_id(&doc, &tree, "s");
        assert_eq!((s.x, s.y, s.rect_width, s.rect_height), (10.0, 5.0, 100.0, 40.0));
        // Percent translate, skew, matrix().
        let (doc, tree) = layout(
            "<style>body{margin:0} #t{width:80px;height:10px;transform:translateX(50%)}              #k{width:100px;height:50px;transform:skewX(45deg);transform-origin:0 0}              #m{width:10px;height:10px;transform:matrix(2,0,0,3,7,9);transform-origin:0 0}</style>             <div id=t></div><div id=k></div><div id=m></div>",
        );
        assert_eq!(by_id(&doc, &tree, "t").x, 40.0);
        let k = by_id(&doc, &tree, "k");
        assert!((k.rect_width - 150.0).abs() < 0.01, "{}", k.rect_width);
        let m = by_id(&doc, &tree, "m");
        assert_eq!((m.rect_width, m.rect_height), (20.0, 30.0));
        // Child moves with transformed parent.
        let (doc, tree) = layout(
            "<style>body{margin:0} #p{width:100px;height:100px;transform:translate(50px,50px)}              #c{width:10px;height:10px}</style><div id=p><div id=c></div></div>",
        );
        assert_eq!((by_id(&doc, &tree, "c").x, by_id(&doc, &tree, "c").y), (50.0, 50.0));
    }


    #[test]
    fn grid_areas_lines_subgrid_rowspan() {
        let (doc, tree) = layout(
            "<style>body{margin:0} #g{display:grid;width:400px;gap:0;             grid-template-areas:'head head' 'side main';grid-template-columns:100px 1fr;             grid-template-rows:50px 80px} #h{grid-area:head} #s{grid-area:side} #m{grid-area:main}</style>             <div id=g><div id=m></div><div id=h></div><div id=s></div></div>",
        );
        assert_eq!((by_id(&doc, &tree, "h").x, by_id(&doc, &tree, "h").y, by_id(&doc, &tree, "h").width, by_id(&doc, &tree, "h").height), (0.0, 0.0, 400.0, 50.0));
        assert_eq!((by_id(&doc, &tree, "s").x, by_id(&doc, &tree, "s").y, by_id(&doc, &tree, "s").width), (0.0, 50.0, 100.0));
        assert_eq!((by_id(&doc, &tree, "m").x, by_id(&doc, &tree, "m").y, by_id(&doc, &tree, "m").width, by_id(&doc, &tree, "m").height), (100.0, 50.0, 300.0, 80.0));
        // Explicit lines incl. negative end line.
        let (doc, tree) = layout(
            "<style>body{margin:0} #g{display:grid;width:300px;grid-template-columns:100px 100px 100px;grid-template-rows:20px 20px}              #a{grid-column:2 / -1;grid-row:2} .i{height:20px}</style>             <div id=g><div class=i id=a></div></div>",
        );
        assert_eq!((by_id(&doc, &tree, "a").x, by_id(&doc, &tree, "a").y, by_id(&doc, &tree, "a").width), (100.0, 20.0, 200.0));
        // Subgrid inherits parent column tracks for its span.
        let (doc, tree) = layout(
            "<style>body{margin:0} #g{display:grid;width:400px;grid-template-columns:100px 150px 150px}              #sub{display:grid;grid-column:span 2;grid-template-columns:subgrid} .i{height:30px}</style>             <div id=g><div id=sub><div class=i id=a></div><div class=i id=b></div></div><div class=i id=c></div></div>",
        );
        assert_eq!(by_id(&doc, &tree, "a").width, 100.0);
        assert_eq!((by_id(&doc, &tree, "b").x, by_id(&doc, &tree, "b").width), (100.0, 150.0));
        assert_eq!(by_id(&doc, &tree, "c").x, 250.0);
        // Rowspan distribution: tall spanning item grows auto rows.
        let (doc, tree) = layout(
            "<style>body{margin:0} #g{display:grid;width:200px;grid-template-columns:100px 100px}              #tall{grid-row:span 2;height:120px} .i{height:20px}</style>             <div id=g><div id=tall></div><div class=i id=a></div><div class=i id=b></div></div>",
        );
        assert_eq!(by_id(&doc, &tree, "tall").height, 120.0);
        assert_eq!(by_id(&doc, &tree, "b").y, 60.0);
        assert_eq!(by_id(&doc, &tree, "g").height, 120.0);
    }

    #[test]
    fn table_rowspan_occupancy_and_distribution() {
        let (doc, tree) = layout(
            "<style>body{margin:0} table{border-collapse:collapse;width:300px} td{padding:0}              #tall{height:100px} .s{height:20px}</style>             <table><tr><td id=tall rowspan=2>x</td><td class=s id=a>a</td></tr>             <tr><td class=s id=b>b</td></tr></table>",
        );
        // b lands in column 2 of row 2 (tall reserves column 1), and
        // the 100px rowspan distributes: rows 50/50, b at y=50.
        assert_eq!(by_id(&doc, &tree, "tall").height, 100.0);
        assert_eq!(by_id(&doc, &tree, "b").x, by_id(&doc, &tree, "a").x);
        assert!(by_id(&doc, &tree, "b").x > 0.0);
        assert_eq!(by_id(&doc, &tree, "b").y, 50.0);
    }


    #[test]
    fn multicol_balance_span_and_width() {
        let (doc, tree) = layout(
            "<style>body{margin:0} #m{column-count:2;column-gap:20px;width:420px}              .i{height:40px}</style><div id=m><div class=i id=a></div><div class=i id=b></div>             <div class=i id=c></div><div class=i id=d></div></div>",
        );
        // Column width (420-20)/2 = 200; balanced 2 per column.
        assert_eq!((by_id(&doc, &tree, "a").x, by_id(&doc, &tree, "a").width), (0.0, 200.0));
        assert_eq!(by_id(&doc, &tree, "b").y, 40.0);
        assert_eq!((by_id(&doc, &tree, "c").x, by_id(&doc, &tree, "c").y), (220.0, 0.0));
        assert_eq!(by_id(&doc, &tree, "m").height, 80.0);
        // column-width derives the count; column-span all breaks.
        let (doc, tree) = layout(
            "<style>body{margin:0} #m{column-width:100px;column-gap:0;width:320px}              .i{height:30px} #span{column-span:all;height:10px}</style>             <div id=m><div class=i id=a></div><div class=i id=b></div><div class=i id=c></div>             <div id=span></div><div class=i id=d></div></div>",
        );
        assert!((by_id(&doc, &tree, "b").x - 320.0 / 3.0).abs() < 0.01);
        assert_eq!((by_id(&doc, &tree, "span").y, by_id(&doc, &tree, "span").width), (30.0, 320.0));
        assert_eq!(by_id(&doc, &tree, "d").y, 40.0);
    }

    #[test]
    fn writing_mode_vertical_and_direction() {
        // vertical-rl: block children become columns right to left,
        // text runs top to bottom (height = text advance).
        let (doc, tree) = layout(
            "<style>body{margin:0} #v{writing-mode:vertical-rl;width:200px;height:300px}              .i{height:40px}</style><div id=v><div class=i id=a></div><div class=i id=b></div></div>",
        );
        let a = by_id(&doc, &tree, "a");
        let b = by_id(&doc, &tree, "b");
        assert_eq!((a.height, b.height), (300.0, 300.0));
        assert!(a.x > b.x, "rl stacks right first: {} vs {}", a.x, b.x);
        assert_eq!(a.width, 40.0);
        assert_eq!(b.x, a.x - 40.0);
        // vertical-lr stacks left to right.
        let (doc, tree) = layout(
            "<style>body{margin:0} #v{writing-mode:vertical-lr;width:200px;height:300px}              .i{height:40px}</style><div id=v><div class=i id=a></div><div class=i id=b></div></div>",
        );
        assert_eq!(by_id(&doc, &tree, "a").x, 0.0);
        assert_eq!(by_id(&doc, &tree, "b").x, 40.0);
        // direction rtl: inline start is right, flex row reverses.
        let (doc, tree) = layout(
            "<style>body{margin:0} #r{direction:rtl;width:200px}              #f{display:flex;direction:rtl;width:200px} .i{width:50px;height:10px}</style>             <div id=r><span id=s>hi</span></div><div id=f><div class=i id=a></div><div class=i id=b></div></div>",
        );
        assert!(by_id(&doc, &tree, "s").x > 150.0, "{}", by_id(&doc, &tree, "s").x);
        assert_eq!(by_id(&doc, &tree, "a").x, 150.0);
        assert_eq!(by_id(&doc, &tree, "b").x, 100.0);
    }

    #[test]
    fn inline_wrap_and_text_metrics() {
        let (doc, tree) = layout(
            "<style>body{margin:0} #p{width:100px;font-size:16px;line-height:20px}</style>\
             <p id=p>hello world this wraps onto lines</p>",
        );
        let p = by_id(&doc, &tree, "p");
        assert!(p.height >= 60.0, "height {}", p.height);
        assert_eq!(p.width, 100.0);
        // Deterministic: same input, same geometry.
        let (_, tree2) = layout(
            "<style>body{margin:0} #p{width:100px;font-size:16px;line-height:20px}</style>\
             <p id=p>hello world this wraps onto lines</p>",
        );
        assert_eq!(tree.document_height, tree2.document_height);
    }

    #[test]
    fn flex_row_grow_justify_align() {
        let (doc, tree) = layout(
            "<style>body{margin:0} #row{display:flex;gap:10px;height:100px;align-items:center} \
             #a{width:100px;height:40px} #b{flex:1;height:60px} #c{width:50px;height:20px}</style>\
             <div id=row><div id=a></div><div id=b></div><div id=c></div></div>",
        );
        // flex shorthand may not expand; flex-grow via longhand in next test.
        let a = by_id(&doc, &tree, "a");
        assert_eq!((a.x, a.y), (0.0, 30.0));
        let c = by_id(&doc, &tree, "c");
        assert!(c.x > 160.0, "c.x {}", c.x);

        let (doc, tree) = layout(
            "<style>body{margin:0} #row{display:flex;justify-content:space-between;width:400px} \
             .i{width:50px;height:10px}</style>\
             <div id=row><div class=i id=a></div><div class=i id=b></div><div class=i id=c></div></div>",
        );
        assert_eq!(by_id(&doc, &tree, "a").x, 0.0);
        assert_eq!(by_id(&doc, &tree, "b").x, 175.0);
        assert_eq!(by_id(&doc, &tree, "c").x, 350.0);
    }

    #[test]
    fn flex_column_and_wrap() {
        let (doc, tree) = layout(
            "<style>body{margin:0} #col{display:flex;flex-direction:column;gap:5px} \
             .i{height:20px}</style><div id=col><div class=i id=a></div><div class=i id=b></div></div>",
        );
        assert_eq!(by_id(&doc, &tree, "b").y, 25.0);
        assert_eq!(by_id(&doc, &tree, "a").width, 800.0);

        let (doc, tree) = layout(
            "<style>body{margin:0} #row{display:flex;flex-wrap:wrap;width:220px;gap:10px} \
             .i{width:100px;height:30px}</style>\
             <div id=row><div class=i id=a></div><div class=i id=b></div><div class=i id=c></div></div>",
        );
        assert_eq!(by_id(&doc, &tree, "b").x, 110.0);
        assert_eq!(by_id(&doc, &tree, "c").y, 40.0);
    }

    #[test]
    fn grid_tracks_fr_span() {
        let (doc, tree) = layout(
            "<style>body{margin:0} #g{display:grid;grid-template-columns:100px 1fr 2fr;gap:10px;width:620px} \
             .i{height:40px} #wide{grid-column:span 2}</style>\
             <div id=g><div class=i id=a></div><div class=i id=b></div><div class=i id=c></div>\
             <div class=i id=wide></div></div>",
        );
        assert_eq!(by_id(&doc, &tree, "a").width, 100.0);
        assert_eq!(by_id(&doc, &tree, "b").x, 110.0);
        assert!((by_id(&doc, &tree, "b").width - 166.66).abs() < 1.0);
        assert!((by_id(&doc, &tree, "c").width - 333.33).abs() < 1.0);
        let wide = by_id(&doc, &tree, "wide");
        assert_eq!(wide.y, 50.0);
        assert!((wide.width - 276.66).abs() < 1.0, "wide {}", wide.width);
    }

    #[test]
    fn table_columns_and_cells() {
        let (doc, tree) = layout(
            "<style>body{margin:0} table{border-collapse:collapse;width:400px} td{padding:5px}</style>\
             <table id=t><tr><td id=a>one</td><td id=b>two</td></tr>\
             <tr><td id=c colspan=2>wide cell</td></tr></table>",
        );
        let a = by_id(&doc, &tree, "a");
        let b = by_id(&doc, &tree, "b");
        assert_eq!(a.width + b.width, 400.0);
        assert_eq!(b.x, a.width);
        let c = by_id(&doc, &tree, "c");
        assert_eq!(c.width, 400.0);
        assert!(c.y >= a.height);
    }

    #[test]
    fn positioning_absolute_fixed_relative() {
        let (doc, tree) = layout(
            "<style>body{margin:0} #rel{position:relative;width:300px;height:200px;margin:20px} \
             #abs{position:absolute;right:10px;bottom:10px;width:50px;height:50px} \
             #fix{position:fixed;top:5px;left:5px;width:10px;height:10px} \
             #shift{position:relative;left:15px;top:5px;width:10px;height:10px}</style>\
             <div id=rel><div id=abs></div></div><div id=fix></div><div id=shift></div>",
        );
        let abs = by_id(&doc, &tree, "abs");
        assert_eq!((abs.x, abs.y), (260.0, 160.0));
        let fix = by_id(&doc, &tree, "fix");
        assert_eq!((fix.x, fix.y), (5.0, 5.0));
        let shift = by_id(&doc, &tree, "shift");
        assert_eq!(shift.x, 15.0);
    }

    #[test]
    fn overflow_and_replaced_and_percent() {
        let (doc, tree) = layout(
            "<style>body{margin:0} #box{width:100px;height:50px;overflow:auto} \
             #inner{width:300px;height:200px} #half{width:50%;height:10px}</style>\
             <div id=box><div id=inner></div></div><img id=pic width=64 height=32><div id=half></div>",
        );
        let bx = by_id(&doc, &tree, "box");
        assert!(bx.overflow_x && bx.overflow_y);
        assert_eq!(bx.scroll_width, 300.0);
        assert_eq!(bx.scroll_height, 200.0);
        let pic = by_id(&doc, &tree, "pic");
        assert_eq!((pic.width, pic.height), (64.0, 32.0));
        assert_eq!(by_id(&doc, &tree, "half").width, 400.0);
    }

    #[test]
    fn display_none_and_float() {
        let (doc, tree) = layout(
            "<style>body{margin:0} #gone{display:none} #fl{float:left;width:100px;height:80px} \
             #after{clear:both;height:10px}</style>\
             <div id=gone>hidden</div><div id=fl></div><p>text beside float</p><div id=after></div>",
        );
        assert_eq!(by_id(&doc, &tree, "gone").height, 0.0);
        assert_eq!(by_id(&doc, &tree, "fl").width, 100.0);
        assert!(by_id(&doc, &tree, "after").y >= 80.0);
    }
}
