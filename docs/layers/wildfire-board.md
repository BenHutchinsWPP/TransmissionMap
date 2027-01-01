# Wildfire board (development draft)

One point and table row per mapped fire near a power line, built from the [live wildfire feed](wildfire-live.md) file.
It is a development draft: a local build, not published.

```
python3 scripts/build_wildfire_board.py --feed <wildfire_live.geojson(.gz)> -o <wildfire_board.geojson.gz> \
    [--index <wildfire_lines_YYYYMMDD.json.gz> [--snapshots <DIR>]]
```

The output is gzipped GeoJSON whose bytes depend on the feed file and, when given, on the line index and the
snapshots. The script reads the near fields the feed carries on each fire record. `--index` is the line index of
`make wildfire-line-index` (reading it needs shapely and numpy); without it satellite heat is not counted.
`--snapshots` is the folder given to `wildfire_snapshot.py -o`; with it and `--index`, each fire is compared with an
earlier list (§ Change since the mark).
`scripts/fixtures/wildfire/feed-now.geojson` is a sample feed of invented fires.

## Fields

One point feature per fire, written in row order.

| Field | Type and unit | Meaning | Null means |
|---|---|---|---|
| `fire_id` | text | the fire's id across its records; unique in the file | never null |
| `status` | closed list: "Line now inside", "Nearer", "New on the list", "No longer listed", "Farther", "No change", "No newer data", "Cannot compare" | change since the mark, by the rules of § Change since the mark | never null |
| `band` | closed list: "Line inside the perimeter", "Within 2 mi", "2 to 6 mi", "6 to 30 mi" | from the unrounded distance; 2, 6 and 30 belong to the nearer band | never null |
| `measured_from` | closed list: "Perimeter", "Reported point", "Satellite heat", "Estimated outline" | what the distance is measured from | never null |
| `nearest_mi` | number, mi | distance to the nearest mapped line; 0 means a mapped line is inside the perimeter; otherwise at least 0.1, one decimal below 10, whole miles from 10 | never null |
| `nearest_kv` | number, kV | voltage of that line; the highest inside when the distance is 0 | never null |
| `acres` | number, acres | mapped size, else reported size | not reported |
| `contained_pct` | number, % | containment | not reported |
| `quiet` | true or false | the fire is listed last, by the rule of § Quiet fires | never null |
| `small` | true or false | under 10 acres with no line near it and no sign of more, by the rule of § Small fires | never null |
| `order` | number, from 1 | the row's place in the file | never null |
| `fire` | text | the label, "Smith Fire, OR"; "Unnamed fire, Canada" | never null |
| `owner` | text | line owner / balancing areas; "owner not recorded" when blank, "–" in Canada | never null |
| `earlier_mi` | number, mi | distance at the mark, written like `nearest_mi`; the last distance of a fire no longer listed | "Cannot compare" or "New on the list" |
| `earlier_utc` | text, ISO, UTC | time of the data behind `earlier_mi` | as `earlier_mi`, or the source gave no time |
| `state` | text | US state, two letters; for display | in Canada, or unknown |
| `data_utc` | text, ISO, UTC | time of the perimeter, outline or report measured | the source gives none |
| `near_key` | text | joins the row to the feed's lit stretch | the feed gives none, or no longer listed |
| `countries`, `admin1`, `ba`, `nerc` | text, a `\|a\|b\|` list | regions of the nearest mapped line, for the Area filter | the feed gives none |

## Top level

| Key | Meaning |
|---|---|
| `type`, `features` | a GeoJSON feature collection |
| `generated_utc`, `feed_status`, `feed_last_ok` | copied from the feed |
| `lines_date` | date of the line data, copied from the feed |
| `sample` | true when the feed is a sample of invented fires; absent otherwise |
| `board.mark_utc` | `generated_utc` of the earlier list compared with; null when nothing is compared |
| `board.beyond_30mi` | fires with no mapped line of recorded voltage, 100 kV and up, found within 30 mi; a line of unrecorded voltage can be nearer, or inside |
| `board.planned_burns` | planned burns, which get no row |
| `board.not_worked_out` | fires whose distance could not be worked out, or whose shape in the feed cannot be read |
| `board.heat_places` | number of places of satellite heat, no fire report, within 2 mi of a mapped line of recorded voltage |

A null count means not counted. It is never written as 0.

## Method

- Perimeter and incident records of one fire are grouped into one fire.
- The distance comes from the perimeter when the fire has one, else from the incident.
- Planned burns are counted apart. A fire with a mapped line within 30 mi gets a row.
- Rows are ordered with the quiet fires last, then by status (the first five in the list above, then all others
  together), then by unrounded distance, label and id.

### Quiet fires

A fire is quiet when its status is not one of the first five in the list above, and any of these holds:

- the row's containment is 100 % or more, one of the fire's own records says so, not only an incident that lies in
  its outline, and every lower figure of any of its records is older than that one (an undated one is not);
- the newest readable time in any of its records, perimeter or incident, is more than 14 days (`QUIET_DAYS`) before
  the feed's `generated_utc`; or
- it is winding down: at least 90 % contained, by the rule of the first case at 90, and its newest perimeter is more
  than 14 days before the feed's `generated_utc`, however new the incident report, with no newer satellite heat outside
  it (`heat_outside_utc` of the feed).

A fire with no readable time, or a feed with an unreadable time, is never quiet by age; without a perimeter of a
readable time it is not winding down. The time is the feed's, never
the clock's. Quiet fires stay in the table, the counts, the CSV and on the map. Their flame has
the dashed ring of "No newer data" in both, and the legend names both meanings. The strip above the table says how
many of the rows shown are quiet, and that they are listed last while the table is in its own order. A file without
the field shows every fire by its status.

### Small fires

A fire is small when all of these hold:

- its status is not one of the first five in the list above, and the earlier list, when there is one, had the fire;
- its size is known and under 10 acres: the largest size any of the fire's records gives, rounded to one decimal as the
  table prints it, above 0;
- it has at most one perimeter, of a readable time, and no newer satellite heat outside it; and
- no mapped line is within 0.1 mi, of recorded voltage or not. A fire known by one point can have reached such a line.

A fire whose size is not known is not small; the table says "size unknown".

The Present and Near-term buttons, and their Tools menu entries, hide the small fires as they turn the board on, with
the condition `small != true`, when the board has no condition. Turning to Past removes it, when it is the board's only
condition. A link, a restored session, Undo and Redo keep the conditions they hold. The condition is taken off with the
× of its chip ("not small") on the layer's row, "Show all rows" in the table, or the column's filter. While it is on,
the Present strip counts the fires of the Area it hides, and the Near-term strip says that some are not on the map. An older
file without the field shows every fire.

### Change since the mark

The mark is the latest 06:00 or 18:00 Pacific that is at least two hours old. The earlier list is the newest snapshot
at or before the mark, at most six hours older, in which `perimeters_us` and `incidents` were `ok`. `board.mark_utc` is
the time of that list, not of the mark.

A snapshot holds no distances. Those of its fires are measured with the line index in use now, so a change of the
mapped lines is not a change of the fire. They are written to the board only.

Fires are matched by any shared id over the whole lists, before the 30 mi limit and with planned burns. The first rule
that matches gives the status:

1. **Cannot compare**: there is no earlier list; or the fire has no id of its own from an agency, as every Canadian
   outline, also when an incident with an id lies in it; or its distance now or at the mark is not worked out, or was
   over 30 mi at the mark; or the list it is measured from (`perimeters_us`, `perimeters_ca` or `incidents`) is not
   `ok`, now or at the mark.
2. **New on the list**: none of its ids was listed at the mark. Only the distance and the list of now count in rule 1.
   When a US list at the mark had fewer rows than the service counted, or named the fire in a row without a geometry
   (`replies` in the feed), it is "Cannot compare".
3. **No longer listed**: none of its own ids is listed now, both US lists are `ok`, neither has fewer rows than the
   service counted, and neither names the fire in a row without a geometry. An incident that lay in its outline and is
   still listed is a fire of its own: the row of the outline takes no facts from it. A row without a geometry that
   carries no id cannot be told apart, here or in rule 2.
4. **Cannot compare**: measured from a reported point then and from an outline now, or the reverse; or from records of
   two fires, told apart by `irwin_id`, else by `fire_id`, since a fire's ids include those of the incidents in its
   outline; or the fire has several perimeters, now or at the mark, since the newest one is measured and it can be
   another part of the fire.
5. **No newer data**: the data measured is no newer than the data at the mark, or one of the two has no time.
6. **Line now inside**: a line of recorded voltage is inside the perimeter now, and none was at the mark.
7. **Nearer**: nearer by over 250 m, and the two printed distances differ.
8. **Farther**: farther by over 250 m, and the two printed distances differ.
9. **No change**: every other fire.

- "No longer listed" means that the source stopped listing the fire. It never means that the fire is out. The row
  repeats the facts at the mark. A fire that was over 30 mi away, a planned burn, or a fire that cannot be compared gets
  no such row and enters no count.
- "Nearer" and "Farther" are about the mapped distance only. A remapped perimeter can shrink without the fire doing so,
  and a reported point can be corrected.
- A fire now over 30 mi away has no row and is counted in `board.beyond_30mi`. The counts describe the fires listed now.
- Nothing is compared, and `board.mark_utc` is null, when there is no such list, without `--index`, when the feed's
  `lines_date` is missing or is not the index's `osm_date`, when no fire of the earlier list can be measured, or when
  the comparison fails. Every row is then "Cannot compare".

### Satellite heat, no fire report

- Detections are the feed's hotspots in North America, at most 24 hours old.
- Detections within 1 mi of each other, through any chain, are one place.
- A place belongs to a listed fire when any of its detections is inside a perimeter, or within 2 mi of a perimeter or
  an incident's point. Planned burns are included. Such a place does not count.
- A remaining place counts when a mapped line of recorded voltage, 100 kV and up, is within 2 mi of it and is in the
  US or Canada, since the feed lists no fires of Mexico. Only the nearest line of each voltage class is looked at.
- The count is null without `--index`, when `feed_status` is not `ok` for any of `perimeters_us`, `perimeters_ca` and
  `incidents`, when a US list has fewer rows than the service counted, or when the count fails.

## Limits

- Lines are the overhead lines of 100 kV and up mapped in OpenStreetMap.
- Nothing beyond 30 mi is listed.
- A line of unrecorded voltage never gives a row.
- Not every fire is listed: only those the feed's sources report, with a distance that could be worked out.
- An outline that holds several incidents shows one of them.
- Satellite heat, no fire report can be a flare, a mill or farm burning.
- Heat of a fire that the sources list without a place counts.
- Heat in Mexico counts when the line near it is in the US or crosses the border: the line's country is known, not the
  heat's.
- A large fire that the sources give only as a point can have heat over 2 mi from it, which then counts.
- Not an alarm. Confirm with your own tools and the incident command.
