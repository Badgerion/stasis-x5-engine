//! ICU4X compiled-data collation. No native host resources or ambient imports.
//! Each comparison borrows immutable baked locale data; options live in JS.
use icu_collator::{Collator, options::{CollatorOptions, Strength, CaseLevel, AlternateHandling, MaxVariable}, preferences::{CollationCaseFirst, CollationNumericOrdering}};
use icu_locale_core::Locale;
use std::{cmp::Ordering, slice};

// QuickJS gives CESU-8 for JS strings. Preserve UTF-16 code units (including
// lone surrogate code units) for ICU4X's explicit UTF-16 entry point.
fn utf16(bytes: &[u8]) -> Option<Vec<u16>> {
    let mut out=Vec::with_capacity(bytes.len().min(65536));
    let mut i=0;
    while i<bytes.len() {
        let a=bytes[i]; i+=1;
        let (mut code,count,min)=match a {
            0..=0x7f=>(a as u32,0,0),
            0xc2..=0xdf=>((a&0x1f) as u32,1,0x80),
            0xe0..=0xef=>((a&0xf) as u32,2,0x800),
            0xf0..=0xf4=>((a&7) as u32,3,0x10000),
            _=>return None,
        };
        for _ in 0..count {
            let b=*bytes.get(i)?;i+=1;
            if b&0xc0!=0x80{return None}
            code=(code<<6)|(b&0x3f) as u32;
        }
        if code<min||code>0x10ffff{return None}
        if code<=0xffff {out.push(code as u16)} else {
            let c=code-0x10000;
            out.push((0xd800+(c>>10)) as u16);
            out.push((0xdc00+(c&1023)) as u16);
        }
        if out.len()>65536{return None}
    }
    Some(out)
}

#[no_mangle]
pub unsafe extern "C" fn stasis_icu_compare(
    locale: *const u8, locale_len: usize, flags: u32,
    a: *const u8, alen: usize, b: *const u8, blen: usize,
) -> i32 {
    if locale.is_null()||a.is_null()||b.is_null()||locale_len>255||alen>196608||blen>196608||flags>127{return 2}
    let compare = || -> Option<Ordering> {
        let locale:Locale=std::str::from_utf8(slice::from_raw_parts(locale,locale_len)).ok()?.parse().ok()?;
        let mut prefs=icu_collator::CollatorPreferences::from(locale);
        prefs.numeric_ordering=Some(if flags&4!=0 {CollationNumericOrdering::True} else {CollationNumericOrdering::False});
        prefs.case_first=Some(match (flags>>3)&3 {0=>CollationCaseFirst::False,1=>CollationCaseFirst::Upper,2=>CollationCaseFirst::Lower,_=>return None});
        let mut options=CollatorOptions::default();
        options.strength=Some(match flags&3 {0|2=>Strength::Primary,1=>Strength::Secondary,_=>Strength::Tertiary});
        options.case_level=Some(if flags&3==2{CaseLevel::On}else{CaseLevel::Off});
        options.alternate_handling=Some(if flags&32!=0{AlternateHandling::Shifted}else{AlternateHandling::NonIgnorable});
        options.max_variable=Some(MaxVariable::Punctuation);
        let collator=Collator::try_new(prefs,options).ok()?;
        let a=utf16(slice::from_raw_parts(a,alen))?;
        let b=utf16(slice::from_raw_parts(b,blen))?;
        Some(collator.compare_utf16(&a,&b))
    };
    match compare(){Some(Ordering::Less)=>-1,Some(Ordering::Equal)=>0,Some(Ordering::Greater)=>1,None=>2}
}
