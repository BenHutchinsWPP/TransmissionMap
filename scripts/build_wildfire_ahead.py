#!/usr/bin/env python3
"""Build the Near-term view's file from the weather alert feed file: one feature per Red Flag Warning or Fire Weather
Watch, with the miles of mapped power line in its zones, from the table of build_wildfire_zone_miles.py.

The output is gzipped GeoJSON whose bytes depend on the feed and the zone table. Only counts are printed.
Field table, method and limits: docs/layers/wildfire-ahead.md.
Imports build_wildfire_board.py and wildfire_fires.py; stdlib only.

Usage: python3 scripts/build_wildfire_ahead.py --feed nws_alerts.geojson(.gz) \\
       --zone-miles wildfire_zone_miles_<date>.json.gz -o wildfire_ahead.geojson.gz
"""
import argparse
import gzip
import json
import re
import sys
from collections import Counter
from pathlib import Path

from build_wildfire_board import _utc
from wildfire_fires import write_fixed_gz

PRODUCTS = ("Red Flag Warning", "Fire Weather Watch")  # in row order


def _fire_alerts(feed):
    """(alert, its own polygon or None) for each warning and watch of the feed, ended or not, each id once."""
    alerts = [(f["properties"], f.get("geometry")) for f in feed["features"]]
    alerts += [(entry, None) for entry in feed.get("zone_alerts") or []]
    seen = set()
    for alert, geometry in alerts:
        key = alert.get("id")
        if alert.get("event") in PRODUCTS and (key is None or key not in seen):
            seen.add(key)
            yield alert, geometry


def _zone_keys(alert):
    """The alert's keys in the zone table: its fire zones if it names any, else its forecast zones."""
    for kind, prefix in (("fire", "f"), ("forecast", "z")):
        keys = list(dict.fromkeys(prefix + ugc for ztype, ugc in alert.get("zones") or [] if ztype == kind))
        if keys:
            return keys
    return []


def _bars(codes):
    """The codes, sorted, as "|A|B|", or None for no code."""
    codes = sorted(set(codes))
    return f"|{'|'.join(codes)}|" if codes else None


def _row(alert, polygon, zones):
    """The feature of one alert; `zones` is the zone table's `zones`."""
    keys = [] if polygon else _zone_keys(alert)
    known = [zones[k] for k in keys if k in zones]
    counted = bool(keys) and len(known) == len(keys)
    miles = Counter()
    if counted:
        for zone in known:
            miles.update(zone["ba"])
    coordinates = [part for zone in known for part in zone["outline"]["coordinates"]]
    office = alert.get("senderName")
    return {
        "type": "Feature",
        "geometry": polygon or ({"type": "MultiPolygon", "coordinates": coordinates} if coordinates else None),
        "properties": {
            "alert_id": alert.get("id"),
            "product": alert["event"],
            "office": re.sub(r"(?: [A-Z]{2})+$", "", office) if office else None,
            "starts_utc": _utc(alert.get("onset")),
            "ends_utc": _utc(alert.get("ends") or alert.get("expires")),
            "issued_utc": _utc(alert.get("sent")),
            "mi_200": sum(z["mi_200"] for z in known) if counted else None,
            "mi_500": sum(z["mi_500"] for z in known) if counted else None,
            "ba_miles": ", ".join(f"{c} {n}" for c, n in sorted(miles.items(), key=lambda m: (-m[1], m[0]))) or None,
            "states": _bars(k[1:3] for k in keys),
            "ba": _bars(miles),
            "nerc": _bars(c for z in known for c in z["nerc"]) if counted else None,
        },
    }


def _sort_key(feature):
    p = feature["properties"]
    return (PRODUCTS.index(p["product"]), p["mi_200"] is None, -(p["mi_200"] or 0),
            p["starts_utc"] is None, p["starts_utc"] or "", p["alert_id"] or "")


def ahead(feed, table):
    """The view's content from one alert feed file's content and one zone table."""
    now = _utc(feed.get("generated_utc"))
    if not now or not isinstance(feed.get("features"), list):
        raise ValueError("unusable feed: generated_utc or features")
    if not isinstance(table.get("zones"), dict):
        raise ValueError("unusable zone table: zones")
    rows = [_row(alert, polygon, table["zones"]) for alert, polygon in _fire_alerts(feed)]
    # An end that is absent or unreadable is None, and keeps the row.
    rows = [r for r in rows if r["properties"]["ends_utc"] is None or r["properties"]["ends_utc"] > now]
    return {
        "type": "FeatureCollection",
        "features": sorted(rows, key=_sort_key),
        **({"sample": True} if feed.get("sample") else {}),
        "generated_utc": feed["generated_utc"],
        **{key: feed.get(key) for key in ("feed_status", "feed_last_ok")},
        "lines_date": table.get("lines_date"),
    }


def _read(path):
    raw = Path(path).read_bytes()
    return json.loads(gzip.decompress(raw) if str(path).endswith(".gz") else raw)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Build the Near-term view's file from the weather alert feed file.")
    ap.add_argument("--feed", required=True, help="nws_alerts.geojson(.gz)")
    ap.add_argument("--zone-miles", required=True, help="wildfire_zone_miles_<date>.json.gz")
    ap.add_argument("-o", "--out", required=True, help="the view's file, written gzipped")
    args = ap.parse_args(argv)

    feed = _read(args.feed)
    content = ahead(feed, _read(args.zone_miles))
    write_fixed_gz(content, args.out)
    rows = content["features"]
    products = Counter(r["properties"]["product"] for r in rows)
    print(f"wildfire ahead: {products[PRODUCTS[0]]} warnings, {products[PRODUCTS[1]]} watches, "
          f"{sum(1 for _ in _fire_alerts(feed)) - len(rows)} ended, "
          f"{sum(r['properties']['mi_200'] is None for r in rows)} not counted, "
          f"{sum(r['geometry'] is None for r in rows)} without a shape", file=sys.stderr)


if __name__ == "__main__":
    main()
