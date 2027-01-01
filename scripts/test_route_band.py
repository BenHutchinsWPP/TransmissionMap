"""The `make route-cube` chain (route_band.py) against the bands the cube holds, its band writer
and checked reader, and the window parts build_route_nfhl.py keeps between runs.

The tables below are typed by hand from the builders, since most builders import the venv's
raster libraries. No test starts a builder: `subprocess.call` is replaced, or the runner is
given stand-in scripts. The writer and reader run against a stand-in `rasterio`; the byte and
real-file cases need the venv and are skipped without it.

Deps: stdlib, `sh`; numpy and rasterio for the skipped-without cases.
"""
import contextlib
import importlib.util
import io
import json
import os
import re
import shlex
import signal
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_route_nfhl as nfhl  # noqa: E402
import route_band as RB  # noqa: E402
import route_grid as G  # noqa: E402

SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parent
MAKEFILE = ROOT / "Makefile"

# builder (build_route_<name>.py) -> the .tif files it writes
BUILDS = {
    "bands": {"landcover", "protect", "agency", "wildfire", "whpclass", "state"},
    "flood": {"floodplain"},
    "slope": {"slope", "slope_coarse"},
    "flags": {"flags", "osmflags", "maxkv", "adj"},
    "restrict": {"desig", "flags2"},
    "costbands": {"isoreg", "landval"},
    "structures": {"bldg"},
    "wetland": {"wetland"},
    "buildings_national": {"built", "nonres", "bldgunk"},
    "aviation": {"aviation"},
    "nfhl": {"nfhl"},
}

# builder -> the .tif files of other builders it reads (`bands` reads desig.tif for a log line only)
NEEDS = {
    "bands": set(),
    "flood": {"state"},
    "restrict": {"state", "landcover", "floodplain"},
    "slope": {"state"},
    "flags": {"state", "landcover"},
    "costbands": {"state"},
    "structures": {"state", "landcover", "flags"},
    "wetland": {"state"},
    "buildings_national": {"state"},
    "aviation": {"state", "slope"},
    "nfhl": {"state"},
}

# builder -> the name in its <name>_meta.json
METAS = {
    "bands": "bands", "flood": "floodplain", "restrict": "restrict", "slope": "slope", "flags": "flags",
    "costbands": "costbands", "structures": "bldg", "wetland": "wetland", "buildings_national": "buildings",
    "aviation": "aviation", "nfhl": "nfhl",
}

# builder -> the writer profile of its bands (None: it writes its own files)
WRITER_OF = {
    "bands": "predictor", "flood": "predictor", "restrict": "predictor", "slope": "plain",
    "flags": "predictor", "costbands": "predictor", "structures": "predictor", "wetland": "predictor",
    "buildings_national": None, "aviation": "plain", "nfhl": "plain",
}

# the chain, as `sh` words
COMMANDS = [
    "build_route_bands.py",
    "build_route_flood.py",
    "build_route_restrict.py",
    "build_route_slope.py all",
    "build_route_flags.py",
    "build_route_costbands.py",
    "build_route_structures.py",
    "build_route_wetland.py",
    "build_route_buildings_national.py --work-dir "
    '"${STRUCTURES_DIR:-$(CURDIR)/data/raw/route/usa_structures}/_footprints"',
    "build_route_aviation.py all",
    "build_route_nfhl.py all",
    "build_route_cube.py",
]


def chain():
    """The commands of the runner, in order: script name and arguments."""
    return [[Path(c[1]).name, *c[2:]] for c in RB.commands()]


def chain_builders():
    return [re.match(r"build_route_(\w+)\.py", c[0]).group(1) for c in chain()]


def run_main(*args):
    """main() with `args`; its return code and output. The SIGINT handler is put back."""
    out = io.StringIO()
    handler = signal.getsignal(signal.SIGINT)
    try:
        with mock.patch.object(sys, "argv", ["route_band.py", *args]), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = RB.main()
    finally:
        signal.signal(signal.SIGINT, handler)
    return code, out.getvalue()


@mock.patch.object(RB, "missing_inputs", list)
class TestRouteCubeChain(unittest.TestCase):
    def test_every_cube_band_has_a_builder_in_the_chain(self):
        # the OSM flags band is the file osmflags.tif
        bands = set(G.PD_BANDS.values()) | {
            "osmflags" if n == "flags" else n for n in G.OSM_BANDS.values()}
        built = set().union(*(BUILDS.get(b, set()) for b in chain_builders()))
        self.assertEqual(sorted(bands - built), [])

    def test_the_chain_order_meets_the_prerequisites(self):
        built = set()
        for builder in chain_builders()[:-1]:  # the last command is the assembler
            with self.subTest(builder=builder):
                self.assertEqual(NEEDS[builder] - built, set())
            built |= BUILDS[builder]

    def test_the_chain_commands(self):
        """The commands run, the commands `--print` shows and `sh`'s reading of COMMANDS are equal."""
        for structures in (None, "", "/srv/structures", "/srv/usa structures/"):
            with self.subTest(STRUCTURES_DIR=structures), mock.patch.dict(os.environ):
                os.environ.pop("STRUCTURES_DIR", None)
                if structures is not None:
                    os.environ["STRUCTURES_DIR"] = structures
                typed = [subprocess.check_output(
                    ["sh", "-c", "printf '%s\\0' " + c.replace("$(CURDIR)", str(ROOT))],
                    text=True).split("\0")[:-1] for c in COMMANDS]

                self.assertEqual(chain(), typed)

                with mock.patch.object(RB.subprocess, "call", return_value=0) as call:
                    self.assertEqual(run_main(), (0, ""))
                run = [c.args[0] for c in call.call_args_list]
                code, printed = run_main("--print")
                self.assertEqual(code, 0)
                for commands in (run, [shlex.split(line) for line in printed.splitlines()]):
                    self.assertEqual({c[0] for c in commands}, {sys.executable})
                    self.assertEqual({Path(c[1]).parent for c in commands}, {SCRIPTS})
                    self.assertEqual([[Path(c[1]).name, *c[2:]] for c in commands], typed)

    def test_print_runs_nothing(self):
        with mock.patch.object(RB.subprocess, "call") as call:
            self.assertEqual(run_main("--print")[0], 0)
        call.assert_not_called()

    def test_an_unknown_argument_exits_2(self):
        for args in (["--dry-run"], ["--print", "x"]):
            with self.subTest(args=args), mock.patch.object(RB.subprocess, "call") as call:
                self.assertEqual(run_main(*args)[0], 2)
                call.assert_not_called()

    def test_a_failed_command_stops_the_chain(self):
        for results, expected in (([0, 0, 7], 7), ([0, 0, -9], 137)):
            with self.subTest(expected=expected), \
                    mock.patch.object(RB.subprocess, "call", side_effect=results) as call:
                code, out = run_main()
                self.assertEqual(code, expected)
                self.assertEqual([Path(c.args[0][1]).name for c in call.call_args_list],
                                 [c.split()[0] for c in COMMANDS[:3]])
                self.assertEqual(out.splitlines(),
                                 [f"route-cube stopped: build_route_restrict.py exited {expected}"])

    def test_the_recipe_runs_the_runner_capped_and_logged(self):
        recipe = re.search(r"^route-cube:\n((?:\t.*\n)+)", MAKEFILE.read_text(encoding="utf-8"), re.M).group(1)
        self.assertRegex(recipe, r"systemd-run [^\n]*-E TMPDIR=\$\(CURDIR\)/tmp/build-tmp "
                                 r"-E CPL_TMPDIR=\$\(CURDIR\)/tmp/build-tmp -p MemoryMax=16G -p MemorySwapMax=0 "
                                 r"\$\(PY\) \$\(SCRIPTS\)/route_band\.py > tmp/logs/route-cube\.log 2>&1; rc=\$\$\?;")
        self.assertTrue(recipe.rstrip().endswith("exit $$rc"))


class TestMissingInputs(unittest.TestCase):
    """The NTAD and NFHL downloads, which no command of the chain makes."""

    def run_with(self, tmp, env, present):
        """run_main() with only these variables set and only these files there: code, scripts started, output."""
        for p in present:
            (tmp / p).parent.mkdir(parents=True, exist_ok=True)
            (tmp / p).touch()
        names = ("ROUTE_CACHE", "NTAD_DIR", "NFHL_DIR")
        kept = {k: v for k, v in os.environ.items() if k not in names}
        with mock.patch.dict(os.environ, {**kept, **env}, clear=True), \
                mock.patch.object(RB, "ROOT", tmp), \
                mock.patch.object(RB.subprocess, "call", return_value=0) as call:
            code, out = run_main()
        return code, [Path(c.args[0][1]).name for c in call.call_args_list], out

    def test_a_missing_manifest_starts_no_builder(self):
        ntad, nfhl_ = "c/route-raw/ntad/ntad_manifest.json", "c/route-raw/nfhl/nfhl_manifest.json"
        for present, steps in (([], ["ntad", "nfhl"]), ([ntad], ["nfhl"]), ([nfhl_], ["ntad"])):
            with self.subTest(present=present), tempfile.TemporaryDirectory() as d:
                tmp = Path(d)
                code, started, out = self.run_with(tmp, {"ROUTE_CACHE": f"{d}/c"}, present)
                self.assertEqual((code, started), (1, []))
                self.assertEqual(out.splitlines(), [
                    f"route-cube not started: {tmp}/c/route-raw/{s}/{s}_manifest.json is missing; "
                    f"run `venv/bin/python scripts/fetch_route_inputs.py {s}`" for s in steps])

    def test_the_manifests_are_looked_for_where_the_builders_read(self):
        default = "data/raw/route-cache/route-raw"
        for env, ntad, nfhl_ in (
                ({}, f"{default}/ntad", f"{default}/nfhl"),
                ({"ROUTE_CACHE": "", "NTAD_DIR": "", "NFHL_DIR": ""}, f"{default}/ntad", f"{default}/nfhl"),
                ({"ROUTE_CACHE": "c"}, "c/route-raw/ntad", "c/route-raw/nfhl"),
                ({"ROUTE_CACHE": "c", "NTAD_DIR": "a"}, "a", "c/route-raw/nfhl"),
                ({"ROUTE_CACHE": "c", "NFHL_DIR": "b"}, "c/route-raw/ntad", "b")):
            with self.subTest(env=env), tempfile.TemporaryDirectory() as d:
                code, started, out = self.run_with(
                    Path(d), {k: v and f"{d}/{v}" for k, v in env.items()},
                    [f"{ntad}/ntad_manifest.json", f"{nfhl_}/nfhl_manifest.json"])
                self.assertEqual((code, out), (0, ""))
                self.assertEqual(started, [c.split()[0] for c in COMMANDS])


@mock.patch.object(RB, "missing_inputs", list)
class TestRouteCubeInterrupt(unittest.TestCase):
    def test_ctrl_c_lets_the_builder_clean_up_and_stops_the_chain(self):
        self.interrupt("")

    def test_ctrl_c_stops_the_chain_when_the_builder_ends_with_0(self):
        self.interrupt("except KeyboardInterrupt:\n    pass")

    def test_an_ignored_ctrl_c_stays_ignored(self):
        seen = []

        def call(command):
            seen.append(signal.getsignal(signal.SIGINT))
            return 1
        handler = signal.signal(signal.SIGINT, signal.SIG_IGN)
        try:
            with mock.patch.object(RB.subprocess, "call", side_effect=call):
                run_main()
        finally:
            signal.signal(signal.SIGINT, handler)
        self.assertEqual(seen, [signal.SIG_IGN])

    def interrupt(self, except_clause):
        """Real processes in their own group: SIGINT reaches the runner and the builder alike."""
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            ready, cleaned, second = tmp / "ready", tmp / "cleaned", tmp / "second"
            (tmp / "first.py").write_text("\n".join([
                "import time",
                "from pathlib import Path",
                "try:",
                f"    Path({str(ready)!r}).touch()",
                "    time.sleep(120)",
                except_clause,
                "finally:",
                "    time.sleep(1.0)",
                f"    Path({str(cleaned)!r}).touch()"]))
            (tmp / "second.py").write_text(f"from pathlib import Path\nPath({str(second)!r}).touch()\n")
            commands = [[sys.executable, str(tmp / n)] for n in ("first.py", "second.py")]
            # default_int_handler: the same start whether or not this process ignores SIGINT
            (tmp / "runner.py").write_text(textwrap.dedent(f"""\
                import signal, sys
                signal.signal(signal.SIGINT, signal.default_int_handler)
                sys.path.insert(0, {str(SCRIPTS)!r})
                import route_band
                route_band.missing_inputs = list
                route_band.commands = lambda: {commands!r}
                sys.argv = ["route_band.py"]
                sys.exit(route_band.main())
                """))
            runner = subprocess.Popen([sys.executable, str(tmp / "runner.py")], start_new_session=True,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                deadline = time.monotonic() + 60
                while not ready.exists():
                    self.assertIsNone(runner.poll(), "the runner ended before its builder was ready")
                    self.assertLess(time.monotonic(), deadline, "the builder did not start")
                    time.sleep(0.02)
                os.killpg(runner.pid, signal.SIGINT)
                out, err = runner.communicate(timeout=60)
            finally:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(runner.pid, signal.SIGKILL)
                runner.communicate()
            self.assertEqual(runner.returncode, 130, out + err)
            self.assertTrue(cleaned.exists(), out + err)
            self.assertFalse(second.exists(), out + err)
            self.assertIn("first.py exited 130", out)


class TestBuilderTable(unittest.TestCase):
    def test_the_needs_files_and_metadata_of_each_builder(self):
        self.assertEqual({r.name: set(r.needs) for r in RB.BUILDERS}, NEEDS)
        self.assertEqual({r.name: set(r.files) for r in RB.BUILDERS}, BUILDS)
        self.assertEqual({r.name: r.meta for r in RB.BUILDERS}, METAS)
        self.assertEqual({r.name: r.writer for r in RB.BUILDERS}, WRITER_OF)

    def test_no_file_has_two_builders(self):
        stems = [s for r in RB.BUILDERS for s in r.files]
        self.assertEqual(sorted(stems), sorted(set(stems)))

    def test_the_names_the_assembler_takes(self):
        self.assertEqual(RB.PD_FILES, {
            1: "landcover", 2: "slope", 3: "protect", 4: "agency", 5: "wildfire", 6: "whpclass",
            7: "flags", 8: "state", 9: "desig", 10: "flags2", 11: "isoreg", 12: "landval",
            13: "bldg", 14: "wetland", 15: "built", 16: "nonres", 17: "bldgunk",
            18: "aviation", 19: "nfhl"})
        self.assertEqual(RB.OSM_FILES, {1: "osmflags", 2: "maxkv", 3: "adj"})
        self.assertEqual(RB.CUBE_METAS, (
            "bands", "restrict", "slope", "flags", "costbands", "bldg", "wetland", "buildings",
            "aviation", "nfhl"))


def temp_dir(case):
    d = tempfile.TemporaryDirectory()
    case.addCleanup(d.cleanup)
    return Path(d.name)


def band(dtype="uint8", shape=None):
    """What `write_staged` looks at in an array."""
    return SimpleNamespace(dtype=dtype, shape=shape or (G.ROWS, G.COLS))


def stand_in_rasterio(case, opened):
    """For the test, `rasterio.open` is `opened` and an Affine is the tuple it was made from."""
    affine = SimpleNamespace(from_gdal=lambda *a: ("affine", *a))
    transform = SimpleNamespace(Affine=affine)
    p = mock.patch.dict(sys.modules, {
        "rasterio": SimpleNamespace(open=opened, transform=transform), "rasterio.transform": transform})
    p.start()
    case.addCleanup(p.stop)


class TestWriteBand(unittest.TestCase):
    def setUp(self):
        self.tmp = temp_dir(self)

    def files(self):
        return {p.name: p.read_bytes() for p in self.tmp.iterdir()}

    def test_a_failed_write_keeps_the_old_file_and_leaves_no_temp_file(self):
        (self.tmp / "isoreg.tif").write_bytes(b"old")

        for error in (OSError("disk full"), KeyboardInterrupt()):
            def fail(name, arr, path):
                Path(path).write_bytes(b"half")
                raise error

            with self.subTest(error=error), mock.patch.object(RB, "write_staged", fail):
                with self.assertRaises(type(error)) as raised:
                    RB.write_band("isoreg", band(), self.tmp)
                self.assertIs(raised.exception, error)
                self.assertEqual(self.files(), {"isoreg.tif": b"old"})

    def test_a_failed_replace_keeps_the_old_file_and_leaves_no_temp_file(self):
        (self.tmp / "isoreg.tif").write_bytes(b"old")
        written = []

        def staged(name, arr, path):
            written.append(Path(path).name)
            Path(path).write_bytes(b"new")

        with mock.patch.object(RB, "write_staged", staged), \
                mock.patch.object(RB.os, "replace", side_effect=PermissionError("read-only")):
            with self.assertRaises(PermissionError):
                RB.write_band("isoreg", band(), self.tmp)
        self.assertEqual(self.files(), {"isoreg.tif": b"old"})
        self.assertEqual(written, ["isoreg.tmp.tif"])

    def test_a_second_bands_failure_keeps_the_first(self):
        def staged(name, arr, path):
            Path(path).write_bytes(name.encode())
            if name == "landval":
                raise OSError("disk full")

        with mock.patch.object(RB, "write_staged", staged):
            self.assertEqual(RB.write_band("isoreg", band(), self.tmp), self.tmp / "isoreg.tif")
            with self.assertRaises(OSError):
                RB.write_band("landval", band(), self.tmp)
        self.assertEqual(self.files(), {"isoreg.tif": b"isoreg"})

    def test_a_wrong_band_or_array_is_refused_before_rasterio_is_imported(self):
        with mock.patch.dict(sys.modules, {"rasterio": None}):  # an import of it raises ImportError
            for label, name, arr in (
                    ("unknown band", "nosuch", band()),
                    ("a band of buildings_national", "built", band()),
                    ("dtype", "isoreg", band(dtype="uint16")),
                    ("shape", "isoreg", band(shape=(G.COLS, G.ROWS)))):
                with self.subTest(label), self.assertRaises(ValueError):
                    RB.write_staged(name, arr, self.tmp / "x.tif")

    def test_the_profile_of_each_writer(self):
        opened = mock.MagicMock()
        stand_in_rasterio(self, opened)
        plain = dict(
            driver="GTiff", dtype="uint8", count=1, width=19343, height=12531, crs="EPSG:5070",
            transform=("affine", -2493045.0, 250.0, 0.0, 3310005.0, 0.0, -250.0), nodata=0,
            tiled=True, blockxsize=512, blockysize=512, compress="deflate")
        for name, profile in (("isoreg", {**plain, "predictor": 2, "BIGTIFF": "IF_SAFER"}), ("slope", plain)):
            with self.subTest(name):
                opened.reset_mock()
                arr, path = band(), self.tmp / f"{name}.any"
                RB.write_staged(name, arr, path)
                opened.assert_called_once_with(path, "w", **profile)
                opened.return_value.__enter__.return_value.write.assert_called_once_with(arr, 1)


class TestReadBand(unittest.TestCase):
    def read(self, **differs):
        """read_band("state") on a file that is on the grid except for `differs`."""
        epsg = differs.pop("epsg", 5070)
        transform = differs.pop("transform", G.transform())
        found = {
            "count": 1, "width": G.COLS, "height": G.ROWS, "dtypes": ("uint8",), "nodata": 0,
            "transform": SimpleNamespace(to_gdal=lambda: transform),
            "crs": None if epsg is None else SimpleNamespace(to_epsg=lambda: epsg),
            "read": {1: "band 1"}.__getitem__, **differs}
        opened = mock.MagicMock()
        opened.return_value.__enter__.return_value = SimpleNamespace(**found)
        stand_in_rasterio(self, opened)
        out = RB.read_band("state", Path("/bands"))
        opened.assert_called_once_with(Path("/bands/state.tif"))
        return out

    def test_a_file_on_the_grid_gives_band_1(self):
        self.assertEqual(self.read(), "band 1")

    def test_a_file_off_the_grid_is_refused_by_name(self):
        x0, *rest = G.transform()
        for label, differs in (
                ("two bands", {"count": 2}),
                ("width", {"width": G.COLS - 1}),
                ("height", {"height": G.ROWS + 1}),
                ("transform", {"transform": (x0 + 1e-6, *rest)}),
                ("another CRS", {"epsg": 4326}),
                ("no CRS", {"epsg": None}),
                ("dtype", {"dtypes": ("int16",)}),
                ("nodata", {"nodata": 255}),
                ("no nodata", {"nodata": None})):
            with self.subTest(label):
                with self.assertRaises(ValueError) as raised:
                    self.read(**differs)
                self.assertIn("/bands/state.tif", str(raised.exception))


@unittest.skipUnless(importlib.util.find_spec("rasterio") and importlib.util.find_spec("numpy"),
                     "needs the venv's rasterio and numpy")
class TestBandFiles(unittest.TestCase):
    """Real GeoTIFFs on a small grid."""

    def setUp(self):
        self.tmp = temp_dir(self)
        for p in (mock.patch.object(G, "COLS", 1100), mock.patch.object(G, "ROWS", 600)):
            p.start()
            self.addCleanup(p.stop)

    def array(self):
        import numpy as np
        return (np.add.outer(np.arange(G.ROWS), np.arange(G.COLS)) // 7 % 251).astype(np.uint8)

    def base_predictor(self, path, arr):
        """build_route_costbands.write before route_band."""
        import rasterio
        from rasterio.transform import Affine
        prof = dict(driver="GTiff", dtype="uint8", count=1, width=G.COLS, height=G.ROWS, crs=G.CRS,
                    transform=Affine.from_gdal(*G.transform()), nodata=0, tiled=True, blockxsize=G.BLOCK,
                    blockysize=G.BLOCK, compress="deflate", predictor=2, BIGTIFF="IF_SAFER")
        with rasterio.open(path, "w", **prof) as dst:
            dst.write(arr, 1)

    def base_plain(self, path, arr):
        """build_route_slope.write_tif before route_band."""
        import rasterio
        from rasterio.crs import CRS
        from rasterio.transform import Affine
        prof = dict(driver="GTiff", width=G.COLS, height=G.ROWS, count=1, dtype="uint8", nodata=0,
                    crs=CRS.from_epsg(5070), transform=Affine.from_gdal(*G.transform()), compress="deflate",
                    tiled=True, blockxsize=G.BLOCK, blockysize=G.BLOCK)
        tmp = path.with_suffix(".tmp.tif")
        with rasterio.open(tmp, "w", **prof) as dst:
            dst.write(arr, 1)
        tmp.rename(path)

    def test_each_writer_gives_the_bytes_of_the_base_writer(self):
        arr = self.array()
        for name, base in (("isoreg", self.base_predictor), ("slope", self.base_plain)):
            with self.subTest(name):
                base(self.tmp / "base.tif", arr)
                path = RB.write_band(name, arr, self.tmp)
                self.assertEqual(path.read_bytes(), (self.tmp / "base.tif").read_bytes())
                self.assertTrue((RB.read_band(name, self.tmp) == arr).all())
        # the comparison sees a lost predictor
        self.base_predictor(self.tmp / "base.tif", arr)
        with mock.patch.dict(RB.WRITERS, predictor={"BIGTIFF": "IF_SAFER"}):
            path = RB.write_band("isoreg", arr, self.tmp)
        self.assertNotEqual(path.read_bytes(), (self.tmp / "base.tif").read_bytes())

    def test_a_mask_with_a_shifted_transform_is_refused(self):
        with mock.patch.object(G, "X0", G.X0 + G.CELL):
            RB.write_band("state", self.array(), self.tmp)
        with self.assertRaisesRegex(ValueError, "state.tif: transform"):
            RB.read_band("state", self.tmp)


class TestNfhlParts(unittest.TestCase):
    """The finished window parts belong to the edition they were read from."""

    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.tmp = Path(d.name)
        self.parts = self.tmp / "parts"
        self.land = nfhl._land
        env = {k: v for k, v in os.environ.items() if k != "NFHL_GDB"}
        for p in (mock.patch.dict(os.environ, env, clear=True),
                  mock.patch.object(nfhl, "PARTS", self.parts),
                  mock.patch.object(nfhl, "NFHL_DIR", self.tmp),
                  mock.patch.object(nfhl, "OUT_DIR", self.tmp),
                  mock.patch.object(nfhl, "_land"),
                  mock.patch.object(nfhl.G, "windows", return_value=[]),
                  mock.patch.object(nfhl.multiprocessing, "get_context", mock.MagicMock()),
                  contextlib.redirect_stdout(io.StringIO())):
            p.__enter__()
            self.addCleanup(p.__exit__, None, None, None)
        self.fetch("a.gdb.zip")

    def fetch(self, edition, sha=None, pin=True):
        """The download and its manifest, as `fetch_route_inputs.py nfhl` leaves them; `pin` also sets NFHL_EDITION."""
        (self.tmp / edition).write_text(edition)
        os.utime(self.tmp / edition, (1000, 1000))
        (self.tmp / "nfhl_manifest.json").write_text(json.dumps({
            "file": edition, "url": f"https://example.org/{edition}",
            "last_modified": edition, "size": len(edition), "sha256": sha or f"sha of {edition}"}))
        if pin:
            p = mock.patch.object(nfhl, "EDITION", edition)
            p.start()
            self.addCleanup(p.stop)

    def refused(self, text, step, *args):
        with self.assertRaises(SystemExit) as e:
            step(*args)
        self.assertIn(text, str(e.exception.code))

    def test_parts_of_another_edition_are_refused(self):
        nfhl.run_windows(1)
        nfhl.run_windows(1)
        self.fetch("b.gdb.zip")
        self.refused("another source", nfhl.run_windows, 1)

    def test_the_same_name_with_other_bytes_is_refused(self):
        nfhl.run_windows(1)
        self.fetch("a.gdb.zip", sha="other bytes")
        self.refused("another source", nfhl.run_windows, 1)

    def test_assemble_refuses_foreign_parts(self):
        nfhl.run_windows(1)
        self.fetch("b.gdb.zip")
        with mock.patch.object(nfhl, "read_parts") as read:
            self.refused("another source", nfhl.assemble)
        read.assert_not_called()

    def test_parts_without_a_method_file_are_refused(self):
        self.parts.mkdir()
        (self.parts / "w_00000_00000.npz").touch()
        self.refused("another source", nfhl.run_windows, 1)

    def test_a_manifest_of_another_edition_is_refused(self):
        self.fetch("b.gdb.zip", pin=False)
        self.refused("not one edition", nfhl.run_windows, 1)

    def test_a_land_mask_off_the_grid_starts_no_window(self):
        """Read unchecked, a shifted state.tif would skip windows on land and move the band's edge."""
        with mock.patch.object(nfhl, "_land", self.land), \
                mock.patch.object(RB, "read_band", side_effect=ValueError("state.tif: transform")) as read:
            with self.assertRaisesRegex(ValueError, "state.tif: transform"):
                nfhl.run_windows(1)
        read.assert_called_once_with("state", self.tmp)
        nfhl.multiprocessing.get_context.assert_not_called()

    def test_a_missing_manifest_is_refused(self):
        (self.tmp / "nfhl_manifest.json").unlink()
        self.refused("is missing", nfhl.run_windows, 1)

    def test_a_download_the_manifest_does_not_name_is_refused(self):
        (self.tmp / "a.gdb.zip").write_text("a longer file")
        self.refused("is not the file", nfhl.run_windows, 1)

    def step(self, name):
        with mock.patch.object(sys, "argv", ["build_route_nfhl.py", name]):
            nfhl.main()

    def test_inspect_refuses_beside_foreign_parts(self):
        nfhl.run_windows(1)
        self.fetch("b.gdb.zip")
        with mock.patch.object(nfhl, "inspect_layers") as inspect:
            self.refused("another source", self.step, "inspect")
        inspect.assert_not_called()

    def test_nfhl_gdb_picks_a_path_of_the_same_edition_only(self):
        with mock.patch.dict(os.environ, NFHL_GDB="/elsewhere/b.gdb"):
            self.refused("not one edition", nfhl.run_windows, 1)
        nfhl.run_windows(1)
        with mock.patch.dict(os.environ, NFHL_GDB="/elsewhere/a.gdb"):
            nfhl.run_windows(1)

    def old_parts(self, part_time=2000, sha="sha of a.gdb.zip"):
        """Parts bound to no source, and the metadata of the band built from them."""
        self.parts.mkdir(exist_ok=True)
        (self.parts / "method.json").write_text(json.dumps(nfhl.method()))
        (self.parts / "w_00000_00000.npz").touch()
        os.utime(self.parts / "w_00000_00000.npz", (part_time, part_time))
        (self.tmp / "nfhl_meta.json").write_text(json.dumps({"edition_file": "a.gdb.zip", "sha256": sha}))
        os.utime(self.tmp / "nfhl_meta.json", (3000, 3000))

    def test_adopt_parts_binds_them_once(self):
        self.old_parts()
        (self.parts / "w_00000_00001.tmp.npz").touch()  # left by a run that was stopped
        (self.tmp / "gdb/a.gdb").mkdir(parents=True)  # unzipped after the parts were built
        self.refused("adopt-parts", nfhl.run_windows, 1)
        self.step("adopt-parts")
        nfhl.run_windows(1)
        self.refused("names a source already", nfhl.adopt_parts)

    def test_adopt_parts_refuses_parts_it_cannot_vouch_for(self):
        for text, old in (("names another source", {"sha": "sha of b.gdb.zip"}),
                          ("older than the source", {"part_time": 999}),
                          ("newer than nfhl_meta.json", {"part_time": 3001})):
            with self.subTest(text):
                self.old_parts(**old)
                self.refused(text, nfhl.adopt_parts)
                self.refused("does not name its source", nfhl.run_windows, 1)
        self.old_parts()
        (self.parts / "method.json").write_text(json.dumps({**nfhl.method(), "version": "nfhl-v0"}))
        self.refused("another method", nfhl.adopt_parts)
        self.old_parts()
        (self.tmp / "nfhl_meta.json").unlink()
        self.refused("is absent", nfhl.adopt_parts)

    def test_adopt_parts_refuses_when_another_edition_lies_beside(self):
        self.old_parts()
        (self.tmp / "gdb/b.gdb").mkdir(parents=True)
        self.refused("may come from ['b.gdb']", nfhl.adopt_parts)

    def test_adopt_parts_dates_the_unzipped_copy_when_the_download_is_gone(self):
        self.old_parts()
        (self.tmp / "a.gdb.zip").unlink()
        self.refused("is missing", nfhl.adopt_parts)
        (self.tmp / "gdb/a.gdb").mkdir(parents=True)
        self.refused("older than the source", nfhl.adopt_parts)


if __name__ == "__main__":
    unittest.main()
