import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("rollup",Path(__file__).with_name("conformance-feature-rollup.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class TestRollup(unittest.TestCase):
 def test_overlap_and_unmapped(self):
    inv={"upstream":"a","manifestSha256":"b","cases":[{"id":"1","url":"a"},{"id":"2","url":"b"},{"id":"3","url":"x"},{"id":"4","url":"x"}]}
    ft={"version":1,"data":{"A":["/a","/b","/x","/missing"],"B":["/a"]}}
    r=m.wpt_rollup(inv,ft)
    self.assertEqual(r["mapped_unique"]["total"],2);self.assertEqual(r["unmapped"]["total"],2)
    self.assertEqual(r["features"]["A"]["total"],2);self.assertEqual(r["features"]["B"]["total"],1)
    self.assertEqual(r["ambiguous_feature_urls"],1);self.assertEqual(r["unknown_feature_urls"],1)
 def test_test262_variants(self):
    inv={"upstreamCommit":"x","knownVariants":3,"tests":[{"path":"test/a.js","variants":["strict","sloppy"],"features":["F","G"]},{"path":"test/b.js","variants":["raw"],"features":[]}]}
    r=m.test262_rollup(inv)
    self.assertEqual(r["labeled_unique"]["total"],2);self.assertEqual(r["unlabeled"]["total"],1)
    self.assertEqual(r["features"]["F"]["total"],2)
 def test_ledger_identity_and_denominator(self):
    inv={"upstream":"a","manifestSha256":"b","cases":[{"id":"1","url":"a"}]}
    ft={"version":1,"data":{"A":["/a"]}}
    ledger={"upstream":"a","manifestSha256":"b","counts":{"total":1,"pass":1},"results":[{"id":"1","status":"pass"}]}
    with self.assertRaises(ValueError):m.wpt_rollup(inv,ft,ledger)
    ledger["counts"]=m.tally({"1"},{"1":"pass"})
    self.assertEqual(m.wpt_rollup(inv,ft,ledger)["features"]["A"]["pass"],1)
    ledger["upstream"]="wrong"
    with self.assertRaises(ValueError):m.wpt_rollup(inv,ft,ledger)
if __name__=="__main__":unittest.main()
