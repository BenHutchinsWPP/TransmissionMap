#!/usr/bin/env python3
"""build_wildfire_line_index.py — the mapped power lines the wildfire feed measures distances to.

`make wildfire-line-index` writes data/build/job/wildfire_lines_<YYYYMMDD>.json.gz (UTC date). It is an
input for the feed job, never a map layer: it stays out of data/layers/ and assets/constants.ts.

    {v, built_utc, osm_date, credit, error_m, lines: [row, ...]}
    row: [fid, kv, operator, ba, coords, countries, admin1, nerc]

  lines     North American overhead lines of 100 kV and up, plus those of unknown voltage (kv -1).
            Cables (`is_undergrnd` = 1) are left out. A way in several parts has one entry per part,
            all with its fid, because joining the parts would draw line that is not there.
  operator  as mapped, or null
  ba, countries, admin1, nerc
            region lists as region_join.py tags them, "|CISO|PACW|", or null
  coords    [lon, lat] vertices of the full line, thinned so that no dropped vertex lies more than
            TOLERANCE_M from the line drawn in its place; the end points are kept
  error_m   the largest such distance in the whole file, rounded up to 0.1 m
  osm_date  `data_as_of` of the transmission layer in data/layers/manifest.json, or null

Reads the merged, region-tagged world input `make global-tiles` keeps (tile_inputs.py), so rebuild this
whenever that rebuilds transmission. Prints counts, sizes and overhead miles by US state; a line counts
whole in every state it touches.

Deps: stdlib only.
"""
import argparse
import csv
import json
import math
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import geo_common
import tile_inputs

ROOT = Path(__file__).resolve().parent.parent
LAYER = "osm_transmission_lines"
OUT_DIR = ROOT / "data" / "build" / "job"
MANIFEST = ROOT / "data" / "layers" / "manifest.json"
ADMIN1_CODES = ROOT / "scripts" / "admin1_codes.csv"

CREDIT = "© OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)"
NORTH_AMERICA = {"USA", "CAN", "MEX"}
MIN_KV = 100
UNKNOWN_KV = -1
TOLERANCE_M = 50.0
# The longest degree on WGS84 (a meridian degree at the pole; east-west before the cosine of latitude),
# so a distance is never understated: at most about 1 % high.
M_PER_DEG = 111_700.0
EARTH_R_MI = 6371.0088 / 1.609344


def simplify(coords, tolerance=TOLERANCE_M):
    """Douglas-Peucker in local metres: (kept vertices, largest distance in metres from a dropped vertex
    to the segment drawn in its place). Longitude is scaled at the latitude of the vertex measured."""
    keep = {0, len(coords) - 1}
    error = 0.0
    stack = [(0, len(coords) - 1)]
    while stack:
        lo, hi = stack.pop()
        ax, ay = coords[lo][:2]
        dx, dy = coords[hi][0] - ax, coords[hi][1] - ay
        far, far_m = None, 0.0
        for i in range(lo + 1, hi):
            px, py = coords[i][0] - ax, coords[i][1] - ay
            kx = math.cos(math.radians(coords[i][1]))
            length2 = (dx * kx) ** 2 + dy ** 2
            t = min(1.0, max(0.0, (px * dx * kx * kx + py * dy) / length2)) if length2 else 0.0
            m = math.hypot((px - t * dx) * kx, py - t * dy) * M_PER_DEG
            if m > far_m:
                far, far_m = i, m
        if far_m > tolerance:
            keep.add(far)
            stack += [(lo, far), (far, hi)]
        else:
            error = max(error, far_m)
    return [coords[i][:2] for i in sorted(keep)], error


def tags(value):
    """The codes in a region field: "|A|B|" gives [A, B]; absent and "|none|" give []."""
    return [c for c in (value or "").split("|") if c and c != "none"]


def voltage(row):
    """The row's kV as an int, UNKNOWN_KV when it is not recorded."""
    kv = row.get("nominal_kv")
    return int(kv) if kv is not None and kv > 0 else UNKNOWN_KV


def is_kept(row):
    """A North American overhead line of MIN_KV and up or of unknown voltage."""
    kv = voltage(row)
    return (row.get("is_undergrnd") != 1 and (kv == UNKNOWN_KV or kv >= MIN_KV)
            and not NORTH_AMERICA.isdisjoint(tags(row.get("countries"))))


def parts(row):
    """The row's geometry as a list of vertex lists."""
    geometry = row["__geometry"]
    return geometry["coordinates"] if geometry["type"] == "MultiLineString" else [geometry["coordinates"]]


def miles(coords):
    """Length on the sphere of radius 6371.0088 km."""
    total = 0.0
    for (x1, y1, *_), (x2, y2, *_) in zip(coords, coords[1:]):
        p1, p2 = math.radians(y1), math.radians(y2)
        a = (math.sin((p2 - p1) / 2) ** 2
             + math.cos(p1) * math.cos(p2) * math.sin(math.radians(x2 - x1) / 2) ** 2)
        total += 2 * EARTH_R_MI * math.asin(math.sqrt(a))
    return total


def build_index(rows, built, osm_date):
    """(index, by_state) from input rows with `__geometry`. by_state maps an admin1 code to
    [lines, miles, lines of unknown voltage, their miles], measured on the full geometry."""
    lines, error = [], 0.0
    by_state = defaultdict(lambda: [0, 0.0, 0, 0.0])
    for row in rows:
        if not is_kept(row):
            continue
        kv = voltage(row)
        ba, *regions = (row[name] if tags(row.get(name)) else None for name in ("ba", "countries", "admin1", "nerc"))
        length = 0.0
        for coords in parts(row):
            drawn, part_error = simplify(coords)
            error = max(error, part_error)
            length += miles(coords)
            lines.append([row["fid"], kv, row.get("operator") or None, ba, drawn, *regions])
        at = 2 if kv == UNKNOWN_KV else 0
        for code in tags(row.get("admin1")):
            by_state[code][at] += 1
            by_state[code][at + 1] += length
    return {"v": 1, "built_utc": built.strftime("%Y-%m-%dT%H:%M:%SZ"), "osm_date": osm_date, "credit": CREDIT,
            "error_m": math.ceil(error * 10) / 10, "lines": lines}, dict(by_state)


def osm_date(manifest=MANIFEST):
    """The transmission layer's `data_as_of` in the data manifest; None when the manifest does not say."""
    if not manifest.exists():
        return None
    return (json.loads(manifest.read_text(encoding="utf-8"))["layers"].get(LAYER) or {}).get("data_as_of")


def input_file():
    """The kept world input. The continental files it is merged from carry no countries or ba."""
    paths, _, missing = tile_inputs.input_rows({"id": LAYER})
    if missing or not paths:
        raise SystemExit(f"no region-tagged world input: run `make global-tiles LAYER={LAYER}` first")
    return paths[0]


def summary(index, by_state, size):
    """The printed report: counts, sizes and miles, never single lines."""
    rows = index["lines"]
    out = [f"rows {len(rows):,} ({sum(r[1] == UNKNOWN_KV for r in rows):,} of unknown voltage), "
           f"vertices {sum(len(r[4]) for r in rows):,}, size {size:,} bytes, "
           f"error_m {index['error_m']}, osm_date {index['osm_date']}"]
    with open(ADMIN1_CODES, encoding="utf-8", newline="") as f:
        states = sorted((r["name"], r["code"]) for r in csv.DictReader(f) if r["iso3"] == "USA")
    out.append("overhead lines by state: lines / miles of 100 kV and up, then of unknown voltage")
    for name, code in states:
        if code in by_state:
            known, known_mi, unknown, unknown_mi = by_state[code]
            out.append(f"  {name}: {known:,} / {known_mi:,.0f} mi, {unknown:,} / {unknown_mi:,.0f} mi")
    return "\n".join(out)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Build the line index the wildfire feed job reads.")
    ap.add_argument("--input", type=Path, help="GeoJSONSeq rows to read instead of the kept world input")
    ap.add_argument("--out-dir", type=Path, default=OUT_DIR, help="default: %(default)s")
    args = ap.parse_args(argv)

    built = datetime.now(timezone.utc)
    index, by_state = build_index(tile_inputs.stream_rows(args.input or input_file(), [], geometry=True),
                                  built, osm_date())
    if not index["lines"]:
        raise SystemExit("no line in the input passed the filter; nothing written")
    args.out_dir.mkdir(parents=True, exist_ok=True)
    out = args.out_dir / f"wildfire_lines_{built:%Y%m%d}.json.gz"
    geo_common.write_json_atomic(index, out, ensure_ascii=False)
    print(summary(index, by_state, out.stat().st_size))
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
