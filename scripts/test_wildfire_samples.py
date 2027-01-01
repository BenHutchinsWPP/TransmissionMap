"""Tests for wildfire_samples.py: which times move, what stays, and which files are written."""
import gzip
import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

# The venv line of `make test-pipeline` runs this file from the repo root.
sys.path.insert(0, str(Path(__file__).parent))

from wildfire_samples import FIXTURES, SAMPLES, shift_times, write_samples

# Two days, 3 h 10 min and 42 s after the samples' own now; the seconds are dropped.
NOW = datetime(2026, 7, 17, 0, 30, 42, tzinfo=timezone.utc)
BY = timedelta(days=2, hours=3, minutes=10)


def read(path):
    return json.loads(gzip.decompress(path.read_bytes()))


def leaves(value, path=()):
    """Every (path, scalar) of a JSON value."""
    if isinstance(value, (dict, list)):
        for key, item in value.items() if isinstance(value, dict) else enumerate(value):
            yield from leaves(item, (*path, key))
    else:
        yield path, value


def as_time(text):
    """The time an ISO text with a T holds, or None."""
    if not isinstance(text, str) or "T" not in text:
        return None
    for form in ("%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%dT%H:%MZ"):
        try:
            return datetime.strptime(text, form)
        except ValueError:
            pass
    return None


class WildfireSamplesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name) / "out"
        self.fixtures = Path(tmp.name) / "fixtures"

    def put(self, name, obj):
        path = self.fixtures / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(obj), encoding="utf-8")

    def test_times_by_hand(self):
        before = {
            "now": "2026-07-14T21:20:00Z", "lines_date": "2026-11-30", "year": 2026, "none": None,
            "feed_last_ok": {"smoke": "2026-07-14T20:55:30Z"},
            "features": [{"properties": {"modified_dt": "2026-07-14T20:30Z", "fire": "Smith Fire, OR",
                                         "acq_date": "2026-07-14", "acq_time": "2110", "age_hours": 1.2}}],
        }
        self.assertEqual(shift_times(before, BY), {
            "now": "2026-07-17T00:30:00Z", "lines_date": "2026-11-30", "year": 2026, "none": None,
            "feed_last_ok": {"smoke": "2026-07-17T00:05:30Z"},
            "features": [{"properties": {"modified_dt": "2026-07-16T23:40Z", "fire": "Smith Fire, OR",
                                         "acq_date": "2026-07-17", "acq_time": "0020", "age_hours": 1.2}}],
        })

    def test_live_samples_keep_ages_and_values(self):
        write_samples(self.out, NOW)
        for fixture, name, live in SAMPLES:
            if not live or not (FIXTURES / fixture).exists():
                continue
            with self.subTest(name):
                before = dict(leaves(json.loads((FIXTURES / fixture).read_text(encoding="utf-8"))))
                after = dict(leaves(read(self.out / name)))
                self.assertEqual(list(before), list(after))
                self.assertEqual(after[("now",)], "2026-07-17T00:30:00Z")
                self.assertIs(after[("sample",)], True)
                self.assertIn(("generated_utc",), after)
                for path, value in before.items():
                    if path[-1] in ("acq_date", "acq_time"):
                        self.assertNotEqual((after[(*path[:-1], "acq_date")], after[(*path[:-1], "acq_time")]),
                                            (before[(*path[:-1], "acq_date")], before[(*path[:-1], "acq_time")]))
                    elif time := as_time(value):
                        self.assertEqual(as_time(after[path]) - time, BY, path)
                    else:
                        self.assertEqual(after[path], value, path)

    def test_other_samples_are_copied(self):
        for fixture, _, live in SAMPLES:
            self.put(fixture, {"type": "FeatureCollection", "now": "2026-07-14T21:20:00Z",
                               "features": [{"properties": {"start_utc": "2026-06-01T10:00:00Z"}}]})
        written, missing = write_samples(self.out, NOW, self.fixtures)
        self.assertEqual((len(written), missing), (len(SAMPLES), []))
        copied = {name for _, name, live in SAMPLES
                  if read(self.out / name)["features"][0]["properties"]["start_utc"] == "2026-06-01T10:00:00Z"}
        self.assertEqual(copied, {"fire_history_lines.geojson.gz", "fire_history_fires.geojson.gz"})

    def test_missing_sample_is_named(self):
        self.put("fire_history_fires.geojson", {"features": []})
        written, missing = write_samples(self.out, NOW, self.fixtures)
        self.assertEqual(written, ["fire_history_fires.geojson.gz"])
        self.assertEqual([p.name for p in self.out.iterdir()], written)
        self.assertEqual(missing, [f for f, _, _ in SAMPLES if f != "fire_history_fires.geojson"])

    def test_feed_and_board_are_there(self):
        written, _ = write_samples(self.out, NOW)
        self.assertLessEqual({"wildfire_live.geojson.gz", "wildfire_board.geojson.gz"}, set(written))


if __name__ == "__main__":
    unittest.main()
