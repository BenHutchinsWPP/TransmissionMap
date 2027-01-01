"""`make pipeline`, `make land` and `make _rename`: a layer is skipped only when its input is
absent, and a script or copy that fails stops the run.

The real Makefile runs in a temp folder with a stand-in for the venv's python that logs the
script's name to calls.log and exits 3 for the script named in $FAIL.

Deps: stdlib, `make`, `sh`. No data/ or network.
"""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

MAKEFILE = Path(__file__).resolve().parent.parent / "Makefile"

# script -> the inputs it needs, typed by hand from the scripts
INPUTS = {
    "extract_tribal_lands.py": ["data/raw/aiannh/tl_2026_us_aiannh.zip"],
    "extract_bia_tribal.py": ["data/raw/bia/bia_aian_national_lar.geojson"],
    "extract_padus.py": ["data/raw/padus/PADUS4_1Geodatabase.gdb"],
    "extract_crithab.py": ["data/raw/crithab/crithab_poly.shp"],
    "extract_hifld_natgas.py": [
        "data/raw/hifld/natgas/natural-gas-interstate-and-intrastate-pipelines.parquet",
        "data/raw/hifld/natgas/hydrocarbon-gas-liquid-pipelines.parquet",
        "data/raw/hifld/natgas/liquified-natural-gas-lng-import-and-export-terminals.parquet",
        "data/raw/hifld/natgas/natural-gas-trading-hubs.parquet",
        "data/raw/hifld/natgas/strategic-petroleum-reserves.parquet",
        "data/raw/hifld/natgas/natural-gas-underground-storage.parquet",
        "data/raw/hifld/natgas/natural-gas-processing-plants.parquet",
        "data/raw/hifld/natgas/pol-terminals.parquet",
        "data/raw/hifld/natgas/above-ground-lng-storage-facilities.parquet",
        "data/raw/hifld/natgas/peak-shaving-facilities.parquet",
        "data/raw/hifld/natgas/border-crossings---natural-gas.parquet"],
    "extract_regions.py": ["data/raw/hifld/regions/nerc-regions.parquet",
                           "data/raw/hifld/regions/control-areas.parquet",
                           "data/raw/hifld/regions/retail-service-territories.parquet"],
    "extract_ogf.py": ["data/raw/ogf/OurGridFuture_PlannedTx_Detailed_08202026.zip",
                       "data/build/nerc_regions.gpkg"],
}

PY = """#!/bin/sh
name=$(basename "$1")
echo "$name" >> calls.log
[ "$name" != "$FAIL" ] || exit 3
"""


@unittest.skipUnless(shutil.which("make"), "make is not installed")
class TestMakefilePipeline(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        shutil.copy(MAKEFILE, self.dir / "Makefile")
        (self.dir / "venv").mkdir()
        self.place("data/raw/osm/x.osm.pbf")
        self.script("py.sh", PY)

    def place(self, *paths):
        for p in paths:
            (self.dir / p).parent.mkdir(parents=True, exist_ok=True)
            (self.dir / p).touch()

    def script(self, name, text):
        path = self.dir / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(text)
        path.chmod(0o755)

    def make(self, target, **env):
        """Run the target; its result and the scripts it called."""
        # the test itself may run under `make test-pipeline`
        base = {k: v for k, v in os.environ.items()
                if k not in ("MAKEFLAGS", "MFLAGS", "MAKELEVEL", "FAIL")}
        (self.dir / "calls.log").write_text("")
        done = subprocess.run(["make", target, "PY=./py.sh"], cwd=self.dir, env={**base, **env},
                              capture_output=True, text=True, encoding="utf-8")
        return done, (self.dir / "calls.log").read_text().split()

    def skips(self, done):
        return [line for line in done.stdout.splitlines() if "[skip]" in line]

    def test_a_script_that_fails_stops_the_pipeline(self):
        self.place(*(p for paths in INPUTS.values() for p in paths))
        for script in INPUTS:
            with self.subTest(script=script):
                done, calls = self.make("pipeline", FAIL=script)
                self.assertNotEqual(done.returncode, 0)
                self.assertEqual(calls[-1], script)
                self.assertEqual(self.skips(done), [])

    def test_layers_without_their_input_are_skipped(self):
        done, calls = self.make("pipeline")
        self.assertEqual(set(calls) & set(INPUTS), set())
        skips = self.skips(done)
        self.assertEqual(len(skips), len(INPUTS))
        for line, paths in zip(skips, INPUTS.values()):
            self.assertIn(f"input absent: {paths[0]} ", line)
        self.assertIn("extract_eia_ba.py", calls)
        self.assertIn("extract_cgaz_boundaries.py", calls)

    def test_a_layer_with_one_input_absent_is_skipped(self):
        for script, paths in INPUTS.items():
            for absent in paths[1:]:
                with self.subTest(script=script, absent=absent):
                    self.place(*paths)
                    (self.dir / absent).unlink()
                    done, calls = self.make("pipeline")
                    self.assertNotIn(script, calls)
                    self.assertIn(f"input absent: {absent} ", done.stdout)
                    self.assertIn("extract_westtec.py", calls)

    def test_land_stops_when_critical_habitat_fails(self):
        done, calls = self.make("land")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(calls, ["extract_tribal_lands.py", "extract_bia_tribal.py", "extract_padus.py"])
        self.assertEqual(len(self.skips(done)), 1)

        self.place(*INPUTS["extract_crithab.py"])
        done, calls = self.make("land", FAIL="extract_crithab.py")
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(calls[-1], "extract_crithab.py")

    def test_a_copy_that_fails_stops_the_rename(self):
        self.script("bin/cp", "#!/bin/sh\nexit 1\n")
        path = f"{self.dir / 'bin'}{os.pathsep}{os.environ['PATH']}"
        done, _ = self.make("_rename", PATH=path)
        self.assertEqual(done.returncode, 0, done.stderr)
        for name in ("power_line_lines_processed.gpkg", "pipeline_feature_points_processed.csv",
                     "pipeline_feature_points.csv"):
            with self.subTest(name=name):
                source = f"data/build/{name}"
                self.place(source)
                done, _ = self.make("_rename", PATH=path)
                self.assertNotEqual(done.returncode, 0)
                self.assertNotIn("->", done.stdout)
                (self.dir / source).unlink()

    def test_the_rename_copies_what_is_there(self):
        self.place("data/build/power_line_lines_processed.gpkg", "data/build/pipeline_feature_points.csv")
        done, _ = self.make("_rename")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue((self.dir / "data/build/transmission_lines.gpkg").exists())
        self.assertTrue((self.dir / "data/build/pipeline_points.csv").exists())
        self.assertFalse((self.dir / "data/build/pipeline_routes.gpkg").exists())


if __name__ == "__main__":
    unittest.main()
