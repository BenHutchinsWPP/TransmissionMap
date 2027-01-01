"""Smoke tests for process_continental_osm.py's continental region mappings and
codes, and the stable `fid` its continental layers select."""
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from process_continental_osm import (
    CONTINENTAL_REGIONS,
    resolve_region,
)
from build_global_tiles import TRANSMISSION_ZOOM_LADDER

MANIFEST = Path(__file__).resolve().parent / "tile_manifest.yaml"


def _admits(clause, zoom, minz):
    """Evaluate one Mapbox-GL-style comparison from the transmission ladder."""
    op, key, value = clause[0], clause[1], clause[2]
    if op == "all":
        return all(_admits(c, zoom, minz) for c in clause[1:])
    actual = zoom if key == "$zoom" else minz
    return actual <= value if op == "<=" else actual >= value


class TestContinentalOsmMappings(unittest.TestCase):
    def test_all_eight_continents_present(self):
        expected_continents = {
            "antarctica",
            "central-america",
            "oceania",
            "south-america",
            "africa",
            "north-america",
            "asia",
            "europe",
        }
        self.assertEqual(set(CONTINENTAL_REGIONS.keys()), expected_continents)

    def test_region_resolutions_by_name_and_codes(self):
        self.assertEqual(resolve_region("europe"), "europe")
        self.assertEqual(resolve_region("eu"), "europe")
        self.assertEqual(resolve_region("eur"), "europe")

        self.assertEqual(resolve_region("oceania"), "oceania")
        self.assertEqual(resolve_region("oc"), "oceania")
        self.assertEqual(resolve_region("oce"), "oceania")

        self.assertEqual(resolve_region("north-america"), "north-america")
        self.assertEqual(resolve_region("na"), "north-america")
        self.assertEqual(resolve_region("nam"), "north-america")

        self.assertEqual(resolve_region("central-america"), "central-america")
        self.assertEqual(resolve_region("ca"), "central-america")
        self.assertEqual(resolve_region("cam"), "central-america")


class TestTransmissionZoomLadder(unittest.TestCase):
    """The ladder replaces tippecanoe's byte-budget thinning, so a rung that
    goes missing silently empties a zoom rather than failing the build."""

    def test_ladder_admits_exactly_the_features_at_or_below_the_zoom(self):
        clauses = json.loads(TRANSMISSION_ZOOM_LADDER)["*"][1:]
        for zoom in range(2, 12):
            for minz in range(2, 9):
                admitted = any(_admits(c, zoom, minz) for c in clauses)
                self.assertEqual(
                    admitted, minz <= zoom,
                    f"zoom {zoom} / minz {minz}: got {admitted}")

    def test_manifest_carries_the_same_ladder(self):
        text = MANIFEST.read_text()
        self.assertIn(TRANSMISSION_ZOOM_LADDER, text)
        # minz is what the filter reads; tippecanoe evaluates -j against the
        # emitted properties, so dropping it from `select` matches nothing.
        self.assertIn("is_undergrnd, is_dc, minz]", text)


class TestContinentalStableIds(unittest.TestCase):
    """The world build reads `fid` from the continental layers (the CONCAT
    GeoJSONs) and intermediates, so every continental select carries it."""

    def test_every_continental_select_carries_fid(self):
        import process_continental_osm as pco
        cmds = []
        with mock.patch.object(Path, "exists", return_value=True), \
             mock.patch.object(Path, "mkdir"), \
             mock.patch.object(pco, "run_cmd", lambda cmd, **kw: cmds.append(cmd)):
            pco.build_continental_tiles("na", dry_run=True)
        selects = [c[c.index("-select") + 1].split(",") for c in cmds if "-select" in c]
        # Every continental layer but pipeline points, which keeps all columns.
        self.assertEqual(len(selects), 4)
        for select in selects:
            self.assertIn("fid", select)
            self.assertNotIn("osm_id", select)
        # --only accepts exactly the layers the stage writes.
        self.assertEqual([Path(c[3]).name for c in cmds],
                         [f"{layer}_na.geojson" for layer in pco.CONTINENTAL_LAYERS])


class TestContinentalEnrich(unittest.TestCase):
    def test_enrich_names_its_own_region(self):
        import process_continental_osm as pco
        cmds = []
        with tempfile.TemporaryDirectory() as tmp, \
             mock.patch.object(pco, "BUILD_DIR", Path(tmp)), \
             mock.patch.object(pco, "run_cmd", lambda cmd, **kw: cmds.append(cmd)):
            pco.enrich_continental_tags("eu", dry_run=True)
        self.assertEqual(len(cmds), 1)
        self.assertEqual(cmds[0][-3:], [tmp, "--suffix", "_eu"])


class TestContinentalOptions(unittest.TestCase):
    def run_main(self, *argv):
        """main()'s exit status (None when it finishes) and the region codes it extracted."""
        import process_continental_osm as pco
        codes = []
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stderr(io.StringIO()), \
             mock.patch.multiple(pco, find_region_pbf=lambda _: Path(tmp) / "x.osm.pbf",
                                 extract_continental_plants=lambda pbf, code, **kw: codes.append(code),
                                 **{d: Path(tmp) for d in ("BUILD_DIR", "LAYERS_DIR", "RELEASES_DIR", "RAW_DIR")}), \
             mock.patch.object(sys, "argv", ["process_continental_osm.py", *argv, "--dry-run"]):
            try:
                pco.main()
            except SystemExit as e:
                return e.code, codes
        return None, codes

    def test_only_the_stages_it_runs_are_offered(self):
        self.assertEqual(self.run_main("--region", "eu", "--stage", "enrich"), (2, []))

    def test_only_refuses_a_layer_the_tiles_stage_does_not_build(self):
        import process_continental_osm as pco
        with mock.patch.object(pco, "ONLY_LAYERS", set()):
            for layer in ("osm_substations_points", "osm_generators", "osm_pipelines_lines"):
                self.assertEqual(self.run_main("--region", "eu", "--stage", "tiles", "--only", layer), (2, []))
            self.assertEqual(
                self.run_main("--region", "eu", "--stage", "tiles", "--only", "osm_plants_points"), (None, []))

    def test_file_names_always_use_the_two_letter_code(self):
        self.assertEqual(self.run_main("--region", "eu", "--stage", "extract", "--code-style", "3letter"), (2, []))
        self.assertEqual(self.run_main("--region", "eur", "--stage", "extract"), (None, ["eu"]))


if __name__ == "__main__":
    unittest.main()
