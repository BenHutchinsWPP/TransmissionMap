# Past view (development draft)

"Wildfire: Past": the stretches of mapped US power lines that lie inside recorded past fire perimeters, one feature
per line, fire and state, in the Conditions group. It is a development draft: a local build, not published.
"Inside the recorded fire perimeter" is the only relation it states between a line and a fire.

```
make fire-history                                                    # count, write nothing
make fire-history ARGS="-o data/layers/fire_history_lines.geojson.gz"
```

With `--recent` the file also holds the fires of 2025 and 2026. The app says "1984 to 2026", also where it finds no fire,
so a file for the app is always built with it:

```
make fire-history ARGS="-o data/layers/fire_history_lines.geojson.gz --recent wfigs-final-2025.geojson.gz wfigs-final-2026.geojson.gz"
```

`scripts/build_wildfire_history_lines.py` reads the MTBS burned area boundaries (MTBS, USGS and USDA Forest Service,
CC0, <https://www.mtbs.gov/>), with `--recent` also NIFC's WFIGS Interagency Fire Perimeters (GeoJSON in EPSG:4326,
gzipped or not; public domain, US federal work, 17 U.S.C. § 105), and the merged, region-tagged world line input that
`make global-tiles` keeps. It needs ogr2ogr, shapely 2.0 or later, pyproj and pyogrio. It stops without writing above
its `MAX_ROWS` rows or `MAX_BYTES` gzipped bytes. `make wildfire-samples` puts the invented sample,
`scripts/fixtures/fire_history_sample.geojson`, where a dev server reads it.

No download pack ships.

## Fields

The geometry is the stretch of the line inside the perimeter and the state. `id` is the feature id.

| Field | Type and unit | Meaning | Null means |
|---|---|---|---|
| `id` | text | `<line_id>:<fire_id>:<state>` | never null |
| `line_id` | text | the OpenStreetMap way's `fid` | never null |
| `line` | text | the line's name, as mapped | not mapped |
| `operator` | text | as mapped | not mapped |
| `nominal_kv` | number, kV | nominal voltage | never null |
| `year` | text, four digits | year the fire started | never null |
| `fire` | text | the fire's name, as the source writes it | the source gives none |
| `fire_id` | text | MTBS: the event id. NIFC: the IRWIN id, without braces, upper case | never null |
| `fire_acres` | number, acres | MTBS: burned boundary area. NIFC: the perimeter's GIS acres, else its calculated acres | MTBS: not recorded; never null for NIFC |
| `source` | text | "MTBS" or "NIFC" | never null |
| `miles` | number, mi | miles of the line inside this perimeter, counted once for each year; can be 0 | never null |
| `miles_inside` | number, mi | miles of the line inside this perimeter, in this state | never null |
| `spans` | list of `[from, to]` | the stretches as fractions of the line's length; in the file only, not a column or a field of the chat | the line is in several parts |
| `lines_date` | text | date of the line data, from `data/layers/manifest.json`: run `make data-manifest` after `make global-tiles` | not known, or built with `--lines` |
| `states`, `counties`, `ba`, `nerc` | text, a `\|a\|b\|` list | regions of the stretch; `states` is the row's one state | none |

## Which miles to sum

Sum `miles`. Fires of one year can overlap on a line: they are taken largest first, and each counts only what no larger
one has counted, so each mile counts once a year. A mile inside perimeters of different years counts once in each of
those years, so a sum over all years counts it more than once. `miles_inside` is what lies inside one perimeter and is
not summed.

A stretch counts whole in each county, balancing area and NERC region it touches, so sums by those can exceed the total.
Charts count stretches or sum `miles`, never the drawn length, which would count overlapping fires twice.

## Method

- Lines: overhead lines of 100 kV and up in the US. Lines of unrecorded voltage make no rows.
- Fires: MTBS records of the types Wildfire, Wildland Fire Use and Complex, 1984 to 2024. Other types, prescribed fires
  among them, are left out, as are records without an event id, date or outline. Records of one event id are one fire.
- Fires after 2024, with `--recent`: NIFC records of incident category "WF" (wildfire), not marked for deletion,
  marked visible, with an IRWIN id, an outline and a discovery date (UTC) in 2025 or 2026. No year holds both sources.
  Records of one IRWIN id are one fire.
- NIFC size rule: at least 1,000 acres in AK, AZ, CA, CO, HI, ID, KS, MT, ND, NE, NM, NV, OK, OR, SD, TX, UT, WA and
  WY, at least 500 acres in any other state and where the state is not recorded. A record with no size is left out.
- NIFC gives an unburned island as a polygon inside the outer one. `ogr2ogr -makevalid` makes it a hole on reading.
- A mile on a state border counts in the first of the two state codes. Miles in no state make no row.

## Limits

- Recorded large fires only: over 1,000 acres in the West, 500 in the East. Small and older fires may be missing from
  the record.
- 2023 and 2024 may still gain fires.
- 2025 and 2026 are preliminary: outlines can still change, and some fires have none. In the app a preliminary outline
  is drawn dashed.
- The year of a NIFC fire is that of its discovery in UTC. A fire found in the last hours of 31 December 2024 in US time
  can stand in the record twice, under MTBS in 2024 and NIFC in 2025.
- US only.
- Lines are today's lines as mapped in OpenStreetMap, which may not have stood when a fire did.
- The rows are planning data on past fires.

## Fire outlines

"Wildfire: Past perimeters" draws the outlines of the fires under the lines. The same script writes both files.

```
make fire-history ARGS="-o data/layers/fire_history_lines.geojson.gz --fires-out data/layers/fire_history_fires.geojson.gz"
```

Add `--recent FILE...` to the same command for the fires of 2025 and 2026, as every file for the app needs.

One feature per fire that holds a row, and no other fire, with the polygons of all its records.

| Field | Type and unit | Meaning | Null means |
|---|---|---|---|
| `fire_id` | text | as in the rows | never null |
| `fire` | text | the fire's name, as the source writes it | the source gives none |
| `year` | text, four digits | year the fire started | never null |
| `fire_acres` | number, acres | as in the rows | MTBS: not recorded; never null for NIFC |
| `source` | text | "MTBS" or "NIFC" | never null |

- The outlines are simplified to about 200 m (`FIRES_TOLERANCE_M`) and are for orientation only. Whether a line lies
  inside a fire is worked out on the full outline.
- The script stops without writing either file above `MAX_FIRES_BYTES` gzipped bytes of outlines.
- Places where outlines overlap come out darker, two fires of one year included.
- The outlines are not clickable and have no table. They follow the rows: while a condition on the rows, the Area
  filter or an isolating selection narrows them, only the fires with a row left are outlined, past the table's row
  limit too (`assets/layers/fire-history-outlines.ts`). If the rows' file cannot be read, every outline shows.
  While the Line tab shows one line's recorded fires, the outlines are those of its fires alone
  ([line-tools.md](../line-tools.md) § *Recorded fires*).
- The credit is that of the rows: the outlines are MTBS's and NIFC's, and OpenStreetMap's lines decide which fires are
  in the file.
- `make wildfire-samples` puts the invented sample, `scripts/fixtures/fire_history_fires.geojson`, where a dev server
  reads it.

## Filtering by year

A bar above the table sets an ordinary condition on the rows (`year`, `in`), so the table, the burned stretches, the
outlines, the row chip, the link, Undo and "Show all rows" agree. A click leaves that bar alone pressed, or takes the
condition off when it was the only one; Ctrl or Cmd with a click, Enter or Space adds or removes a further year. The
other years stay listed with their full numbers, and the total and row count are those of the pressed years.
In a table opened for chosen rows, or by the chat with conditions or an Area of its own, a bar filters that table
alone, and the map and the link stay as they are. A table the chat asked for as the map draws it filters the map and
keeps its own Area and rows.

## Popup, strip and search

While the Past view is open (the layer on and the drawer's table its own, also behind another tab), a click on a stretch
or on an OSM transmission line opens the drawer's Line tab on that line, with Recorded fires loading
([line-tools.md](../line-tools.md) § *Recorded fires*) and no popup; a stretch wins over a plain line, and a point under
the tap keeps the popup. Otherwise a click on a stretch offers it before the transmission line under it. The popup shows
`miles_inside`, not `miles`, and the sentences on missing fires, the date of the lines and planning use. Search finds a fire by its name and lists it once,
as "fire, year", at its first stretch in the file, whose state stands beside "Past Fire". The strip above the table, and the CSV with it, says which fires the
record holds and may lack, which lines are counted, when they were mapped, and that a mile counts once for each year.
On screen it also says to click a line for its fire history.

A current fire's popup with a mapped line within 6 mi has "Earlier fires here". A tap reads the file and lists the
recorded fires on that one section (one OpenStreetMap way) of the line, the three newest when there are more, with the
length inside each perimeter. With lines inside the fire it says that only one of them was looked up. It gives an answer only when the file and the wildfire feed carry the same line date.
