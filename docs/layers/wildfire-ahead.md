# Near-term view (development draft)

One feature per Red Flag Warning or Fire Weather Watch, with the miles of mapped power line in its zones, built from
the weather alert feed file ([NWS alerts](nws-alerts.md)). It is a development draft: a local build, not published.

```
python3 scripts/build_wildfire_ahead.py --feed <nws_alerts.geojson(.gz)> \
    --zone-miles <wildfire_zone_miles_<date>.json.gz> -o <wildfire_ahead.geojson.gz>
```

The output is gzipped GeoJSON whose bytes depend on the feed file and the zone table. `--zone-miles` is the output of
`build_wildfire_zone_miles.py`. The script needs the standard library only. It prints counts: warnings, watches,
ended, not counted and without a shape.
`scripts/fixtures/wildfire/alerts.geojson` is a sample feed.

## Fields

One feature per alert, written in row order. The geometry is one MultiPolygon of the outlines of the alert's zones,
or the alert's own polygon. A feature has no `id`.

| Field | Type and unit | Meaning | Null means |
|---|---|---|---|
| `alert_id` | text | the alert's id; unique in the file | the feed gives none |
| `product` | closed list: "Red Flag Warning", "Fire Weather Watch" | the alert's event | never null |
| `office` | text | the sending office, without the state codes at the end of its name | the feed gives none |
| `starts_utc` | text, ISO, UTC | onset | the feed gives none that can be read |
| `ends_utc` | text, ISO, UTC | end, else expiry | the feed gives none that can be read |
| `issued_utc` | text, ISO, UTC | time the alert was sent | the feed gives none that can be read |
| `mi_200` | number, mi | mapped line of 200 kV and up in the zones | not counted |
| `mi_500` | number, mi | mapped line of 500 kV and up, also in `mi_200` | not counted |
| `ba_miles` | text, "BPAT 610, PACW 380" | `mi_200` by balancing area, most miles first, then by code | not counted, or no area has miles |
| `states` | text, a `\|a\|b\|` list | state codes of the zones, also when the miles are not counted | the alert has its own polygon, or names no usable zone |
| `ba` | text, a `\|a\|b\|` list | balancing areas of the lines behind `mi_200` | not counted, or none |
| `nerc` | text, a `\|a\|b\|` list | NERC regions of the mapped lines in the zones, at any voltage | not counted, or none |

Geometry is null when no zone of the alert is in the zone table. The row stays.

## Top level

| Key | Meaning |
|---|---|
| `type`, `features` | a GeoJSON feature collection |
| `generated_utc`, `feed_status`, `feed_last_ok` | copied from the feed |
| `lines_date` | date of the line data, from the zone table |
| `sample` | true when the feed is a sample; absent otherwise |

## Method

- Alerts come from the feed's `features` and `zone_alerts`. A repeated id counts once.
- An alert whose end is at or before the feed's `generated_utc` is left out. An alert with no readable end stays.
- The zones of an alert are its fire weather zones when it names any, else its forecast zones. Marine zones are never
  used. A repeated zone counts once.
- Miles are the sum over the zones of the zone table.
- Miles are "not counted" (null) for an alert with its own polygon, for one that names a zone the table does not have,
  and for one with no usable zone. A sum of only some of its zones is never written. 0 means the zones hold no such
  line.
- With some zones missing from the table, the geometry is the outlines of the others.
- Rows are ordered: warnings, then watches; then by `mi_200`, most first, not counted last; then by start, no start
  last; then by id.
- A feed without `generated_utc` or a `features` list, or a zone table without `zones`, is an error and writes nothing.

## Limits

- US only. Canada is not covered.
- NWS zones are drawn whole, so an area is larger than the weather it warns of.
- Overlapping alerts share line miles, and balancing areas overlap, so neither adds up to a total of distinct line.
- Each zone's miles are whole numbers and are added as such. A zone with less than a mile counts as 1.
- "Not counted" and 0 differ.
- An area filter by balancing area finds only alerts with a counted line of 200 kV and up there; by NERC region only
  those with a mapped line there; by state all but alerts with their own polygon.
- Sums on the page leave out alerts whose miles were not counted, and say so. Miles are not summed by balancing area,
  NERC region or state.
- Lines are the overhead lines mapped in OpenStreetMap, as counted in the zone table.
- Not an alarm. Confirm with your own tools and the incident command.
