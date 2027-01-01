"""Tests for fixtures/wildfire_board.geojson, the invented wildfire board: its
fields, closed lists, distance format, row order and times.
"""
import json
import sys
import unittest
from collections import Counter
from datetime import datetime
from pathlib import Path

# The venv line of `make test-pipeline` runs this file from the repo root.
sys.path.insert(0, str(Path(__file__).parent))

from build_wildfire_board import STATUS_ORDER

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "wildfire_board.geojson"
FIELDS = {
    "fire_id", "status", "band", "measured_from", "nearest_mi", "nearest_kv",
    "acres", "contained_pct", "order", "fire", "owner", "earlier_mi",
    "earlier_utc", "state", "data_utc", "near_key", "countries", "admin1", "ba",
    "nerc", "quiet", "small",
}
STATUS_COUNTS = {
    "Line now inside": 1,
    "Nearer": 2,
    "New on the list": 2,
    "No longer listed": 1,
    "Farther": 1,
    "No change": 4,
    "No newer data": 4,
    "Cannot compare": 2,
}
BANDS = {"Line inside the perimeter", "Within 2 mi", "2 to 6 mi", "6 to 30 mi"}
MEASURED_FROM = {"Perimeter", "Reported point", "Satellite heat", "Estimated outline"}
NO_EARLIER = {"New on the list", "Cannot compare"}


def utc(value):
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")


class WildfireBoardFixtureTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.board = json.loads(FIXTURE.read_text(encoding="utf-8"))
        cls.rows = [f["properties"] for f in cls.board["features"]]

    def test_shape(self):
        self.assertEqual(self.board["type"], "FeatureCollection")
        self.assertIn("invented", self.board["note"])
        self.assertIs(self.board["sample"], True)
        self.assertEqual(self.board["now"], self.board["generated_utc"])
        self.assertEqual(len(self.rows), 17)
        for feature in self.board["features"]:
            self.assertEqual(feature["geometry"]["type"], "Point")
            self.assertEqual(set(feature["properties"]), FIELDS)

    def test_ids_and_order(self):
        self.assertEqual(sorted(r["fire_id"] for r in self.rows),
                         ["ca--124.60-51.90"] + [f"sample-{n:02d}" for n in range(1, 18) if n != 14])
        self.assertEqual([r["order"] for r in self.rows], list(range(1, 18)))

    def test_rows_stand_quiet_last_then_by_status_then_distance(self):
        def key(r):
            rank = STATUS_ORDER.index(r["status"]) if r["status"] in STATUS_ORDER else len(STATUS_ORDER)
            return r["quiet"], rank, r["nearest_mi"]

        self.assertEqual([r["fire_id"] for r in self.rows if r["quiet"]], ["sample-08"])

        self.assertEqual([r["fire_id"] for r in self.rows], [r["fire_id"] for r in sorted(self.rows, key=key)])

    def test_the_one_small_fire_is_under_10_acres(self):
        self.assertEqual([(r["fire_id"], r["acres"] < 10) for r in self.rows if r["small"]], [("sample-07", True)])

    def test_closed_lists(self):
        self.assertEqual(Counter(r["status"] for r in self.rows), STATUS_COUNTS)
        for r in self.rows:
            self.assertIn(r["band"], BANDS, r["fire_id"])
            self.assertIn(r["measured_from"], MEASURED_FROM, r["fire_id"])

    def test_distances(self):
        for r in self.rows:
            self.assertIsNotNone(r["nearest_mi"], r["fire_id"])
            for field in ("nearest_mi", "earlier_mi"):
                miles = r[field]
                if miles is None:
                    continue
                with self.subTest(fire=r["fire_id"], field=field):
                    self.assertIn(type(miles), (int, float))
                    self.assertTrue(miles == 0 or miles >= 0.1, miles)
                    self.assertEqual(miles, round(miles, 0 if miles >= 10 else 1))

    def test_earlier(self):
        mark = utc(self.board["board"]["mark_utc"])
        for r in self.rows:
            with self.subTest(fire=r["fire_id"]):
                self.assertEqual(r["earlier_mi"] is None, r["status"] in NO_EARLIER)
                self.assertEqual(r["earlier_utc"] is None, r["earlier_mi"] is None)
                if r["status"] == "No newer data":
                    self.assertEqual(r["earlier_utc"], r["data_utc"])
                if r["earlier_utc"] is not None:
                    self.assertLessEqual(utc(r["earlier_utc"]), mark)

    def test_data_utc_is_past(self):
        for r in self.rows:
            with self.subTest(fire=r["fire_id"]):
                self.assertLessEqual(utc(r["data_utc"]), utc(self.board["now"]))


if __name__ == "__main__":
    unittest.main()
