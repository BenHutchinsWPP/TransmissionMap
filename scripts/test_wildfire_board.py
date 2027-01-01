"""Tests for build_wildfire_board.py: which fires get a row, what the row says, its order and its bytes.

Fixtures: fixtures/wildfire/feed-now.geojson, a sample feed of invented fires beside two real lines, and
fixtures/wildfire_board.geojson, the hand-written board of the same fires. The count of satellite heat and the
comparison with an earlier list run against stand-ins for wildfire_near.py.
"""
import ast
import contextlib
import copy
import gzip
import io
import json
import math
import random
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

# The venv line of `make test-pipeline` runs this file from the repo root.
sys.path.insert(0, str(Path(__file__).parent))

import build_wildfire_board
from build_wildfire_board import board
from wildfire_near_fields import MILE_M, add_near
from wildfire_snapshot import write_snapshot

SCRIPTS = Path(__file__).parent
FEED_NOW = SCRIPTS / "fixtures" / "wildfire" / "feed-now.geojson"
SAMPLE_BOARD = SCRIPTS / "fixtures" / "wildfire_board.geojson"

KEYS = ["fire_id", "status", "band", "measured_from", "nearest_mi", "nearest_kv", "acres", "contained_pct", "quiet",
        "small", "order", "fire", "owner", "earlier_mi", "earlier_utc", "state", "data_utc", "near_key", "countries", "admin1", "ba",
        "nerc"]
INSIDE, TWO, SIX, THIRTY = "Line inside the perimeter", "Within 2 mi", "2 to 6 mi", "6 to 30 mi"


def near(mi=1.0, **over):
    return {"near_result": "line", "near_mi": mi, "near_kv": 230, **over}


def incident(fire_id="f1", point=(-120.0, 42.0), **props):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": list(point)},
            "properties": {"_type": "incident", "fire_id": fire_id, **props}}


def perimeter(fire_id="f1", center=(-120.0, 42.0), **props):
    x, y = center
    ring = [[x - 0.01, y - 0.01], [x + 0.01, y - 0.01], [x + 0.01, y + 0.01], [x - 0.01, y + 0.01], [x - 0.01, y - 0.01]]
    return {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]},
            "properties": {"_type": "perimeter", "country": "US", "fire_id": fire_id, **props}}


def feed(*features, **top):
    return {"type": "FeatureCollection", "generated_utc": "2026-07-14T21:20:00Z", "features": list(features), **top}


def rows(*features):
    return [f["properties"] for f in board(feed(*features))["features"]]


def row(*features):
    found = rows(*features)
    assert len(found) == 1, found
    return found[0]


def counts(*features):
    out = board(feed(*features))
    b = out["board"]
    return len(out["features"]), b["beyond_30mi"], b["planned_burns"], b["not_worked_out"]


def miles(a, b):
    lon1, lat1, lon2, lat2 = map(math.radians, (*a[:2], *b[:2]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 3958.7613 * math.asin(math.sqrt(h))


def miles_to_path(point, path):
    scale = math.cos(math.radians(point[1]))
    best = math.inf
    for a, b in zip(path, path[1:]):
        ax, ay = (a[0] - point[0]) * scale, a[1] - point[1]
        dx, dy = (b[0] - a[0]) * scale, b[1] - a[1]
        t = max(0.0, min(1.0, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) if dx or dy else 0.0
        best = min(best, miles(point, (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))))
    return best


def in_ring(point, ring):
    x, y = point[:2]
    inside = False
    for a, b in zip(ring, ring[1:]):
        if (a[1] > y) != (b[1] > y) and x < a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]):
            inside = not inside
    return inside


class DistanceTest(unittest.TestCase):
    def test_band_edges_and_printed_miles(self):
        for mi, shown, band in ((2.0, 2.0, TWO), (2.01, 2.0, SIX), (6.0, 6.0, SIX), (6.01, 6.0, THIRTY),
                                (30.0, 30, THIRTY), (0.04, 0.1, TWO), (9.94, 9.9, THIRTY), (9.96, 10, THIRTY),
                                (2.25, 2.3, SIX), (10.5, 11, THIRTY), (0.15, 0.1, TWO)):
            with self.subTest(mi=mi):
                got = row(incident(**near(mi)))
                self.assertEqual((got["nearest_mi"], got["band"]), (shown, band))

    def test_a_distance_from_9_95_is_a_whole_number(self):
        self.assertIsInstance(row(incident(**near(9.96)))["nearest_mi"], int)

    def test_beyond_30_miles_is_counted(self):
        self.assertEqual(counts(incident(**near(30.01))), (0, 1, 0, 0))

    def test_a_line_inside(self):
        got = row(perimeter(**near(0, near_inside_kv="500, 230", near_kv=500)))
        self.assertEqual((got["nearest_mi"], got["band"], got["nearest_kv"]), (0, INSIDE, 500))

    def test_a_touch_is_not_inside(self):
        for blank in ({}, {"near_inside_kv": None}, {"near_inside_kv": "  "}):
            got = row(perimeter(**near(0, **blank)))
            self.assertEqual((got["nearest_mi"], got["band"]), (0.1, TWO))


class WhichFiresTest(unittest.TestCase):
    def test_a_planned_burn_beside_a_line(self):
        self.assertEqual(counts(incident(type_cat="RX", **near(0.5))), (0, 0, 1, 0))
        self.assertEqual(counts(incident(type_cat="RX", near_result="failed")), (0, 0, 1, 0))

    def test_none_and_outside_are_beyond(self):
        self.assertEqual(counts(incident("a", near_result="none"), incident("b", near_result="outside")), (0, 2, 0, 0))

    def test_the_incident_never_answers_for_a_perimeter(self):
        self.assertEqual(counts(perimeter(near_result="failed"), incident(**near(1.0))), (0, 0, 0, 1))
        self.assertEqual(counts(perimeter(), incident(**near(1.0))), (0, 0, 0, 1))

    def test_all_failed_or_missing_gives_an_empty_file_with_the_count(self):
        out = board(feed(incident("a", near_result="failed"), incident("b"), incident("c", near_result="other")))
        self.assertEqual(out["features"], [])
        self.assertEqual(out["board"], {"mark_utc": None, "beyond_30mi": 0, "planned_burns": 0, "not_worked_out": 3,
                                        "heat_places": None})

    def test_a_shape_that_cannot_be_read_is_not_worked_out(self):
        good = incident("good", (-100.0, 40.0), **near(1.0))
        for shape in ({"type": "Polygon", "coordinates": []}, {"type": "Polygon", "coordinates": [[]]}, None,
                      {"type": "GeometryCollection", "geometries": []}):
            for answer in (near(1.0), {"near_result": "failed"}):
                bad = {**perimeter("bad", **answer), "geometry": shape}
                with self.subTest(shape=shape, answer=answer["near_result"]):
                    self.assertEqual(counts(bad, good), (1, 0, 0, 1))
                    self.assertEqual(counts(bad, incident("bad", **near(1.0)), good), (1, 0, 0, 1))

    def test_a_line_of_unrecorded_voltage_alone_is_beyond(self):
        self.assertEqual(counts(perimeter(near_result="none", near_unk_mi=0)), (0, 1, 0, 0))

    def test_a_line_without_numbers_is_not_worked_out(self):
        self.assertEqual(counts(incident("a", near_result="line", near_kv=230),
                                incident("b", near_result="line", near_mi=1.0),
                                incident("c", near_result="line", near_mi="1", near_kv=230)), (0, 0, 0, 3))


class RowTest(unittest.TestCase):
    def test_fixed_fields(self):
        got = row(incident(**near(1.0, near_key="p:f1", near_countries="|USA|", near_admin1="|USA1E|",
                                  near_ba="|BPAT|", near_nerc="|WECC|")))
        self.assertEqual(list(got), KEYS)
        self.assertEqual((got["fire_id"], got["status"], got["earlier_mi"], got["earlier_utc"], got["order"]),
                         ("f1", "Cannot compare", None, None, 1))
        self.assertEqual((got["near_key"], got["countries"], got["admin1"], got["ba"], got["nerc"]),
                         ("p:f1", "|USA|", "|USA1E|", "|BPAT|", "|WECC|"))
        bare = row(incident(**near(1.0)))
        self.assertEqual([bare[k] for k in ("near_key", "countries", "admin1", "ba", "nerc")], [None] * 5)

    def test_point_is_rounded(self):
        out = board(feed(incident(point=(-120.1234567, 42.7654321), **near())))
        self.assertEqual(out["features"][0]["geometry"], {"type": "Point", "coordinates": [-120.12346, 42.76543]})

    def test_measured_from(self):
        self.assertEqual(row(incident(**near(near_from="perimeter")))["measured_from"], "Reported point")
        self.assertEqual(row(perimeter(**near(near_from="outline")))["measured_from"], "Perimeter")
        self.assertEqual(row(perimeter(country="CA", **near()))["measured_from"], "Estimated outline")

    def test_owner(self):
        def owner(**over):
            return row(incident(**near(**over)))["owner"]

        self.assertEqual(owner(near_owner="PacifiCorp", near_ba="|PACW|"), "PacifiCorp / PACW")
        self.assertEqual(owner(near_owner=None, near_ba="|CISO|"), "owner not recorded / CISO")
        self.assertEqual(owner(near_owner="  "), "owner not recorded")
        self.assertEqual(owner(near_owner="X", near_ba="|BPAT|PACW|"), "X / BPAT, PACW")
        self.assertEqual(owner(near_owner="X", near_ba="|none|"), "X")
        self.assertEqual(owner(near_owner="X", near_ba="|none|PACW|"), "X / PACW")

    def test_canada(self):
        got = row(perimeter(country="CA", name=None, state=None, **near(near_owner="BC Hydro", near_ba="|BCHA|")))
        self.assertEqual((got["owner"], got["fire"], got["state"]), ("–", "Unnamed fire, Canada", None))
        got = row(incident(name="Lake", state="CA-BC", **near(near_owner="BC Hydro")))
        self.assertEqual((got["owner"], got["fire"], got["state"]), ("–", "Lake Fire, Canada", None))

    def test_names_and_states(self):
        for name, state, fire, code in (
                ("Smith", "US-OR", "Smith Fire, OR", "OR"),
                ("Bear Fire", "US-CA", "Bear Fire, CA", "CA"),
                ("  OLD   FIRE ", "US-ID", "OLD FIRE, ID", "ID"),
                ("Campfire", "US-NV", "Campfire Fire, NV", "NV"),
                ("  ", "US-OR", "Unnamed fire, OR", "OR"),
                (None, None, "Unnamed fire", None),
                ("elk", "", "elk Fire", None)):
            with self.subTest(name=name, state=state):
                got = row(incident(name=name, state=state, **near()))
                self.assertEqual((got["fire"], got["state"]), (fire, code))

    def test_name_and_state_come_from_the_perimeter_then_the_incident(self):
        got = row(perimeter(name="Mapped", state="US-OR", **near()), incident(name="Reported", state="US-WA"))
        self.assertEqual(got["fire"], "Mapped Fire, OR")
        got = row(perimeter(name=" ", **near()), incident(name="Reported", state="US-WA"))
        self.assertEqual(got["fire"], "Reported Fire, WA")

    def test_acres_and_containment(self):
        def sizes(*features):
            got = row(*features)
            return got["acres"], got["contained_pct"]

        self.assertEqual(sizes(perimeter(gis_acres=0, acres=9, pct_contained=0, **near()),
                               incident(acres=8, pct_contained=50)), (0, 0))
        self.assertEqual(sizes(perimeter(gis_acres=None, acres=12.34, **near()),
                               incident(acres=8, pct_contained=50)), (12.3, 50))
        self.assertEqual(sizes(perimeter(**near()), incident(acres=0, pct_contained=0)), (0, 0))
        self.assertEqual(sizes(perimeter(**near()), incident(acres=None, pct_contained=None)), (None, None))
        self.assertEqual(sizes(incident(acres=7.06, **near())), (7.1, None))

    def test_data_utc(self):
        self.assertEqual(row(perimeter(updated_dt="2026-07-14T21:48Z", **near()),
                             incident(modified_dt="2026-07-14T23:00Z"))["data_utc"], "2026-07-14T21:48:00Z")
        self.assertEqual(row(incident(modified_dt="2026-07-14T09:50:31Z", **near()))["data_utc"],
                         "2026-07-14T09:50:31Z")
        for value in (None, "", "soon", "2026-07-14", 1783000000):
            with self.subTest(value=value):
                self.assertIsNone(row(incident(modified_dt=value, **near()))["data_utc"])
        self.assertIsNone(row(perimeter(**near()), incident(modified_dt="2026-07-14T23:00Z"))["data_utc"])


class OrderAndFileTest(unittest.TestCase):
    TIED = (
        incident("z", name="Zed", **near(3.01)),
        incident("a", name="Aspen", **near(3.04)),
        incident("n2", name="Birch", **near(1.0)),
        incident("n1", name="Birch", **near(1.0)),
        incident("m", name="Alder", **near(1.0)),
        incident("far", name="Alder", **near(20)),
    )

    def test_row_order(self):
        got = rows(*self.TIED)
        self.assertEqual([(r["order"], r["fire_id"]) for r in got],
                         [(1, "m"), (2, "n1"), (3, "n2"), (4, "z"), (5, "a"), (6, "far")])

    def run_main(self, source, out):
        err = io.StringIO()
        with mock.patch.object(sys, "argv", ["x", "--feed", str(source), "-o", str(out)]), \
                contextlib.redirect_stderr(err):
            build_wildfire_board.main()
        return err.getvalue()

    def test_same_bytes_and_both_inputs(self):
        content = feed(*copy.deepcopy(self.TIED))
        shuffled = copy.deepcopy(content)
        random.Random(1).shuffle(shuffled["features"])
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            (folder / "a.geojson").write_text(json.dumps(content))
            (folder / "b.geojson.gz").write_bytes(gzip.compress(json.dumps(shuffled).encode()))
            err = self.run_main(folder / "a.geojson", folder / "a.gz")
            self.run_main(folder / "b.geojson.gz", folder / "b.gz")
            first = (folder / "a.gz").read_bytes()
            self.run_main(folder / "a.geojson", folder / "a.gz")
            self.assertEqual(first, (folder / "a.gz").read_bytes())
            self.assertEqual(first, (folder / "b.gz").read_bytes())
        self.assertIn("6 rows", err)
        for name in ("Alder", "Aspen", "Birch", "Zed"):
            self.assertNotIn(name, err)

    def test_top_level(self):
        status, last_ok = {"lines": "ok"}, {"lines": "2026-07-14T21:20:00Z"}
        out = board(feed(feed_status=status, feed_last_ok=last_ok, lines_date="2026-11-30", sample=True, note="n",
                         now="2026-07-14T21:20:00Z"))
        self.assertEqual(set(out), {"type", "features", "generated_utc", "feed_status", "feed_last_ok", "lines_date",
                                    "board", "sample"})
        self.assertIs(out["sample"], True)
        self.assertEqual((out["type"], out["generated_utc"], out["feed_status"], out["feed_last_ok"], out["lines_date"]),
                         ("FeatureCollection", "2026-07-14T21:20:00Z", status, last_ok, "2026-11-30"))
        bare = board(feed())
        self.assertNotIn("sample", bare)
        self.assertEqual((bare["feed_status"], bare["feed_last_ok"], bare["lines_date"]), (None, None, None))

    def test_a_feed_without_its_stamp_or_features_fails(self):
        for broken in ({"features": []}, {"generated_utc": "2026-07-14T21:20:00Z"}):
            with self.assertRaises((KeyError, ValueError)):
                board(broken)

    def test_one_properties_literal_with_the_keys_in_order(self):
        tree = ast.parse((SCRIPTS / "build_wildfire_board.py").read_text(encoding="utf-8"))
        literals = [value for node in ast.walk(tree) if isinstance(node, ast.Dict)
                    for key, value in zip(node.keys, node.values)
                    if isinstance(key, ast.Constant) and key.value == "properties" and isinstance(value, ast.Dict)]
        self.assertEqual(len(literals), 1)
        self.assertEqual([k.value for k in literals[0].keys], KEYS)


class QuietTest(unittest.TestCase):
    """feed() is of 2026-07-14T21:20Z, so 14 days before it is 2026-06-30T21:20Z."""
    OLD, FRESH = "2026-06-01T00:00Z", "2026-07-14T18:00Z"

    def quiet(self, *features):
        return row(*features)["quiet"]

    def test_contained_at_100_but_not_at_99(self):
        for pct, expected in ((100, True), (101, True), (99, False), (99.9, False), (None, False), ("100", False)):
            with self.subTest(pct=pct):
                self.assertIs(self.quiet(incident(pct_contained=pct, modified_dt=self.FRESH, **near())), expected)

    def test_more_than_14_days_without_a_newer_record(self):
        for when, expected in (("2026-06-30T21:20:00Z", False), ("2026-06-30T21:19:00Z", True),
                               ("2026-06-30T23:20:00+02:00", False), (self.OLD, True)):
            with self.subTest(when=when):
                self.assertIs(self.quiet(incident(modified_dt=when, **near())), expected)

    def test_any_record_of_the_fire_can_be_the_newest(self):
        old = perimeter(updated_dt=self.OLD, **near())
        self.assertIs(self.quiet(old), True)
        self.assertIs(self.quiet(old, incident(modified_dt=self.FRESH)), False)
        self.assertIs(self.quiet(old, perimeter(updated_dt=self.FRESH, **near())), False)
        chosen = incident(modified_dt=self.OLD, irwin_id="a")
        placed = incident("other", modified_dt=self.FRESH)
        by_id = perimeter(updated_dt=self.OLD, irwin_id="a", **near())
        self.assertIs(self.quiet(by_id, chosen, placed), False)

    def test_an_incident_inside_the_outline_does_not_contain_the_fire(self):
        big = perimeter(irwin_id="big", updated_dt=self.FRESH, **near(0, near_inside_kv="230"))
        inside = incident("other", pct_contained=100, modified_dt=self.FRESH)
        self.assertIs(self.quiet(big, inside), False)
        own = incident("own", irwin_id="big", pct_contained=100, modified_dt=self.FRESH)
        self.assertIs(self.quiet(big, own), True)

    def test_a_newer_lower_figure_wins_over_100(self):
        def of(perimeter_time, incident_time, pct=40, **ids):
            return self.quiet(perimeter(irwin_id="a", pct_contained=100, updated_dt=perimeter_time, **near()),
                              incident("i", pct_contained=pct, modified_dt=incident_time, **ids))
        for ids in ({"irwin_id": "a"}, {}):  # the fire's own incident, and one that only lies in the outline
            with self.subTest(ids=ids):
                self.assertIs(of("2026-07-10T00:00Z", self.FRESH, **ids), False)
                self.assertIs(of(self.FRESH, "2026-07-10T00:00Z", **ids), True)
                self.assertIs(of(self.FRESH, self.FRESH, **ids), False)
                self.assertIs(of("2026-07-10T00:00Z", self.FRESH, pct=None, **ids), True)

    def test_a_third_record_at_100_does_not_hide_a_newer_lower_figure(self):
        own = perimeter(irwin_id="a", pct_contained=100, updated_dt="2026-07-10T00:00Z", **near())
        lower = incident("i", irwin_id="a", pct_contained=40, modified_dt="2026-07-12T00:00Z")
        inside = incident("other", pct_contained=100, modified_dt=self.FRESH)
        self.assertIs(self.quiet(own, lower, inside), False)

    def test_an_undated_lower_figure_keeps_the_fire_live(self):
        own = perimeter(irwin_id="a", pct_contained=100, updated_dt=self.FRESH, **near())
        self.assertIs(self.quiet(own, incident("i", irwin_id="a", pct_contained=40)), False)

    def test_a_time_out_of_range_is_no_time(self):
        self.assertIs(self.quiet(incident(modified_dt="0001-01-01T00:00:00+05:00", **near())), False)

    def test_no_readable_time_is_not_quiet_by_age(self):
        for when in (None, "", "soon", "2026-06-01"):
            with self.subTest(when=when):
                self.assertIs(self.quiet(incident(modified_dt=when, **near())), False)
        self.assertIs(self.quiet(incident(modified_dt="soon", pct_contained=100, **near())), True)

    def test_an_unreadable_feed_time_is_not_quiet_by_age(self):
        for pct, expected in ((None, False), (100, True)):
            content = {**feed(incident(modified_dt=self.OLD, pct_contained=pct, **near())), "generated_utc": "soon"}
            self.assertIs(board(content)["features"][0]["properties"]["quiet"], expected)

    def test_quiet_fires_come_last_and_each_group_keeps_its_order(self):
        got = rows(incident("done-inside", pct_contained=100, **near(0, near_inside_kv="230")),
                   incident("old-near", modified_dt=self.OLD, **near(2)),
                   incident("live-far", **near(20)),
                   incident("live-near", **near(1)))
        self.assertEqual([(r["order"], r["fire_id"], r["quiet"]) for r in got],
                         [(1, "live-near", False), (2, "live-far", False),
                          (3, "done-inside", True), (4, "old-near", True)])


class WindingDownTest(unittest.TestCase):
    """90 % contained with a perimeter over 14 days old. feed() is of 2026-07-14T21:20Z."""
    OLD, FRESH = "2026-06-01T00:00Z", "2026-07-14T18:00Z"

    def quiet(self, *features):
        return row(*features)["quiet"]

    def fire(self, pct=95, mapped=OLD, **near_over):
        """A fire whose incident record is of today."""
        return (perimeter(irwin_id="a", updated_dt=mapped, **near(**near_over)),
                incident("i", irwin_id="a", pct_contained=pct, modified_dt=self.FRESH))

    def test_at_90_but_not_at_89(self):
        for pct, expected in ((90, True), (95, True), (89, False), (89.9, False), (None, False)):
            with self.subTest(pct=pct):
                self.assertIs(self.quiet(*self.fire(pct)), expected)

    def test_a_perimeter_of_exactly_14_days_is_not_old_enough(self):
        for mapped, expected in (("2026-06-30T21:20:00Z", False), ("2026-06-30T21:19:00Z", True),
                                 (None, False), ("soon", False)):
            with self.subTest(mapped=mapped):
                self.assertIs(self.quiet(*self.fire(mapped=mapped)), expected)

    def test_only_the_newest_perimeter_counts(self):
        self.assertIs(self.quiet(*self.fire(), perimeter(irwin_id="a", updated_dt=self.FRESH, **near())), False)

    def test_newer_heat_outside_the_perimeter_keeps_the_fire_live(self):
        self.assertIs(self.quiet(*self.fire(heat_outside_utc="2026-07-14T19:00:00Z")), False)

    def test_an_unreadable_feed_time_keeps_the_fire_live(self):
        content = {**feed(*self.fire()), "generated_utc": "soon"}
        self.assertIs(board(content)["features"][0]["properties"]["quiet"], False)

    def test_without_a_perimeter_only_the_age_of_the_records_counts(self):
        self.assertIs(self.quiet(incident(pct_contained=95, modified_dt=self.FRESH, **near())), False)
        self.assertIs(self.quiet(incident(pct_contained=95, modified_dt=self.OLD, **near())), True)

    def test_a_newer_lower_figure_wins_over_90(self):
        june = perimeter(irwin_id="a", pct_contained=96, updated_dt=self.OLD, **near())
        self.assertIs(self.quiet(june, incident("i", irwin_id="a", pct_contained=60, modified_dt=self.FRESH)), False)

    def test_an_incident_inside_the_outline_does_not_wind_the_fire_down(self):
        big = perimeter(irwin_id="big", updated_dt=self.OLD, **near(0, near_inside_kv="230"))
        fresh = incident("other", pct_contained=95, modified_dt=self.FRESH)
        self.assertIs(self.quiet(big, fresh), False)

    def test_a_status_to_report_stays_live(self):
        then, now = self.fire(mapped="2026-05-01T00:00Z", mi=3)[0], self.fire(mi=1)
        mark = {"generated_utc": "2026-07-14T13:00:00Z", "feed_status": ALL_OK, "features": [then]}
        got = board(feed(*now, feed_status=ALL_OK), mark=mark)["features"][0]["properties"]
        self.assertEqual((got["status"], got["contained_pct"], got["quiet"]), ("Nearer", 95, False))


def mapped(**props):
    return perimeter(**{"updated_dt": "2026-07-14T18:00:00Z", **props})


class SmallTest(unittest.TestCase):
    def small(self, *features):
        return row(*features)["small"]

    def test_under_10_acres_as_the_row_prints_the_size(self):
        for acres, expected in ((9.9, True), (9.94, True), (9.96, False), (10, False), (0.2, True), (0, False),
                                (None, False)):
            with self.subTest(acres=acres):
                self.assertIs(self.small(incident(acres=acres, **near())), expected)

    def test_the_largest_size_of_any_record_counts(self):
        for outline, reported, stated, expected in ((2, 500, None, False), (2, None, 500, False), (500, 2, None, False),
                                                    (2, 3, 4, True), (None, None, 3, True), (None, None, None, False)):
            with self.subTest(outline=outline, reported=reported, stated=stated):
                got = self.small(mapped(irwin_id="a", gis_acres=outline, acres=stated, **near()),
                                 incident(irwin_id="a", acres=reported))
                self.assertIs(got, expected)

    def test_a_line_at_the_fire_keeps_it(self):
        for over, expected in (({"mi": 0, "near_inside_kv": "230"}, False), ({"mi": 0}, False),
                               ({"near_unk_mi": 0}, False), ({"near_unk_mi": 0.1}, False), ({"near_unk_mi": 0.2}, True),
                               ({"mi": 0.1}, False), ({"mi": 0.11}, True)):
            with self.subTest(over=over):
                self.assertIs(self.small(mapped(gis_acres=2, **near(**over))), expected)

    def test_a_status_to_report_keeps_it(self):
        mark = {"generated_utc": "2026-07-14T13:00:00Z", "feed_status": ALL_OK, "features": []}
        got = board(feed(incident(acres=2, **near()), feed_status=ALL_OK), mark=mark)["features"][0]["properties"]
        self.assertEqual((got["status"], got["small"]), ("New on the list", False))

    def test_a_fire_that_may_be_new_is_not_small(self):
        mark = {"generated_utc": "2026-07-14T13:00:00Z", "feed_status": ALL_OK, "features": [],
                "replies": {"incidents": {"rows": 1, "count": 2}}}
        got = board(feed(incident(acres=2, **near()), feed_status=ALL_OK), mark=mark)["features"][0]["properties"]
        self.assertEqual((got["status"], got["small"]), ("Cannot compare", False))

    def test_a_record_the_row_does_not_show_counts(self):
        old, fresh = "2026-07-10T00:00Z", "2026-07-14T18:00Z"
        shown = (perimeter(irwin_id="a", gis_acres=3, updated_dt=fresh, **near()),
                 incident("i", irwin_id="a", acres=3, modified_dt=fresh))
        self.assertIs(self.small(*shown), True)
        for what, other in (("outline", perimeter(irwin_id="a", gis_acres=5000, updated_dt=old, **near())),
                            ("outline without a size", perimeter(irwin_id="a", updated_dt=old, **near())),
                            ("own report", incident("i", irwin_id="a", acres=800, modified_dt=old)),
                            ("report inside the outline", incident("other", acres=800, modified_dt=old))):
            with self.subTest(what=what):
                self.assertIs(self.small(*shown, other), False)

    def test_newer_heat_outside_the_outline_keeps_it(self):
        self.assertIs(self.small(mapped(gis_acres=2, heat_outside_utc="2026-07-14T19:00:00Z", **near())), False)

    def test_an_outline_without_a_readable_time_keeps_it(self):
        """Satellite heat outside it was then never looked for."""
        for time in (None, "", "soon"):
            with self.subTest(time=time):
                self.assertIs(self.small(mapped(gis_acres=2, updated_dt=time, **near())), False)


def hotspot(lon, lat):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {"_type": "hotspot", "age_hours": 1.0}}


SOURCES = ("perimeters_us", "perimeters_ca", "incidents")
ALL_OK = dict.fromkeys(SOURCES, "ok")
# Two places of heat, far from each other and from the fire of `incident()`.
HEAT = (hotspot(-100.0, 40.0), hotspot(-101.0, 40.0))


def raises(*args):
    raise RuntimeError("stand-in failure")


def line_beside(geometry, index):
    return {"classes": {"500": [100.0, LINE_ROW], "345": None, "200": None, "100": None, "unk": None}, "inside": []}


def stand_in(load_index=lambda path: {}, nearest=line_beside):
    module = types.ModuleType("wildfire_near")
    module.load_index, module.nearest = load_index, nearest
    return module


class HeatCountTest(unittest.TestCase):
    def run_main(self, content, module, index=True):
        """(the board written, what was printed)."""
        err = io.StringIO()
        with tempfile.TemporaryDirectory() as folder:
            source, out = Path(folder) / "feed.geojson", Path(folder) / "board.gz"
            source.write_text(json.dumps(content))
            argv = ["x", "--feed", str(source), "-o", str(out), *(["--index", "lines.json.gz"] if index else [])]
            with mock.patch.dict(sys.modules, {"wildfire_near": module}), mock.patch.object(sys, "argv", argv), \
                    contextlib.redirect_stderr(err):
                build_wildfire_board.main()
            return json.loads(gzip.decompress(out.read_bytes())), err.getvalue()

    def check_not_counted(self, content, module, index=True):
        out, err = self.run_main(content, module, index)
        self.assertIsNone(out["board"]["heat_places"])
        self.assertEqual(len(out["features"]), 1)
        self.assertIn("satellite heat not counted", err)
        return err

    def content(self, *heat, **top):
        return feed(incident(**near(1.0)), *heat, **{"feed_status": ALL_OK, **top})

    def test_without_an_index_it_is_not_counted(self):
        self.check_not_counted(self.content(*HEAT), stand_in(), index=False)

    def test_a_count_reaches_the_file_and_the_summary(self):
        seen = []
        out, err = self.run_main(self.content(*HEAT), stand_in(load_index=lambda path: seen.append(path) or {}))
        self.assertEqual(out["board"]["heat_places"], 2)
        self.assertEqual(seen, ["lines.json.gz"])
        self.assertIn("2 places of satellite heat, no fire report", err)

    def test_no_heat_is_written_as_0(self):
        out, err = self.run_main(self.content(), stand_in())
        self.assertEqual(out["board"]["heat_places"], 0)
        self.assertIsNotNone(out["board"]["heat_places"])
        self.assertIn("0 places of satellite heat", err)

    def test_a_source_that_is_not_ok_gives_null(self):
        for source in SOURCES:
            for status in ({**ALL_OK, source: "degraded"}, {k: v for k, v in ALL_OK.items() if k != source}):
                with self.subTest(source=source, status=status):
                    self.check_not_counted(self.content(*HEAT, feed_status=status), stand_in())
        self.check_not_counted(feed(incident(**near(1.0)), *HEAT), stand_in())

    def test_a_us_list_a_row_short_gives_null(self):
        for source in ("perimeters_us", "incidents"):
            for count, counted in ((300, False), (299, True)):
                with self.subTest(source=source, count=count):
                    content = self.content(*HEAT, replies={source: {"rows": 299, "count": count}})
                    if counted:
                        self.assertEqual(self.run_main(content, stand_in())[0]["board"]["heat_places"], 2)
                    else:
                        self.check_not_counted(content, stand_in())

    def test_a_failure_gives_null_and_the_rows_are_written(self):
        for label, module, printed in (("nearest", stand_in(nearest=raises), "RuntimeError: stand-in failure"),
                                       ("load_index", stand_in(load_index=raises), "RuntimeError: stand-in failure"),
                                       ("no module", None, "ModuleNotFoundError: ")):
            with self.subTest(label):
                self.assertIn(printed, self.check_not_counted(self.content(*HEAT), module))


LINE_DATE = "2026-11-30"
LINE_ROW = [7, 230, "Owner", "|BPAT|", [[0, 0], [1, 1]], "|USA|", "|USA1E|", "|WECC|"]
INSIDE_LAT, BROKEN_LAT = 45, 80
LISTED_THEN = "2026-07-14T12:40:00Z"  # 05:40 PDT; the feed's 21:20Z is 14:20 PDT, so the mark is 06:00 PDT
DATA_THEN, DATA_NOW = "2026-07-14T09:00Z", "2026-07-14T18:40Z"


def nearest_by_place(geometry, index):
    """A line of 230 kV as many miles away as the shape's first vertex is degrees west of 60 W; south of INSIDE_LAT
    the line is inside; north of BROKEN_LAT it cannot be measured."""
    vertex = geometry["coordinates"]
    while isinstance(vertex[0], list):
        vertex = vertex[0]
    x, y = vertex
    if y > BROKEN_LAT:
        raise RuntimeError("stand-in failure")
    inside = y < INSIDE_LAT
    hit = [0.0 if inside else round(-60 - x, 5) * MILE_M, LINE_ROW, [x, y], [x, y]]
    return {"classes": {"500": None, "345": None, "200": hit, "100": None, "unk": None},
            "inside": [[LINE_ROW, 800.0]] if inside else []}


def loaded(path):
    return {"error_m": 50.0, "osm_date": LINE_DATE}


def report(fire_id, mi, lat=60, when=DATA_NOW, **props):
    return incident(fire_id, (-60 - mi, lat), modified_dt=when, **props)


def outline(fire_id, mi, lat=60, when=DATA_NOW, **props):
    x = -60 - mi
    feature = perimeter(fire_id, updated_dt=when, **props)
    feature["geometry"]["coordinates"] = [[[x, lat], [x - 0.01, lat], [x - 0.01, lat + 0.01], [x, lat]]]
    return feature


class ChangeTest(unittest.TestCase):
    """The feed gets its near fields from add_near and the same stand-in as the earlier list, as the live feed does."""

    def run_main(self, then, now, *, then_status=ALL_OK, now_status=ALL_OK, module=None, index=True, heat=(),
                 lines_date=LINE_DATE, snapshots=True, then_replies={}, now_replies={}):
        """(the board written, its bytes, what was printed). `then` None leaves the snapshot folder empty."""
        content = feed(*copy.deepcopy(now), *heat, feed_status=now_status, lines_date=lines_date, replies=now_replies)
        add_near(content["features"], loaded(None), nearest_by_place)
        err = io.StringIO()
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            kept, source, out = folder / "kept", folder / "feed.geojson", folder / "board.gz"
            kept.mkdir()
            if then is not None:
                source.write_text(json.dumps({**feed(*then, feed_status=then_status, replies=then_replies),
                                              "generated_utc": LISTED_THEN}))
                with contextlib.redirect_stderr(io.StringIO()):
                    write_snapshot(source, kept)
            source.write_text(json.dumps(content))
            before = sorted(p for p in folder.rglob("*"))
            argv = ["x", "--feed", str(source), "-o", str(out), *(["--index", "lines.json.gz"] if index else []),
                    *(["--snapshots", str(kept)] if snapshots else [])]
            with mock.patch.dict(sys.modules, {"wildfire_near": module or stand_in(loaded, nearest_by_place)}), \
                    mock.patch.object(sys, "argv", argv), contextlib.redirect_stderr(err):
                build_wildfire_board.main()
            self.assertEqual(sorted(p for p in folder.rglob("*")), sorted([*before, out]))
            raw = out.read_bytes()
        return json.loads(gzip.decompress(raw)), raw, err.getvalue()

    def rows(self, then, now, **options):
        out, _, err = self.run_main(then, now, **options)
        self.assertNotIn("WARNING", err)
        self.assertEqual(out["board"]["mark_utc"], LISTED_THEN)
        return [f["properties"] for f in out["features"]]

    def check(self, then, now, status, nearest, earlier, earlier_utc="2026-07-14T09:00:00Z", **options):
        got, = self.rows([then], [now], **options)
        self.assertEqual((got["status"], got["nearest_mi"], got["earlier_mi"], got["earlier_utc"]),
                         (status, nearest, earlier, earlier_utc))
        return got

    def check_cannot(self, then, now, nearest, **options):
        self.check(then, now, "Cannot compare", nearest, None, None, **options)

    def test_a_reported_change_is_not_quiet_at_100_percent(self):
        then = report("a", 5, when=DATA_THEN)
        got = self.check(then, report("a", 3, pct_contained=100), "Nearer", 3.0, 5.0)
        self.assertIs(got["quiet"], False)
        got = self.check(then, report("a", 5, pct_contained=100), "No change", 5.0, 5.0)
        self.assertIs(got["quiet"], True)

    # Rule 1
    def test_a_distance_not_worked_out_then_cannot_be_compared(self):
        got = self.rows([report("a", 5, lat=81, when=DATA_THEN), report("b", 9)], [report("a", 5), report("b", 9)])
        self.assertEqual([(r["fire_id"], r["status"], r["earlier_mi"], r["earlier_utc"]) for r in got],
                         [("a", "Cannot compare", None, None), ("b", "No newer data", 9.0, "2026-07-14T18:40:00Z")])

    def test_a_fire_beyond_30_mi_then_and_near_now_cannot_be_compared(self):
        self.check_cannot(report("a", 40, when=DATA_THEN), report("a", 20), 20)

    def test_a_us_list_not_ok_now_cannot_be_compared(self):
        self.check_cannot(outline("a", 5, when=DATA_THEN), outline("a", 3), 3.0,
                          now_status={**ALL_OK, "perimeters_us": "degraded"})
        self.check_cannot(report("a", 5, when=DATA_THEN), report("a", 3), 3.0,
                          now_status={**ALL_OK, "incidents": "failed"})
        self.check_cannot(report("b", 9), report("a", 3), 3.0, now_status={**ALL_OK, "incidents": "failed"})

    def test_only_the_list_a_fire_is_measured_from_has_to_be_ok(self):
        self.check(report("a", 5, when=DATA_THEN), report("a", 3), "Nearer", 3.0, 5.0,
                   now_status={**ALL_OK, "perimeters_us": "failed", "perimeters_ca": "failed"})

    def test_the_canadian_list_not_ok_then_or_now_cannot_be_compared(self):
        then, now = outline("a", 5, when=DATA_THEN, country="CA"), outline("a", 3, country="CA")
        bad = {**ALL_OK, "perimeters_ca": "failed"}
        self.check(then, now, "Nearer", 3.0, 5.0)
        self.check_cannot(then, now, 3.0, now_status=bad)
        self.check_cannot(then, now, 3.0, then_status=bad)
        self.assertEqual(self.rows([then], [], now_status=bad), [])

    def test_a_canadian_outline_without_an_id_gives_one_row(self):
        self.check_cannot(outline(None, 5, when=DATA_THEN, country="CA"), outline(None, 3, country="CA"), 3.0)

    # Rule 2
    def test_a_fire_not_listed_then_is_new(self):
        got = self.rows([], [report("a", 5)])
        self.assertEqual([(r["status"], r["earlier_mi"], r["earlier_utc"]) for r in got],
                         [("New on the list", None, None)])
        self.assertEqual(self.rows([], [outline("a", 5, country="CA")],
                                   then_status={**ALL_OK, "perimeters_ca": "failed"})[0]["status"], "New on the list")

    # Rule 3
    def test_a_fire_no_longer_listed_keeps_its_last_facts(self):
        then = outline("a", 3.4, when=DATA_THEN, name="Smith", state="US-OR", gis_acres=120)
        out, _, _ = self.run_main([then], [])
        got, = (f["properties"] for f in out["features"])
        self.assertEqual({k: got[k] for k in KEYS}, {
            "fire_id": "a", "status": "No longer listed", "band": SIX, "measured_from": "Perimeter",
            "nearest_mi": 3.4, "nearest_kv": 230, "acres": 120, "contained_pct": None, "quiet": False, "small": False,
            "order": 1, "fire": "Smith Fire, OR", "owner": "Owner / BPAT", "earlier_mi": 3.4,
            "earlier_utc": "2026-07-14T09:00:00Z", "state": "OR", "data_utc": "2026-07-14T09:00:00Z",
            "near_key": None, "countries": "|USA|", "admin1": "|USA1E|", "ba": "|BPAT|", "nerc": "|WECC|"})

    def test_gone_fires_without_a_row_enter_no_count(self):
        for then in (report("a", 40), report("a", 5, type_cat="RX"), report("a", 5, lat=81)):
            out, _, err = self.run_main([then, report("kept", 9)], [report("kept", 9)])
            self.assertNotIn("WARNING", err)
            self.assertEqual([f["properties"]["fire_id"] for f in out["features"]], ["kept"])
            self.assertEqual(out["board"], {"mark_utc": LISTED_THEN, "beyond_30mi": 0, "planned_burns": 0,
                                            "not_worked_out": 0, "heat_places": 0})

    def test_nothing_is_no_longer_listed_while_a_us_list_is_not_ok(self):
        for name in ("perimeters_us", "incidents"):
            self.assertEqual(self.rows([report("a", 5)], [], now_status={**ALL_OK, name: "failed"}), [])

    def test_a_list_a_row_short_makes_no_fire_new_or_gone(self):
        a = report("a", 5)
        for name in ("perimeters_us", "incidents"):
            for count, whole in ((300, False), (299, True), (298, True), (None, True)):
                with self.subTest(name=name, count=count):
                    replies = {name: {"rows": 299, "count": count}}
                    self.assertEqual([r["status"] for r in self.rows([a], [], now_replies=replies)],
                                     ["No longer listed"] if whole else [])
                    self.assertEqual([r["status"] for r in self.rows([], [a], then_replies=replies)],
                                     ["New on the list" if whole else "Cannot compare"])
        short = {"perimeters_us": {"rows": 1, "count": 2}, "incidents": {"rows": 1, "count": 2}}
        self.check(report("a", 5, when=DATA_THEN), report("a", 3), "Nearer", 3.0, 5.0,
                   then_replies=short, now_replies=short)
        self.assertEqual(len(self.rows([a], [], now_replies={"perimeters_ca": {"rows": 1, "count": 2}})), 1)

    def test_a_fire_listed_without_a_place_is_neither_new_nor_gone(self):
        a, b = report("a", 5), report("b", 6, 61)
        for source in ("perimeters_us", "incidents"):
            unplaced = {source: {"rows": 2, "count": 2, "without_geometry": ["a", "i1"]}}
            with self.subTest(source):
                self.assertEqual([(r["fire_id"], r["status"]) for r in self.rows([a, b], [], now_replies=unplaced)],
                                 [("b", "No longer listed")])
                self.assertEqual([(r["fire_id"], r["status"]) for r in self.rows([], [a, b], then_replies=unplaced)],
                                 [("b", "New on the list"), ("a", "Cannot compare")])
        got, = self.rows([], [outline("c", 3), report("a", 3.008, 60.003)], then_replies=unplaced)
        self.assertEqual((got["fire_id"], got["status"]), ("c", "Cannot compare"))

    def test_a_fire_no_longer_listed_has_a_row_beside_a_report_that_was_inside_it(self):
        inside = report("b", 3.008, 60.003, DATA_THEN)
        got = self.rows([outline("a", 3, when=DATA_THEN), inside], [inside])
        self.assertEqual([(r["fire_id"], r["status"]) for r in got], [("a", "No longer listed"), ("b", "Cannot compare")])

    def test_a_gone_outline_takes_nothing_from_a_report_that_is_still_listed(self):
        inside = report(None, 3.008, 60.003, DATA_THEN, irwin_id="irw-b", name="Bear", state="US-OR", pct_contained=40)
        for name, label in (("Ash", "Ash Fire"), (None, "Unnamed fire")):
            then = outline("a", 3, when=DATA_THEN, name=name)
            with self.subTest(name=name):
                out, _, _ = self.run_main([then, inside], [inside])
                gone, listed = out["features"]
                self.assertEqual([gone["properties"][k] for k in ("fire_id", "status", "fire", "contained_pct", "state")],
                                 ["a", "No longer listed", label, None, None])
                self.assertNotEqual(gone["geometry"], listed["geometry"])
                self.assertEqual([listed["properties"][k] for k in ("fire_id", "status", "fire")],
                                 ["irw-b", "Cannot compare", "Bear Fire, OR"])
                # Both gone: one row with the facts of the mark.
                got, = self.rows([then, inside], [])
                self.assertEqual((got["fire"], got["contained_pct"]), ("Ash Fire, OR" if name else "Bear Fire, OR", 40))

    # Rule 4
    def test_a_fire_is_never_compared_with_the_one_around_or_inside_it(self):
        a_then, b_inside = outline("a", 9, when=DATA_THEN), (9.008, 60.003)
        got = self.rows([a_then, report("b", *b_inside, DATA_THEN)], [a_then, outline("b", 3)])
        self.assertEqual({r["fire_id"]: (r["status"], r["nearest_mi"], r["earlier_mi"], r["earlier_utc"]) for r in got},
                         {"a": ("No newer data", 9.0, 9.0, "2026-07-14T09:00:00Z"), "b": ("Cannot compare", 3.0, None, None)})
        got, = self.rows([outline("b", 2, when=DATA_THEN)], [outline("a", 9), report("b", *b_inside)])
        self.assertEqual((got["fire_id"], got["status"], got["nearest_mi"], got["earlier_mi"]),
                         ("a", "Cannot compare", 9.0, None))
        got, = self.rows([outline(None, 9, when=DATA_THEN, country="CA"), report("b", *b_inside, DATA_THEN)],
                         [outline(None, 5, country="CA"), report("b", 5.008, 60.003)])
        self.assertEqual((got["status"], got["earlier_mi"]), ("Cannot compare", None))

    def test_the_agency_id_tells_records_apart_before_the_shared_fire_id(self):
        then = report("f", 9, when=DATA_THEN, irwin_id="i1")
        self.check(then, report("f", 3, irwin_id="i1"), "Nearer", 3.0, 9.0)
        self.check(then, report("f", 3), "Nearer", 3.0, 9.0)
        self.check_cannot(then, report("f", 3, irwin_id="i2"), 3.0)

    def test_a_fire_with_several_perimeters_cannot_be_compared(self):
        far, before, after = outline("a", 9, when="2026-07-14T10:00Z"), outline("a", 3, 61, DATA_THEN), outline("a", 3, 61)
        for then, now in (([far, before], [far, after]), ([far], [far, after]), ([far, before], [after])):
            got, = self.rows(then, now)
            self.assertEqual((got["status"], got["nearest_mi"], got["earlier_mi"]), ("Cannot compare", 3.0, None))

    def test_a_point_and_an_outline_cannot_be_compared(self):
        self.check_cannot(report("a", 8, when=DATA_THEN), outline("a", 1), 1.0)
        self.check_cannot(outline("a", 1, when=DATA_THEN), report("a", 8), 8.0)
        self.check_cannot(report("a", 8, when=DATA_NOW), outline("a", 1), 1.0)

    # Rule 5
    def test_data_no_newer_than_at_the_mark(self):
        full = "2026-07-14T18:40:00Z"
        self.check(report("a", 5, when=DATA_NOW), report("a", 3, when=full), "No newer data", 3.0, 5.0, full)
        self.check(report("a", 5, when="2026-07-14T11:40:00-07:00"), report("a", 3), "No newer data", 3.0, 5.0, full)
        self.check(report("a", 5, when=DATA_NOW), report("a", 3, when=DATA_THEN), "No newer data", 3.0, 5.0, full)
        self.check(outline("a", 5, when=DATA_NOW), outline("a", 5, lat=40), "No newer data", 0, 5.0, full)

    def test_data_without_a_time_is_no_newer_data(self):
        self.check(report("a", 5, when=None), report("a", 3), "No newer data", 3.0, 5.0, None)
        self.check(report("a", 5, when=DATA_THEN), report("a", 3, when=None), "No newer data", 3.0, 5.0)

    # Rule 6
    def test_a_line_that_is_now_inside(self):
        got = self.check(outline("a", 1.5, when=DATA_THEN), outline("a", 1.5, lat=40), "Line now inside", 0, 1.5)
        self.assertEqual(got["band"], INSIDE)

    def test_a_touch_then_and_a_line_inside_now(self):
        self.check(outline("a", 0, when=DATA_THEN), outline("a", 0, lat=40), "Line now inside", 0, 0.1)

    # Rules 7 and 8
    def test_nearer_and_farther(self):
        self.check(report("a", 6.2, when=DATA_THEN), report("a", 4.4), "Nearer", 4.4, 6.2)
        self.check(report("a", 4.4, when=DATA_THEN), report("a", 6.2), "Farther", 6.2, 4.4)

    def test_just_over_and_just_under_250_m(self):
        # 250 m is 0.15534 mi; 2.1553 and 2.1554 both print as 2.2.
        self.check(report("a", 2, when=DATA_THEN), report("a", 2.1554), "Farther", 2.2, 2.0)
        self.check(report("a", 2, when=DATA_THEN), report("a", 2.1553), "No change", 2.2, 2.0)
        self.check(report("a", 2.1554, when=DATA_THEN), report("a", 2), "Nearer", 2.0, 2.2)
        self.check(report("a", 2.1553, when=DATA_THEN), report("a", 2), "No change", 2.0, 2.2)

    def test_a_line_inside_then_and_outside_now(self):
        self.check(outline("a", 0, lat=40, when=DATA_THEN), outline("a", 1.5), "Farther", 1.5, 0)
        self.check(outline("a", 0, lat=40, when=DATA_THEN), outline("a", 0.1), "No change", 0.1, 0)

    # Rule 9
    def test_no_change(self):
        self.check(report("a", 2.01, when=DATA_THEN), report("a", 1.99), "No change", 2.0, 2.0)
        self.check(report("a", 22.4, when=DATA_THEN), report("a", 22.0), "No change", 22, 22)
        self.check(outline("a", 0, lat=40, when=DATA_THEN), outline("a", 0, lat=41), "No change", 0, 0)

    # Whole lists
    def test_a_fire_that_moves_beyond_30_mi_is_counted_and_not_gone(self):
        out, _, _ = self.run_main([report("a", 29, when=DATA_THEN)], [report("a", 31)])
        self.assertEqual((out["features"], out["board"]["beyond_30mi"]), ([], 1))

    def test_a_planned_burn_retyped_as_a_wildfire_is_compared(self):
        self.check(report("a", 5, when=DATA_THEN, type_cat="RX"), report("a", 3, type_cat="WF"), "Nearer", 3.0, 5.0)

    def test_rows_are_ordered_by_status_then_distance(self):
        then = [outline("inside", 9, 60, DATA_THEN), report("nearer", 9, 61, DATA_THEN),
                report("gone", 7, 62, DATA_THEN), report("farther", 4, 63, DATA_THEN),
                report("same", 3, 64, DATA_THEN), report("old", 2, 65, DATA_NOW), report("cannot", 40, 66, DATA_THEN),
                report("nearer2", 9, 67, DATA_THEN)]
        now = [report("cannot", 1, 66), report("old", 2, 65), report("same", 3, 64), report("farther", 5, 63),
               report("new", 8, 68), report("nearer", 8.5, 61), report("nearer2", 6, 67), outline("inside", 9, 40)]
        got = self.rows(then, now)
        self.assertEqual([(r["order"], r["fire_id"], r["status"]) for r in got], [
            (1, "inside", "Line now inside"), (2, "nearer2", "Nearer"), (3, "nearer", "Nearer"),
            (4, "new", "New on the list"), (5, "gone", "No longer listed"), (6, "farther", "Farther"),
            (7, "cannot", "Cannot compare"), (8, "old", "No newer data"), (9, "same", "No change")])

    def test_equal_bytes_twice(self):
        then = [report("a", 6.2, when=DATA_THEN), report("b", 3, 61), report("c", 3, 62)]
        now = [report("a", 4.4), report("d", 3, 63), report("c", 3, 62)]
        first = self.run_main(then, now)[1]
        self.assertEqual(first, self.run_main(then[::-1], now[::-1])[1])

    # No comparison
    def check_none(self, then=(report("a", 5, when=DATA_THEN), report("gone", 5, 61)), warning=None, heat_places=1,
                   **options):
        out, _, err = self.run_main(then, [report("a", 3)], heat=[hotspot(-61, 70)], **options)
        self.assertEqual([(f["properties"]["status"], f["properties"]["nearest_mi"], f["properties"]["earlier_mi"],
                           f["properties"]["earlier_utc"]) for f in out["features"]],
                         [("Cannot compare", 3.0, None, None)])
        self.assertIsNone(out["board"]["mark_utc"])
        self.assertEqual(out["board"]["heat_places"], heat_places)
        warnings = [line for line in err.splitlines() if "not compared" in line]
        self.assertEqual(len(warnings), 1 if warning else 0, err)
        if warning:
            self.assertIn(warning, warnings[0])

    def test_no_earlier_list(self):
        self.check_none(then=None)
        self.check_none(snapshots=False)
        self.check_none(then_status={**ALL_OK, "incidents": "failed"})

    def test_a_failed_comparison_leaves_the_rows_and_the_heat_count(self):
        self.check_none(module=stand_in(lambda path: {**loaded(path), "osm_date": "2026-12-15"}, nearest_by_place),
                        warning="line data of 2026-11-30 in the feed, of 2026-12-15 in the index")
        self.check_none(lines_date=None, module=stand_in(lambda path: {**loaded(path), "osm_date": None},
                                                         nearest_by_place), warning="line data of None")
        with mock.patch.dict(sys.modules, {"wildfire_change": None}):
            self.check_none(warning="ModuleNotFoundError")
        with mock.patch("wildfire_change.presence", raises):
            self.check_none(warning="RuntimeError: stand-in failure")

    def test_without_lines_there_is_neither_comparison_nor_heat_count(self):
        self.check_none(index=False, heat_places=None, warning="--snapshots needs --index")
        self.check_none(module=stand_in(loaded, raises), heat_places=None, warning="no fire of the earlier list")
        self.check_none(module=stand_in(raises, nearest_by_place), heat_places=None, warning="RuntimeError")

    def test_a_failed_heat_count_leaves_the_comparison(self):
        out, _, err = self.run_main([report("a", 5, when=DATA_THEN)], [report("a", 3)], heat=[hotspot(-61, 85)])
        self.assertIn("satellite heat not counted", err)
        self.assertIsNone(out["board"]["heat_places"])
        self.assertEqual(out["features"][0]["properties"]["status"], "Nearer")

    def test_the_index_is_loaded_once_for_both(self):
        seen = []
        out, _, err = self.run_main([report("a", 5, when=DATA_THEN)], [report("a", 3)], heat=[hotspot(-61, 70)],
                                    module=stand_in(lambda path: seen.append(path) or loaded(path), nearest_by_place))
        self.assertEqual(seen, ["lines.json.gz"])
        self.assertEqual((out["board"]["heat_places"], out["board"]["mark_utc"]), (1, LISTED_THEN))
        self.assertIn(f"compared with the list of {LISTED_THEN}", err)


# (fire_id, nearest_mi, nearest_kv, measured_from, band, fire), in row order.
EXPECTED = [
    ("sample-09", 0, 230, "Perimeter", INSIDE, "Cedar Ridge Fire, CA"),
    ("sample-16", 0, 230, "Perimeter", INSIDE, "Rattlesnake Fire, WA"),
    ("sample-05", 0.1, 138, "Perimeter", TWO, "Antelope Butte Fire, NV"),
    ("sample-10", 0.6, 115, "Perimeter", TWO, "Dry Lake Fire, WA"),
    ("sample-06", 1.2, 345, "Perimeter", TWO, "Jones Fire, ID"),
    ("sample-03", 1.9, 500, "Perimeter", TWO, "Smith Fire, OR"),
    ("sample-04", 3.1, 230, "Perimeter", SIX, "South Fork Little Butte Creek Complex Fire, OR"),
    ("sample-11", 3.9, 230, "Perimeter", SIX, "Bear Gulch Fire, MT"),
    ("ca--124.60-51.90", 4.0, 500, "Estimated outline", SIX, "Unnamed fire, Canada"),
    ("sample-17", 6.2, 345, "Perimeter", THIRTY, "Coyote Fire, NM"),
    ("sample-07", 8.0, 500, "Reported point", THIRTY, "Mesa Fire, AZ"),
    ("sample-12", 11, 345, "Perimeter", THIRTY, "Pinyon Fire, UT"),
    ("sample-01", 14, 500, "Reported point", THIRTY, "Unnamed fire, OR"),
    ("sample-02", 17, 230, "Reported point", THIRTY, "Unnamed fire, CA"),
    ("sample-15", 22, 500, "Perimeter", THIRTY, "Willow Spring Fire, CA"),
    ("sample-08", 10, 345, "Reported point", THIRTY, "Unnamed fire, NV"),  # quiet: 100 % contained
]
# Three vertices of the real 500 kV line beside Smith Fire (OpenStreetMap way 56392650).
SMITH_LINE = [(-120.089888, 42.662957), (-120.091269, 42.637789), (-120.09263, 42.612597)]


class FeedSampleTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.feed = json.loads(FEED_NOW.read_text(encoding="utf-8"))
        cls.board = board(cls.feed)
        cls.records = [f for f in cls.feed["features"] if f["properties"]["_type"] in ("perimeter", "incident")]
        cls.stretches = [f for f in cls.feed["features"] if f["properties"]["_type"] == "near_line"]

    def fire_records(self, key):
        return [f for f in self.records if f["properties"].get("near_key") == key]

    def only(self, key, kind):
        found = [f for f in self.stretches if (f["properties"]["near_key"], f["properties"]["kind"]) == (key, kind)]
        self.assertEqual(len(found), 1, (key, kind))
        return found[0]

    def key_of(self, fire_id):
        return next(f["properties"]["near_key"] for f in self.records if f["properties"].get("fire_id") == fire_id)

    def test_rows_and_counts(self):
        got = [tuple(f["properties"][k] for k in
                     ("fire_id", "nearest_mi", "nearest_kv", "measured_from", "band", "fire"))
               for f in self.board["features"]]
        self.assertEqual(got, EXPECTED)
        self.assertEqual(self.board["board"], {"mark_utc": None, "beyond_30mi": 2, "planned_burns": 1,
                                               "not_worked_out": 1, "heat_places": None})

    def test_rows_match_the_sample_board(self):
        sample = json.loads(SAMPLE_BOARD.read_text(encoding="utf-8"))
        listed = [f for f in sample["features"] if f["properties"]["status"] != "No longer listed"]
        self.assertEqual(len(listed), len(self.board["features"]))
        mine = {f["properties"]["fire_id"]: f for f in self.board["features"]}
        own = {"status", "order", "earlier_mi", "earlier_utc"}
        for want in listed:
            w = want["properties"]
            with self.subTest(fire_id=w["fire_id"]):
                got = mine[w["fire_id"]]
                self.assertEqual(got["geometry"], want["geometry"])
                self.assertEqual({k: v for k, v in got["properties"].items() if k not in own},
                                 {k: v for k, v in w.items() if k not in own})
        for key in ("generated_utc", "feed_status", "feed_last_ok", "lines_date"):
            self.assertEqual(self.board[key], sample[key], key)
        self.assertEqual({**self.board["board"], "mark_utc": sample["board"]["mark_utc"]}, sample["board"])

    def test_stretches_come_last_and_their_keys_name_one_fire_each(self):
        kinds = [f["properties"]["_type"] for f in self.feed["features"]]
        self.assertEqual(kinds[-len(self.stretches):], ["near_line"] * len(self.stretches))
        keys = {}
        for f in self.records:
            p = f["properties"]
            if p["near_result"] == "line":
                keys.setdefault(p.get("fire_id") or "outline", set()).add(p["near_key"])
        self.assertTrue(all(len(k) == 1 for k in keys.values()))
        every = [k for found in keys.values() for k in found]
        self.assertEqual(len(every), len(set(every)))
        self.assertEqual({f["properties"]["near_key"] for f in self.stretches}, set(every))

    def test_links(self):
        links = [f for f in self.stretches if f["properties"]["kind"] == "link"]
        self.assertEqual(len(links), 15)  # 14 rows without a line inside, and the planned burn
        for link in links:
            key, mi = link["properties"]["near_key"], link["properties"]["near_mi"]
            with self.subTest(key=key):
                start, end = link["geometry"]["coordinates"]
                records = self.fire_records(key)
                self.assertEqual({r["properties"]["near_mi"] for r in records}, {mi})
                self.assertAlmostEqual(miles(start, end), mi, delta=0.05)
                outlines = [r for r in records if r["properties"]["_type"] == "perimeter"]
                if outlines:
                    self.assertLess(miles_to_path(start, outlines[0]["geometry"]["coordinates"][0]), 0.01)
                else:
                    self.assertLess(miles(start, records[0]["geometry"]["coordinates"]), 0.01)
                self.assertLess(miles_to_path(end, self.only(key, "near")["geometry"]["coordinates"]), 0.01)

    def test_smith_stretch_follows_the_real_line(self):
        path = self.only(self.key_of("sample-03"), "near")["geometry"]["coordinates"]
        self.assertGreater(miles(path[0], path[-1]), 3.5)
        for vertex in SMITH_LINE:
            self.assertLess(miles_to_path(vertex, path), 0.01)
        a, b, c = SMITH_LINE
        north = (2 * a[0] - b[0], 2 * a[1] - b[1])
        south = (2 * c[0] - b[0], 2 * c[1] - b[1])
        for vertex in path:
            self.assertLess(miles_to_path(vertex, [north, a, b, c, south]), 0.02)
        # The fire's edge is 1.9 mi from the line all round at its nearest.
        ring = next(r for r in self.fire_records(self.key_of("sample-03"))
                    if r["properties"]["_type"] == "perimeter")["geometry"]["coordinates"][0]
        edge = [(a[0] + (b[0] - a[0]) * i / 50, a[1] + (b[1] - a[1]) * i / 50)
                for a, b in zip(ring, ring[1:]) for i in range(50)]
        self.assertAlmostEqual(min(miles_to_path(p, path) for p in edge), 1.9, delta=0.05)

    def test_a_line_inside_has_only_its_stretch_within_the_ring(self):
        for fire_id in ("sample-09", "sample-16"):
            with self.subTest(fire_id=fire_id):
                key = self.key_of(fire_id)
                records = self.fire_records(key)
                ring = next(r for r in records
                            if r["properties"]["_type"] == "perimeter")["geometry"]["coordinates"][0]
                path = self.only(key, "inside")["geometry"]["coordinates"]
                self.assertEqual([f["properties"]["kind"] for f in self.stretches
                                  if f["properties"]["near_key"] == key], ["inside"])
                length = sum(miles(a, b) for a, b in zip(path, path[1:]))
                for record in records:
                    self.assertAlmostEqual(record["properties"]["near_inside_mi"], length, delta=0.05)
                for point in path:
                    self.assertTrue(in_ring(point, ring) or miles_to_path(point, ring) < 0.01, point)


if __name__ == "__main__":
    unittest.main()
