#!/usr/bin/env python3
"""Write the invented sample of every wildfire view to where a dev server reads it (`make wildfire-samples`).

Development only, run by a person: it overwrites real builds of the same names. The times of a live file move by the
real now less the file's own `now`, in whole minutes, so every age stays as written; plain dates such as `lines_date`
stay. Other files are copied as they are. A sample that is not in scripts/fixtures/ is named and skipped.

Stdlib only; imports wildfire_fires.py.

Usage: python3 scripts/wildfire_samples.py [--out DIR]
"""
import argparse
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

from wildfire_fires import write_fixed_gz

FIXTURES = Path(__file__).resolve().parent / "fixtures"
# (fixture, output, live)
SAMPLES = (
    ("wildfire/feed-now.geojson", "wildfire_live.geojson.gz", True),
    ("wildfire_board.geojson", "wildfire_board.geojson.gz", True),
    ("wildfire_ahead.geojson", "wildfire_ahead.geojson.gz", True),
    ("fire_history_sample.geojson", "fire_history_lines.geojson.gz", False),
    ("fire_history_fires.geojson", "fire_history_fires.geojson.gz", False),
)
ISO_TIME = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?Z")


def _moved(text, form, by):
    return (datetime.strptime(text, form) + by).strftime(form)


def shift_times(value, by):
    """`value` with every ISO UTC time in it, and every satellite date and time pair, moved by `by`."""
    if isinstance(value, list):
        return [shift_times(v, by) for v in value]
    if isinstance(value, dict):
        out = {k: shift_times(v, by) for k, v in value.items()}
        if value.get("acq_date") and value.get("acq_time"):
            pair = _moved(f"{value['acq_date']} {value['acq_time']}", "%Y-%m-%d %H%M", by)
            out["acq_date"], out["acq_time"] = pair.split()
        return out
    if isinstance(value, str) and (iso := ISO_TIME.fullmatch(value)):
        return _moved(value, "%Y-%m-%dT%H:%M:%SZ" if iso[1] else "%Y-%m-%dT%H:%MZ", by)
    return value


def write_samples(out, now, fixtures=FIXTURES):
    """Write every sample found in `fixtures` to `out`; return the names written and the names missing."""
    out.mkdir(parents=True, exist_ok=True)
    written, missing = [], []
    for fixture, name, live in SAMPLES:
        source = fixtures / fixture
        if not source.exists():
            missing.append(fixture)
            continue
        data = json.loads(source.read_text(encoding="utf-8"))
        if live:
            age = now - datetime.strptime(data["now"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
            data = shift_times(data, timedelta(minutes=age // timedelta(minutes=1)))
        write_fixed_gz(data, out / name)
        written.append(name)
    return written, missing


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("--out", type=Path, default=Path("data/layers"), help="folder to write to (default: %(default)s)")
    args = ap.parse_args()
    written, missing = write_samples(args.out, datetime.now(timezone.utc))
    for name in written:
        print(f"wrote {args.out / name}")
    for fixture in missing:
        print(f"skipped {fixture}: no such sample yet")


if __name__ == "__main__":
    main()
