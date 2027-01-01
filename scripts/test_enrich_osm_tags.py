"""Tests for enrich_osm_tags.py's command line: each call handles the four files
of one region, and a file that fails makes the run exit 1. The geo packages are
replaced by stand-ins, so this runs on the standard library alone."""
import contextlib
import importlib
import io
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

GEO = ("geopandas", "pandas", "numpy", "scipy", "scipy.spatial", "shapely", "shapely.geometry", "pyogrio",
       "pyogrio.raw", "fiona", "fiona.crs", "yaml", "osm_plant_polygons")
STEMS = ("power_line_lines", "pipeline_lines", "pipeline_feature_lines", "pipeline_feature_points")


def load(name):
    with mock.patch.dict(sys.modules, {n: mock.MagicMock() for n in GEO}):
        sys.modules.pop(name, None)
        return importlib.import_module(name)


class TestEnrichMain(unittest.TestCase):
    def setUp(self):
        self.mod = load("enrich_osm_tags")
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def run_main(self, *args, suffixes=("",), fail=()):
        """Run main() on empty files; return (files tried, exit code, output)."""
        for suffix in suffixes:
            for stem in STEMS:
                (self.dir / f"{stem}{suffix}.shp").touch()
        tried = []

        def record(shp, *_args, **_kwargs):
            tried.append(shp.name)
            if shp.name in fail:
                raise ValueError("unreadable")

        out, code = io.StringIO(), 0
        with mock.patch.object(self.mod, "_process_layer", record), \
             mock.patch.object(sys, "argv", ["enrich_osm_tags.py", str(self.dir), *args]), \
             contextlib.redirect_stdout(out):
            try:
                self.mod.main()
            except SystemExit as e:
                code = e.code
        return tried, code, out.getvalue()

    def test_a_failed_file_ends_the_run_with_exit_1_after_all_are_tried(self):
        tried, code, out = self.run_main(fail=("power_line_lines.shp",))
        self.assertEqual(tried, [f"{s}.shp" for s in STEMS])
        self.assertEqual(code, 1)
        self.assertIn("power_line_lines.shp", out.splitlines()[-1])

    def test_each_call_handles_one_region(self):
        suffixes = ("", "_eu", "_na")
        for args, suffix in (((), ""), (("--suffix", "_eu"), "_eu")):
            with self.subTest(args=args):
                tried, code, _ = self.run_main(*args, suffixes=suffixes)
                self.assertEqual(tried, [f"{s}{suffix}.shp" for s in STEMS])
                self.assertEqual(code, 0)

    def test_a_run_without_failures_returns_normally(self):
        tried, code, out = self.run_main()
        self.assertEqual((len(tried), code), (4, 0))
        self.assertEqual(out.splitlines()[-1], "Done.")

    def test_an_absent_file_is_reported_and_is_no_failure(self):
        tried, code, out = self.run_main(suffixes=())
        self.assertEqual((tried, code), ([], 0))
        self.assertEqual(out.count("no matching files"), 4)


if __name__ == "__main__":
    unittest.main()
