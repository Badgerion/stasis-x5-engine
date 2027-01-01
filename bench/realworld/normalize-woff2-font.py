#!/usr/bin/env python3
"""Trusted offline WOFF2 normalization. No network or browser host callbacks.

Run using a Python environment with vetted FontTools + Brotli, against an
explicitly authorized captured WOFF2 file. Inputs/outputs stay local.
"""
import argparse
import hashlib
import json
import io
import math
from pathlib import Path
import resource
import struct
from urllib.parse import urlsplit

# Decoder library is used only in a bounded, explicit operator process.
resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024,) * 2)
resource.setrlimit(resource.RLIMIT_CPU, (30, 35))
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.ttLib.tables._g_l_y_f import Glyph, GlyphCoordinates
from fontTools.ttLib.tables.ttProgram import Program

MAX_SOURCE = 1024 * 1024
MAX_SFNT = 4 * MAX_SOURCE
MAX_POINTS = 65536
MAX_GLYPHS = 1024

def h(b):
    return hashlib.sha256(b).hexdigest()

def normalize(path, weight, url, expected_sha, output):
    parsed = urlsplit(url)
    if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
        raise ValueError('explicit exact HTTPS source URL required')
    if not 100 <= weight <= 900 or weight % 100:
        raise ValueError('bounded integer weight required')
    with path.open("rb") as stream:
        data = stream.read(MAX_SOURCE + 1)
    if not 48 <= len(data) <= MAX_SOURCE or h(data) != expected_sha:
        raise ValueError('source size/hash mismatch')
    signature, flavor, length, num_tables, reserved, sfnt_size, compressed = struct.unpack_from('>4sIIHHII', data)
    if signature != b'wOF2' or flavor != 0x10000 or length != len(data) or reserved or not 1 <= num_tables <= 64 or not 12 <= sfnt_size <= MAX_SFNT or compressed > len(data)-48:
        raise ValueError('unsupported WOFF2 header or declared output bounds')
    font = TTFont(io.BytesIO(data), lazy=False)
    if 'fvar' not in font or 'glyf' not in font:
        raise ValueError('variable TrueType required')
    axes = font['fvar'].axes
    if len(axes) != 1 or axes[0].axisTag != 'wght' or not axes[0].minValue <= weight <= axes[0].maxValue:
        raise ValueError('single supported wght axis required')
    if font['maxp'].numGlyphs > MAX_GLYPHS:
        raise ValueError('glyph count cap')
    has_names = 'STAT' in font and getattr(font['STAT'].table, 'AxisValueArray', None) is not None
    inst = instantiateVariableFont(font, {'wght': weight}, inplace=False, updateFontNames=has_names)
    font.close()
    if any(k in inst for k in ['fvar','gvar','HVAR','VVAR','MVAR','CFF ','CFF2','COLR','CBDT','sbix','SVG ']):
        raise ValueError('unsupported retained features')
    glyf = inst['glyf']
    simplified = {}
    points = 0
    composite_count = 0
    # Resolve actual variable-instance composite outlines through vetted
    # FontTools. Never approximate them with a glyph box or fallback font.
    for name in inst.getGlyphOrder():
        original = glyf[name]
        composite_count += bool(original.isComposite())
        coords, ends, flags = original.getCoordinates(glyf)
        points += len(coords)
        if len(coords)>512 or len(ends)>128 or points>MAX_POINTS:
            raise ValueError('glyph outline point cap')
        g = Glyph()
        g.numberOfContours = len(ends)
        if ends:
            if any(not math.isfinite(x) or not math.isfinite(y) or abs(x)>32767 or abs(y)>32767 for x,y in coords):
                raise ValueError('outline coordinate cap')
            # TrueType coordinate rounding convention used by FontTools.
            g.coordinates = GlyphCoordinates(coords)
            g.coordinates.toInt()
            g.endPtsOfContours = list(ends)
            g.flags = bytearray(flags)
            g.program = Program()
            g.program.fromBytecode([])
        simplified[name] = g
    for name,g in simplified.items():
        glyf[name] = g
    # Hinting instructions are not executed by the Stasis rasterizer.
    for tag in ['fpgm','prep','cvt ','gasp','hdmx','VDMX','LTSH','DSIG']:
        if tag in inst:
            del inst[tag]
    inst.flavor = None
    inst.recalcTimestamp = False
    inst.save(output)
    normalized = output.read_bytes()
    if len(normalized)>MAX_SOURCE:
        output.unlink()
        raise ValueError('normalized static source exceeds guest input cap')
    readback=TTFont(output,lazy=False)
    if readback['OS/2'].usWeightClass != weight:
        raise ValueError('static weight metadata mismatch')
    cmap=readback.getBestCmap()
    metrics={chr(cp):list(readback['hmtx'][cmap[cp]]) for cp in range(48,58) if cp in cmap}
    result={
        'schema':'stasis-normalized-woff2-v1','url':url,'sourceSha256':expected_sha,
        'sourceBytes':len(data),'normalizedSha256':h(normalized),'normalizedBytes':len(normalized),
        'weight':weight,'glyphs':len(simplified),'outlinePoints':points,
        'decomposedComposites':composite_count,'unitsPerEm':readback['head'].unitsPerEm,
        'family':readback['name'].getDebugName(1),'digitMetrics':metrics,
    }
    output.with_suffix(output.suffix+'.json').write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps(result))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('source',type=Path);p.add_argument('output',type=Path)
    p.add_argument('--url',required=True);p.add_argument('--sha256',required=True)
    p.add_argument('--weight',required=True,type=int)
    a=p.parse_args()
    if a.source.resolve()==a.output.resolve():
        raise ValueError('output must not replace original source')
    normalize(a.source,a.weight,a.url,a.sha256,a.output)
