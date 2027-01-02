#!/usr/bin/env python3
"""Roll up genuine upstream feature metadata without shrinking the inventory.
Feature memberships overlap, and unmapped/ambiguous cases stay explicit.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
STATES = ("pass","fail","timeout","unsupported","error","unrun")

def read(path):
    data=Path(path).read_bytes()
    return json.loads(data),hashlib.sha256(data).hexdigest()

def tally(ids, states):
    counter=collections.Counter(states.get(i,"unrun") for i in ids)
    return {"total": len(ids), **{x:counter[x] for x in STATES}}

def validate_ledger(ledger, ids):
    states={}
    for row in ledger.get("results",[]):
        i=row["id"]; state=row["status"]
        if i in states or i not in ids or state not in STATES[:-1]:
            raise ValueError("duplicate, unknown or invalid result")
        states[i]=state
    if ledger.get("counts")!=tally(ids,states):
        raise ValueError("ledger totals do not reconcile with complete inventory")
    return states

def wpt_rollup(inv, features, ledger=None):
    if features.get("version")!=1 or not isinstance(features.get("data"),dict):
        raise ValueError("expected official WEB_FEATURES_MANIFEST v1")
    ids=set(); urls=collections.defaultdict(list)
    for c in inv["cases"]:
        i=c["id"]
        if i in ids: raise ValueError("duplicate case")
        ids.add(i); urls["/"+c["url"].lstrip("/")].append(i)
    states={}
    if ledger is not None:
        for k in ("upstream","manifestSha256"):
            if ledger.get(k)!=inv.get(k):raise ValueError("ledger/inventory identity mismatch")
        states=validate_ledger(ledger,ids)
    features_out={}; mapped=set(); unknown=set(); ambiguous=set()
    for name, members in sorted(features["data"].items()):
        selected=set()
        for url in set(members):
            if not url.startswith("/"):raise ValueError("invalid official feature URL")
            cases=urls.get(url,[])
            if not cases: unknown.add(url)
            elif len(cases)!=1: ambiguous.add(url)
            else:selected.add(cases[0])
        mapped.update(selected)
        features_out[name]=tally(selected,states)
    return {"upstream":inv["upstream"],"manifestSha256":inv["manifestSha256"],
            "case_totals":tally(ids,states),"mapped_unique":tally(mapped,states),
            "unmapped":tally(ids-mapped,states),"feature_count":len(features_out),
            "unknown_feature_urls":len(unknown),"ambiguous_feature_urls":len(ambiguous),
            "features":features_out,"note":"Exact URL matches only; overlapping feature memberships are not additive."}

def test262_rollup(inv, ledger=None):
    ids=set();groups=collections.defaultdict(set);unlabeled=set()
    for t in inv["tests"]:
        for variant in t["variants"]:
            i=json.dumps([t["path"],variant],separators=(",",":"),ensure_ascii=False)
            if i in ids:raise ValueError("duplicate variant")
            ids.add(i)
            if not t["features"]:unlabeled.add(i)
            for name in t["features"]:groups[name].add(i)
    if len(ids)!=inv["knownVariants"]:raise ValueError("inventory variant mismatch")
    states={}
    if ledger is not None:
        if ledger.get("upstreamCommit")!=inv["upstreamCommit"]:raise ValueError("ledger/inventory revision mismatch")
        states=validate_ledger(ledger,ids)
    return {"upstreamCommit":inv["upstreamCommit"],"variant_totals":tally(ids,states),
            "labeled_unique":tally(ids-unlabeled,states),"unlabeled":tally(unlabeled,states),
            "feature_count":len(groups),"features":{name:tally(g,states) for name,g in sorted(groups.items())},
            "note":"Exact Test262 metadata labels and raw/strict/sloppy/module variant IDs; overlaps are not additive."}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("kind",choices=["wpt","test262"])
    p.add_argument("--inventory",required=True);p.add_argument("--features");p.add_argument("--ledger");p.add_argument("--lock");p.add_argument("--out",required=True)
    a=p.parse_args()
    inv,inv_hash=read(a.inventory)
    ledger,ledger_hash=read(a.ledger) if a.ledger else (None,None)
    if a.kind=="wpt":
        if not a.features:p.error("--features requires official WPT map")
        features,feature_hash=read(a.features)
        locks,_=read(a.lock or REPO/"bench/conformance/wpt-feature-locks.json")
        lock=locks.get(inv.get("upstream"))
        if not lock or lock.get("manifestSha256")!=inv.get("manifestSha256") or lock.get("inventorySha256")!=inv_hash or lock.get("featureManifestSha256")!=feature_hash:
            p.error("WPT inventory/official feature map does not match exact revision lock")
        out=wpt_rollup(inv,features,ledger);out["featureManifestSha256"]=feature_hash
    else:
        if a.features:p.error("Test262 labels come from inventory")
        lock,_=read(a.lock or REPO/"bench/test262/production-lock.json")
        if lock.get("upstreamCommit")!=inv.get("upstreamCommit") or lock.get("inventorySha256")!=inv_hash or lock.get("variants")!=inv.get("knownVariants"):
            p.error("Test262 inventory does not match exact revision lock")
        if ledger and ledger.get("inventorySha256")!=inv_hash:p.error("Test262 ledger/inventory hash mismatch")
        out=test262_rollup(inv,ledger)
    out["inventorySha256"]=inv_hash;out["ledgerSha256"]=ledger_hash
    if ledger:out.update({"profile":ledger.get("profile"),"runtimeFingerprint":ledger.get("runtimeFingerprint"),"runnerFingerprint":ledger.get("runnerFingerprint")})
    Path(a.out).write_text(json.dumps(out,sort_keys=True,separators=(",",":"))+"\n")
if __name__=="__main__":main()
