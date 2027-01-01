"""Compare the fires listed now with those listed at the last mark, 06:00 or 18:00 Pacific.

For the wildfire board. The mark's list is a snapshot written by wildfire_snapshot.py. Fires are entries of
wildfire_fires.assemble(), made from whole lists: before any distance limit and with the planned burns, so that a fire
that comes near a line, or is retyped from a planned burn, is not taken for a new one.

Every time comes from a file's generated_utc ("2026-07-14T21:20:00Z"), never the clock. Stdlib only, no import from
this folder.
"""
import gzip
import json
import zlib
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

PACIFIC = ZoneInfo("America/Los_Angeles")
MARK_HOURS = (18, 6)
MARK_MIN_AGE = timedelta(hours=2)  # until then the mark before it stays, so a shift start has something to compare
SNAPSHOT_MAX_AGE = timedelta(hours=6)  # before the mark
US_LISTS = ("perimeters_us", "incidents")
STAMP = "%Y-%m-%dT%H:%M:%SZ"


def _time(stamp):
    return datetime.strptime(stamp, STAMP).replace(tzinfo=timezone.utc)


def _us_lists_ok(feed_status):
    return all((feed_status or {}).get(name) == "ok" for name in US_LISTS)


def mark_time(now_utc):
    """The latest 06:00 or 18:00 Pacific that is at least two hours old, as a UTC stamp."""
    latest = _time(now_utc) - MARK_MIN_AGE
    today = latest.astimezone(PACIFIC).date()
    marks = (datetime.combine(today - timedelta(days=back), time(hour), PACIFIC).astimezone(timezone.utc)
             for back in (0, 1) for hour in MARK_HOURS)
    return next(mark for mark in marks if mark <= latest).strftime(STAMP)


def _read(path):
    try:
        content = json.loads(gzip.decompress(path.read_bytes()))
    except (OSError, EOFError, ValueError, zlib.error):
        return None
    return content if isinstance(content, dict) else None


def mark_file(folder, now_utc):
    """The content of the fire snapshot that stands for the mark: the newest one at or before it, at most six hours
    older, in which both US lists were "ok"; else None. `folder` is the one given to wildfire_snapshot.py -o."""
    mark = _time(mark_time(now_utc))
    first, last = (t.strftime(STAMP) for t in (mark - SNAPSHOT_MAX_AGE, mark))
    paths = {path.name.removesuffix(".geojson.gz"): path
             for day in {first[:10], last[:10]}
             for path in Path(folder, "snap", "fires", *day.split("-")).glob("*.geojson.gz")}
    for stamp in sorted(paths, reverse=True):
        if first <= stamp <= last:
            content = _read(paths[stamp])
            if content and _us_lists_ok(content.get("feed_status")):
                return content
    return None


def presence(now_fires, mark_fires, now_status):
    """[(word, fire now or None, fire at the mark or None)]: every fire of now, then every one only the mark had.

      both    an id of the fire is in both lists
      new     none of its ids was listed at the mark
      gone    listed at the mark, and none of its own ids is listed now
      cannot  not to be told: no mark (`mark_fires` None), no agency id of its own (every Canadian outline), or
              missing now while a US list of `now_status`, the feed's feed_status, is not "ok"

    A fire's own ids leave out those of the incidents that only lie in its outline: they can come and go while the
    outline stays, and stay when it goes.

    Fires can merge and part between the lists. A fire that takes in several of the mark's is paired with the one that
    has its key, the id of the record it is measured from, else with the first.
    """
    at_mark = {i: fire for fire in reversed(mark_fires or []) for i in fire["ids"]}
    out = []
    for fire in now_fires:
        ids = fire["ids"]
        then = next((at_mark[i] for i in (fire["key"], *ids) if i in at_mark), None)
        word = "cannot" if mark_fires is None or not fire["own_ids"] else "both" if then else "new"
        out.append((word, fire, then))
    listed = {i for fire in now_fires for i in fire["ids"]}
    for fire in mark_fires or []:
        if listed.isdisjoint(fire["own_ids"]):
            out.append(("gone" if fire["own_ids"] and _us_lists_ok(now_status) else "cannot", None, fire))
    return out
