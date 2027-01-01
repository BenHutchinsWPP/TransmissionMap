# Railroads (BTS NARN)

BTS/FRA rail network lines (US + Canada + Mexico).

## Source

| | |
|---|---|
| **Provider** | [US DOT Bureau of Transportation Statistics](https://www.bts.gov/ntad) — National Transportation Atlas Database (NTAD); geometry from the Federal Railroad Administration (FRA) |
| **Dataset** | [North American Rail Network Lines](https://geodata.bts.gov/datasets/usdot::north-american-rail-network-lines/about) |
| **Coverage** | All 50 states + DC, Mexico, Canada |
| **Vintage** | Created 2016; this build used the 2026-07-22 update |
| **Resolution** | 1:24,000 or better within the US |
| **License** | Public domain — US federal work, [17 U.S.C. § 105](https://www.law.cornell.edu/uscode/text/17/105) |
| **Attribution** | "US DOT BTS / FRA North American Rail Network" |
| **Served** | `data/layers/railroads.pmtiles` — PMTiles, z4–13 |
| **Copy to My Data** | the exact geometry, from the geometry file in `data/analysis/railroads/` |
| **Built by** | `scripts/tile_manifest.yaml` (`railroads` block) → `build_tiles.py` — `ogr2ogr` field subset + `tippecanoe` |
| **Region tags** | None — a context layer, see [pipeline.md § Region tags](../pipeline.md#region-tags-scriptsregion_joinpy) |
| **Raw input** | `data/raw/railroads/narn_rail_lines.geojson` (~345 MB, **not committed**) |

> **Download origin:** the BTS feature service, paged by `ogr2ogr` (the Hub's one-file
> GeoJSON export at `geodata.bts.gov/api/download/v1/items/f0651adc56f5467eb9402ccca045f213/geojson?layers=0`
> answered 400 on 2026-10-11):
> ```sh
> u=https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_North_American_Rail_Network_Lines/FeatureServer/0
> ogr2ogr -f GeoJSON data/raw/railroads/narn_rail_lines.geojson \
>   "ESRIJSON:$u/query?where=1%3D1&outFields=*&outSR=4326&f=json&resultRecordCount=2000" -nln narn_rail_lines
> ```
> The service's `editingInfo.lastEditDate` dates the edition.
> No extract script — the build selects a field subset and tiles it straight to PMTiles.

## Download pack

`railroads.zip` — `railroads.geojson` · `railroads.csv` · `railroads.md` · `disclaimer.txt`

> 345 MB raw GeoJSON is large. Consider downloading directly from BTS for the complete original.

## Processing

`scripts/build_tiles.py` (the `railroads` entry in `scripts/tile_manifest.yaml`) runs
`ogr2ogr` to drop all but the kept fields, then `tippecanoe`
(z4–z13, `--drop-densest-as-needed --coalesce-densest-as-needed`, layer name `railroads`).
No field renaming — original BTS column names are preserved.

**Kept fields:** `FRAARCID` (the stable feature id, served as the vector-tile feature id), `RROWNER1`, `NET`, `PASSNGR`, `TRACKS`, `DIVISION`, `SUBDIV`, `BRANCH`, `STATEAB`

**Dropped:** OBJECTID, FRA node IDs, `RROWNER2/3`, `TRKRGHTS1–9`, FIPS codes, `MILES`/`KM`, `TIMEZONE`, etc. — not used by popup or search.

## Fields

| Column | Type | Fill | Notes |
|--------|------|------|-------|
| FRAARCID | int | 100% | FRA arc id; unique per line; the stable feature id |
| RROWNER1 | str | high | Primary rail owner (reporting mark, e.g. `DMVW`, `BNSF`, `UP`); `XXXX` = unknown owner. Popup title + search. |
| NET | str | 100% | Network class. M=Main, O=Other, Y=Yard, I=Industrial, S=Siding, X=Out of service, A=Abandoned, T=Transit, R=Removed/rail-trail, F=Ferry |
| PASSNGR | str | ~7% | Passenger service code (A/V/C/B/T/…); null = freight-only. Popup shows "Yes" when set. |
| TRACKS | int | 100% | Number of tracks; 0 means not recorded |
| DIVISION | str | partial | Operating division |
| SUBDIV | str | partial | Subdivision name — secondary search field |
| BRANCH | str | partial | Branch/line name — search field |
| STATEAB | str | 100% | 2-letter state/province abbreviation |

## Geometry file

`data/analysis/railroads/` (`scripts/build_line_parquet.py`, `docs/pipeline.md` § Line geometry): every line at the
raw file's own precision, keyed by `FRAARCID`, with its length in IDX.

## Use

Demonstrates **coal rail delivery**: enable Railroads + filter Generators to coal —
plants cluster on `NET=M` main lines. Rail access is a fuel-security signal.

## Caveats

- **Geometry only.** No traffic, tonnage, or commodity flow. Owner ≠ current operator
  where trackage rights apply (`TRKRGHTS*` fields dropped).
- Covers Canada/Mexico too, not just the US.
- `NET` includes abandoned/removed/out-of-service segments — all rendered the same;
  filter on `NET` if only active main lines are wanted.
