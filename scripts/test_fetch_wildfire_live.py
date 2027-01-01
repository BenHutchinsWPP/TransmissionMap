"""Smoke tests for fetch_wildfire_live.py's pure parsing/normalization helpers:
timestamp parsing, per-feed normalizers, the inline VIIRS CSV reader, the
hand-rolled DBF/SHP binary parsers (NOAA HMS smoke, no GDAL), the
previous-features carry-forward loader, and the ids that join WFIGS records
(fixtures/wfigs_current.json). Through main(), with test_live_feed_main's
harness: the per-feature pull times and the satellites key. Includes
regression guards for the bad-row hardening in read_viirs_csvs (junk lat/lon,
short rows, junk frp must be skipped per-row, never crash the whole feed).
"""
import json
import os
import struct
import sys
import tempfile
import unittest
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_live_feed_main as live
import fetch_wildfire_live
from fetch_wildfire_live import (
    NIFC_INCIDENTS_URL,
    NIFC_PERIMETERS_URL,
    _epoch_ms_to_iso,
    _parse_acq_dt,
    _parse_julian_dt,
    _read_dbf,
    _read_shp,
    load_previous_features,
    normalize_cwfis_perimeter,
    normalize_incident,
    normalize_perimeter,
    read_viirs_csvs,
)


class TestEpochMsToIso(unittest.TestCase):
    def test_valid_ms(self):
        # 2026-07-16T12:00:00Z in epoch ms.
        ms = int(datetime(2026, 7, 16, 12, 0, tzinfo=timezone.utc).timestamp() * 1000)
        self.assertEqual(_epoch_ms_to_iso(ms), "2026-07-16T12:00Z")

    def test_none_returns_none(self):
        self.assertIsNone(_epoch_ms_to_iso(None))


class TestParseJulianDt(unittest.TestCase):
    def test_valid(self):
        # 2026, day-of-year 177 (June 26), 1200Z.
        self.assertEqual(_parse_julian_dt("2026177 1200"), "2026-06-26T12:00Z")

    def test_garbage_returns_none(self):
        self.assertIsNone(_parse_julian_dt("not-a-date"))

    def test_too_short_returns_none(self):
        self.assertIsNone(_parse_julian_dt("12"))


class TestParseAcqDt(unittest.TestCase):
    def test_valid(self):
        dt = _parse_acq_dt("2026-07-16", "1230")
        self.assertEqual(dt, datetime(2026, 7, 16, 12, 30, tzinfo=timezone.utc))

    def test_garbage_returns_none(self):
        self.assertIsNone(_parse_acq_dt("garbage", "xx"))


class TestNormalizePerimeter(unittest.TestCase):
    def test_normalize(self):
        f = {
            "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
            "properties": {
                "attr_IncidentName": "Test Fire",
                "attr_POOState": "CA",
                "attr_FireCause": "Lightning",
                "attr_FireDiscoveryDateTime": 1752000000000,
                "attr_PercentContained": 50,
                "attr_IncidentSize": 1234.5,
                "poly_GISAcres": 1200.0,
                "poly_PolygonDateTime": 1752100000000,
                "attr_IrwinID": "abc-123",
            },
        }
        out = normalize_perimeter(f)
        self.assertEqual(out["properties"]["_type"], "perimeter")
        self.assertEqual(out["properties"]["country"], "US")
        self.assertEqual(out["properties"]["name"], "Test Fire")
        self.assertEqual(out["properties"]["state"], "CA")
        self.assertEqual(out["properties"]["cause"], "Lightning")
        self.assertEqual(out["properties"]["pct_contained"], 50)
        self.assertEqual(out["properties"]["acres"], 1234.5)
        self.assertEqual(out["properties"]["irwin_id"], "abc-123")
        self.assertEqual(out["geometry"], f["geometry"])


class TestNormalizeIncident(unittest.TestCase):
    def test_normalize(self):
        f = {
            "geometry": {"type": "Point", "coordinates": [-100.0, 40.0]},
            "properties": {
                "UniqueFireIdentifier": "fire-1",
                "IncidentName": "Some Fire",
                "IncidentTypeCategory": "WF",
                "POOState": "US-CA",
                "FireDiscoveryDateTime": 1752000000000,
                "ModifiedOnDateTime_dt": 1752100000000,
                "PercentContained": 10,
                "IncidentSize": 50.0,
            },
        }
        out = normalize_incident(f)
        self.assertEqual(out["properties"]["_type"], "incident")
        self.assertEqual(out["properties"]["fire_id"], "fire-1")
        self.assertEqual(out["properties"]["name"], "Some Fire")
        self.assertEqual(out["properties"]["type_cat"], "WF")
        self.assertEqual(out["properties"]["acres"], 50.0)


class TestNormalizeCwfisPerimeter(unittest.TestCase):
    def test_normalize_with_area(self):
        f = {
            "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
            "properties": {
                "area": 100.0,  # hectares
                "firstdate": "2026-07-15T00:00:00Z",
                "lastdate": "2026-07-16T00:00:00Z",
                "hcount": 5,
            },
        }
        out = normalize_cwfis_perimeter(f)
        self.assertEqual(out["properties"]["_type"], "perimeter")
        self.assertEqual(out["properties"]["country"], "CA")
        self.assertEqual(out["properties"]["acres"], 247.1)  # 100 ha * 2.471
        self.assertEqual(out["properties"]["gis_acres"], 247.1)
        self.assertEqual(out["properties"]["hotspot_count"], 5)
        self.assertIsNone(out["properties"]["name"])

    def test_normalize_missing_area(self):
        f = {"geometry": None, "properties": {"firstdate": None, "lastdate": None}}
        out = normalize_cwfis_perimeter(f)
        self.assertIsNone(out["properties"]["acres"])


class TestReadViirsCsvs(unittest.TestCase):
    def test_valid_rows_become_features(self):
        now = datetime(2026, 7, 16, 12, 0, tzinfo=timezone.utc)
        csv_text = (
            "latitude,longitude,acq_date,acq_time,confidence,frp,satellite\n"
            "34.05,-118.25,2026-07-16,0100,n,12.3,N\n"
            "34.06,-118.26,2026-07-16,0200,h,20.0,N\n"
            "34.07,-118.27,2026-07-16,0300,l,5.0,N\n"  # low confidence: excluded
        )
        feats, _ = read_viirs_csvs({"a.csv": csv_text}, now)
        self.assertEqual(len(feats), 2)
        self.assertEqual(feats[0]["geometry"]["coordinates"], [-118.25, 34.05])
        self.assertEqual(feats[0]["properties"]["_type"], "hotspot")
        self.assertEqual(feats[0]["properties"]["frp"], 12.3)

    def test_duplicate_row_deduped(self):
        now = datetime(2026, 7, 16, 12, 0, tzinfo=timezone.utc)
        row = "34.05,-118.25,2026-07-16,0100,n,12.3,N\n"
        csv_text = "latitude,longitude,acq_date,acq_time,confidence,frp,satellite\n" + row + row
        feats, _ = read_viirs_csvs({"a.csv": csv_text}, now)
        self.assertEqual(len(feats), 1)

    def test_stale_row_older_than_24h_excluded(self):
        now = datetime(2026, 7, 16, 12, 0, tzinfo=timezone.utc)
        csv_text = (
            "latitude,longitude,acq_date,acq_time,confidence,frp,satellite\n"
            "34.05,-118.25,2026-07-14,0100,n,12.3,N\n"  # >24h before `now`
        )
        feats, _ = read_viirs_csvs({"a.csv": csv_text}, now)
        self.assertEqual(feats, [])

    def test_junk_lat_lon_row_is_skipped(self):
        # A malformed lat/lon row must be skipped, not crash the whole parse.
        now = datetime(2026, 7, 16, 12, 0, tzinfo=timezone.utc)
        csv_text = (
            "latitude,longitude,acq_date,acq_time,confidence,frp,satellite\n"
            "bad,bad,2026-07-16,0100,n,12.3,N\n"
            "34.05,-118.25,2026-07-16,0100,n,12.3,N\n"
        )
        feats, _ = read_viirs_csvs({"a.csv": csv_text}, now)
        self.assertEqual(len(feats), 1)
        self.assertEqual(feats[0]["geometry"]["coordinates"], [-118.25, 34.05])

    def test_missing_trailing_columns_row_survives(self):
        # DictReader fills missing trailing columns with None (not "") — the
        # parser must tolerate that instead of raising on None.lower().
        now = datetime(2026, 7, 16, 12, 0, tzinfo=timezone.utc)
        csv_text = (
            "latitude,longitude,acq_date,acq_time,confidence,frp,satellite\n"
            "34.05,-118.25,2026-07-16,0100\n"
        )
        feats, _ = read_viirs_csvs({"a.csv": csv_text}, now)
        self.assertEqual(len(feats), 1)
        self.assertIsNone(feats[0]["properties"]["frp"])

    def test_junk_frp_becomes_none(self):
        now = datetime(2026, 7, 16, 12, 0, tzinfo=timezone.utc)
        csv_text = (
            "latitude,longitude,acq_date,acq_time,confidence,frp,satellite\n"
            "34.05,-118.25,2026-07-16,0100,n,garbage,N\n"
        )
        feats, _ = read_viirs_csvs({"a.csv": csv_text}, now)
        self.assertEqual(len(feats), 1)
        self.assertIsNone(feats[0]["properties"]["frp"])


class TestConfidenceAndSatellites(unittest.TestCase):
    NOW = datetime(2026, 7, 16, 12, 0, tzinfo=timezone.utc)
    HEADER = "latitude,longitude,acq_date,acq_time,confidence,frp,satellite\n"

    def test_low_confidence_dropped_in_both_spellings(self):
        values = ["low", "Low", "LOW", "l", "L", "nominal", "n", "high", "h", ""]
        rows = "".join(f"{i},0,2026-07-16,0100,{v},1,N\n" for i, v in enumerate(values))
        feats, _ = read_viirs_csvs({"a.csv": self.HEADER + rows}, self.NOW)
        self.assertEqual([f["properties"]["confidence"] for f in feats], ["nominal", "n", "high", "h", ""])

    def test_newest_acquisition_and_duplicates_count_for_the_first_file(self):
        newest = "1,1,2026-07-16,0930,n,1,N\n"
        older = "2,2,2026-07-16,0100,n,1,N\n"
        feats, satellites = read_viirs_csvs(
            {"first": self.HEADER + newest + older, "second": self.HEADER + newest}, self.NOW)
        self.assertEqual(len(feats), 2)
        self.assertEqual(satellites, {"first": {"rows": 2, "newest_utc": "2026-07-16T09:30Z"},
                                      "second": {"rows": 0, "newest_utc": None}})


class _Recording(dict):
    """A properties dict that records the keys asked for."""

    def __init__(self):
        super().__init__()
        self.read = set()

    def __bool__(self):
        return True

    def get(self, key, default=None):
        self.read.add(key)
        return default

    def __getitem__(self, key):
        self.read.add(key)
        return None


class TestWfigsJoin(unittest.TestCase):
    def test_perimeter_and_incident_of_one_fire_share_ids(self):
        sample = json.loads((Path(__file__).parent / "fixtures" / "wfigs_current.json").read_text(encoding="utf-8"))
        perimeter = normalize_perimeter(sample["perimeters"][0])["properties"]
        incident = normalize_incident(sample["incidents"][1])["properties"]
        for key, value in (("irwin_id", "1cdf5e5a-f22e-4352-a582-c2a47663b93d"),
                           ("fire_id", "2026-COCUX-001160"),
                           ("cpx_id", "5e0b7a2c-1d34-4f6a-9c8e-2b71d4a0f9e3")):
            self.assertEqual((perimeter[key], incident[key]), (value, value), key)
        self.assertEqual(perimeter["type_cat"], "WF")
        self.assertEqual((perimeter["cpx_name"], incident["cpx_name"]), ("EXAMPLE COMPLEX", "Example Complex"))

    def test_every_property_read_is_requested_by_name(self):
        for normalize, url in ((normalize_perimeter, NIFC_PERIMETERS_URL),
                               (normalize_incident, NIFC_INCIDENTS_URL)):
            with self.subTest(normalize.__name__):
                properties = _Recording()
                normalize({"geometry": None, "properties": properties})
                fields = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)["outFields"][0].split(",")
                self.assertTrue(properties.read)
                self.assertNotIn("*", fields)
                self.assertEqual(properties.read - set(fields), set())


class TestPullTimesAndSatellites(live.MainRun):
    OWN = "2026-07-14T23:00:00Z"

    def output(self, replies, previous):
        error, _, after = self.run_main(fetch_wildfire_live, replies, previous)
        self.assertIsNone(error)
        return json.loads(after)

    def previous_outline(self, last_ok, **properties):
        outline = live.feature(live.square(-115, 52), _type="perimeter", country="CA", name="prev-ca",
                               generated_utc=live.OLD, **properties)
        return {"type": "FeatureCollection", "features": [outline], "feed_last_ok": last_ok}

    def carried(self, out):
        return next(f["properties"] for f in out["features"] if f["properties"].get("name") == "prev-ca")

    def test_carried_feature_keeps_its_time(self):
        out = self.output({**live.WILDFIRE_GOOD, live.CA: live.FAIL},
                          self.previous_outline({"perimeters_ca": live.P_CA}, fetched_utc=self.OWN, irwin_id="{ABC-1}"))
        self.assertEqual(self.carried(out)["fetched_utc"], self.OWN)
        self.assertEqual(self.carried(out)["generated_utc"], live.NOW)
        self.assertEqual(self.carried(out)["irwin_id"], "abc-1")
        for feat in out["features"]:
            p = feat["properties"]
            if p["_type"] == "hotspot":
                self.assertNotIn("fetched_utc", p)
            elif p.get("name") != "prev-ca":
                self.assertEqual(p["fetched_utc"], live.NOW)

    def test_carried_feature_without_a_time(self):
        for last_ok, expected in (({"perimeters_ca": live.P_CA, "incidents": live.P_INC}, live.P_CA),
                                  ({"incidents": live.P_INC}, None)):
            with self.subTest(expected=expected):
                out = self.output({**live.WILDFIRE_GOOD, live.CA: live.FAIL}, self.previous_outline(last_ok))
                self.assertEqual(self.carried(out)["fetched_utc"], expected)

    def test_a_sample_file_is_never_carried_into_a_real_feed(self):
        previous = {**self.previous_outline({"perimeters_ca": live.P_CA}), "sample": True}
        out = self.output({**live.WILDFIRE_GOOD, live.CA: live.FAIL}, previous)
        self.assertNotIn("prev-ca", [f["properties"].get("name") for f in out["features"]])
        self.assertEqual(out["feed_status"]["perimeters_ca"], "failed")
        self.assertIsNone(out["feed_last_ok"]["perimeters_ca"])

    def test_satellite_file_without_rows_is_listed(self):
        out = self.output({**live.WILDFIRE_GOOD, live.NOAA20: live.viirs()}, None)
        self.assertEqual(out["satellites"], {
            "VIIRS_SNPP_NRT": {"rows": 1, "newest_utc": "2026-07-16T01:00Z"},
            "VIIRS_NOAA20_NRT": {"rows": 0, "newest_utc": None},
        })
        self.assertEqual(sum(s["rows"] for s in out["satellites"].values()),
                         sum(f["properties"]["_type"] == "hotspot" for f in out["features"]))
        self.assertEqual(list(out)[-4:], ["feed_last_ok", "satellites", "replies", "lines_date"])

    def test_api_files_are_named_by_their_sensor(self):
        replies = {k: v for k, v in live.WILDFIRE_GOOD.items() if k not in (live.SNPP, live.NOAA20)}
        replies["/VIIRS_SNPP_NRT/"] = live.viirs()
        replies["/VIIRS_NOAA20_NRT/"] = live.WILDFIRE_GOOD[live.NOAA20]
        # run_main takes the key out of os.environ, so the script gets an environment of its own.
        script_os = SimpleNamespace(environ={"FIRMS_MAP_KEY": "test"}, path=os.path)
        with mock.patch.object(fetch_wildfire_live, "os", script_os):
            out = self.output(replies, None)
        self.assertEqual(out["satellites"], {
            "VIIRS_SNPP_NRT": {"rows": 0, "newest_utc": None},
            "VIIRS_NOAA20_NRT": {"rows": 1, "newest_utc": "2026-07-16T09:30Z"},
        })


class TestCompleteReplies(live.MainRun):
    """Perimeter and incident rows received, against the count the service gives."""

    PREVIOUS = {
        "type": "FeatureCollection",
        "features": [live.feature(live.square(-117 + n, 33), _type="perimeter", country="US", name=f"prev-us-{n}",
                                  generated_utc=live.OLD, fetched_utc=live.OLD) for n in range(3)],
        "feed_last_ok": {"perimeters_us": live.P_US},
    }

    def fires(self, number):
        return [live.feature(live.square(-110 + n % 40, 40), attr_IncidentName=f"fire-{n}") for n in range(number)]

    def outlines(self, layer, previous):
        """(status, last good pull, names, pull times, the replies entry) of the US perimeters."""
        error, _, after = self.run_main(fetch_wildfire_live, {**live.WILDFIRE_GOOD, live.US: layer}, previous)
        self.assertIsNone(error)
        out = json.loads(after)
        found = [f["properties"] for f in out["features"] if f["properties"].get("country") == "US"]
        return (out["feed_status"]["perimeters_us"], out["feed_last_ok"]["perimeters_us"],
                [p["name"] for p in found], {p["fetched_utc"] for p in found}, out["replies"]["perimeters_us"])

    def assert_new(self, layer, number, rows, count):
        self.assertEqual(self.outlines(layer, self.PREVIOUS), (
            "ok", live.NOW, [f"fire-{n}" for n in range(number)], {live.NOW} if number else set(),
            {"rows": rows, "count": count}))

    def assert_previous(self, layer, status, rows, count):
        self.assertEqual(self.outlines(layer, self.PREVIOUS), (
            status, live.P_US, ["prev-us-0", "prev-us-1", "prev-us-2"], {live.OLD}, {"rows": rows, "count": count}))

    def test_a_few_rows_short_is_complete(self):
        self.assert_new(live.paged(self.fires(9), count=10), 9, 9, 10)

    def test_more_rows_than_counted_is_complete(self):
        self.assert_new(live.paged(self.fires(9), count=5), 9, 9, 5)

    def test_tolerance(self):
        for received, count, short in ((8, 10, False), (7, 10, True), (990, 1000, False), (989, 1000, True),
                                       (1, 3, False), (0, 2, True), (0, 0, False), (0, None, False), (5, None, False)):
            with self.subTest(received=received, count=count):
                self.assertEqual(fetch_wildfire_live._is_short(received, count), short)

    def test_short_twice_keeps_the_previous_rows_whole(self):
        layer, counts = live.paged(self.fires(5), count=20), []

        def answer(url):
            if "returnCountOnly" in url:
                counts.append(url)
            return layer(url)

        self.assert_previous(answer, "degraded", 5, 20)
        self.assertEqual(len(counts), 2)

    def test_short_twice_without_previous_rows_is_shown_as_degraded(self):
        self.assertEqual(self.outlines(live.paged(self.fires(5), count=20), None), (
            "degraded", None, [f"fire-{n}" for n in range(5)], {live.NOW}, {"rows": 5, "count": 20}))

    def in_turn(self, first, second):
        """The layer `first` until it has given its count, then the layer `second`."""
        layers = [first, second]

        def answer(url):
            layer = layers[0]
            if "returnCountOnly" in url and len(layers) > 1:
                layers.pop(0)
            return layer(url)
        return answer

    def test_complete_at_the_second_ask(self):
        for number in (20, 5):  # 5: the second count is lower, and it is the one that judges
            with self.subTest(number=number):
                layer = self.in_turn(live.paged(self.fires(5), count=20), live.paged(self.fires(number)))
                self.assert_new(layer, number, number, number)

    def test_first_count_judges_a_second_reply_without_one(self):
        layer = self.in_turn(live.paged(self.fires(5), count=20), live.paged(self.fires(5), count=live.FAIL))
        self.assert_previous(layer, "degraded", 5, 20)

    def test_large_drop_the_count_confirms_is_accepted_on_every_run(self):
        previous = {**self.PREVIOUS, "features": [
            live.feature(live.square(-117, 33), _type="perimeter", country="US", name=f"prev-us-{n}")
            for n in range(500)]}
        for number in (4, 0):
            with self.subTest(number=number):
                layer = {**live.WILDFIRE_GOOD, live.US: live.paged(self.fires(number))}
                now = previous
                for _ in range(2):
                    _, _, after = self.run_main(fetch_wildfire_live, layer, now)
                    now = json.loads(after)
                    names = [f["properties"]["name"] for f in now["features"]
                             if f["properties"].get("country") == "US"]
                    self.assertEqual((now["feed_status"]["perimeters_us"], names),
                                     ("ok", [f"fire-{n}" for n in range(number)]))

    def test_no_rows_against_a_small_count(self):
        self.assert_previous(live.paged([], count=2), "degraded", 0, 2)

    def test_rows_without_geometry_count_as_received(self):
        rows = self.fires(4) + [live.feature(None, attr_IncidentName="no outline")] * 6
        self.assert_new(live.paged(rows), 4, 10, 10)
        self.assert_previous(live.paged(rows[4:]), "degraded", 6, 6)

    def test_the_ids_of_rows_without_geometry_are_named(self):
        rows = self.fires(1) + [
            live.feature(None, attr_IrwinID="{ABCDEF12-0000-0000-0000-00000000000A}", attr_UniqueFireIdentifier="2026-B"),
            live.feature(None, attr_UniqueFireIdentifier="2026-A")]
        status, *_, reply = self.outlines(live.paged(rows), self.PREVIOUS)
        self.assertEqual((status, reply), ("ok", {"rows": 3, "count": 3, "without_geometry": [
            "2026-A", "2026-B", "abcdef12-0000-0000-0000-00000000000a"]}))

    def test_an_odd_row_without_geometry_stops_nothing(self):
        odd = [live.feature(None, attr_UniqueFireIdentifier=value) for value in (["x"], {}, "  ", 7, "2026-A")]
        status, *_, reply = self.outlines(live.paged(self.fires(1) + odd), self.PREVIOUS)
        self.assertEqual((status, reply["rows"], reply["without_geometry"]), ("ok", 6, ["2026-A", 7]))

    def test_reply_without_a_count_is_accepted(self):
        for count in (live.FAIL, live.ERROR_BODY, b"<html>", b'{"count": "9"}'):
            with self.subTest(count=str(count)):
                self.assert_new(live.paged(self.fires(5), count=count), 5, 5, None)
                self.assert_previous(live.paged([], count=count), "degraded", 0, None)

    def test_page_without_features_fails(self):
        for page in (b'{"type": "FeatureCollection"}', b'{"features": [], "exceededTransferLimit": true}'):
            for place in ("first", "later"):
                with self.subTest(place=place, page=page):
                    self.assert_previous(live.paged(self.fires(5), **{place: page}), "failed", None, None)

    def test_requests(self):
        asked = []

        def recorded(layer):
            return lambda url: asked.append(url) or layer(url)

        layers = {key: recorded(live.WILDFIRE_GOOD[key]) for key in (live.US, live.INC)}
        self.run_main(fetch_wildfire_live, {**live.WILDFIRE_GOOD, **layers}, None)
        for url in (NIFC_PERIMETERS_URL, NIFC_INCIDENTS_URL):
            layer = url.partition("?")[0]
            pages, count = [urllib.parse.parse_qs(urllib.parse.urlsplit(u).query) for u in asked if u.startswith(layer)]
            self.assertEqual(pages["orderByFields"], ["OBJECTID"])
            self.assertEqual(count, {"where": pages["where"], "returnCountOnly": ["true"], "f": ["json"]})


def _build_dbf_fixture() -> bytes:
    """Two fields (NAME char(10), VAL char(5)), two records -- one exercising
    trailing-space stripping on both fields."""
    fields = [("NAME", 10), ("VAL", 5)]
    header_size = 32 + len(fields) * 32 + 1
    record_size = 1 + sum(sz for _, sz in fields)
    header = bytearray(32)
    header[4:8] = struct.pack("<I", 2)  # num_records
    header[8:10] = struct.pack("<H", header_size)
    header[10:12] = struct.pack("<H", record_size)

    field_descs = b""
    for name, size in fields:
        name_b = name.encode("ascii")[:11].ljust(11, b"\x00")
        field_descs += name_b + bytes([ord("C")]) + b"\x00" * 4 + bytes([size]) + b"\x00" * 15
    terminator = b"\x0d"

    rec1 = b" " + b"ALPHA".ljust(10) + b"100".ljust(5)
    rec2 = b" " + b"BETA".ljust(10) + b"7".ljust(5)  # trailing-space stripping
    return bytes(header) + field_descs + terminator + rec1 + rec2


def _build_shp_fixture() -> bytes:
    """One Polygon record (shape type 5): a closed 4-point square ring."""
    points = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0), (0.0, 0.0)]
    content = struct.pack("<i", 5)
    content += struct.pack("<4d", 0.0, 0.0, 1.0, 1.0)  # bbox
    content += struct.pack("<i", 1)  # num_parts
    content += struct.pack("<i", len(points))
    content += struct.pack("<1i", 0)  # parts
    for x, y in points:
        content += struct.pack("<dd", x, y)
    rec_hdr = struct.pack(">II", 1, len(content) // 2)
    file_header = b"\x00" * 100
    return file_header + rec_hdr + content


class TestReadDbf(unittest.TestCase):
    def test_parses_fields_and_strips_trailing_spaces(self):
        records = _read_dbf(_build_dbf_fixture())
        self.assertEqual(
            records,
            [{"NAME": "ALPHA", "VAL": "100"}, {"NAME": "BETA", "VAL": "7"}],
        )


class TestReadShp(unittest.TestCase):
    def test_parses_single_polygon_ring(self):
        rings_list = _read_shp(_build_shp_fixture())
        self.assertEqual(len(rings_list), 1)
        self.assertEqual(
            rings_list[0],
            [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0]]],
        )


class TestLoadPreviousFeatures(unittest.TestCase):
    def test_missing_file_returns_empty_list(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "does_not_exist.geojson")
            self.assertEqual(load_previous_features(path, "perimeter"), [])

    def test_filters_by_feature_type_and_country(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "prev.geojson")
            fc = {
                "type": "FeatureCollection",
                "features": [
                    {"type": "Feature", "properties": {"_type": "perimeter", "country": "US"}},
                    {"type": "Feature", "properties": {"_type": "perimeter", "country": "CA"}},
                    {"type": "Feature", "properties": {"_type": "incident"}},
                ],
            }
            with open(path, "w") as f:
                json.dump(fc, f)

            us_perims = load_previous_features(path, "perimeter", country="US")
            self.assertEqual(len(us_perims), 1)
            self.assertEqual(us_perims[0]["properties"]["country"], "US")

            all_perims = load_previous_features(path, "perimeter")
            self.assertEqual(len(all_perims), 2)

            incidents = load_previous_features(path, "incident")
            self.assertEqual(len(incidents), 1)


if __name__ == "__main__":
    unittest.main()
