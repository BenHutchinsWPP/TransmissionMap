"""Tests for build_wildfire_ahead.py, with a zone table of invented square outlines and miles worked by hand.

Fixture: scripts/fixtures/wildfire/alerts.geojson, an alert feed; its note says which alerts are hand-written.

Deps: stdlib only. No network.
"""
import contextlib
import gzip
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_wildfire_ahead as wa  # noqa: E402
from fetch_nws_alerts import curate  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "wildfire"
NOW = "2026-12-22T23:20:00Z"
FIELDS = ["alert_id", "product", "office", "starts_utc", "ends_utc", "issued_utc", "mi_200", "mi_500", "ba_miles",
          "states", "ba", "nerc"]


def square(x):
    return [[[x, 45], [x + 1, 45], [x + 1, 46], [x, 46], [x, 45]]]


def zone(x, mi_200=0, mi_500=0, ba=None, nerc=()):
    return {"mi_200": mi_200, "mi_500": mi_500, "ba": ba or {}, "nerc": list(nerc),
            "outline": {"type": "MultiPolygon", "coordinates": [square(x)]}}


TABLE = {"v": 1, "lines_date": "2026-08-01", "zones": {
    "fORZ001": zone(1, 500, 30, {"BPAT": 400, "PACW": 100}, ["WECC"]),
    "fWAZ002": zone(2, 280, 0, {"BPAT": 210, "PACW": 280, "AVA": 280}, ["WECC", "MRO"]),
    "fORZ003": zone(3),
    "zORZ001": zone(4, 7, 0, {"PGE": 7}, ["WECC"]),
}}


def alert(key="a", zones=(("fire", "ORZ001"),), event="Red Flag Warning", **more):
    return {"id": key, "event": event, "zones": [list(z) for z in zones], "fips": [], **more}


def feed(*zone_alerts, features=(), **more):
    return {"type": "FeatureCollection", "features": list(features), "zone_alerts": list(zone_alerts),
            "generated_utc": NOW, "feed_status": {"eccc": "ok"}, "feed_last_ok": {"eccc": NOW}, **more}


def rows(*zone_alerts, **more):
    return wa.ahead(feed(*zone_alerts, **more), TABLE)["features"]


def only(*zone_alerts, **more):
    (row,) = rows(*zone_alerts, **more)
    return row


def ids(features):
    return [f["properties"]["alert_id"] for f in features]


def parts(*xs):
    return {"type": "MultiPolygon", "coordinates": [square(x) for x in xs]}


def not_counted(test, p):
    for field in ("mi_200", "mi_500", "ba_miles", "ba", "nerc"):
        test.assertIsNone(p[field], field)


class TestRow(unittest.TestCase):
    def test_two_zones(self):
        row = only(alert(zones=[("fire", "WAZ002"), ("fire", "ORZ001")], senderName="NWS Medford OR",
                         onset="2026-12-23T06:00:00-06:00", ends="2026-12-23T18:00:00-06:00",
                         sent="2026-12-22T12:48:00-06:00"))
        self.assertEqual(row["properties"], {
            "alert_id": "a", "product": "Red Flag Warning", "office": "NWS Medford",
            "starts_utc": "2026-12-23T12:00:00Z", "ends_utc": "2026-12-24T00:00:00Z",
            "issued_utc": "2026-12-22T18:48:00Z", "mi_200": 780, "mi_500": 30,
            "ba_miles": "BPAT 610, PACW 380, AVA 280", "states": "|OR|WA|", "ba": "|AVA|BPAT|PACW|",
            "nerc": "|MRO|WECC|"})
        self.assertEqual(row["geometry"], parts(2, 1))

    def test_one_unknown_zone(self):
        row = only(alert(zones=[("fire", "ORZ001"), ("fire", "IDZ009")]))
        not_counted(self, row["properties"])
        self.assertEqual(row["properties"]["states"], "|ID|OR|")
        self.assertEqual(row["geometry"], parts(1))

    def test_no_zone_known(self):
        row = only(alert(zones=[("fire", "IDZ009")]))
        not_counted(self, row["properties"])
        self.assertIsNone(row["geometry"])

    def test_own_polygon(self):
        polygon = {"type": "Polygon", "coordinates": square(9)}
        row = only(features=[{"type": "Feature", "geometry": polygon, "properties": alert("p", zones=[])}])
        not_counted(self, row["properties"])
        self.assertIsNone(row["properties"]["states"])
        self.assertEqual(row["geometry"], polygon)

    def test_zones_without_lines(self):
        p = only(alert(zones=[("fire", "ORZ003")]))["properties"]
        self.assertEqual((p["mi_200"], p["mi_500"], p["ba_miles"], p["ba"], p["nerc"]), (0, 0, None, None, None))

    def test_which_zones(self):
        both = only(alert(zones=[("forecast", "ORZ001"), ("fire", "ORZ001")]))
        self.assertEqual((both["properties"]["mi_200"], both["geometry"]), (500, parts(1)))
        forecast = only(alert(zones=[("forecast", "ORZ001"), ("marine", "PZZ100")]))
        self.assertEqual((forecast["properties"]["mi_200"], forecast["geometry"]), (7, parts(4)))
        twice = only(alert(zones=[("fire", "ORZ001"), ("fire", "ORZ001")]))
        self.assertEqual((twice["properties"]["mi_200"], twice["geometry"]), (500, parts(1)))

    def test_no_usable_zone(self):
        for zones in ([], [("marine", "PZZ100")]):
            row = only(alert(zones=zones, fips=["41029"]))
            not_counted(self, row["properties"])
            self.assertIsNone(row["properties"]["states"])
            self.assertIsNone(row["geometry"])

    def test_offices(self):
        for name, office in (("NWS Medford OR", "NWS Medford"), ("NWS Quad Cities IA IL", "NWS Quad Cities"),
                             ("NWS Houston/Galveston TX", "NWS Houston/Galveston"), (None, None)):
            self.assertEqual(only(alert(senderName=name))["properties"]["office"], office)


class TestEnds(unittest.TestCase):
    def test_ended(self):
        past, future = "2026-12-22T23:00:00Z", "2026-12-23T01:00:00Z"
        self.assertEqual(rows(alert(ends=past)), [])
        self.assertEqual(rows(alert(ends=None, expires=past)), [])
        self.assertEqual(rows(alert(ends=NOW)), [])
        self.assertEqual(only(alert(ends=future, expires=past))["properties"]["ends_utc"], future)

    def test_other_time_zone(self):
        # 23:00 UTC, with text that sorts after NOW's; and 00:20 UTC the next day, with text that sorts before.
        self.assertEqual(rows(alert(ends="2026-12-23T08:00:00+09:00")), [])
        self.assertEqual(only(alert(ends="2026-12-22T18:20:00-06:00"))["properties"]["ends_utc"],
                         "2026-12-23T00:20:00Z")

    def test_no_readable_end(self):
        for ends in (None, "soon"):
            self.assertIsNone(only(alert(ends=ends))["properties"]["ends_utc"])


class TestFile(unittest.TestCase):
    def fixture(self):
        return json.loads((FIXTURES / "alerts.geojson").read_text(encoding="utf-8"))

    def test_fixture_holds_what_curate_gives(self):
        raw = json.loads((FIXTURES / "nws-fire-alerts.json").read_text(encoding="utf-8"))["features"]
        with contextlib.redirect_stderr(io.StringIO()):
            zone_alerts = curate(raw, NOW)[1]
        self.assertEqual(len(zone_alerts), 2)
        self.assertEqual(self.fixture()["zone_alerts"][:2], zone_alerts)

    def test_fixture_rows(self):
        features = wa.ahead(self.fixture(), TABLE)["features"]
        self.assertEqual([f["properties"]["product"] for f in features],
                         ["Red Flag Warning", "Red Flag Warning", "Fire Weather Watch"])
        self.assertIn("hand-polygon-warning", ids(features))

    def test_no_fire_alert(self):
        quiet = feed(alert(event="Winter Storm Warning"))
        self.assertEqual(wa.ahead(quiet, TABLE)["features"], [])
        del quiet["zone_alerts"]
        self.assertEqual(wa.ahead(quiet, TABLE)["features"], [])

    def test_order_and_repeated_id(self):
        watch = "Fire Weather Watch"
        late, soon = "2026-12-24T00:00:00Z", "2026-12-23T00:00:00Z"
        features = rows(
            alert("watch", zones=[("fire", "ORZ001"), ("fire", "WAZ002")], event=watch),
            alert("unknown", zones=[("fire", "IDZ009")]),
            alert("none", zones=[("fire", "ORZ003")]),
            alert("no-start", zones=[("forecast", "ORZ001")]),
            alert("late", zones=[("forecast", "ORZ001")], onset=late),
            alert("soon-b", zones=[("forecast", "ORZ001")], onset=soon),
            alert("soon-a", zones=[("forecast", "ORZ001")], onset=soon),
            alert("most"), alert("most"))
        self.assertEqual(ids(features), ["most", "soon-a", "soon-b", "late", "no-start", "none", "unknown", "watch"])

    def test_alerts_without_an_id(self):
        self.assertEqual(ids(rows(alert(None), alert(None))), [None, None])

    def test_not_counted_after_zero(self):
        features = rows(alert("a-unknown", zones=[("fire", "IDZ009")]), alert("b-none", zones=[("fire", "ORZ003")]))
        self.assertEqual(ids(features), ["b-none", "a-unknown"])

    def test_top_level(self):
        content = wa.ahead(feed(alert()), TABLE)
        self.assertEqual(list(content), ["type", "features", "generated_utc", "feed_status", "feed_last_ok",
                                         "lines_date"])
        self.assertEqual((content["generated_utc"], content["feed_status"], content["feed_last_ok"],
                          content["lines_date"]), (NOW, {"eccc": "ok"}, {"eccc": NOW}, "2026-08-01"))
        self.assertEqual(list(content["features"][0]["properties"]), FIELDS)
        self.assertNotIn("id", content["features"][0])
        self.assertIs(wa.ahead(feed(sample=True), TABLE)["sample"], True)

    def test_bad_inputs(self):
        for bad in ({"features": []}, {"generated_utc": NOW}, {"generated_utc": NOW, "features": None}):
            with self.assertRaises(ValueError):
                wa.ahead(bad, TABLE)
        for table in ({}, {"zones": []}):
            with self.assertRaises(ValueError):
                wa.ahead(feed(), table)

    def test_main(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            (tmp / "zones.json.gz").write_bytes(gzip.compress(json.dumps(TABLE).encode()))
            (tmp / "feed.geojson.gz").write_bytes(gzip.compress(json.dumps(self.fixture()).encode()))
            written = []
            for name, source in (("a.gz", FIXTURES / "alerts.geojson"), ("b.gz", tmp / "feed.geojson.gz")):
                err = io.StringIO()
                with contextlib.redirect_stderr(err):
                    wa.main(["--feed", str(source), "--zone-miles", str(tmp / "zones.json.gz"), "-o", str(tmp / name)])
                self.assertEqual(err.getvalue(), "wildfire ahead: 2 warnings, 1 watches, 0 ended, "
                                 "3 not counted, 2 without a shape\n")
                written.append((tmp / name).read_bytes())
            self.assertEqual(written[0], written[1])


if __name__ == "__main__":
    unittest.main()
