"""Tests for wildfire_snapshot.py: which records and fields a snapshot keeps, its name and its bytes.

Fixtures in fixtures/wildfire/: feed-records.geojson holds 14 records of a real wildfire feed file of 2026-12-22;
nws-fire-alerts.json is an NWS reply with one Red Flag Warning and one Fire Weather Watch, neither with a geometry.
"""
import contextlib
import copy
import gzip
import io
import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

# The venv line of `make test-pipeline` runs this file from the repo root.
sys.path.insert(0, str(Path(__file__).parent))

import fetch_nws_alerts
import fetch_wildfire_live
import wildfire_snapshot
from wildfire_snapshot import ALERT_PROPS, FIRE_PROPS, snapshot, snapshot_path, write_snapshot

FIXTURES = Path(__file__).parent / "fixtures" / "wildfire"
GENERATED = "2026-12-22T23:07:49Z"


def fire_feed():
    return json.loads((FIXTURES / "feed-records.geojson").read_text(encoding="utf-8"))


def alert_feed():
    """The alert feed file fetch_nws_alerts.py makes of the fixture, one of its two alerts given a polygon."""
    reply = json.loads((FIXTURES / "nws-fire-alerts.json").read_text(encoding="utf-8"))["features"]
    polygon = copy.deepcopy(next(f for f in reply if f["properties"]["event"] == "Fire Weather Watch"))
    polygon["properties"]["id"] = "watch-with-polygon"
    polygon["geometry"] = {"type": "Polygon", "coordinates": [[[-98, 27], [-97, 27], [-97, 28], [-98, 27]]]}
    heat = copy.deepcopy(reply[0])
    heat["properties"].update(event="Heat Advisory", id="heat-zone")
    tornado = copy.deepcopy(polygon)
    tornado["properties"].update(event="Tornado Warning", id="tornado-polygon")
    with mock.patch.object(fetch_nws_alerts, "_load_zone_keys", lambda: None):
        kept, zone_alerts, *_ = fetch_nws_alerts.curate([*reply, polygon, heat, tornado], GENERATED)
    return {
        "type": "FeatureCollection", "features": kept, "zone_alerts": zone_alerts, "generated_utc": GENERATED,
        "feed_status": {"eccc": "ok"}, "feed_last_ok": {"eccc": GENERATED}, "stats": {"fetched": 5},
    }


def kinds(content):
    return [f["properties"]["_type"] for f in content["features"]]


class TestFires(unittest.TestCase):
    def test_kept_records(self):
        kind, content = snapshot(fire_feed())
        self.assertEqual(kind, "fires")
        self.assertEqual(kinds(content), ["hotspot"] * 3 + ["perimeter"] * 5 + ["incident"] * 3)

    def test_heat_outside_north_america_is_dropped(self):
        places = {
            "Hawaii": (-155.3, 19.4), "New Jersey": (-74.8, 40.1), "Oaxaca": (-95.2, 16.2),
            "Attu": (172.9, 52.9), "Newfoundland": (-52.8, 47.5), "Alaska": (-165.0, 64.5),
            "Brazil": (-42.8, -3.3), "Japan": (136.9, 35.0), "Colombia": (-74.0, 5.0),
            "Flemish Cap": (-45.0, 47.0), "Chukotka": (175.0, 65.0), "Samoa": (-172.0, -13.6),
        }
        feed = fire_feed()
        feed["features"] = [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": list(at)},
             "properties": {"_type": "hotspot", "satellite": name}} for name, at in places.items()]
        kept = [f["properties"]["satellite"] for f in snapshot(feed)[1]["features"]]
        self.assertEqual(kept, ["Hawaii", "New Jersey", "Oaxaca", "Attu", "Newfoundland", "Alaska"])

    def test_near_line_facts_never_get_in(self):
        feed = fire_feed()
        for feature in feed["features"]:
            feature["properties"].update(near_kv=500, near_result="line", near_owner="Planted")
        feed["features"].append({
            "type": "Feature", "geometry": {"type": "LineString", "coordinates": [[-120, 40], [-121, 41]]},
            "properties": {"_type": "near_line", "near_kv": 500}})
        feed["near_lines_date"] = "2026-12-01"
        feed["feed_status"]["near_lines"] = "ok"
        feed["feed_last_ok"]["near_lines"] = GENERATED
        self.assertEqual(snapshot(feed), snapshot(fire_feed()))
        self.assertNotIn("near", json.dumps(snapshot(feed)))

    def test_every_other_property_of_the_feed_is_kept(self):
        """The allow-lists against what the feed script writes today."""
        perimeter = {**fetch_wildfire_live.normalize_perimeter({})["properties"],
                     **fetch_wildfire_live.normalize_cwfis_perimeter({})["properties"]}
        incident = fetch_wildfire_live.normalize_incident({})["properties"]
        text = "latitude,longitude,acq_date,acq_time,confidence,frp,satellite\n40,-120,2026-12-22,0100,n,1,N\n"
        now = datetime(2026, 12, 22, 12, tzinfo=timezone.utc)
        hotspot = fetch_wildfire_live.read_viirs_csvs({"a": text}, now)[0][0]["properties"]
        self.assertEqual(set(FIRE_PROPS["perimeter"]), {*perimeter, "fetched_utc"})
        self.assertEqual(set(FIRE_PROPS["incident"]), {*incident, "fetched_utc"})
        self.assertEqual(set(FIRE_PROPS["hotspot"]), {*hotspot} - {"age_hours"})

    def test_values_and_top_level(self):
        feed = fire_feed()
        feed.update(satellites={"VIIRS_SNPP_NRT": {"rows": 0, "newest_utc": None}},
                    replies={"incidents": {"rows": 3, "count": 3}})
        content = snapshot(feed)[1]
        self.assertEqual({k: v for k, v in content.items() if k != "features"},
                         {k: v for k, v in feed.items() if k != "features"})
        before = next(f for f in feed["features"] if f["properties"].get("name") == "108 Corson County")
        after = next(f for f in content["features"] if f["properties"].get("name") == "108 Corson County")
        self.assertEqual(after["properties"],
                         {k: v for k, v in before["properties"].items() if k != "generated_utc"})
        ring, kept = before["geometry"]["coordinates"][0], after["geometry"]["coordinates"][0]
        self.assertEqual(len(kept), len(ring))
        self.assertNotEqual(kept, ring)
        for (x, y), (kept_x, kept_y) in zip(ring, kept):
            self.assertEqual((kept_x, kept_y), (round(x, 5), round(y, 5)))


class TestAlerts(unittest.TestCase):
    def test_fire_alerts_with_and_without_a_geometry_are_kept(self):
        feed = alert_feed()
        self.assertEqual((len(feed["features"]), len(feed["zone_alerts"])), (2, 3))
        kind, content = snapshot(feed)
        self.assertEqual(kind, "alerts")
        self.assertEqual([f["properties"]["id"] for f in content["features"]], ["watch-with-polygon"])
        self.assertEqual([a["event"] for a in content["zone_alerts"]], ["Fire Weather Watch", "Red Flag Warning"])
        warning = content["zone_alerts"][1]
        self.assertEqual(warning["zones"], [["fire", "TXZ229"], ["fire", "TXZ239"]])
        self.assertEqual(warning["fips"], ["48283", "48479"])
        self.assertEqual(warning["sent"], "2026-12-22T12:48:00-06:00")
        self.assertEqual({k: content[k] for k in ("generated_utc", "feed_status", "feed_last_ok")},
                         {k: feed[k] for k in ("generated_utc", "feed_status", "feed_last_ok")})

    def test_every_property_of_the_feed_is_kept(self):
        feed = alert_feed()
        self.assertEqual(set(ALERT_PROPS),
                         ({*feed["features"][0]["properties"]} - {"generated_utc"}) | {*feed["zone_alerts"][0]})

    def test_unknown_fields_never_get_in(self):
        feed = alert_feed()
        for properties in [f["properties"] for f in feed["features"]] + feed["zone_alerts"]:
            properties["near_kv"] = 500
        self.assertEqual(snapshot(feed), snapshot(alert_feed()))

    def test_no_fire_alert_gives_an_empty_snapshot(self):
        feed = alert_feed()
        feed["features"] = []
        del feed["zone_alerts"]
        content = snapshot(feed)[1]
        self.assertEqual((content["features"], content["zone_alerts"]), ([], []))


class TestFile(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)

    def write(self, feed, name="feed.geojson", out="out"):
        path = self.tmp / name
        text = json.dumps(feed).encode()
        path.write_bytes(gzip.compress(text) if name.endswith(".gz") else text)
        with contextlib.redirect_stderr(io.StringIO()):
            return write_snapshot(path, self.tmp / out)

    def test_names_come_from_the_feed(self):
        fires, alerts = self.write(fire_feed()), self.write(alert_feed())
        day = Path("2026", "12", "22", "2026-12-22T23:07:49Z.geojson.gz")
        self.assertEqual(fires, self.tmp / "out" / "snap" / "fires" / day)
        self.assertEqual(alerts, self.tmp / "out" / "snap" / "alerts" / day)
        self.assertEqual(json.loads(gzip.decompress(fires.read_bytes())), snapshot(fire_feed())[1])
        self.assertEqual([p.name for p in fires.parent.iterdir()], [day.name])

    def test_same_input_gives_the_same_bytes(self):
        first = self.write(fire_feed(), out="a").read_bytes()
        with mock.patch("time.time", lambda: 2_000_000_000):
            second = self.write(fire_feed(), name="other.geojson.gz", out="b").read_bytes()
        self.assertEqual(first, second)
        self.assertEqual(first[4:8], bytes(4))

    def test_an_unusable_file_is_refused(self):
        for change in ({"generated_utc": None}, {"generated_utc": "../../2026"}, {"generated_utc": GENERATED + "\n"},
                       {"feed_status": {"perimeters": "ok"}}, {"feed_status": None}, {"sample": True}):
            with self.subTest(change), self.assertRaises(ValueError):
                self.write({**fire_feed(), **change})
        self.assertFalse((self.tmp / "out").exists())

    def test_command_line_takes_both_feeds(self):
        paths = []
        for name, feed in (("fires.geojson", fire_feed()), ("alerts.geojson", alert_feed())):
            paths.append(self.tmp / name)
            paths[-1].write_text(json.dumps(feed), encoding="utf-8")
        argv = ["wildfire_snapshot.py", *map(str, paths), "-o", str(self.tmp / "out")]
        with mock.patch.object(sys, "argv", argv), contextlib.redirect_stderr(io.StringIO()):
            wildfire_snapshot.main()
        for kind in ("fires", "alerts"):
            self.assertTrue(snapshot_path(self.tmp / "out", kind, GENERATED).exists())


if __name__ == "__main__":
    unittest.main()
