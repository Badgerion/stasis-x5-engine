"""Original synthetic static font with one glyph beyond native static cap."""
from pathlib import Path
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
root=Path(__file__).resolve().parent
names=['.notdef']+[f'g{i}' for i in range(1,2049)]
fb=FontBuilder(1000,isTTF=True);fb.setupGlyphOrder(names);fb.setupCharacterMap({65:'g1'})
fb.setupGlyf({k:TTGlyphPen(None).glyph() for k in names});fb.setupHorizontalMetrics({k:(600,0) for k in names})
fb.setupHorizontalHeader(ascent=800,descent=-200);fb.setupNameTable({'familyName':'Original Oversized Static','styleName':'Regular','uniqueFontIdentifier':'Original Oversized Static','fullName':'Original Oversized Static','psName':'OriginalOversizedStatic'});fb.setupOS2(usWeightClass=400);fb.setupPost();fb.setupMaxp()
fb.font.recalcTimestamp=False;fb.font['head'].created=fb.font['head'].modified=2082844800
fb.font.flavor='woff2';fb.save(root/'original-static-oversized.woff2')
