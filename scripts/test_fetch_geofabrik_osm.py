"""Tests for fetch_geofabrik_osm.py: an extract gets its .osm.pbf name only when
its download or tag filter finished. Every command and every network call is
replaced by a stand-in and all files are in a temp folder."""
import io
import logging
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import fetch_geofabrik_osm as mod


class TestProcessRegion(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.raw = self.dir / "antarctica-latest.osm.pbf"
        self.calls = []
        logging.disable(logging.CRITICAL)
        self.addCleanup(logging.disable, logging.NOTSET)

    def fetch(self, *results, filter_tags=False, tools=True, urlopen=OSError("no network in tests")):
        """Run process_region. Each command run writes 2 KB to its -o path, then takes the
        next of `results`: an exit code, or an exception to raise. The last one repeats."""
        results = list(results)

        def run(cmd, check=False, **_kwargs):
            self.calls.append(cmd)
            with open(cmd[cmd.index("-o") + 1], "ab") as f:
                f.write(b"x" * 2048)
            result = results.pop(0) if len(results) > 1 else results[0]
            if isinstance(result, BaseException):
                raise result
            if check and result:
                raise subprocess.CalledProcessError(result, cmd)
            return subprocess.CompletedProcess(cmd, result)

        with mock.patch.object(mod.subprocess, "run", run), \
             mock.patch.object(mod.shutil, "which", return_value="/bin/tool" if tools else None), \
             mock.patch.object(mod.time, "sleep"), \
             mock.patch.object(mod.urllib.request, "urlopen", side_effect=[urlopen] * 3), \
             mock.patch("sys.stdout", io.StringIO()):
            return mod.process_region("antarctica", str(self.dir), filter_tags, dry_run=False, verify=False)

    def extracts(self):
        """The files the OSM extract scripts would pick up."""
        return sorted(p.name for p in self.dir.glob("*.osm.pbf"))

    def outputs(self):
        return [cmd[cmd.index("-o") + 1] for cmd in self.calls]

    def test_an_interrupted_download_starts_again_from_zero(self):
        with self.assertRaises(KeyboardInterrupt):
            self.fetch(KeyboardInterrupt())
        self.assertEqual(self.extracts(), [])
        self.assertTrue(self.fetch(0))
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(self.raw.stat().st_size, 2048)

    def test_a_download_that_never_finishes_ends_the_run(self):
        with self.assertRaises(SystemExit) as end:
            self.fetch(56)
        self.assertEqual((end.exception.code, self.extracts()), (1, []))
        self.assertIn("--fail", self.calls[0])

    def test_a_retry_resumes_the_same_file(self):
        self.assertTrue(self.fetch(56, 0))
        self.assertEqual(self.extracts(), [self.raw.name])
        self.assertEqual(self.raw.stat().st_size, 4096)
        self.assertEqual(len(self.outputs()), 2)
        self.assertEqual(len(set(self.outputs())), 1)

    def test_a_failed_tag_filter_leaves_no_filtered_extract(self):
        self.raw.write_bytes(b"raw")
        with self.assertRaises(subprocess.CalledProcessError):
            self.fetch(1, filter_tags=True)
        self.assertEqual(self.extracts(), [self.raw.name])
        self.assertTrue(self.fetch(0, filter_tags=True))
        self.assertEqual(self.extracts(), [self.raw.name, "antarctica-latest_filtered.osm.pbf"])

    def test_a_short_response_ends_the_run(self):
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.headers = {"Content-Length": "1000"}
        response.read.side_effect = [b"x" * 100, b""]
        with self.assertRaises(SystemExit) as end:
            self.fetch(0, tools=False, urlopen=response)
        self.assertEqual((end.exception.code, self.extracts(), self.calls), (1, [], []))


if __name__ == "__main__":
    unittest.main()
