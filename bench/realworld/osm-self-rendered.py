#!/usr/bin/env python3
"""Render small, explicit z/x/y coastline fixtures from licensed OSM land data.

No tile server requests; input is the independently published simplified
Mercator polygon download, not provider cartography. Pillow is host-only.
"""
import argparse, hashlib, json, math, pathlib, re, struct, zipfile
from PIL import Image, ImageDraw, ImageChops

SOURCE = 'https://osmdata.openstreetmap.de/download/simplified-land-polygons-complete-3857.zip'
LICENSE = 'https://www.openstreetmap.org/copyright'
WORLD = 20037508.342789244
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('archive', type=pathlib.Path)
parser.add_argument('output', type=pathlib.Path)
parser.add_argument('urls', type=pathlib.Path, help='JSON list of exact requested tile URLs, solely used as coordinate identifiers')
args=parser.parse_args(); args.output.mkdir(parents=True, exist_ok=True)
urls=json.loads(args.urls.read_text()); assert isinstance(urls,list) and 1<=len(urls)<=32 and len(set(urls))==len(urls)
assert args.archive.stat().st_size<=30_000_000
sha=hashlib.sha256(args.archive.read_bytes()).hexdigest()
size=256
views={}
for u in urls:
    m=re.fullmatch(r'https://tile\.openstreetmap\.org/(\d+)/(\d+)/(\d+)\.png',u)
    assert m, 'unexpected coordinate key'
    z,x,y=map(int,m.groups()); assert 0<=z<=9 and 0<=x<2**z and 0<=y<2**z
    span=2*WORLD/2**z; l=-WORLD+x*span; t=WORLD-y*span
    views[u]=(l,t,span,Image.new('1',(size,size),0),f'coastline-{z}-{x}-{y}.png')
with zipfile.ZipFile(args.archive) as archive:
    entry=next(x for x in archive.infolist() if x.filename.endswith('/simplified_land_polygons.shp'))
    assert entry.file_size<=50_000_000
    data=archive.read(entry)
assert len(data)>=100 and struct.unpack_from('>i',data,0)[0]==9994 and struct.unpack_from('<i',data,32)[0]==5
assert struct.unpack_from('>i',data,24)[0]*2==len(data)
record_count=0; intersections=0; off=100
while off<len(data):
    assert off+8<=len(data)
    _,words=struct.unpack_from('>ii',data,off); off+=8; n=words*2; end=off+n
    assert words>=2 and end<=len(data)
    typ=struct.unpack_from('<i',data,off)[0]
    if typ==0: off=end; continue
    assert typ==5 and n>=44
    left,bottom,right,top,parts,points=struct.unpack_from('<4d2i',data,off+4)
    assert 1<=parts<=points<=2_000_000 and 44+4*parts+16*points<=n
    targets=[v for v in views.values() if left<=v[0]+v[2] and right>=v[0] and bottom<=v[1] and top>=v[1]-v[2]]
    if targets:
        indices=list(struct.unpack_from(f'<{parts}i',data,off+44))+[points]
        assert indices[0]==0 and all(a<b for a,b in zip(indices,indices[1:]))
        coordoff=off+44+4*parts
        rings=[]
        for a,b in zip(indices,indices[1:]):
            coords=list(struct.iter_unpack('<2d',data[coordoff+a*16:coordoff+b*16])); assert all(math.isfinite(x) and math.isfinite(y) for x,y in coords)
            rings.append(coords)
        for l,t,span,mask,_ in targets:
            # ESRI polygon records can contain exterior and interior rings.
            # Even/odd within each record, union between distinct polygons.
            record_mask=Image.new('1',(size,size),0)
            for coords in rings:
                rleft=min(x for x,y in coords);rright=max(x for x,y in coords);rbottom=min(y for x,y in coords);rtop=max(y for x,y in coords)
                if rleft>l+span or rright<l or rbottom>t or rtop<t-span: continue
                ring=Image.new('1',(size,size),0)
                ImageDraw.Draw(ring).polygon([(round((x-l)*size/span),round((t-y)*size/span)) for x,y in coords],fill=1)
                record_mask=ImageChops.logical_xor(record_mask,ring)
            mask.paste(ImageChops.logical_or(mask,record_mask)); intersections+=1
    record_count+=1;off=end
assert off==len(data)
manifest={}; counts={}
for u,(_,_,_,mask,name) in views.items():
    img=Image.new('RGB',(size,size),(169,202,224));img.paste((232,226,208),mask=mask);img.save(args.output/name,format='PNG');manifest[u]=name;counts[name]=mask.histogram()[255]
assert len(set(counts.values()))>1 and any(0<count<size*size for count in counts.values())
(args.output/'manifest.json').write_text(json.dumps(manifest,indent=2))
(args.output/'provenance.json').write_text(json.dumps({'source':SOURCE,'sourceSha256':sha,'license':'ODbL, © OpenStreetMap contributors','licenseURL':LICENSE,'records':record_count,'intersectingRecordTilePairs':intersections,'landPixels':counts,'scope':'locally rendered geographic land/water only; no provider tile responses'},indent=2))
print(json.dumps({'sourceSha256':sha,'records':record_count,'tiles':len(manifest),'landPixels':counts}))
