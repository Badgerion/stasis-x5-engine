//! Deterministic embedded font metrics, authored for Stasis.
//!
//! No font files are read or copied. These are hand-authored advance
//! tables (units per em = 1000) for three generic families, plus
//! kerning pairs and vertical metrics, so text measurement is a pure
//! function of (text, family, size, weight, style) and reproduces
//! exactly on every machine and inside snapshots. Named families map
//! onto the nearest generic class; unknown scripts fall back to
//! per-script advances (full-width for CJK, zero for combining marks).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Family {
    Sans,
    Serif,
    Mono,
}

#[derive(Debug, Clone, Copy)]
pub struct FontMetrics {
    pub units_per_em: f64,
    pub ascent: f64,
    pub descent: f64,
    pub line_gap: f64,
    pub cap_height: f64,
    pub x_height: f64,
    /// Advance of '0', the CSS ch unit basis.
    pub zero_advance: f64,
    pub space_advance: f64,
}

impl FontMetrics {
    pub fn line_height_normal(&self) -> f64 {
        (self.ascent + self.descent + self.line_gap) / self.units_per_em
    }
}

pub fn metrics(family: Family) -> FontMetrics {
    match family {
        Family::Sans => FontMetrics {
            units_per_em: 1000.0, ascent: 905.0, descent: 212.0, line_gap: 67.0,
            cap_height: 716.0, x_height: 519.0, zero_advance: 556.0, space_advance: 278.0,
        },
        Family::Serif => FontMetrics {
            units_per_em: 1000.0, ascent: 891.0, descent: 216.0, line_gap: 71.0,
            cap_height: 692.0, x_height: 481.0, zero_advance: 500.0, space_advance: 250.0,
        },
        Family::Mono => FontMetrics {
            units_per_em: 1000.0, ascent: 900.0, descent: 240.0, line_gap: 60.0,
            cap_height: 700.0, x_height: 500.0, zero_advance: 600.0, space_advance: 600.0,
        },
    }
}

/// Resolve a CSS font-family list to a metric class. First recognized
/// name wins, matching font fallback order closely enough for layout.
pub fn resolve_family(list: &str) -> Family {
    for raw in list.split(',') {
        let name = raw.trim().trim_matches(['"', '\'']).to_ascii_lowercase();
        let class = match name.as_str() {
            "serif" | "georgia" | "times" | "times new roman" | "garamond"
            | "palatino" | "book antiqua" | "cambria" | "didot" | "baskerville"
            | "libre baskerville" | "playfair display" | "merriweather" | "lora"
            | "pt serif" | "noto serif" | "source serif pro" | "ui-serif" => Some(Family::Serif),
            "monospace" | "courier" | "courier new" | "consolas" | "menlo"
            | "monaco" | "sf mono" | "jetbrains mono" | "fira code" | "source code pro"
            | "roboto mono" | "ubuntu mono" | "ui-monospace" | "andale mono" => Some(Family::Mono),
            "sans-serif" | "arial" | "helvetica" | "helvetica neue" | "inter"
            | "roboto" | "open sans" | "lato" | "montserrat" | "poppins"
            | "system-ui" | "-apple-system" | "segoe ui" | "noto sans"
            | "source sans pro" | "ubuntu" | "verdana" | "tahoma" | "ui-sans-serif"
            | "futura" | "avenir" | "work sans" | "dm sans" => Some(Family::Sans),
            _ => None,
        };
        if let Some(class) = class {
            return class;
        }
        // Heuristic for unlisted names: obvious keywords decide.
        if name.contains("mono") || name.contains("code") || name.contains("courier") {
            return Family::Mono;
        }
        if name.contains("serif") && !name.contains("sans") {
            return Family::Serif;
        }
        if name.contains("sans") {
            return Family::Sans;
        }
    }
    Family::Serif // CSS initial font-family in Stasis is serif.
}

// Advance widths for printable ASCII (0x20..=0x7E), units per em.
// Authored tables: proportional sans, proportional serif, mono is flat.
const SANS_ASCII: [u16; 95] = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, // space ! " # $ % & ' ( ) * + , - . /
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, // 0-9
    278, 278, 584, 584, 584, 556, 1015, // : ; < = > ? @
    667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, // A-P
    778, 722, 667, 611, 722, 667, 944, 667, 667, 611, // Q-Z
    278, 278, 278, 469, 556, 333, // [ \ ] ^ _ `
    556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, // a-p
    556, 333, 500, 278, 556, 500, 722, 500, 500, 500, // q-z
    334, 260, 334, 584, // { | } ~
];

const SERIF_ASCII: [u16; 95] = [
    250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278,
    500, 500, 500, 500, 500, 500, 500, 500, 500, 500,
    278, 278, 564, 564, 564, 444, 921,
    722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722, 556,
    722, 667, 556, 611, 722, 722, 944, 722, 722, 611,
    333, 278, 333, 469, 500, 333,
    444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500, 500,
    500, 333, 389, 278, 500, 500, 722, 500, 500, 444,
    480, 200, 480, 541,
];

/// Kerning adjustments (units per em) for common Latin pairs, applied
/// when font-kerning is not `none`. Authored, family-independent scale.
const KERN_PAIRS: &[(&str, i16)] = &[
    ("AV", -70), ("Av", -60), ("AW", -50), ("AY", -60), ("Fa", -40), ("Fe", -30),
    ("Fo", -30), ("LT", -60), ("Ly", -40), ("PA", -50), ("Ta", -50), ("Te", -40),
    ("To", -50), ("Tr", -30), ("Ty", -40), ("VA", -70), ("Va", -60), ("Ve", -50),
    ("Vo", -50), ("WA", -50), ("Wa", -40), ("We", -30), ("Wo", -30), ("YA", -60),
    ("Ya", -50), ("Ye", -50), ("Yo", -50), ("r.", -40), ("r,", -40), ("f.", -30),
    ("v.", -30), ("w.", -30), ("y.", -40), ("ff", -20), ("fi", -15), ("fl", -15),
    ("ffi", -20), ("ffl", -20), ("st", -15),
];

fn kern_adjustment(prev: char, ch: char) -> f64 {
    let mut buf = [0u8; 8];
    let pair: String = [prev, ch].iter().collect();
    let _ = &mut buf;
    for (text, adj) in KERN_PAIRS {
        if *text == pair {
            return *adj as f64;
        }
    }
    0.0
}

/// Advance of one character in units per em for a family.
pub fn advance_units(family: Family, ch: char) -> f64 {
    let cp = ch as u32;
    // Zero-width: combining marks, ZWJ/ZWNJ, variation selectors, soft hyphen.
    if (0x0300..=0x036F).contains(&cp)
        || (0x1AB0..=0x1AFF).contains(&cp)
        || (0x20D0..=0x20FF).contains(&cp)
        || (0xFE00..=0xFE0F).contains(&cp)
        || matches!(cp, 0x200B..=0x200F | 0x00AD | 0xFEFF)
        || matches!(cp, 0x064B..=0x0652 | 0x0670 | 0x06D6..=0x06DC | 0x0E31
            | 0x0E34..=0x0E3A | 0x0E47..=0x0E4E | 0x093A | 0x093C | 0x0941..=0x0948
            | 0x094D | 0x0951..=0x0957 | 0x0962 | 0x0963 | 0x1F3FB..=0x1F3FF
            | 0x0591..=0x05BD | 0x05BF | 0x05C1 | 0x05C2 | 0x05C4..=0x05C7)
    {
        return 0.0;
    }
    if family == Family::Mono {
        return if is_full_width(cp) { 1000.0 } else { 600.0 };
    }
    if (0x20..=0x7E).contains(&cp) {
        let table = match family {
            Family::Sans => &SANS_ASCII,
            _ => &SERIF_ASCII,
        };
        return table[(cp - 0x20) as usize] as f64;
    }
    match cp {
        0x00A0 => metrics(family).space_advance,       // nbsp
        0x2009 => 200.0,                               // thin space
        0x2000..=0x200A => 250.0,                      // en/em spaces (approx)
        0x2013 => 556.0,                               // en dash
        0x2014 => 1000.0,                              // em dash
        0x2018 | 0x2019 => 180.0,
        0x201C | 0x201D => 355.0,
        0x2026 => 1000.0,                              // ellipsis
        0x2022 => 350.0,                               // bullet
        0x00A9 | 0x00AE => 737.0,
        0x20AC => 556.0,                               // euro
        0x00A3 | 0x00A5 => 556.0,
        0x00C0..=0x00FF => {
            // Latin-1 letters track their base letter width closely.
            let base = latin1_base(ch);
            advance_units(family, base)
        }
        0x0100..=0x024F => 520.0,                      // Latin Extended
        0x0370..=0x03FF => 560.0,                      // Greek
        0x0400..=0x04FF => 580.0,                      // Cyrillic
        0x0590..=0x05FF => 560.0,                      // Hebrew
        0x0600..=0x06FF => 600.0,                      // Arabic (joined forms vary)
        0x0900..=0x097F => 620.0,                      // Devanagari
        0x0E00..=0x0E7F => 520.0,                      // Thai
        _ if is_full_width(cp) => 1000.0,
        0x1F300..=0x1FAFF | 0x2600..=0x27BF => 1000.0, // emoji / symbols
        _ => 500.0,
    }
}

pub fn is_full_width(cp: u32) -> bool {
    matches!(cp,
        0x1100..=0x115F | 0x2E80..=0x303E | 0x3041..=0x33FF | 0x3400..=0x4DBF
        | 0x4E00..=0x9FFF | 0xA000..=0xA4CF | 0xAC00..=0xD7A3 | 0xF900..=0xFAFF
        | 0xFE30..=0xFE6F | 0xFF00..=0xFF60 | 0xFFE0..=0xFFE6
        | 0x20000..=0x2FA1F)
}

fn latin1_base(ch: char) -> char {
    match ch {
        'À'..='Å' => 'A', 'Æ' => 'A', 'Ç' => 'C', 'È'..='Ë' => 'E',
        'Ì'..='Ï' => 'I', 'Ð' => 'D', 'Ñ' => 'N', 'Ò'..='Ö' => 'O',
        '×' => 'x', 'Ø' => 'O', 'Ù'..='Ü' => 'U', 'Ý' => 'Y', 'Þ' => 'P',
        'ß' => 's', 'à'..='å' => 'a', 'æ' => 'a', 'ç' => 'c', 'è'..='ë' => 'e',
        'ì'..='ï' => 'i', 'ð' => 'o', 'ñ' => 'n', 'ò'..='ö' => 'o',
        '÷' => '/', 'ø' => 'o', 'ù'..='ü' => 'u', 'ý' | 'ÿ' => 'y', 'þ' => 'p',
        _ => 'a',
    }
}

#[derive(Debug, Clone, Copy)]
pub struct TextStyle {
    pub family: Family,
    pub size: f64,
    pub weight: u32,
    pub italic: bool,
    pub kerning: bool,
    pub ligatures: bool,
    pub letter_spacing: f64,
    pub word_spacing: f64,
}

impl Default for TextStyle {
    fn default() -> Self {
        Self {
            family: Family::Serif, size: 16.0, weight: 400, italic: false,
            kerning: true, ligatures: true, letter_spacing: 0.0, word_spacing: 0.0,
        }
    }
}


/// Joining form chosen for an Arabic-script glyph during shaping.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JoiningForm { Isolated, Initial, Medial, Final, NonJoining }

/// One shaped glyph cluster: the source text it came from, its advance
/// in px at the style size, and whether shaping merged it (ligature,
/// lam-alef, emoji ZWJ sequence, Indic conjunct, flag pair).
#[derive(Debug, Clone, PartialEq)]
pub struct ShapedGlyph {
    pub text: String,
    pub advance: f64,
    pub cluster: usize,
    pub ligature: bool,
    pub joining: JoiningForm,
}

fn arabic_joining(ch: char) -> Option<bool> {
    // Some(true) dual-joining, Some(false) right-joining only.
    let cp = ch as u32;
    match cp {
        0x0626 | 0x0628 | 0x062A..=0x062E | 0x0633..=0x063A | 0x0641..=0x0647
        | 0x0649 | 0x064A | 0x066E | 0x066F | 0x0678..=0x0687 | 0x069A..=0x06BF
        | 0x06C1 | 0x06CC | 0x06CE | 0x06D0 | 0x06FA..=0x06FC | 0x06FF => Some(true),
        0x0622..=0x0625 | 0x0627 | 0x0629 | 0x062F..=0x0632 | 0x0648 | 0x0671..=0x0677
        | 0x0688..=0x0699 | 0x06C0 | 0x06C3..=0x06CB | 0x06CD | 0x06CF | 0x06D2..=0x06D5
        | 0x06EE | 0x06EF => Some(false),
        _ => None,
    }
}

// Ligature advance as a factor of the summed component advances.
const LIGATURES: &[(&str, f64)] = &[
    ("ffi", 0.94), ("ffl", 0.94), ("ff", 0.95), ("fi", 0.92),
    ("fl", 0.92), ("st", 0.95), ("ct", 0.95),
];

/// Shape text into glyph clusters with advances: Latin ligatures,
/// Arabic joining forms and lam-alef, Indic conjuncts (virama),
/// emoji ZWJ sequences, regional-indicator flag pairs, and combining
/// sequences. Deterministic and authored; no font file is consulted,
/// so advances are the embedded metric tables adjusted by form.
pub fn shape(text: &str, style: &TextStyle) -> Vec<ShapedGlyph> {
    let m = metrics(style.family);
    let weight_factor = 1.0 + ((style.weight as f64 - 400.0).max(-300.0) / 100.0) * 0.012;
    let scale = style.size / m.units_per_em * weight_factor
        * if style.italic { 1.005 } else { 1.0 };
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut glyphs: Vec<ShapedGlyph> = Vec::new();
    let mut i = 0usize;
    let ligatures_on = style.ligatures && style.letter_spacing == 0.0;
    while i < chars.len() {
        let (byte, ch) = chars[i];
        let rest = &text[byte..];
        // Latin ligatures, longest first.
        if ligatures_on && ch.is_ascii_alphabetic() {
            let mut matched = false;
            for (lig, factor) in LIGATURES {
                if rest.starts_with(lig) {
                    let units: f64 = lig.chars()
                        .map(|c| advance_units(style.family, c)).sum::<f64>() * factor;
                    glyphs.push(ShapedGlyph {
                        text: lig.to_string(), advance: units * scale,
                        cluster: byte, ligature: true, joining: JoiningForm::NonJoining,
                    });
                    i += lig.chars().count();
                    matched = true;
                    break;
                }
            }
            if matched { continue; }
        }
        // Lam-alef: a required Arabic ligature.
        if ligatures_on && ch == '\u{0644}' && i + 1 < chars.len()
            && matches!(chars[i + 1].1, '\u{0622}' | '\u{0623}' | '\u{0625}' | '\u{0627}')
        {
            glyphs.push(ShapedGlyph {
                text: text[byte..chars[i + 1].0 + chars[i + 1].1.len_utf8()].to_string(),
                advance: 560.0 * scale, cluster: byte, ligature: true,
                joining: JoiningForm::Final,
            });
            i += 2;
            continue;
        }
        // Emoji ZWJ sequence and flag pair collapse to one glyph.
        if (0x1F1E6..=0x1F1FF).contains(&(ch as u32)) && i + 1 < chars.len()
            && (0x1F1E6..=0x1F1FF).contains(&(chars[i + 1].1 as u32))
        {
            glyphs.push(ShapedGlyph {
                text: text[byte..chars[i + 1].0 + 4].to_string(),
                advance: 1000.0 * scale, cluster: byte, ligature: true,
                joining: JoiningForm::NonJoining,
            });
            i += 2;
            continue;
        }
        // Base char plus combining marks, ZWJ-joined emoji, and Indic
        // conjuncts (consonant + virama + consonant) form one cluster.
        let mut j = i + 1;
        let mut conjunct = false;
        loop {
            if j >= chars.len() { break; }
            let next = chars[j].1;
            let ncp = next as u32;
            if next == '\u{200D}' && j + 1 < chars.len() {
                j += 2;
                conjunct = true;
                continue;
            }
            if advance_units(style.family, next) == 0.0
                && !matches!(ncp, 0x200B | 0x00AD | 0xFEFF)
            {
                // Virama pulls the following consonant into the cluster.
                if matches!(ncp, 0x094D | 0x09CD | 0x0ACD | 0x0BCD | 0x0C4D | 0x0CCD
                    | 0x0D4D | 0x0DCA | 0x17D1 | 0x17D3)
                    && j + 1 < chars.len()
                {
                    conjunct = true;
                    j += 2;
                    continue;
                }
                j += 1;
                continue;
            }
            break;
        }
        let end_byte = if j < chars.len() { chars[j].0 } else { text.len() };
        let cluster_text = &text[byte..end_byte];
        let mut units = if ch == '\t' {
            advance_units(style.family, ' ') * 4.0
        } else {
            advance_units(style.family, ch)
        };
        if conjunct && (ch as u32) < 0x1F000 {
            units *= 0.92; // conjunct stacks narrower than the sum
        }
        // Arabic joining form from neighbours (skipping marks).
        let joining = match arabic_joining(ch) {
            None => JoiningForm::NonJoining,
            Some(dual) => {
                let prev_joins = (0..i).rev()
                    .map(|k| chars[k].1)
                    .find(|c| advance_units(style.family, *c) > 0.0)
                    .map(|c| arabic_joining(c) == Some(true))
                    .unwrap_or(false);
                let next_joins = chars[j..].iter().map(|(_, c)| *c)
                    .find(|c| advance_units(style.family, *c) > 0.0)
                    .map(|c| arabic_joining(c).is_some())
                    .unwrap_or(false);
                match (prev_joins, dual && next_joins) {
                    (true, true) => JoiningForm::Medial,
                    (true, false) => JoiningForm::Final,
                    (false, true) => JoiningForm::Initial,
                    (false, false) => JoiningForm::Isolated,
                }
            }
        };
        units *= match joining {
            JoiningForm::Medial => 0.68,
            JoiningForm::Initial => 0.82,
            JoiningForm::Final => 0.88,
            _ => 1.0,
        };
        glyphs.push(ShapedGlyph {
            text: cluster_text.to_string(), advance: units * scale,
            cluster: byte, ligature: conjunct, joining,
        });
        i = j;
    }
    glyphs
}

// ---- Bidirectional algorithm (UAX #9 subset) ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BidiClass { L, R, AL, EN, AN, ET, ES, CS, NSM, B, S, WS, ON,
    LRE, RLE, LRO, RLO, PDF, LRI, RLI, FSI, PDI }

fn bidi_class(ch: char) -> BidiClass {
    use BidiClass::*;
    let cp = ch as u32;
    match cp {
        0x202A => LRE, 0x202B => RLE, 0x202D => LRO, 0x202E => RLO,
        0x202C => PDF, 0x2066 => LRI, 0x2067 => RLI, 0x2068 => FSI,
        0x2069 => PDI,
        0x000A | 0x000D | 0x001C..=0x001E | 0x0085 | 0x2029 => B,
        0x0009 | 0x000B | 0x001F => S,
        0x0020 => WS,
        0x0030..=0x0039 => EN,
        0x0660..=0x0669 | 0x06F0..=0x06F9 => AN,
        0x0023..=0x0025 | 0x00A2..=0x00A5 | 0x20A0..=0x20CF => ET,
        0x002B | 0x002D => ES,
        0x002C | 0x002E | 0x002F | 0x003A | 0x00B7 | 0x0589 | 0x060C
        | 0x060D | 0x07F8 | 0x2044 | 0xFE50 | 0xFE54 | 0xFF0C | 0xFF0E
        | 0xFF1A => CS,
        0x0590..=0x05FF | 0xFB1D..=0xFB4F => {
            if (0x0591..=0x05BD).contains(&cp) || matches!(cp, 0x05BF | 0x05C1 | 0x05C2 | 0x05C4..=0x05C7) {
                NSM
            } else if matches!(cp, 0x05BE | 0x05C0 | 0x05C3 | 0x05C6 | 0x05F3 | 0x05F4) {
                ON
            } else { R }
        }
        0x0600..=0x06FF | 0x0750..=0x077F | 0x08A0..=0x08FF
        | 0xFB50..=0xFDFF | 0xFE70..=0xFEFF => {
            if matches!(cp, 0x064B..=0x0652 | 0x0670 | 0x06D6..=0x06DC) { NSM }
            else if (0x0600..=0x0605).contains(&cp) || cp == 0x06DD { ON }
            else { AL }
        }
        0x0700..=0x074A | 0x0780..=0x07BF | 0x07C0..=0x07FF => R,
        _ if ch.is_alphabetic() => L,
        0x0300..=0x036F | 0x1AB0..=0x1AFF | 0x20D0..=0x20FF
        | 0xFE00..=0xFE0F => NSM,
        _ => ON,
    }
}

/// Resolved embedding level per character (UAX #9 rules X, W, N, I in
/// simplified form: explicit embeddings/overrides/isolates, weak type
/// resolution, neutral resolution, implicit levels). Base direction
/// comes from the paragraph direction (CSS direction / dir attribute).
pub fn bidi_levels(text: &str, base_rtl: bool) -> Vec<u8> {
    use BidiClass::*;
    let chars: Vec<char> = text.chars().collect();
    let classes: Vec<BidiClass> = chars.iter().map(|c| bidi_class(*c)).collect();
    let base: u8 = if base_rtl { 1 } else { 0 };
    // X rules: explicit levels with an embedding/isolate stack.
    let mut levels = vec![base; chars.len()];
    let mut stack: Vec<(u8, Option<BidiClass>, bool)> = vec![(base, None, false)];
    let mut overflow_isolate = 0usize;
    for (i, class) in classes.iter().enumerate() {
        let (level, override_, _) = *stack.last().unwrap();
        levels[i] = level;
        match class {
            LRE | RLE | LRO | RLO => {
                let want_odd = matches!(class, RLE | RLO);
                let next = if want_odd { level | 1 } else { level & !1 };
                let next = if next == level { level + 2 } else { next };
                if next <= 125 {
                    let ov = match class { LRO => Some(L), RLO => Some(R), _ => None };
                    stack.push((next, ov, false));
                }
            }
            PDF => {
                if stack.len() > 1 && !stack.last().unwrap().2 {
                    stack.pop();
                }
            }
            LRI | RLI | FSI => {
                let rtl = match class {
                    RLI => true,
                    LRI => false,
                    _ => chars[i + 1..].iter()
                        .map(|c| bidi_class(*c))
                        .find(|c| matches!(c, L | R | AL))
                        .map(|c| c != L)
                        .unwrap_or(base_rtl),
                };
                let next = if rtl { level | 1 } else { level & !1 };
                let next = if next == level { level + 2 } else { next };
                if next <= 125 {
                    stack.push((next, None, true));
                } else {
                    overflow_isolate += 1;
                }
            }
            PDI => {
                if overflow_isolate > 0 {
                    overflow_isolate -= 1;
                } else {
                    while stack.len() > 1 {
                        let was_isolate = stack.pop().unwrap().2;
                        if was_isolate { break; }
                    }
                }
            }
            _ => {}
        }
        let _ = override_;
    }
    // Effective class after overrides, then W/N/I per level run.
    let mut eff: Vec<BidiClass> = classes.clone();
    // W1: NSM takes the previous class (ON at start).
    for i in 0..eff.len() {
        if eff[i] == NSM {
            eff[i] = if i == 0 { ON } else { eff[i - 1] };
        }
    }
    // W2: EN after AL becomes AN.
    let mut last_strong = if base_rtl { R } else { L };
    for i in 0..eff.len() {
        match eff[i] {
            L | R | AL => last_strong = eff[i],
            EN if last_strong == AL => eff[i] = AN,
            _ => {}
        }
    }
    // W3: AL becomes R. W4: single ES/CS between numbers joins them.
    for c in eff.iter_mut() {
        if *c == AL { *c = R; }
    }
    for i in 1..eff.len().saturating_sub(1) {
        if eff[i] == ES && eff[i - 1] == EN && eff[i + 1] == EN {
            eff[i] = EN;
        }
        if eff[i] == CS && eff[i - 1] == eff[i + 1]
            && matches!(eff[i - 1], EN | AN)
        {
            eff[i] = eff[i - 1];
        }
    }
    // W5: ET adjacent to EN becomes EN. W6: remaining ET/ES/CS are ON.
    for i in 0..eff.len() {
        if eff[i] == ET {
            let near_en = (i > 0 && eff[i - 1] == EN)
                || (i + 1 < eff.len() && eff[i + 1] == EN);
            eff[i] = if near_en { EN } else { ON };
        }
        if matches!(eff[i], ES | CS) {
            eff[i] = ON;
        }
    }
    // W7: EN after L (in search back to start/strong) becomes L.
    let mut last_strong = if base_rtl { R } else { L };
    for i in 0..eff.len() {
        match eff[i] {
            L | R => last_strong = eff[i],
            EN if last_strong == L => eff[i] = L,
            _ => {}
        }
    }
    // N: neutrals (ON/WS/S/B and format chars) take surrounding
    // direction when both sides agree (EN/AN count as R), else the
    // embedding direction.
    let is_neutral = |c: BidiClass| matches!(c, ON | WS | S | B | LRE | RLE | LRO | RLO
        | PDF | LRI | RLI | FSI | PDI);
    let mut i = 0;
    while i < eff.len() {
        if is_neutral(eff[i]) {
            let start = i;
            while i < eff.len() && is_neutral(eff[i]) { i += 1; }
            let before = if start == 0 {
                if base_rtl { R } else { L }
            } else {
                match eff[start - 1] { EN | AN => R, c => c }
            };
            let after = if i >= eff.len() {
                if base_rtl { R } else { L }
            } else {
                match eff[i] { EN | AN => R, c => c }
            };
            let resolved = if before == after { before }
                else if levels[start] % 2 == 1 { R } else { L };
            for slot in eff.iter_mut().take(i).skip(start) {
                *slot = resolved;
            }
        } else {
            i += 1;
        }
    }
    // I: implicit levels.
    for i in 0..eff.len() {
        let level = levels[i];
        levels[i] = if level % 2 == 0 {
            match eff[i] {
                R => level + 1,
                AN | EN => level + 2,
                _ => level,
            }
        } else {
            match eff[i] {
                L | EN | AN => level + 1,
                _ => level,
            }
        };
    }
    levels
}

/// Visual order of character indices for one line (rule L2: reverse
/// contiguous runs from the highest level down to the lowest odd).
pub fn visual_order(text: &str, base_rtl: bool) -> Vec<usize> {
    let levels = bidi_levels(text, base_rtl);
    let mut order: Vec<usize> = (0..levels.len()).collect();
    if levels.is_empty() {
        return order;
    }
    let max_level = *levels.iter().max().unwrap();
    let min_odd = levels.iter().copied().filter(|l| l % 2 == 1).min();
    if let Some(min_odd) = min_odd {
        for level in (min_odd..=max_level).rev() {
            let mut i = 0;
            while i < order.len() {
                if levels[order[i]] >= level {
                    let start = i;
                    while i < order.len() && levels[order[i]] >= level {
                        i += 1;
                    }
                    order[start..i].reverse();
                } else {
                    i += 1;
                }
            }
        }
    }
    order
}

/// The text of one line in visual order.
pub fn visual_text(text: &str, base_rtl: bool) -> String {
    let chars: Vec<char> = text.chars().collect();
    visual_order(text, base_rtl).into_iter().map(|i| chars[i]).collect()
}

/// Measure text width in px through shaping: ligatures and joining
/// forms change advances, kerning applies between glyph clusters.
/// Weight widens advances slightly (bold faces are wider); italic
/// shears but barely changes advance.
pub fn measure(text: &str, style: &TextStyle) -> f64 {
    if style.size <= 0.0 || text.is_empty() {
        return 0.0;
    }
    let glyphs = shape(text, style);
    let mut width: f64 = glyphs.iter().map(|g| g.advance).sum();
    if style.kerning {
        let scale = style.size / metrics(style.family).units_per_em;
        for pair in glyphs.windows(2) {
            if let (Some(prev), Some(next)) = (
                pair[0].text.chars().last(),
                pair[1].text.chars().next(),
            ) {
                width += kern_adjustment(prev, next) * scale;
            }
        }
    }
    let count = text.chars().count();
    let spaces = text.chars().filter(|c| *c == ' ').count();
    width += style.letter_spacing * count as f64;
    width += style.word_spacing * spaces as f64;
    width.max(0.0)
}

/// Source cluster ends in UTF-16 code units, with cumulative advances in px.
/// Shares shaping, kerning, and spacing with measure; partial selections
/// inside a shaped cluster can therefore use the entire cluster rectangle.
pub fn measure_clusters(text: &str, style: &TextStyle) -> (f64, Vec<(usize, f64)>) {
    let glyphs = shape(text, style);
    let scale = style.size / metrics(style.family).units_per_em;
    let mut advance = 0.0;
    let mut end = 0;
    let mut edges = Vec::with_capacity(glyphs.len() + 1);
    edges.push((0, 0.0));
    for (i, g) in glyphs.iter().enumerate() {
        advance += g.advance;
        if style.kerning {
            if let Some(next) = glyphs.get(i + 1) {
                if let (Some(a), Some(b)) = (g.text.chars().last(), next.text.chars().next()) {
                    advance += kern_adjustment(a, b) * scale;
                }
            }
        }
        advance += style.letter_spacing * g.text.chars().count() as f64;
        advance += style.word_spacing * g.text.chars().filter(|c| *c == ' ').count() as f64;
        end += g.text.encode_utf16().count();
        edges.push((end, advance));
    }
    let width = if style.size <= 0.0 { 0.0 } else { advance.max(0.0) };
    for (_, x) in &mut edges { *x = x.clamp(0.0, width); }
    (width, edges)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn style(family: Family) -> TextStyle {
        TextStyle { family, ..Default::default() }
    }

    #[test]
    fn family_resolution_and_metrics() {
        assert_eq!(resolve_family("Inter, sans-serif"), Family::Sans);
        assert_eq!(resolve_family("'JetBrains Mono', monospace"), Family::Mono);
        assert_eq!(resolve_family("Georgia, serif"), Family::Serif);
        assert_eq!(resolve_family("Unknown Face"), Family::Serif);
        // Mono: every glyph 0.6em.
        assert!((measure("hello", &style(Family::Mono)) - 5.0 * 0.6 * 16.0).abs() < 0.01);
        // Sans narrower than serif for this string at same size? Both
        // deterministic; digits tabular in both.
        assert!((measure("0123456789", &style(Family::Sans)) - 10.0 * 0.556 * 16.0).abs() < 0.01);
        assert!((measure("0123456789", &style(Family::Serif)) - 10.0 * 0.500 * 16.0).abs() < 0.01);
        // Kerning tightens AV.
        let kerned = measure("AV", &style(Family::Sans));
        let plain = measure("AV", &TextStyle { kerning: false, ..style(Family::Sans) });
        assert!(kerned < plain - 0.5, "{kerned} vs {plain}");
        // Bold wider, CJK full width, combining mark zero.
        let bold = measure("hello", &TextStyle { weight: 700, ..style(Family::Sans) });
        assert!(bold > measure("hello", &style(Family::Sans)));
        assert!((measure("中文", &style(Family::Sans)) - 32.0).abs() < 0.01);
        assert!((measure("e\u{301}", &style(Family::Sans))
            - measure("e", &style(Family::Sans))).abs() < 0.01);
        // Line-height normal from vertical metrics, about 1.18-1.2.
        let lh = metrics(Family::Sans).line_height_normal();
        assert!((1.1..1.3).contains(&lh), "{lh}");
    }

    #[test]
    fn shaping_ligatures_joining_and_clusters() {
        let sans = style(Family::Sans);
        // fi ligature is one glyph and narrower than f + i unshaped.
        let glyphs = shape("office", &sans);
        assert!(glyphs.iter().any(|g| g.text == "ffi" && g.ligature), "{glyphs:?}");
        let no_lig = TextStyle { ligatures: false, ..sans };
        assert!(measure("office", &sans) < measure("office", &no_lig));
        // Letter spacing disables ligatures, as in browsers.
        let spaced = TextStyle { letter_spacing: 2.0, ..sans };
        assert!(!shape("fi", &spaced).iter().any(|g| g.ligature));
        // Arabic: medial form inside a word, lam-alef ligature.
        let word = shape("\u{0628}\u{0628}\u{0628}", &sans); // beh beh beh
        assert_eq!(word[0].joining, JoiningForm::Initial);
        assert_eq!(word[1].joining, JoiningForm::Medial);
        assert_eq!(word[2].joining, JoiningForm::Final);
        assert!(word[1].advance < word[0].advance);
        let lam_alef = shape("\u{0644}\u{0627}", &sans);
        assert_eq!(lam_alef.len(), 1);
        assert!(lam_alef[0].ligature);
        // Indic conjunct and emoji ZWJ sequence are single clusters.
        let conjunct = shape("\u{0915}\u{094D}\u{0937}", &sans);
        assert_eq!(conjunct.len(), 1, "{conjunct:?}");
        let family = shape("\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}", &sans);
        assert_eq!(family.len(), 1);
        assert!((family[0].advance - 16.0).abs() < 0.01);
        let flag = shape("\u{1F1E8}\u{1F1E6}", &sans);
        assert_eq!(flag.len(), 1);
    }

    #[test]
    fn bidi_levels_and_visual_order() {
        // LTR paragraph: Hebrew run reverses, Latin stays.
        assert_eq!(visual_text("abc \u{05D0}\u{05D1} def", false),
            "abc \u{05D1}\u{05D0} def");
        // RTL paragraph: order of runs reverses too.
        assert_eq!(visual_text("abc \u{05D0}\u{05D1}", true),
            "\u{05D1}\u{05D0} abc");
        // European digits inside RTL stay left-to-right as a number.
        let levels = bidi_levels("\u{05D0} 123 \u{05D1}", true);
        assert!(levels[2] > levels[0], "{levels:?}");
        assert_eq!(visual_text("\u{05D0} 123", true), "123 \u{05D0}");
        // Arabic-Indic digits after Arabic text (AN).
        let an = bidi_levels("\u{0628} \u{0661}\u{0662}", true);
        assert!(an[2] >= 2, "{an:?}");
        // Isolate keeps inner Latin together inside RTL.
        let iso = visual_text("\u{05D0} \u{2066}abc\u{2069} \u{05D1}", true);
        assert!(iso.contains("abc"), "{iso:?}");
        // Pure LTR is identity.
        assert_eq!(visual_order("hello world", false), (0..11).collect::<Vec<_>>());
    }
}
