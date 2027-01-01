"""Tests that a failed ogr2ogr or osmium step ends an OSM extract with an error,
in the line extract and the three node extracts. The geo packages and the
command runner are replaced by stand-ins, so this runs on the standard library."""
import importlib
import logging
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

GEO = ("geopandas", "pandas", "numpy", "scipy", "scipy.spatial", "shapely", "shapely.geometry", "pyogrio",
       "pyogrio.raw", "fiona", "fiona.crs", "yaml", "osm_plant_polygons")
POWER_LINES = {"tag_map": {"power_line": {"power": ["line"]}}}


def load(name):
    with mock.patch.dict(sys.modules, {n: mock.MagicMock() for n in GEO}):
        sys.modules.pop(name, None)
        return importlib.import_module(name)


def failing(tool, calls, on_fail=lambda cmd: None):
    """A subprocess.run in which only `tool` fails; `calls` collects the tools run."""
    def run(cmd, **_kwargs):
        calls.append(cmd[0])
        if cmd[0] == tool:
            on_fail(cmd)
        return subprocess.CompletedProcess(cmd, int(cmd[0] == tool), "", "planted failure")
    return mock.patch.object(subprocess, "run", run)


class TestExtractSteps(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        logging.disable(logging.CRITICAL)
        self.addCleanup(logging.disable, logging.NOTSET)

    def test_a_failed_node_extract_ends_the_run(self):
        for kind in ("substations", "generators", "plants"):
            with self.subTest(kind=kind):
                mod = load(f"extract_osm_{kind}")
                extract, calls = getattr(mod, f"extract_node_{kind}"), []
                with mock.patch.object(mod, "_has", return_value=True), failing("ogr2ogr", calls):
                    with self.assertRaises(SystemExit) as end:
                        extract(self.dir / "x.osm.pbf", self.dir)
                self.assertEqual((end.exception.code, calls), (1, ["ogr2ogr"]))

    def test_a_failed_line_layer_ends_the_run(self):
        mod, calls = load("extract_osm_lines"), []
        pbf = self.dir / "x.osm.pbf"
        pbf.touch()
        with failing("ogr2ogr", calls), self.assertRaises(SystemExit) as end:
            mod.fast_convert([pbf], POWER_LINES, ["power_line"], self.dir, all_na=True)
        self.assertEqual((end.exception.code, calls), (1, ["osmium", "ogr2ogr"]))

    def test_a_line_layer_starts_without_the_files_of_an_earlier_run(self):
        mod, seen = load("extract_osm_lines"), []
        pbf = self.dir / "x.osm.pbf"
        others = ["power_line_lines_na.shp", "power_line_lines_eu_processed.gpkg"]
        for name in ["x.osm.pbf", "power_line_lines_eu.shp", "power_line_lines_eu.dbf", *others]:
            (self.dir / name).touch()

        def run(cmd, **_kwargs):
            if cmd[0] == "ogr2ogr":
                seen.extend(sorted(p.name for p in self.dir.glob("power_line*")))
            return subprocess.CompletedProcess(cmd, 0, "", "")

        with mock.patch.object(subprocess, "run", run):
            mod.fast_convert([pbf], POWER_LINES, ["power_line"], self.dir, all_na=True, suffix="_eu")
        self.assertEqual(seen, sorted(others))

    def test_an_interrupted_tag_filter_leaves_no_sidecar(self):
        mod, calls = load("extract_osm_lines"), []
        pbf = self.dir / "x.osm.pbf"
        filtered = self.dir / "x.osm_filtered.osm.pbf"
        sidecar = self.dir / "x.osm_filtered.osm.pbf.filters"
        pbf.touch()
        filtered.touch()
        os.utime(filtered, (1, 1))
        sidecar.write_text("\n".join(sorted({"power=line", *mod.SHARED_FILTER_TAGS})) + "\n")

        def partial(_cmd):
            filtered.write_bytes(b"part")

        with failing("osmium", calls, partial), self.assertRaises(SystemExit) as end:
            mod.fast_convert([pbf], POWER_LINES, ["power_line"], self.dir, all_na=True)
        self.assertEqual((end.exception.code, calls), (1, ["osmium"]))
        self.assertEqual(filtered.read_bytes(), b"part")
        self.assertFalse(sidecar.exists())


if __name__ == "__main__":
    unittest.main()
