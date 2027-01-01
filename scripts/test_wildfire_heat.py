"""Tests for wildfire_heat.py: which detections are one place, which places a fire explains, which count.

`nearest` of wildfire_near.py is a stand-in. 1 mi is 0.01447 degrees of latitude, 2 mi 0.02895.
"""
import sys
import time
import unittest
from pathlib import Path

# The venv line of `make test-pipeline` runs this file from the repo root.
sys.path.insert(0, str(Path(__file__).parent))

from wildfire_heat import heat_places

TWO_MILES_M = 3218.688


def hotspot(lon, lat, age=1.0):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {"_type": "hotspot", "age_hours": age}}


def incident(lon, lat, **props):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {"_type": "incident", **props}}


def square(west, south, side):
    east, north = west + side, south + side
    return [[west, south], [east, south], [east, north], [west, north], [west, south]]


def perimeter(*rings, kind="Polygon"):
    return {"type": "Feature", "geometry": {"type": kind, "coordinates": list(rings)},
            "properties": {"_type": "perimeter"}}


# 0.1 degrees wide: its middle is over 2 mi from every edge. The top edge is at latitude 40.1.
FIRE = perimeter(square(-120.0, 40.0, 0.1))


class Lines:
    """Stands in for `nearest`: the given metres per class, for every place; keeps what was asked."""

    def __init__(self, countries="|USA|", **metres):
        self.row = [7, 230, None, None, [], countries, None, None]
        self.metres = {name.lstrip("k"): m for name, m in (metres or {"k500": 0.0}).items()}
        self.asked = []

    def __call__(self, geometry, index):
        self.asked.append(geometry)
        classes = dict.fromkeys(("500", "345", "200", "100", "unk"))
        classes.update({name: [m, self.row, None, None] for name, m in self.metres.items()})
        return {"classes": classes, "inside": []}


def refuse(geometry, index):
    raise LookupError("asked for lines")


def count(hotspots, fires=(), nearest=None):
    return heat_places(hotspots, list(fires), {}, nearest or Lines())


class PlacesTest(unittest.TestCase):
    def test_a_chain_is_one_place(self):
        chain = [hotspot(-100.0, lat) for lat in (40.0, 40.012, 40.024)]
        lines = Lines()
        self.assertEqual(count(chain, nearest=lines), 1)
        self.assertEqual(lines.asked, [{"type": "MultiPoint",
                                        "coordinates": [[-100.0, 40.0], [-100.0, 40.012], [-100.0, 40.024]]}])
        self.assertEqual(count([chain[2], chain[0], chain[1]]), 1)

    def test_a_gap_over_1_mile_parts_places(self):
        self.assertEqual(count([hotspot(-100.0, lat) for lat in (40.0, 40.016, 40.032)]), 3)
        self.assertEqual(count([hotspot(-100.0, lat) for lat in (40.0, 40.012, 40.028)]), 2)

    def test_a_chain_across_cell_borders(self):
        height = 1609.344 / 111_195.0
        edge = 2764 * height
        self.assertEqual(count([hotspot(-100.0, edge - 0.001), hotspot(-100.0, edge + 0.001)]), 1)
        self.assertEqual(count([hotspot(-100.0 + i * 0.015, 40.0 + i * 0.008) for i in range(8)]), 1)

    def test_a_chain_at_60_north(self):
        # A degree of longitude is half as long: 1 mi is 0.0289 degrees.
        self.assertEqual(count([hotspot(-100.0 + i * 0.028, 60.0) for i in range(5)]), 1)
        self.assertEqual(count([hotspot(-100.0 + i * 0.030, 60.0) for i in range(5)]), 5)

    def test_outside_north_america(self):
        self.assertEqual(count([hotspot(10.0, 45.0), hotspot(-60.0, -10.0)]), 0)

    def test_older_than_24_hours(self):
        self.assertEqual(count([hotspot(-100.0, 40.0, 24.0)]), 1)
        self.assertEqual(count([hotspot(-100.0, 40.0, 24.1), hotspot(-101.0, 40.0, None)]), 0)

    def test_no_hotspots(self):
        self.assertEqual(count([], [FIRE], refuse), 0)
        self.assertEqual(count([incident(-100.0, 40.0)], nearest=refuse), 0)

    def test_20000_points(self):
        # 2,000 places 0.05 degrees apart, each 10 detections 0.0005 degrees apart.
        points = [hotspot(-100.0 + column * 0.05 + i * 0.0005, 40.0 + row * 0.05)
                  for column in range(50) for row in range(40) for i in range(10)]
        start = time.monotonic()
        self.assertEqual(count(points), 2000)
        self.assertLess(time.monotonic() - start, 20)


class FiresTest(unittest.TestCase):
    def test_beside_a_planned_burn(self):
        burn = incident(-100.0, 40.0, type_cat="RX")
        self.assertEqual(count([hotspot(-100.0, 40.028)], [burn], refuse), 0)
        self.assertEqual(count([hotspot(-100.0, 40.0)], [burn], refuse), 0)
        self.assertEqual(count([hotspot(-100.0, 40.030)], [burn]), 1)

    def test_inside_an_outline(self):
        self.assertEqual(count([hotspot(-119.95, 40.05)], [FIRE], refuse), 0)

    def test_beside_an_outline(self):
        self.assertEqual(count([hotspot(-119.95, 40.128)], [FIRE], refuse), 0)
        self.assertEqual(count([hotspot(-119.95, 40.130)], [FIRE]), 1)

    def test_a_multipolygon_and_a_wide_outline(self):
        parts = perimeter([square(-120.0, 40.0, 0.1)], [square(-103.5, 40.0, 3.0)], kind="MultiPolygon")
        self.assertEqual(count([hotspot(-119.95, 40.05), hotspot(-102.0, 41.5)], [parts], refuse), 0)

    def test_in_a_hole_far_from_every_edge(self):
        holed = perimeter(square(-120.0, 40.0, 1.0), square(-119.7, 40.3, 0.4))
        self.assertEqual(count([hotspot(-119.5, 40.5)], [holed]), 1)
        self.assertEqual(count([hotspot(-119.5, 40.31)], [holed], refuse), 0)

    def test_a_chain_with_one_end_beside_a_fire(self):
        chain = [hotspot(-119.95, lat) for lat in (40.125, 40.137, 40.149)]
        self.assertEqual(count(chain[1:], [FIRE]), 1)
        self.assertEqual(count(chain, [FIRE], refuse), 0)
        self.assertEqual(count(chain[::-1], [FIRE], refuse), 0)


class LinesTest(unittest.TestCase):
    HEAT = [hotspot(-100.0, 40.0)]

    def test_far_from_lines(self):
        self.assertEqual(count(self.HEAT, nearest=Lines(k500=50_000.0)), 0)
        self.assertEqual(count(self.HEAT, nearest=lambda g, i: {"classes": dict.fromkeys(
            ("500", "345", "200", "100", "unk"))}), 0)

    def test_2_miles_counts_and_just_over_does_not(self):
        self.assertEqual(count(self.HEAT, nearest=Lines(k100=TWO_MILES_M)), 1)
        self.assertEqual(count(self.HEAT, nearest=Lines(k100=TWO_MILES_M + 0.01)), 0)

    def test_the_nearest_recorded_voltage_counts(self):
        self.assertEqual(count(self.HEAT, nearest=Lines(k500=50_000.0, k100=10.0)), 1)

    def test_only_a_line_in_the_us_or_canada_counts(self):
        for countries, n in (("|USA|", 1), ("|CAN|", 1), ("|MEX|USA|", 1), ("|MEX|", 0)):
            with self.subTest(countries):
                self.assertEqual(count(self.HEAT, nearest=Lines(countries, k500=0.0)), n)

    def test_a_line_of_unrecorded_voltage_never_counts(self):
        self.assertEqual(count(self.HEAT, nearest=Lines(unk=0.0)), 0)


class FailureTest(unittest.TestCase):
    def test_an_exception_of_nearest_passes_through(self):
        with self.assertRaises(LookupError):
            count([hotspot(-100.0, 40.0)], nearest=refuse)

    def test_an_unreadable_fire_shape_raises(self):
        ring = square(-120.0, 40.0, 0.1)
        nowhere = [[float("nan"), 40.0]] * 4
        shapes = (
            perimeter(), perimeter([]), perimeter(ring, kind="LineString"), perimeter(kind="MultiPolygon"),
            perimeter([], kind="MultiPolygon"), perimeter([["a", "b"]] * 4), perimeter(nowhere), perimeter(ring, [[1]]),
            {**FIRE, "geometry": None}, incident(None, None), incident(-100.0, 140.0),
            {**incident(0, 0), "geometry": {"type": "Point", "coordinates": []}},
        )
        for shape in shapes:
            with self.subTest(shape=shape["geometry"]), self.assertRaises(Exception):
                count([], [shape])

    def test_an_unreadable_hotspot_raises(self):
        for geometry in (None, {"type": "Point", "coordinates": []}, {"type": "Point", "coordinates": ["a", 40]}):
            with self.subTest(geometry=geometry), self.assertRaises(Exception):
                count([{**hotspot(0, 0), "geometry": geometry}])


if __name__ == "__main__":
    unittest.main()
