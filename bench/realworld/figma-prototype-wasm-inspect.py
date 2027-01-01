"""Inspect actual public static Figma WASM artifact referenced by the original
prototype bootstrap. Never execute it or contact session/account endpoints.
Default is local-only. --capture performs a bounded HEAD and one anonymous
non-redirecting GET only if the pinned local artifact does not already exist.
Raw third-party bytes and headers stay in ignored realworld-results.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[2] / 'realworld-results' / 'figma-proto'
URL = 'https://static.figma.com/fullscreen/e3338e0f8200840f25d8a19296c2c008ddfb5127/prototype-lib/compiled_wasm.wasm'
WIRE_SHA = '2613adbd2144e2b99ec9ad4544672bfdc807da86a30413e623f1e23a58ba4642'
DECODED_SHA = '825d70ac2362a4942c6cb2dea7c4eda1bc0df2b46f2f01702f51b5fccfcc9e7d'
WIRE_LIMIT = 16 * 1024 * 1024
DECODED_LIMIT = 64 * 1024 * 1024


def sha(data):
    return hashlib.sha256(data).hexdigest()


def capture_once():
    # Require this exact literal static URL in the original captured HTML
    # and a real guest pass-through fetch attempt, not guessed endpoints.
    m = json.loads((ROOT / 'manifest.json').read_text())
    html = (ROOT / 'page.html').read_bytes()
    assert sha(html) == m['htmlSha'] and URL.encode() in html
    trace = json.loads((ROOT / 'ws-inline.json').read_text())
    assert trace['staticWasmAttempts'] == [URL]
    wire = ROOT / 'prototype-wasm.wire'
    if not wire.exists():
        head = subprocess.run(['curl','-q','--proto','=https','--max-time','20','--head','-sS','-w','\n%{http_code}\n',URL], capture_output=True,text=True,check=True)
        (ROOT / 'prototype-wasm.head').write_text(head.stdout)
        assert head.stdout.rstrip().endswith('\n200')
        assert re.search(r'^content-type:\s*application/wasm\s*$',head.stdout,re.M|re.I)
        lengths = re.findall(r'^content-length:\s*(\d+)\s*$',head.stdout,re.M|re.I)
        assert lengths and int(lengths[-1]) <= WIRE_LIMIT
        try:
            result = subprocess.run(['curl','-q','--proto','=https','--max-time','50','--max-filesize',str(WIRE_LIMIT),'-sS','-D',str(ROOT/'prototype-wasm.headers'),'-w','%{http_code}','-o',str(wire),URL],capture_output=True,text=True,check=True)
            assert result.stdout == '200' and wire.stat().st_size <= WIRE_LIMIT
        except Exception:
            wire.unlink(missing_ok=True)
            raise
    assert wire.stat().st_size == 8541395 and sha(wire.read_bytes()) == WIRE_SHA
    with gzip.open(wire,'rb') as f:
        data = f.read(DECODED_LIMIT+1)
    assert len(data) <= DECODED_LIMIT and sha(data) == DECODED_SHA
    (ROOT / 'prototype-wasm.decoded').write_bytes(data)


class Reader:
    def __init__(self, data):
        self.d = memoryview(data)
        self.i = 0

    def byte(self):
        if self.i >= len(self.d):
            raise ValueError('end of section')
        x = self.d[self.i]
        self.i += 1
        return x

    def u(self, bits=32):
        n = 0
        for shift in range(0, bits, 7):
            b = self.byte()
            n |= (b & 127) << shift
            if not b & 128:
                if n >= 1 << bits:
                    raise ValueError('unsigned overflow')
                return n
        raise ValueError('LEB overflow')

    def take(self, n):
        if n > len(self.d)-self.i:
            raise ValueError('section extent')
        x = self.d[self.i:self.i+n]
        self.i += n
        return x

    def name(self):
        n = self.u()
        assert n <= 1024 * 1024
        return bytes(self.take(n)).decode('utf8')

    def end(self):
        return self.i == len(self.d)

    def limits(self):
        flags = self.u()
        assert flags & ~7 == 0
        bits = 64 if flags & 4 else 32
        minimum = self.u(bits)
        maximum = self.u(bits) if flags & 1 else None
        return {'flags':flags, 'min':minimum, 'max':maximum, 'shared':bool(flags&2), 'memory64':bool(flags&4)}

    def val(self):
        x = self.byte()
        assert x in [0x7f,0x7e,0x7d,0x7c,0x7b,0x70,0x6f], hex(x)
        return x

    def table(self):
        return {'element':hex(self.val()), **self.limits()}


def inspect(data):
    # Metadata/counts only: deliberately not a Wasm validator, disassembler,
    # compiler or executor; code feature support is not inferred from this.
    assert data[:8] == b'\x00asm\x01\x00\x00\x00'
    reader = Reader(data[8:])
    output = {'bytes':len(data),'sha256':sha(data),'sections':[],'imports':{},'memory':[],'table':[],'exports':{},'features':[]}
    kinds = ['function','table','memory','global','tag']
    while not reader.end():
        kind = reader.byte()
        size = reader.u()
        s = Reader(reader.take(size))
        output['sections'].append({'id':kind,'bytes':size})
        if kind == 0:
            name=s.name()
            output['sections'][-1]['custom']=name
            if name == 'target_features':
                for _ in range(s.u()):
                    output['features'].append({'prefix':chr(s.byte()),'name':s.name()})
        elif kind == 1:
            count=s.u()
            output['typeCount']=count
            max_params=max_results=0
            types=set()
            for _ in range(count):
                assert s.byte()==0x60
                params=s.u()
                max_params=max(params,max_params)
                for _ in range(params): types.add(s.val())
                results=s.u()
                max_results=max(results,max_results)
                for _ in range(results): types.add(s.val())
            output.update(maxTypeParams=max_params,maxTypeResults=max_results,types=[hex(t)for t in sorted(types)])
            assert s.end()
        elif kind == 2:
            count=s.u()
            output['importCount']=count
            for _ in range(count):
                s.name();s.name() # don't retain minified identifiers
                import_kind=s.byte()
                name=kinds[import_kind]
                output['imports'][name]=output['imports'].get(name,0)+1
                if import_kind==0: s.u()
                elif import_kind==1: output['table'].append({'kind':'imported',**s.table()})
                elif import_kind==2: output['memory'].append({'kind':'imported',**s.limits()})
                elif import_kind==3: s.val();s.byte()
                elif import_kind==4: s.byte();s.u()
            assert s.end()
        elif kind==3: output['definedFunctions']=s.u()
        elif kind==4:
            for _ in range(s.u()): output['table'].append({'kind':'defined',**s.table()})
            assert s.end()
        elif kind==5:
            for _ in range(s.u()): output['memory'].append({'kind':'defined',**s.limits()})
            assert s.end()
        elif kind==6: output['definedGlobals']=s.u()
        elif kind==7:
            count=s.u()
            output['exportCount']=count
            for _ in range(count):
                s.name(); name=kinds[s.byte()];s.u()
                output['exports'][name]=output['exports'].get(name,0)+1
            assert s.end()
        elif kind==8: output['startFunction']=s.u()
        elif kind==9: output['elementSegments']=s.u()
        elif kind==10:
            count=s.u()
            output['codeFunctions']=count
            max_locals=max_groups=max_body=0
            total_locals=0
            local_types=set()
            for _ in range(count):
                n=s.u()
                max_body=max(max_body,n)
                body=Reader(s.take(n))
                groups=body.u()
                max_groups=max(max_groups,groups)
                locals_count=0
                for _ in range(groups):
                    locals_count+=body.u()
                    assert locals_count < 1 << 32
                    local_types.add(body.val())
                total_locals+=locals_count
                max_locals=max(max_locals,locals_count)
                # Instructions are intentionally not decoded/validated.
            assert s.end()
            output.update(maxDeclaredLocals=max_locals,maxLocalGroups=max_groups,maxCodeBodyBytes=max_body,totalDeclaredLocals=total_locals,localTypes=[hex(v) for v in sorted(local_types)])
        elif kind==11: output['dataSegments']=s.u()
    return output


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--capture',action='store_true')
    args=parser.parse_args()
    path=ROOT/'prototype-wasm.decoded'
    if args.capture and not path.exists(): capture_once()
    assert path.stat().st_size==30411604 and path.stat().st_size<=DECODED_LIMIT
    data=path.read_bytes()
    assert sha(data)==DECODED_SHA
    result=inspect(data)
    (ROOT/'prototype-wasm-metadata.json').write_text(json.dumps(result,indent=2))
    print(json.dumps(result,indent=2))
