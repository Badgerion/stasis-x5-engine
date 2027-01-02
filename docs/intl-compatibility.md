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

## ICU4X Collator increment

See [Intl.Collator](intl-collator.md) for the separately verified in-guest collation provider, including shared worker realm support. Existing formatter inventories are unchanged.

## Mixed date/time timestamp skeletons

The existing pinned Node ICU 78.3 build-time generator now enumerates complete year/month/day plus hour/minute skeletons over all supported numeric and month name widths, optional seconds and each supported hour cycle. The generated data is actual ICU pattern tokens and resolved options (not concatenated independent date/time strings or application-specific formatter output). The two supported date locales each expand from 1,083 to 2,247 exact keys, deduplicated into 748 en-US and 772 en-GB patterns. Regeneration verified that every previous key's token sequence and resolved options stayed identical and all non-date data categories stayed identical. The source grows from 421 KiB to 666 KiB. To admit this single immutable engine-owned worker Intl source, the private one-time bootstrap limit is bounded at 1 MiB; there is no change to arbitrary worker, page, network, or module source admission.

UTC and its existing ETC/GMT aliases remain the only supported date time zones. Named non-UTC zones and unsupported component combinations continue to raise an explicit NotSupportedError. The formatter's existing snapshot-bound identity and locale/time-zone behavior are retained. This broadens a useful skeleton family rather than claiming full ECMA-402 date formatter support.

### Verified mixed timestamp and real application read-only startup

The exact isolated rebuilt artifact `0d55ddc33cdf0f59d3550cc510a90733bf3810ee`, guest SHA-256 a823c57e564ddaedae01b169195d754476f161918ad6cad1decbdd61c84043a2 and generated Intl data SHA-256 d8e4a028ceb22cefc0ab1214df2e9f7302a2266adf059d364c1e28bbb1022b2a, passed 9/9 Node focused/existing regressions. All 2,400 mixed skeleton configurations across two locales were compared to pinned ICU at two timestamps (4,800 exact sets of format, formatToParts and resolvedOptions); aliases UTC/Etc/UTC/Etc/GMT/GMT and hour12 choices were compared to ICU, unsupported named time zones remain explicitly rejected, and bound format functions survived cold restoration in both the main realm and actual independent worker. Freshly created workers after the restoration also passed the same mixed formatting assertion.

With the same isolated artifact, the original captured public Figma prototype's 49 classic/module scripts **all returned successfully (49/49)**. This is a real main-script execution gate: earlier script 43 failures at Collator, Console binding, and mixed DateTimeFormat are absent. Large script 35 evaluated in 23.120s and script 43 in 12.557s under concurrent workload. The actual guest increased from 335 to 480 DOM nodes, readyState complete, zero captured promise rejections, and 328,925,184 allocated guest bytes. There were **zero canvases**. The app's own error UI reports that necessary dictionaries could not be loaded, and original renderer Wasm is still denied. Three uncaptured module requests, four same-origin-read-mode GETs, and two WSS connections were denied; no remote requests or credentials were forwarded via the replay. Consequently this is successful captured script startup, **not** Figma rendering, editing, network/session parity, or renderer resumption.
