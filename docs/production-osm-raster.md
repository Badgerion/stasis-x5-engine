# OSM map raster capture, explicit transport blocker

The existing real OSM interaction benchmark demonstrates the public map application's
state, selected tile URLs and cold restoration. That is not proof of geographic
pixels on-screen.

The actual public London viewport was inspected at 1000×640,
`#map=5/51.50/-0.10`. The map rect was approximately (591.962, 74, 408.038,
549.508), with six intersecting 256×256 Leaflet image elements:

- https://tile.openstreetmap.org/5/15/10.png
- https://tile.openstreetmap.org/5/16/10.png
- https://tile.openstreetmap.org/5/15/9.png
- https://tile.openstreetmap.org/5/16/9.png
- https://tile.openstreetmap.org/5/15/11.png
- https://tile.openstreetmap.org/5/16/11.png

The unchanged page included OpenStreetMap contributor attribution. Six exact
viewport requests were attempted under the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/)
with a contactable project identification and page referrer, no prefetch or
bulk acquisition. The service returned HTTP 200 but explicitly
`x-blocked: Access denied. See https://operations.osmfoundation.org/policies/tiles/`.
All six responses were byte-identical 6,672-byte PNGs (SHA-256
`ed65ab236c17a3d866bd5e097c7a79b433b8bba2d590c8e5d3ff1649437c7ff1`).
These are denial images, not actual map tiles. Requests stopped immediately;
no retry, proxy, bypass or inclusion of denial bytes as map proof.

## Implemented bounded host raster path

`createCapturedPngStore()` is a trusted Node embedding helper. It accepts only
explicit, exact, already-authorized HTTPS PNG captures, no ambient network.
It decodes non-interlaced bounded grayscale, indexed, RGB, grayscale+alpha and
RGBA PNGs using checked chunks, CRC, bounded inflation and real reconstructed
pixel filters. Host-only `paintLayer` handles axis-aligned clipping, nearest
sampling and alpha composition. It is not a general DOM paint engine.

The shared guest bootstrap recognizes a host-supplied
`__stasisResolveCapturedImage` callback; its transport returns *only metadata*,
not pixel bytes. Source assignment schedules an asynchronous actual image load
event when an exact authorized capture resolves, with generation checks to
discard stale requests. The embedder may explicitly refresh captured images
after populating the store. Unknown or denied URLs remain incomplete in this
capture-only subset. Metadata and pending timer callbacks are preserved in the
engine snapshot; the trusted capture bytes must independently be retained and
reused by the host. This does not bypass cross-origin canvas taint restrictions.
The host helper is Node-specific; other embeddings can implement the same
metadata callback and repaint policy.

`node --test test/captured-raster.test.mjs` verifies original indexed raster
pixels, cropped/alpha-composited actual host pixels, CRC/truncation/size
rejection, exact source selection, deferred load, unknown capture behavior,
and a genuine fresh-process continuation. It uses original synthetic raster
data and cannot establish real geographic-pixel coverage.

A repeatable strict actual-app gate is available:

```sh
python3 bench/realworld/prepare.py osm
node bench/realworld/osm-raster.mjs freeze --synthetic-fixture
node bench/realworld/osm-raster.mjs restore --synthetic-fixture
```

With original, separately generated synthetic PNG captures (explicit fixture
mode, not geographic tiles), the actual unmodified Leaflet app loaded six
visible tiles, natural size 256×256 and opacity 1. A 6.8 MiB snapshot restored
the same real map/control identity and all tile DOM boxes. The host rebuilt
exactly the same 409×548 RGBA raster from its retained sources, painting
224,132 pixels. The real Zoom In control advanced from zoom 5 to 6 with six
new tile URLs, all loaded and visible, and the raster changed from SHA-256
`27679baa0b591cb836e26ba96530f1cdec992fdac0e2ebb578e8714b35a62281` to
`b21724b1f7ec5bda2286bc5aa91ec1e89ddd15a5dd61cb7465661d131f36f381`.
Result: `OSM_SYNTHETIC_CAPTURE_COLD_PASS`. No tile network is used in this
fixture run.

For an explicitly approved operator-supplied geographic capture, use the
same commands without `--synthetic-fixture` and set
`STASIS_OSM_CAPTURE_MANIFEST` to a local JSON mapping from exact tile URL to
local PNG filename. Files must be verified genuine geographic tile responses
by the trusted embedder; the gate cannot establish provider provenance. It
rejects the known denial image and identical viewport sources. The optional
`STASIS_REALWORLD_NATIVE_LAYOUT_HELPER` same-source layout helper can accelerate
this gate.

**Remaining original-provider gate:** obtain authorized actual geographic PNG tile bytes
from an approved provider/host capture, validate the real Leaflet image load
lifecycle, compose the visible native geometry with attribution present,
compare exact rendered pixels across a fresh process and confirm a genuine pan
or zoom changes them. Do not treat returned error artwork as map content.

## Independent self-rendered geographic fixture

The default tile server denial remains binding. Instead of retrying it or
using another proxy, obtain the separate, openly offered [simplified land
polygon dataset](https://osmdata.openstreetmap.de/data/land-polygons.html).
The exact 24,454,466-byte Jan 1, 2027 Mercator shapefile archive had SHA-256
`99ea84fe03cdd854a59322daa621d1a699bbb5bf179dcbcdd2b27a29e55ab72c`.
Its ODbL source is © OpenStreetMap contributors. The offline renderer
`osm-self-rendered.py` reads checked polygon records and rasterizes actual
land/water geometry at the twelve viewport z/x/y coordinates, using
original colors and an explicit manifest. It does not fetch, proxy, or
reproduce the tile provider's artwork. It is coastline-only, not roads or
labels, and it is a separate fixture path explicitly labeled as such.

The unmodified public Leaflet app consumed those host-approved locally
rendered fixtures under `--self-rendered-geography`: six visible natural
256×256 PNGs and the authentic attribution. Across a fresh process it
preserved the map/control identities, exact tile geometry, and the
409×548 geographic raster with 224,132 painted pixels. The genuine Zoom
In advanced 5→6 with six different tile coordinates and changed raster
SHA-256 from `3bbc78c9de6e8df7e7b3eb9a662cb89b004c8b1978106527790445d3e68ad04d`
to `09e2b0259d0e651f340182034a6eaf107326c77d151e257ca1f466955a922bbc`.
Result: `OSM_SELF_RENDERED_GEOGRAPHY_COLD_PASS`. Real geographic rendering,
interaction and resumption are proven for the self-rendered geographic
fixture; original provider tile delivery remains externally unavailable.

To reproduce, download the licensed polygon archive once from its official
source and supply a JSON list of the twelve observed tile URLs as coordinate
identifiers (the first six above and the corresponding z6 tiles x31,32,
y20,21,22). No tile HTTP request is made:

```sh
python3 bench/realworld/osm-self-rendered.py simplified-land.zip /tmp/geographic-fixture urls.json
STASIS_OSM_CAPTURE_MANIFEST=/tmp/geographic-fixture/manifest.json node bench/realworld/osm-raster.mjs freeze --self-rendered-geography
STASIS_OSM_CAPTURE_MANIFEST=/tmp/geographic-fixture/manifest.json node bench/realworld/osm-raster.mjs restore --self-rendered-geography
```

No geographic dataset or tile binaries are committed; separate operator
provenance is retained locally and the gate never asserts the generated
fixtures are provider responses.
