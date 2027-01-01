"""Tests for build_wildfire_history_lines.py: miles worked by hand, then the real cut on invented data.

Miles on the sphere: a degree of latitude is 6371.0088 x pi / 180 / 1.609344 = 69.0934 mi, so 0.05 deg is
3.455, 0.1 deg 6.909, 0.15 deg 10.364, 0.2 deg 13.819, 0.3 deg 20.728. A degree of longitude is that times
the cosine of the latitude: at 40.75 N 0.05 deg is 2.617, 0.1 deg 5.234, 0.15 deg 7.851; at 40.25 N
0.1 deg is 5.273.

Fixtures: scripts/fixtures/fire_history/, invented lines, fires and boundaries: states AA (120 to 119 W) and
BB (119 to 118 W), both 40 to 41 N. recent.geojson holds NIFC records; the state in a record decides only its
size rule.

Deps: stdlib and ogr2ogr; the class that runs the real cut skips without shapely, pyogrio and pyproj.
No network.
"""
import contextlib
import gzip
import importlib.util
import io
import json
import math
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_wildfire_history_lines as fh  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "fire_history"
HAS_GEO = all(importlib.util.find_spec(m) for m in ("shapely", "pyogrio", "pyproj", "numpy"))
DEG_MI = 6371.0088 * math.pi / 180 / 1.609344
KEYS = ["id", "line_id", "line", "nominal_kv", "operator", "year", "fire", "fire_id", "fire_acres", "source",
        "miles", "miles_inside", "spans", "lines_date", "states", "counties", "ba", "nerc"]
# id: (miles, miles_inside, spans); the bow tie's row, which only the real cut makes, is apart.
ROWS = {
    "12:F-E:AA": (5.234, 5.234, [[0.25, 0.5]]),
    "12:F-E:BB": (5.234, 5.234, [[0.5, 0.75]]),
    "12:F-F:AA": (2.617, 7.851, [[0.125, 0.5]]),
    "12:F-F:BB": (0.0, 2.617, [[0.5, 0.625]]),
    "11:F-A:AA": (20.728, 20.728, [[0.125, 0.5]]),
    "11:F-B:AA": (6.909, 13.819, [[0.375, 0.625]]),
    "11:F-D:AA": (0.0, 6.909, [[0.1875, 0.3125]]),
    "16:F-G:AA": (6.909, 6.909, None),
    "17:F-G:AA": (13.819, 13.819, [[0.1, 0.3], [0.7, 0.9]]),
    "11:F-C:AA": (10.364, 10.364, [[0.125, 0.25], [0.625, 0.6875]]),
    "18:F-H:AA": (6.909, 6.909, [[0.25, 0.75]]),
    "19:F-I:AA": (1.382, 1.382, [[0.3, 0.5]]),
}
BOW_TIE = (5.273, 5.273, [[0.166667, 0.333333], [0.666667, 0.833333]])
RECENT = FIXTURES / "recent.geojson"
# OAK (1,000 acres, 40.2 to 40.4) and PINE (500, 40.3 to 40.5) share 6.909 mi of line 11, which OAK takes.
RECENT_ROWS = {
    "11:A1-OAK:AA": (13.819, 13.819, [[0.125, 0.375]]),
    "11:B2-PINE:AA": (6.909, 13.819, [[0.25, 0.5]]),
}
# Milliseconds since 1970, UTC.
END_2024, START_2025, END_2026, START_2027 = 1735689599000, 1735689600000, 1798761599000, 1798761600000


def sphere_miles(coords):
    return [fh.wli.miles(pair) for pair in zip(coords, coords[1:])]


class RectClipper:
    """Stands in for Clipper: axis-parallel rectangles only, any other ring is passed over."""
    repaired = empty = 0

    def __init__(self, sets):
        self.rects = []
        for n, members in enumerate(sets):
            for text in members:
                g = json.loads(text)
                for ring, *_ in [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]:
                    if all(a[0] == b[0] or a[1] == b[1] for a, b in zip(ring, ring[1:])):
                        xs, ys = [c[0] for c in ring], [c[1] for c in ring]
                        self.rects.append((n, (min(xs), min(ys)), (max(xs), max(ys))))

    def intervals(self, axis):
        out = {}
        for first, end in axis.slices:
            for i in range(first, end - 1):
                a, b = axis.points[i], axis.points[i + 1]
                for n, low, high in self.rects:
                    t0, t1 = 0.0, 1.0
                    for k in (0, 1):
                        d = b[k] - a[k]
                        if d:
                            u, v = sorted(((low[k] - a[k]) / d, (high[k] - a[k]) / d))
                            t0, t1 = max(t0, u), min(t1, v)
                        elif not low[k] <= a[k] <= high[k]:
                            t1 = -1.0
                    if t1 > t0:
                        size = axis.metres[i + 1] - axis.metres[i]
                        out.setdefault(n, []).append((axis.metres[i] + t0 * size, axis.metres[i] + t1 * size))
        return out


def fake_boundaries(fields):
    features = json.loads((FIXTURES / "states.geojson").read_text(encoding="utf-8"))["features"]
    return {"states": ([json.dumps(f["geometry"]) for f in features],
                       [f["properties"]["stusps"] for f in features])}


def fake_tag(features, scope, label, prefer=None, fields=None):
    fake_tag.seen = {f["properties"]["id"]: f["geometry"] for f in features}
    for f in features:
        f["properties"].update({name: "|none|" for name in fields})


def run(*extra, lines=FIXTURES / "lines.geojson", fires=FIXTURES / "fires.geojson", named=False):
    """`named`: the line file is given with --lines, else it stands in for the kept world input."""
    with contextlib.redirect_stdout(io.StringIO()) as out, \
            mock.patch.object(fh.wli, "osm_date", lambda: "2026-08-01"), \
            mock.patch.object(fh.wli, "input_file", lambda: lines):
        fh.main([*(["--lines", str(lines)] if named else []), "--fires", str(fires), *extra])
    return out.getvalue()


def stood_in():
    """The geometry libraries and the boundary files replaced."""
    return mock.patch.multiple(fh, Clipper=RectClipper, segment_miles=sphere_miles), \
        mock.patch.multiple(fh.region_join, load_boundaries=fake_boundaries, tag_features=fake_tag)


def read(path):
    return json.loads(gzip.decompress(path.read_bytes()))


class TestIntervals(unittest.TestCase):
    def test_union_merges_overlaps_and_hairline_gaps(self):
        self.assertEqual(fh.union([(5, 6), (0, 2), (1, 3), (3.005, 4)]), [(0, 4), (5, 6)])
        self.assertEqual(fh.union([(0, 1), (1.02, 2)]), [(0, 1), (1.02, 2)])

    def test_subtract_intersect(self):
        self.assertEqual(fh.subtract([(0, 10)], [(2, 3), (5, 12)]), [(0, 2), (3, 5)])
        self.assertEqual(fh.subtract([(0, 1), (4, 6)], [(0, 5)]), [(5, 6)])
        self.assertEqual(fh.subtract([(0, 1)], [(0, 0.995)]), [])
        self.assertEqual(fh.intersect([(0, 4), (6, 9)], [(3, 7), (9, 10)]), [(3, 4), (6, 7)])


class TestWayRows(unittest.TestCase):
    def setUp(self):
        patch = mock.patch.object(fh, "segment_miles", sphere_miles)
        patch.start()
        self.addCleanup(patch.stop)
        self.axis = fh.Axis([[(-119.0, 40.0), (-119.0, 40.4)]])
        self.tenth = self.axis.metres[-1] / 4

    def fire(self, fid, acres, year=2000):
        return {"id": fid, "acres": acres, "year": year}

    def test_once_a_year_with_ties_by_id_and_across_a_border(self):
        t = self.tenth
        fires = [self.fire("b", 10), self.fire("a", 10), self.fire("c", 10, 2001)]
        rows, outside, zero = fh.way_rows(self.axis, fires, {0: [(0, 3 * t)], 1: [(t, 4 * t)], 2: [(0, t)]},
                                          {"AA": [(0, 2 * t)], "BB": [(2 * t, 4 * t)]})
        self.assertEqual([(fires[r[0]]["id"], r[1], r[2], r[3]) for r in rows], [
            ("a", "AA", 6.909, 6.909), ("a", "BB", 13.819, 13.819),
            ("b", "AA", 6.909, 13.819), ("b", "BB", 0.0, 6.909),
            ("c", "AA", 6.909, 6.909)])
        self.assertEqual((outside, zero), (0.0, 0))

    def test_a_row_of_no_length_in_thousandths_is_counted(self):
        rows, outside, zero = fh.way_rows(self.axis, [self.fire("a", 1)], {0: [(0, 0.5)]},
                                          {"AA": [(0, 4 * self.tenth)]})
        self.assertEqual((rows, outside, zero), ([], 0.0, 1))


class TestFires(unittest.TestCase):
    def record(self, **over):
        return {"event_id": "X", "incid_name": "N", "incid_type": "Wildfire", "burnbndac": 5,
                "ig_date": "2000-01-02", "__geometry": {"type": "Polygon", "coordinates": []}, **over}

    def test_counts_and_merged_records(self):
        fires, kept, left, why = fh.read_fires([
            self.record(), self.record(burnbndac=9, incid_name="M"), self.record(incid_type="Other"),
            self.record(ig_date="1983-12-31"), self.record(ig_date=""), self.record(__geometry=None),
            self.record(event_id=None)])
        self.assertEqual([(f["name"], f["acres"], len(f["geoms"])) for f in fires], [("M", 9, 2)])
        self.assertEqual((dict(kept), dict(left)), ({"Wildfire": 2}, {"Other": 1, "Wildfire": 4}))
        self.assertEqual(dict(why), {"id": 1, "year": 1, "date": 1, "geometry": 1})

    def test_keep_limits_the_geometries_stored(self):
        fires = fh.read_fires([self.record(), self.record(event_id="Y")], keep={"Y"})[0]
        self.assertEqual([(f["id"], len(f["geoms"])) for f in fires], [("X", 0), ("Y", 1)])

    def test_a_missing_field_and_no_records(self):
        row = self.record()
        del row["burnbndac"]
        with self.assertRaisesRegex(SystemExit, "lack the fields burnbndac; present: event_id, ig_date"):
            fh.read_fires([row])
        with self.assertRaisesRegex(SystemExit, "no fire records"):
            fh.read_fires([])


class TestRecentFires(unittest.TestCase):
    def record(self, **over):
        """A record that counts; `over` uses the keys of RECENT_FIELDS, plus `geometry`."""
        values = {"id": "{ab-1}", "name": "N", "type": "WF", "deleted": None, "visible": "Yes",
                  "date": START_2025, "state": "US-OR", "acres": 5000, "calc_acres": None}
        geometry = over.pop("geometry", {"type": "Polygon", "coordinates": [square(0, 0, 1)]})
        values.update(over)
        return {**{fh.RECENT_FIELDS[k]: v for k, v in values.items()}, "__geometry": geometry}

    def read(self, *records):
        return fh.read_recent([("a.geojson", records)])

    def assert_left_out(self, reason, **over):
        fires, kept, why = self.read(self.record(**over))
        self.assertEqual((fires, kept, dict(why)), ([], 0, {reason: 1}))

    def assert_kept(self, **over):
        fires, kept, why = self.read(self.record(**over))
        self.assertEqual((len(fires), kept, dict(why)), (1, 1, {}))
        return fires[0]

    def test_size_by_state(self):
        for state, limit in (("US-OR", 1000), ("US-FL", 500), ("US-GU", 500), (None, 500)):
            with self.subTest(state=state):
                self.assert_left_out("small", state=state, acres=limit - 1)
                self.assertEqual(self.assert_kept(state=state, acres=limit)["acres"], limit)
        self.assert_left_out("small", acres=999.6)
        self.assertEqual(self.assert_kept(acres=1000.7)["acres"], 1000)

    def test_the_other_size_stands_in(self):
        for none in (None, 0):
            with self.subTest(gis=none):
                self.assertEqual(self.assert_kept(acres=none, calc_acres=1000)["acres"], 1000)
                self.assert_left_out("small", acres=none, calc_acres=999)
                self.assert_left_out("no size", acres=none, calc_acres=none)

    def test_each_reason_and_the_first_one_counts(self):
        # In the order of the rule; each record also fails every later test.
        failing = [("type RX", "type", "RX"), ("deleted", "deleted", "Yes"), ("hidden", "visible", None),
                   ("id", "id", None), ("date", "date", None), ("year", "date", END_2024),
                   ("no size", "acres", None), ("small", "acres", 1), ("geometry", "geometry", None)]
        for n, (reason, key, value) in enumerate(failing):
            later = {k: v for _, k, v in reversed(failing[n + 1:]) if k != key}
            with self.subTest(reason=reason):
                self.assert_left_out(reason, **{**later, key: value})
        self.assert_left_out("hidden", visible="No")
        self.assert_left_out("geometry", geometry={"type": "Polygon", "coordinates": []})
        # What -makevalid leaves of a ring without an area.
        self.assert_left_out("geometry", geometry={"type": "LineString", "coordinates": [[0, 0], [1, 1]]})
        self.assert_left_out("type CX", type="CX")
        self.assert_left_out("type None", type=None)

    def test_years_are_after_mtbs_up_to_2026_by_utc(self):
        self.assert_left_out("year", date=END_2024)
        self.assertEqual(self.assert_kept(date=START_2025)["year"], 2025)
        self.assertEqual(self.assert_kept(date=END_2026)["year"], 2026)
        self.assert_left_out("year", date=START_2027)

    def test_the_id_is_poly_irwinid_without_braces(self):
        fire = self.assert_kept(id="{0a1b-cd}")
        self.assertEqual((fire["id"], fire["source"]), ("0A1B-CD", "NIFC"))
        fires, _, why = self.read({**self.record(id=""), "attr_IrwinID": "{filled}"})
        self.assertEqual((fires, dict(why)), ([], {"id": 1}))

    def test_records_of_one_id_in_two_files_are_one_fire(self):
        fires, kept, _ = fh.read_recent([("a", [self.record(acres=1000, name="SMALL")]),
                                         ("b", [self.record(id="AB-1", acres=2000, name="LARGE")])])
        self.assertEqual((kept, [(f["name"], f["acres"], len(f["geoms"])) for f in fires]),
                         (2, [("LARGE", 2000, 2)]))

    def test_an_invalid_ring_is_kept_for_the_clipper_to_repair(self):
        bow_tie = {"type": "Polygon", "coordinates": [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]]}
        fires = self.read(self.record(geometry=bow_tie))[0]
        self.assertEqual(fh.outlines(fires)[0]["geometry"], bow_tie)

    def test_a_missing_field_and_no_records_name_the_file(self):
        row = self.record()
        del row["poly_Acres_AutoCalc"]
        with self.assertRaisesRegex(SystemExit, "b.geojson: fire records lack the fields poly_Acres_AutoCalc"):
            fh.read_recent([("a.geojson", [self.record()]), ("b.geojson", [row])])
        with self.assertRaisesRegex(SystemExit, "b.geojson: no fire records"):
            fh.read_recent([("a.geojson", [self.record()]), ("b.geojson", [])])


def square(x, y, side):
    return [[x, y], [x + side, y], [x + side, y + side], [x, y + side], [x, y]]


def polygon(*rings):
    return json.dumps({"type": "Polygon", "coordinates": list(rings)})


class TestOutline(unittest.TestCase):
    def test_a_vertex_within_the_tolerance_goes_and_one_beyond_it_stays(self):
        near, far = [-119.95, 39.99955], [-119.95, 40.1045]    # 50 m and 500 m off an edge
        a, b, c, d, _ = square(-120.0, 40.0, 0.1)
        got = fh.outline([polygon([a, near, b, c, far, d, a])])
        self.assertEqual(got, {"type": "Polygon", "coordinates": [
            [[-120.0, 40.0], [-119.9, 40.0], [-119.9, 40.1], [-119.95, 40.1045], [-120.0, 40.1], [-120.0, 40.0]]]})

    def test_collapsed_holes_and_parts_are_dropped(self):
        outer, hole, kept = square(-120.0, 40.0, 0.1), square(-119.95, 40.05, 0.001), square(-119.93, 40.02, 0.01)
        got = fh.outline([polygon(outer, hole, kept), polygon(square(-119.5, 40.0, 0.001))])
        self.assertEqual(got["type"], "Polygon")
        self.assertEqual([len(ring) for ring in got["coordinates"]], [5, 5])
        self.assertEqual(got["coordinates"][1][0], [-119.93, 40.02])

    def test_a_fire_of_tiny_parts_keeps_its_largest_rounded(self):
        got = fh.outline([polygon(square(-120.0, 40.0, 0.0005)), polygon(square(-119.500004, 40.0, 0.001))])
        self.assertEqual(got, {"type": "Polygon", "coordinates": [
            [[-119.5, 40.0], [-119.499, 40.0], [-119.499, 40.001], [-119.5, 40.001], [-119.5, 40.0]]]})


class TestMain(unittest.TestCase):
    def setUp(self):
        for patch in stood_in():
            patch.start()
            self.addCleanup(patch.stop)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)

    def test_rows(self):
        out = self.tmp / "a.geojson.gz"
        report = run("-o", str(out))
        got = read(out)
        self.assertEqual(got["type"], "FeatureCollection")
        rows = {f["properties"]["id"]: f for f in got["features"]}
        self.assertEqual(list(rows), list(ROWS))
        for key, (miles, inside, spans) in ROWS.items():
            p = rows[key]["properties"]
            with self.subTest(row=key):
                self.assertEqual(list(p), KEYS)
                self.assertEqual((p["miles"], p["miles_inside"], p["spans"]), (miles, inside, spans))
                self.assertEqual(p["states"], f"|{key[-2:]}|")
        first = rows["11:F-C:AA"]["properties"]
        self.assertEqual([first[k] for k in KEYS[1:10]],
                         ["11", "Invented North", 500, "Invented Power", "2010", "CEDAR", "F-C", 800, "MTBS"])
        self.assertEqual(first["lines_date"], "2026-08-01")
        named = self.tmp / "named.geojson.gz"
        run("-o", str(named), named=True)
        self.assertEqual({f["properties"]["lines_date"] for f in read(named)["features"]}, {None})
        self.assertIsNone(rows["16:F-G:AA"]["properties"]["fire"])
        self.assertEqual(rows["16:F-G:AA"]["geometry"], {"type": "MultiLineString", "coordinates": [
            [[-119.8, 40.1], [-119.8, 40.15]], [[-119.75, 40.15], [-119.75, 40.2]]]})
        self.assertEqual(rows["17:F-G:AA"]["geometry"], {"type": "MultiLineString", "coordinates": [
            [[-119.85, 40.1], [-119.85, 40.2]], [[-119.85, 40.4], [-119.85, 40.5]]]})
        self.assertEqual(rows["11:F-A:AA"]["geometry"],
                         {"type": "LineString", "coordinates": [[-119.5, 40.2], [-119.5, 40.5]]})
        # Tagged on the stretch trimmed by 1 m, which is 0.000009 deg of latitude.
        (low, high), = fake_tag.seen["11:F-A:AA"]["coordinates"]
        self.assertAlmostEqual(low[1], 40.200009, places=6)
        self.assertAlmostEqual(high[1], 40.499991, places=6)
        for text in ("Wildfire: 9 / 3", "Wildland Fire Use: 1 / 0", "Complex: 1 / 0", "Prescribed Fire: 0 / 1",
                     "Other: 0 / 1", "1 for year, 1 for date, 1 for geometry", "outlines repaired: 0",
                     "ways read 11, US overhead ways used 8, in several parts 1",
                     "rows 12, gzipped size", f"{out.stat().st_size:,} bytes", "as 0 miles: 0",
                     "outside every state, once a year: 1.382", "unknown voltage, once a year: 38.001",
                     "1999: 13.085", "2000: 27.637", "2005: 20.728", "BB: 5.234"):
            self.assertIn(text, report)

    def test_counting_writes_nothing_and_reports_the_written_size(self):
        with mock.patch.object(fh, "write_fixed_gz", side_effect=AssertionError("wrote")):
            counted = run()
        one, two = self.tmp / "one.gz", self.tmp / "two.gz"
        run("-o", str(one))
        run("-o", str(two))
        self.assertEqual(one.read_bytes(), two.read_bytes())
        self.assertIn(f"gzipped size {one.stat().st_size:,} bytes", counted)

    def test_the_caps_stop_the_write(self):
        for cap in ("MAX_ROWS", "MAX_BYTES"):
            out = self.tmp / cap / "a.gz"
            with self.subTest(cap=cap), mock.patch.object(fh, cap, 1), \
                    self.assertRaisesRegex(SystemExit, r"12 rows .*gzipped bytes .*--tolerance.*counties"):
                run("-o", str(out))
            self.assertFalse(out.parent.exists())

    def test_outlines_of_the_fires_with_a_row(self):
        out, shapes = self.tmp / "a.gz", self.tmp / "f.gz"
        report = run("-o", str(out), "--fires-out", str(shapes))
        got = read(shapes)
        self.assertEqual(list(got), ["type", "features"])
        self.assertEqual(got["type"], "FeatureCollection")
        fires = {f["properties"]["fire_id"]: f for f in got["features"]}
        # Sorted by year, then id; no fire without a row.
        self.assertEqual(list(fires), ["F-E", "F-F", "F-A", "F-B", "F-D", "F-G", "F-C", "F-H", "F-I"])
        self.assertEqual(set(fires), {f["properties"]["fire_id"] for f in read(out)["features"]})
        self.assertEqual(list(fires["F-C"]["properties"].items()), [
            ("fire_id", "F-C"), ("fire", "CEDAR"), ("year", "2010"), ("fire_acres", 800), ("source", "MTBS")])
        self.assertEqual(fires["F-C"]["geometry"]["type"], "MultiPolygon")
        self.assertEqual(sorted(p[0][2][1] for p in fires["F-C"]["geometry"]["coordinates"]), [40.3, 40.65])
        self.assertEqual(fires["F-G"]["geometry"]["type"], "MultiPolygon")
        self.assertIsNone(fires["F-G"]["properties"]["fire"])
        self.assertEqual(fires["F-A"]["geometry"], {"type": "Polygon", "coordinates": [
            [[-119.6, 40.2], [-119.4, 40.2], [-119.4, 40.5], [-119.6, 40.5], [-119.6, 40.2]]]})
        self.assertIn(f"outlines 9, gzipped size {shapes.stat().st_size:,} bytes", report)

    def test_outlines_alone_the_same_bytes_and_silent_without_the_option(self):
        one, two = self.tmp / "one" / "f.gz", self.tmp / "two" / "f.gz"
        report = run("--fires-out", str(one))
        run("--fires-out", str(two))
        self.assertEqual(list(one.parent.iterdir()), [one])
        self.assertEqual(one.read_bytes(), two.read_bytes())
        self.assertIn(f"wrote {one}", report)
        self.assertNotIn("outlines 9", run("-o", str(self.tmp / "a.gz")))

    def test_the_caps_stop_both_files(self):
        for cap, message in (("MAX_FIRES_BYTES", r"outlines are [\d,]+ gzipped bytes \(limit 1\).*FIRES_TOLERANCE_M"),
                             ("MAX_ROWS", "12 rows"), ("MAX_BYTES", "12 rows")):
            out, shapes = self.tmp / cap / "a.gz", self.tmp / cap / "f.gz"
            with self.subTest(cap=cap), mock.patch.object(fh, cap, 1), self.assertRaisesRegex(SystemExit, message):
                run("-o", str(out), "--fires-out", str(shapes))
            self.assertFalse(out.parent.exists())
        with mock.patch.object(fh, "MAX_FIRES_BYTES", 1), self.assertRaisesRegex(SystemExit, "outlines are"):
            run("--fires-out", str(self.tmp / "alone" / "f.gz"))
        self.assertFalse((self.tmp / "alone").exists())

    def written(self, name, *extra):
        """(report, bytes of the rows file, bytes of the outlines file) of one run."""
        out, shapes = self.tmp / f"{name}.gz", self.tmp / f"{name}-fires.gz"
        report = run("-o", str(out), "--fires-out", str(shapes), *extra)
        return report.replace(str(self.tmp / name), ""), out.read_bytes(), shapes.read_bytes()

    def test_recent_fires_in_both_files(self):
        out, shapes = self.tmp / "a.gz", self.tmp / "f.gz"
        report = run("-o", str(out), "--fires-out", str(shapes), "--recent", str(RECENT))
        rows = {f["properties"]["id"]: f["properties"] for f in read(out)["features"]}
        self.assertEqual(list(rows), [*ROWS, *RECENT_ROWS])
        for key, (miles, inside, spans) in {**ROWS, **RECENT_ROWS}.items():
            with self.subTest(row=key):
                p = rows[key]
                self.assertEqual((p["miles"], p["miles_inside"], p["spans"]), (miles, inside, spans))
                self.assertEqual(p["source"], "NIFC" if key in RECENT_ROWS else "MTBS")
        oak = rows["11:A1-OAK:AA"]
        self.assertEqual([oak[k] for k in ("year", "fire", "fire_id", "fire_acres")],
                         ["2025", "OAK FLAT", "A1-OAK", 1000])
        fires = {f["properties"]["fire_id"]: f for f in read(shapes)["features"]}
        self.assertEqual(list(fires["B2-PINE"]["properties"].items()), [
            ("fire_id", "B2-PINE"), ("fire", "PINE"), ("year", "2025"), ("fire_acres", 500), ("source", "NIFC")])
        self.assertEqual(fires["F-C"]["properties"]["source"], "MTBS")
        self.assertEqual(fires["A1-OAK"]["geometry"], {"type": "Polygon", "coordinates": [
            [[-119.6, 40.2], [-119.4, 40.2], [-119.4, 40.4], [-119.6, 40.4], [-119.6, 40.2]]]})
        # The island, a polygon of its own in the source, is a hole.
        outer, hole = fires["B2-PINE"]["geometry"]["coordinates"]
        self.assertEqual([[min(c), max(c)] for c in zip(*outer)], [[-119.6, -119.4], [40.3, 40.5]])
        self.assertEqual([[min(c), max(c)] for c in zip(*hole)], [[-119.58, -119.54], [40.42, 40.46]])
        for text in ("NIFC records kept: 3\n", "NIFC records left out: 1 for type RX, 1 for deleted, 0 for hidden",
                     "2025: 20.728"):
            self.assertIn(text, report)

    def test_a_gzipped_recent_file_gives_the_same_bytes(self):
        packed = self.tmp / "recent.geojson.gz"
        packed.write_bytes(gzip.compress(RECENT.read_bytes()))
        self.assertEqual(self.written("plain", "--recent", str(RECENT)), self.written("gz", "--recent", str(packed)))

    def test_a_recent_file_with_nothing_that_counts_adds_only_report_lines(self):
        features = json.loads(RECENT.read_text(encoding="utf-8"))["features"]
        nothing = self.tmp / "nothing.geojson"
        nothing.write_text(json.dumps({"type": "FeatureCollection", "features": [
            f for f in features if f["properties"]["attr_IncidentTypeCategory"] == "RX"]}))
        report, rows, shapes = self.written("without")
        with_report, with_rows, with_shapes = self.written("with", "--recent", str(nothing))
        self.assertEqual((with_rows, with_shapes), (rows, shapes))
        self.assertNotIn("NIFC", report)
        self.assertEqual([line for line in with_report.splitlines() if not line.startswith("NIFC ")],
                         report.splitlines())

    def test_a_duplicate_fid_is_refused(self):
        features = json.loads((FIXTURES / "lines.geojson").read_text(encoding="utf-8"))["features"]
        path = self.tmp / "twice.geojson"
        path.write_text(json.dumps({"type": "FeatureCollection", "features": [features[0]] * 2}))
        with self.assertRaisesRegex(SystemExit, "two line rows have the fid 11"):
            run(lines=path)


@unittest.skipUnless(HAS_GEO, "needs shapely, pyogrio, pyproj and numpy")
class TestRealCut(unittest.TestCase):
    """WGS84 miles differ from the sphere's by under 0.4 % here; spans are sphere fractions."""

    def cut(self, *extra):
        """(report, {id: properties}) of a run over the fixtures' boundaries."""
        rj = fh.region_join
        keys = {"states": "stusps", "counties": "GEOID", "ba": "abbrev", "nerc": "code"}
        boundaries = {f: (FIXTURES / f"{f}.geojson", key, "make " + f) for f, key in keys.items()}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(rj, "BOUNDARIES", boundaries), \
                mock.patch.dict(rj._BOUNDARY_CACHE, clear=True):
            out = Path(tmp) / "a.gz"
            report = run("-o", str(out), *extra)
            return report, {f["properties"]["id"]: f["properties"] for f in read(out)["features"]}

    def check(self, rows, want):
        self.assertEqual(list(rows), list(want))
        for key, (miles, inside, spans) in want.items():
            with self.subTest(row=key):
                p = rows[key]
                self.assertAlmostEqual(p["miles"], miles, delta=miles * 0.004 + 0.001)
                self.assertAlmostEqual(p["miles_inside"], inside, delta=inside * 0.004 + 0.001)
                if spans is None:
                    self.assertIsNone(p["spans"])
                else:
                    self.assertEqual(len(p["spans"]), len(spans))
                    for got, expected in zip(p["spans"], spans):
                        for a, b in zip(got, expected):
                            self.assertAlmostEqual(a, b, delta=2e-5)

    def test_an_invalid_recent_ring_is_repaired_and_cut(self):
        report, rows = self.cut("--recent", str(RECENT))
        self.check(rows, {**ROWS, "20:F-K:BB": BOW_TIE, **RECENT_ROWS, "20:C3-KNOT:BB": BOW_TIE})
        self.assertIn("outlines repaired: 1", report)   # ogr2ogr repaired the NIFC one

    def test_the_fixtures(self):
        report, rows = self.cut()
        self.check(rows, {**ROWS, "20:F-K:BB": BOW_TIE})
        self.assertIn("outlines repaired: 1", report)
        for key, state, county, ba in (("12:F-E:AA", "|AA|", "|01001|", "|BA1|"),
                                       ("12:F-E:BB", "|BB|", "|02001|", "|BA2|")):
            p = rows[key]
            self.assertEqual((p["states"], p["counties"], p["ba"], p["nerc"]), (state, county, ba, "|N1|"))


if __name__ == "__main__":
    unittest.main()
