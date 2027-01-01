# Live Wildfire (hotspots, perimeters, incidents, smoke)

Four **live** feature types refreshed every 30 min, sharing one GeoJSON file. Three registry
layers consume it:

| Layer id | Label | `urlCode` | Feature (`_type`) | Source |
|---|---|---|---|---|
| `wildfire-live` | Active Wildfire (~24h) | `WFL` | `perimeter` (Polygon) + `hotspot` (Point) | NIFC WFIGS + CWFIS (CA) perimeters · NASA FIRMS VIIRS |
| `wildfire-incidents` | Named Incidents (~24h) | `WFI` | `incident` (Point) | NIFC WFIGS incident locations |
| `wildfire-smoke` | Smoke Detection (~24h) | `SMK` | `smoke` (Polygon) | NOAA HMS smoke polygons |

All four `_type`s are merged into a **single** `wildfire_live.geojson.gz`; the frontend
splits them into the map layers above by filtering on `_type`. These are **not** the
static [Wildfire Hazard Potential](wildfire-hazard.md) raster — that is a different
provider, layer, and pipeline.

## Source

| | |
|---|---|
| **Providers** | [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) (VIIRS active fire) · [NIFC WFIGS](https://data-nifc.opendata.arcgis.com/) (US perimeters + incidents) · [CWFIS](https://cwfis.cfs.nrcan.gc.ca/) (Canada perimeter estimates) · [NOAA HMS](https://www.ospo.noaa.gov/Products/land/hms.html) (smoke) |
| **Coverage** | Hotspots: Worldwide (FIRMS global satellite feed). Perimeters: US (NIFC, surveyed) **+ Canada (CWFIS Fire M3, hotspot-derived estimates)**. Incidents + smoke are **US-only** (NIFC/NOAA are US agencies) |
| **Vintage** | Rolling — VIIRS last 24 h; US perimeters/incidents = WFIGS *Current*; CA perimeters = CWFIS M3 *current* (daily); smoke = latest available HMS day |
| **License** | Public domain (US Government work, [17 U.S.C. § 105](https://www.law.cornell.edu/uscode/text/17/105)); CWFIS under [Open Government Licence – Canada](https://open.canada.ca/en/open-government-licence-canada) (attribution) |
| **Served (prod)** | `wildfire_live.geojson.gz` at `live.wpptx.org` (bucket `live-wpptx-org`, uploaded by the feed job; the edge holds a copy 60 s). URL in `assets/constants.ts` → `DATA.wildfire_live`. |
| **Served (dev)** | Local `data/layers/wildfire_live.geojson.gz` — **not in git** (`data/layers/` is gitignored). `make wildfire-dev` builds it, fetching all feeds live (no manual downloads). Offline: pass pre-downloaded VIIRS CSVs to `fetch_wildfire_live.py` as positional args. |
| **Built by** | `scripts/fetch_wildfire_live.py` (merges all feeds: VIIRS hotspots, NIFC + CWFIS perimeters, NIFC incidents, HMS smoke) |
| **Refresh** | `.github/workflows/wildfire-data.yml` — `workflow_dispatch` fired every 30 min (`:07`/`:37`) by cron-job.org (primary), plus a sparse every-6h GitHub cron (`:32`) as disaster insurance in case the external trigger silently dies (a never-triggered workflow can't raise a failure alert). Force-pushes an amended commit to the `data` branch (no history growth). `main` is never touched. Failed runs surface only as an amber chip / stale modal on the map (no automatic issue). The cron-job.org job authenticates with a fine-grained PAT (Actions R/W, this repo only) set to never expire. |

> **Hosting.** Lives on a one-commit orphan `data` branch rather than a Release asset —
> GitHub Release assets send no CORS header, so they can back downloads but not
> live-map fetches. No download pack is built (live data — point users upstream).

## Live endpoints (upstream)

All pulled by `fetch_wildfire_live.py` (the workflow just runs it):

- **FIRMS VIIRS 24 h** (S-NPP + NOAA-20), two paths:
  - **Primary (`FIRMS_MAP_KEY` env var set — the prod path):** quota'd area API,
    `firms.modaps.eosdis.nasa.gov/api/area/csv/{key}/{sensor}/world/2` —
    worldwide coverage per sensor, 2 UTC days trimmed to a rolling 24 h in the script.
    Key: free from https://firms.modaps.eosdis.nasa.gov/api/map_key/ (5000 req/10 min);
    stored as the `FIRMS_MAP_KEY` Actions secret.
  - **Fallback (no key, or API fetch fails):** anonymous flat files:
    - `SUOMI_VIIRS_C2_Global_24h.csv`
    - `J1_VIIRS_C2_Global_24h.csv`
- **WFIGS perimeters (US):** `services3.arcgis.com/.../WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query`
- **CWFIS perimeter estimates (CA):** `cwfis.cfs.nrcan.gc.ca/geoserver/public/ows` WFS 2.0, `typeNames=public:m3_polygons_current`, GeoJSON (CORS `*`)
- **WFIGS incidents:** `services3.arcgis.com/.../WFIGS_Incident_Locations_Current/FeatureServer/0/query`
- **NOAA HMS smoke:** `satepsanone.nesdis.noaa.gov/pub/FIRE/web/HMS/Smoke_Polygons/Shapefile/{year}/{month}/hms_smoke{date}.zip`

## Feature attributes

All features carry a `_type` discriminator (`hotspot` | `perimeter` | `incident` | `smoke`)
and `generated_utc` (time of the run that wrote the file). The **first feature additionally carries `feed_status`**
(`{perimeters_us, perimeters_ca, incidents, smoke}` → `ok` | `failed` | `degraded`,
a reply with no perimeters or incidents, or with too few rows (see Caveats) | smoke-only `fallback-1d`/`fallback-2d`) — the frontend legend chips read it to flag a feed that
silently degraded to empty/old data despite a fresh pull (`assets/ui/ui-legends.ts`).
Hotspots never appear in it: a VIIRS failure fails the whole run instead (see Caveats).
The FeatureCollection top level mirrors `generated_utc`/`feed_status` and adds
`feed_last_ok` (subfeed → ISO stamp of its last successful pull, carried from the
previous output while a subfeed is down) — the chips use it to show outage duration
("CA perim down 3h"). Both also have `lines`, the distances to power lines, which no chip shows.
After `feed_last_ok` come `satellites`, `replies` and `lines_date` (below).

| `_type` | Geometry | Key fields |
|---|---|---|
| `hotspot` | Point | VIIRS pixel: `frp`, `confidence`, `satellite`, `acq_date`, `acq_time`, `age_hours` |
| `perimeter` | Polygon | `country` (`US`/`CA`); US (NIFC): name, cause, state, discovery, contained %, acres, IRWIN id. CA (CWFIS): `hotspot_count`, discovery/updated dates, acres — **name/cause/contained are null** (estimated extent) |
| `incident` | Point | `fire_id`, `irwin_id`, `name`, `type_cat`, `state`, `discovery_dt`, `modified_dt`, `pct_contained`, `acres`, `cpx_id`, `cpx_name` |
| `smoke` | Polygon | HMS density class + observation date |

**Pull time per feature.** `perimeter`, `incident` and `smoke` features carry `fetched_utc`, the
time of the pull the feature came from. A feature kept from the previous file keeps its time. One
kept from a file without the field takes that sub-feed's `feed_last_ok` from the file, and is null
when there is none. Hotspots have no `fetched_utc`: they are always from the run's own pull, so
`generated_utc` is their pull time.

**Nearest power line.** Every `perimeter` and `incident` says which mapped overhead line of 100 kV and up is
nearest, worked out afresh in every run, for carried features too (`scripts/wildfire_near_fields.py`). The lines
are OpenStreetMap's, thinned to 50 m (`make wildfire-line-index`); the job reads the file named by
`WILDFIRE_LINE_INDEX`, by default `/tmp/wildfire_line_index.json.gz`. `near_result` is always there:

| `near_result` | Meaning |
|---|---|
| `line` | A line of known voltage is within 30 mi, or inside the outline. The fields below are filled |
| `none` | None within 30 mi. A line of unknown voltage may still be named in `near_unk_mi` |
| `outside` | No line of the index within 200 mi, so the index may not cover the place |
| `failed` | Not worked out: no index, a missing module, or a shape that cannot be read. No other near field is there |

| Field | Meaning | Null when |
|---|---|---|
| `near_id`, `near_kv`, `near_owner`, `near_ba` | OSM feature id, voltage, operator and balancing areas (`\|BPAT\|PACW\|`) of the nearest line; with lines inside, of the highest voltage inside | owner and areas also when not recorded |
| `near_countries`, `near_admin1`, `near_nerc` | That line's region lists, in the same form | not recorded |
| `near_mi` | Miles to that line, to 4 decimals. 0 with a line inside, and for a touch | not `line` |
| `near_500`, `near_345`, `near_200`, `near_100` | Miles to the nearest line of 500 kV and up, 345 to 499, 200 to 344, 100 to 199 | none within 30 mi |
| `near_unk_mi` | Miles to the nearest line of unknown voltage. 0 only with one inside; a touch is 0.1 | none within 30 mi |
| `near_inside_mi`, `near_inside_kv` | Miles of line of known voltage inside the outline, and the voltages, highest first (`500, 230`) | no such line inside |
| `heat_outside_utc` | Perimeters: newest hotspot outside the outline, within 2 mi of it and newer than its map (`updated_dt`) | no such hotspot, or no map date |
| `near_key` | `<p or i>:<id>:<stated miles>:<stated miles inside>`, with `#2` on a second record that would share it | not `line` |
| `near_from` | What was measured: `outline`, `point`, or `perimeter` for an incident that has its perimeter's answer | |
| `near_map_dt` | On such an incident only: the perimeter's `updated_dt` | the perimeter has no map date |

- *Inside* means an overlap longer than the index's `error_m` (at most 50 m). A shorter one is a touch: distance 0,
  with `near_inside_kv` null.
- One answer per fire. Records are grouped as for the wildfire board (`scripts/wildfire_fires.py`): by id, then an
  incident in the outline of exactly one fire. An incident of a fire with a perimeter copies that perimeter's fields,
  and its own point is not measured, also when the perimeter's result is `failed`. Of several perimeters the newest
  map stands for the fire, then the largest.
- `feed_status.lines` is `ok`, or `failed` when no fire could be measured. The top-level `lines_date` is the date of
  the OpenStreetMap data, null when unknown.

**Lit stretch.** Opening the popup of a perimeter or incident that has `near_key` lights the
`near_line` features with the same `near_key` (the stretch of line, and a dashed link labelled with the
distance) until the popup closes.

**Ids.** On US (NIFC) perimeters and on incidents:

| Field | Meaning | Null when |
|---|---|---|
| `irwin_id` | IRWIN id of the fire, without braces, lower case | WFIGS gives no value |
| `fire_id` | Unique fire identifier (year, unit, number) | WFIGS gives no value |
| `type_cat` | Incident type category (`WF` wildfire, `RX` prescribed fire, on incidents also `CX` complex) | WFIGS gives no value |
| `cpx_id` | IRWIN id of the complex the fire belongs to, same form as `irwin_id` | WFIGS gives none, as for a fire outside a complex |
| `cpx_name` | Name of that complex, letter case as WFIGS writes it | WFIGS gives none |

A perimeter joins its incident on `irwin_id` (`fire_id` is shared too). A fire in a complex joins
the complex on `cpx_id`: it equals the `irwin_id` of the complex's own record. Compare complexes by
`cpx_id`, not `cpx_name`. CA (CWFIS) perimeters have a null `irwin_id` and none of the other fields.

**`satellites`** (top level) has one entry per VIIRS file asked for, also one with no rows:
`{"VIIRS_SNPP_NRT": {"rows": …, "newest_utc": …}, "VIIRS_NOAA20_NRT": …}`. `rows` counts that
file's hotspots in the output (after the confidence, 24 h and duplicate filters; a duplicate counts
for the first file), so the entries sum to the number of hotspots. `newest_utc` is the newest
acquisition among them, to the minute, and null when there is none. The names are the FIRMS sensor
ids on both the API and the flat-file path. For CSVs given on the command line the name is the file's
base name, or the path as given when base names collide.

**`replies`** (top level) says how complete this run's perimeter and incident replies were:
`{"perimeters_us": {"rows": …, "count": …}, "perimeters_ca": …, "incidents": …}`. `rows` counts the
rows received, those without geometry included, and is null when the request failed. `count` is the
number the service itself gives for the same query, and is null when it gave none; CWFIS is not asked.
`without_geometry`, present only when there are any, lists the `irwin_id` and `fire_id` values of the rows without
geometry, so that a fire the source lists without a place is not taken for one it stopped listing.
Rows without geometry are left out of `features`, and a sub-feed that kept its previous features has
other numbers here than features in the file.

## Caveats

- **Live & best-effort.** Upstream feeds go down; failure handling differs by feed:
  - **VIIRS hotspots (core):** 2 attempts per URL; if both fail, the run
    exits nonzero and nothing is published — the map keeps the last good pull, whose
    growing age the legend chips show and the 6-hour kill-switch modal
    (`assets/live/wildfire-staleness.ts`) enforces.
  - **Perimeters / incidents / smoke (secondary):** each degrades independently to
    its last known state from the previous run (HMS smoke natively falls back up to 2 days
    before resorting to the previous run) so one unavailable source doesn't block
    the rest. US perimeters and incidents are read page by page; an error or a cut-off at any page makes the
    whole sub-feed `failed`, and the pages already read are not used. With no previous file, a
    failed sub-feed has no features until its next good pull. The pull still publishes with a
    fresh `generated_utc`, so the degradation is flagged via `feed_status` (above) as an amber legend chip instead, while keeping the old features on the map.
  - **Row count (US perimeters, incidents):** the rows received are compared with the service's own
    count. Up to 2 rows or 1 % short, whichever is larger, is complete, and so is any number of rows
    above the count. A shorter reply is asked for once more; if it is still short, the sub-feed is
    `degraded` and all its features are the previous ones, never a mix. Only with no previous features
    is the short reply used, still `degraded`. An empty reply is `ok` only when the count is 0. When
    the count request fails, a reply with rows is accepted as it is.
- **Production method varies by feed — not all are machine-generated:**
  - `hotspot` (VIIRS/FIRMS): fully automated satellite pixel detection, no human step.
  - `smoke` (NOAA HMS): **manually analyzed** — NOAA satellite analysts hand-draw the
    smoke polygons once per day (not a continuous automated feed), which is why a
    single stale/missing day is expected and tolerated (2-day fallback above). Exact
    daily publish time in ET is not confirmed — check
    https://www.ospo.noaa.gov/Products/land/hms.html before relying on freshness SLAs.
  - `perimeter`/`incident` (NIFC WFIGS, US): human-reported by fire agencies/incident
    command, not NASA/NOAA — updates as agencies file reports, can lag the actual
    fire by hours.
  - `perimeter` (CWFIS, CA): the one machine-derived exception — estimated from
    hotspot clustering, not human-surveyed (see below).
- **VIIRS hotspots are heat detections, not fires** — clouds, flares, and hot industrial
  sites produce false positives. Confidence field is the filter: low-confidence detections are
  dropped, written `l` or `low` in any letter case.
- Hotspot coverage depends on the FIRMS path: the API bbox (prod) covers all of
  North + Central America **including Alaska**; the anonymous flat-file fallback
  **excludes Alaska** (no region file covers it). Incidents and smoke remain
  US-only — NIFC and NOAA are US agencies.
- **Canadian perimeters are estimates, not surveyed boundaries.** CWFIS Fire M3
  polygons are generated from clustered hotspots, so they carry no incident name,
  cause, or containment %, and the extent is approximate. US (NIFC) perimeters are
  the real thing. The popup labels CA ones "Fire Perimeter Estimate (CWFIS)".
  No national Canadian *named-incident* feed exists (provincial + fragmented), so
  there's no Canadian analog to the `incident` layer.
