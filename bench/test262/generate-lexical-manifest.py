"""Separate official Test262 compiler binding/name-index optimization guards."""
import hashlib,json,pathlib,re,subprocess,sys
import yaml
pin='3bdf15a6e251c469fea90cc613486b84272785a7'
if len(sys.argv)!=2: raise SystemExit('Usage: python3 bench/test262/generate-lexical-manifest.py /path/to/test262')
root=pathlib.Path(sys.argv[1]).resolve()
if subprocess.check_output(['git','-C',str(root),'rev-parse','HEAD'],text=True).strip()!=pin: raise SystemExit('Wrong upstream checkout')
language=root/'test/language'
selections={
 'global declarations': ('global-code',[
  'decl-func-dup.js','decl-func.js','decl-lex.js','decl-lex-configurable-global.js',
  'decl-lex-restricted-global.js','decl-var.js','script-decl-lex-lex.js',
  'script-decl-lex-var.js','script-decl-lex-var-declared-via-eval.js',
  'script-decl-var-collision.js','script-decl-var.js','script-decl-func-dups.js']),
 'direct eval bindings': ('eval-code/direct',[
  'lex-env-distinct-let.js','lex-env-distinct-const.js','lex-env-distinct-cls.js',
  'lex-env-no-init-let.js','lex-env-heritage.js','strict-caller-global.js',
  'var-env-global-lex-non-strict.js','var-env-global-lex-strict-source.js',
  'var-env-lower-lex-non-strict.js','var-env-lower-lex-strict-caller.js',
  'var-env-var-init-global-exstng.js','var-env-var-init-global-new.js',
  'var-env-var-init-local-exstng.js','var-env-var-init-local-new.js',
  'var-env-func-init-global-update-configurable.js','var-env-func-init-multi.js']),
 'module binding aliases': ('module-code',[
  'eval-gtbndng-indirect-update-as.js','eval-gtbndng-indirect-update-dflt.js',
  'eval-gtbndng-local-bndng-let.js','eval-gtbndng-local-bndng-const.js',
  'instn-iee-bndng-let.js','instn-iee-bndng-var.js','instn-iee-iee-cycle.js',
  'instn-iee-star-cycle.js','instn-iee-err-circular-as.js','instn-iee-err-not-found-as.js']),
}
rows=[]
for group,(folder,names) in selections.items():
 for name in names:
  p=language/folder/name;raw=p.read_bytes();src=raw.decode('utf8')
  data=yaml.safe_load(re.search(r'/\*---(.*?)---\*/',src,flags=re.S)[1])
  r={'path':p.relative_to(root).as_posix(),'group':group,'sha256':hashlib.sha256(raw).hexdigest(),'flags':data.get('flags',[]),'features':data.get('features',[]),'includes':data.get('includes',[])}
  if 'negative' in data:r['negative']=data['negative']
  # This exact upstream fixture re-exports a sibling named test rather
  # than a _FIXTURE file. Pin only that actual dependency, not arbitrary
  # named test files.
  if name=='instn-iee-err-circular-as.js':
   sibling=language/'module-code/instn-iee-err-circular.js'
   r['fixtures']={sibling.relative_to(root).as_posix():hashlib.sha256(sibling.read_bytes()).hexdigest()}
  # evalScript is supported for this addendum by a native global script hook.
  if re.search(r'\$262\.(?:createRealm|agent|gc|IsHTMLDDA)',src):r['skip']='unsupported Test262 host API'
  rows.append(r)
rows.sort(key=lambda x:x['path'])
manifest={'upstreamCommit':pin,'selection':'lexical-v1','license':'BSD-3-Clause (Ecma International Test262 LICENSE)','tests':rows}
pathlib.Path(__file__).with_name('lexical-manifest.json').write_text('{\n'+',\n'.join(f'  {json.dumps(k)}: {json.dumps(v)}' for k,v in manifest.items() if k!='tests')+',\n  "tests": [\n'+',\n'.join('    '+json.dumps(x,separators=(',',':')) for x in rows)+'\n  ]\n}\n')
print(len(rows),'tests; flags',sorted({i for r in rows for i in r['flags']}),'skips',[r for r in rows if 'skip' in r])
