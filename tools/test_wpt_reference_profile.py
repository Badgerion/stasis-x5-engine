import gzip
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("reference", Path(__file__).with_name("wpt-reference-profile.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
REV = "a" * 40

def case(name, status, assertions=(), suite=""):
    return {"test": name, "status": status, "subsuite": suite,
            "subtests": [{"name": n, "status": s} for n, s in assertions]}

class TestProfile(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir = Path(self.temp.name)
    def report(self, product, rows, revision=REV, gz=False):
        path = self.dir / (product + (".json.gz" if gz else ".json"))
        with (gzip.open if gz else open)(path, "wt") as f:
            json.dump({"run_info": {"revision": revision, "product": product, "browser_version": "1", "os": "linux"}, "results": rows}, f)
        return path
    def test_pair_and_conflicting_duplicate(self):
        c = self.report("chrome", [
            case("/a", "OK", [("pass", "PASS"), ("different", "PASS"), ("duplicate", "FAIL")]),
            case("/a", "OK", [("duplicate", "PASS")]),
            case("/reftest", "PASS"), case("/chrome-only", "SKIP"),
            case("/failed-harness", "ERROR", [("x", "PASS")]),
            case("/a", "OK", [("only chrome suite", "PASS")], "variant"),
        ], gz=True)
        f = self.report("firefox", [
            case("/a", "OK", [("pass", "PASS"), ("different", "FAIL"), ("duplicate", "PASS")]),
            case("/reftest", "PASS"), case("/firefox-only", "TIMEOUT"),
            case("/failed-harness", "OK", [("x", "PASS")]),
        ])
        result = m.profile(REV, [("chrome", c), ("firefox", f)])
        self.assertIsNone(result["stasis_pass_rate"])
        shared = result["shared_reference"]
        self.assertEqual(shared["common_case_ids"], 3)
        self.assertEqual(shared["common_named_assertion_ids"], 4)
        self.assertEqual(shared["shared_reference_passing_named_assertions"], 1)
        self.assertEqual(shared["common_whole_case_pass"], 1)
        self.assertEqual(result["references"][0]["unique_named_assertions"]["AMBIGUOUS"], 1)
        self.assertEqual(result["references"][0]["duplicate_case_rows"], 1)
    def test_missing_reference_no_score(self):
        c = self.report("chrome", [case("/a","OK")])
        r = m.profile(REV, [("chrome", c)])
        self.assertEqual(r["shared_reference"], {"status":"missing_reference","missing":["firefox"]})
    def test_reject_revision_and_product_mismatch(self):
        f = self.report("firefox", [], "b"*40)
        with self.assertRaisesRegex(ValueError, "revision mismatch"):
            m.profile(REV, [("firefox", f)])
        with self.assertRaisesRegex(ValueError, "product mismatch"):
            m.profile("b"*40, [("chrome", f)])
    def test_stasis_crosswalk_keeps_unrun_and_unmatched(self):
        rows = [
            case("/a", "OK", [("pass", "PASS"), ("not mentioned", "PASS")]),
            case("/b", "OK", [("x", "PASS")]),
            case("/c", "OK", [("x", "PASS")]),
            case("/outside", "OK", [("x", "PASS")]),
            case("/a", "OK", [("variant", "PASS")], "different-suite"),
        ]
        c = self.report("chrome", rows)
        f = self.report("firefox", rows)
        inventory = self.dir / "inventory.json"
        ledger = self.dir / "ledger.json"
        inventory.write_text(json.dumps({"upstream": REV, "manifestSha256": "hash",
            "cases": [{"id": x, "url": x, "type": "testharness"} for x in ["a","b","c"]]}))
        ledger.write_text(json.dumps({"upstream": REV, "manifestSha256": "hash",
            "counts": {"total": 3, "pass": 1, "unsupported": 1, "unrun": 1},
            "results": [{"id": "a", "status": "pass",
                "report": {"status": 0, "tests": [{"name": "pass", "status": 0}]}},
                {"id": "c", "status": "unsupported"}]}))
        r = m.profile(REV, [("chrome",c),("firefox",f)], inventory_path=inventory, ledger_path=ledger)
        cmp = r["stasis_comparison"]
        self.assertEqual(cmp["reference_shared_named_total"], 6)
        self.assertEqual(cmp["aligned_default_unique_testharness_named_total"], 4)
        self.assertEqual(cmp["named_outcomes"], {"pass":1,"missing_assertion":1,"unrun":1,
            "unsupported":1,"unmatched_or_ambiguous_manifest":1,"nondefault_reference_subsuite":1})
        self.assertAlmostEqual(cmp["raw_reference_verified_lower_bound"], 1/6)
        self.assertAlmostEqual(cmp["aligned_reference_verified_lower_bound"], 1/4)
        self.assertIsNone(r["stasis_pass_rate"])
        with self.assertRaisesRegex(ValueError, "paired same-revision"):
            m.profile(REV,[("chrome",c)],inventory_path=inventory,ledger_path=ledger)
        d=json.loads(ledger.read_text());d["manifestSha256"]="wrong";ledger.write_text(json.dumps(d))
        with self.assertRaisesRegex(ValueError, "ledger manifest mismatch"):
            m.profile(REV,[("chrome",c),("firefox",f)],inventory_path=inventory,ledger_path=ledger)
    def test_bounded_report(self):
        f = self.report("chrome", [])
        with self.assertRaisesRegex(ValueError, "exceeds"):
            m.profile(REV, [("chrome", f)], limit=10)

if __name__ == "__main__":
    unittest.main()
