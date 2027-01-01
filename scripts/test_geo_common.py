"""Smoke tests for geo_common.py's shared JSON I/O helpers: write_json_atomic
(atomic write, no stray .tmp sibling, json kwargs passthrough) and
read_prev_feed_last_ok (missing/malformed-file fallback contract relied on by
write_live_feed). Then the live feeds' last-good fallback: run_sub_feed and
write_live_feed.
"""
import contextlib
import glob
import io
import json
import os
import tempfile
import unittest
from pathlib import Path

from geo_common import read_prev_feed_last_ok, run_sub_feed, write_json_atomic, write_live_feed


class TestWriteJsonAtomic(unittest.TestCase):
    def test_writes_parseable_content(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "out.json")
            write_json_atomic({"a": 1, "b": [1, 2, 3]}, path)
            with open(path) as f:
                data = json.load(f)
            self.assertEqual(data, {"a": 1, "b": [1, 2, 3]})

    def test_overwrites_existing_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "out.json")
            write_json_atomic({"a": 1}, path)
            write_json_atomic({"a": 2}, path)
            with open(path) as f:
                data = json.load(f)
            self.assertEqual(data, {"a": 2})

    def test_no_tmp_sibling_left_behind(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "out.json")
            write_json_atomic({"a": 1}, path)
            leftovers = glob.glob(os.path.join(tmp, "*.tmp*"))
            self.assertEqual(leftovers, [])

    def test_json_kwargs_passthrough(self):
        # separators is setdefault'd to compact by write_json_atomic itself;
        # an explicit override must still win.
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "out.json")
            write_json_atomic({"a": 1, "b": 2}, path, separators=(", ", ": "), indent=2)
            content = Path(path).read_text()
            self.assertIn("\n", content)  # indent=2 forces newlines
            self.assertEqual(json.loads(content), {"a": 1, "b": 2})

    def test_default_separators_are_compact(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "out.json")
            write_json_atomic({"a": 1, "b": 2}, path)
            content = Path(path).read_text()
            self.assertNotIn(" ", content)

    def test_gzip_compression_when_path_ends_with_gz(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "out.json.gz")
            write_json_atomic({"hello": "world", "list": [1, 2, 3]}, path)
            import gzip
            with gzip.open(path, "rt", encoding="utf-8") as f:
                data = json.load(f)
            self.assertEqual(data, {"hello": "world", "list": [1, 2, 3]})


class TestReadPrevFeedLastOk(unittest.TestCase):
    def test_missing_file_returns_empty_dict(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "does_not_exist.json")
            self.assertEqual(read_prev_feed_last_ok(path), {})

    def test_valid_file_returns_feed_last_ok(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "prev.json")
            payload = {"feed_last_ok": {"eccc": "2026-07-15T12:00:00Z"}}
            with open(path, "w") as f:
                json.dump(payload, f)
            self.assertEqual(
                read_prev_feed_last_ok(path),
                {"eccc": "2026-07-15T12:00:00Z"},
            )

    def test_valid_gzip_file_returns_feed_last_ok(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "prev.json.gz")
            payload = {"feed_last_ok": {"wfigs": "2026-07-15T12:00:00Z"}}
            import gzip
            with gzip.open(path, "wt", encoding="utf-8") as f:
                json.dump(payload, f)
            self.assertEqual(
                read_prev_feed_last_ok(path),
                {"wfigs": "2026-07-15T12:00:00Z"},
            )

    def test_sample_file_has_no_last_ok(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "prev.json")
            with open(path, "w") as f:
                json.dump({"sample": True, "feed_last_ok": {"incidents": "2026-07-15T12:00:00Z"}}, f)
            self.assertEqual(read_prev_feed_last_ok(path), {})

    def test_file_missing_feed_last_ok_key_returns_empty_dict(self):
        # Predates the field entirely -> .get(...) or {} -> {}.
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "prev.json")
            with open(path, "w") as f:
                json.dump({"type": "FeatureCollection", "features": []}, f)
            self.assertEqual(read_prev_feed_last_ok(path), {})

    def test_malformed_json_does_not_raise(self):
        # read_prev_feed_last_ok wraps the whole read in a bare `except
        # Exception: return {}`, so a truncated/corrupt file degrades to {}
        # instead of crashing the caller.
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "prev.json")
            with open(path, "w") as f:
                f.write("{not valid json")
            self.assertEqual(read_prev_feed_last_ok(path), {})



def fire(name):
    return {"type": "Feature", "geometry": None, "properties": {"name": name}}


class TestRunSubFeed(unittest.TestCase):
    def run_feed(self, fetch, previous=()):
        """Returns (features, feed_status, number of load_previous calls)."""
        status, calls = {}, []

        def load_previous():
            calls.append(1)
            return list(previous)

        with contextlib.redirect_stderr(io.StringIO()):
            features = run_sub_feed("fires", fetch, load_previous, status)
        return features, status, len(calls)

    def test_good_pull_is_published_without_reading_the_previous_file(self):
        for status in ("ok", "fallback-1d"):
            with self.subTest(status):
                got = self.run_feed(lambda: ([fire("new")], status), [fire("old")])
                self.assertEqual(got, ([fire("new")], {"fires": status}, 0))

    def test_first_failure_keeps_the_old_features(self):
        def fetch():
            raise ValueError("down")
        self.assertEqual(self.run_feed(fetch, [fire("old")]), ([fire("old")], {"fires": "failed"}, 1))

    def test_normaliser_failing_on_the_last_feature_drops_the_partial_list(self):
        def fetch():
            return [fire(row["name"]) for row in ({"name": "new"}, {})], "ok"
        self.assertEqual(self.run_feed(fetch, [fire("old")]), ([fire("old")], {"fires": "failed"}, 1))

    def test_empty_is_what_the_caller_says_it_is(self):
        self.assertEqual(self.run_feed(lambda: ([], "ok"), [fire("old")]), ([], {"fires": "ok"}, 0))
        self.assertEqual(self.run_feed(lambda: ([], "degraded"), [fire("old")]),
                         ([fire("old")], {"fires": "degraded"}, 1))

    def test_bad_pull_drops_the_features_that_came_with_it(self):
        self.assertEqual(self.run_feed(lambda: ([fire("new")], "degraded"), [fire("old")]),
                         ([fire("old")], {"fires": "degraded"}, 1))

    def test_failure_without_a_previous_file_gives_no_features(self):
        self.assertEqual(self.run_feed(lambda: ([], "failed")), ([], {"fires": "failed"}, 1))


class TestWriteLiveFeed(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = os.path.join(tmp.name, "feed.geojson")

    def write(self, status, utc, features=(), **trailing):
        write_live_feed(self.path, {"type": "FeatureCollection", "features": list(features)},
                        {"fires": status}, utc, **trailing)
        return json.loads(Path(self.path).read_text())

    def test_last_ok_survives_three_failures_and_a_success_refreshes_it(self):
        runs = [("ok", "T1", "T1"), ("failed", "T2", "T1"), ("degraded", "T3", "T1"), ("failed", "T4", "T1"),
                ("fallback-2d", "T5", "T5"), ("failed", "T6", "T5"), ("ok", "T7", "T7")]
        for status, utc, last_ok in runs:
            with self.subTest(utc):
                self.assertEqual(self.write(status, utc)["feed_last_ok"], {"fires": last_ok})

    def test_no_previous_file_has_no_last_ok(self):
        self.assertEqual(self.write("failed", "T1")["feed_last_ok"], {"fires": None})

    def test_no_features_still_writes_the_envelope(self):
        self.assertEqual(self.write("ok", "T1"), {
            "type": "FeatureCollection", "features": [],
            "generated_utc": "T1", "feed_status": {"fires": "ok"}, "feed_last_ok": {"fires": "T1"}})

    def test_key_order_and_the_first_feature_stamp(self):
        out = self.write("ok", "T1", [fire("a"), fire("b")], stats={"kept": 2})
        self.assertEqual(list(out), ["type", "features", "generated_utc", "feed_status", "feed_last_ok", "stats"])
        self.assertEqual([f["properties"] for f in out["features"]],
                         [{"name": "a", "feed_status": {"fires": "ok"}}, {"name": "b"}])


if __name__ == "__main__":
    unittest.main()
