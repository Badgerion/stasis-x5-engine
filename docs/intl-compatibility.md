# Bounded, resumable Intl

Stasis supplies an actual deterministic English-locale Intl implementation inside its QuickJS/WASM guest. It does not call a formatter service, hold native ICU handles, or pretend to know languages whose formatter data is not installed. The exact same guest code and committed locale tables execute under the Node and Rust hosts. Formatter objects, resolved options, bound functions, segmentation results, and their closures are snapshotable. This increment installs the API in the main document realm; worker-realm Intl is not yet supplied.

## Locale support

Locale negotiation supports English, American English and British English (en, en-US, en-GB); unmatched languages fall back to en-US, following Intl's default-locale fallback model. supportedLocalesOf reports only matching English locales. Region-specific resources not present in the tables fall back to base English, not a fabricated regional format. Gregorian calendar, UTC and Latin digits (latn) are the installed date/number facilities. Structurally valid unavailable calendar/numbering preferences fall back to the installed data; unsupported time zones explicitly throw NotSupportedError.

Intl.Locale and Intl.getCanonicalLocales provide structural language-tag validation, common aliases, Unicode extension keys and a compact set of likely subtags derived from ICU. These are not an exhaustive implementation of every IANA/Unicode locale alias or likely-subtag rule.

## Formatter subset

- Intl.NumberFormat: actual decimal-string/BigInt rounding (including ties/rounding increments, sign display, significant/fraction digit options), grouping, decimal/percent/currency, installed unit formats, scientific/engineering/compact notation, bound format, formatToParts, and resolvedOptions. Currency and unit affixes come from generated English ICU data, not translated guesses. Unsupported compound units throw. Decimal representations and output have explicit size limits.
- Intl.PluralRules: English cardinal/ordinal rules, based on rounded digit operands; actual English categories rather than always returning other.
- Intl.ListFormat: English conjunction/disjunction/unit and long/short/narrow patterns from locale data, formatToParts.
- Intl.DateTimeFormat: actual Gregorian UTC calendar, English styles, installed component-pattern combinations, date/time parts, real month/weekday/era names, hour cycles and fractional seconds. Unsupported component-pattern combinations or flexible day-period requests throw rather than returning inaccurate formatted dates. Date, Number and BigInt locale methods delegate to this subset.
- Intl.Segmenter: grapheme boundaries for combining marks, Hangul, emoji ZWJ sequences, regional indicators, controls and common prepend sequences; English-style Unicode word segmentation, iterable segments and containing(index) with UTF-16 indexes. This is a bounded segmenter, not a complete ICU dictionary/Indic-conjunct/sentence boundary engine; sentence segmentation explicitly throws.
- Other Intl classes (such as Collator, RelativeTimeFormat, DurationFormat, DisplayNames), worker-realm injection and formatter range APIs are not installed in this increment. No claim of full ECMA-402 parity or broad multilingual localization.

## Data and footprint

guest/generate-intl-data.mjs explicitly generates the committed assets/intl-data.js tables from the build-time Node ICU version recorded in its header. Runtime hosts do not depend on Node ICU, Rust ICU or system locale installations. The data is stored as packed per-category JSON strings in the base heap and parsed lazily when a formatter requests that category; parsed tables are then reused without retaining duplicate source strings. The temporary bootstrap data carrier is removed after setup. Changing the generated tables or implementation changes the existing guest snapshot fingerprint.

## Verification

The Node regression compares hundreds of formatted numeric results, common UTC date styles/parts, list styles, plural categories, locale canonicalization, and emoji/combining/word segmentation against Node ICU. It also restores a live bound currency-format closure, plural object, and segment search in a separate OS process. A Rust test verifies the same currency/date/locale behavior and formatter closure across native snapshot restoration.

Real Desmos startup uses these APIs from its deployed 5.5 MB calculator bundle. Moving past an Intl initialization error is progress, not a claim that the complete Desmos graphing/editor/runtime has passed cold restoration; additional actual application startup blockers are reported separately.


Document lang reflection, virtual visibility lifecycle and standards-based
MutationObserver option inference (attributeFilter/attributeOldValue and
characterDataOldValue) are included with this increment. The public Desmos
calculator progresses past the previous missing-Intl, focus, and observer
initialization failures. Its remaining boot path repeatedly requests native
layout during setup; complex graph interaction and cold resumption remain
unverified. The opt-in real-world trace reports native layout begin/end times
to distinguish layout cost from guest JavaScript failure.
