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

fn is_full_width(cp: u32) -> bool {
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
    pub letter_spacing: f64,
    pub word_spacing: f64,
}

impl Default for TextStyle {
    fn default() -> Self {
        Self {
            family: Family::Serif, size: 16.0, weight: 400, italic: false,
            kerning: true, letter_spacing: 0.0, word_spacing: 0.0,
        }
    }
}

/// Measure text width in px. Weight widens advances slightly (bold
/// faces are wider); italic shears but barely changes advance.
pub fn measure(text: &str, style: &TextStyle) -> f64 {
    if style.size <= 0.0 || text.is_empty() {
        return 0.0;
    }
    let m = metrics(style.family);
    let weight_factor = 1.0 + ((style.weight as f64 - 400.0).max(-300.0) / 100.0) * 0.012;
    let mut units = 0.0f64;
    let mut prev: Option<char> = None;
    let mut count = 0usize;
    let mut spaces = 0usize;
    for ch in text.chars() {
        if ch == '\t' {
            units += advance_units(style.family, ' ') * 4.0;
        } else {
            units += advance_units(style.family, ch);
            if style.kerning {
                if let Some(p) = prev {
                    units += kern_adjustment(p, ch);
                }
            }
        }
        if ch == ' ' {
            spaces += 1;
        }
        count += 1;
        prev = Some(ch);
    }
    let mut width = units / m.units_per_em * style.size * weight_factor;
    if style.italic {
        width *= 1.005;
    }
    width += style.letter_spacing * count as f64;
    width += style.word_spacing * spaces as f64;
    width.max(0.0)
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
}
