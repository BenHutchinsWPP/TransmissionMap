"""Tests for build_wildfire_line_index.py — which lines the index holds, and how far the thinned ones stray.

Fixture: scripts/fixtures/wildfire_lines.geojson, twelve whole OpenStreetMap lines of Oregon and
California (ODbL): 115, 230, 345 and 500 kV, three of unknown voltage, one of those underground too,
some with two balancing areas, some without an operator.

The distance check shares nothing with the builder: it puts points along the full line, turns both
lines into earth-centred WGS84 coordinates and measures in space, with no longitude scale to get wrong.

Deps: stdlib only. No data/ or network.
"""
import contextlib
import gzip
import io
import json
import math
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_wildfire_line_index as wli  # noqa: E402

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "wildfire_lines.geojson"
BUILT = datetime(2026, 12, 23, 20, 5, 0, tzinfo=timezone.utc)
UNDERGROUND = 12395372742
UNKNOWN = {51432812, 1767239282, 11165610922}


def features():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))["features"]


def fixture_rows():
    return [{**f["properties"], "__geometry": f["geometry"]} for f in features()]


def row(fid=1, coords=((-120.0, 45.0), (-120.0, 45.1)), kind="LineString", **props):
    return {"fid": fid, "nominal_kv": 230, "operator": "X", "is_undergrnd": 0, "countries": "|USA|",
            "admin1": "|USA1E|", "ba": "|BPAT|", "nerc": "|WECC|", **props,
            "__geometry": {"type": kind, "coordinates": [list(c) for c in coords]}}


def build(rows):
    return wli.build_index(rows, BUILT, "2026-08-01")[0]


# ── Independent distance ──────────────────────────────────────────────────────

def ecef(p):
    lon, lat = math.radians(p[0]), math.radians(p[1])
    n = 6378137.0 / math.sqrt(1 - 0.00669437999014 * math.sin(lat) ** 2)
    return (n * math.cos(lat) * math.cos(lon), n * math.cos(lat) * math.sin(lon),
            n * (1 - 0.00669437999014) * math.sin(lat))


def dense(coords, step_deg):
    """The line's vertices with points between them, at most step_deg apart."""
    out = [coords[0]]
    for (x1, y1), (x2, y2) in zip(coords, coords[1:]):
        n = max(1, math.ceil(max(abs(x2 - x1), abs(y2 - y1)) / step_deg))
        out += [(x1 + (x2 - x1) * k / n, y1 + (y2 - y1) * k / n) for k in range(1, n + 1)]
    return out


def to_segment(p, a, b):
    d = [v - u for u, v in zip(a, b)]
    length2 = sum(c * c for c in d)
    t = sum((w - u) * c for w, u, c in zip(p, a, d)) / length2 if length2 else 0.0
    t = min(1.0, max(0.0, t))
    return math.dist(p, [u + t * c for u, c in zip(a, d)])


def stray(full, drawn):
    """Largest distance in metres from the full line to the drawn one."""
    line = [ecef(p) for p in dense(drawn, 0.01)]
    return max(min(to_segment(p, a, b) for a, b in zip(line, line[1:]))
               for p in map(ecef, dense(full, 0.002)))


class TestSelection(unittest.TestCase):
    def test_the_fixture_loses_only_its_cable(self):
        fids = [f["properties"]["fid"] for f in features()]
        self.assertEqual(len(fids), 12)
        self.assertIn(UNDERGROUND, fids)
        self.assertEqual([r[0] for r in build(fixture_rows())["lines"]], [f for f in fids if f != UNDERGROUND])

    def test_unknown_voltage_is_kept_as_minus_one(self):
        lines = build(fixture_rows())["lines"]
        self.assertEqual({r[0] for r in lines if r[1] == -1}, UNKNOWN)
        self.assertEqual({r[1] for r in lines}, {-1, 115, 230, 345, 500})
        self.assertEqual(build([row(nominal_kv=None)])["lines"][0][1], -1)

    def test_low_voltage_cables_and_other_continents_are_left_out(self):
        rows = [row(1, nominal_kv=99), row(2, nominal_kv=100), row(3, is_undergrnd=1),
                row(4, countries="|FRA|"), row(5, countries="|none|"), row(6, countries="|CAN|USA|"),
                row(7, countries="|MEX|"), row(8, countries="|CAN|")]
        self.assertEqual([r[0] for r in build(rows)["lines"]], [2, 6, 7, 8])

    def test_operator_and_ba_are_text_or_null(self):
        lines = {r[0]: r for r in build(fixture_rows())["lines"]}
        self.assertEqual(lines[54586212][2:4], ["PacifiCorp", "|BPAT|PACW|"])
        self.assertIsNone(lines[51432812][2])
        bare = row(3)
        del bare["ba"], bare["operator"]
        out = build([row(1, ba="|none|", operator=""), row(2, ba=None, operator=None), bare])["lines"]
        self.assertEqual([r[2:4] for r in out], [[None, None]] * 3)

    def test_region_lists_follow_the_vertices_or_are_null(self):
        bare = row(3)
        del bare["admin1"], bare["nerc"]
        out = build([row(1, countries="|CAN|USA|", admin1="|USA1E|USAI|"), row(2, admin1="|none|", nerc=""), bare])
        self.assertEqual([r[5:] for r in out["lines"]],
                         [["|CAN|USA|", "|USA1E|USAI|", "|WECC|"], ["|USA|", None, None], ["|USA|", None, None]])

    def test_each_part_of_a_way_stands_alone(self):
        a, b = [[-120.0, 45.0], [-120.0, 45.1]], [[-119.0, 45.0], [-119.0, 45.1]]
        two = row(7)
        two["__geometry"] = {"type": "MultiLineString", "coordinates": [a, b]}
        index, by_state = wli.build_index([two], BUILT, None)
        self.assertEqual([(r[0], r[4]) for r in index["lines"]], [(7, a), (7, b)])
        self.assertEqual(by_state["USA1E"][0], 1)


class TestThinning(unittest.TestCase):
    def test_lines_stray_at_most_50_m_and_error_m_says_how_far(self):
        index = build(fixture_rows())
        full = {f["properties"]["fid"]: f["geometry"]["coordinates"] for f in features()}
        worst = 0.0
        for fid, _, _, _, drawn, *_ in index["lines"]:
            with self.subTest(fid=fid):
                self.assertEqual([drawn[0], drawn[-1]], [full[fid][0], full[fid][-1]])
                measured, (_, own) = stray(full[fid], drawn), wli.simplify(full[fid])
                self.assertLessEqual(measured, 50.0)
                # The builder's figure errs high, by about 1 %.
                self.assertLessEqual(measured, own + 0.01)
                self.assertGreaterEqual(measured, own * 0.98 - 0.01)
                worst = max(worst, measured)
        self.assertGreater(worst, 30)
        self.assertLessEqual(worst, index["error_m"])
        self.assertLessEqual(index["error_m"], 50.0)
        self.assertLess(sum(len(r[4]) for r in index["lines"]), sum(map(len, full.values())) / 4)

    def test_a_degree_of_longitude_is_short_at_60_north(self):
        # The middle vertex lies 0.0008 degrees east of a north-south line: 44.6 m at 60 N, 89 m at the equator.
        def bend(lat):
            return [[-120.0, lat - 0.05], [-119.9992, lat], [-120.0, lat + 0.05]]
        drawn, error = wli.simplify(bend(60))
        self.assertEqual(len(drawn), 2)
        self.assertAlmostEqual(error, 44.6, delta=0.5)
        self.assertEqual(wli.simplify(bend(0)), (bend(0), 0.0))

    def test_a_loop_keeps_its_far_side(self):
        loop = [[-120.0, 45.0], [-120.0, 45.01], [-119.99, 45.01], [-120.0, 45.0]]
        self.assertEqual(wli.simplify(loop)[0], loop)


class TestFile(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def run_main(self, rows):
        source = self.dir / "rows.geojsonl"
        source.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            wli.main(["--input", str(source), "--out-dir", str(self.dir / "job")])
        return out.getvalue()

    def test_the_written_file_and_the_report(self):
        report = self.run_main(features())
        path, = (self.dir / "job").iterdir()
        self.assertRegex(path.name, r"^wildfire_lines_20\d{6}\.json\.gz$")
        with gzip.open(path, "rt", encoding="utf-8") as f:
            index = json.load(f)
        self.assertEqual(list(index), ["v", "built_utc", "osm_date", "credit", "error_m", "lines"])
        self.assertEqual(index["v"], 1)
        self.assertEqual(path.name[15:23], index["built_utc"][:10].replace("-", ""))
        self.assertIn("© OpenStreetMap contributors", index["credit"])
        self.assertIn("ODbL", index["credit"])
        self.assertIn("rows 11 (3 of unknown voltage)", report)
        self.assertIn(f"size {path.stat().st_size:,} bytes, error_m {index['error_m']}", report)

    def test_nothing_is_written_when_no_line_passes(self):
        with self.assertRaises(SystemExit):
            self.run_main([{"type": "Feature", "properties": {"fid": 1, "nominal_kv": 69, "countries": "|USA|"},
                            "geometry": {"type": "LineString", "coordinates": [[0, 0], [1, 1]]}}])
        self.assertFalse((self.dir / "job").exists())

    def test_the_untagged_continental_files_are_refused(self):
        for found in (([Path("x.gpkg")], None, {"ba"}), ([], None, set())):
            with mock.patch.object(wli.tile_inputs, "input_rows", return_value=found):
                with self.assertRaisesRegex(SystemExit, "make global-tiles"):
                    wli.input_file()

    def test_osm_date_comes_from_the_manifest_or_is_null(self):
        manifest = self.dir / "manifest.json"
        self.assertIsNone(wli.osm_date(manifest))
        for layers, want in (({wli.LAYER: {"data_as_of": "2026-08-01"}}, "2026-08-01"),
                             ({wli.LAYER: {"data_as_of": None}}, None), ({}, None)):
            manifest.write_text(json.dumps({"layers": layers}), encoding="utf-8")
            self.assertEqual(wli.osm_date(manifest), want)


class TestMilesByState(unittest.TestCase):
    def test_a_line_counts_whole_in_every_state_and_unknown_voltage_apart(self):
        # A tenth of a degree of latitude on the sphere is 6.909 mi.
        rows = [row(1), row(2, admin1="|USA1E|USAI|"), row(3, nominal_kv=-1), row(4, is_undergrnd=1)]
        by_state = wli.build_index(rows, BUILT, None)[1]
        for code, want in (("USA1E", [2, 13.818, 1, 6.909]), ("USAI", [1, 6.909, 0, 0])):
            for got, expected in zip(by_state[code], want):
                self.assertAlmostEqual(got, expected, places=2)


if __name__ == "__main__":
    unittest.main()
