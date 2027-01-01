# SVG standalone affine geometry

SVG roots expose `createSVGMatrix()` (identity six-value affine matrix) and `createSVGPoint()` (mutable x/y point). Multiplication, inversion and translation/rotation/scale/skew operations return independent matrix values; point transforms compute the actual coordinates. Both values are snapshot-resident guest objects. The legacy SVG aliases and 2D matrix operations do not imply DOMMatrix's full 3D API, path bounds, element CTMs, SVG rasterization or SVG animation support. Singular matrix inversion and non-finite assignments fail explicitly.

The public Mermaid Live deployment uses these factories in its SVG pan/zoom library, including matrix composition and point conversion. This standalone math API does not itself establish complete pan/zoom behavior: an actual element CTM and screen-coordinate rendering model remain separate requirements.
