#!/usr/bin/env python3
"""Inventory every tracked Test262 source at the pinned revision (not a result)."""
import hashlib
import json
import pathlib
import re
import subprocess
import sys
from collections import Counter
import yaml

def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args])
root = pathlib.Path(sys.argv[1]).resolve()
out = pathlib.Path(sys.argv[2])
pinned = json.loads(pathlib.Path(__file__).with_name("milestone-manifest.json").read_text())["upstreamCommit"]
if git(root, "rev-parse", "HEAD").decode().strip() != pinned:
    raise RuntimeError("Wrong pinned Test262 revision")
if git(root, "status", "--porcelain", "--untracked-files=no", "--", "test", "harness"):
    raise RuntimeError("Modified Test262 checkout")
paths = [p.decode() for p in git(root,"ls-files","-z","test").split(b"\0") if p]
cases, fixtures, unknown, resources = [], [], [], []
for source in paths:
    if not source.endswith(".js"):
        resources.append(source)
        continue
    if source.endswith("_FIXTURE.js"):
        fixtures.append(source)
        continue
    path = root / source
    if not path.is_file() or path.is_symlink():
        raise RuntimeError("Missing or unsafe test path: " + source)
    data = path.read_bytes()
    match = re.search(rb"/\*---(.*?)---\*/", data, re.S)
    if not match:
        unknown.append(source)
        continue
    meta = yaml.safe_load(match.group(1))
    if not isinstance(meta, dict):
        raise ValueError("Invalid metadata: " + source)
    flags = meta.get("flags", [])
    if "raw" in flags: variants = ["raw"]
    elif "module" in flags: variants = ["module"]
    elif "onlyStrict" in flags: variants = ["strict"]
    elif "noStrict" in flags: variants = ["sloppy"]
    else: variants = ["sloppy", "strict"]
    cases.append({"path":source,"sha256":hashlib.sha256(data).hexdigest(),
        "flags":flags,"features":meta.get("features",[]),"includes":meta.get("includes",[]),
        "negative":meta.get("negative"),"variants":variants})
counts = Counter(v for c in cases for v in c["variants"])
summary = {
    "upstreamCommit":pinned,"trackedFiles":len(paths),"testSources":len(cases),
    "knownFixtures":len(fixtures),"nonJsResources":len(resources),
    "unclassifiedJs":len(unknown),"knownVariants":sum(counts.values()),
    "variantsByMode":dict(counts),"status":"inventory-only; all variants unrun"
}
report = {**summary,"tests":cases,"fixtures":fixtures,"resources":resources,"unclassified":unknown}
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(report, separators=(",",":"))+"\n")
print(json.dumps(summary,indent=2))
