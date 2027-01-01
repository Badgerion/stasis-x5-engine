"""Reuse exact public Mermaid Live module URLs observed by the real app.

This is a bounded test capture helper, not a runtime network capability.
Pass a trace produced by STASIS_REALWORLD_TRACE=1 probe.mjs mermaid freeze.
It fetches only observed same-origin static assets and their explicitly
declared static import children, not guessed module names or app changes.
"""
import argparse
import concurrent.futures
import hashlib
import os
import pathlib
import re
import subprocess
import tempfile
import urllib.parse

MAX_URLS=384
MAX_SOURCE=8*1024*1024
MAX_TOTAL=64*1024*1024
parser=argparse.ArgumentParser()
parser.add_argument('trace',type=pathlib.Path)
args=parser.parse_args()
directory=pathlib.Path('realworld-results/mermaid')
directory.mkdir(parents=True,exist_ok=True)
static=re.compile(r'(?:from\s*|import\s*)(["\'])(\.{1,2}/[A-Za-z0-9_./-]+\.js)\1')

def permitted(url):
    q=urllib.parse.urlsplit(url)
    return q.scheme=='https' and q.netloc=='mermaid.live' and q.path.startswith('/_app/immutable/') and not q.fragment and not q.query

def cache(url):
    return directory/hashlib.sha256(url.encode()).hexdigest()

def fetch(url):
    existing=cache(url)
    if existing.is_file():
        if existing.stat().st_size>MAX_SOURCE:return url,None
        return url,existing.read_bytes()
    try:
        p=subprocess.run(['curl','--proto','=https','--max-time','12','--max-filesize',str(MAX_SOURCE),'-fsS',url],capture_output=True,timeout=15)
    except (OSError,subprocess.TimeoutExpired):
        return url,None
    if p.returncode or not p.stdout or len(p.stdout)>MAX_SOURCE:return url,None
    return url,p.stdout

urls=list(dict.fromkeys(line.removeprefix('module ').strip() for line in args.trace.read_text().splitlines() if line.startswith('module ')))
pending=[url for url in urls if permitted(url)][:MAX_URLS]
queued=set(pending);seen=set();total=0
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    while pending and len(seen)<MAX_URLS and total<MAX_TOTAL:
        batch=pending[:min(4,MAX_URLS-len(seen))]
        del pending[:len(batch)]
        seen.update(batch)
        for url,body in pool.map(fetch,batch):
            if not body or total+len(body)>MAX_TOTAL:
                print('unavailable or capture budget',url,flush=True);continue
            total+=len(body)
            target=cache(url)
            if not target.is_file():
                fd,temp_name=tempfile.mkstemp(prefix='mermaid-capture-',dir=directory)
                os.close(fd)
                tmp=pathlib.Path(temp_name)
                try:
                    tmp.write_bytes(body)
                    tmp.replace(target)
                finally:
                    tmp.unlink(missing_ok=True)
            print('captured',len(body),url,flush=True)
            source=body.decode('utf-8','replace')
            for _,ref in static.findall(source):
                child=urllib.parse.urljoin(url,ref)
                if permitted(child) and child not in queued and len(queued)<MAX_URLS:
                    queued.add(child);pending.append(child)
print('sources processed',len(seen),'source bytes',total,flush=True)
