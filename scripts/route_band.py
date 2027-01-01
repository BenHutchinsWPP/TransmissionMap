"""Route-optimizer band builders: the one table of them, the band writer and checked reader, and
the runner of the chain.

Role: `BUILDERS` lists each build_route_<name>.py with the .tif stems it writes, its metadata
name, the stems it needs and its writer profile, in build order. `write_staged`, `write_band` and
`read_band` write and read one 250 m band. `make route-cube` runs this file, which runs the
rows and then the assembler, stopping at the first command that fails. It starts nothing while the
NTAD or NFHL manifest is missing. Stdlib at import; no builder is imported. Band numbers and order
are route_grid.py's.
Dependents: the Makefile `route-cube` recipe; assembler `build_route_cube.py` (band file names
and metadata names); `write_band` and `read_band`: `build_route_{aviation,bands,costbands,flags,nfhl,
slope,structures,wetland}.py`; `write_staged` and `read_band`: `build_route_{flood,restrict}.py`.
Deps: scripts/route_grid.py; rasterio, imported by `write_staged` and `read_band`.

Usage: venv/bin/python scripts/route_band.py [--print]
"""
import os
import shlex
import signal
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import route_grid as G

SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parent


@dataclass(frozen=True)
class Builder:
    name: str                     # the script is build_route_<name>.py
    files: tuple[str, ...]        # the .tif stems it writes in the band folder
    meta: str                     # its metadata file is <meta>_meta.json
    needs: tuple[str, ...] = ()   # stems it reads that an earlier row writes
    args: tuple[str, ...] = ()    # "{STRUCTURES_DIR}" stands for the resolved folder
    writer: str | None = "predictor"  # a WRITERS key; None: the builder writes its own files


# profile name -> the GeoTIFF options it adds to the common ones
WRITERS = {"predictor": {"predictor": 2, "BIGTIFF": "IF_SAFER"}, "plain": {}}

BUILDERS: tuple[Builder, ...] = (
    Builder("bands", ("landcover", "protect", "agency", "wildfire", "whpclass", "state"), "bands"),
    Builder("flood", ("floodplain",), "floodplain", ("state",)),
    Builder("restrict", ("desig", "flags2"), "restrict", ("state", "landcover", "floodplain")),
    Builder("slope", ("slope", "slope_coarse"), "slope", ("state",), ("all",), "plain"),
    Builder("flags", ("flags", "osmflags", "maxkv", "adj"), "flags", ("state", "landcover")),
    Builder("costbands", ("isoreg", "landval"), "costbands", ("state",)),
    Builder("structures", ("bldg",), "bldg", ("state", "landcover", "flags")),
    Builder("wetland", ("wetland",), "wetland", ("state",)),
    Builder("buildings_national", ("built", "nonres", "bldgunk"), "buildings", ("state",),
            ("--work-dir", "{STRUCTURES_DIR}/_footprints"), None),
    # aviation also reads the DEM index that `slope all` writes (build_route_slope.LOCAL_VRT)
    Builder("aviation", ("aviation",), "aviation", ("state", "slope"), ("all",), "plain"),
    Builder("nfhl", ("nfhl",), "nfhl", ("state",), ("all",), "plain"),
)

# band number -> .tif stem; the OSM flags band is the file osmflags.tif
PD_FILES = dict(G.PD_BANDS)
OSM_FILES = {b: ("osmflags" if n == "flags" else n) for b, n in G.OSM_BANDS.items()}
# metadata names of the builders whose bands the cube stacks
CUBE_METAS = tuple(r.meta for r in BUILDERS
                   if set(r.files) & {*PD_FILES.values(), *OSM_FILES.values()})


def write_staged(name: str, arr, path) -> None:
    """Write band `name` to exactly `path` with its row's writer. `arr` is uint8 of the grid's shape."""
    writer = next((r.writer for r in BUILDERS if name in r.files), None)
    if writer is None:
        raise ValueError(f"{name}: no builder writes it through this module")
    if str(arr.dtype) != "uint8" or arr.shape != (G.ROWS, G.COLS):
        raise ValueError(f"{name}: {arr.dtype} {arr.shape} is not uint8 {(G.ROWS, G.COLS)}")
    import rasterio
    from rasterio.transform import Affine

    profile = dict(driver="GTiff", dtype="uint8", count=1, width=G.COLS, height=G.ROWS, crs=G.CRS,
                   transform=Affine.from_gdal(*G.transform()), nodata=0, tiled=True,
                   blockxsize=G.BLOCK, blockysize=G.BLOCK, compress="deflate", **WRITERS[writer])
    with rasterio.open(path, "w", **profile) as dst:
        dst.write(arr, 1)


def write_band(name: str, arr, out_dir) -> Path:
    """Write <name>.tif in `out_dir` through <name>.tmp.tif and return its path. An exception
    leaves the old file and no temp file. The file is not read back: read_band does that."""
    path = Path(out_dir) / f"{name}.tif"
    tmp = path.with_suffix(".tmp.tif")
    try:
        write_staged(name, arr, tmp)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    return path


def read_band(name: str, out_dir):
    """Band 1 of <name>.tif in `out_dir`; ValueError unless the file is a uint8 band on the grid."""
    import rasterio

    path = Path(out_dir) / f"{name}.tif"
    with rasterio.open(path) as r:
        for what, found, wanted in (
                ("band count", lambda: r.count, 1),
                ("width and height", lambda: (r.width, r.height), (G.COLS, G.ROWS)),
                ("transform", lambda: r.transform.to_gdal(), G.transform()),
                ("CRS EPSG code", lambda: r.crs and r.crs.to_epsg(), 5070),
                ("dtype", lambda: r.dtypes[0], "uint8"),
                ("nodata", lambda: r.nodata, 0)):
            value = found()
            if value != wanted:
                raise ValueError(f"{path}: {what} is {value}, expected {wanted}")
        return r.read(1)


def commands() -> list[list[str]]:
    """The argument lists of the chain, in order, the assembler last."""
    structures = os.environ.get("STRUCTURES_DIR") or f"{ROOT}/data/raw/route/usa_structures"
    out = [[sys.executable, str(SCRIPTS / f"build_route_{r.name}.py"),
            *(a.replace("{STRUCTURES_DIR}", structures) for a in r.args)]
           for r in BUILDERS]
    return out + [[sys.executable, str(SCRIPTS / "build_route_cube.py")]]


def missing_inputs() -> list[tuple[Path, str]]:
    """The NTAD and NFHL manifests that are absent, each with the command that makes it.
    The folders are the ones the aviation and nfhl builders read."""
    raw = Path(os.environ.get("ROUTE_CACHE") or ROOT / "data/raw/route-cache") / "route-raw"
    manifests = [(Path(os.environ.get(f"{step.upper()}_DIR") or raw / step) / f"{step}_manifest.json", step)
                 for step in ("ntad", "nfhl")]
    return [(p, f"venv/bin/python scripts/fetch_route_inputs.py {step}") for p, step in manifests if not p.exists()]


def run_chain() -> int:
    """Run the chain; the exit code of the first command that fails (128 + n for signal n), else 0.
    With an input missing it starts nothing and returns 1.
    On Ctrl-C the running command cleans up and ends, then the chain stops: 130 if it ended with 0."""
    missing = missing_inputs()
    for path, command in missing:
        print(f"route-cube not started: {path} is missing; run `{command}`", flush=True)
    if missing:
        return 1
    interrupted = []
    if signal.getsignal(signal.SIGINT) is not signal.SIG_IGN:
        # a handler, not SIG_IGN, which the commands would inherit
        signal.signal(signal.SIGINT, lambda *a: interrupted.append(True))
    for command in commands():
        code = subprocess.call(command) or (130 if interrupted else 0)
        if code:
            code = 128 - code if code < 0 else code
            print(f"route-cube stopped: {Path(command[1]).name} exited {code}", flush=True)
            return code
    return 0


def main() -> int:
    args = sys.argv[1:]
    if not args:
        return run_chain()
    if args == ["--print"]:
        for command in commands():
            print(shlex.join(command))
        return 0
    print("usage: route_band.py [--print]", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
