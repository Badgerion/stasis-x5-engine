"""Original made-for-test variable font; no third-party font source."""
from pathlib import Path
from tempfile import TemporaryDirectory
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.designspaceLib import DesignSpaceDocument, AxisDescriptor, SourceDescriptor
from fontTools.varLib import build

root=Path(__file__).resolve().parent
with TemporaryDirectory() as temp:
    temp=Path(temp)
    ds=DesignSpaceDocument()
    axis=AxisDescriptor();axis.name='Weight';axis.tag='wght';axis.minimum=400;axis.default=400;axis.maximum=600;ds.addAxis(axis)
    for weight,width,right,full,sty in [(400,760,500,'Original Variable Triangle Regular','Regular'),(600,860,600,'Original Variable Triangle SemiBold','SemiBold')]:
        fb=FontBuilder(1000,isTTF=True)
        fb.setupGlyphOrder(['.notdef','A'])
        fb.setupCharacterMap({65:'A'})
        empty=TTGlyphPen(None).glyph()
        pen=TTGlyphPen(None);pen.moveTo((100,0));pen.lineTo((right,0));pen.lineTo((300,700));pen.closePath()
        fb.setupGlyf({'.notdef':empty,'A':pen.glyph()})
        fb.setupHorizontalMetrics({'.notdef':(600,0),'A':(width,100)})
        fb.setupHorizontalHeader(ascent=800,descent=-200)
        fb.setupNameTable({'familyName':'Original Variable Triangle','styleName':sty,'uniqueFontIdentifier':full,'fullName':full,'psName':full.replace(' ','')})
        fb.setupOS2(usWeightClass=weight);fb.setupPost();fb.setupMaxp()
        fb.font.recalcTimestamp=False
        fb.font['head'].created=fb.font['head'].modified=2082844800
        f=temp/f'{weight}.ttf';fb.save(f)
        source=SourceDescriptor();source.path=str(f);source.name=str(weight);source.location={'Weight':weight}
        source.familyName='Original Variable Triangle';source.styleName=sty
        if weight==400:source.copyInfo=source.copyLib=source.copyFeatures=True
        ds.addSource(source)
    ds.write(temp/'font.designspace')
    font,_,_=build(temp/'font.designspace')
    font.flavor='woff2';font.recalcTimestamp=False
    font.save(root/'original-variable-triangle.woff2')
