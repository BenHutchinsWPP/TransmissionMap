"""Tests for wildfire_fires.py: which records make one fire, its key, records and point, and the gzip writer."""
import copy
import gzip
import json
import random
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

# The venv line of `make test-pipeline` runs this file from the repo root.
sys.path.insert(0, str(Path(__file__).parent))

import fetch_wildfire_live
from wildfire_fires import assemble, record_key, write_fixed_gz


def ring(x, y, w, h=None):
    h = w if h is None else h
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]


def square(x, y, w):
    return {"type": "Polygon", "coordinates": [ring(x, y, w)]}


def perimeter(geometry, irwin=None, fire_id=None, name=None, type_cat="WF", updated=None, acres=None, gis=None,
              state=None):
    return {"type": "Feature", "geometry": geometry, "properties": {
        "_type": "perimeter", "name": name, "state": state, "type_cat": type_cat, "updated_dt": updated,
        "acres": acres, "gis_acres": gis, "irwin_id": irwin, "fire_id": fire_id}}


def incident(x, y, irwin=None, fire_id=None, name=None, type_cat="WF", modified=None, acres=None, state=None,
             cpx=None):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [x, y]}, "properties": {
        "_type": "incident", "name": name, "state": state, "type_cat": type_cat, "modified_dt": modified,
        "acres": acres, "irwin_id": irwin, "fire_id": fire_id, "cpx_id": cpx, "cpx_name": cpx}}


def keys(fires):
    return [f["key"] for f in fires]


L_RING = [[-120, 40], [-116, 40], [-116, 41], [-119, 41], [-119, 44], [-120, 44], [-120, 40]]


class Join(unittest.TestCase):
    def test_records_through_the_real_normalizers(self):
        guid = "{ABCDEF12-0000-0000-0000-00000000000A}"
        p = fetch_wildfire_live.normalize_perimeter({"geometry": square(-110, 40, 1), "properties": {
            "attr_IrwinID": guid, "attr_IncidentTypeCategory": "RX", "poly_GISAcres": 5}})
        i = fetch_wildfire_live.normalize_incident({"geometry": {"type": "Point", "coordinates": [-100, 30]},
                                                    "properties": {"IrwinID": guid}})
        c = fetch_wildfire_live.normalize_cwfis_perimeter({"geometry": square(-120.501, 55.249, 0.002), "properties": {
            "area": 100, "lastdate": "2026-07-01T00:00:00Z"}})
        us, ca = assemble([p, i, c])
        self.assertEqual(us["key"], "abcdef12-0000-0000-0000-00000000000a")
        self.assertEqual(us["ids"], ["abcdef12-0000-0000-0000-00000000000a"])
        self.assertIs(us["perimeter"], p)
        self.assertIs(us["incident"], i)
        self.assertIs(us["measured"], p)
        self.assertEqual(us["point"], [-100, 30])
        self.assertIs(us["planned_burn"], True)
        self.assertEqual((ca["key"], ca["ids"], ca["planned_burn"]), ("ca--120.50-55.25", [], False))
        self.assertIsNone(ca["incident"])

    def test_both_records_by_fire_id_only(self):
        fires = assemble([perimeter(square(0, 0, 1), fire_id="F1"), incident(5, 5, fire_id="F1")])
        self.assertEqual([(f["key"], f["ids"]) for f in fires], [("F1", ["F1"])])
        self.assertIsNotNone(fires[0]["incident"])

    def test_transitive_and_blank_ids(self):
        fires = assemble([
            perimeter(square(0, 0, 1), irwin="a"),
            incident(5, 5, irwin="a", fire_id="F1"),
            incident(6, 6, fire_id="F1"),
            incident(7, 7, irwin="", fire_id="  "),
            incident(8, 8, irwin=None, fire_id="  "),
        ])
        self.assertEqual(keys(fires), ["a", "ca-7.00-7.00", "ca-8.00-8.00"])
        self.assertEqual([f["ids"] for f in fires], [["F1", "a"], [], []])

    def test_perimeter_only_and_incident_only(self):
        p, i = perimeter(square(0, 0, 2), irwin="p"), incident(9, 9, irwin="i", fire_id="F9")
        a, b = assemble([p, i])
        self.assertEqual((b["key"], b["perimeter"], b["incident"], b["point"]), ("p", p, None, [1, 1]))
        self.assertEqual((a["key"], a["perimeter"], a["incident"], a["point"]), ("i", None, i, [9, 9]))
        self.assertIs(a["measured"], i)
        self.assertEqual(a["ids"], ["F9", "i"])

    def test_point_inside_one_outline(self):
        fires = assemble([perimeter(square(0, 0, 2), irwin="p"), incident(1, 1, irwin="i")])
        self.assertEqual([(f["key"], f["ids"], f["point"]) for f in fires], [("p", ["i", "p"], [1, 1])])

    def test_point_in_a_hole(self):
        donut = {"type": "Polygon", "coordinates": [ring(0, 0, 10), ring(4, 4, 2)]}
        self.assertEqual(keys(assemble([perimeter(donut, irwin="p"), incident(5, 5, irwin="i")])), ["i", "p"])
        self.assertEqual(keys(assemble([perimeter(donut, irwin="p"), incident(2, 2, irwin="i")])), ["p"])

    def test_point_inside_two_fires(self):
        fires = assemble([perimeter(square(0, 0, 2), irwin="p"), perimeter(square(1, 1, 2), irwin="q"),
                          incident(1.5, 1.5, irwin="i")])
        self.assertEqual(keys(fires), ["i", "p", "q"])

    def test_point_inside_two_maps_of_one_fire(self):
        fires = assemble([perimeter(square(0, 0, 2), irwin="p"), perimeter(square(1, 1, 2), irwin="p"),
                          incident(1.5, 1.5, irwin="i")])
        self.assertEqual([(f["key"], f["ids"]) for f in fires], [("p", ["i", "p"])])

    def test_second_part_of_a_multipolygon(self):
        two = {"type": "MultiPolygon", "coordinates": [[ring(0, 0, 1)], [ring(10, 10, 1)]]}
        self.assertEqual(keys(assemble([perimeter(two, irwin="p"), incident(10.5, 10.5, irwin="i")])), ["p"])

    def test_incidents_never_chain(self):
        fires = assemble([incident(1, 1, irwin="a"), incident(1, 1, irwin="b")])
        self.assertEqual(keys(fires), ["a", "b"])

    def test_two_incidents_of_one_complex(self):
        fires = assemble([incident(1, 1, irwin="a", cpx="c"), incident(2, 2, irwin="b", cpx="c")])
        self.assertEqual(keys(fires), ["a", "b"])

    def test_one_name_in_two_states(self):
        fires = assemble([perimeter(square(0, 0, 1), irwin="a", name="Bear", state="US-CA"),
                          incident(20, 20, irwin="b", name="Bear", state="US-OR")])
        self.assertEqual(keys(fires), ["a", "b"])

    def test_planned_burn_from_either_record(self):
        for p_type, i_type in (("WF", "RX"), ("RX", "WF")):
            fires = assemble([perimeter(square(0, 0, 1), irwin="a", type_cat=p_type),
                              incident(5, 5, irwin="a", type_cat=i_type)])
            self.assertEqual([f["planned_burn"] for f in fires], [True])

    def test_place_join_keeps_planned_burns_apart(self):
        fires = assemble([perimeter(square(0, 0, 2), irwin="p"), incident(1, 1, irwin="i", type_cat="RX")])
        self.assertEqual([(f["key"], f["planned_burn"]) for f in fires], [("i", True), ("p", False)])
        fires = assemble([perimeter(square(0, 0, 2), irwin="p", type_cat="RX"), incident(1, 1, irwin="i")])
        self.assertEqual(keys(fires), ["i", "p"])
        fires = assemble([perimeter(square(0, 0, 2), irwin="p", type_cat="RX"),
                          incident(1, 1, irwin="i", type_cat="RX")])
        self.assertEqual(keys(fires), ["p"])

    def test_ignored_records(self):
        others = [{"type": "Feature", "geometry": square(0, 0, 2), "properties": {"_type": t, "irwin_id": "a"}}
                  for t in ("smoke", "hotspot", "near_line")]
        bare = [perimeter(None, irwin="a"), incident(1, 1, irwin="a") | {"geometry": None},
                perimeter({"type": "Polygon", "coordinates": []}, irwin="a")]
        self.assertEqual(assemble(others + bare), [])


class Choice(unittest.TestCase):
    def test_newest_perimeter_then_largest_then_missing_last(self):
        old = perimeter(square(0, 0, 1), irwin="a", updated="2026-07-01T00:00Z", gis=900)
        small = perimeter(square(0, 0, 1), irwin="a", updated="2026-07-02T00:00Z", gis=10, acres=999)
        big = perimeter(square(0, 0, 1), irwin="a", updated="2026-07-02T00:00Z", acres=20)
        none = perimeter(square(0, 0, 1), irwin="a", gis=5000)
        for records in ([old, small, big, none], [none, big, small, old]):
            self.assertIs(assemble(records)[0]["perimeter"], big)
        self.assertIs(assemble([none, old])[0]["perimeter"], old)
        self.assertIs(assemble([old, small])[0]["perimeter"], small)

    def test_newest_incident_then_largest(self):
        old = incident(1, 1, irwin="a", modified="2026-07-01T00:00Z", acres=900)
        small = incident(2, 2, irwin="a", modified="2026-07-02T00:00Z", acres=10)
        big = incident(3, 3, irwin="a", modified="2026-07-02T00:00Z", acres=20)
        for records in ([old, small, big], [big, small, old]):
            self.assertIs(assemble(records)[0]["incident"], big)

    def test_full_tie_is_settled_by_content(self):
        a, b = incident(1, 1, irwin="a", name="A"), incident(1, 1, irwin="a", name="B")
        self.assertIs(assemble([a, b])[0]["incident"], a)
        self.assertIs(assemble([b, a])[0]["incident"], a)

    def test_incident_joined_by_id_before_newer_one_joined_by_place(self):
        by_id = incident(9, 9, irwin="a", modified="2026-07-01T00:00Z")
        placed = incident(1, 1, irwin="b", modified="2026-07-20T00:00Z")
        fire, = assemble([perimeter(square(0, 0, 2), irwin="a"), placed, by_id])
        self.assertIs(fire["incident"], by_id)
        self.assertEqual((fire["key"], fire["ids"], fire["point"]), ("a", ["a", "b"], [9, 9]))

    def test_key_takes_the_other_chosen_records_id_then_the_smallest(self):
        p = perimeter(square(0, 0, 1), fire_id="F1")
        chosen = incident(5, 5, irwin="z", fire_id="F1", modified="2026-07-02T00:00Z")
        older = incident(5, 5, irwin="b", fire_id="F1", modified="2026-07-01T00:00Z")
        self.assertEqual(keys(assemble([p, older, chosen])), ["z"])
        newest = incident(5, 5, fire_id="F1", modified="2026-07-03T00:00Z")
        self.assertEqual(keys(assemble([p, older, chosen, newest])), ["b"])

    def test_reports_of_every_record_of_the_fire(self):
        fire, = assemble([
            perimeter(square(0, 0, 2), irwin="a", updated="2026-07-02T00:00Z"),
            perimeter(square(0, 0, 2), irwin="a", updated="2026-07-01T00:00Z"),
            incident(9, 9, irwin="a", modified="2026-07-03T00:00Z"),
            incident(9, 9, irwin="a", modified="2026-07-02T00:00Z"),
            incident(9, 9, irwin="a", modified=" "),
            incident(1, 1, irwin="placed", modified="2026-07-04T00:00Z"),
        ])
        self.assertCountEqual([(time, own) for time, _, own in fire["reports"]],
                              [(" ", True), ("2026-07-01T00:00Z", True), ("2026-07-02T00:00Z", True),
                               ("2026-07-02T00:00Z", True), ("2026-07-03T00:00Z", True), ("2026-07-04T00:00Z", False)])

    def test_record_key(self):
        self.assertEqual(record_key({"irwin_id": "a", "fire_id": "F"}, None), "a")
        self.assertEqual(record_key({"irwin_id": None, "fire_id": "F"}, None), "F")
        self.assertEqual(record_key({}, {"type": "Point", "coordinates": [-0.001, 51.5]}), "ca-0.00-51.50")
        self.assertEqual(record_key({}, square(-120.501, 55.249, 0.002)), "ca--120.50-55.25")


class Point(unittest.TestCase):
    def test_centroid_of_the_largest_ring(self):
        shape = {"type": "MultiPolygon", "coordinates": [[ring(0, 0, 1)], [L_RING]]}
        fire, = assemble([perimeter(shape)])
        self.assertAlmostEqual(fire["point"][0], -120 + 9.5 / 7)
        self.assertAlmostEqual(fire["point"][1], 40 + 9.5 / 7)
        self.assertEqual(fire["key"], "ca--118.64-41.36")

    def test_ring_of_zero_area(self):
        flat = {"type": "Polygon", "coordinates": [[[0, 0], [1, 1], [5, 5], [0, 0]]]}
        self.assertEqual(assemble([perimeter(flat)])[0]["point"], [2, 2])


class Order(unittest.TestCase):
    def test_same_rounded_centre(self):
        big = perimeter(square(-120.501, 55.249, 0.002), gis=100)
        small = perimeter(square(-120.5005, 55.2495, 0.001), gis=10)
        tied = perimeter(square(-120.5004, 55.2496, 0.0008), gis=10)
        for records in ([big, small, tied], [tied, small, big]):
            fires = assemble(records)
            self.assertEqual(keys(fires), ["ca--120.50-55.25", "ca--120.50-55.25#2", "ca--120.50-55.25#3"])
            self.assertEqual([f["perimeter"] for f in fires], [big, tied, small])

    def test_shuffled_input_and_no_mutation(self):
        records = [
            perimeter(square(0, 0, 2), irwin="p", updated="2026-07-01T00:00Z"),
            perimeter(square(1, 1, 2), irwin="p", updated="2026-07-01T00:00Z"),
            perimeter(square(10, 10, 2), irwin="q"),
            incident(1.5, 1.5, irwin="i"), incident(1.5, 1.5, irwin="j"),
            incident(10.5, 10.5, fire_id="F"), incident(11, 11),
            perimeter(square(30, 30, 1)), perimeter(square(30, 30, 1)),
        ]
        before = copy.deepcopy(records)
        first = assemble(records)
        self.assertEqual(records, before)
        self.assertEqual(keys(first), ["ca-30.50-30.50", "ca-30.50-30.50#2", "p", "q"])
        rng = random.Random(1)
        for _ in range(20):
            self.assertEqual(assemble(rng.sample(records, len(records))), first)


class WriteFixedGz(unittest.TestCase):
    def test_bytes_content_and_failure(self):
        obj = {"a": [1, 2.5], "name": "Cèdre"}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "out.json.gz")
            with mock.patch("time.time", return_value=1_000_000.0):
                write_fixed_gz(obj, path)
            first = path.read_bytes()
            with mock.patch("time.time", return_value=1_000_007.0):
                write_fixed_gz(obj, str(path))
            self.assertEqual(path.read_bytes(), first)
            self.assertEqual(gzip.decompress(first).decode("utf-8"), '{"a":[1,2.5],"name":"Cèdre"}')
            self.assertEqual(json.loads(gzip.decompress(first)), obj)
            with self.assertRaises(ValueError):
                write_fixed_gz({"a": float("nan")}, path)
            self.assertEqual(path.read_bytes(), first)
            self.assertEqual([p.name for p in Path(tmp).iterdir()], ["out.json.gz"])


if __name__ == "__main__":
    unittest.main()
