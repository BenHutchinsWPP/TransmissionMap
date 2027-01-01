# Transmission line tools

Exact lengths, copies with full geometry, a fault locator and an elevation profile for
the OSM world and HIFLD transmission lines. They read the line GeoParquet that
`make line-parquet` builds ([pipeline.md](pipeline.md) § *Line
geometry*), served from `data.wpptx.org/data/analysis/`; on a host without `index.json`
each entry point stays hidden.

## Entry points

| where | what | code |
|---|---|---|
| a transmission line's popup | a **Length** row (one small range read of the index), **Copy to My Data** and **Line tools**, added once the lookup answers | `assets/popup.ts` → `assets/lines/line-read.ts` |
| edit mode, a click on a line | Copy to My Data with the full geometry (`resolveHits` → `copy-tiled`); no files → the "can't copy" note | `assets/click-resolve.ts`, `assets/lines/line-copy.ts` |
| the table drawer, any GeoJSON layer or a line layer | **Copy N checked to My Data** (lines: "Copy N checked lines") into one new My Data layer, shown once the layer's copy answers `copyAvailable`; a GeoJSON layer copies each row's own geometry, a line layer the full geometry above | `assets/ui/ui-table.ts` → `assets/user-data/copy-rows.ts` (caps and download: `assets/user-data/copy-fit.ts`) |
| popup ▸ Line tools | the drawer's **Line** tab: fault locator, recorded fires (development builds) and elevation profile | `assets/ui/line-open.ts` → `assets/ui/ui-line.ts`, `assets/ui/line-fires-section.ts`, `assets/ui/line-profile.ts` |
| the wildfire Past view, a click on a fire stretch or an OSM transmission line (development builds) | the same **Line** tab, no popup: "‹ Past fires" back to the table, Recorded fires first and loading | `assets/popup.ts` → `assets/ui/line-open.ts` → `assets/ui/ui-line.ts` |

## Copy

The file geometry replaces the tile's clipped, simplified one; the tile feature's
properties ride along with `source`, `attribution`, `licence` and, for OSM, an
openstreetmap.org link. A line the files cannot give keeps its tile geometry, marked
`geometry_source: "simplified from map tiles"`. Caps: 1,000 lines, 1.5 MB of GeoJSON,
and a projected `tm-user-data` store of at most 4 MB; beyond them the button offers a
GeoJSON download (attribution and licence as foreign members) instead. A copy is My
Data: no link change, no undo step. The table copies only the rows it lists, and on a
tiled layer those are the loaded tiles' rows.

A GeoJSON layer without geometry files copies its own geometry from the loaded source data, by id, with the same properties, credits and caps (in edit mode too: never the tile piece the map returns). The GeoJSON layers with geometry files (listed below) hide their table and chat copy until `index.json` answers; their edit-mode click copies the served outline from the source data until then, marked `geometry_source: "simplified from the served map layer"`.

OSM pipelines and HIFLD gas pipelines copy their exact line geometry from the geometry files (the
popup shows their length; Line tools stay with transmission). OSM substation and plant polygons copy
their exact geometry from the geometry files, as do the utility territory, EIA balancing authority, HIFLD control area, NERC region, critical habitat and PAD-US layers (source precision, not the simplified outline the map draws). Railroads, US states, ZCTAs, counties, countries, admin-1 regions, tribal lands (Census and BIA) and BOEM wind leases copy the same way; WECC paths copy the served feature as it is. A copy over 64 MB of GeoJSON is refused with a pointer to the layer's download. A polygon is never
copied from a tile, so one the files lack is left out. OSM substation points and OSM generators
copy their exact point: a whole-dataset table row from the columns file, a map feature from the
max-zoom tiles around it, else the tile point, marked `geometry_source: "simplified from map tiles"`.
A copy reports separately the features the files do not hold and those left unread after a
timeout. In edit mode, a line or polygon layer with geometry files is copyable once one probe of
`index.json` answers; a point layer with a columns file needs no probe.

The map chat's `copyToMyData` tool runs the same copy on the rows its `where`, `area` or `ids`
pick (`assets/map-api.ts`, `assets/agent/tools.ts`). Above 50 features in one ask, the chat asks
first, on the rows that would be copied; the 50 is a running total over the ask's model calls.
The model is told only the counts and the outcome (the tool's `modelSees`). A copy over the caps
or a refused save offers its GeoJSON download as a page-owned button on the chat chip; a restored
chat shows "Copy again to download" in its place, since the features are not stored.

## Fault locator

- **Scope:** the whole chain (the default when the way is part of one) or the clicked
  way. A chain joins ways end to end and follows conductors, not circuits; the tab
  says so, and names the circuit count when OSM maps more than one.
- **Ends:** HIFLD end A is `SUB_1` and end B `SUB_2`. HIFLD stores no direction, so the
  page places them by the HIFLD substations of those names nearest each end and says
  when it cannot (Swap A and B). OSM ends are the chain's end substations, named from
  the substation points archive (`assets/lines/osm-substation.ts`, 1–4 small tiles)
  and linked to openstreetmap.org; an end at no substation shows its coordinates and a
  note that the fault may lie beyond.
- **Input:** a distance from A, from B or both (display units), an optional line length
  from the relay settings (the distance is scaled by map length ÷ relay length) and
  ±% uncertainty (default 2 % of the line length).
- **Output:** a pin per distance, walked along the true geometry
  (`assets/lines/along.ts`, sphere R = 6371.0088 km, the same lengths as the files),
  its coordinates to 6 decimals, the span on the map, the gap between two pins, Copy
  coordinates, Zoom and Add pin to My Data.
- **Refusals in words:** the files could not be read (the locator never measures along
  tile geometry), pieces more than 5 m apart (drawn on the map), a distance past the
  far end.

## Recorded fires

A development draft ([layers/fire-history-lines.md](layers/fire-history-lines.md)), for OSM lines only: a production
build has no section. It stands between the fault locator and the profile, for the same scope; opened from the Past view
it stands first, under the title.

- Nothing is read before **Show recorded fires**, except when the tab is opened from the Past view or the fire history file
  is already in memory: then the section starts pressed. Then: the fire history file; and each way's voltage, placement and
  country from the columns file (`assets/lines/way-records.ts`). The date of the lines is that of the build the drawn
  line was read from. `assets/lines/line-fires.ts` places the fires. The button stays pressed while the line is shown.
- **Output:** the miles inside a recorded perimeter, counted once, and a strip from end A to end B: "All years", then a
  row per fire. A pointer or ←/→, Home, End, Esc gives a place's distance and years, and each fire there by year, name
  and acres, with a marker on the map.
- **On the map,** while the tab is in view: the line's parts inside a perimeter in dark dashes over it, the years beside
  each part (past four years, the number of fires and their first and last year), and only the outlines of this line's
  own fires. A pointer on a bar brings out that fire's outline, and one on an outline marks the fire's row; the legend
  card "Recorded fires" names the marks. With "Wildfire: Past perimeters" off, the outlines come from its file when that
  is already in memory, else none are drawn. Behind another tab, or once the tab closes or takes another line, the Past
  outlines follow the rows again.
- **Scope:** US overhead lines of 100 kV and up. The length outside it, and the length whose fires have no known place
  on the line, are named. A line that also reaches another country says that only US fires are covered.
- **No answer:** the history, the line files and the columns file are not all of one date, or a way is not in the columns file ("not
  available for this version"); the line is in pieces; a load failed (Try again).

## Elevation profile

Nothing leaves the page until **Show elevation profile**. The line is sampled every
max(30 m, L / 4,999) — at most 5,000 points. Points inside the 3DEP coverage boxes go
to the USGS 3DEP ImageServer (`getSamples`, ≤ 1,000 points per form POST, always with
`pixelSize`, ≤ 4 in flight, 30 s timeout, one retry); what 3DEP leaves empty comes from
Terrain Tiles; a point neither answers is a gap, never 0. The intro says points go to
USGS only when some of the line is inside that coverage. The chart colours each
source, follows the pointer or ←/→ with a marker on the map, and shows the fault pins;
min, max, climb and descent (2 m hysteresis). PNG and CSV
(`distance_<unit>,lon,lat,elev_<unit>,source`, BOM, formula-guarded, the datum note
and credits). The last 20 profiles are kept for the session.

## Hosts and privacy

The line files and the substation archive come from the data host. USGS
(`elevation.nationalmap.gov`) receives the sample coordinates of a public line after
the Show click, and nothing else; it is in `CSP_HOSTS`,
[network-allowlist.md](network-allowlist.md) (optional: Terrain Tiles fill in when it
is blocked) and a Diagnostics probe.
