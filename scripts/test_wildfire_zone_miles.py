"""Tests for build_wildfire_zone_miles.py: miles worked by hand, then the real cut on invented zones.

A tenth of a degree of latitude on the sphere is 6.909 mi, and a tenth of a degree of longitude at
44.75 N is 6.909 x cos 44.75 = 4.907 mi.

Fixture: scripts/fixtures/wildfire/zones.geojson, invented rectangles: fire zones ORZ990 and ORZ991
sharing the edge at 120 W, and a forecast zone ORZ990 of another shape.

Deps: stdlib only; the class that runs the real cut skips without shapely. No network.
"""
import contextlib
import gzip
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_wildfire_zone_miles as zm  # noqa: E402

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "wildfire" / "zones.geojson"
OUTLINE = {"type": "MultiPolygon", "coordinates": []}


def fixture():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))["features"]


def row(kv=230, ba="|BPAT|", nerc="|WECC|", coords=((-120.0, 45.0), (-120.0, 45.1))):
    return [1, kv, "X", ba, [list(c) for c in coords], "|USA|", "|USA1E|", nerc]


def north(deg, lat=45.0):
    """A piece running `deg` degrees of latitude northwards."""
    return [[-120.0, lat], [-120.0, lat + deg]]


def entry(*hits):
    return zm.zone_entry(OUTLINE, list(hits))


def feature(key, ztype, ring=None):
    geometry = {"type": "Polygon", "coordinates": [ring]} if ring else None
    return {"type": "Feature", "properties": {"ugc": key[1:], "type": ztype, "key": key}, "geometry": geometry}


def index_of(*rows):
    return {"v": 1, "osm_date": "2026-08-01", "lines": list(rows)}


def fake_cut(hits):
    """A `cut` that hands out the given (row, pieces) pairs by key, last zone first."""
    def cut(features, rows):
        cut.seen = [f["properties"]["key"] for f in features]
        for key in reversed(cut.seen):
            yield key, OUTLINE, hits.get(key, [])
    return cut


class TestZoneEntry(unittest.TestCase):
    def test_voltage_groups(self):
        for kv, want in ((765, (7, 7)), (500, (7, 7)), (499, (7, 0)), (345, (7, 0)), (230, (7, 0)),
                         (200, (7, 0)), (199, (0, 0)), (115, (0, 0)), (-1, (0, 0))):
            with self.subTest(kv=kv):
                got = entry((row(kv), [north(0.1)]))
                self.assertEqual((got["mi_200"], got["mi_500"]), want)
                self.assertEqual(got["ba"], {"BPAT": 7} if want[0] else {})
                self.assertEqual(got["nerc"], ["WECC"])

    def test_two_areas_count_whole_and_no_area_counts_in_none(self):
        got = entry((row(ba="|PACW|CISO|"), [north(0.1)]), (row(ba=None, nerc=None), [north(0.1)]))
        self.assertEqual(got["mi_200"], 14)
        self.assertEqual(list(got["ba"].items()), [("CISO", 7), ("PACW", 7)])
        self.assertEqual(got["nerc"], ["WECC"])

    def test_nerc_codes_are_sorted_from_every_voltage(self):
        got = entry((row(115, nerc="|WECC|SERC|"), [north(0.1)]), (row(-1, nerc="|MRO|"), [north(0.1)]))
        self.assertEqual(got["nerc"], ["MRO", "SERC", "WECC"])

    def test_pieces_are_added_before_rounding(self):
        # Twenty pieces of 0.41 mi, in two rows.
        pieces = [north(0.006, 45 + i / 100) for i in range(10)]
        got = entry((row(500), pieces), (row(500), pieces))
        self.assertEqual((got["mi_200"], got["mi_500"], got["ba"]), (8, 8, {"BPAT": 8}))

    def test_a_short_length_reads_1_and_nothing_reads_0(self):
        got = entry((row(500), [north(0.0029)]))
        self.assertEqual((got["mi_200"], got["mi_500"], got["ba"]), (1, 1, {"BPAT": 1}))
        self.assertEqual(entry(), {"mi_200": 0, "mi_500": 0, "ba": {}, "nerc": [], "outline": OUTLINE})
        self.assertEqual(entry((row(500), [north(0.0)]))["nerc"], [])


class TestBuild(unittest.TestCase):
    def build(self, hits, features, index=None):
        cut = fake_cut(hits)
        with mock.patch.object(zm, "cut", cut):
            out, counts = zm.build(index or index_of(row()), features)
        return out, counts, cut

    def test_a_line_across_two_zones_is_shared(self):
        line = row(coords=((-120.0, 45.0), (-120.0, 45.3)))
        out, _, _ = self.build({"fORZ990": [(line, [north(0.1)])], "fORZ991": [(line, [north(0.2, 45.1)])]},
                               fixture(), index_of(line))
        self.assertEqual([out["zones"][k]["mi_200"] for k in ("fORZ990", "fORZ991")], [7, 14])

    def test_fire_and_forecast_zone_of_one_code_stay_apart(self):
        out, counts, _ = self.build({"fORZ990": [(row(), [north(0.1)])], "zORZ990": [(row(), [north(0.2)])]},
                                    fixture())
        self.assertEqual(list(out["zones"]), ["fORZ990", "fORZ991", "zORZ990"])
        self.assertEqual([z["mi_200"] for z in out["zones"].values()], [7, 0, 14])
        self.assertEqual(counts, {"types": {"fire": 2, "forecast": 1}, "no_shape": 0, "no_200": 1})

    def test_marine_zones_never_reach_the_cut_or_the_output(self):
        out, counts, cut = self.build({}, [*fixture(), feature("mPZZ990", "marine")])
        self.assertNotIn("mPZZ990", cut.seen)
        self.assertNotIn("mPZZ990", out["zones"])
        self.assertEqual(counts["no_shape"], 0)

    def test_zones_the_cut_leaves_out_are_counted(self):
        def cut(features, rows):
            yield "fORZ991", OUTLINE, []
        with mock.patch.object(zm, "cut", cut):
            out, counts = zm.build(index_of(row()), fixture())
        self.assertEqual(list(out["zones"]), ["fORZ991"])
        self.assertEqual(counts["no_shape"], 2)

    def test_old_rows_and_an_index_without_lines_are_refused(self):
        for index in (index_of(row()[:5]), index_of(row(), row()[:7]), index_of(), {"v": 1, "osm_date": None}):
            with self.subTest(index=index), self.assertRaisesRegex(SystemExit, "make wildfire-line-index"):
                zm.build(index, fixture())

    def test_a_duplicate_key_is_refused(self):
        with self.assertRaisesRegex(SystemExit, "fORZ990"):
            self.build({}, [*fixture(), feature("fORZ990", "fire")])


class TestFile(unittest.TestCase):
    def test_the_written_file_and_the_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            index = Path(tmp) / "lines.json.gz"
            with gzip.open(index, "wt", encoding="utf-8") as f:
                json.dump(index_of(row()), f)
            written, report = [], io.StringIO()
            for name in ("a/one.json.gz", "b/two.json.gz"):
                out = Path(tmp) / name
                with mock.patch.object(zm, "cut", fake_cut({"fORZ990": [(row(), [north(0.1)])]})), \
                        contextlib.redirect_stdout(report):
                    zm.main(["--index", str(index), "--zones", str(FIXTURE), "-o", str(out)])
                written.append(out.read_bytes())
        self.assertEqual(written[0], written[1])
        got = json.loads(gzip.decompress(written[0]))
        self.assertEqual(list(got), ["v", "lines_date", "zones"])
        self.assertEqual((got["v"], got["lines_date"]), (1, "2026-08-01"))
        self.assertEqual(list(got["zones"]), ["fORZ990", "fORZ991", "zORZ990"])
        self.assertEqual(list(got["zones"]["fORZ990"]), ["mi_200", "mi_500", "ba", "nerc", "outline"])
        for text in ("zones written: 2 fire, 1 forecast", "without a shape: 0", "200 kV and up: 2",
                     f"file size: {len(written[0]):,} bytes"):
            self.assertIn(text, report.getvalue())


@unittest.skipUnless(importlib.util.find_spec("shapely"), "needs shapely")
class TestCut(unittest.TestCase):
    def assert_pieces(self, pieces, *want):
        """The pieces span the given longitudes, whichever way the cut orders or directs them."""
        got = sorted(sorted([p[0][0], p[-1][0]]) for p in pieces)
        self.assertEqual(len(got), len(want), got)
        for ends, expected in zip(got, want):
            for value, target in zip(ends, expected):
                self.assertAlmostEqual(value, target, places=7)

    def test_a_line_across_the_shared_edge_is_shared_there(self):
        line = row(coords=((-120.1, 44.75), (-119.8, 44.75)))
        hits = {key: h for key, _, h in zm.cut(fixture(), [line])}
        self.assertEqual(hits["zORZ990"], [])
        self.assert_pieces(hits["fORZ990"][0][1], (-120.1, -120.0))
        self.assert_pieces(hits["fORZ991"][0][1], (-120.0, -119.8))
        out, _ = zm.build(index_of(line), fixture())
        self.assertEqual([z["mi_200"] for z in out["zones"].values()], [5, 10, 0])

    def test_a_line_outside_and_a_line_on_a_corner_have_no_length(self):
        outside = row(coords=((-121.0, 46.0), (-119.0, 46.0)))
        corner = row(coords=((-119.25, 45.25), (-118.75, 44.75)))
        for key, _, hits in zm.cut(fixture(), [outside, corner]):
            with self.subTest(key=key):
                self.assertEqual(hits, [])

    def test_a_bow_tie_is_repaired(self):
        bow = feature("fORZ992", "fire", [[-100, 40], [-99, 41], [-99, 40], [-100, 41], [-100, 40]])
        line = row(coords=((-100.2, 40.25), (-98.8, 40.25)))
        (_, outline, hits), = zm.cut([bow], [line])
        self.assertEqual(len(outline["coordinates"]), 2)
        self.assert_pieces(hits[0][1], (-100.0, -99.75), (-99.25, -99.0))

    def test_zones_without_an_area_are_left_out_and_counted(self):
        flat = feature("fORZ993", "fire", [[-100, 40], [-99, 40], [-98, 40], [-100, 40]])
        out, counts = zm.build(index_of(row()), [*fixture(), feature("fORZ994", "fire"), flat])
        self.assertEqual(list(out["zones"]), ["fORZ990", "fORZ991", "zORZ990"])
        self.assertEqual(counts["no_shape"], 2)

    def test_outlines_are_multipolygons_within_500_m(self):
        import shapely
        # A 223 m bump to thin away and a 2.2 km one to keep.
        ring = [[-101.1234567, 40], [-100, 40], [-100, 41], [-100.3, 41], [-100.4, 41.002], [-100.5, 41],
                [-100.7, 41.02], [-100.9, 41], [-101.1234567, 41], [-101.1234567, 40]]
        (_, outline, _), = zm.cut([feature("fORZ995", "fire", ring)], [row()])
        self.assertEqual(outline["type"], "MultiPolygon")
        (drawn,), = outline["coordinates"]
        self.assertIn([-100.7, 41.02], drawn)
        self.assertNotIn([-100.4, 41.002], drawn)
        self.assertIn([-101.12346, 40.0], drawn)
        edge = shapely.LineString(drawn)
        for vertex in ring:
            self.assertLessEqual(edge.distance(shapely.Point(vertex)) * zm.wli.M_PER_DEG, 501)
        for _, outline, _ in zm.cut(fixture(), [row()]):
            self.assertEqual(outline["type"], "MultiPolygon")


if __name__ == "__main__":
    unittest.main()
