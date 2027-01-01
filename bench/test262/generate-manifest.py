"""Regenerate the finite selection manifest from the pinned upstream checkout.

Only needed when reviewing/updating the selection (Python 3 + PyYAML).
The runner itself has no dependencies beyond Node and the pinned corpus.
"""
import pathlib,hashlib,re,json,yaml,subprocess,sys
pin='3bdf15a6e251c469fea90cc613486b84272785a7'
if len(sys.argv)!=2: raise SystemExit("Usage: python3 bench/test262/generate-manifest.py /path/to/test262")
root=pathlib.Path(sys.argv[1]).resolve()
if subprocess.check_output(['git','-C',str(root),'rev-parse','HEAD'],text=True).strip()!=pin:
 raise SystemExit("Unexpected Test262 checkout revision")
test=root/'test'; group={}
def add(name,paths):
 for p in paths:
  assert p.is_file(),p
  group[p.relative_to(root).as_posix()]=name
ab=test/'built-ins/ArrayBuffer/prototype'
for name in ['resize','resizable','maxByteLength']:
 add('RAB', (ab/name).glob('*.js'))
for name in ['transfer','transferToFixedLength']:
 add('transfer',(ab/name).glob('*.js'))
ta=test/'built-ins/TypedArray/prototype'
for prop in ['length','byteLength','byteOffset']:
 add('RAB typed arrays', [p for p in (ta/prop).rglob('*.js') if 'resiz' in p.name])
setroot=test/'built-ins/Set/prototype'
add('Set methods',(setroot/'union').glob('*.js'))
for name in ['difference','intersection','symmetricDifference','isDisjointFrom','isSubsetOf','isSupersetOf']:
 paths=list((setroot/name).glob('*.js')); keep={name+'.js','allows-set-like-object.js','combines-sets.js','compares-sets.js','require-internal-slot.js','set-like-class-mutation.js','set-like-class-order.js','result-order.js','subclass-symbol-species.js'}
 add('Set methods',[p for p in paths if p.name in keep])
add('Promise.withResolvers',(test/'built-ins/Promise/withResolvers').glob('*.js'))
rg=test/'built-ins/RegExp/prototype/unicodeSets';add('RegExp Unicode sets',[rg/x for x in ['breaking-change-from-u-to-v-01.js','breaking-change-from-u-to-v-20.js','prop-desc.js','uv-flags.js','this-val-regexp.js','cross-realm.js']])
mods=test/'language/module-code';add('modules',[mods/x for x in ['eval-this.js','eval-gtbndng-indirect-update.js','eval-rqstd-once.js','eval-rqstd-abrupt.js','eval-export-dflt-expr-err-eval.js','early-dup-export-decl.js','instn-iee-err-not-found.js','instn-resolve-empty-import.js','parse-err-return.js','verify-dfs.js']]);add('top-level await',[mods/'top-level-await'/x for x in ['await-void-expr.js','await-expr-resolution.js','await-dynamic-import-resolution.js','module-import-resolution.js','await-awaits-thenable-not-callable.js','early-errors-await-not-simple-assignment-target.js','module-import-rejection.js','no-operand.js']]);add('import attributes',[mods/'import-attributes'/x for x in ['early-dup-attribute-key-export.js','early-dup-attribute-key-import-nobinding.js','import-attribute-empty.js','import-attribute-value-string-double.js']]);
# Select all actual files from named dirs above; no substitutions or result-driven pruning.
rows=[]
for name,g in sorted(group.items()):
 p=root/name; raw=p.read_bytes(); src=raw.decode('utf-8'); meta=yaml.safe_load(re.search(r'/\*---(.*?)---\*/',src,flags=re.S)[1]); row={'path':name,'group':g,'sha256':hashlib.sha256(raw).hexdigest(),'flags':meta.get('flags',[]),'features':meta.get('features',[]),'includes':meta.get('includes',[])}
 if meta.get('negative'):row['negative']=meta['negative']
 if any(x in row['features'] for x in ['immutable-arraybuffer']):row['skip']='immutable-arraybuffer is outside the ES2024 baseline milestone'
 elif any(x in row['flags'] for x in ['raw','CanBlockIsFalse','CanBlockIsTrue','non-deterministic','generated']):row['skip']='unsupported host/runner flag'
 elif re.search(r'\$262\.(?:createRealm|agent|gc|evalScript| IsHTMLDDA)',src):row['skip']='test requires unsupported Test262 host API'
 rows.append(row)
meta={'upstreamCommit':pin,'license':'BSD-3-Clause (Ecma International Test262 LICENSE)','tests':rows}
pathlib.Path(__file__).with_name('milestone-manifest.json').write_text(
 '{\n'+',\n'.join(f'  {json.dumps(k)}: {json.dumps(v)}' for k,v in meta.items() if k!='tests')+',\n  "tests": [\n'+',\n'.join('    '+json.dumps(x,separators=(',',':')) for x in rows)+'\n  ]\n}\n')
from collections import Counter
print(len(rows),Counter(x['group'] for x in rows),Counter(k for r in rows for k in r['features']),Counter(k for r in rows for k in r['flags']));print('skips',[(r['path'],r['skip']) for r in rows if 'skip' in r])
