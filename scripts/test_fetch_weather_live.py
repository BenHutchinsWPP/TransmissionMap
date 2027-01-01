"""Tests for how fetch_weather_live.py chooses its GFS run: the .idx parser, the
hourly step nearest "now", the newest-first list of cycles, and select_cycle()
with the index download faked (no network); and for what main() records in
meta.json when all, some or none of a run could be baked. The four libraries the
script needs for decoding and drawing are stubbed, so this runs on the stdlib
alone.
"""
import contextlib
import io
import json
import sys
import tempfile
import unittest
# Loaded before the import below: patch.dict drops modules first imported inside
# it, and the script must share these with the tests.
import urllib.error
import urllib.request  # noqa: F401
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

import geo_common  # noqa: F401

_STUBS = {name: mock.MagicMock() for name in ("eccodes", "numpy", "PIL", "scipy")}
with mock.patch.dict(sys.modules, _STUBS):
    import fetch_weather_live as weather


def _utc(month, day, hour, minute=0):
    return datetime(2026, month, day, hour, minute, tzinfo=timezone.utc)


# The seven fields the map needs, as GFS names them in its index.
FIELDS = [
    ("TMP", "2 m above ground"),
    ("DPT", "2 m above ground"),
    ("UGRD", "10 m above ground"),
    ("VGRD", "10 m above ground"),
    ("GUST", "surface"),
    ("TCDC", "entire atmosphere"),
    ("PRMSL", "mean sea level"),
]


def _records(without=None):
    """Index records for every needed field, or all but the parameter named."""
    return [{"offset": i * 100, "end": i * 100 + 99, "param": param, "level": level}
            for i, (param, level) in enumerate(FIELDS) if param != without]


class TestParseIdx(unittest.TestCase):
    def test_byte_ranges_end_before_the_next_record_and_the_last_is_open(self):
        text = (
            "1:0:d=2026071606:PRMSL:mean sea level:6 hour fcst:\n"
            "2:990061:d=2026071606:TMP:2 m above ground:6 hour fcst:\n"
            "3:1523400:d=2026071606:GUST:surface:6 hour fcst:\n"
        )
        self.assertEqual(weather.parse_idx(text), [
            {"offset": 0, "param": "PRMSL", "level": "mean sea level", "end": 990060},
            {"offset": 990061, "param": "TMP", "level": "2 m above ground", "end": 1523399},
            {"offset": 1523400, "param": "GUST", "level": "surface", "end": None},
        ])

    def test_blank_lines_are_skipped(self):
        text = (
            "\n1:0:d=2026071606:TMP:surface:anl:\n"
            "   \n\n"
            "2:500:d=2026071606:GUST:surface:anl:\n\n"
        )
        self.assertEqual([(r["param"], r["offset"], r["end"]) for r in weather.parse_idx(text)],
                         [("TMP", 0, 499), ("GUST", 500, None)])

    def test_empty_index_has_no_records(self):
        self.assertEqual(weather.parse_idx("\n"), [])


class TestNearestStep(unittest.TestCase):
    def test_rounds_to_the_nearest_hour(self):
        cycle = _utc(7, 16, 6)
        self.assertEqual(weather.nearest_step(cycle, _utc(7, 16, 6)), 0)
        self.assertEqual(weather.nearest_step(cycle, _utc(7, 16, 10, 20)), 4)
        self.assertEqual(weather.nearest_step(cycle, _utc(7, 16, 10, 40)), 5)

    def test_a_cycle_in_the_future_gives_step_0(self):
        self.assertEqual(weather.nearest_step(_utc(7, 16, 12), _utc(7, 16, 6)), 0)

    def test_stops_at_the_last_published_step(self):
        cycle = _utc(7, 10, 0)
        self.assertEqual(weather.nearest_step(cycle, _utc(7, 14, 23)), 119)
        self.assertEqual(weather.nearest_step(cycle, _utc(7, 15, 0)), 120)
        self.assertEqual(weather.nearest_step(cycle, _utc(7, 15, 9)), 120)


class TestCyclesNewestFirst(unittest.TestCase):
    def test_walks_back_over_midnight_and_the_month(self):
        self.assertEqual(weather.cycles_newest_first(_utc(8, 1, 7, 45), 7), [
            _utc(8, 1, 6), _utc(8, 1, 0),
            _utc(7, 31, 18), _utc(7, 31, 12), _utc(7, 31, 6), _utc(7, 31, 0),
            _utc(7, 30, 18),
        ])

    def test_a_cycle_counts_from_its_own_hour(self):
        self.assertEqual(weather.cycles_newest_first(_utc(7, 16, 18), 1), [_utc(7, 16, 18)])
        self.assertEqual(weather.cycles_newest_first(_utc(7, 16, 17, 59), 1), [_utc(7, 16, 12)])

    def test_returns_as_many_as_asked(self):
        self.assertEqual(len(weather.cycles_newest_first(_utc(7, 16, 12), 16)), 16)


class TestSelectCycle(unittest.TestCase):
    NOW = _utc(7, 16, 12, 20)
    NEWEST = (_utc(7, 16, 12), 0)
    SECOND = (_utc(7, 16, 6), 6)
    THIRD = (_utc(7, 16, 0), 12)

    def _select(self, indexes):
        """Run select_cycle() with `indexes`, {(cycle, step): records or an
        error}; any other index is a 404. -> (result, the indexes asked for)."""
        asked = []
        not_found = urllib.error.HTTPError("https://example.test/idx", 404, "Not Found", {}, None)
        self.addCleanup(not_found.close)

        def fake_fetch_index(cycle, step, timeout=30):
            asked.append((cycle, step))
            answer = indexes.get((cycle, step)) or not_found
            if isinstance(answer, Exception):
                raise answer
            return answer

        with mock.patch.object(weather, "fetch_index", fake_fetch_index), \
                contextlib.redirect_stdout(io.StringIO()):
            return weather.select_cycle(self.NOW), asked

    def test_a_complete_newest_cycle_is_used_at_once(self):
        records = _records()
        result, asked = self._select({self.NEWEST: records, self.SECOND: _records()})
        self.assertEqual(result, (*self.NEWEST, records))
        self.assertEqual(asked, [self.NEWEST])

    def test_newest_cycle_without_an_index_is_passed_over(self):
        errors = {
            "not published": None,
            "no connection": urllib.error.URLError("no route to host"),
            "timed out": TimeoutError("timed out"),
        }
        for name, error in errors.items():
            with self.subTest(name):
                records = _records()
                result, asked = self._select({self.NEWEST: error, self.SECOND: records})
                self.assertEqual(result, (*self.SECOND, records))
                self.assertEqual(asked, [self.NEWEST, self.SECOND])

    def test_an_older_complete_cycle_beats_a_newest_that_lacks_one_parameter(self):
        for param, _level in FIELDS:
            with self.subTest(param):
                complete = _records()
                result, asked = self._select({
                    self.NEWEST: _records(without=param),
                    self.SECOND: complete,
                    self.THIRD: _records(),
                })
                self.assertEqual(result, (*self.SECOND, complete))
                self.assertEqual(asked, [self.NEWEST, self.SECOND])

    def test_a_parameter_at_another_level_does_not_count(self):
        low_cloud = [*_records(without="TCDC"),
                     {"offset": 900, "end": None, "param": "TCDC", "level": "low cloud layer"}]
        complete = _records()
        result, _asked = self._select({self.NEWEST: low_cloud, self.SECOND: complete})
        self.assertEqual(result, (*self.SECOND, complete))

    def test_with_no_complete_cycle_the_newest_index_wins(self):
        no_gust = _records(without="GUST")
        result, asked = self._select({
            self.SECOND: no_gust,
            self.THIRD: _records(without="TMP"),
        })
        self.assertEqual(result, (*self.SECOND, no_gust))
        self.assertEqual(len(asked), 16)

    def test_a_host_that_does_not_answer_is_not_asked_for_every_cycle(self):
        clock = [0.0]

        def hang(_url, headers=None, timeout=120):
            clock[0] += 8 * timeout  # each of the host's addresses in turn
            raise TimeoutError("timed out")

        with mock.patch.object(weather, "http_get", hang), \
                mock.patch("time.monotonic", lambda: clock[0]), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(weather.select_cycle(self.NOW), (None, None, None))
        # Three tries fit in the job's 10 minutes beside the 4 that data-feed.yml
        # sets aside for the waits between them, the push and the upload.
        self.assertLessEqual(3 * clock[0] + 240, 600)

    def test_no_index_at_all_selects_nothing(self):
        result, asked = self._select({})
        self.assertEqual(result, (None, None, None))
        self.assertEqual(len(asked), 16)
        self.assertEqual(asked[-1], (_utc(7, 12, 18), 90))


class TestMain(unittest.TestCase):
    """What main() writes to meta.json for a run at step 6, whose slider covers
    hours 0 to 30. Fetching, decoding and drawing are faked."""

    NAMES = ["temp", "wind", "gust", "rh", "dewpoint", "cloud", "pressure"]
    PREVIOUS = {
        "run_utc": "2025-12-30T12:00:00Z",
        "step": 5,
        "valid_utc": "2025-12-30T17:00:00Z",
        "generated_utc": "2025-12-30T17:10:00Z",
        "feed_status": dict.fromkeys(NAMES, "ok"),
        "vars": {"temp": {"width": 1440, "height": 681}},
        "steps": [{"step": 5, "valid_utc": "2025-12-30T17:00:00Z", "suffix": ""},
                  {"step": 6, "valid_utc": "2025-12-30T18:00:00Z", "suffix": "_6h"}],
    }

    def _run(self, *, previous=PREVIOUS, base=None, step_records=None, exit_code=0, **fakes):
        """Run main() on a folder holding `previous`. `base` replaces the answer
        of select_cycle(), `step_records` is {step: index records} for steps that
        differ from the base step, `exit_code` is what the run must end with, `fakes`
        replace functions of the module.
        -> (the meta.json written, the names of the images baked)."""
        if base is None:
            base = (datetime(2026, 1, 1, tzinfo=timezone.utc), 6, _records())
        grid = mock.MagicMock(shape=(1, 1))
        baked = []
        replaced = {
            "np": mock.MagicMock(**{"nanmin.return_value": 1.0, "nanmax.return_value": 1.0}),
            "select_cycle": lambda now: base,
            "fetch_index": lambda cycle, step: (step_records or {}).get(step, base[2]),
            "fetch_grib_values": lambda *a: grid,
            "crop": lambda values: (grid, grid, grid),
            "sample_lut": lambda *a: 1.0,
            "bake_image": lambda vals, ramp, path, quality=85: baked.append(path.name),
            "write_lut": lambda *a: None,
            "bake_wind_uv": lambda *a: None,
            "VARIABLES": {name: {**spec, "combine": lambda grids: grid}
                          for name, spec in weather.VARIABLES.items()},
            **fakes,
        }
        with tempfile.TemporaryDirectory() as folder:
            meta = Path(folder) / "meta.json"
            if previous is not None:
                meta.write_text(json.dumps(previous))
            with mock.patch.multiple(weather, **replaced), \
                    mock.patch.object(sys, "argv", ["fetch_weather_live.py", "-o", folder]), \
                    contextlib.redirect_stdout(io.StringIO()), \
                    contextlib.redirect_stderr(io.StringIO()):
                try:
                    weather.main()
                    code = 0
                except SystemExit as e:
                    code = e.code
            self.assertEqual(code, exit_code)
            return json.loads(meta.read_text()), baked

    def _assert_only_status_changed(self, written):
        self.assertEqual(written, {**self.PREVIOUS,
                                   "feed_status": dict.fromkeys(self.NAMES, "failed")})

    @staticmethod
    def _hours(written):
        return [s["step"] for s in written["steps"]]

    def test_a_full_run_stamps_the_new_bake(self):
        written, baked = self._run()
        self.assertEqual(written["feed_status"], dict.fromkeys(self.NAMES, "ok"))
        self.assertEqual(self._hours(written), list(range(31)))
        self.assertEqual(written["run_utc"], "2026-01-01T00:00:00Z")
        self.assertEqual(written["step"], 6)
        self.assertEqual(written["valid_utc"], "2026-01-01T06:00:00Z")
        self.assertGreater(written["generated_utc"], self.PREVIOUS["generated_utc"])
        self.assertEqual(len(baked), 7 * 31)

    def test_with_no_cycle_the_previous_stamps_stay(self):
        written, _baked = self._run(exit_code=1, base=(None, None, None))
        self._assert_only_status_changed(written)

    def test_with_every_fetch_failing_the_previous_stamps_stay(self):
        written, _baked = self._run(exit_code=1, fetch_grib_values=mock.Mock(side_effect=OSError("reset")))
        self._assert_only_status_changed(written)

    def test_with_every_bake_failing_the_previous_stamps_stay(self):
        written, _baked = self._run(exit_code=1, bake_image=mock.Mock(side_effect=OSError("disk full")))
        self._assert_only_status_changed(written)

    def test_a_first_run_that_bakes_nothing_has_no_pull_time(self):
        written, _baked = self._run(exit_code=1, previous=None, base=(None, None, None))
        self.assertEqual(written["feed_status"], dict.fromkeys(self.NAMES, "failed"))
        self.assertIsNone(written.get("generated_utc"))

    def test_a_parameter_missing_everywhere_costs_one_variable(self):
        base = (datetime(2026, 1, 1, tzinfo=timezone.utc), 6, _records(without="GUST"))
        written, baked = self._run(base=base)
        self.assertEqual(written["feed_status"],
                         {**dict.fromkeys(self.NAMES, "ok"), "gust": "failed"})
        self.assertEqual(self._hours(written), list(range(31)))
        self.assertGreater(written["generated_utc"], self.PREVIOUS["generated_utc"])
        self.assertEqual(sorted(n for n in baked if n.endswith("_12h.webp")),
                         ["cloud_12h.webp", "dewpoint_12h.webp", "pressure_12h.webp",
                          "rh_12h.webp", "temp_12h.webp", "wind_12h.webp"])

    def test_a_parameter_missing_from_one_step_costs_that_step(self):
        written, _baked = self._run(step_records={12: _records(without="GUST")})
        self.assertEqual(written["feed_status"], dict.fromkeys(self.NAMES, "ok"))
        self.assertEqual(self._hours(written), [h for h in range(31) if h != 12])


if __name__ == "__main__":
    unittest.main()
