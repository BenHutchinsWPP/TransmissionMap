"""Tests for validate_build.py: `--list-expected` names the files served from the
data host and leaves the live feeds out, while run() knows both.
"""
import contextlib
import io
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

try:
    import yaml  # noqa: F401 (validate_build imports it)
except ImportError:  # the stdlib-only CI runners; `make test-pipeline` has it
    raise unittest.SkipTest("PyYAML is not installed")

import validate_build

REPO = Path(__file__).resolve().parent.parent
STATIC = "data/layers/lines.pmtiles"
LIVE = "data/layers/fires.geojson.gz"
SMALL = f'''
const LIVE_ORIGIN = import.meta.env.PROD ? LIVE_HOST : "";
export const DATA = versionAll({{
  lines: DATA_ORIGIN + "{STATIC}",
  fires: LIVE_ORIGIN + "{LIVE}",
  alerts: LIVE_ORIGIN+"data/layers/alerts.geojson",
  outages: LIVE_ORIGIN
    +  "data/layers/outages.json",
}});
'''


def listed(constants: Path) -> list[str]:
    out = io.StringIO()
    with patch.object(validate_build, "CONSTANTS", constants), contextlib.redirect_stdout(out):
        code = validate_build.list_expected()
    assert code == 0, code
    return out.getvalue().splitlines()


class TestListExpected(unittest.TestCase):
    def test_small_text_lists_the_static_path_only(self):
        with tempfile.TemporaryDirectory() as d:
            constants = Path(d) / "constants.ts"
            constants.write_text(SMALL, encoding="utf-8")
            self.assertEqual(listed(constants), [STATIC])

    def test_expected_layers_still_names_live_and_static(self):
        self.assertEqual(validate_build.expected_layers(SMALL), {
            STATIC, LIVE, "data/layers/alerts.geojson", "data/layers/outages.json"})

    def test_real_constants(self):
        constants = REPO / "assets/constants.ts"
        got = listed(constants)
        live = {"data/layers/wildfire_live.geojson.gz", "data/layers/nws_alerts.geojson",
                "data/layers/odin_outages.json"}
        self.assertEqual(live & set(got), set())
        self.assertLessEqual(live, validate_build.expected_layers(constants.read_text(encoding="utf-8")))
        # every data-host path, so no static file drops out of the publish
        static = re.findall(r'\bDATA_ORIGIN \+ "(data/layers/[^"]+)"', constants.read_text(encoding="utf-8"))
        self.assertIn("data/layers/osm_generators.pmtiles", static)
        self.assertEqual(got, sorted(set(static)))


class TestRun(unittest.TestCase):
    def report(self, *files: str) -> tuple[int, str]:
        """run() over a temporary tree whose data/layers/ holds `files`."""
        out = io.StringIO()
        with tempfile.TemporaryDirectory() as d, contextlib.chdir(d):
            Path("data/layers").mkdir(parents=True)
            for f in files:
                Path(f).write_text("x", encoding="utf-8")
            Path("constants.ts").write_text(SMALL, encoding="utf-8")
            Path("empty.yaml").write_text("layers: []\n", encoding="utf-8")
            with patch.multiple(validate_build, CONSTANTS=Path("constants.ts"),
                                MANIFEST=Path("empty.yaml"), TILE_MANIFEST=Path("empty.yaml")), \
                    contextlib.redirect_stdout(out):
                code = validate_build.run(strict=False)
        return code, out.getvalue()

    def test_a_live_file_is_no_orphan(self):
        code, out = self.report(STATIC, LIVE)
        self.assertNotIn("orphan", out)
        self.assertEqual(code, 0, out)

    def test_an_absent_live_file_is_reported(self):
        self.assertIn(f"output absent: {LIVE}", self.report(STATIC)[1])

    def test_an_unknown_file_is_an_orphan(self):
        code, out = self.report(STATIC, "data/layers/stray.pmtiles")
        self.assertIn("data/layers/stray.pmtiles", out)
        self.assertEqual(code, 1)


if __name__ == "__main__":
    unittest.main()
