"""Targeted official Test262 addendum for class field name restrictions.
Requires Python 3 + PyYAML only for manifest generation; runner uses Node.
"""
import hashlib, json, pathlib, re, subprocess, sys
import yaml
pin='3bdf15a6e251c469fea90cc613486b84272785a7'
if len(sys.argv)!=2: raise SystemExit('Usage: python3 bench/test262/generate-class-fields-manifest.py /path/to/test262')
root=pathlib.Path(sys.argv[1]).resolve()
if subprocess.check_output(['git','-C',str(root),'rev-parse','HEAD'],text=True).strip()!=pin:
    raise SystemExit('Unexpected Test262 checkout')
paths=[]
for decl in ['statements','expressions']:
    parent=root/'test/language'/decl/'class/elements'
    names=[
        'fields-literal-name-propname-constructor.js',
        'fields-string-name-propname-constructor.js',
        'fields-literal-name-static-propname-constructor.js',
        'fields-string-name-static-propname-constructor.js',
        'fields-literal-name-static-propname-prototype.js',
        'fields-string-name-static-propname-prototype.js',
        'fields-computed-name-static-propname-prototype.js',
        'syntax/early-errors/grammar-privatename-constructor.js',
        'syntax/early-errors/grammar-static-privatename-constructor.js',
        'syntax/valid/grammar-static-private-meth-prototype.js',
    ]
    paths.extend(parent/name for name in names)
# Additional actual computed field controls (declaration files upstream).
parent=root/'test/language/statements/class/elements'
paths.extend(parent/name for name in [
    'fields-computed-name-propname-constructor.js',
    'fields-computed-name-static-computed-var-propname-constructor.js',
    'fields-computed-name-static-computed-var-propname-prototype.js',
    'fields-hash-constructor-is-a-valid-name.js',
])
rows=[]
for p in sorted(paths):
    raw=p.read_bytes()
    meta=yaml.safe_load(re.search(r'/\*---(.*?)---\*/',raw.decode('utf8'),flags=re.S)[1])
    row={'path':p.relative_to(root).as_posix(),'group':'class field names','sha256':hashlib.sha256(raw).hexdigest(),'flags':meta.get('flags',[]),'features':meta.get('features',[]),'includes':meta.get('includes',[])}
    if 'negative' in meta: row['negative']=meta['negative']
    rows.append(row)
manifest={'upstreamCommit':pin,'selection':'class-fields-v1','license':'BSD-3-Clause (Ecma International Test262 LICENSE)','tests':rows}
pathlib.Path(__file__).with_name('class-fields-manifest.json').write_text(
    '{\n'+',\n'.join(f'  {json.dumps(k)}: {json.dumps(v)}' for k,v in manifest.items() if k!='tests')+',\n  "tests": [\n'+',\n'.join('    '+json.dumps(x,separators=(',',':')) for x in rows)+'\n  ]\n}\n')
print(len(rows),'official tests')
