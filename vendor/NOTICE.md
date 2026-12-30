# Vendored components

`apricus-dom`, `apricus-html`, and `apricus-css` are vendored from
https://github.com/hey-arofia/apricus-engine at commit
7e2d7f5ecb88397a9ed27370629344153a044737 (v0.4.0), licensed MPL-2.0.
See the LICENSE file in each vendored crate. Those files remain MPL-2.0;
they are not relicensed. Upstream test fixtures are not vendored.

Local patches to vendored files:
- Cargo.toml files made standalone (workspace fields inlined, same values).
- apricus-css: rayon made optional behind the `parallel` feature, off by
  default, with serial fallbacks in src/style.rs. No other source changes.
