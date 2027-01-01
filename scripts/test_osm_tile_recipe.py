"""Golden record of the ogr2ogr, tippecanoe and tile-join commands run by the
one-region build (build_tiles.py, every manifest layer), the world build
(build_global_tiles.py) and the continental build
(process_continental_osm.py), in fixtures/tile_commands.json.

The command runners are replaced, so no tool runs. Paths are stored as
<build>, <layers> and <tmp>. Rewrite the fixture with
  UPDATE_TILE_COMMANDS=1 python3 -m unittest discover -s scripts -p test_osm_tile_recipe.py

Deps: stdlib; the one-region build also needs PyYAML and skips without it.
"""
import contextlib
import functools
import io
import json
import logging
import os
import re
import tempfile
import unittest
from collections import Counter
from pathlib import Path
from unittest import mock

import build_global_tiles as bgt
import process_continental_osm as pco

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "tile_commands.json"
BUILDS = ("one_region", "world", "continental")


@contextlib.contextmanager
def _sandbox():
    """A throwaway tree standing in for the repo, plus the recording runner."""
    with tempfile.TemporaryDirectory() as root:
        build, layers, tmp = (os.path.join(root, *p) for p in
                              (("data", "build"), ("data", "layers"), ("tmp",)))
        for d in (build, layers, tmp):
            os.makedirs(d)
        prefixes = ((build, "<build>"), (layers, "<layers>"), (tmp, "<tmp>"))
        cmds = []

        def normalise(arg):
            for prefix, tag in prefixes:
                if arg.startswith(prefix):
                    rest = re.sub(r"(global-(?:merge|tiles|tx))-\w{8}", r"\1", arg[len(prefix):])
                    return tag + rest
            # Other paths under the tree are repo-relative sources.
            return arg.removeprefix(root + os.sep)

        def fake(cmd, *args, **kwargs):
            cmd = [str(c) for c in cmd]
            cmds.append([normalise(c) for c in cmd])
            if not kwargs.get("dry_run"):
                out = cmd[cmd.index("-o") + 1] if "-o" in cmd else cmd[3]
                line = '{"type": "Feature", "properties": {"fid": 1}}\n'
                Path(out).write_text(line if cmd[0] == "ogr2ogr" else "")

        logging.disable(logging.CRITICAL)
        try:
            with mock.patch.object(tempfile, "tempdir", tmp), \
                 contextlib.redirect_stdout(io.StringIO()):
                yield Path(root), Path(build), Path(layers), cmds, fake
        finally:
            logging.disable(logging.NOTSET)


def _take(cmds):
    group, cmds[:] = list(cmds), []
    return group


def _manifest_layers():
    try:
        import yaml
    except ImportError:
        raise unittest.SkipTest("PyYAML not installed")
    return yaml.safe_load((FIXTURE.parents[1] / "tile_manifest.yaml").read_text())["layers"]


def _one_region():
    manifest = _manifest_layers()
    import build_tiles
    groups = {}
    with _sandbox() as (root, _, layers, cmds, fake), \
         mock.patch.object(build_tiles, "run", fake), \
         mock.patch.object(build_tiles, "OUT", layers), \
         mock.patch.object(bgt, "run_cmd", fake):
        for layer in manifest:
            src = root / layer["src"]
            src.parent.mkdir(parents=True, exist_ok=True)
            src.touch()
            build_tiles.build_layer({**layer, "src": str(src)})
            groups[layer["id"]] = _take(cmds)
    return groups


def _world():
    groups = {}
    with _sandbox() as (_, build, layers, cmds, fake), \
         mock.patch.multiple(bgt, BUILD_DIR=build, LAYERS_DIR=layers, run_cmd=fake,
                             TRANSMISSION_KEPT=build / "world" / bgt.TRANSMISSION_KEPT.name,
                             _tag_regions=mock.DEFAULT, keep_merged=mock.DEFAULT,
                             _report=mock.DEFAULT):
        names = [f"{s['src_stem']}_{{}}{s['src_ext']}" for s in bgt.RETILE]
        names += [f"{s['src']}_{{}}.gpkg" for s in bgt.TILE_POLYGONS]
        names.append(bgt.TRANSMISSION_SRC_STEM + "_{}.gpkg")
        for name in names:
            for code in bgt.REGION_CODES:
                (build / name.format(code)).touch()
        for spec in bgt.RETILE:
            bgt.retile(spec)
            groups[spec["base"]] = _take(cmds)
        bgt.retile_transmission()
        groups[bgt.TRANSMISSION_BASE] = _take(cmds)
        for spec in bgt.TILE_POLYGONS:
            bgt.tile_polygons(spec)
            groups[spec["base"]] = _take(cmds)
    return groups


def _continental():
    groups = {}
    with _sandbox() as (_, build, layers, cmds, fake), \
         mock.patch.multiple(pco, BUILD_DIR=build, LAYERS_DIR=layers, run_cmd=fake,
                             ONLY_LAYERS=set()), \
         mock.patch.object(Path, "exists", return_value=True), \
         mock.patch.object(Path, "mkdir"):
        for code in bgt.REGION_CODES:
            pco.build_continental_tiles(code, dry_run=True)
            groups[code] = _take(cmds)
    return groups


@functools.lru_cache(maxsize=None)
def capture(build):
    return {"one_region": _one_region, "world": _world, "continental": _continental}[build]()


def _block(items, depth, brackets):
    pad = " " * depth
    return brackets[0] + "\n" + ",\n".join(pad + " " + i for i in items) + "\n" + pad + brackets[1]


def _dump(builds):
    """JSON with one argument list per line."""
    def line(value):
        return json.dumps(value, ensure_ascii=False)

    return _block([line(b) + ": " + _block(
        [line(g) + ": " + _block([line(c) for c in cmds], 2, "[]") for g, cmds in groups.items()],
        1, "{}") for b, groups in builds.items()], 0, "{}") + "\n"


def setUpModule():
    if os.environ.get("UPDATE_TILE_COMMANDS") == "1":
        builds = {b: capture(b) for b in BUILDS}
        FIXTURE.parent.mkdir(exist_ok=True)
        FIXTURE.write_text(_dump(builds), encoding="utf-8")


def _option_faults():
    """(repeated `--name=` options, commands without a byte cap) over all tippecanoe runs."""
    repeated, uncapped = [], []
    for build in BUILDS:
        for group, cmds in capture(build).items():
            for cmd in (c for c in cmds if c[0] == "tippecanoe"):
                names = Counter(a.split("=")[0] for a in cmd if a.startswith("--") and "=" in a)
                repeated += [(build, group, n) for n, count in names.items() if count > 1]
                if "--maximum-tile-bytes" not in names:
                    uncapped.append((build, group))
    return repeated, uncapped


class TestTileCommands(unittest.TestCase):
    maxDiff = None

    def check(self, build, ogr2ogr, tippecanoe, tile_join):
        got = capture(build)
        want = json.loads(FIXTURE.read_text(encoding="utf-8"))[build]
        self.assertEqual(list(want), list(got), f"{build}: groups")
        for group in want:
            with self.subTest(build=build, group=group):
                self.assertEqual(want[group], got[group], f"{build}/{group}")
        tools = Counter(c[0] for cmds in got.values() for c in cmds)
        self.assertEqual(tools, Counter({"ogr2ogr": ogr2ogr, "tippecanoe": tippecanoe,
                                         "tile-join": tile_join}))

    def test_one_region(self):
        self.check("one_region", 35, 13, 1)
        # build_layer returns quietly on a missing source.
        self.assertEqual(list(capture("one_region")), [L["id"] for L in _manifest_layers()])
        self.assertTrue(all(capture("one_region").values()))

    def test_world(self):
        self.check("world", 48, 6, 1)

    def test_continental(self):
        self.check("continental", 40, 0, 0)

    def test_uncapped_commands_are_the_known_ones(self):
        self.assertEqual(_option_faults()[1], [("world", s["base"]) for s in bgt.TILE_POLYGONS])

    def test_no_option_is_given_twice(self):
        self.assertEqual(_option_faults()[0], [])


if __name__ == "__main__":
    unittest.main()
