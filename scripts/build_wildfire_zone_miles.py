#!/usr/bin/env python3
"""build_wildfire_zone_miles.py — miles of mapped power line in each NWS forecast and fire weather zone.

A job input for looking up the zones of a Red Flag Warning, not a map layer. The output is gzipped JSON,
with the same bytes for the same inputs:

    {v, lines_date, zones: {key: {mi_200, mi_500, ba: {code: miles}, nerc: [codes], outline}}}

  lines_date  `osm_date` of the line index, or null
  key         the zone's `key`: "z" + UGC for a forecast zone, "f" + UGC for a fire weather zone
  mi_200      miles inside the zone of lines of 200 kV and up
  mi_500      miles of lines of 500 kV and up, also counted in mi_200
  ba          the mi_200 miles by balancing area; a line with two areas counts whole in each, so areas
              can overlap and `ba` can add up to more than mi_200
  nerc        NERC regions of every line with length inside the zone, at any voltage or unknown
  outline     MultiPolygon, simplified to 500 m, 5 decimals

Lines below 200 kV and of unknown voltage are in no mileage. Miles are whole, rounded after adding up;
any length above 0 reads at least 1. Lengths are of the index's thinned lines. A line that runs exactly
along a shared border counts in both zones. Zones of the two types overlap, so never add them together.
Marine zones, and zones without a shape of any area, are left out.

Inputs: the line index of build_wildfire_line_index.py, and the zones of extract_nws_zones.py.
Deps: shapely 2.0 or later.

Usage:
  python3 scripts/build_wildfire_zone_miles.py --index wildfire_lines_<YYYYMMDD>.json.gz \\
      [--zones data/build/nws_zones.geojson] -o OUT
"""
import argparse
import gzip
import json
from collections import Counter, defaultdict
from pathlib import Path

import build_wildfire_line_index as wli
from wildfire_fires import write_fixed_gz

ZONES = Path(__file__).resolve().parent.parent / "data" / "build" / "nws_zones.geojson"
TOLERANCE_DEG = 500 / wli.M_PER_DEG


def cut(features, rows):
    """(key, outline, [(row, [piece, ...]), ...]) for each zone feature with an area."""
    import shapely
    from shapely.geometry import shape

    def leaves(geometry, kind):
        # Twice, because a GeometryCollection can hold Multi geometries.
        return [p for p in shapely.get_parts(shapely.get_parts(geometry)) if p.geom_type == kind]

    def plain(coords):
        return [list(c[:2]) for c in coords]

    lines = [shapely.LineString(row[4]) for row in rows]
    tree = shapely.STRtree(lines)
    for feature in features:
        if not feature.get("geometry"):
            continue
        zone = shape(feature["geometry"])
        if not zone.is_valid:
            zone = shapely.make_valid(zone)
        zone = shapely.MultiPolygon([p for p in leaves(zone, "Polygon") if p.area > 0])
        if zone.is_empty:
            continue
        hits = []
        for i in sorted(tree.query(zone, predicate="intersects")):
            pieces = [plain(p.coords) for p in leaves(shapely.intersection(lines[i], zone), "LineString")
                      if p.length > 0]
            if pieces:
                hits.append((rows[i], pieces))
        simple = shapely.simplify(zone, TOLERANCE_DEG, preserve_topology=True)
        outline = [[[[round(v, 5) for v in c] for c in plain(ring.coords)]
                    for ring in (p.exterior, *p.interiors)] for p in leaves(simple, "Polygon")]
        yield feature["properties"]["key"], {"type": "MultiPolygon", "coordinates": outline}, hits


def whole(length):
    """Whole miles; 0 only for no length at all."""
    return max(1, round(length)) if length > 0 else 0


def zone_entry(outline, hits):
    """The zone's output entry from its (row, pieces) pairs."""
    mi_200 = mi_500 = 0.0
    ba, nerc = defaultdict(float), set()
    for (_, kv, _, areas, _, _, _, regions), pieces in hits:
        length = sum(map(wli.miles, pieces))
        if not length:
            continue
        nerc.update(wli.tags(regions))
        if kv >= 200:
            mi_200 += length
            for code in wli.tags(areas):
                ba[code] += length
        if kv >= 500:
            mi_500 += length
    return {"mi_200": whole(mi_200), "mi_500": whole(mi_500),
            "ba": {code: whole(ba[code]) for code in sorted(ba)}, "nerc": sorted(nerc), "outline": outline}


def build(index, features):
    """(output object, counts) from a line index and zone features."""
    rows = index.get("lines")
    if not rows or any(len(row) != 8 for row in rows):
        raise SystemExit("the line index has no lines of 8 fields: rebuild it with `make wildfire-line-index`")
    land = [f for f in features if f["properties"]["type"] != "marine"]
    types = {}
    for feature in land:
        key = feature["properties"]["key"]
        if key in types:
            raise SystemExit(f"two zone features have the key {key}")
        types[key] = feature["properties"]["type"]
    zones = {key: zone_entry(outline, hits) for key, outline, hits in cut(land, rows)}
    counts = {"types": Counter(types[key] for key in zones), "no_shape": len(land) - len(zones),
              "no_200": sum(not z["mi_200"] for z in zones.values())}
    return {"v": 1, "lines_date": index["osm_date"], "zones": dict(sorted(zones.items()))}, counts


def main(argv=None):
    ap = argparse.ArgumentParser(description="Count the miles of mapped power line in each NWS zone.")
    ap.add_argument("--index", type=Path, required=True, help="line index, wildfire_lines_<YYYYMMDD>.json.gz")
    ap.add_argument("--zones", type=Path, default=ZONES, help="default: %(default)s")
    ap.add_argument("-o", dest="out", type=Path, required=True, help="gzipped JSON to write")
    args = ap.parse_args(argv)

    with gzip.open(args.index, "rt", encoding="utf-8") as f:
        index = json.load(f)
    out, counts = build(index, json.loads(args.zones.read_text(encoding="utf-8"))["features"])
    args.out.parent.mkdir(parents=True, exist_ok=True)
    write_fixed_gz(out, args.out)
    by_type = ", ".join(f"{n:,} {kind}" for kind, n in sorted(counts["types"].items()))
    print(f"zones written: {by_type or 0}")
    print(f"zones left out without a shape: {counts['no_shape']:,}")
    print(f"zones with no line of 200 kV and up: {counts['no_200']:,}")
    print(f"file size: {args.out.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
