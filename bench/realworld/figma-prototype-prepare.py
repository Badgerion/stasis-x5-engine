"""Anonymous public original Figma prototype static assets only; no credentials, redirects or document writes."""
import hashlib,json,subprocess,gzip
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin,urlsplit
from concurrent.futures import ThreadPoolExecutor
D=Path(__file__).resolve().parents[2]/'realworld-results'/'figma-proto'
D.mkdir(parents=True,exist_ok=True)
URL='https://www.figma.com/proto/nrPSsILSYjesyc5UHjYYa4/Embed-Kit-2.0-examples?node-id=5-3'
MAX_ITEM=8*1024*1024; MAX_TOTAL=64*1024*1024
LARGE={'https://www.figma.com/webpack-artifacts/assets/74302-7e27e54270311be7.min.js':'a94f401272d7e0e7c9e981004fa88238888c82f65f5ed6a49ef00aeb9d5e6c12'}
sha=lambda b:hashlib.sha256(b).hexdigest()
def capture(u, dest, bound):
 if not dest.exists():
  tmp=dest.with_suffix('.partial')
  p=subprocess.run(['curl','-q','--proto','=https','--max-time','30','--max-filesize',str(bound),'-fsS','-w','%{http_code}',u,'-o',str(tmp)],capture_output=True,text=True)
  if p.returncode or p.stdout!='200':tmp.unlink(missing_ok=True);raise RuntimeError(f'Public capture refused HTTP {p.stdout} {p.stderr[:100]}')
  tmp.replace(dest)
 if dest.stat().st_size>bound:raise RuntimeError('wire cap')
 with dest.open('rb') as f:magic=f.read(2)
 with (gzip.open(dest,'rb') if magic==b'\x1f\x8b' else dest.open('rb')) as f:b=f.read(bound+1)
 if len(b)>bound:raise RuntimeError('decoded cap')
 return b
class Page(HTMLParser):
 def __init__(self):super().__init__(convert_charrefs=False);self.s=[];self.styles=[];self.cur=None
 def handle_starttag(self,t,a):
  a=dict(a)
  if t=='script':self.cur={'index':len(self.s),'attrs':a,'code':''};self.s.append(self.cur)
  if t=='link' and a.get('rel')=='stylesheet' and a.get('href'):self.styles.append(a['href'])
 def handle_data(self,x):
  if self.cur is not None:self.cur['code']+=x
 def handle_endtag(self,t):
  if t=='script':self.cur=None
b=capture(URL,D/'page.html',2*1024*1024);p=Page();p.feed(b.decode())
if not any(s['attrs'].get('data-entrypoint') == 'prototype_app' for s in p.s):raise RuntimeError('No actual prototype app entrypoint; review upstream response (no login/access bypass)')
entries=[];urls=[]
for s in p.s:
 a=s['attrs'];typ=a.get('type','').lower()
 if typ not in ('','text/javascript','application/javascript','module') or 'nomodule' in a:continue
 src=urljoin(URL,a['src']) if a.get('src') else None
 e={'index':s['index'],'kind':'module' if typ=='module' else 'classic','src':src,'code':s['code'] if not src else None,'deferred':('defer' in a or typ=='module')}
 entries.append(e)
 if src:urls.append(src)
styles=[urljoin(URL,u) for u in p.styles];urls=list(dict.fromkeys(urls+styles))
if len(urls)>64:raise RuntimeError('asset-count cap')
for u in urls:
 v=urlsplit(u)
 if v.scheme!='https' or v.hostname!='www.figma.com' or v.username or v.password or v.port or v.query or v.fragment or not v.path.startswith('/webpack-artifacts/assets/') or not v.path.endswith(('.js','.css')):raise RuntimeError('Unapproved asset origin or path')
# Sequential batches of four, each item and total capped. Don't retry denied assets.
assets={};total=0
for start in range(0,len(urls),4):
 with ThreadPoolExecutor(max_workers=4) as ex:
  batch=urls[start:start+4];payloads=list(ex.map(lambda u:capture(u,D/sha(u.encode()),32*1024*1024 if u in LARGE else MAX_ITEM),batch))
 for u,b in zip(batch,payloads):
  if u in LARGE and sha(b)!=LARGE[u]:raise RuntimeError('Pinned large static source changed; review')
  total+=len(b)
  if total>MAX_TOTAL:raise RuntimeError('aggregate capture cap')
  assets[u]={'file':sha(u.encode()),'bytes':len(b),'sha256':sha(b)}
  (D/(sha(u.encode())+'.decoded')).write_bytes(b)
 print('captured',len(assets),'assets',total,'decoded bytes',flush=True)
for e in entries:
 if e['src']:e['file']=assets[e['src']]['file']+'.decoded'
entries.sort(key=lambda e:e['deferred'])
(D/'manifest.json').write_text(json.dumps({'url':URL,'htmlSha':sha((D/'page.html').read_bytes()),'entries':entries,'styles':{u:assets[u]['file']+'.decoded' for u in styles},'assets':assets},indent=2))
print('Original prototype capture completed',len(entries),'script entries',total,'decoded bytes')
