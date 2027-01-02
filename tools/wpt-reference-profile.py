#!/usr/bin/env python3
"""Build a pinned reference profile from genuine upstream wptreport JSON files.

This is not a Stasis test runner or a conformance score. It defines the shared
reference-passing named assertions using exact test URL, subsuite and name, and
retains raw case and assertion status denominators. Reports from different
WPT revisions are rejected, not normalized or silently combined.
"""
import argparse
import collections
import gzip
import hashlib
import json
import os
import sqlite3
import tempfile
from pathlib import Path

PASS_CASE = ("OK", "PASS")
MAX_REPORT = 768 * 1024 * 1024

def load_report(path, limit=MAX_REPORT):
    path = Path(path)
    with path.open("rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    with path.open("rb") as f:
        magic = f.read(2)
    opener = gzip.open if magic == b"\x1f\x8b" else open
    with opener(path, "rb") as f:
        payload = f.read(limit + 1)
    if len(payload) > limit:
        raise ValueError("uncompressed report exceeds configured limit")
    report = json.loads(payload)
    if not isinstance(report, dict) or not isinstance(report.get("results"), list):
        raise ValueError("expected official wptreport object and results list")
    return report, digest

SCHEMA = """
CREATE TABLE cases (
 product TEXT NOT NULL, test TEXT NOT NULL, suite TEXT NOT NULL,
 status TEXT NOT NULL,
 PRIMARY KEY(product, test, suite)
) WITHOUT ROWID;
CREATE TABLE assertions (
 product TEXT NOT NULL, test TEXT NOT NULL, suite TEXT NOT NULL,
 name TEXT NOT NULL, status TEXT NOT NULL,
 PRIMARY KEY(product, test, suite, name)
) WITHOUT ROWID;
"""
# A repeated result is not evidence of additional tests. Conflicting duplicate
# statuses become AMBIGUOUS; a later success cannot hide the conflict.
CASE_INSERT = """
INSERT INTO cases VALUES(?,?,?,?)
ON CONFLICT(product, test, suite) DO UPDATE SET status =
 CASE WHEN cases.status=excluded.status THEN cases.status ELSE 'AMBIGUOUS' END
"""
ASSERT_INSERT = """
INSERT INTO assertions VALUES(?,?,?,?,?)
ON CONFLICT(product, test, suite, name) DO UPDATE SET status =
 CASE WHEN assertions.status=excluded.status THEN assertions.status ELSE 'AMBIGUOUS' END
"""

def validate_string(value, label, allow_empty=False):
    if not isinstance(value, str) or (not value and not allow_empty):
        raise ValueError(f"invalid {label}")
    return value

def consume(db, path, product, revision, limit=MAX_REPORT):
    report, digest = load_report(path, limit)
    info = report.get("run_info") or {}
    if info.get("revision") != revision:
        raise ValueError(f"{product}: revision mismatch: {info.get('revision')!r}")
    if info.get("product") != product:
        raise ValueError(f"{product}: product mismatch: {info.get('product')!r}")
    version = validate_string(info.get("browser_version"), "browser_version")
    os_name = validate_string(info.get("os"), "os")
    raw_cases = collections.Counter()
    raw_assertions = collections.Counter()
    for row in report["results"]:
        test = validate_string(row.get("test"), "test URL")
        if not test.startswith("/"):
            raise ValueError("test must have an absolute WPT URL path")
        suite = validate_string(row.get("subsuite", ""), "subsuite", True)
        status = validate_string(row.get("status"), "case status")
        raw_cases[status] += 1
        db.execute(CASE_INSERT, (product, test, suite, status))
        subtests = row.get("subtests", [])
        if not isinstance(subtests, list):
            raise ValueError("subtests must be a list")
        batch = []
        for sub in subtests:
            name = validate_string(sub.get("name"), "subtest name", True)
            st = validate_string(sub.get("status"), "subtest status")
            raw_assertions[st] += 1
            batch.append((product, test, suite, name, st))
        db.executemany(ASSERT_INSERT, batch)
    db.commit()
    def counts(table):
        return dict(db.execute(f"SELECT status, count(*) FROM {table} WHERE product=? GROUP BY status", (product,)))
    cases = counts("cases")
    assertions = counts("assertions")
    return {
        "product": product, "revision": revision, "browser_version": version,
        "browser_channel": info.get("browser_channel"), "os": os_name,
        "os_version": info.get("os_version"), "time_start": report.get("time_start"),
        "time_end": report.get("time_end"), "report_sha256": digest,
        "case_rows": dict(raw_cases), "assertion_rows": dict(raw_assertions),
        "unique_cases": cases, "unique_named_assertions": assertions,
        "duplicate_case_rows": sum(raw_cases.values()) - sum(cases.values()),
        "duplicate_assertion_rows": sum(raw_assertions.values()) - sum(assertions.values()),
    }

def shared_profile(db, products):
    required = {"chrome", "firefox"}
    if not required.issubset(products):
        return {"status": "missing_reference", "missing": sorted(required - set(products))}
    # Shared named assertions require both test harnesses completed successfully
    # AND both independently named assertions passed. Expected FAIL is not PASS.
    cases = db.execute("""
      SELECT count(*) FROM cases c
      JOIN cases f USING(test, suite)
      WHERE c.product='chrome' AND f.product='firefox'
    """).fetchone()[0]
    shared_completed_cases = db.execute("""
      SELECT count(*) FROM cases c JOIN cases f USING(test,suite)
      WHERE c.product='chrome' AND f.product='firefox'
        AND c.status IN ('OK','PASS') AND f.status IN ('OK','PASS')
    """).fetchone()[0]
    overlap = db.execute("""
      SELECT count(*) FROM assertions c JOIN assertions f USING(test,suite,name)
      WHERE c.product='chrome' AND f.product='firefox'
    """).fetchone()[0]
    shared = db.execute("""
      SELECT count(*) FROM assertions c JOIN assertions f USING(test,suite,name)
      JOIN cases cc ON cc.product=c.product AND cc.test=c.test AND cc.suite=c.suite
      JOIN cases fc ON fc.product=f.product AND fc.test=f.test AND fc.suite=f.suite
      WHERE c.product='chrome' AND f.product='firefox' AND c.status='PASS' AND f.status='PASS'
        AND cc.status IN ('OK','PASS') AND fc.status IN ('OK','PASS')
    """).fetchone()[0]
    # Distinguish whole-case PASS (e.g. reference tests) from harness OK, which
    # can contain failing named assertions. No inferred assertion for case-only.
    shared_whole_case_pass = db.execute("""
      SELECT count(*) FROM cases c JOIN cases f USING(test,suite)
      WHERE c.product='chrome' AND f.product='firefox'
        AND c.status='PASS' AND f.status='PASS'
    """).fetchone()[0]
    totals = {}
    for p in sorted(required):
        ct = db.execute("SELECT count(*) FROM cases WHERE product=?", (p,)).fetchone()[0]
        at = db.execute("SELECT count(*) FROM assertions WHERE product=?", (p,)).fetchone()[0]
        totals[p] = {"only_cases": ct - cases, "only_named_assertions": at - overlap}
    return {"status": "reference_intersection_available", "common_case_ids": cases,
            "common_cases_harness_ok_or_pass": shared_completed_cases,
            "common_whole_case_pass": shared_whole_case_pass,
            "common_named_assertion_ids": overlap,
            "shared_reference_passing_named_assertions": shared,
            "per_product_nonoverlap": totals}


def compare_stasis(db, revision, inventory_path, ledger_path):
    """Crosswalk by exact default-subsuite WPT URL and named assertion.
    Unmatched reference assertions are reported, never removed invisibly.
    """
    with open(inventory_path, encoding="utf-8") as f:
        inv = json.load(f)
    with open(ledger_path, encoding="utf-8") as f:
        ledger = json.load(f)
    if inv.get("upstream") != revision or ledger.get("upstream") != revision:
        raise ValueError("Stasis inventory/ledger revision mismatch")
    manifest_hash = validate_string(inv.get("manifestSha256"), "manifestSha256")
    if ledger.get("manifestSha256") != manifest_hash:
        raise ValueError("Stasis ledger manifest mismatch")
    cases = inv.get("cases")
    results = ledger.get("results")
    if not isinstance(cases, list) or not isinstance(results, list):
        raise ValueError("invalid Stasis inventory or ledger")
    if ledger.get("counts", {}).get("total") != len(cases):
        raise ValueError("Stasis ledger total does not match inventory")
    db.executescript("""
      CREATE TABLE manifest_cases (id TEXT PRIMARY KEY, test TEXT NOT NULL, type TEXT NOT NULL);
      CREATE TABLE stasis_cases (id TEXT PRIMARY KEY, status TEXT NOT NULL, complete INTEGER NOT NULL);
      CREATE TABLE stasis_assertions (
        id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
        PRIMARY KEY(id,name)
      ) WITHOUT ROWID;
    """)
    ids = set()
    for c in cases:
        ident = validate_string(c.get("id"), "manifest id")
        url = validate_string(c.get("url"), "manifest URL")
        kind = validate_string(c.get("type"), "manifest type")
        if ident in ids:
            raise ValueError("duplicate manifest id")
        ids.add(ident)
        db.execute("INSERT INTO manifest_cases VALUES(?,?,?)", (ident, "/" + url.lstrip("/"), kind))
    counts = collections.Counter()
    seen = set()
    for r in results:
        ident = r.get("id")
        state = r.get("status")
        if ident not in ids or ident in seen:
            raise ValueError("unknown or duplicate Stasis result id")
        if state not in {"pass", "fail", "timeout", "unsupported", "error"}:
            raise ValueError("unknown Stasis case status")
        counts[state] += 1
        seen.add(ident)
        report = r.get("report") or {}
        complete = state in ("pass", "fail") and report.get("status") == 0
        db.execute("INSERT INTO stasis_cases VALUES(?,?,?)", (ident, state, int(complete)))
        for t in report.get("tests", []):
            n = validate_string(t.get("name"), "Stasis subtest name", True)
            k = str(t.get("status"))
            db.execute("""
              INSERT INTO stasis_assertions VALUES(?,?,?)
              ON CONFLICT(id,name) DO UPDATE SET status =
              CASE WHEN stasis_assertions.status=excluded.status
                   THEN stasis_assertions.status ELSE 'AMBIGUOUS' END
            """, (ident, n, k))
    counts["unrun"] = len(cases) - len(results)
    if any(ledger["counts"].get(k, 0) != counts[k] for k in ("pass","fail","timeout","unsupported","error","unrun")):
        raise ValueError("Stasis ledger outcome totals do not reconcile")
    db.executescript("""
      CREATE TABLE unique_manifest AS
        SELECT test, min(id) AS id, min(type) AS type
        FROM manifest_cases GROUP BY test HAVING count(*)=1;
      CREATE UNIQUE INDEX unique_manifest_url ON unique_manifest(test);
      CREATE TABLE paired AS
        SELECT c.test, c.suite, c.name
        FROM assertions c JOIN assertions f USING(test,suite,name)
        JOIN cases cc ON cc.product=c.product AND cc.test=c.test AND cc.suite=c.suite
        JOIN cases fc ON fc.product=f.product AND fc.test=f.test AND fc.suite=f.suite
        WHERE c.product='chrome' AND f.product='firefox' AND c.status='PASS' AND f.status='PASS'
          AND cc.status IN ('OK','PASS') AND fc.status IN ('OK','PASS');
    """)
    # Do not merge differently named suites or ambiguous manifest URL variants.
    # All unaligned candidates remain in the reference-wide raw denominator.
    outcomes = dict(db.execute("""
      SELECT CASE
        WHEN p.suite != '' THEN 'nondefault_reference_subsuite'
        WHEN m.id IS NULL OR m.type != 'testharness' THEN 'unmatched_or_ambiguous_manifest'
        WHEN s.id IS NULL THEN 'unrun'
        WHEN s.status='unsupported' THEN 'unsupported'
        WHEN s.status='error' THEN 'error'
        WHEN s.status='timeout' THEN 'timeout'
        WHEN s.complete != 1 THEN 'harness_incomplete'
        WHEN a.status IS NULL THEN 'missing_assertion'
        WHEN a.status='0' THEN 'pass'
        WHEN a.status='1' THEN 'fail'
        WHEN a.status='2' THEN 'assertion_timeout'
        WHEN a.status='3' THEN 'assertion_notrun'
        WHEN a.status='4' THEN 'assertion_precondition_failed'
        ELSE 'ambiguous_or_unknown_assertion'
      END AS outcome, count(*)
      FROM paired p
      LEFT JOIN unique_manifest m ON p.test=m.test
      LEFT JOIN stasis_cases s ON s.id=m.id
      LEFT JOIN stasis_assertions a ON a.id=m.id AND p.name=a.name
      GROUP BY outcome
    """))
    total = sum(outcomes.values())
    aligned = total - outcomes.get("nondefault_reference_subsuite",0) - outcomes.get("unmatched_or_ambiguous_manifest",0)
    passed = outcomes.get("pass",0)
    return {
        "status": "diagnostic_lower_bound_not_release_score",
        "manifestSha256": manifest_hash, "manifest_case_total": len(cases),
        "stasis_profile": ledger.get("profile"),
        "stasis_runtime_fingerprint": ledger.get("runtimeFingerprint"),
        "stasis_runner_fingerprint": ledger.get("runnerFingerprint"),
        "stasis_case_counts": dict(counts), "reference_shared_named_total": total,
        "aligned_default_unique_testharness_named_total": aligned,
        "named_outcomes": outcomes,
        "raw_reference_verified_lower_bound": passed / total if total else None,
        "aligned_reference_verified_lower_bound": passed / aligned if aligned else None,
        "scope_note": "Unrun and all failed outcomes stay in the denominator. Nondefault subsuites and unmatched/ambiguous URL variants are explicitly separated and retained in the raw bound. Whole-case and non-testharness conformance are separate."
    }

def profile(revision, reports, *, limit=MAX_REPORT, inventory_path=None, ledger_path=None):
    if len(revision) != 40 or any(c not in "0123456789abcdef" for c in revision):
        raise ValueError("require exact lowercase 40-hex WPT revision")
    if not reports or len({p for p, _ in reports}) != len(reports):
        raise ValueError("one report per distinct product")
    if any(p not in {"chrome", "firefox"} for p, _ in reports):
        raise ValueError("reference products must be chrome and/or firefox")
    if (inventory_path is None) != (ledger_path is None):
        raise ValueError("provide both Stasis inventory and ledger")
    if inventory_path is not None and {p for p,_ in reports} != {"chrome","firefox"}:
        raise ValueError("paired same-revision references required for Stasis comparison")
    with tempfile.TemporaryDirectory(prefix="stasis-wpt-reference-") as d:
        with sqlite3.connect(Path(d) / "reference.sqlite") as db:
            db.executescript(SCHEMA)
            data = [consume(db, path, product, revision, limit) for product,path in reports]
            shared = shared_profile(db, [p for p,_ in reports])
            comparison = compare_stasis(db, revision, inventory_path, ledger_path) if inventory_path is not None else None
    return {"format": "stasis-wpt-reference-profile-v1", "revision": revision,
            "references": data, "shared_reference": shared, "stasis_comparison": comparison,
            "stasis_pass_rate": None,
            "scope_note": "Reference reports only. Compare with pinned manifest and Stasis ledger separately; absent tests and unrun assertions are not passes."}

def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--revision", required=True)
    p.add_argument("--report", action="append", required=True, metavar="PRODUCT=PATH")
    p.add_argument("--out", required=True, type=Path)
    p.add_argument("--inventory", type=Path, help="matching Stasis official inventory JSON")
    p.add_argument("--ledger", type=Path, help="matching Stasis result ledger JSON")
    p.add_argument("--max-report-mib", type=int, default=MAX_REPORT // 2**20)
    a = p.parse_args(argv)
    try:
        if not 1 <= a.max_report_mib <= 1024:
            raise ValueError("max-report-mib must be 1..1024")
        reports = [tuple(s.split("=", 1)) for s in a.report if "=" in s]
        if len(reports) != len(a.report):
            raise ValueError("report must be PRODUCT=PATH")
        result = profile(a.revision, reports, limit=a.max_report_mib * 2**20, inventory_path=a.inventory, ledger_path=a.ledger)
        a.out.parent.mkdir(parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(prefix=a.out.name + ".", dir=a.out.parent)
        try:
            with os.fdopen(fd, "w") as f:
                json.dump(result, f, indent=2, sort_keys=True)
                f.write("\n")
            os.replace(name, a.out)
        finally:
            if os.path.exists(name):
                os.unlink(name)
    except (ValueError, OSError, sqlite3.Error) as e:
        p.error(str(e))

if __name__ == "__main__":
    main()
