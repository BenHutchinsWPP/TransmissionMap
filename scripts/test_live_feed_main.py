"""Golden outputs of main() in fetch_wildfire_live.py and fetch_nws_alerts.py: each case runs main() over canned
replies (and, for most, a previous output file) and compares the whole output text with a file in
fixtures/live_feeds/ (unpacked text for a .gz output). The tables here state feed_status, feed_last_ok and the
number of features carried from the previous file by hand, from the scripts' documented rules.
TestWildfirePaging has no goldens: it reads several pages from a fake layer and states the result by hand.
WILDFIRE_LINE_INDEX names a file that does not exist, so every fire here has near_result "failed".

Faked: urllib.request.urlopen (replies keyed by URL substring), the script's datetime (fixed instant),
time.sleep, sys.argv, the FIRMS_MAP_KEY and GITHUB_ACTIONS variables, and for NWS also shapely and the zone keys.

Rewrite the goldens with:
  LIVE_FEED_UPDATE_GOLDEN=1 python3 -S -m unittest discover -s scripts -p "test_live_feed_main.py"
"""
import contextlib
import difflib
import gzip
import io
import json
import os
import struct
import sys
import tempfile
import threading
import types
import unittest
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

import fetch_nws_alerts
import fetch_wildfire_live

GOLDENS = Path(__file__).parent / "fixtures" / "live_feeds"
UPDATE = os.environ.get("LIVE_FEED_UPDATE_GOLDEN") == "1"
INSTANT = datetime(2026, 7, 16, 12, 0, tzinfo=timezone.utc)
NOW = "2026-07-16T12:00:00Z"
OLD = "2026-07-15T09:00:00Z"
# Last good pull of each sub-feed, as the previous file records it.
P_US, P_CA, P_INC, P_SMOKE, P_ECCC = (f"2026-07-15T0{n}:00:00Z" for n in range(1, 6))
FAIL = urllib.error.URLError("canned failure")


class FrozenDatetime(datetime):
    @classmethod
    def now(cls, tz=None):
        return INSTANT.astimezone(tz)


def point(lon, lat):
    return {"type": "Point", "coordinates": [lon, lat]}


def square(x, y):
    return {"type": "Polygon", "coordinates": [[[x, y], [x + 1, y], [x + 1, y + 1], [x, y]]]}


def feature(geometry, **properties):
    return {"type": "Feature", "geometry": geometry, "properties": properties}


def reply(*features):
    return json.dumps({"type": "FeatureCollection", "features": features}).encode()


ERROR_BODY = json.dumps({"error": {"code": 400, "message": "canned error", "details": []}}).encode()


def paged(features, flag="properties", first=None, later=None, count=None):
    """An ArcGIS layer that answers resultOffset with at most two features and says under `flag` ("properties"
    or "top") whether more follow. `first` and `later` replace the reply at offset 0 and at any other offset.
    `count` is what returnCountOnly answers (an int, or a whole reply), by default the number of features."""
    def answer(url):
        if "returnCountOnly=true" in url:
            total = len(features) if count is None else count
            return json.dumps({"count": total}).encode() if isinstance(total, int) else total
        offset = int(url.rpartition("resultOffset=")[2])
        replacement = later if offset else first
        if replacement is not None:
            return replacement
        body = {"type": "FeatureCollection", "features": features[offset:offset + 2]}
        if offset + 2 < len(features):
            more = {"exceededTransferLimit": True}
            body.update({"properties": more} if flag == "properties" else more)
        return json.dumps(body).encode()
    return answer


def viirs(*rows):
    return "\n".join(["latitude,longitude,acq_date,acq_time,confidence,frp,satellite", *rows, ""]).encode()


def hms_zip(*polygons):
    """An HMS smoke archive from (density, satellite, west, south) tuples, one square polygon each."""
    fields = [("Density", 10), ("Satellite", 10), ("Start", 12), ("End", 12)]
    header = bytearray(32)
    header[4:12] = struct.pack("<IHH", len(polygons), 32 + 32 * len(fields) + 1, 1 + sum(n for _, n in fields))
    dbf = bytes(header) + b"".join(
        name.encode().ljust(11, b"\0") + b"C" + bytes(4) + bytes([size]) + bytes(15) for name, size in fields
    ) + b"\r"
    shp = bytes(100)
    for number, (density, satellite, x, y) in enumerate(polygons, 1):
        values = [density, satellite, "2026197 1000", "2026197 1130"]
        dbf += b" " + b"".join(v.encode().ljust(size) for v, (_, size) in zip(values, fields))
        ring = square(x, y)["coordinates"][0]
        content = struct.pack("<i4d3i", 5, x, y, x + 1, y + 1, 1, len(ring), 0)
        content += b"".join(struct.pack("<dd", *p) for p in ring)
        shp += struct.pack(">II", number, len(content) // 2) + content
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr("smoke.shp", shp)
        z.writestr("smoke.dbf", dbf)
    return out.getvalue()


# ── Wildfire ──────────────────────────────────────────────────────────────────

SNPP, NOAA20 = "suomi-npp-viirs", "noaa-20-viirs"
US, CA, INC = "Interagency_Perimeters_Current", "cwfis.cfs", "Incident_Locations_Current"
DAY0, DAY1, DAY2 = "hms_smoke20260716", "hms_smoke20260715", "hms_smoke20260714"

WILDFIRE_GOOD = {
    SNPP: viirs("34.05,-118.25,2026-07-16,0100,n,12.5,N"),
    NOAA20: viirs("49.5,-120.5,2026-07-16,0930,h,40.1,1"),
    US: paged([
        feature(square(-118, 34), attr_IncidentName="Alder", attr_POOState="US-CA", attr_IncidentSize=120,
                attr_FireDiscoveryDateTime=1784000000000, poly_PolygonDateTime=1784100000000),
        feature(square(-105, 39), attr_IncidentName="Birch", attr_PercentContained=35, poly_GISAcres=88.5),
    ]),
    CA: reply(feature(square(-120, 50), area=100, hcount=7, firstdate="2026-07-14T00:00:00Z",
                      lastdate="2026-07-16T00:00:00Z")),
    INC: paged([feature(point(-111, 45), UniqueFireIdentifier="2026-MT-1", IncidentName="Cedar",
                        IncidentTypeCategory="WF", ModifiedOnDateTime_dt=1784190000000)]),
    DAY0: hms_zip(("Light", "GOES-EAST", -100, 40), ("Heavy", "GOES-WEST", -125, 42)),
}

PREVIOUS_WILDFIRE = {
    "type": "FeatureCollection",
    "features": [
        feature(square(-117, 33), _type="perimeter", country="US", name="prev-us-1", generated_utc=OLD,
                feed_status={"perimeters_us": "ok", "smoke": "fallback-2d"}),
        feature(square(-116, 33), _type="perimeter", country="US", name="prev-us-2", generated_utc=OLD),
        feature(square(-115, 52), _type="perimeter", country="CA", name="prev-ca", generated_utc=OLD),
        feature(point(-114, 46), _type="incident", name="prev-incident", generated_utc=OLD),
        feature(square(-113, 41), _type="smoke", name="prev-smoke", generated_utc=OLD),
        feature(point(-112, 36), _type="hotspot", name="prev-hotspot", generated_utc=OLD),
    ],
    "feed_last_ok": {"perimeters_us": P_US, "perimeters_ca": P_CA, "incidents": P_INC, "smoke": P_SMOKE},
}

NO_SMOKE = {DAY0: FAIL, DAY1: FAIL, DAY2: FAIL}
ALL_FAIL = {**WILDFIRE_GOOD, US: FAIL, CA: FAIL, INC: FAIL, **NO_SMOKE}
NO_FEATURES = {SNPP: viirs(), NOAA20: viirs(), US: reply(), CA: reply(), INC: reply(),
               DAY0: hms_zip(), DAY1: hms_zip(), DAY2: hms_zip()}
ALL_OK = ("ok", "ok", "ok", "ok")
ALL_NOW = (NOW, NOW, NOW, NOW)
ALL_FAILED = ("failed", "failed", "failed", "failed")
ALL_OLD = (P_US, P_CA, P_INC, P_SMOKE)

# name, replies, has a previous file, then per (perimeters_us, perimeters_ca, incidents, smoke):
# feed_status, feed_last_ok; then the number of carried features.
WILDFIRE_CASES = [
    ("good", WILDFIRE_GOOD, True, ALL_OK, ALL_NOW, 0),
    ("us-fail", {**WILDFIRE_GOOD, US: FAIL}, True,
     ("failed", "ok", "ok", "ok"), (P_US, NOW, NOW, NOW), 2),
    ("us-empty", {**WILDFIRE_GOOD, US: reply()}, True,
     ("degraded", "ok", "ok", "ok"), (P_US, NOW, NOW, NOW), 2),
    ("ca-fail", {**WILDFIRE_GOOD, CA: FAIL}, True,
     ("ok", "failed", "ok", "ok"), (NOW, P_CA, NOW, NOW), 1),
    ("ca-empty", {**WILDFIRE_GOOD, CA: reply()}, True,
     ("ok", "degraded", "ok", "ok"), (NOW, P_CA, NOW, NOW), 1),
    ("incidents-fail", {**WILDFIRE_GOOD, INC: FAIL}, True,
     ("ok", "ok", "failed", "ok"), (NOW, NOW, P_INC, NOW), 1),
    ("incidents-empty", {**WILDFIRE_GOOD, INC: reply()}, True,
     ("ok", "ok", "degraded", "ok"), (NOW, NOW, P_INC, NOW), 1),
    ("smoke-day-before", {**WILDFIRE_GOOD, DAY0: FAIL, DAY1: hms_zip(("Medium", "GOES-EAST", -90, 45))}, True,
     ("ok", "ok", "ok", "fallback-1d"), ALL_NOW, 0),
    ("smoke-fail", {**WILDFIRE_GOOD, **NO_SMOKE}, True,
     ("ok", "ok", "ok", "failed"), (NOW, NOW, NOW, P_SMOKE), 1),
    ("all-fail", ALL_FAIL, True, ALL_FAILED, ALL_OLD, 5),
    ("all-fail-no-previous", ALL_FAIL, False, ALL_FAILED, (None, None, None, None), 0),
    ("no-features", NO_FEATURES, False,
     ("degraded", "degraded", "degraded", "failed"), (None, None, None, None), 0),
    ("all-fail-gz", ALL_FAIL, True, ALL_FAILED, ALL_OLD, 5),
]

# ── NWS / ECCC ────────────────────────────────────────────────────────────────

NWS, ECCC = "api.weather.gov/alerts/active", "api.weather.gc.ca"

US_POLYGON = feature(square(-97.123456, 32), event="Tornado Warning", severity="Extreme", id="us-polygon",
                     expires="2026-07-16T13:00:00Z")
US_ZONE = feature(None, event="Heat Advisory", id="us-zone", geocode={"SAME": ["048201"]},
                  affectedZones=["https://api.weather.gov/zones/forecast/TXZ211"])
US_NOT_CURATED = feature(None, event="Small Craft Advisory", id="us-not-curated")


def eccc_alert(alert_id, name, kind, area, geometry):
    return feature(geometry, id=alert_id, alert_name_en=name, alert_type=kind, feature_name_en=area,
                   status_en="issued", expiration_datetime="2026-07-16T18:00:00Z")


NWS_GOOD = {
    NWS: reply(US_POLYGON, US_ZONE),
    ECCC: reply(
        eccc_alert("ca-new-1", "heat warning", "warning", "Ottawa", square(-76, 45)),
        eccc_alert("ca-new-2", "tornado watch", "watch", "Regina", square(-105, 50)),
    ),
}

PREVIOUS_NWS = {
    "type": "FeatureCollection",
    "features": [
        feature(square(-80, 30), id="prev-us", country="US", generated_utc=OLD),
        feature(square(-75, 46), id="prev-ca-1", country="CA", generated_utc=OLD, feed_status={"eccc": "ok"}),
        feature(square(-66, 47), id="prev-ca-2", country="CA", generated_utc=OLD),
    ],
    "feed_last_ok": {"eccc": P_ECCC},
}

# name, replies, has a previous file, eccc feed_status, eccc feed_last_ok, number of carried features
NWS_CASES = [
    ("good", NWS_GOOD, True, "ok", NOW, 0),
    ("eccc-empty", {**NWS_GOOD, ECCC: reply()}, True, "ok", NOW, 0),
    ("no-features", {NWS: reply(US_NOT_CURATED), ECCC: reply()}, True, "ok", NOW, 0),
    ("eccc-fail-no-previous", {**NWS_GOOD, ECCC: FAIL}, False, "failed", None, 0),
    ("eccc-fail-previous", {**NWS_GOOD, ECCC: FAIL}, True, "failed", P_ECCC, 2),
    ("eccc-fail-no-us-polygon", {NWS: reply(US_ZONE), ECCC: FAIL}, True, "failed", P_ECCC, 2),
    # A .gz previous file gives its feed_last_ok; its features are not read.
    ("eccc-fail-gz", {**NWS_GOOD, ECCC: FAIL}, True, "failed", P_ECCC, 0),
]


class MainRun(unittest.TestCase):
    def run_main(self, module, replies, previous, suffix=".geojson"):
        """Run module.main() over `replies`; returns (exception or None, file bytes before, file bytes after)."""
        served, unknown, lock = set(), [], threading.Lock()

        def urlopen(request, timeout=None):
            url = request if isinstance(request, str) else request.full_url
            keys = [k for k in replies if k in url]
            with lock:
                if len(keys) != 1:
                    unknown.append(url)
                    raise urllib.error.URLError(f"no single canned reply for {url}")
                served.add(keys[0])
            canned = replies[keys[0]]
            if callable(canned):
                canned = canned(url)
            if isinstance(canned, Exception):
                raise canned
            return io.BytesIO(canned)

        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / f"out{suffix}"
            if previous:
                opener = gzip.open if suffix.endswith(".gz") else open
                with opener(out, "wt", encoding="utf-8") as f:
                    json.dump(previous, f)
            before = out.read_bytes() if previous else None
            error = None
            with (
                mock.patch("urllib.request.urlopen", urlopen),
                mock.patch("time.sleep"),
                mock.patch.object(module, "datetime", FrozenDatetime),
                mock.patch.object(sys, "argv", [module.__name__, "-o", str(out)]),
                mock.patch.dict(os.environ),
                contextlib.redirect_stdout(io.StringIO()),
                contextlib.redirect_stderr(io.StringIO()),
            ):
                os.environ.pop("FIRMS_MAP_KEY", None)
                os.environ.pop("GITHUB_ACTIONS", None)
                os.environ["WILDFIRE_LINE_INDEX"] = str(Path(tmp) / "no-index.json.gz")
                try:
                    module.main()
                except (SystemExit, urllib.error.URLError) as e:
                    error = e
            after = out.read_bytes() if out.exists() else None
        self.assertEqual(unknown, [], "URLs without a canned reply")
        self.assertEqual(served, set(replies), "canned replies not all requested")
        return error, before, after

    def check_case(self, module, name, replies, previous, status, last_ok, carried, key):
        suffix = ".geojson.gz" if name.endswith("-gz") else ".geojson"
        error, _, after = self.run_main(module, replies, previous, suffix)
        self.assertIsNone(error)
        text = (gzip.decompress(after) if suffix.endswith(".gz") else after).decode("utf-8")
        out = json.loads(text)
        self.assertEqual(out["feed_status"], status)
        self.assertEqual(out["feed_last_ok"], last_ok)
        names = [f["properties"].get(key) or "" for f in out["features"]]
        self.assertEqual(sum(n.startswith("prev-") for n in names), carried)
        path = GOLDENS / f"{module.__name__.split('_')[1]}-{name}.geojson"
        if UPDATE:
            GOLDENS.mkdir(parents=True, exist_ok=True)
            path.write_bytes(text.encode("utf-8"))
            return
        self.assertTrue(path.exists(), f"missing golden {path.name}; rewrite with LIVE_FEED_UPDATE_GOLDEN=1")
        golden = path.read_bytes().decode("utf-8")
        if text != golden:
            lines = [json.dumps(json.loads(t), indent=1).splitlines() for t in (golden, text)]
            diff = "\n".join(list(difflib.unified_diff(*lines, "golden", "output", lineterm=""))[:40])
            self.fail(f"output differs from {path.name}; if intended, rewrite with LIVE_FEED_UPDATE_GOLDEN=1\n"
                      f"{diff or '(same indented JSON: the difference is in the compact text)'}")


class TestWildfireMain(MainRun):
    def test_cases(self):
        feeds = ("perimeters_us", "perimeters_ca", "incidents", "smoke")
        for name, replies, has_previous, status, last_ok, carried in WILDFIRE_CASES:
            with self.subTest(name):
                self.check_case(
                    fetch_wildfire_live, name, replies, PREVIOUS_WILDFIRE if has_previous else None,
                    {**dict(zip(feeds, status)), "lines": "failed"}, {**dict(zip(feeds, last_ok)), "lines": None},
                    carried, "name",
                )

    def test_viirs_failure_raises_and_keeps_the_file(self):
        # The second file: Executor.map may cancel the requests after a failed one before they start.
        replies = {**WILDFIRE_GOOD, NOAA20: FAIL}
        error, before, after = self.run_main(fetch_wildfire_live, replies, PREVIOUS_WILDFIRE)
        self.assertIsInstance(error, urllib.error.URLError)
        self.assertEqual(after, before)


class TestWildfirePaging(MainRun):
    """The two WFIGS sub-feeds are read to the last page, or fail as a whole."""

    NAMES = [f"fire-{n}" for n in range(5)]
    # sub-feed, URL key, name field, _type, names in the previous file, their feed_last_ok
    FEEDS = [
        ("perimeters_us", US, "attr_IncidentName", "perimeter", ["prev-us-1", "prev-us-2"], P_US),
        ("incidents", INC, "IncidentName", "incident", ["prev-incident"], P_INC),
    ]

    def check(self, status, **layer):
        for feed, key, field, kind, kept, kept_ok in self.FEEDS:
            features = [feature(square(-110 + n, 40), **{field: name}) for n, name in enumerate(self.NAMES)]
            replies = {**WILDFIRE_GOOD, key: paged(features, **layer)}
            for previous in (PREVIOUS_WILDFIRE, None):
                with self.subTest(feed=feed, previous=previous is not None):
                    error, _, after = self.run_main(fetch_wildfire_live, replies, previous)
                    self.assertIsNone(error)
                    out = json.loads(after)
                    names = [f["properties"]["name"] for f in out["features"]
                             if f["properties"]["_type"] == kind and f["properties"].get("country") != "CA"]
                    if status == "ok":
                        last_ok, expected = NOW, self.NAMES
                    else:
                        last_ok, expected = (kept_ok, kept) if previous else (None, [])
                    self.assertEqual((out["feed_status"][feed], out["feed_last_ok"][feed], names),
                                     (status, last_ok, expected))

    def test_error_body_on_the_first_page(self):
        self.check("failed", first=ERROR_BODY)

    def test_error_body_on_a_later_page(self):
        self.check("failed", later=ERROR_BODY)

    def test_pages_shorter_than_asked_for(self):
        self.check("ok")

    def test_more_flag_at_the_top_level(self):
        self.check("ok", flag="top")

    def test_failure_on_a_page_behind_the_top_level_flag(self):
        self.check("failed", flag="top", later=FAIL)


class TestNwsMain(MainRun):
    def setUp(self):
        shapely = types.ModuleType("shapely")
        geometry = types.ModuleType("shapely.geometry")
        geometry.shape = lambda g: types.SimpleNamespace(geo=g, simplify=lambda tol, preserve_topology: (
            types.SimpleNamespace(geo=g)))
        geometry.mapping = lambda shaped: shaped.geo
        shapely.geometry = geometry
        for patch in (
            mock.patch.dict(sys.modules, {"shapely": shapely, "shapely.geometry": geometry}),
            mock.patch.object(fetch_nws_alerts, "_load_zone_keys", lambda: {"zTXZ211"}),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def test_cases(self):
        for name, replies, has_previous, status, last_ok, carried in NWS_CASES:
            with self.subTest(name):
                self.check_case(
                    fetch_nws_alerts, name, replies, PREVIOUS_NWS if has_previous else None,
                    {"eccc": status}, {"eccc": last_ok}, carried, "id",
                )

    def test_nws_failure_exits_and_keeps_the_file(self):
        error, before, after = self.run_main(fetch_nws_alerts, {NWS: FAIL}, PREVIOUS_NWS)
        self.assertIsInstance(error, SystemExit)
        self.assertEqual(error.code, 1)
        self.assertEqual(after, before)


class TestGoldenFolder(unittest.TestCase):
    def test_every_golden_has_a_case(self):
        names = {f"wildfire-{case[0]}.geojson" for case in WILDFIRE_CASES}
        names |= {f"nws-{case[0]}.geojson" for case in NWS_CASES}
        self.assertEqual({p.name for p in GOLDENS.glob("*")} - names, set())


if __name__ == "__main__":
    unittest.main()
