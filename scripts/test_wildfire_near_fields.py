"""Tests for wildfire_near_fields.py, and for the wildfire feed's use of it through main().

`nearest` is a stand-in that answers by the place of a record, so every expected figure is worked out by hand and no
shapely is needed. TestMeasuredPairs runs the real wildfire_near.py on fixtures/wildfire/near-pairs.json and skips
without shapely.
"""
import copy
import importlib.util
import json
import sys
import types
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_live_feed_main as live  # noqa: E402
import fetch_wildfire_live  # noqa: E402
import wildfire_near_fields  # noqa: E402
from wildfire_near_fields import add_near  # noqa: E402

MILE = 1609.344
INDEX = {"error_m": 50.0, "osm_date": "2026-11-30"}
MAPPED = "2026-07-15T06:00Z"
PAIRS = Path(__file__).resolve().parent / "fixtures" / "wildfire" / "near-pairs.json"


def row(fid=1, kv=230, owner="Owner", ba="|BPAT|"):
    return [fid, kv, owner, ba, [[0, 0], [1, 1]], "|USA|", "|USA1E|", "|WECC|"]


def answer(inside=(), **classes):
    """A `nearest` reply. Classes as c500=(miles, row); inside as (row, metres)."""
    hits = {name: classes.get(f"c{name}") for name in ("500", "345", "200", "100", "unk")}
    return {"classes": {n: h and [h[0] * MILE, h[1], [-120.0, 45.0], [-120.0, 45.1]] for n, h in hits.items()},
            "inside": [list(i) for i in inside]}


def square(x, y, w=0.1):
    return {"type": "Polygon", "coordinates": [[[x, y], [x + w, y], [x + w, y + w], [x, y + w], [x, y]]]}


def perimeter(geometry, fire_id=None, **props):
    return {"type": "Feature", "geometry": geometry, "properties": {
        "_type": "perimeter", "country": "US", "irwin_id": None, "fire_id": fire_id, "updated_dt": MAPPED, **props}}


def incident(x, y, fire_id=None, **props):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [x, y]}, "properties": {
        "_type": "incident", "irwin_id": None, "fire_id": fire_id, **props}}


def hotspot(x, y, date="2026-07-15", time="1200"):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [x, y]}, "properties": {
        "_type": "hotspot", "acq_date": date, "acq_time": time}}


def run(features, replies, points=False):
    """(status, the features' properties). `replies` maps a geometry type, or a record's first [x, y], to a reply or
    an exception; a geometry without one fails the test."""
    unknown = []

    def nearest(geometry, index):
        spot = geometry["coordinates"]
        while isinstance(spot[0], list):
            spot = spot[0]
        reply = replies.get(tuple(spot[:2]), replies.get(geometry["type"]))
        if reply is None:
            unknown.append(geometry)
        if isinstance(reply, Exception):
            raise reply
        return reply

    status = add_near(features, INDEX, nearest, points)
    if unknown:
        raise AssertionError(f"measured without a reply: {unknown}")
    return status, [f["properties"] for f in features]


def near(p):
    """The near fields that say something."""
    return {k: v for k, v in p.items() if (k.startswith("near_") or k == "heat_outside_utc") and v is not None}


REGIONS = {"near_countries": "|USA|", "near_admin1": "|USA1E|", "near_nerc": "|WECC|"}


class TestOneRecord(unittest.TestCase):
    def one(self, reply, record=None, points=False):
        return near(run([record or perimeter(square(-120, 45), "f")], {"Polygon": reply, "Point": reply}, points)[1][0])

    def test_a_line_near(self):
        got = self.one(answer(c500=(12.5, row(1, 500)), c200=(3.14159, row(2, 230, None, None)), cunk=(2, row(3, -1))))
        self.assertEqual(got, {
            "near_result": "line", "near_id": 2, "near_kv": 230, "near_mi": 3.1416, "near_500": 12.5,
            "near_200": 3.1416, "near_unk_mi": 2, "near_key": "p:f:3.1:0", "near_from": "outline", **REGIONS})

    def test_every_field_is_there_unless_failed(self):
        for reply in (answer(c100=(1, row())), answer(c100=(31, row())), answer()):
            _, [p] = run([perimeter(square(-120, 45))], {"Polygon": reply})
            self.assertLessEqual(set(wildfire_near_fields.FIELDS), set(p))
            self.assertNotIn("near_from_pt", p)

    def test_none_outside_and_the_30_mile_limit(self):
        self.assertEqual(self.one(answer(c100=(30, row(kv=115))))["near_result"], "line")
        self.assertEqual(self.one(answer(c100=(30.001, row(kv=115)))), {"near_result": "none", "near_from": "outline"})
        self.assertEqual(self.one(answer(c100=(100, row()), cunk=(4, row(kv=-1)))),
                         {"near_result": "none", "near_unk_mi": 4, "near_from": "outline"})
        self.assertEqual(self.one(answer(cunk=(150, row(kv=-1))))["near_result"], "none")
        self.assertEqual(self.one(answer()), {"near_result": "outside", "near_from": "outline"})
        got = self.one(answer(c500=(31, row(1, 500)), c200=(3, row(2))))
        self.assertNotIn("near_500", got)

    def test_lines_inside(self):
        a, b, c, short = row(1, 230), row(2, 765, "Top"), row(3, 500), row(4, 345)
        got = self.one(answer([(a, 2 * MILE), (c, MILE), (b, MILE / 2), (short, 50.0)],
                              c500=(0, c), c345=(0, short), c200=(0, a), c100=(1, row(5, 115))), points=True)
        self.assertEqual(got, {
            "near_result": "line", "near_id": 2, "near_kv": 765, "near_mi": 0, "near_owner": "Top",
            "near_ba": "|BPAT|", "near_500": 0, "near_345": 0, "near_200": 0, "near_100": 1, "near_inside_mi": 3.5,
            "near_inside_kv": "765, 500, 230", "near_key": "p:f:0:3.5", "near_from": "outline", **REGIONS})

    def test_a_touch_is_a_distance_of_0_and_not_inside(self):
        for inside in ([], [(row(), 50.0)]):
            got = self.one(answer(inside, c200=(0, row())))
            self.assertEqual((got["near_mi"], got["near_200"], got["near_key"]), (0, 0, "p:f:0.1:0"))
            self.assertNotIn("near_inside_kv", got)
            self.assertNotIn("near_inside_mi", got)

    def test_unknown_voltage_inside_and_touching(self):
        unk = row(9, -1)
        for metres, miles in ((50.0, 0.1), (50.1, 0)):
            got = self.one(answer([(unk, metres)], cunk=(0, unk), c200=(3, row())))
            self.assertEqual((got["near_unk_mi"], got["near_mi"], got["near_kv"]), (miles, 3, 230))
            self.assertNotIn("near_inside_kv", got)
            self.assertNotIn("near_inside_mi", got)
        both = self.one(answer([(row(), 100.0), (unk, 10.0)], cunk=(0, unk), c200=(0, row())))
        self.assertEqual((both["near_unk_mi"], both["near_inside_kv"]), (0.1, "230"))

    def test_the_key_holds_the_stated_figures(self):
        for miles, stated in ((0.04, "0.1"), (1.96, "2.0"), (9.94, "9.9"), (9.96, "10"), (22.4, "22")):
            got = self.one(answer(c200=(miles, row())), incident(-120, 45, "g"))
            self.assertEqual((got["near_key"], got["near_from"]), (f"i:g:{stated}:0", "point"))

    def test_the_ends_of_the_shortest_way_on_request(self):
        got = self.one(answer(c200=(7, row())), points=True)
        self.assertEqual((got["near_from_pt"], got["near_line_pt"]), ([-120.0, 45.0], [-120.0, 45.1]))


class TestOneAnswerPerFire(unittest.TestCase):
    def test_the_perimeter_wins(self):
        # The report's point is 8 mi from a line that runs through the outline.
        inside = answer([(row(1, 500), MILE)], c500=(0, row(1, 500)))
        point = answer(c500=(8, row(1, 500)))
        records = [incident(-119, 45, "f"), perimeter(square(-120, 45), "f"), hotspot(-120.01, 45.05)]
        _, (i, p, _) = run(records, {"Polygon": inside, "Point": point})
        self.assertEqual(p["near_key"], "p:f:0:1.0")
        self.assertEqual(p["heat_outside_utc"], "2026-07-15T12:00:00Z")
        self.assertEqual(near(i), {**near(p), "near_from": "perimeter", "near_map_dt": MAPPED})

    def test_an_incident_joins_by_either_id_or_by_place(self):
        outline = perimeter(square(-120, 45), "f", irwin_id="guid")
        replies = {"Polygon": answer(c200=(1, row()))}  # measuring a point would raise
        for report in (incident(-110, 40, None, irwin_id="guid"), incident(-110, 40, "f"),
                       incident(-119.95, 45.05, "other"), incident(-119.95, 45.05)):
            _, (_, i) = run([copy.deepcopy(outline), report], replies)
            self.assertEqual((i["near_from"], i["near_key"]), ("perimeter", "p:guid:1.0:0"))

    def test_every_report_inside_an_outline_has_its_answer(self):
        # Neither report carries an id; measuring a point would raise.
        records = [perimeter(square(-120, 45), "f"), incident(-119.95, 45.05), incident(-119.92, 45.02, " "),
                   incident(-119.97, 45.03, "other")]
        _, (p, *reports) = run(records, {"Polygon": answer(c200=(1, row()))})
        self.assertEqual([(r["near_from"], r["near_key"]) for r in reports], [("perimeter", p["near_key"])] * 3)

    def test_a_report_without_ids_joins_a_perimeter_whose_id_is_a_number(self):
        _, (_, i) = run([perimeter(square(-120, 45), 12345), incident(-119.95, 45.05)], {"Polygon": answer(c200=(1, row()))})
        self.assertEqual(i["near_from"], "perimeter")

    def test_the_newest_map_stands_for_the_fire_then_the_largest(self):
        old = perimeter(square(-120, 45), "f", updated_dt="2026-07-14T06:00Z", gis_acres=900)
        small, large = (perimeter(square(x, 45), "f", gis_acres=acres) for x, acres in ((-119, 10), (-118, 20)))
        replies = {(-120, 45): answer(c200=(1, row())), (-119, 45): answer(c200=(2, row())),
                   (-118, 45): answer(c200=(3, row()))}
        _, props = run([old, large, small, incident(-110, 40, "f")], replies)
        self.assertEqual([p["near_mi"] for p in props], [1, 3, 2, 3])

    def test_fires_over_one_line_have_different_keys(self):
        same = answer(c200=(2, row(7)))
        records = [perimeter(square(-120, 45), "a"), perimeter(square(-118, 45), "b"), perimeter(square(-116, 45), "b"),
                   perimeter(square(-114, 45), "b"), perimeter(square(-112, 45), country="CA")]
        _, props = run(records, {"Polygon": same})
        self.assertEqual([p["near_key"] for p in props],
                         ["p:a:2.0:0", "p:b:2.0:0", "p:b:2.0:0#2", "p:b:2.0:0#3", "p:ca--111.95-45.05:2.0:0"])


class TestFailures(unittest.TestCase):
    OLD = {"near_result": "line", "near_mi": 1, "near_map_dt": MAPPED, "heat_outside_utc": MAPPED, "near_key": "k"}

    def test_a_record_that_cannot_be_measured_fails_alone(self):
        records = [perimeter(square(-120, 45), "a", **self.OLD), incident(-119, 45, "a", **self.OLD),
                   perimeter(square(-110, 45), "b", **self.OLD), incident(-100, 45, "c")]
        status, props = run(records, {(-120, 45): ValueError("bad"), (-110, 45): answer(c200=(1, row())),
                                      "Point": answer()})
        self.assertEqual(status, "ok")
        # The incident of the first fire is not measured from its point instead.
        self.assertEqual([near(p) for p in props[:2]], [{"near_result": "failed"}] * 2)
        self.assertEqual([p["near_result"] for p in props[2:]], ["line", "outside"])
        self.assertNotIn("near_map_dt", props[2])
        self.assertIsNone(props[2]["heat_outside_utc"])

    def test_a_shape_that_cannot_be_read_stops_no_other_record(self):
        for bad in (None, {}, {"type": "Polygon", "coordinates": [[]]}, {"type": "Polygon", "coordinates": [[["x", 1]]]},
                    {"type": "LineString", "coordinates": [[1, 2], [3, 4]]}):
            with self.subTest(bad=bad):
                records = [perimeter(bad, "a"), incident(-119, 45, "a"), perimeter(square(-110, 45), "b")]
                nearest = mock.Mock(side_effect=lambda g, _: answer(c200=(1, row()))
                                    if g and g.get("coordinates", [[[0]]])[0][:1] == [[-110, 45]] else 1 / 0)
                self.assertEqual(add_near(records, INDEX, nearest), "ok")
                self.assertEqual([r["properties"]["near_result"] for r in records], ["failed", "failed", "line"])
                self.assertEqual(nearest.call_count, 2)

    def test_a_hole_that_cannot_be_read_stops_no_other_record(self):
        for hole in ([[None, None], [1, 2]], [[]], None, [[10**400, 1], [1, 2], [3, 5]]):
            with self.subTest(hole=hole):
                shape = square(-120, 45)
                shape["coordinates"].append(hole)
                records = [perimeter(shape, "a"), incident(-119.95, 45.05, "c"), perimeter(square(-110, 45), "b")]
                _, props = run(records, {(-120, 45): ValueError("bad"), "Point": answer(), "Polygon": answer(c200=(1, row()))})
                self.assertEqual([p["near_result"] for p in props], ["failed", "outside", "line"])

    def test_an_empty_hole_is_no_hole(self):
        shape = square(-120, 45)
        shape["coordinates"].append([])
        _, props = run([perimeter(shape, "a"), incident(-119.95, 45.05, "c")], {"Polygon": answer(c200=(1, row()))})
        self.assertEqual([p["near_from"] for p in props], ["outline", "perimeter"])

    def test_an_index_without_the_region_lists_is_refused(self):
        # Its rows would fail each fire near a line alone, and the step would still read "ok".
        with self.assertRaisesRegex(ValueError, "make wildfire-line-index"):
            add_near([incident(1, 1)], {**INDEX, "rows": [row()[:5]]}, lambda g, i: answer())

    def test_status(self):
        self.assertEqual(run([], {})[0], "ok")
        self.assertEqual(run([hotspot(1, 1)], {})[0], "ok")
        self.assertEqual(run([incident(1, 1), incident(5, 5)], {"Point": ImportError("shapely")})[0], "failed")

    def test_other_records_are_left_alone(self):
        smoke = {"type": "Feature", "geometry": square(-120, 45), "properties": {"_type": "smoke"}}
        self.assertEqual(run([smoke, hotspot(1, 1)], {})[1], [{"_type": "smoke"}, hotspot(1, 1)["properties"]])


class TestHeatOutside(unittest.TestCase):
    """A square of 0.1 degree at 45 N: 0.02 degree of latitude is 1.4 mi, 0.03 is 2.1; of longitude 1.0 and 1.5."""

    def heat(self, *spots, geometry=None, mapped=MAPPED):
        records = [perimeter(geometry or square(-120, 45), updated_dt=mapped), *spots]
        return run(records, {"Polygon": answer(), "MultiPolygon": answer()})[1][0]["heat_outside_utc"]

    def test_within_two_miles_and_outside(self):
        when = "2026-07-15T12:00:00Z"
        for x, y, want in ((-119.95, 45.12, when), (-119.95, 45.13, None), (-119.87, 45.05, when),
                           (-119.85, 45.05, None), (-119.95, 45.05, None), (-119.95, 44.98, when),
                           (-119.879, 45.121, when), (-119.875, 45.125, None)):  # from the corner: 1.8 and 2.1 mi
            with self.subTest(x=x, y=y):
                self.assertEqual(self.heat(hotspot(x, y)), want)

    def test_the_newest_that_is_newer_than_the_map(self):
        near = (-119.95, 45.12)
        self.assertEqual(self.heat(hotspot(*near, time="700"), hotspot(*near, time="0930"),
                                   hotspot(-119.95, 45.05, time="1100")), "2026-07-15T09:30:00Z")
        self.assertIsNone(self.heat(hotspot(*near, time="0600")))
        self.assertIsNone(self.heat(hotspot(*near), mapped=None))
        self.assertIsNone(self.heat(hotspot(*near, date=None), hotspot(*near, time="")))
        self.assertEqual(self.heat(hotspot(*near), mapped="2026-07-15T00:00:00"), "2026-07-15T12:00:00Z")

    def test_holes_and_parts(self):
        outer, hole = square(-120, 45, 0.4)["coordinates"][0], square(-119.9, 45.1, 0.2)["coordinates"][0]
        holed = {"type": "Polygon", "coordinates": [outer, hole]}
        self.assertIsNotNone(self.heat(hotspot(-119.89, 45.2), geometry=holed))
        self.assertIsNone(self.heat(hotspot(-119.8, 45.2), geometry=holed))
        # Beside the first part, inside the second.
        parts = {"type": "MultiPolygon", "coordinates": [square(-120, 45)["coordinates"],
                                                         square(-119.9, 45)["coordinates"]]}
        self.assertIsNone(self.heat(hotspot(-119.89, 45.05), geometry=parts))

    def test_no_heat_on_a_reported_point(self):
        _, (p, _) = run([incident(-120, 45), hotspot(-120, 45.01)], {"Point": answer(c200=(1, row()))})
        self.assertIsNone(p["heat_outside_utc"])


class TestThroughTheFeed(live.MainRun):
    """main() with a stand-in for wildfire_near.py. Alder is the perimeter at -118, Birch the one at -105."""

    PREVIOUS = copy.deepcopy(live.PREVIOUS_WILDFIRE)
    for f in PREVIOUS["features"][:4]:
        f["properties"].update(TestFailures.OLD)

    def feed(self, replies=live.WILDFIRE_GOOD, **module):
        """The published file; `module` holds the functions of the stand-in, none for a missing module."""
        stand_in = None
        if module:
            stand_in = types.ModuleType("wildfire_near")
            vars(stand_in).update(load_index=lambda path: dict(INDEX), **module)
        with mock.patch.dict(sys.modules, {"wildfire_near": stand_in}):
            error, _, after = self.run_main(fetch_wildfire_live, replies, self.PREVIOUS)
        self.assertIsNone(error)
        return json.loads(after)

    def fires(self, out):
        return [f["properties"] for f in out["features"] if f["properties"]["_type"] in ("perimeter", "incident")]

    def test_distances_are_published(self):
        out = self.feed(nearest=lambda g, i: answer(c200=(2, row())))
        self.assertEqual({p["near_result"] for p in self.fires(out)}, {"line"})
        self.assertEqual((out["feed_status"]["lines"], out["feed_last_ok"]["lines"], out["lines_date"]),
                         ("ok", live.NOW, "2026-11-30"))
        self.assertEqual(out["features"][0]["properties"]["feed_status"], out["feed_status"])

    def assert_failed(self, out, fires):
        found = self.fires(out)
        self.assertEqual(len(found), fires)
        self.assertEqual([near(p) for p in found], [{"near_result": "failed"}] * fires)
        self.assertEqual((out["feed_status"]["lines"], out["feed_last_ok"]["lines"]), ("failed", None))

    def test_a_failed_step_publishes_every_fire_without_old_distances(self):
        def broken(path):
            raise EOFError("corrupt")

        def raises(geometry, index):
            raise RuntimeError("no distances")

        with self.subTest("module missing"):
            self.assert_failed(self.feed(live.ALL_FAIL), 4)
        with self.subTest("fields module missing"), mock.patch.dict(sys.modules, {"wildfire_near_fields": None}):
            self.assert_failed(self.feed(live.ALL_FAIL, nearest=raises), 4)
        with self.subTest("corrupt index"):
            stand_in = types.SimpleNamespace(load_index=broken, nearest=raises)
            with mock.patch.dict(sys.modules, {"wildfire_near": stand_in}):
                error, _, after = self.run_main(fetch_wildfire_live, live.ALL_FAIL, self.PREVIOUS)
            self.assertIsNone(error)
            self.assert_failed(json.loads(after), 4)
        with self.subTest("every measurement raises"):
            self.assert_failed(self.feed(live.ALL_FAIL, nearest=raises), 4)
        with self.subTest("the step raises half way"), \
                mock.patch.object(wildfire_near_fields, "_heat_cells", side_effect=RuntimeError):
            self.assert_failed(self.feed(live.ALL_FAIL, nearest=raises), 4)

    def test_a_carried_fire_is_measured_again(self):
        out = self.feed({**live.WILDFIRE_GOOD, live.INC: live.FAIL}, nearest=lambda g, i: answer(c200=(5, row())))
        carried = next(p for p in self.fires(out) if p["name"] == "prev-incident")
        self.assertEqual((carried["near_mi"], carried["near_from"]), (5, "point"))
        self.assertNotIn("near_map_dt", carried)


@unittest.skipUnless(importlib.util.find_spec("shapely") and PAIRS.exists(), "needs shapely and the measured pairs")
class TestMeasuredPairs(unittest.TestCase):
    def test_real_distances(self):
        import test_wildfire_near as real
        from wildfire_near import nearest
        for pair in json.loads(PAIRS.read_text(encoding="utf-8"))["pairs"]:
            with self.subTest(key=pair["key"], kv_class=pair["class"]):
                kind = "incident" if pair["geometry"]["type"] == "Point" else "perimeter"
                record = {"type": "Feature", "geometry": pair["geometry"], "properties": {"_type": kind}}
                index = real.index_of(*([*r, None, None, None] for r in pair["rows"]))
                self.assertEqual(add_near([record], index, nearest), "ok")
                p = record["properties"]
                miles = p[f"near_{pair['class']}" if pair["class"] != "unk" else "near_unk_mi"]
                if pair["metres"] is None or pair["metres"] > 30 * MILE:
                    self.assertIsNone(miles)
                else:
                    # A touch of a line of unknown voltage is written as 0.1.
                    self.assertAlmostEqual(miles * MILE, pair["metres"], delta=max(162, 0.01 * pair["metres"]))


if __name__ == "__main__":
    unittest.main()
