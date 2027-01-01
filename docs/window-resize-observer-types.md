# Window identity and ResizeObserver entry objects

The active realm now exposes a non-constructible Window interface whose
instance check brands only that realm's real global object. This covers
libraries such as CodeMirror that distinguish a window scroll container from
an element using instanceof Window. It does not change the global object's
prototype, top/parent relationships or isolated-frame authority; it is not
a full WindowProxy implementation.

ResizeObserver's existing native-layout-backed records now have
ResizeObserverEntry and ResizeObserverSize prototypes, with readonly
target, dimensions and frozen size sequences. The observed content and
border sizes remain derived from actual native layout rather than stubbed
browser globals. The contentRect remains an immutable geometry record
and device pixel content sizes retain the engine's existing unit-scale
behavior. The observer callback, records, and target identity survive
cold restoration and respond to further native layout updates.

JSON Editor Online's deployed react-cool-dimensions integration checks
for the presence of both ResizeObserver and ResizeObserverEntry before
subscribing. Providing actual typed observer records, rather than a
placeholder constructor, enables this path.
