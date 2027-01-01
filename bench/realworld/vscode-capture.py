"""Bounded anonymous public VS Code Web 1.151.1 capture for the heavy gate.
No credentials, redirects, account reads, or writes. Captured bytes are ignored by git.
"""
import gzip,hashlib,json,subprocess
from html.parser import HTMLParser
from pathlib import Path
D=Path(__file__).resolve().parents[2]/'realworld-results'/'vscode';D.mkdir(parents=True,exist_ok=True)
COMMIT='5333c1dd678257d8b3d71cbd683e0923ad2d3d0d';BASE='https://main.vscode-cdn.net/stable/'+COMMIT+'/out/vs/workbench/'
CAPTURES={
 'main.html':('https://vscode.dev/',1024*1024,1024*1024,'66c2b390f5ab48c495322268b0046ae743b97ab6af20deb249603f751f5fafed'),
 'workbench.js':(BASE+'workbench.web.main.internal.js',8*1024*1024,32*1024*1024,'397bb01437179c43f3bf930eb158c07cb38877afe9a42014a0a0ecccd19a0d4d'),
 'workbench.css':(BASE+'workbench.web.main.internal.css',4*1024*1024,4*1024*1024,'1adff738b69c9b309172c09af4c67006a816ea6e1c1ea84308d80f1f43f61bd4'),
 'keyboard.js':(BASE+'services/keybinding/browser/keyboardLayouts/layout.contribution.linux.js',2*1024*1024,2*1024*1024,'804fd42682ce91291869c9f99f1ced9a503ecc7dae6b507f898d2bad31e56f8f'),
 'tas-client.js':('https://main.vscode-cdn.net/stable/'+COMMIT+'/node_modules/tas-client/dist/tas-client.min.js',2*1024*1024,2*1024*1024,'ac0d34976a8a94bc86cb8c082e881eb587e5396b705e3e53fd462fa9cd99ca63'),
 'nls.js':('https://main.vscode-cdn.net/nlsmetadata/'+COMMIT+'/nls.messages.js',4*1024*1024,4*1024*1024,'7f11f9d63106a887b17f6b7d6022bf54bde9029a52d88d516b459569388da3b3'),
}
meta={}
for filename,(url,wire_limit,decode_limit,sha) in CAPTURES.items():
 f=D/filename;hdr=D/(filename+'.headers')
 if not f.exists():subprocess.run(['curl','--proto','=https','--max-time','40','--max-filesize',str(wire_limit),'-fsS','-D',str(hdr),url,'-o',str(f)],check=True)
 assert f.stat().st_size<=wire_limit
 with f.open('rb') as stream:compressed=stream.read(2)==b'\x1f\x8b'
 with (gzip.open(f,'rb') if compressed else f.open('rb')) as stream:data=stream.read(decode_limit+1)
 assert len(data)<=decode_limit
 digest=hashlib.sha256(data).hexdigest()
 if digest!=sha:raise SystemExit(f'{filename} public version differs from recorded exact capture: {digest}; do not silently replace historical evidence')
 if filename!='main.html':(D/(f.stem+'.decoded'+f.suffix)).write_bytes(data)
 meta[url]={'wireBytes':f.stat().st_size,'decodedBytes':len(data),'sha256':digest}
class Page(HTMLParser):
 def __init__(self):super().__init__(convert_charrefs=False);self.s=[];self.cur=None
 def handle_starttag(self,tag,attrs):
  if tag=='script':self.cur={'index':len(self.s),'attrs':dict(attrs),'code':''};self.s.append(self.cur)
 def handle_data(self,d):
  if self.cur is not None:self.cur['code']+=d
 def handle_endtag(self,t):
  if t=='script':self.cur=None
h=Page();h.feed((D/'main.html').read_text());entries=[]
for x in h.s:
 a=x['attrs'];src=a.get('src')
 if src=='':continue # browser's invalid empty external source; not a script body
 if src is not None:assert src==CAPTURES['nls.js'][0]
 entries.append({'index':x['index'],'kind':'module' if a.get('type')=='module' else 'classic','src':src,'code':(D/'nls.decoded.js').read_text() if src else x['code']})
(D/'entries.json').write_text(json.dumps(entries));(D/'captures.json').write_text(json.dumps(meta,indent=2));print(json.dumps(meta))
