"""Capture only Google's officially published public Docs API sample.
Do not use this harness with private/authenticated or user-editable docs.
Never follow sign-in redirects, send cookies, or contact non-static origins.
Captured third-party source remains in ignored local realworld-results.
"""
import hashlib
import json
import os
from html.parser import HTMLParser
from pathlib import Path
import subprocess
from urllib.parse import urljoin, urlsplit

PREVIEW = os.environ.get("STASIS_GDOCS_PREVIEW") == "1"
ROOT = Path(__file__).resolve().parents[2] / "realworld-results" / ("gdocs-preview" if PREVIEW else "gdocs")
URL = "https://docs.google.com/document/d/195j9eDD3ccgjQRttHhJPymLJUCOUjs-jmwTrekvdjFE/" + ("preview" if PREVIEW else "edit")
DYNAMIC = "https://docs.google.com/_/docs/_/js/k=docs.client_js_prod_integrated.en_CA.9zuXv2R47WU.es5.O/am=AAEAAIABwA/d=0/wt=0/rs=AGWKN8martEUC2wMnvNldxUVAVmiN9C59Q/m=kix_nestedsketchycore"
ROOT.mkdir(parents=True, exist_ok=True)
total = 0


def capture(url, name, limit):
    global total
    target = ROOT / name
    # -q disables user curl config; no redirects, credential flags, or cookie jar.
    result = subprocess.run(
        ["curl", "-q", "--proto", "=https", "--max-time", "30", "--max-filesize", str(limit),
         "-sS", "-w", "%{http_code}", "-o", str(target), url],
        check=True, capture_output=True, text=True,
    )
    if result.stdout != "200":
        target.unlink(missing_ok=True)
        raise RuntimeError(f"Public capture rejected: HTTP {result.stdout}")
    data = target.read_bytes()
    total += len(data)
    if len(data) > limit or total > 20 * 1024 * 1024:
        target.unlink(missing_ok=True)
        raise RuntimeError("Capture byte budget exceeded")
    return data


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.scripts = []
        self.styles = []
        self.active = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "script":
            if a.get("type", "").lower() not in ("", "text/javascript", "application/javascript"):
                raise RuntimeError("Unexpected script type in pinned public page")
            self.active = dict(index=len(self.scripts), kind="classic", src=urljoin(URL, a["src"]) if a.get("src") else None, code="")
            self.scripts.append(self.active)
        if tag == "link" and a.get("rel") == "stylesheet":
            self.styles.append((a["href"], urljoin(URL, a["href"])))

    def handle_data(self, data):
        if self.active is not None:
            self.active["code"] += data

    def handle_endtag(self, tag):
        if tag == "script":
            self.active = None


page = Page()
page.feed(capture(URL, "sample.html", 2 * 1024 * 1024).decode())
resources = {}
styles = {}
for u in [s["src"] for s in page.scripts if s["src"]] + [u for _, u in page.styles]:
    v = urlsplit(u)
    if v.scheme != "https" or v.username or v.password or v.query or v.fragment or v.port or not (
        (v.hostname == "docs.google.com" and v.path.startswith(("/_/docs/_/js/", "/static/document/client/css/")))
        or (v.hostname == "www.gstatic.com" and v.path.startswith("/og/_/ss/"))
    ):
        raise RuntimeError("Unexpected asset authority in pinned public page")
    key = hashlib.sha256(u.encode()).hexdigest()
    b = capture(u, key, 8 * 1024 * 1024)
    resources[u] = dict(file=key, bytes=len(b), sha256=hashlib.sha256(b).hexdigest())
for s in page.scripts:
    if s["src"]:
        s["code"] = (ROOT / resources[s["src"]]["file"]).read_text()
for rel, u in page.styles:
    styles[rel] = (ROOT / resources[u]["file"]).read_text()
# This exact additional static module was requested by the real captured app;
# do not infer or fetch arbitrary runtime URLs.
if any(s["src"] and s["src"].removesuffix("/m=kix_core") == DYNAMIC.removesuffix("/m=kix_nestedsketchycore") for s in page.scripts):
    b = capture(DYNAMIC, "nested-sketch.js", 2 * 1024 * 1024)
    if hashlib.sha256(b).hexdigest() != "05be6accaf8f31236e47154b644f660de8fc87800ff47a465221cbc6e55323f6":
        (ROOT / "nested-sketch.js").unlink()
        raise RuntimeError("Pinned dynamic module changed")
    app = capture(DYNAMIC.replace("/m=kix_nestedsketchycore", "/m=kix_app"), "kix-app.js", 8 * 1024 * 1024)
    if hashlib.sha256(app).hexdigest() != "a3a0cc59703ec767cb0662ae2b641fd2b432bbe2e7430a412f31d9a7c4f61619":
        (ROOT / "kix-app.js").unlink()
        raise RuntimeError("Pinned app module changed")
    docos = capture(DYNAMIC.replace("/m=kix_nestedsketchycore", "/m=kix_docos"), "kix-docos.js", 8 * 1024 * 1024)
    if hashlib.sha256(docos).hexdigest() != "00f821949b09653889a800916c1891ce93174780afcc7e019203375b9aeef8f1":
        (ROOT / "kix-docos.js").unlink()
        raise RuntimeError("Pinned Docs collaboration UI module changed")
    tertiary = capture(DYNAMIC.replace("/m=kix_nestedsketchycore", "/m=kix_pre_tertiary_deps"), "kix-pre-tertiary.js", 2 * 1024 * 1024)
    if hashlib.sha256(tertiary).hexdigest() != "4b18cc9de1f2ef5599b630255a56e36281fd100d607e1c61a698888e7130a272":
        (ROOT / "kix-pre-tertiary.js").unlink()
        raise RuntimeError("Pinned Docs tertiary dependencies changed")
else:
    (ROOT / "kix-pre-tertiary.js").unlink(missing_ok=True)
    (ROOT / "kix-docos.js").unlink(missing_ok=True)
    (ROOT / "nested-sketch.js").unlink(missing_ok=True)
    (ROOT / "kix-app.js").unlink(missing_ok=True)
(ROOT / "input.json").write_text(json.dumps(dict(name="gdocs", url=URL, html=str((ROOT / "sample.html").resolve()), entries=page.scripts, styles=styles, resources=resources, omittedCrossOrigin=[])))
print(f"Captured {len(page.scripts)} original classic scripts and {total} bytes")
