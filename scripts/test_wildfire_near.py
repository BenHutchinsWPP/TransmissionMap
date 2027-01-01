"""Tests for wildfire_near.py: hand-made indexes, and the measured pairs in fixtures/wildfire/near-pairs.json.

The pairs were measured on the full line index with pyproj.Geod (WGS84); each carries the index rows
nearest it, so they make an index of their own.

Deps: shapely and numpy; every test skips without them.
"""
import gzip
import importlib.util
import json
import math
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import wildfire_near  # noqa: E402

PAIRS = Path(__file__).resolve().parent / "fixtures" / "wildfire" / "near-pairs.json"
R = 6371008.8
MILE = 1609.344
NONE = dict.fromkeys(("500", "345", "200", "100", "unk"))


def index_of(*rows):
    """The rows written as an index file and loaded."""
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "lines.json.gz"
        with gzip.open(path, "wt", encoding="utf-8") as f:
            json.dump({"v": 1, "built_utc": "2026-01-01T00:00:00Z", "error_m": 50.0, "credit": "c",
                       "lines": list(rows)}, f)
        return wildfire_near.load_index(path)


def line(kv, *coords, fid=1):
    return [fid, kv, None, None, [list(p) for p in coords]]


def haversine(a, b):
    p1, p2 = math.radians(a[1]), math.radians(b[1])
    h = (math.sin((p2 - p1) / 2) ** 2
         + math.cos(p1) * math.cos(p2) * math.sin(math.radians(b[0] - a[0]) / 2) ** 2)
    return 2 * R * math.asin(math.sqrt(h))


def point(lon, lat):
    return {"type": "Point", "coordinates": [lon, lat]}


def polygon(*ring):
    return {"type": "Polygon", "coordinates": [[list(p) for p in (*ring, ring[0])]]}


SQUARE = polygon((-100.1, 39.9), (-99.9, 39.9), (-99.9, 40.1), (-100.1, 40.1))


@unittest.skipUnless(importlib.util.find_spec("shapely"), "needs shapely")
class NearTest(unittest.TestCase):
    def metres(self, near):
        return {name: hit and hit[0] for name, hit in near["classes"].items()}

    def assert_at(self, got, lon, lat, metres=5.0):
        """A returned [lon, lat] within `metres` of the expected place."""
        self.assertLess(haversine(got, (lon, lat)), metres, f"{got} is not at {(lon, lat)}")

    def test_line_inside_polygon(self):
        a, b = (-100.05, 40.0), (-99.95, 40.0)
        near = wildfire_near.nearest(SQUARE, index_of(line(230, a, b)))
        metres, row, on_fire, on_line = near["classes"]["200"]
        self.assertEqual(metres, 0.0)
        self.assertEqual(on_fire, on_line)
        self.assertAlmostEqual(on_line[0], -100.0, delta=0.001)
        self.assertAlmostEqual(on_line[1], 40.0, delta=0.001)
        [[inside_row, length]] = near["inside"]
        self.assertIs(inside_row, row)
        self.assertAlmostEqual(length, haversine(a, b), delta=0.01 * haversine(a, b))

    def test_line_touching_the_outline(self):
        near = wildfire_near.nearest(SQUARE, index_of(line(230, (-99.9, 40.1), (-99.8, 40.2))))
        self.assertLess(near["classes"]["200"][0], 1.0)
        self.assertEqual(near["inside"], [])

    def test_point_fire(self):
        near = wildfire_near.nearest(point(-100, 40), index_of(line(500, (-100.1, 40.1), (-99.9, 40.1))))
        metres, _, on_fire, on_line = near["classes"]["500"]
        self.assertAlmostEqual(metres, haversine((-100, 40), (-100, 40.1)), delta=50)
        self.assertAlmostEqual(on_fire[0], -100, places=6)
        self.assertAlmostEqual(on_fire[1], 40, places=6)
        self.assertAlmostEqual(on_line[1], 40.1, delta=0.001)
        self.assertEqual(near["inside"], [])

    def test_the_200_mile_limit(self):
        def north(kv, miles):
            lat = 40 + math.degrees(miles * MILE / R)
            return line(kv, (-100.2, lat), (-100, lat), (-99.8, lat))

        near = wildfire_near.nearest(point(-100, 40), index_of(north(345, 201)))
        self.assertEqual(self.metres(near), NONE)
        near = wildfire_near.nearest(point(-100, 40), index_of(north(500, 199), north(345, 201)))
        self.assertAlmostEqual(near["classes"]["500"][0], 199 * MILE, delta=50)
        self.assertIsNone(near["classes"]["345"])

    def test_unknown_voltage_has_its_own_class(self):
        near = wildfire_near.nearest(point(-100, 40), index_of(
            line(-1, (-100.1, 40.01), (-99.9, 40.01)), line(115, (-100.1, 40.5), (-99.9, 40.5))))
        self.assertEqual([near["classes"][c][1][1] for c in ("unk", "100")], [-1, 115])
        self.assertLess(near["classes"]["unk"][0], near["classes"]["100"][0])

    def test_two_lines_inside(self):
        near = wildfire_near.nearest(SQUARE, index_of(
            line(230, (-100.02, 40.0), (-99.98, 40.0), fid=1), line(500, (-100.3, 40.05), (-99.7, 40.05), fid=2)))
        self.assertEqual([row[0] for row, _ in near["inside"]], [2, 1])
        self.assertEqual(self.metres(near), {**NONE, "500": 0.0, "200": 0.0})

    def test_class_bounds(self):
        for kv, name in ((100, "100"), (161, "100"), (199, "100"), (200, "200"), (344, "200"), (345, "345"),
                         (499, "345"), (500, "500"), (765, "500"), (-1, "unk")):
            with self.subTest(kv=kv):
                near = wildfire_near.nearest(point(-100, 40), index_of(line(kv, (-100, 40.1), (-99.9, 40.1))))
                self.assertEqual([c for c, hit in near["classes"].items() if hit], [name])

    def test_row_is_the_index_row(self):
        index = index_of(line(230, (-100.02, 40.0), (-99.98, 40.0)) + ["extra", 7])
        near = wildfire_near.nearest(SQUARE, index)
        self.assertIs(near["classes"]["200"][1], index["rows"][0])
        self.assertIs(near["inside"][0][0], index["rows"][0])
        self.assertEqual(index["rows"][0][5:], ["extra", 7])
        self.assertIs(wildfire_near.nearest(point(-100, 41), index)["classes"]["200"][1], index["rows"][0])
        self.assertEqual((index["built_utc"], index["error_m"], index["credit"]),
                         ("2026-01-01T00:00:00Z", 50.0, "c"))

    def test_rows_sharing_a_fid(self):
        near = wildfire_near.nearest(SQUARE, index_of(
            line(230, (-100.05, 40.0), (-99.95, 40.0)), line(230, (-100.01, 40.05), (-99.99, 40.05))))
        self.assertEqual(len(near["inside"]), 2)
        self.assertGreater(near["inside"][0][1], near["inside"][1][1])

    def test_invalid_polygon_and_other_types(self):
        bow = polygon((-100.1, 39.9), (-99.9, 40.1), (-99.9, 39.9), (-100.1, 40.1))
        index = index_of(line(230, (-100.09, 40.0), (-100.05, 40.0)), line(500, (-99.95, 40.0), (-99.91, 40.0)))
        near = wildfire_near.nearest(bow, index)
        self.assertEqual(len(near["inside"]), 2)
        for bad in ({"type": "LineString", "coordinates": [[-100, 40], [-99, 40]]},
                    {"type": "Polygon", "coordinates": []},
                    {"type": "Point", "coordinates": []},
                    polygon((-100, 40), (-100, 40), (-100, 40)),
                    None):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                wildfire_near.nearest(bad, index)

    def test_high_and_low_latitudes(self):
        for lat in (65.0, 20.0):
            for miles in (1, 30, 190):
                with self.subTest(lat=lat, miles=miles):
                    east = -150 + math.degrees(miles * MILE / R) / math.cos(math.radians(lat))
                    ends = (east, lat - 1), (east, lat + 1)
                    near = wildfire_near.nearest(point(-150, lat), index_of(line(230, *ends)))
                    truth = min(haversine((-150, lat), (east, lat - 1 + i / 2000)) for i in range(4001))
                    self.assertAlmostEqual(near["classes"]["200"][0], truth, delta=0.006 * truth)

    def test_long_line_segment_is_straight_in_lon_lat(self):
        near = wildfire_near.nearest(point(-99.5, 50.35), index_of(line(230, (-100, 50), (-99, 50.7))))
        self.assertLess(near["classes"]["200"][0], 10.0)

    def test_long_polygon_edges_are_straight_in_lon_lat(self):
        box = polygon((-104, 40), (-101, 40), (-101, 42), (-104, 42))
        inside = line(230, (-102.51, 40.002), (-102.49, 40.002), fid=1)
        near = wildfire_near.nearest(box, index_of(inside))
        self.assertEqual([row[0] for row, _ in near["inside"]], [1])
        near = wildfire_near.nearest(box, index_of(line(230, (-102.51, 39.995), (-102.49, 39.995))))
        self.assertEqual(near["inside"], [])
        truth = haversine((-102.5, 40), (-102.5, 39.995))
        self.assertAlmostEqual(near["classes"]["200"][0], truth, delta=max(50, 0.01 * truth))

    def test_line_in_a_hole(self):
        holed = {"type": "Polygon", "coordinates": [
            SQUARE["coordinates"][0],
            [[-100.05, 39.95], [-100.05, 40.05], [-99.95, 40.05], [-99.95, 39.95], [-100.05, 39.95]]]}
        near = wildfire_near.nearest(holed, index_of(line(230, (-99.9999, 40.0), (-99.9998, 40.0))))
        self.assertEqual(near["inside"], [])
        truth = haversine((-99.9998, 40), (-99.95, 40))
        self.assertAlmostEqual(near["classes"]["200"][0], truth, delta=50)

    def test_every_part_of_a_multipolygon(self):
        parts = {"type": "MultiPolygon", "coordinates": [
            SQUARE["coordinates"], polygon((-99, 39.9), (-98.8, 39.9), (-98.8, 40.1), (-99, 40.1))["coordinates"]]}
        near = wildfire_near.nearest(parts, index_of(line(230, (-98.7, 39.95), (-98.7, 40.05))))
        self.assertAlmostEqual(near["classes"]["200"][0], haversine((-98.8, 40), (-98.7, 40)), delta=50)

    def test_returned_points(self):
        index = index_of(line(230, (-99.8, 39.8), (-99.8, 40.3)))
        for fire, west in ((point(-100, 40), -100.0), (SQUARE, -99.9)):
            with self.subTest(kind=fire["type"]):
                metres, _, on_fire, on_line = wildfire_near.nearest(fire, index)["classes"]["200"]
                self.assertAlmostEqual(on_fire[0], west, delta=1e-4)
                self.assertAlmostEqual(on_line[0], -99.8, delta=1e-4)
                if fire["type"] == "Point":
                    self.assert_at(on_fire, -100, 40)
                else:
                    self.assertTrue(39.9 <= on_fire[1] <= 40.1, on_fire)
                self.assertTrue(39.8 <= on_line[1] <= 40.3, on_line)
                self.assertAlmostEqual(haversine(on_fire, on_line), metres, delta=max(5, 0.005 * metres))

    def test_string_coordinates(self):
        for bad in ({"type": "Point", "coordinates": ["-100", "40"]},
                    polygon(("-100", "40"), ("-99", "40"), ("-99", "41"))):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                wildfire_near.nearest(bad, index_of())

    def test_zero_length_rows_and_degenerate_rings(self):
        index = index_of(line(230, (-100, 40), (-100, 40)))
        near = wildfire_near.nearest(SQUARE, index)
        self.assertEqual((self.metres(near), near["inside"]), (NONE, []))
        holed = {"type": "Polygon", "coordinates": [SQUARE["coordinates"][0], [[-100, 40]] * 4]}
        near = wildfire_near.nearest(holed, index_of(line(230, (-100.05, 40.0), (-99.95, 40.0))))
        self.assertEqual(len(near["inside"]), 1)

    @unittest.skipUnless(PAIRS.exists(), "no near-pairs fixture")
    def test_measured_pairs(self):
        for pair in json.loads(PAIRS.read_text(encoding="utf-8"))["pairs"]:
            with self.subTest(key=pair["key"], kv_class=pair["class"]):
                hit = wildfire_near.nearest(pair["geometry"], index_of(*pair["rows"]))["classes"][pair["class"]]
                if pair["metres"] is None:
                    self.assertIsNone(hit)
                else:
                    self.assertIsNotNone(hit)
                    self.assertAlmostEqual(hit[0], pair["metres"], delta=max(50, 0.01 * pair["metres"]))


if __name__ == "__main__":
    unittest.main()
