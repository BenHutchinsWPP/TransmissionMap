"""Tests for wildfire_change.py: the time of the mark, the snapshot that stands for it, and what is new or gone."""
import gzip
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

# The venv line of `make test-pipeline` runs this file from the repo root.
sys.path.insert(0, str(Path(__file__).parent))

from wildfire_change import mark_file, mark_time, presence
from wildfire_fires import assemble
from wildfire_snapshot import write_snapshot

FIXTURE = Path(__file__).parent / "fixtures" / "wildfire" / "feed-records.geojson"
OK = {"perimeters_us": "ok", "perimeters_ca": "ok", "incidents": "ok", "smoke": "ok"}
NOW = "2026-07-14T15:30:00Z"  # 08:30 PDT, so the mark is 2026-07-14T13:00:00Z


def square(x, y, w=1):
    return {"type": "Polygon", "coordinates": [[[x, y], [x + w, y], [x + w, y + w], [x, y + w], [x, y]]]}


def perimeter(x, irwin=None, fire_id=None, type_cat="WF"):
    return {"type": "Feature", "geometry": square(x, 0), "properties": {
        "_type": "perimeter", "type_cat": type_cat, "irwin_id": irwin, "fire_id": fire_id}}


def incident(x, irwin=None, fire_id=None, type_cat="WF"):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [x, 20]}, "properties": {
        "_type": "incident", "type_cat": type_cat, "irwin_id": irwin, "fire_id": fire_id}}


class MarkTime(unittest.TestCase):
    def check(self, cases):
        for local, now, mark in cases:
            with self.subTest(local):
                self.assertEqual(mark_time(now), mark)

    def test_summer_marks_are_at_six_pacific_daylight_time(self):
        self.check([
            ("07:30", "2026-07-14T14:30:00Z", "2026-07-14T01:00:00Z"),
            ("08:30", "2026-07-14T15:30:00Z", "2026-07-14T13:00:00Z"),
            ("02:00", "2026-07-14T09:00:00Z", "2026-07-14T01:00:00Z"),
        ])

    def test_a_mark_counts_once_it_is_exactly_two_hours_old(self):
        self.check([
            ("08:00:00", "2026-07-14T15:00:00Z", "2026-07-14T13:00:00Z"),
            ("07:59:59", "2026-07-14T14:59:59Z", "2026-07-14T01:00:00Z"),
        ])

    def test_winter_marks_are_at_six_pacific_standard_time(self):
        self.check([
            ("07:30", "2026-01-15T15:30:00Z", "2026-01-15T02:00:00Z"),
            ("08:30", "2026-01-15T16:30:00Z", "2026-01-15T14:00:00Z"),
            ("21:00", "2026-01-16T05:00:00Z", "2026-01-16T02:00:00Z"),
        ])

    def test_marks_on_each_side_of_a_clock_change(self):
        self.check([
            ("8 March 07:30 PDT", "2026-03-08T14:30:00Z", "2026-03-08T02:00:00Z"),
            ("8 March 08:30 PDT", "2026-03-08T15:30:00Z", "2026-03-08T13:00:00Z"),
            ("1 November 07:30 PST", "2026-11-01T15:30:00Z", "2026-11-01T01:00:00Z"),
            ("1 November 08:30 PST", "2026-11-01T16:30:00Z", "2026-11-01T14:00:00Z"),
        ])


class MarkFile(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)

    def put(self, stamp, status=OK):
        content = {"type": "FeatureCollection", "features": [], "generated_utc": stamp}
        if status is not None:
            content["feed_status"] = status
        path = self.folder.joinpath("snap", "fires", *stamp[:10].split("-"), f"{stamp}.geojson.gz")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(gzip.compress(json.dumps(content).encode()))
        return path

    def found(self, now=NOW):
        content = mark_file(self.folder, now)
        return content and content["generated_utc"]

    def fresh(self):
        shutil.rmtree(self.folder / "snap", ignore_errors=True)

    def test_the_newest_at_or_before_the_mark_wins(self):
        for stamp in ("2026-07-14T11:00:00Z", "2026-07-14T12:40:00Z", "2026-07-14T09:00:00Z", "2026-07-14T14:00:00Z"):
            self.put(stamp)
        self.assertEqual(self.found(), "2026-07-14T12:40:00Z")

    def test_the_window_is_the_six_hours_up_to_the_mark_inclusive(self):
        for stamp, counts in (("2026-07-14T13:00:00Z", True), ("2026-07-14T13:00:01Z", False),
                              ("2026-07-14T07:00:00Z", True), ("2026-07-14T06:59:59Z", False)):
            with self.subTest(stamp):
                self.fresh()
                self.put(stamp)
                self.assertEqual(self.found(), stamp if counts else None)

    def test_the_six_hours_reach_into_the_day_before_in_utc(self):
        self.put("2026-07-13T19:00:00Z")
        self.assertEqual(self.found("2026-07-14T14:30:00Z"), "2026-07-13T19:00:00Z")

    def test_a_us_list_not_ok_gives_way_to_an_older_snapshot(self):
        for name in ("perimeters_us", "incidents"):
            for state in ("failed", "degraded"):
                with self.subTest(name=name, state=state):
                    self.fresh()
                    self.put("2026-07-14T11:00:00Z")
                    self.put("2026-07-14T12:00:00Z", {**OK, name: state})
                    self.assertEqual(self.found(), "2026-07-14T11:00:00Z")

    def test_other_sub_feeds_change_nothing(self):
        self.put("2026-07-14T11:00:00Z")
        self.put("2026-07-14T12:00:00Z", {**OK, "perimeters_ca": "failed", "smoke": "failed"})
        self.assertEqual(self.found(), "2026-07-14T12:00:00Z")

    def test_a_snapshot_without_feed_status_is_passed_over(self):
        self.put("2026-07-14T11:00:00Z")
        self.put("2026-07-14T12:00:00Z", None)
        self.assertEqual(self.found(), "2026-07-14T11:00:00Z")

    def test_a_cut_off_file_is_passed_over(self):
        self.put("2026-07-14T11:00:00Z")
        newer = self.put("2026-07-14T12:00:00Z")
        whole = newer.read_bytes()
        for size in (0, 5, len(whole) // 2, len(whole) - 4):
            with self.subTest(size=size):
                newer.write_bytes(whole[:size])
                self.assertEqual(self.found(), "2026-07-14T11:00:00Z")

    def test_an_empty_or_missing_folder_gives_none(self):
        self.assertIsNone(mark_file(self.folder, NOW))
        self.assertIsNone(mark_file(self.folder / "absent", NOW))

    def test_a_snapshot_from_the_real_writer_is_found_with_the_same_ids(self):
        feed_path = Path(shutil.copy(FIXTURE, self.folder))
        feed = json.loads(feed_path.read_text(encoding="utf-8"))
        self.assertEqual(feed["generated_utc"], "2026-12-22T23:07:49Z")
        self.assertEqual((feed["feed_status"]["perimeters_us"], feed["feed_status"]["incidents"]), ("ok", "ok"))
        write_snapshot(feed_path, self.folder)
        content = mark_file(self.folder, "2026-12-23T04:00:00Z")  # 20:00 PST, the mark is 18:00 PST = 02:00Z
        self.assertIsNotNone(content)
        ids = sorted(f["ids"] for f in assemble(feed["features"]))
        self.assertTrue(any(ids))
        self.assertEqual(sorted(f["ids"] for f in assemble(content["features"])), ids)


class Presence(unittest.TestCase):
    def test_a_fire_not_at_the_mark_is_new(self):
        old, new = assemble([incident(1, irwin="a"), incident(2, irwin="b")])
        self.assertEqual(presence([old, new], [old], OK), [("both", old, old), ("new", new, None)])

    def test_a_fire_no_longer_listed_is_gone(self):
        kept, left = assemble([incident(1, irwin="a"), incident(2, irwin="b")])
        self.assertEqual(presence([kept], [kept, left], OK), [("both", kept, kept), ("gone", None, left)])

    def test_any_shared_id_is_the_same_fire(self):
        cases = {
            "incident that now has a perimeter": ([incident(1, irwin="a")], [perimeter(0, irwin="a")]),
            "only fire_id": ([incident(1, irwin="a", fire_id="F")], [incident(1, irwin="b", fire_id="F")]),
            "only irwin_id": ([incident(1, irwin="a", fire_id="F")], [incident(1, irwin="a", fire_id="G")]),
        }
        for name, (before, after) in cases.items():
            with self.subTest(name):
                (then,), (now,) = assemble(before), assemble(after)
                self.assertEqual(presence([now], [then], OK), [("both", now, then)])

    def test_a_missing_fire_cannot_be_told_while_a_us_list_is_not_ok(self):
        then, = assemble([incident(1, irwin="a")])
        for name in ("perimeters_us", "incidents"):
            for state in ("failed", "degraded"):
                with self.subTest(name=name, state=state):
                    self.assertEqual(presence([], [then], {**OK, name: state}), [("cannot", None, then)])
        self.assertEqual(presence([], [then], None), [("cannot", None, then)])

    def test_a_carried_perimeter_keeps_the_fire_listed(self):
        then, = assemble([perimeter(0, irwin="a"), incident(1, irwin="a")])
        now, = assemble([perimeter(0, irwin="a")])
        self.assertEqual(presence([now], [then], {**OK, "perimeters_us": "failed"}), [("both", now, then)])

    def test_without_a_mark_nothing_can_be_told(self):
        fire, = assemble([incident(1, irwin="a")])
        self.assertEqual(presence([fire], None, OK), [("cannot", fire, None)])

    def test_an_empty_list_at_the_mark_makes_every_fire_new(self):
        first, second = assemble([incident(1, irwin="a"), incident(2, fire_id="F")])
        self.assertEqual(presence([first, second], [], OK), [("new", first, None), ("new", second, None)])

    def test_a_canadian_outline_cannot_be_told_on_either_side(self):
        (then,), (now,) = assemble([perimeter(0)]), assemble([perimeter(0)])
        self.assertEqual(presence([now], [then], OK), [("cannot", now, None), ("cannot", None, then)])

    def test_a_report_inside_a_canadian_outline_does_not_tell_when_the_outline_was_listed(self):
        report_inside = {**incident(0, irwin="b"), "geometry": {"type": "Point", "coordinates": [0.5, 0.5]}}
        (alone,), (holding,) = assemble([perimeter(0)]), assemble([perimeter(0), report_inside])
        self.assertEqual(holding["ids"], ["b"])
        self.assertEqual(presence([holding], [alone], OK), [("cannot", holding, None), ("cannot", None, alone)])
        self.assertEqual(presence([alone], [holding], OK), [("cannot", alone, None), ("cannot", None, holding)])

    def test_a_fire_is_gone_although_a_report_inside_it_is_still_listed(self):
        report_inside = {**incident(0, irwin="b"), "geometry": {"type": "Point", "coordinates": [0.5, 0.5]}}
        (then,), (now,) = assemble([perimeter(0, irwin="a"), report_inside]), assemble([report_inside])
        self.assertEqual((then["ids"], now["ids"]), (["a", "b"], ["b"]))
        self.assertEqual(presence([now], [then], OK), [("both", now, then), ("gone", None, then)])

    def test_a_planned_burn_retyped_as_a_wildfire_is_the_same_fire(self):
        then, = assemble([incident(1, irwin="a", type_cat="RX")])
        now, = assemble([incident(1, irwin="a")])
        self.assertEqual(presence([now], [then], OK), [("both", now, then)])

    def test_merged_fires_pair_with_the_one_that_has_the_key(self):
        first, keyed = assemble([incident(1, irwin="a"), incident(2, irwin="b")])
        now, = assemble([perimeter(0, irwin="b", fire_id="F"), incident(1, irwin="a", fire_id="F"),
                         incident(2, irwin="b", fire_id="F")])
        self.assertEqual(now["key"], "b")
        for mark in ([first, keyed], [keyed, first]):
            with self.subTest(first=mark[0]["key"]):
                self.assertEqual(presence([now], mark, OK), [("both", now, keyed)])

    def test_fires_of_now_come_first_then_those_only_at_the_mark_each_in_order(self):
        a, b, c, d, e = assemble([incident(n, irwin=i) for n, i in enumerate("abcde")])
        self.assertEqual(presence([d, a], [e, a, c, b], OK), [
            ("new", d, None), ("both", a, a), ("gone", None, e), ("gone", None, c), ("gone", None, b)])


if __name__ == "__main__":
    unittest.main()
