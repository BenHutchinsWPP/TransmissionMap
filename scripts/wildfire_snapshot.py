#!/usr/bin/env python3
"""Keep a dated copy of a live fire or alert feed file, reduced to its fire facts.

Each feed file replaces the one before it, so these copies are the only record of what was listed when. The kind is
read from the file's feed_status:
  fires   fetch_wildfire_live.py  perimeters, incidents, and North American satellite heat
  alerts  fetch_nws_alerts.py     fire weather alerts, from `features` and from `zone_alerts`

Written to <out>/snap/<kind>/YYYY/MM/DD/<generated_utc>.geojson.gz. The name and the content come from the feed file
alone, never the clock, so one input always gives the same bytes. Types, properties, top-level keys and sub-feeds are
allow-lists: one added to a feed stays out until it is named here. The nearest power line of a fire is never to be named here.

Coordinates are rounded to 5 decimals, about 1 m. Stdlib only, no import from this folder.

Usage: python3 scripts/wildfire_snapshot.py data/layers/wildfire_live.geojson.gz -o data/build/wildfire_snap
"""
import argparse
import gzip
import json
import os
import re
import sys
from pathlib import Path

FIRE_PROPS = {
    "perimeter": (
        "_type", "country", "name", "state", "cause", "discovery_date", "pct_contained", "acres", "gis_acres",
        "updated_dt", "irwin_id", "fire_id", "type_cat", "cpx_id", "cpx_name", "hotspot_count", "fetched_utc",
    ),
    "incident": (
        "_type", "fire_id", "name", "type_cat", "state", "discovery_dt", "modified_dt", "pct_contained", "acres",
        "irwin_id", "cpx_id", "cpx_name", "fetched_utc",
    ),
    "hotspot": ("_type", "frp", "confidence", "satellite", "acq_date", "acq_time"),
}
ALERT_PROPS = (
    "event", "severity", "certainty", "urgency", "headline", "onset", "ends", "expires", "areaDesc", "senderName",
    "id", "sent", "references", "eventCode", "_group", "country", "zones", "fips",
)
TOP_KEYS = ("generated_utc", "feed_status", "feed_last_ok", "satellites", "replies")
SUB_FEEDS = ("perimeters_us", "perimeters_ca", "incidents", "smoke", "eccc")


def _in_north_america(lon, lat):
    """Mexico to Alaska, with Hawaii, the Caribbean and the Aleutians beyond the date line.
    A box: it takes in the tip of Chukotka east of 180 degrees."""
    return (lat >= 14 and lon <= -50) or (50 <= lat <= 56 and lon >= 170)


def _rounded(coords):
    if isinstance(coords, (int, float)):
        return round(coords, 5)
    return [_rounded(c) for c in coords]


def _pick(source, names):
    return {name: source[name] for name in names if name in source}


def _envelope(feed):
    top = _pick(feed, TOP_KEYS)
    for key in ("feed_status", "feed_last_ok", "replies"):
        if key in top:
            top[key] = _pick(top[key], SUB_FEEDS)
    return top


def _feature(feature, names):
    geometry = feature["geometry"]
    return {
        "type": "Feature",
        "geometry": {"type": geometry["type"], "coordinates": _rounded(geometry["coordinates"])},
        "properties": _pick(feature["properties"], names),
    }


def fire_snapshot(feed):
    features = []
    for feature in feed["features"]:
        kind = feature["properties"].get("_type")
        if kind not in FIRE_PROPS:
            continue
        if kind == "hotspot" and not _in_north_america(*feature["geometry"]["coordinates"][:2]):
            continue
        features.append(_feature(feature, FIRE_PROPS[kind]))
    return {"type": "FeatureCollection", "features": features, **_envelope(feed)}


def alert_snapshot(feed):
    """Fire weather alerts. Those without a geometry, Red Flag Warnings among them, are in `zone_alerts`."""
    return {
        "type": "FeatureCollection",
        "features": [_feature(f, ALERT_PROPS) for f in feed["features"] if f["properties"].get("_group") == "fire"],
        "zone_alerts": [_pick(a, ALERT_PROPS) for a in feed.get("zone_alerts", []) if a.get("_group") == "fire"],
        **_envelope(feed),
    }


def snapshot(feed):
    """(kind, snapshot) of a feed file's content."""
    status = feed.get("feed_status") or {}
    if "incidents" in status:
        return "fires", fire_snapshot(feed)
    if "eccc" in status:
        return "alerts", alert_snapshot(feed)
    raise ValueError("neither the wildfire nor the alert feed: feed_status names no known sub-feed")


def snapshot_path(out, kind, generated_utc):
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", generated_utc or "", re.ASCII):
        raise ValueError(f"unusable generated_utc: {generated_utc!r}")
    return Path(out, "snap", kind, *generated_utc[:10].split("-"), f"{generated_utc}.geojson.gz")


def write_snapshot(feed_path, out):
    """Write the snapshot of the feed file at `feed_path` under `out` and return its path."""
    raw = Path(feed_path).read_bytes()
    feed = json.loads(gzip.decompress(raw) if str(feed_path).endswith(".gz") else raw)
    if feed.get("sample"):
        raise ValueError(f"a sample of invented fires: {feed_path}")
    kind, content = snapshot(feed)
    path = snapshot_path(out, kind, feed.get("generated_utc"))
    data = gzip.compress(json.dumps(content, separators=(",", ":")).encode(), mtime=0)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = f"{path}.tmp"
    Path(tmp).write_bytes(data)
    os.replace(tmp, path)
    print(f"{kind}: {len(content['features'])} features, {len(content.get('zone_alerts', []))} zone alerts, "
          f"{len(data)} bytes → {path}", file=sys.stderr)
    return path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("feeds", nargs="+", help="wildfire_live.geojson(.gz) or nws_alerts.geojson")
    ap.add_argument("-o", "--out", required=True, help="folder that holds snap/")
    args = ap.parse_args()
    for feed_path in args.feeds:
        write_snapshot(feed_path, args.out)


if __name__ == "__main__":
    main()
