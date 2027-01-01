"""Generate a bounded HTML reflection subset from the official WebIDL.

Webref contains the published WHATWG HTML IDL (W3C Webref MIT
license). Pin exact extraction and checksum, and fail on unexpected syntax.
No browser code, runtime downloads, or unreviewed semantic members.
"""
import argparse
import hashlib
import json
import pathlib
import re
import subprocess

PIN = "97c84578ed5d97147e56ea64e23a07ae03a24532"
SHA256 = "5c2402ba567043cf86a239166491f8451e9c4a0b33415b022ec4dec1f2271e3d"
URL = f"https://raw.githubusercontent.com/w3c/webref/{PIN}/ed/idl/html.idl"
# Reviewed mapping of inert/simple native HTML element interface tags.
# Deliberately exclude interfaces with unimplemented operations, conditions,
# URL conversions, numerical reflection, window event-handler mixins, etc.
TAGS = {
    "HTMLHtmlElement": ["html"],
    "HTMLHeadElement": ["head"],
    "HTMLMetaElement": ["meta"],
    "HTMLHeadingElement": ["h1", "h2", "h3", "h4", "h5", "h6"],
    "HTMLParagraphElement": ["p"],
    "HTMLBRElement": ["br"],
    "HTMLHRElement": ["hr"],
    "HTMLDivElement": ["div"],
    "HTMLSpanElement": ["span"],
    "HTMLDataElement": ["data"],
    "HTMLTimeElement": ["time"],
    "HTMLPictureElement": ["picture"],
    "HTMLUListElement": ["ul"],
    "HTMLMenuElement": ["menu"],
    "HTMLDListElement": ["dl"],
    "HTMLDirectoryElement": ["dir"],
    "HTMLFontElement": ["font"],
}
START = "// BEGIN GENERATED WEBREF SIMPLE REFLECTION"
END = "// END GENERATED WEBREF SIMPLE REFLECTION"
ROOT = pathlib.Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--idl", type=pathlib.Path)
parser.add_argument("--check", action="store_true")
args = parser.parse_args()
raw = args.idl.read_bytes() if args.idl else subprocess.check_output(
    ["curl", "-q", "--proto", "=https", "--max-time", "30", "--max-filesize", "2097152", "-fsS", URL]
)
if hashlib.sha256(raw).hexdigest() != SHA256:
    raise SystemExit("Webref HTML IDL checksum mismatch")
idl = raw.decode()
rows = []
for name, tags in TAGS.items():
    bodies = re.findall(r"(?:partial )?interface " + name + r"(?: : HTMLElement)?\s*\{(.*?)\};", idl, re.S)
    if not bodies:
        raise SystemExit(f"Missing interface {name}")
    members = []
    for body in bodies:
        for line in body.splitlines():
            line = line.strip()
            if not line or line.startswith("//") or line == "[HTMLConstructor] constructor();":
                continue
            m = re.fullmatch(r'\[CEReactions, Reflect(?:="([a-z-]+)")?\] attribute (\[LegacyNullToEmptyString\] )?(DOMString|boolean) (\w+);', line)
            if not m:
                raise SystemExit(f"Unsupported member in {name}: {line}")
            alias, legacy, kind, prop = m.groups()
            members.append([prop, alias or prop.lower(), "boolean" if kind == "boolean" else "legacy-string" if legacy else "string"])
    rows.append([name, tags, members])
data = START + "\n// WHATWG HTML Standard via W3C Webref: " + PIN + "\n// See tools/generate-html-reflection.py and docs/upstream-webidl.md.\nconst __stasisSimpleHTMLReflection = [\n"
data += "".join("  " + json.dumps(row, separators=(",", ":")) + ",\n" for row in rows) + "];\n" + END
target = ROOT / "assets/guest.js"
before = target.read_text()
if START in before:
    a, b = before.index(START), before.index(END) + len(END)
    after = before[:a] + data + before[b:]
else:
    marker = "// ---- Custom elements ----"
    after = before.replace(marker, data + "\n\n" + marker, 1)
if args.check:
    if before != after:
        raise SystemExit("Generated Webref reflection table differs; regenerate")
else:
    target.write_text(after)
print(f"{len(rows)} interfaces, {sum(len(x[2]) for x in rows)} reflected members: verified pinned Webref IDL")
