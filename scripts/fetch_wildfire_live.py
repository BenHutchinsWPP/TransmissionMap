#!/usr/bin/env python3
"""Merge NASA FIRMS VIIRS CSVs + NIFC WFIGS perimeters + incidents + NOAA HMS smoke → single GeoJSON.

All four feature types share one output file; _type distinguishes them:
  hotspot  — raw VIIRS satellite heat pixel (Point)
  perimeter — WFIGS fire boundary polygon (Polygon)
  incident  — WFIGS named dispatch record (Point)
  smoke     — NOAA HMS smoke detection polygon (Polygon)

Hotspots are the core feed: when they fail, the run fails and the old file stays. Each other feed keeps
its last good features on a bad pull (geo_common.run_sub_feed), and feed_status says so. A WFIGS reply with
fewer rows than the service counts is a bad pull.
Perimeters, incidents and smoke carry fetched_utc, the time of the pull they came from; the top-level
satellites key counts the hotspots of each VIIRS file, and replies the perimeter and incident rows received.

Last, perimeters and incidents get the mapped power line nearest them, from the index file named by
WILDFIRE_LINE_INDEX. The step needs shapely, and wildfire_near.py, wildfire_near_fields.py and wildfire_fires.py
beside this script. When it cannot run, the fires are published with near_result "failed".

Usage (dev + GH Actions — fetches everything live, including VIIRS CSVs):
  python3 scripts/fetch_wildfire_live.py -o data/layers/wildfire_live.geojson

Usage (offline — pass pre-downloaded VIIRS CSVs instead of fetching):
  python3 scripts/fetch_wildfire_live.py tmp/wildfire-data/*.csv -o output.geojson
"""

import argparse
import csv
import gzip
import io
import json
import os
import socket
import struct
import sys
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from geo_common import read_prev_feed_last_ok, run_sub_feed, write_live_feed

# GitHub-hosted runners sometimes have a broken/unreachable IPv6 route while
# IPv4 works fine; urllib picks whichever getaddrinfo() returns first, which
# is often the AAAA record, causing "Network is unreachable" (errno 101).
# Force IPv4-only resolution everywhere in this process.
_orig_getaddrinfo = socket.getaddrinfo


def _ipv4_only_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
    return _orig_getaddrinfo(host, port, socket.AF_INET, type, proto, flags)


socket.getaddrinfo = _ipv4_only_getaddrinfo

# ── WFIGS endpoints ───────────────────────────────────────────────────────────
NIFC_PERIMETERS_URL = (
    "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services"
    "/WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query"
    "?where=1%3D1"
    "&outFields=attr_IncidentName,attr_FireCause,attr_FireDiscoveryDateTime"
    ",attr_POOState,attr_IncidentSize,attr_PercentContained"
    ",poly_GISAcres,poly_PolygonDateTime,attr_IrwinID"
    ",attr_UniqueFireIdentifier,attr_IncidentTypeCategory,attr_CpxID,attr_CpxName"
    "&f=geojson&outSR=4326&orderByFields=OBJECTID&resultRecordCount=2000"
)

NIFC_INCIDENTS_URL = (
    "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services"
    "/WFIGS_Incident_Locations_Current/FeatureServer/0/query"
    "?where=1%3D1"
    "&outFields=UniqueFireIdentifier,IncidentName,IncidentTypeCategory"
    ",FireDiscoveryDateTime,PercentContained,IncidentSize,POOState,ModifiedOnDateTime_dt"
    ",IrwinID,CpxID,CpxName"
    "&f=geojson&outSR=4326&orderByFields=OBJECTID&resultRecordCount=2000"
)

# ── CWFIS (Canada) perimeter-estimate URL ─────────────────────────────────────
# Fire M3 burned-area estimate polygons (hotspot-derived, daily). The only
# national near-real-time Canadian perimeter feed. WFS 2.0, GeoJSON, CORS *,
# Open Government Licence – Canada. No incident name / containment / cause —
# these are estimated extents, not surveyed boundaries.
CWFIS_PERIMETERS_URL = (
    "https://cwfis.cfs.nrcan.gc.ca/geoserver/public/ows"
    "?service=WFS&version=2.0.0&request=GetFeature"
    "&typeNames=public:m3_polygons_current"
    "&outputFormat=application/json&srsName=EPSG:4326"
    "&count=1000"
)

# ── FIRMS VIIRS 24h CSV feeds (fetched when no CSV paths are given) ──────────
# Primary: the quota'd area API (5000 req/10min per key) when FIRMS_MAP_KEY is
# set — 'world' query per sensor for global satellite coverage.
# The API's day-range param is UTC-calendar-day granular, so we ask for 2 days
# and let read_viirs_csvs trim to a rolling 24 h.
FIRMS_API_URL = "https://firms.modaps.eosdis.nasa.gov/api/area/csv/{key}/{sensor}/world/2"

# Fallback: anonymous flat files (rate-limited for runner IPs under load —
# see docs/layers/wildfire-live.md). Global 24h CSV feeds for S-NPP and NOAA-20.
FIRMS_BASE = "https://firms.modaps.eosdis.nasa.gov/data/active_fire"
# Keyed by the sensor id the API uses for the same satellite.
VIIRS_URLS = {
    "VIIRS_SNPP_NRT": f"{FIRMS_BASE}/suomi-npp-viirs-c2/csv/SUOMI_VIIRS_C2_Global_24h.csv",
    "VIIRS_NOAA20_NRT": f"{FIRMS_BASE}/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Global_24h.csv",
}

# ── NOAA HMS smoke URL ────────────────────────────────────────────────────────
HMS_BASE_URL = (
    "https://satepsanone.nesdis.noaa.gov/pub/FIRE/web/HMS"
    "/Smoke_Polygons/Shapefile/{year}/{month}/hms_smoke{date}.zip"
)

# The file build_wildfire_line_index.py writes, when WILDFIRE_LINE_INDEX names no other.
LINE_INDEX = "/tmp/wildfire_line_index.json.gz"


# ── Shared helpers ────────────────────────────────────────────────────────────

def load_previous_features(filepath: str, feature_type: str, country: str | None = None) -> list[dict]:
    if not os.path.exists(filepath):
        return []
    try:
        if filepath.endswith(".gz"):
            with gzip.open(filepath, "rt", encoding="utf-8") as f:
                data = json.load(f)
        else:
            with open(filepath, "r", encoding="utf-8") as f:
                data = json.load(f)
        if data.get("sample"):  # invented fires, written by wildfire_samples.py
            return []
        res = []
        for feat in data.get("features", []):
            p = feat.get("properties", {})
            if p.get("_type") == feature_type:
                if country and p.get("country") != country:
                    continue
                res.append(feat)
        return res
    except Exception as e:
        print(f"  Failed reading previous {filepath}: {e}", file=sys.stderr)
        return []


def _epoch_ms_to_iso(ms: int | None) -> str | None:
    if ms is None:
        return None
    try:
        return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
    except Exception:
        return None


def _guid(value: str | None) -> str | None:
    """IRWIN id in the stored form (no braces, lower case), so records join on it."""
    return str(value or "").strip().strip("{}").lower() or None


def _parse_julian_dt(s: str) -> str | None:
    """Parse HMS Julian datetime '2026177 1200' (YYYYdoy HHMM) → ISO-8601 UTC."""
    s = s.strip()
    if len(s) < 7:
        return None
    try:
        year, doy = int(s[:4]), int(s[4:7])
        hhmm = s[8:12] if len(s) >= 12 else "0000"
        hh, mm = int(hhmm[:2]), int(hhmm[2:])
        dt = datetime(year, 1, 1, tzinfo=timezone.utc) + timedelta(days=doy - 1, hours=hh, minutes=mm)
        return dt.strftime("%Y-%m-%dT%H:%MZ")
    except Exception:
        return None


# ── VIIRS hotspots ────────────────────────────────────────────────────────────

def _parse_acq_dt(acq_date: str, acq_time: str) -> datetime | None:
    try:
        t = acq_time.zfill(4)
        return datetime.strptime(f"{acq_date} {t[:2]}:{t[2:]}", "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc)
    except Exception:
        return None


def _fetch_viirs_csv(url: str) -> str:
    # Retry like the old workflow curl (--retry 3): FIRMS drops connections
    # under load. Exhausted retries raise — hotspots are the core payload, so
    # the run must fail (and keep the last good file) rather than publish
    # a hotspot-free update.
    for attempt in range(2):
        try:
            with urllib.request.urlopen(url, timeout=20) as r:
                text = r.read().decode("utf-8")
            # FIRMS reports errors (bad key, over quota) as HTTP-200 text;
            # a truncated/HTML body must fail loudly, not parse as 0 rows.
            if not text.startswith("latitude"):
                raise ValueError(f"unexpected response: {text[:80]!r}")
            return text
        except Exception as e:
            if attempt == 1:
                raise
            print(f"  retrying {url} after {e}", file=sys.stderr)
    raise AssertionError("unreachable")


def _float_or_none(v) -> float | None:
    try:
        return float(v) if v else None
    except (TypeError, ValueError):
        return None


def read_viirs_csvs(csv_texts: dict[str, str], now: datetime) -> tuple[list[dict], dict[str, dict]]:
    """(hotspot features, per satellite file: rows kept and newest acquisition) from name -> CSV text."""
    seen: set[str] = set()
    features = []
    satellites = {}
    for name, text in csv_texts.items():
        first, newest = len(features), None
        for row in csv.DictReader(io.StringIO(text)):
            if (row.get("confidence") or "").lower() in ("l", "low"):
                continue
            # Skip rows with missing/junk coordinates instead of crashing the feed.
            try:
                lon, lat = float(row["longitude"]), float(row["latitude"])
            except (KeyError, TypeError, ValueError):
                continue
            key = f"{row['latitude']},{row['longitude']},{row.get('acq_date','')},{row.get('acq_time','')}"
            if key in seen:
                continue
            seen.add(key)
            acq_dt = _parse_acq_dt(row.get("acq_date", ""), row.get("acq_time", ""))
            age_hours = round((now - acq_dt).total_seconds() / 3600, 1) if acq_dt else None
            # Rolling 24 h window: the API path over-fetches (2 UTC days).
            if age_hours is not None and age_hours > 24:
                continue
            if acq_dt and (newest is None or acq_dt > newest):
                newest = acq_dt
            features.append({
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [lon, lat]},
                "properties": {
                    "_type": "hotspot",
                    "frp": _float_or_none(row.get("frp")),
                    "confidence": row.get("confidence"),
                    "satellite": row.get("satellite"),
                    "acq_date": row.get("acq_date"),
                    "acq_time": row.get("acq_time"),
                    "age_hours": age_hours,
                },
            })
        satellites[name] = {
            "rows": len(features) - first,
            "newest_utc": newest.strftime("%Y-%m-%dT%H:%MZ") if newest else None,
        }
    return features, satellites


# ── WFIGS perimeters ──────────────────────────────────────────────────────────

def _fetch_paginated(url: str) -> list[dict]:
    """All features of an ArcGIS query, page by page. ArcGIS reports errors as HTTP-200 JSON; one on any
    page raises, and the pages before it are dropped."""
    all_features: list[dict] = []
    offset = 0
    while True:
        with urllib.request.urlopen(url + f"&resultOffset={offset}", timeout=60) as r:
            data = json.load(r)
        feats = data.get("features")
        if "error" in data or feats is None:
            raise ValueError(f"no features in the reply at offset {offset}: {str(data.get('error', data))[:200]}")
        all_features.extend(feats)
        # The flag's place depends on the server: under "properties" or at the top level.
        more = data.get("exceededTransferLimit") or data.get("properties", {}).get("exceededTransferLimit")
        if not more:
            break
        if not feats:
            raise ValueError(f"empty page at offset {offset}, with more rows announced")
        offset += len(feats)  # a page may hold fewer than resultRecordCount
    return all_features


def _fetch_count(url: str) -> int | None:
    """The service's own row count for an ArcGIS query, or None when it gives none."""
    try:
        with urllib.request.urlopen(url.partition("&")[0] + "&returnCountOnly=true&f=json", timeout=60) as r:
            count = json.load(r).get("count")
        if type(count) is int:
            return count
        print("  no row count in the reply", file=sys.stderr)
    except Exception as e:
        print(f"  no row count: {e}", file=sys.stderr)
    return None


def _is_short(received: int, count: int | None) -> bool:
    """True when rows are missing: more than 2 and more than 1 % of the count, or all of them."""
    if not count:
        return False
    return not received or count - received > max(2, count / 100)


def _fetch_counted(url: str) -> tuple[list[dict], int | None]:
    """(rows, the service's count) of an ArcGIS query, asked for a second time when the rows are short."""
    count = None
    for _ in range(2):
        rows, latest = _fetch_paginated(url), _fetch_count(url)
        if latest is not None:  # else the first count still judges the second reply
            count = latest
        if not _is_short(len(rows), count):
            break
        print(f"  {len(rows)} rows received, count {count}", file=sys.stderr)
    return rows, count


def normalize_perimeter(f: dict) -> dict:
    p = f.get("properties") or {}
    return {
        "type": "Feature",
        "geometry": f.get("geometry"),
        "properties": {
            "_type": "perimeter",
            "country": "US",
            "name": p.get("attr_IncidentName"),
            "state": p.get("attr_POOState"),
            "cause": p.get("attr_FireCause"),
            "discovery_date": _epoch_ms_to_iso(p.get("attr_FireDiscoveryDateTime")),
            "pct_contained": p.get("attr_PercentContained"),
            "acres": p.get("attr_IncidentSize"),
            "gis_acres": p.get("poly_GISAcres"),
            "updated_dt": _epoch_ms_to_iso(p.get("poly_PolygonDateTime")),
            "irwin_id": _guid(p.get("attr_IrwinID")),
            "fire_id": p.get("attr_UniqueFireIdentifier"),
            "type_cat": p.get("attr_IncidentTypeCategory"),
            "cpx_id": _guid(p.get("attr_CpxID")),
            "cpx_name": p.get("attr_CpxName"),
        },
    }


# ── CWFIS perimeter estimates (Canada) ────────────────────────────────────────

def _fetch_wfs_paginated(url: str) -> list[dict]:
    """GeoServer WFS 2.0 pagination (startIndex), distinct from the ArcGIS
    resultOffset paging in _fetch_paginated."""
    all_features: list[dict] = []
    start = 0
    while True:
        with urllib.request.urlopen(url + f"&startIndex={start}", timeout=60) as r:
            data = json.load(r)
        feats = data.get("features", [])
        all_features.extend(feats)
        if len(feats) < 1000:  # matches &count=1000 in the URL
            break
        start += 1000
    return all_features


def normalize_cwfis_perimeter(f: dict) -> dict:
    """CWFIS Fire M3 estimate → perimeter feature. No name/cause/containment
    (estimated extent only); area is hectares → acres (×2.471)."""
    p = f.get("properties") or {}
    area_ha = p.get("area")
    acres = round(area_ha * 2.471, 1) if isinstance(area_ha, (int, float)) else None
    return {
        "type": "Feature",
        "geometry": f.get("geometry"),
        "properties": {
            "_type": "perimeter",
            "country": "CA",
            "name": None,            # CWFIS m3 estimates are unnamed
            "state": None,
            "cause": None,
            "discovery_date": p.get("firstdate"),  # already ISO-8601 UTC
            "pct_contained": None,
            "acres": acres,
            "gis_acres": acres,
            "updated_dt": p.get("lastdate"),
            "irwin_id": None,
            "hotspot_count": p.get("hcount"),
        },
    }


# ── WFIGS incidents ───────────────────────────────────────────────────────────

def normalize_incident(f: dict) -> dict:
    p = f.get("properties") or {}
    return {
        "type": "Feature",
        "geometry": f.get("geometry"),
        "properties": {
            "_type": "incident",
            "fire_id": p.get("UniqueFireIdentifier"),
            "name": p.get("IncidentName"),
            "type_cat": p.get("IncidentTypeCategory"),
            "state": p.get("POOState"),
            "discovery_dt": _epoch_ms_to_iso(p.get("FireDiscoveryDateTime")),
            "modified_dt": _epoch_ms_to_iso(p.get("ModifiedOnDateTime_dt")),
            "pct_contained": p.get("PercentContained"),
            "acres": p.get("IncidentSize"),
            "irwin_id": _guid(p.get("IrwinID")),
            "cpx_id": _guid(p.get("CpxID")),
            "cpx_name": p.get("CpxName"),
        },
    }


# ── NOAA HMS smoke (inline shapefile parser — no GDAL needed) ─────────────────

def _read_dbf(data: bytes) -> list[dict]:
    f = io.BytesIO(data)
    header = f.read(32)
    num_records = struct.unpack("<I", header[4:8])[0]
    header_size = struct.unpack("<H", header[8:10])[0]
    record_size = struct.unpack("<H", header[10:12])[0]
    fields: list[tuple[str, int]] = []
    while True:
        b = f.read(32)
        if not b or b[0] == 0x0D:
            break
        fields.append((b[:11].replace(b"\x00", b"").decode("ascii", "replace").strip(), b[16]))
    f.seek(header_size)
    records = []
    for _ in range(num_records):
        rec = f.read(record_size)
        if rec[0] == 0x2A:
            continue
        offset = 1
        row: dict = {}
        for name, size in fields:
            row[name] = rec[offset : offset + size].decode("latin1", "replace").strip()
            offset += size
        records.append(row)
    return records


def _read_shp(data: bytes) -> list[list[list[list[float]]]]:
    f = io.BytesIO(data)
    f.read(100)
    all_rings: list[list[list[list[float]]]] = []
    while True:
        rec_hdr = f.read(8)
        if len(rec_hdr) < 8:
            break
        content_len = struct.unpack(">I", rec_hdr[4:])[0] * 2
        content = f.read(content_len)
        shp_type = struct.unpack("<i", content[:4])[0]
        if shp_type == 0:
            all_rings.append([])
            continue
        if shp_type not in (5, 15, 25):
            all_rings.append([])
            continue
        num_parts = struct.unpack("<i", content[36:40])[0]
        num_points = struct.unpack("<i", content[40:44])[0]
        parts = list(struct.unpack(f"<{num_parts}i", content[44 : 44 + num_parts * 4]))
        pts_start = 44 + num_parts * 4
        points = [[round(x, 6), round(y, 6)]
                  for i in range(num_points)
                  for x, y in [struct.unpack("<dd", content[pts_start + i * 16 : pts_start + i * 16 + 16])]]
        rings: list[list[list[float]]] = []
        for i, start in enumerate(parts):
            end = parts[i + 1] if i + 1 < len(parts) else num_points
            rings.append(points[start:end])
        all_rings.append(rings)
    return all_rings


def fetch_hms_smoke() -> tuple[list[dict], str]:
    """Returns (features, status) — status: "ok" | "fallback-1d" | "fallback-2d" | "failed"."""
    now = datetime.now(timezone.utc)
    for delta in (0, 1, 2):
        dt = now - timedelta(days=delta)
        url = HMS_BASE_URL.format(year=dt.strftime("%Y"), month=dt.strftime("%m"), date=dt.strftime("%Y%m%d"))
        try:
            print(f"  Trying {url}", file=sys.stderr)
            with urllib.request.urlopen(url, timeout=60) as r:
                zip_bytes = r.read()
            with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
                names = z.namelist()
                shp_data = z.read(next(n for n in names if n.endswith(".shp")))
                dbf_data = z.read(next(n for n in names if n.endswith(".dbf")))
            records = _read_dbf(dbf_data)
            rings_list = _read_shp(shp_data)
            features = []
            for attr, rings in zip(records, rings_list):
                if not rings:
                    continue
                geom = ({"type": "Polygon", "coordinates": rings} if len(rings) == 1
                        else {"type": "MultiPolygon", "coordinates": [[r] for r in rings]})
                features.append({
                    "type": "Feature",
                    "geometry": geom,
                    "properties": {
                        "_type": "smoke",
                        "density": attr.get("Density", ""),
                        "satellite": attr.get("Satellite", ""),
                        "start_dt": _parse_julian_dt(attr.get("Start", "")),
                        "end_dt": _parse_julian_dt(attr.get("End", "")),
                    },
                })
            print(f"  {len(features)} smoke polygons from {dt.strftime('%Y-%m-%d')}", file=sys.stderr)
            if features:
                return features, ("ok" if delta == 0 else f"fallback-{delta}d")
            # empty (clear-sky or not-yet-posted day) — fall back to prior day
        except Exception as e:
            print(f"  {e}", file=sys.stderr)
    print("  WARNING: HMS smoke unavailable", file=sys.stderr)
    return [], "failed"


# ── Nearest power line ────────────────────────────────────────────────────────

def add_line_distances(features: list[dict]) -> tuple[str, str | None]:
    """Gives every perimeter and incident its near fields. Returns (feed_status of the step, date of the line data).

    Any failure of the step as a whole leaves each of them with near_result "failed" and without the near fields a
    carried feature brought along."""
    start = time.monotonic()
    try:
        # Imported here: these modules, shapely or the index may be missing where the feed itself can run.
        from wildfire_near import load_index, nearest
        from wildfire_near_fields import add_near
        index = load_index(os.environ.get("WILDFIRE_LINE_INDEX") or LINE_INDEX)
        status, lines_date = add_near(features, index, nearest), index.get("osm_date")
    except Exception as e:
        print(f"  WARNING: no distances to power lines ({type(e).__name__}: {e})", file=sys.stderr)
        status, lines_date = "failed", None
        for feat in features:
            p = feat["properties"]
            if p["_type"] in ("perimeter", "incident"):
                for name in [n for n in p if n.startswith("near_") or n == "heat_outside_utc"]:
                    del p[name]
                p["near_result"] = "failed"
    print(f"  lines: {status}, {time.monotonic() - start:.1f} s", file=sys.stderr)
    return status, lines_date


# ── Main ──────────────────────────────────────────────────────────────────────

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("viirs_csvs", nargs="*",
                    help="pre-downloaded FIRMS VIIRS CSVs; omit to fetch the live feeds")
    ap.add_argument("-o", "--output", required=True)
    args = ap.parse_args()

    now = datetime.now(timezone.utc)
    generated_utc = now.strftime("%Y-%m-%dT%H:%M:%SZ")

    def fetch_viirs_texts() -> dict[str, str]:
        if args.viirs_csvs:
            print("Reading local VIIRS CSVs…", file=sys.stderr)
            bases = [os.path.basename(p) for p in args.viirs_csvs]
            return {base if bases.count(base) == 1 else p: open(p, newline="").read()
                    for base, p in zip(bases, args.viirs_csvs)}
        key = os.environ.get("FIRMS_MAP_KEY")
        if key:
            print("Fetching FIRMS VIIRS CSVs (API)…", file=sys.stderr)
            try:
                with ThreadPoolExecutor(len(VIIRS_URLS)) as ex:
                    return dict(zip(VIIRS_URLS, ex.map(
                        lambda s: _fetch_viirs_csv(FIRMS_API_URL.format(key=key, sensor=s)),
                        VIIRS_URLS)))
            except Exception as e:
                # Bad/expired key or API outage — the flat files may still work.
                print(f"  WARNING: API failed ({e}); falling back to flat files", file=sys.stderr)
        print("Fetching FIRMS VIIRS CSVs (anonymous flat files)…", file=sys.stderr)
        with ThreadPoolExecutor(len(VIIRS_URLS)) as ex:
            return dict(zip(VIIRS_URLS, ex.map(_fetch_viirs_csv, VIIRS_URLS.values())))

    # The five feeds are independent I/O — fetch them concurrently; run time is
    # the slowest feed instead of the sum. Exceptions surface at .result(), so
    # each feed keeps exactly the error isolation it had when sequential.
    print("Fetching all feeds in parallel…", file=sys.stderr)
    with ThreadPoolExecutor(max_workers=5) as pool:
        f_viirs = pool.submit(fetch_viirs_texts)
        f_us_perims = pool.submit(_fetch_counted, NIFC_PERIMETERS_URL)
        f_ca_perims = pool.submit(lambda: (_fetch_wfs_paginated(CWFIS_PERIMETERS_URL), None))
        f_incidents = pool.submit(_fetch_counted, NIFC_INCIDENTS_URL)
        f_smoke = pool.submit(fetch_hms_smoke)

        # VIIRS hotspots are the core feed — a failure here fails the run
        # (workflow retries), same as before.
        hotspots, satellites = read_viirs_csvs(f_viirs.result(), now)
        print(f"  {len(hotspots)} hotspots", file=sys.stderr)

        # The other feeds keep their last good features on a bad pull, so one unavailable
        # source doesn't blank the whole hourly update.
        feed_status: dict[str, str] = {}
        prev_last_ok = read_prev_feed_last_ok(args.output)

        def carried(sub_feed: str, feature_type: str, country: str | None = None) -> list[dict]:
            features = load_previous_features(args.output, feature_type, country)
            for feat in features:
                p = feat["properties"]
                p.setdefault("fetched_utc", prev_last_ok.get(sub_feed))
                if "irwin_id" in p:  # a file from before the stored form holds it in braces
                    p["irwin_id"] = _guid(p["irwin_id"])
            return features

        replies: dict[str, dict] = {}

        def fires(sub_feed: str, future, normalize, feature_type: str, country: str | None = None) -> list[dict]:
            """A counted sub-feed's features. A short reply gives way to the previous features, and is
            used only when there are none."""
            replies[sub_feed] = {"rows": None, "count": None}
            short: list[dict] = []

            def fetch() -> tuple[list[dict], str]:
                rows, count = future.result()
                replies[sub_feed] = {"rows": len(rows), "count": count}
                features = [normalize(f) for f in rows if f.get("geometry")]
                unplaced = [normalize(f)["properties"] for f in rows if not f.get("geometry")]
                ids = [p.get(k) for p in unplaced for k in ("irwin_id", "fire_id")]
                ids = sorted({i for i in ids if isinstance(i, (str, int)) and str(i).strip()}, key=str)
                if ids:
                    replies[sub_feed]["without_geometry"] = ids
                if _is_short(len(rows), count):
                    short.extend(features)
                    return [], "degraded"
                # No features is a real answer only when the service counts none.
                return features, "ok" if features or count == 0 else "degraded"

            features = run_sub_feed(
                sub_feed, fetch, lambda: carried(sub_feed, feature_type, country) or short, feed_status)
            print(f"  {sub_feed}: rows {replies[sub_feed]['rows']}, count {replies[sub_feed]['count']}",
                  file=sys.stderr)
            return features

        perimeters = fires("perimeters_us", f_us_perims, normalize_perimeter, "perimeter", "US")
        perimeters += fires("perimeters_ca", f_ca_perims, normalize_cwfis_perimeter, "perimeter", "CA")
        incidents = fires("incidents", f_incidents, normalize_incident, "incident")
        smoke = run_sub_feed(
            "smoke", f_smoke.result,
            lambda: carried("smoke", "smoke"), feed_status)

    all_features = hotspots + perimeters + incidents + smoke
    for feat in all_features:
        feat["properties"]["generated_utc"] = generated_utc
    # Carried features already hold their own time; hotspots are never carried.
    for feat in perimeters + incidents + smoke:
        feat["properties"].setdefault("fetched_utc", generated_utc)
    feed_status["lines"], lines_date = add_line_distances(all_features)
    write_live_feed(args.output, {"type": "FeatureCollection", "features": all_features},
                    feed_status, generated_utc, satellites=satellites, replies=replies, lines_date=lines_date)
    print(
        f"Wrote {len(all_features)} features "
        f"({len(hotspots)} hotspots, {len(perimeters)} perimeters, "
        f"{len(incidents)} incidents, {len(smoke)} smoke) → {args.output}",
        file=sys.stderr,
    )


if __name__ == "__main__":
    main()
