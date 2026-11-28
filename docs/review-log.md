# Review log

## Pass 1 — scientific and data correctness

Reviewed coordinate order, UTC milliseconds, null/negative values, depth colour bins, epicentre semantics, clipping, antimeridian regions, source revision ordering, immutable exports, partition boundaries, cumulative replay and sourced explanations. Tests independently check landmark orientations, distances, corridor membership and comparison ratios. Corrected cached-fetch freshness and section scale annotation. USGS live recent retrieval succeeded. The bundled historical query contains 618 real events; eight candidates lie near the Tonga transect before exact corridor filtering. No expert validation is claimed.

## Pass 2 — visual and interaction coherence

Viewed running Chromium screenshots at desktop and phone widths. Globe is the dominant surface, with a restrained land/ocean palette and persistent event information. Region cards and event table remain usable on narrow screens without page-level overflow. Added mobile details sheet and desktop selection scrolling. Automated axe found one count-label contrast issue, then corrected it. Verified direct globe selection, drag rejection, explicit rotation resume, shared selection and offline detail preservation. Final automated results are recorded separately; screenshots are evidence of rendered appearance, not proof of Safari/Windows compatibility.

## Pass 3 — full code review, 2026-11-28

Reviewed the Go server, the Preact interface and every documented data source.

Data sources: all twenty summary feeds, the count and catalog services and all eleven cited pages loaded. `earth.json` and `plates.json` match world-atlas 2.0.2 and fraxen/tectonicplates byte for byte; a fresh run of the fixture query returned the same 618 features as `demo.geojson`. The depth citation pointed at a USGS FAQ that gives no shallow/intermediate/deep ranges; it now points at the page that defines the 0-70, 70-300 and 300-700 km classes.

Corrected in the interface: origin-product keys for depth uncertainty and station count (`vertical-error`, `num-stations-used`; the unit test had used the same invented key); auto-refresh resetting replay position and table page; per-frame filtering during replay; per-marker allocation in the globe's far-side test; UTC labels ending in a bare `Z`; black country names in dark mode; the wrong place on activity-area cards; negative depths leaving the depth-magnitude chart; fractional cursors in shared links; a replay slider that moved one millisecond per key press; focus jumping on Escape with nothing selected.

Corrected in the server: unchanged feeds re-parsed and re-written on every refresh; one global lock across all feeds; event detail decoded and re-encoded; the database closing before in-flight requests drained; panics for ordinary startup failures; caller errors and a busy history slot reported as HTTP 502.

Left open: `Investigations.tsx`, most of `revisions.ts` and the `.investigations` styles are unused; chart and legend colours stay stale after an OS theme change until the data changes; the custom-bounds inputs accept south greater than north and then match nothing; selecting a point re-renders every scatter circle; number fields snap to a bound while being typed; the SQLite `events` table is written on every save but never read. No expert validation is claimed.
