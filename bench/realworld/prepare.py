from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin,urlsplit
from concurrent.futures import ThreadPoolExecutor
import json,subprocess,hashlib,sys
root=Path(__file__).resolve().parents[2]/"realworld-results"
root.mkdir(exist_ok=True)
cases={
 'play2048':('https://play2048.co/','broad_play2048.html'),
 'sqljs':('https://sql.js.org/examples/GUI/','broad_sqljs.html'),
 'sqlite':('https://sqlite.org/fiddle/','broad_sqlite.html'),
 '2048':('https://gabrielecirulli.github.io/2048/','broad_2048.html'),
 'backbone':('https://todomvc.com/examples/backbone/','broad_backbone.html'),
 'backbone-dist':('https://todomvc.com/examples/backbone/dist/','broad_backbone_dist.html'),
 'lit':('https://todomvc.com/examples/lit/dist/','broad_lit.html'),
 'jquery':('https://jqueryui.com/resources/demos/datepicker/default.html','broad_jquery.html'),
 'codemirror':('https://codemirror.net/5/demo/complete.html','broad_codemirror.html'),
 'paint':('https://jspaint.app/','broad_paint.html'),
 'osm':('https://www.openstreetmap.org/','broad_osm.html'),
 'mermaid':('https://mermaid.live/','broad_mermaid.html'),
 'markdown':('https://dillinger.io/','broad_markdown.html'),
 'json':('https://jsoneditoronline.org/','broad_json.html'),
 'calc':('https://www.calculator.net/scientific-calculator.html','www_calculator_net_scientific_calculator_html.html'),
 'stopwatch':('https://www.timeanddate.com/stopwatch/','www_timeanddate_com_stopwatch_.html'),
 'react':('https://react.dev/learn/state-a-components-memory','react_dev_learn_state_a_components_memory.html'),
 'excalidraw':('https://excalidraw.com/','excalidraw_com_.html'),
 'desmos':('https://www.desmos.com/calculator','www_desmos_com_calculator.html'),
 'vue':('https://vuejs.org/examples/#todomvc','vuejs_org_examples__todomvc.html'),
 'todo':('https://todomvc.com/examples/react/dist/','todomvc_com_examples_react_dist_.html'),
 'todo-vue':('https://todomvc.com/examples/vue/dist/','todomvc_vue.html'),
 'todo-svelte':('https://todomvc.com/examples/svelte/dist/','todomvc_svelte.html'),
 'svelte':('https://svelte.dev/playground/hello-world','svelte_dev_playground_hello_world.html'),
 'hn':('https://hn.algolia.com/','hn_algolia.html'),
 'w3':('https://www.w3.org/WAI/ARIA/apg/patterns/tabs/examples/tabs-automatic/','w3_tabs.html'),
}
class Page(HTMLParser):
 def __init__(self): super().__init__(convert_charrefs=False);self.scripts=[];self.css=[];self.preloads=[];self.current=None;self.base=None
 def handle_starttag(self,tag,attrs):
  a=dict(attrs)
  if tag=='base' and a.get('href'):self.base=a['href']
  if tag=='script':
   self.current={'index':len(self.scripts),'attrs':a,'code':''}; self.scripts.append(self.current)
  if tag=='link' and a.get('href'):
   rel=a.get('rel','').lower().split()
   if 'stylesheet' in rel: self.css.append(a['href'])
   if 'modulepreload' in rel or ('preload' in rel and a.get('as') in ('script','style')): self.preloads.append(a['href'])
 def handle_data(self,d):
  if self.current is not None:self.current['code']+=d
 def handle_endtag(self,t):
  if t=='script':self.current=None
def download(u,folder):
 if urlsplit(u).scheme!='https':return None,'not HTTPS'
 f=folder/hashlib.sha256(u.encode()).hexdigest()
 if f.exists() and f.stat().st_size: return f.name,None
 tmp=f.with_suffix('.partial')
 p=subprocess.run(['curl','--proto','=https','--max-time','25','--max-filesize','8388608','-sS','-f',u,'-o',str(tmp)],capture_output=True,text=True)
 if p.returncode:
  tmp.unlink(missing_ok=True);return None,p.stderr.strip()[:180]
 tmp.replace(f)
 return f.name,None
def prepare(item):
 name,(url,html)=item
 if not (root/html).exists(): subprocess.run(['curl','--proto','=https','--max-time','30','--max-filesize','8388608','-fsS',url,'-o',str(root/html)],check=True)
 folder=root/name;folder.mkdir(exist_ok=True);p=Page();p.feed((root/html).read_text());base=urljoin(url,p.base or url);host=urlsplit(url).hostname;allowed={host}|({'d26tpo4cm8sb6k.cloudfront.net'} if name=='calc' else {'c.tadst.com'} if name=='stopwatch' else {'code.jquery.com'} if name=='jquery' else {'cdnjs.cloudflare.com'} if name=='sqljs' else set());entries=[];resources={};omitted=[]
 for s in p.scripts:
  a=s['attrs'];t=(a.get('type') or '').lower();src=urljoin(base,a['src']) if a.get('src') else None
  if t not in ('','text/javascript','application/javascript','module') or 'nomodule' in a:
   continue
  if src and (urlsplit(src).hostname not in allowed or urlsplit(src).scheme!='https'):
   omitted.append(src);continue
  entries.append({'index':s['index'],'kind':'module' if t=='module' else 'classic','src':src,'code':None if src else s['code'],'deferred':t=='module' or 'defer' in a})
 css={h:urljoin(base,h) for h in p.css if urlsplit(urljoin(base,h)).hostname in allowed}
 urls={e['src'] for e in entries if e['src']}|set(css.values())
 urls.update(u for u in (urljoin(base,h) for h in p.preloads[:120]) if urlsplit(u).hostname in allowed and urlsplit(u).scheme=='https')
 with ThreadPoolExecutor(max_workers=5) as ex:
  for u,(file,error) in zip(urls,ex.map(lambda u:download(u,folder),urls)):
   resources[u]={'file':file,'error':error,'bytes':(folder/file).stat().st_size if file else 0,'sha256':hashlib.sha256((folder/file).read_bytes()).hexdigest() if file else None}
 entries.sort(key=lambda e:e.pop('deferred'))
 for e in entries:
  if e['src']:
   info=resources[e['src']]
   if info['file']:e['code']=(folder/info['file']).read_text(errors='replace')
   else:e.update(kind='skipped',reason=info['error'])
 styles={}
 for orig,u in css.items():
  if resources[u]['file']:styles[orig]=(folder/resources[u]['file']).read_text(errors='replace')
 manifest={'name':name,'url':url,'html':str((root/html).resolve()),'entries':entries,'styles':styles,'resources':resources,'omittedCrossOrigin':omitted}
 (folder/'input.json').write_text(json.dumps(manifest))
 print(name,len(entries),'scripts',sum(r['bytes'] for r in resources.values()),'resource bytes',len(omitted),'cross-origin excluded',[(u,r['error']) for u,r in resources.items() if r['error']],flush=True)
selected=sys.argv[1:] or list(cases)
if any(k not in cases for k in selected): raise SystemExit("Unknown site")
with ThreadPoolExecutor(max_workers=4) as ex:list(ex.map(prepare,[(k,cases[k]) for k in selected]))
