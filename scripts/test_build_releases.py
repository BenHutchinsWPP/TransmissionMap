"""Tests for build_releases.py's main(): a finished pack replaces the previous ZIP,
a pack that fails leaves it whole and makes the run exit 1. The geo packages, the
manifest and the pack builder are replaced by stand-ins and every path is in a temp
folder, so this runs on the standard library alone."""
import importlib
import logging
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

GEO = ("geopandas", "pandas", "numpy", "scipy", "scipy.spatial", "shapely", "shapely.geometry", "pyogrio",
       "pyogrio.raw", "fiona", "fiona.crs", "yaml", "osm_plant_polygons")


def load(name):
    with mock.patch.dict(sys.modules, {n: mock.MagicMock() for n in GEO}):
        sys.modules.pop(name, None)
        return importlib.import_module(name)


class TestReleasesMain(unittest.TestCase):
    def setUp(self):
        self.mod = load("build_releases")
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.out = self.root / "data" / "releases"
        self.out.mkdir(parents=True)
        for name in ("disclaimer.txt", "one.csv", "two.csv"):
            (self.root / name).touch()
        for name in ("one.zip", "one-shp.zip", "two.zip", "two-shp.zip"):
            (self.out / name).write_text("previous")

    def run_main(self, fail=(), layers=None):
        """Run main() on `layers`, by default one and two; return (exit code, log lines)."""
        def build(pack_id, _spec, _disclaimer, out_dir):
            build_dirs.append(out_dir)
            outs = [out_dir / f"{pack_id}.zip", out_dir / f"{pack_id}-shp.zip"]
            outs[0].write_text("new")
            if pack_id in fail:
                outs[1].write_text("ne")
                raise ValueError("planted failure")
            outs[1].write_text("new")
            return outs

        layers = layers or {n: {"csv": f"{n}.csv", "doc": f"{n}.md"} for n in ("one", "two")}
        manifest = {"disclaimer": "disclaimer.txt", "layers": layers}
        code, build_dirs = 0, []
        with mock.patch.object(self.mod, "ROOT", self.root), \
             mock.patch.object(self.mod.yaml, "safe_load", return_value=manifest), \
             mock.patch.object(self.mod, "build_vector_zips", build), \
             mock.patch.object(sys, "argv", ["build_releases.py"]), \
             self.assertLogs(self.mod.log, logging.INFO) as logs:
            try:
                self.mod.main()
            except SystemExit as e:
                code = e.code
        # On the output folder's own disk, or the rename into place could not work.
        self.assertEqual({d.parent for d in build_dirs}, {self.out} if build_dirs else set())
        return code, [r.getMessage() for r in logs.records]

    def packs(self):
        """Every entry of the output folder, so a leftover temp folder shows too."""
        return {p.name: p.read_text() if p.is_file() else "folder" for p in self.out.iterdir()}

    def test_a_failed_pack_keeps_the_previous_zips_and_ends_with_exit_1(self):
        code, lines = self.run_main(fail=("one",))
        self.assertEqual(self.packs(), {"one.zip": "previous", "one-shp.zip": "previous",
                                        "two.zip": "new", "two-shp.zip": "new"})
        self.assertEqual(code, 1)
        self.assertIn("1 built, 0 skipped, 0 missing, 1 failed", lines[-1])

    def test_a_failed_raster_pack_keeps_the_previous_zip(self):
        (self.root / "one.tif").touch()  # its doc is absent, so the pack fails after the raster is written
        before = self.packs()
        code, _ = self.run_main(layers={"one": {"tif": "one.tif", "doc": "one.md"}})
        self.assertEqual((code, self.packs()), (1, before))

    def test_a_missing_source_alone_is_no_failure(self):
        (self.root / "one.csv").unlink()
        code, lines = self.run_main()
        self.assertEqual(self.packs(), {"one.zip": "previous", "one-shp.zip": "previous",
                                        "two.zip": "new", "two-shp.zip": "new"})
        self.assertEqual(code, 0)
        self.assertIn("1 built, 0 skipped, 1 missing, 0 failed", lines[-1])

    def test_finished_packs_are_logged_at_their_final_path(self):
        code, lines = self.run_main()
        self.assertEqual((code, set(self.packs().values())), (0, {"new"}))
        self.assertTrue(any("data/releases/two-shp.zip " in line for line in lines), lines)


if __name__ == "__main__":
    unittest.main()
