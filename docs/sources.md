# Sources and verification

Checked 2026-09-06 UTC (2026-09-05 local America/Toronto). Original specification carries a UTC September 6 baseline. Documentation review used official USGS pages and upstream software/asset documentation.

Re-verified 2026-11-28 UTC: every URL below loaded; earth.json and plates.json are byte-identical to world-atlas 2.0.2 `countries-110m.json` and fraxen/tectonicplates `GeoJSON/PB2002_boundaries.json`; a fresh run of the fixture query returned the same 618 features as demo.geojson (only the response `metadata` timestamp and API version differ). The depth citation now points at the USGS page that defines the 0-70, 70-300 and 300-700 km classes the depth bins use; the FAQ cited before gives no such ranges.

## USGS GeoJSON summary feeds
U.S. Geological Survey. [Original source](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php).
Recent observations; longitude, latitude, depth in km and UTC epoch milliseconds.
Each of the four periods is published at five magnitude thresholds — `all`, `1.0`, `2.5`, `4.5` and `significant` — as `<threshold>_<period>.geojson`. All twenty are used by the Detail control.
Verification: all twenty feeds returned HTTP 200 with JSON bodies on 2026-11-28 UTC.

## USGS historical catalog
U.S. Geological Survey. [Original source](https://earthquake.usgs.gov/fdsnws/event/1/).
Historical intervals; at most 20,000 events per request; offsets start at 1. The sibling `count` method reports `{"count":N,"maxAllowed":20000}` for the same parameters and backs the pre-retrieval size estimate.
Verification: 2026-11-28 UTC. The bundled-fixture interval reported count 618 and the retrieval returned the same 618 events.

## USGS event details
U.S. Geological Survey. [Original source](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson_detail.php).
Optional event products and observations.
Verification: 2026-11-28 UTC.

## ComCat field definitions
U.S. Geological Survey. [Original source](https://earthquake.usgs.gov/data/comcat/).
Magnitude types, depth, review status, felt reports and intensity.
Verification: 2026-11-28 UTC.

## Magnitude, energy and shaking intensity
U.S. Geological Survey. [Original source](https://www.usgs.gov/programs/earthquake-hazards/earthquake-magnitude-energy-release-and-shaking-intensity).
Magnitude and intensity distinction; illustrative amplitude and approximate energy ratios.
Verification: 2026-11-28 UTC.

## Earthquake depth
U.S. Geological Survey. [Original source](https://www.usgs.gov/programs/earthquake-hazards/determining-depth-earthquake).
Shallow (0-70 km), intermediate (70-300 km) and deep (300-700 km) earthquakes; subduction context.
Verification: 2026-11-28 UTC.

## Natural Earth
Natural Earth contributors; world-atlas 2.0.2. [Original source](https://www.naturalearthdata.com/about/terms-of-use/).
Bundled 1:110 million land, public domain; no tiles or satellite imagery.
Verification: 2026-11-28 UTC.

## PB2002 tectonic boundaries
Peter Bird; Hugo Ahlenius / Nordpil; GeoJSON conversion by csterling. [Original source](https://github.com/fraxen/tectonicplates).
Simplified global boundary lines, PB2002 (2003), conversion 2014. Open Data Commons Attribution License 1.0. Uniform line style; no fault attribution.
Verification: 2026-11-28 UTC.

## D3 geographic projections
Mike Bostock and contributors. [Original source](https://d3js.org/d3-geo).
ISC; spherical rotation, clipping and geographic paths.
Verification: 2026-11-28 UTC.

## Preact
Preact contributors. [Original source](https://preactjs.com).
MIT; interface components.
Verification: 2026-11-28 UTC.

## SQLite for Go
modernc.org contributors. [Original source](https://pkg.go.dev/modernc.org/sqlite).
BSD-3-Clause; portable persistent cache.
Verification: 2026-11-28 UTC.

- earth.json: SHA-256 2516c915867c7baf18ddec727aec46c315541a07cfb3d79a6559b05d5e94eee8
- plates.json: SHA-256 42b3e0876a7e40f133e958ba7ab85f8851b5c693a046fbc3b138e7751863d92a
- demo.geojson: SHA-256 5583d80bda51a78a61c191e2968a36448d3e072b015e17847a20fd36cf3104d7

Historical fixture query: https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=2023-02-06&endtime=2023-02-13&minmagnitude=4&eventtype=earthquake&orderby=time-asc
Retrieved 2026-09-06 UTC; 618 source records. This is real historical observation data, never illustrative/synthetic. Synthetic test events exist only in tests. To reproduce, download the query to web/public/data/demo.geojson, inspect changes and regenerate asset hashes; the mutable catalog may now differ.
Upstream place-name encoding: 125 of the 618 place descriptions contain a question mark where a non-Latin-1 letter belongs, so Nurdagi appears as `Nurda??` and Pazarcik as `Pazarc?k`. This originates at USGS, not in this application: a fresh query returns byte-identical records, and characters inside Latin-1 (Ç, á, ç, é, ë, í, ö, ü) arrive intact while Turkish g-breve, dotless i and s-cedilla do not. Place descriptions are reproduced exactly as the catalog supplies them; correcting them here would alter an observational record, so the limitation is documented instead. Coordinates, magnitudes, depths and times are unaffected.
Geography: world-atlas 2.0.2 countries-110m.json; land object used. Plates: PB2002_boundaries.json from fraxen/tectonicplates master; exact SHA above pins the bundled version. See plate-source.md and plate-license.md.
Plate boundary coordinates are a coarse global model, with no claimed fault-level precision. Uniform lines deliberately avoid unverified boundary-type interpretation. No map tiles or imagery are bundled.