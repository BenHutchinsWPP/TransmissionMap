"""Smoke tests for fetch_odin_outages.py's pure aggregation: build_snapshot()
(county/utility rollup from per-incident rows), main()'s output file (its exact
bytes, and an interrupted write) and the module's own built-in _self_check()
invariant suite (no network in any).
"""
import contextlib
import io
import os
import tempfile
import unittest
from datetime import datetime, timezone
from unittest import mock

import fetch_odin_outages
from fetch_odin_outages import _self_check, build_snapshot


def _rec(fips, name, out, since=None, cause=None, status=None):
    return {
        "communitydescriptor": fips,
        "name": name,
        "metersaffected": out,
        "reportedstarttime": since,
        "cause": cause,
        "causekind": None,
        "estimatedrestorationtime": None,
        "statuskind": status,
    }


class TestBuildSnapshot(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 7, 16, 12, 0, tzinfo=timezone.utc)

    def test_basic_rollup(self):
        results = [
            _rec("48201", "CENTERPOINT ENERGY,8901", 3000, "2026-07-16T10:00:00+00:00"),
            _rec("48201", "CENTERPOINT ENERGY,8901", 500, "2026-07-16T11:00:00+00:00"),
            _rec("41033", "PACIFIC POWER,456", 200, "2026-07-16T09:00:00+00:00"),
        ]
        snap = build_snapshot(results, "2026-07-16T11:45:00Z", self.now)

        self.assertEqual(snap["county_count"], 2)
        self.assertEqual(snap["total_customers_out"], 3700)
        self.assertEqual(snap["dropped"], 0)
        self.assertIn("generated_utc", snap)
        self.assertEqual(snap["source_modified"], "2026-07-16T11:45:00Z")

        county = snap["counties"]["48201"]
        self.assertEqual(county[0], 3500)  # summed out
        self.assertEqual(county[1], 2)  # incident count
        self.assertEqual(county[2][0][0], "CENTERPOINT ENERGY")

        self.assertEqual(list(snap["records"].keys()), sorted(snap["records"].keys()))
        self.assertEqual(len(snap["records"]["48201"]), 2)

    def test_invalid_fips_dropped(self):
        results = [_rec("bad", "SOMEUTIL,1", 999), _rec("41033", "PACIFIC POWER,456", 200)]
        snap = build_snapshot(results, None, self.now)
        self.assertEqual(snap["dropped"], 1)
        self.assertNotIn("bad", snap["counties"])

    def test_legacy_fips_kept_but_flagged(self):
        results = [_rec("09001", "LEGACY UTIL,1", 12)]
        snap = build_snapshot(results, None, self.now)
        self.assertEqual(snap["legacy_fips"], 1)
        self.assertIn("09001", snap["counties"])

    def test_empty_results_raises_value_error(self):
        with self.assertRaises(ValueError):
            build_snapshot([], "2026-07-16T11:45:00Z", self.now)

    def test_none_name_becomes_unknown_utility(self):
        results = [_rec("06001", None, 50)]
        snap = build_snapshot(results, None, self.now)
        self.assertEqual(snap["counties"]["06001"][2][0][0], "Unknown utility")


class _FrozenDatetime(datetime):
    @classmethod
    def now(cls, tz=None):
        return cls(2026, 7, 16, 12, 0, tzinfo=tz)


def _fake_fetch_json(url, headers):
    if url == fetch_odin_outages.ODIN_RECORDS_URL:
        return [_rec("48201", "CAF\u00c9 POWER,1", 30, "2026-07-16T10:00:00+00:00", cause="Storm")], {}
    return {"metadata": {"default": {"modified": "2026-07-16T11:45:00Z"}}}, {}


class TestMainOutput(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = os.path.join(tmp.name, "odin_outages.json")

    def _run_main(self, fetch_json=_fake_fetch_json):
        with mock.patch.object(fetch_odin_outages, "_fetch_json", fetch_json), \
                mock.patch.object(fetch_odin_outages, "datetime", _FrozenDatetime), \
                mock.patch("sys.argv", ["fetch_odin_outages.py", "-o", self.path]), \
                contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()):
            fetch_odin_outages.main()

    def _read(self):
        with open(self.path, "rb") as f:
            return f.read()

    def test_exact_bytes(self):
        self._run_main()
        self.assertEqual(
            self._read(),
            b'{"generated_utc":"2026-07-16T12:00:00Z","source_modified":"2026-07-16T11:45:00Z",'
            b'"county_count":1,"total_customers_out":30,"dropped":0,"legacy_fips":0,'
            b'"counties":{"48201":[30,1,[["CAF\\u00c9 POWER",30,1,"2026-07-16T10:00:00+00:00"]]]},'
            b'"records":{"48201":[{"name":"CAF\\u00c9 POWER,1","cause":"Storm","causekind":null,'
            b'"metersaffected":30,"reportedstarttime":"2026-07-16T10:00:00+00:00",'
            b'"estimatedrestorationtime":null,"statuskind":null}]}}',
        )

    def test_interrupted_write_keeps_previous_file(self):
        previous = b'{"generated_utc":"2026-07-16T11:50:00Z"}'
        with open(self.path, "wb") as f:
            f.write(previous)

        def half_dump(obj, f, **kwargs):
            f.write('{"generated_utc":"2026')
            f.flush()
            raise OSError("disk full")

        with mock.patch("json.dump", half_dump), self.assertRaisesRegex(OSError, "disk full"):
            self._run_main()
        self.assertEqual(self._read(), previous)

    def test_no_usable_county_keeps_previous_file(self):
        previous = b'{"generated_utc":"2026-07-16T11:50:00Z"}'
        with open(self.path, "wb") as f:
            f.write(previous)

        def numeric_fips(url, headers):
            if url == fetch_odin_outages.ODIN_RECORDS_URL:
                return [{"communitydescriptor": 48201, "metersaffected": 5}], {}
            return {}, {}

        with self.assertRaises(SystemExit) as cm:
            self._run_main(numeric_fips)
        self.assertEqual(cm.exception.code, 1)
        self.assertEqual(self._read(), previous)


class TestSelfCheck(unittest.TestCase):
    def test_self_check_does_not_raise(self):
        _self_check()  # asserts internally; failure raises AssertionError


if __name__ == "__main__":
    unittest.main()
