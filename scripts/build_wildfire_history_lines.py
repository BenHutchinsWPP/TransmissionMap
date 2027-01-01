#!/usr/bin/env python3
"""build_wildfire_history_lines.py — how much of each mapped US power line lies inside past fire perimeters.

`make fire-history` counts and writes nothing; `ARGS="-o OUT"` writes gzipped GeoJSON, the same bytes for
the same inputs, up to MAX_ROWS rows and MAX_BYTES; `--fires-out` writes the fires' outlines. A development
draft of planning data on past fires: the one relation it states is "inside the recorded fire perimeter".

One feature per US overhead line of 100 kV and up, fire and state:

  id            "<line_id>:<fire_id>:<state>"
  line_id       the way's `fid`, as text
  line, operator
                as mapped, or null
  nominal_kv    int
  year          four digits, of the fire's `ig_date`
  fire, fire_id, fire_acres
                the source's name (or null), id (MTBS event id, or IRWIN id) and acres (MTBS: burned-boundary
                acres, or null)
  source        "MTBS" or "NIFC"
  miles         miles_inside counted once a year: on each way the year's fires go by acres, largest first,
                and each takes what no larger one has taken, so it can be 0
  miles_inside  miles of the way inside this perimeter, in this state (WGS84 geodesic, 3 decimals)
  spans         [[from, to], ...] as fractions of the way's length (sphere R = 6371.0088 km) from its
                first vertex; null for a way in several parts
  lines_date    date of the kept world input, as data/layers/manifest.json gives it; null when it gives none,
                and with --lines
  states, counties, ba, nerc
                region lists as region_join.py tags them; `states` is the row's one state

The geometry is the stretch inside the perimeter and the state, simplified to `--tolerance` metres. A mile
on a state border counts in the first of the state codes; miles in no state make no row. Ways of unknown
voltage make no rows; their miles are printed as one number.

`--fires-out` writes the outlines of the fires that hold a row as gzipped GeoJSON, up to MAX_FIRES_BYTES, one
feature per fire with the polygons of all its records, sorted by year and `fire_id`:

  fire_id, fire, year, fire_acres, source
                as in the rows

Each ring is simplified to FIRES_TOLERANCE_M metres and rounded to 4 decimals; rings that collapse are left
out, and a fire with no ring left keeps its largest outer ring unsimplified.

Fires: the MTBS burned area boundaries, years YEARS, types TYPES. The field names in FIELDS were read from
the file of 2026-12-23. Records of one event_id are one fire, with the attributes of the one with most acres.

`--recent FILE...` adds the fires after YEARS, up to RECENT_LAST, from NIFC's WFIGS Interagency Fire Perimeters
(GeoJSON in EPSG:4326, `.gz` or not; preliminary), so no year has both sources. The fields are those in
RECENT_FIELDS, and every record carries all of them, null where empty. A record is left out for the first of:
category not "WF" (type), poly_DeleteThis "Yes" (deleted), poly_IsVisible not "Yes" (hidden), no id, no readable
discovery time (date), year of that time (UTC) outside those years, no size, under the size rule (small), no
geometry. The size is poly_GISAcres, else poly_Acres_AutoCalc, 0 counting as none; a fire needs 1,000 acres in
BIG_FIRE_STATES and 500 elsewhere, the state unrecorded included. The report gains a count for each reason, and
for each category left out. ogr2ogr repairs the outlines as it reads them: the source gives an unburned island as
a polygon inside the outer one, which becomes a hole.

Lines: the merged, region-tagged world input `make global-tiles` keeps (tile_inputs.py). Run
`make data-manifest` after it and before this script, so that the manifest has this input's date. It
is the date of the raw OSM extracts on disk, so they must be those the input was built from.

Deps: ogr2ogr, shapely 2.0 or later, pyproj, pyogrio (the region boundaries).

Usage:
  venv/bin/python scripts/build_wildfire_history_lines.py [--lines F] [--fires F] [--tolerance M] [-o OUT]
                                                          [--fires-out PATH] [--recent FILE...]
"""
import argparse
import gzip
import json
import re
from bisect import bisect_right
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from functools import cached_property
from pathlib import Path

import build_wildfire_line_index as wli
import region_join
import tile_inputs
from wildfire_fires import write_fixed_gz

FIRES = Path(__file__).resolve().parent.parent / "data" / "raw" / "mtbs" / "unzipped" / "mtbs_perims_DD.shp"
FIELDS = {"id": "event_id", "name": "incid_name", "type": "incid_type", "acres": "burnbndac", "date": "ig_date"}
YEARS = (1984, 2024)
TYPES = ("Wildfire", "Wildland Fire Use", "Complex")
RECENT_FIELDS = {"id": "poly_IRWINID", "name": "attr_IncidentName", "type": "attr_IncidentTypeCategory",
                 "deleted": "poly_DeleteThis", "visible": "poly_IsVisible", "date": "attr_FireDiscoveryDateTime",
                 "state": "attr_POOState", "acres": "poly_GISAcres", "calc_acres": "poly_Acres_AutoCalc"}
RECENT_LAST = 2026
RECENT_REASONS = ("deleted", "hidden", "id", "date", "year", "no size", "small", "geometry")
BIG_FIRE_STATES = frozenset("AK AZ CA CO HI ID KS MT ND NE NM NV OK OR SD TX UT WA WY".split())
MAX_ROWS = 20_000
MAX_BYTES = 5_000_000
FIRES_TOLERANCE_M = 200
MAX_FIRES_BYTES = 8_000_000
M_PER_MI = 1609.344
TOL_M = 0.01
TRIM_M = 1.0


# --- intervals: sorted lists of (from, to), positions in sphere metres along a way ---

def union(intervals):
    out = []
    for a, b in sorted(intervals):
        if out and a <= out[-1][1] + TOL_M:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def subtract(intervals, taken):
    """`intervals` without `taken`; both sorted and disjoint."""
    out = []
    for x, y in intervals:
        for u, v in taken:
            if v <= x or u >= y:
                continue
            if u - x > TOL_M:
                out.append((x, u))
            x = v
        if y - x > TOL_M:
            out.append((x, y))
    return out


def intersect(first, second):
    return sorted((max(a, c), min(b, d)) for a, b in first for c, d in second if min(b, d) - max(a, c) > TOL_M)


# --- one way -------------------------------------------------------------------

def segment_miles(coords):
    """WGS84 geodesic miles of each segment."""
    from pyproj import Geod
    lons, lats = [c[0] for c in coords], [c[1] for c in coords]
    metres = Geod(ellps="WGS84").inv(lons[:-1], lats[:-1], lons[1:], lats[1:])[2]
    return [m / M_PER_MI for m in metres]


class Axis:
    """A way's parts laid end to end: `metres` is each vertex's position, `slices` each part's vertex range."""

    def __init__(self, parts):
        self.points, self.metres, self.slices = [], [], []
        total = 0.0
        for part in parts:
            first = len(self.points)
            self.points += [(c[0], c[1]) for c in part]
            self.metres.append(total)
            for i in range(first + 1, len(self.points)):
                total += wli.miles(self.points[i - 1:i + 1]) * M_PER_MI
                self.metres.append(total)
            self.slices.append((first, len(self.points)))

    @cached_property
    def miles(self):
        """Geodesic miles up to each vertex."""
        out, total = [], 0.0
        for first, end in self.slices:
            out.append(total)
            for step in segment_miles(self.points[first:end]) if end - first > 1 else []:
                total += step
                out.append(total)
        return out

    def _locate(self, position, first, end):
        """(vertex i, fraction of the segment from i) of a position within the vertex range."""
        i = max(first, min(bisect_right(self.metres, position, first, end) - 1, end - 2))
        span = self.metres[i + 1] - self.metres[i]
        return i, (position - self.metres[i]) / span if span else 0.0

    def miles_at(self, position):
        i, f = self._locate(position, 0, len(self.points))
        return self.miles[i] + f * (self.miles[i + 1] - self.miles[i])

    def length_miles(self, intervals):
        return sum(self.miles_at(b) - self.miles_at(a) for a, b in intervals)

    def _point(self, position, first, end):
        i, f = self._locate(position, first, end)
        (x1, y1), (x2, y2) = self.points[i], self.points[i + 1]
        return (x1 + f * (x2 - x1), y1 + f * (y2 - y1))

    def stretch(self, intervals, trim=0.0):
        """The intervals as vertex lists, none across two parts; `trim` metres off both ends of each
        piece of at least four times that."""
        pieces = []
        for first, end in self.slices:
            for a, b in intersect(intervals, [(self.metres[first], self.metres[end - 1])]):
                if b - a >= 4 * trim:
                    a, b = a + trim, b - trim
                inner = [self.points[i] for i in range(first, end) if a + TOL_M < self.metres[i] < b - TOL_M]
                pieces.append([self._point(a, first, end), *inner, self._point(b, first, end)])
        return pieces


def way_rows(axis, fires, inside, states):
    """One way's rows from `inside` {fire index: intervals} and `states` {code: intervals}:
    ([(fire index, state, miles, miles_inside, intervals)], miles once a year inside a fire and in no
    state, rows left out because miles_inside rounds to 0)."""
    in_states, covered = {}, []
    for code in sorted(states):
        own = union(states[code])
        in_states[code] = subtract(own, covered)
        covered = union(covered + own)
    years = defaultdict(list)
    for i, intervals in inside.items():
        years[fires[i]["year"]].append((i, union(intervals)))
    rows, outside, zero = [], 0.0, 0
    for year in sorted(years):
        taken = []
        for i, full in sorted(years[year], key=lambda e: (-(fires[e[0]]["acres"] or 0), fires[e[0]]["id"])):
            once = subtract(full, taken)
            taken = union(taken + full)
            for code, in_state in in_states.items():
                here = intersect(full, in_state)
                if not here:
                    continue
                miles_inside = round(axis.length_miles(here), 3)
                if not miles_inside:
                    zero += 1
                    continue
                rows.append((i, code, round(axis.length_miles(intersect(once, in_state)), 3), miles_inside, here))
        outside += axis.length_miles(subtract(taken, covered))
    return rows, outside, zero


class Clipper:
    """Where a way lies inside each polygon set. A set is a list of geometries, GeoJSON text or shapely;
    `repaired` counts invalid ones, `empty` those left without an area."""

    def __init__(self, sets):
        import numpy as np
        import shapely

        self.repaired = self.empty = 0
        polygons, self.owner = [], []
        for n, members in enumerate(sets):
            for geometry in members:
                if isinstance(geometry, str):
                    geometry = shapely.from_geojson(geometry)
                if not geometry.is_valid:
                    geometry = shapely.make_valid(geometry)
                    self.repaired += 1
                # Twice, because make_valid can return a GeometryCollection holding MultiPolygons.
                found = [p for p in shapely.get_parts(shapely.get_parts(geometry))
                         if p.geom_type == "Polygon" and p.area > 0]
                self.empty += not found
                polygons += found
                self.owner += [n] * len(found)
        shapely.prepare(np.array(polygons, dtype=object))
        self.polygons = polygons
        self.tree = shapely.STRtree(polygons)

    def intervals(self, axis):
        """{set index: intervals, unmerged} for the sets the way has length inside."""
        import numpy as np
        import shapely

        ends = [(i, i + 1) for first, end in axis.slices for i in range(first, end - 1)
                if axis.metres[i + 1] > axis.metres[i]]
        if not ends:
            return {}
        segments = shapely.linestrings(np.array([[axis.points[i], axis.points[j]] for i, j in ends]))
        start = np.array([axis.metres[i] for i, _ in ends])
        size = np.array([axis.metres[j] for _, j in ends]) - start
        near = defaultdict(list)
        for s, p in zip(*self.tree.query(segments).tolist()):
            near[p].append(s)
        out = defaultdict(list)
        for p, found in near.items():
            polygon, found = self.polygons[p], np.array(found)
            found = found[shapely.intersects(polygon, segments[found])]
            whole = shapely.covers(polygon, segments[found])
            got = [(a, a + d) for a, d in zip(start[found[whole]].tolist(), size[found[whole]].tolist())]
            crossing = found[~whole]
            pieces, index = shapely.get_parts(shapely.intersection(segments[crossing], polygon),
                                              return_index=True)
            pieces, sub = shapely.get_parts(pieces, return_index=True)
            line = (shapely.get_type_id(pieces) == 1) & ~shapely.is_empty(pieces)
            pieces, of = pieces[line], crossing[index[sub][line]]
            low, high = (shapely.line_locate_point(segments[of], shapely.get_point(pieces, k), normalized=True)
                         for k in (0, -1))
            got += [(a + d * min(t, u), a + d * max(t, u)) for a, d, t, u
                    in zip(start[of].tolist(), size[of].tolist(), low.tolist(), high.tolist())]
            if got:
                out[self.owner[p]] += got
        return dict(out)


# --- the run -------------------------------------------------------------------

def check_fields(row, fields, where=""):
    missing = [name for name in fields.values() if name not in row]
    if missing:
        present = sorted(k for k in row if not k.startswith("__"))
        raise SystemExit(f"{where}fire records lack the fields {', '.join(missing)}; present: {', '.join(present)}")


def add_record(fires, record, geometry, keep):
    """One record into `fires` {id: fire}: records of one id are one fire, with the attributes of the one with
    most acres."""
    fire = fires.setdefault(record["id"], {**record, "geoms": []})
    if (record["acres"] or 0) > (fire["acres"] or 0):
        fire.update(record)
    # Text, not the parsed lists, which take several times the memory.
    if keep is None or record["id"] in keep:
        fire["geoms"].append(json.dumps(geometry, separators=(",", ":")))


def read_fires(rows, keep=None):
    """(fires, records kept by type, records left out by type, left out for id, year, date or geometry).
    With `keep`, a set of fire ids, only their geometries are stored."""
    fires, kept, left, why = {}, Counter(), Counter(), Counter()
    first = True
    for row in rows:
        if first:
            check_fields(row, FIELDS)
            first = False
        kind = row.get(FIELDS["type"])
        date = re.match(r"(\d{4})[-/]\d\d[-/]\d\d", str(row.get(FIELDS["date"]) or ""))
        reason = None
        if kind in TYPES:
            if not row.get(FIELDS["id"]):
                reason = "id"
            elif not date:
                reason = "date"
            elif not YEARS[0] <= int(date[1]) <= YEARS[1]:
                reason = "year"
            elif not row.get("__geometry"):
                reason = "geometry"
        if reason or kind not in TYPES:
            left[kind] += 1
            if reason:
                why[reason] += 1
            continue
        kept[kind] += 1
        acres = row.get(FIELDS["acres"])
        record = {"id": str(row.get(FIELDS["id"])), "name": row.get(FIELDS["name"]) or None,
                  "acres": None if acres is None else int(acres), "year": int(date[1]), "source": "MTBS"}
        add_record(fires, record, row["__geometry"], keep)
    if first:
        raise SystemExit("no fire records in the input")
    return list(fires.values()), kept, left, why


def recent_record(row):
    """(record, None) for a WFIGS record that counts, else (None, the reason: "type <category>" or one of RECENT_REASONS)."""
    value = {key: row.get(name) for key, name in RECENT_FIELDS.items()}
    if value["type"] != "WF":
        return None, f"type {value['type']}"
    if value["deleted"] == "Yes":
        return None, "deleted"
    if value["visible"] != "Yes":
        return None, "hidden"
    fire_id = str(value["id"] or "").strip("{}").upper()
    if not fire_id:
        return None, "id"
    if not isinstance(value["date"], int):
        return None, "date"
    try:
        year = (datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(milliseconds=value["date"])).year
    except OverflowError:
        return None, "date"
    if not YEARS[1] < year <= RECENT_LAST:
        return None, "year"
    acres = value["acres"] or value["calc_acres"]
    if not acres:
        return None, "no size"
    state = str(value["state"] or "").removeprefix("US-")
    if acres < (1000 if state in BIG_FIRE_STATES else 500):
        return None, "small"
    geometry = row.get("__geometry") or {}
    if geometry.get("type") not in ("Polygon", "MultiPolygon") or not geometry.get("coordinates"):
        return None, "geometry"
    return {"id": fire_id, "name": value["name"] or None, "acres": int(acres), "year": year, "source": "NIFC"}, None


def read_recent(inputs, keep=None):
    """(fires, records kept, records left out by reason) of the `inputs` [(path, rows)]; `keep` as in read_fires."""
    fires, kept, why = {}, 0, Counter()
    for path, rows in inputs:
        first = True
        for row in rows:
            if first:
                check_fields(row, RECENT_FIELDS, f"{path}: ")
                first = False
            record, reason = recent_record(row)
            if reason:
                why[reason] += 1
                continue
            kept += 1
            add_record(fires, record, row["__geometry"], keep)
        if first:
            raise SystemExit(f"{path}: no fire records in the input")
    return list(fires.values()), kept, why


def ring_area(ring):
    """Twice the planar area, in square degrees."""
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:])))


def rounded(ring):
    return [[round(v, 4) for v in c[:2]] for c in ring]


def outline(geoms):
    """One fire's GeoJSON geometry from its records' (GeoJSON text), simplified to FIRES_TOLERANCE_M."""
    polygons = []
    for text in geoms:
        geometry = json.loads(text)
        polygons += [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
    kept = []
    for polygon in polygons:
        outer, *holes = [wli.simplify(ring, FIRES_TOLERANCE_M)[0] for ring in polygon]
        if len(outer) >= 4:
            kept.append([rounded(ring) for ring in (outer, *holes) if len(ring) >= 4])
    kept = kept or [[rounded(max((polygon[0] for polygon in polygons), key=ring_area))]]
    return ({"type": "Polygon", "coordinates": kept[0]} if len(kept) == 1
            else {"type": "MultiPolygon", "coordinates": kept})


def outlines(fires):
    """The features of the fires that have geometries."""
    return [{"type": "Feature", "geometry": outline(fire["geoms"]), "properties": dict(
        fire_id=fire["id"], fire=fire["name"], year=str(fire["year"]), fire_acres=fire["acres"], source=fire["source"])}
        for fire in sorted(fires, key=lambda f: (f["year"], f["id"])) if fire["geoms"]]


def state_clipper():
    """(state codes, the Clipper of their boundaries)."""
    parts, codes = region_join.load_boundaries(["states"])["states"]
    names = sorted(set(codes))
    return names, Clipper([[p for p, c in zip(parts, codes) if c == name] for name in names])


def drawn(pieces, tolerance):
    lines = [[[round(v, 5) for v in c] for c in wli.simplify(piece, tolerance)[0]] for piece in pieces]
    return ({"type": "LineString", "coordinates": lines[0]} if len(lines) == 1
            else {"type": "MultiLineString", "coordinates": lines})


def build(line_rows, fires, tolerance, lines_date):
    """(features, counts). Consumes the fires' geometries."""
    fire_clip = Clipper([fire.pop("geoms") for fire in fires])
    codes, state_clip = state_clipper()
    features, stretches, seen = [], [], set()
    counts = {"repaired": fire_clip.repaired, "empty": fire_clip.empty, "read": 0, "used": 0, "multipart": 0,
              "zero": 0, "outside": 0.0, "unknown": 0.0}
    for row in line_rows:
        counts["read"] += 1
        if not (wli.is_kept(row) and "USA" in wli.tags(row.get("countries"))):
            continue
        fid = row["fid"]
        if fid in seen:
            raise SystemExit(f"two line rows have the fid {fid}")
        seen.add(fid)
        axis = Axis(wli.parts(row))
        counts["used"] += 1
        counts["multipart"] += len(axis.slices) > 1
        inside = fire_clip.intervals(axis)
        if not inside:
            continue
        states = {codes[n]: ivs for n, ivs in state_clip.intervals(axis).items()}
        rows, outside, zero = way_rows(axis, fires, inside, states)
        kv = wli.voltage(row)
        if kv == wli.UNKNOWN_KV:
            counts["unknown"] += sum(r[2] for r in rows)
            continue
        counts["outside"] += outside
        counts["zero"] += zero
        line_id, total = str(fid), axis.metres[-1]
        for i, state, miles, miles_inside, here in rows:
            fire = fires[i]
            spans = None if len(axis.slices) > 1 else [[round(a / total, 6), round(b / total, 6)] for a, b in here]
            features.append({"type": "Feature", "geometry": {
                "type": "MultiLineString", "coordinates": axis.stretch(here, TRIM_M)}, "properties": {
                    "id": f"{line_id}:{fire['id']}:{state}", "line_id": line_id, "line": row.get("name") or None,
                    "nominal_kv": kv, "operator": row.get("operator") or None, "year": str(fire["year"]),
                    "fire": fire["name"], "fire_id": fire["id"], "fire_acres": fire["acres"], "source": fire["source"],
                    "miles": miles, "miles_inside": miles_inside, "spans": spans, "lines_date": lines_date}})
            stretches.append((state, drawn(axis.stretch(here), tolerance)))
    region_join.tag_features(features, "usa", "fire-history", fields=("states", "counties", "ba", "nerc"))
    for feature, (state, geometry) in zip(features, stretches):
        feature["properties"]["states"] = region_join.encode([state])
        feature["geometry"] = geometry
    features.sort(key=lambda f: (f["properties"]["year"], f["properties"]["id"]))
    return features, counts


def gz_size(obj):
    """The bytes write_fixed_gz would write."""
    text = json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return len(gzip.compress(text.encode(), mtime=0))


def summary(features, counts, kept, left, why, size):
    """The printed report: totals, never single lines."""
    by_year, by_state = defaultdict(float), defaultdict(float)
    for feature in features:
        p = feature["properties"]
        by_year[p["year"]] += p["miles"]
        by_state[p["states"].strip("|")] += p["miles"]
    out = ["fire records by type, kept / left out:"]
    out += [f"  {kind}: {kept[kind]:,} / {left[kind]:,}" for kind in sorted({*kept, *left}, key=str)]
    out += [f"records left out: {why['id']:,} for id, {why['year']:,} for year, {why['date']:,} for date, "
            f"{why['geometry'] + counts['empty']:,} for geometry",
            f"outlines repaired: {counts['repaired']:,}",
            f"ways read {counts['read']:,}, US overhead ways used {counts['used']:,}, "
            f"in several parts {counts['multipart']:,}",
            f"rows {len(features):,}, gzipped size {size:,} bytes",
            f"rows left out as 0 miles: {counts['zero']:,}",
            f"miles inside a fire and outside every state, once a year: {counts['outside']:,.3f}",
            f"miles of unknown voltage, once a year: {counts['unknown']:,.3f}"]
    for name, totals in (("year", by_year), ("state", by_state)):
        out.append(f"miles by {name}:")
        out += [f"  {key}: {value:,.3f}" for key, value in sorted(totals.items())]
    return "\n".join(out)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Count the miles of mapped power line inside past fire perimeters.")
    ap.add_argument("--lines", type=Path, help="line rows to read instead of the kept world input")
    ap.add_argument("--fires", type=Path, default=FIRES, help="default: %(default)s")
    ap.add_argument("--tolerance", type=float, default=wli.TOLERANCE_M,
                    help="metres the drawn line may stray, default: %(default)s")
    ap.add_argument("-o", dest="out", type=Path, help="gzipped GeoJSON of the rows to write")
    ap.add_argument("--fires-out", type=Path, metavar="PATH",
                    help="gzipped GeoJSON to write of the outlines of the fires that hold a row")
    ap.add_argument("--recent", type=Path, nargs="+", default=[], metavar="FILE",
                    help=f"NIFC WFIGS perimeter files (GeoJSON, .gz or not): adds the fires of "
                         f"{YEARS[1] + 1} to {RECENT_LAST}")
    args = ap.parse_args(argv)

    lines = args.lines or wli.input_file()

    def fire_rows():
        return tile_inputs.stream_rows(args.fires, ["-t_srs", "EPSG:4326"], geometry=True)

    def recent_rows():
        # GDAL opens a gzipped GeoJSON through /vsigzip/ only. The source gives an unburned island as a polygon
        # inside the outer one; -makevalid turns it into a hole.
        return ((path, tile_inputs.stream_rows(f"/vsigzip/{path}" if path.suffix == ".gz" else path,
                                               ["-makevalid"], geometry=True)) for path in args.recent)

    fires, kept, left, why = read_fires(fire_rows())
    recent, recent_kept, recent_why = read_recent(recent_rows())
    features, counts = build(tile_inputs.stream_rows(lines, [], geometry=True), fires + recent, args.tolerance,
                             None if args.lines else wli.osm_date())
    collection = {"type": "FeatureCollection", "features": features}
    size = gz_size(collection)
    print(summary(features, counts, kept, left, why, size))
    if args.recent:
        print(f"NIFC records kept: {recent_kept:,}")
        print("NIFC records left out: " + ", ".join(
            f"{recent_why[r]:,} for {r}" for r in (*sorted(recent_why.keys() - set(RECENT_REASONS)), *RECENT_REASONS)))
    if args.fires_out:
        # A second read: the outlines of every fire are too large to hold through build().
        keep = {f["properties"]["fire_id"] for f in features}
        with_rows = read_fires(fire_rows(), keep)[0] + read_recent(recent_rows(), keep)[0]
        shapes = {"type": "FeatureCollection", "features": outlines(with_rows)}
        shapes_size = gz_size(shapes)
        print(f"outlines {len(shapes['features']):,}, gzipped size {shapes_size:,} bytes")
    if args.out and (len(features) > MAX_ROWS or size > MAX_BYTES):
        raise SystemExit(f"nothing written: {len(features):,} rows (limit {MAX_ROWS:,}), {size:,} gzipped bytes "
                         f"(limit {MAX_BYTES:,}). First try a larger --tolerance in metres, then leave out "
                         "`counties`.")
    if args.fires_out and shapes_size > MAX_FIRES_BYTES:
        raise SystemExit(f"nothing written: the outlines are {shapes_size:,} gzipped bytes (limit "
                         f"{MAX_FIRES_BYTES:,}). Use a larger FIRES_TOLERANCE_M.")
    outputs = [(args.out, collection)] if args.out else []
    if args.fires_out:
        outputs.append((args.fires_out, shapes))
    for path, content in outputs:
        path.parent.mkdir(parents=True, exist_ok=True)
        write_fixed_gz(content, path)
        print(f"wrote {path}")


if __name__ == "__main__":
    main()
