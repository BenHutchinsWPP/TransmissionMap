#!/usr/bin/env python3
"""Build the wildfire board from the live wildfire feed file: one point and table row per fire near a power line.

The feed's perimeters and incidents are grouped into fires by wildfire_fires.py. Each fire's distance to a line is
read from the near fields of its measured record, the perimeter when there is one, else the incident.

With --index, satellite heat with no fire report is counted by wildfire_heat.py, from the distances wildfire_near.py
measures. With --snapshots as well, each fire is compared with the list at the last mark (wildfire_change.py). A
snapshot holds no distances: those of its fires are measured here with the same index, and only this board gets them.
Field table, method and limits: docs/layers/wildfire-board.md.

The output depends on the feed, the index and the snapshots. Only counts and the time of the earlier list are
printed, and the reason when the count or the comparison fails; neither failure touches the other or the rows.
Imports wildfire_fires.py and wildfire_near_fields.py; stdlib only without --index, which also imports
wildfire_heat.py, wildfire_change.py and wildfire_near.py (shapely, numpy).

Usage: python3 scripts/build_wildfire_board.py --feed wildfire_live.geojson(.gz) -o wildfire_board.geojson.gz
       [--index wildfire_lines_<YYYYMMDD>.json.gz [--snapshots DIR]]
"""
import argparse
import functools
import gzip
import json
import math
import re
import sys
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

from wildfire_fires import ID_FIELDS, _center, assemble, groupable, record_key, write_fixed_gz
from wildfire_near_fields import MILE_M, add_near

# The statuses that head the table, in order; all others follow together.
STATUS_ORDER = ("Line now inside", "Nearer", "New on the list", "No longer listed", "Farther")
MAX_MI = 30
MOVED_M = 250  # a smaller change of distance is no change
QUIET_DAYS = 14
# A fire missing from one of these would make its heat look unreported.
HEAT_SOURCES = ("perimeters_us", "perimeters_ca", "incidents")


def _first(records, field):
    """The first non-null value of `field` in `records`."""
    return next((r[field] for r in records if r.get(field) is not None), None)


def _text(records, field):
    """The first non-blank text of `field`, whitespace collapsed, or ""."""
    return next((t for t in (" ".join(str(r.get(field) or "").split()) for r in records) if t), "")


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _shown_miles(mi):
    """The miles as `fmtNearDistanceMi` of src/units.ts prints them: at least 0.1, whole from 9.95."""
    value = max(0.1, mi)
    if value < 9.95:
        return float(Decimal(value).quantize(Decimal("0.1"), ROUND_HALF_UP))
    return int(Decimal(value).quantize(Decimal(1), ROUND_HALF_UP))


def _utc(value):
    """An ISO date and time as "YYYY-MM-DDTHH:MM:SSZ" (UTC when it names no zone), or None."""
    if not isinstance(value, str) or "T" not in value:
        return None
    try:
        when = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if when.tzinfo is None:
            when = when.replace(tzinfo=timezone.utc)
        return when.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except (ValueError, OverflowError):
        return None


def _contained(shown, reports, level=100):
    """True when the row shows `level` % or more, one of the fire's own records says so, not only an incident that
    lies in its outline, and every lower figure of any of its records is older than that one. An undated lower figure
    is not."""
    figures = [(_utc(time) or "", pct, own) for time, pct, own in reports if _number(pct)]
    since = max((time for time, pct, own in figures if own and pct >= level), default=None)
    return (_number(shown) and shown >= level and since is not None
            and all(pct >= level or time and time < since for time, pct, _ in figures))


def _stale(time, made):
    """True when `time` is over QUIET_DAYS before `made`, both as _utc returns them; False without both."""
    if not time or not made:
        return False
    return datetime.fromisoformat(made[:-1]) - datetime.fromisoformat(time[:-1]) > timedelta(days=QUIET_DAYS)


def _quiet(status, shown, reports, generated, p):
    """True for a fire listed after the others: its status is not in STATUS_ORDER, and it is contained, or the newest
    readable time of its records is over QUIET_DAYS before the feed's, or it is 90 % contained and its newest
    perimeter is that old, without newer satellite heat outside it. Without both times an age says nothing. `shown`
    is the containment of the row, `p` the properties of the newest perimeter, empty when there is none."""
    if status in STATUS_ORDER:
        return False
    if _contained(shown, reports):
        return True
    made = _utc(generated)
    if _contained(shown, reports, 90) and _stale(_utc(p.get("updated_dt")), made) and not p.get("heat_outside_utc"):
        return True
    return _stale(max(filter(None, (_utc(r[0]) for r in reports)), default=None), made)


def _small(status, fire):
    """True for a fire under 10 acres by the largest size its records give, whose status is not in STATUS_ORDER, with
    no sign of more: a second perimeter, newer satellite heat outside the outline, or a line of any voltage within
    0.1 mi, which a fire known by one point can have reached. Heat outside an outline without a readable time was never
    looked for, so that fire is not small."""
    m = fire["measured"]["properties"]
    size = max(filter(_number, fire["sizes"]), default=0)
    unknown_kv_mi = m.get("near_unk_mi")
    return (status not in STATUS_ORDER and 0 < round(size, 1) < 10
            and fire["perimeters"] < 2 and not m.get("heat_outside_utc")
            and (m["_type"] == "incident" or _data_utc(m) is not None)
            and m["near_mi"] > 0.1 and (unknown_kv_mi is None or unknown_kv_mi > 0.1))


def _records(features):
    """The perimeters and incidents. One whose shape cannot be read has no place on the map, so its distance counts
    as not worked out."""
    for feature in features:
        if feature["properties"].get("_type") not in ("perimeter", "incident"):
            continue
        record = groupable(feature)
        if record is not feature:
            record["properties"] = {**feature["properties"], "near_result": "failed"}
        yield record


def _left_out(fire):
    """The count a fire without a row belongs to, or None for a fire with a row."""
    if fire["planned_burn"]:
        return "planned_burns"
    m = fire["measured"]["properties"]
    result = m.get("near_result")
    if result in ("none", "outside"):
        return "beyond_30mi"
    if result == "line" and _number(m.get("near_mi")) and _number(m.get("near_kv")):
        return None if m["near_mi"] <= MAX_MI else "beyond_30mi"
    return "not_worked_out"


def _inside(m):
    """True when a line of known voltage is inside the measured outline; a touch is not."""
    return m["near_mi"] == 0 and bool(str(m.get("near_inside_kv") or "").strip())


def _printed_mi(m):
    return 0 if _inside(m) else _shown_miles(m["near_mi"])


def _data_utc(m):
    return _utc(m.get("updated_dt" if m["_type"] == "perimeter" else "modified_dt"))


def _comparable(fire, feed_status):
    """True when the fire's distance is worked out and the list it is measured from is "ok" in `feed_status`."""
    m = fire["measured"]["properties"]
    source = ("incidents" if m["_type"] == "incident"
              else "perimeters_ca" if m.get("country") == "CA" else "perimeters_us")
    return (m.get("near_result") == "line" and _number(m.get("near_mi"))
            and (feed_status or {}).get(source) == "ok")


def _us_replies(content):
    """The `replies` entries of the US lists of a feed or snapshot."""
    return [(content.get("replies") or {}).get(source) or {} for source in ("perimeters_us", "incidents")]


def _us_rows_missing(content):
    """True when a US list of a feed or snapshot has fewer rows than the service counted. A list a few rows short is
    still "ok", but a fire absent from it may be listed."""
    return any(_number(r.get("count")) and (r.get("rows") or 0) < r["count"] for r in _us_replies(content))


def _listed_without_place(fire, content):
    """True when a US list of a feed or snapshot named the fire in a row without a geometry, which gives no record."""
    return any(not set(fire["ids"]).isdisjoint(r.get("without_geometry") or ()) for r in _us_replies(content))


def _same_record(now, old):
    """True when both distances were measured from the same source record: a fire's ids also hold those of the
    incidents that lie in its outline, and such an incident can have been, or become, a fire of its own."""
    if now["_type"] != old["_type"]:
        return False
    field = next((f for f in ID_FIELDS if now.get(f) and old.get(f)), None)
    return field is not None and now[field] == old[field]


def _status(word, fire, then, feed, mark):
    """The status of one entry of wildfire_change.presence(): the first rule that matches, in the order of
    docs/layers/wildfire-board.md § Change since the mark. `feed` and `mark` are the contents compared."""
    if (word == "cannot" or not _comparable(fire or then, feed.get("feed_status"))
            or then and not _comparable(then, mark["feed_status"])):
        return "Cannot compare"
    if word == "new":
        unsure = _us_rows_missing(mark) or _listed_without_place(fire, mark)
        return "Cannot compare" if unsure else "New on the list"
    if word == "gone":
        unsure = _us_rows_missing(feed) or _listed_without_place(then, feed)
        return "Cannot compare" if unsure else "No longer listed"
    now, old = fire["measured"]["properties"], then["measured"]["properties"]
    # Of several perimeters the newest is measured, which can be another part of the fire than at the mark.
    if not _same_record(now, old) or max(fire["perimeters"], then["perimeters"]) > 1:
        return "Cannot compare"
    now_utc, old_utc = _data_utc(now), _data_utc(old)
    if not now_utc or not old_utc or now_utc <= old_utc:
        return "No newer data"
    if _inside(now) and not _inside(old):
        return "Line now inside"
    moved_m = (now["near_mi"] - old["near_mi"]) * MILE_M
    if abs(moved_m) > MOVED_M and _printed_mi(now) != _printed_mi(old):
        return "Nearer" if moved_m < 0 else "Farther"
    return "No change"


def _gone(then, listed):
    """The fire at the mark for its "No longer listed" row, without the facts of an incident that only lay in its
    outline and is still in `listed`, the ids of now: that one is a fire of its own."""
    if listed.isdisjoint(then["ids"]):
        return then
    m = then["measured"]
    return {**then, "key": record_key(m["properties"], m["geometry"]), "incident": None, "point": _center(m["geometry"])}


def _row(fire, generated, status="Cannot compare", then=None, new=False):
    """The row of a fire in a feed of the time `generated`. `then` is the fire at the mark; for "No longer listed"
    it is `fire` itself. `new`: the list at the mark lacks the fire, also when its status is "Cannot compare"."""
    m = fire["measured"]["properties"]
    old = then["measured"]["properties"] if then and status != "Cannot compare" else None
    p = (fire["perimeter"] or {}).get("properties", {})
    i = (fire["incident"] or {}).get("properties", {})

    mi = m["near_mi"]
    band = ("Line inside the perimeter" if _inside(m) else "Within 2 mi" if mi <= 2
            else "2 to 6 mi" if mi <= 6 else "6 to 30 mi")

    state = _text((p, i), "state")
    canada = m.get("country") == "CA" or state.startswith("CA-")
    us = re.fullmatch(r"US-([A-Z]{2})", state)
    code = us[1] if us and not canada else None
    name = _text((p, i), "name")
    if name and name.split()[-1].lower() != "fire":
        name += " Fire"
    place = "Canada" if canada else code
    label = (name or "Unnamed fire") + (f", {place}" if place else "")

    areas = ", ".join(c for c in (m.get("near_ba") or "").split("|") if c and c != "none")
    owner = "–" if canada else (_text((m,), "near_owner") or "owner not recorded") + (f" / {areas}" if areas else "")

    measured_from = ("Reported point" if not p
                     else "Estimated outline" if m.get("country") == "CA" else "Perimeter")
    acres = p["gis_acres"] if p.get("gis_acres") is not None else _first((p, i), "acres")
    contained = _first((p, i), "pct_contained")

    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [round(v, 5) for v in fire["point"]]},
        "properties": {
            "fire_id": fire["key"],
            "status": status,
            "band": band,
            "measured_from": measured_from,
            "nearest_mi": _printed_mi(m),
            "nearest_kv": m["near_kv"],
            "acres": None if acres is None else round(acres, 1),
            "contained_pct": contained,
            "quiet": _quiet(status, contained, fire["reports"], generated, p),
            "small": not new and _small(status, fire),
            "order": None,
            "fire": label,
            "owner": owner,
            "earlier_mi": _printed_mi(old) if old else None,
            "earlier_utc": _data_utc(old) if old else None,
            "state": code,
            "data_utc": _data_utc(m),
            "near_key": None if status == "No longer listed" else m.get("near_key"),
            "countries": m.get("near_countries"),
            "admin1": m.get("near_admin1"),
            "ba": m.get("near_ba"),
            "nerc": m.get("near_nerc"),
        },
    }


def _sort_key(fire, feature):
    row = feature["properties"]
    rank = STATUS_ORDER.index(row["status"]) if row["status"] in STATUS_ORDER else len(STATUS_ORDER)
    return row["quiet"], rank, fire["measured"]["properties"]["near_mi"], row["fire"], row["fire_id"]


def _load_lines(path):
    """(the line index, wildfire_near.nearest)."""
    # Imported here: shapely or the index may be missing where the rows can still be written.
    from wildfire_near import load_index, nearest
    return load_index(path), nearest


def count_heat(feed, lines):
    """The places of satellite heat with no fire report, or None when they are not counted. `lines` gives what
    _load_lines returns, or is None without an index."""
    if not lines:
        return None
    try:
        status = feed.get("feed_status") or {}
        if any(status.get(source) != "ok" for source in HEAT_SOURCES) or _us_rows_missing(feed):
            return None
        from wildfire_heat import heat_places
        fires = [f for f in feed["features"] if f["properties"].get("_type") in ("perimeter", "incident")]
        return heat_places(feed["features"], fires, *lines())
    except Exception as e:
        print(f"  WARNING: satellite heat not counted ({type(e).__name__}: {e})", file=sys.stderr)
        return None


def earlier_list(feed, snapshots, lines):
    """The snapshot that stands for the mark, its fires measured with the feed's own line data, or None when there
    is none. Raises when the two lists cannot be compared."""
    from wildfire_change import mark_file
    if not lines:
        raise ValueError("--snapshots needs --index")
    mark = mark_file(snapshots, feed["generated_utc"])
    if mark is None:
        return None
    index, nearest = lines()
    dates = feed.get("lines_date"), index.get("osm_date")
    if not dates[0] or dates[0] != dates[1]:
        raise ValueError(f"line data of {dates[0]} in the feed, of {dates[1]} in the index")
    if add_near(mark["features"], index, nearest) != "ok":
        raise ValueError("no fire of the earlier list could be measured")
    return mark


def compared_board(feed, heat, snapshots, lines):
    """The board with each fire compared with the list at the mark, or without a comparison when that fails."""
    if snapshots:
        try:
            return board(feed, heat, earlier_list(feed, snapshots, lines))
        except Exception as e:
            print(f"  WARNING: not compared with an earlier list ({type(e).__name__}: {e})", file=sys.stderr)
    return board(feed, heat)


def board(feed, heat=None, mark=None):
    """The board of one feed file's content, with `heat` as its count of satellite heat, compared with `mark`, the
    result of earlier_list()."""
    if not feed["generated_utc"] or not isinstance(feed["features"], list):
        raise ValueError("unusable feed: generated_utc or features")
    counts = {"beyond_30mi": 0, "planned_burns": 0, "not_worked_out": 0}
    fires = assemble(_records(feed["features"]))
    if mark is None:
        entries = [("cannot", fire, None) for fire in fires]
    else:
        from wildfire_change import presence
        entries = presence(fires, assemble(_records(mark["features"])), feed.get("feed_status"))
    listed = {i for fire in fires for i in fire["ids"]}
    rows = []
    for word, fire, then in entries:
        count = _left_out(fire or then)
        status = _status(word, fire, then, feed, mark)
        if count:
            counts[count] += fire is not None
        elif fire or status == "No longer listed":
            shown = fire or _gone(then, listed)
            feature = _row(shown, feed["generated_utc"], status, then, mark is not None and then is None)
            rows.append((_sort_key(shown, feature), feature))
    features = [feature for _, feature in sorted(rows, key=lambda r: r[0])]
    for n, feature in enumerate(features, 1):
        feature["properties"]["order"] = n
    return {
        "type": "FeatureCollection",
        "features": features,
        **({"sample": True} if feed.get("sample") else {}),
        "generated_utc": feed["generated_utc"],
        **{key: feed.get(key) for key in ("feed_status", "feed_last_ok", "lines_date")},
        "board": {"mark_utc": mark and mark["generated_utc"], **counts, "heat_places": heat},
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--feed", required=True, help="wildfire_live.geojson(.gz)")
    ap.add_argument("-o", "--out", required=True, help="the board file, written gzipped")
    ap.add_argument("--index",
                    help="the line index of `make wildfire-line-index`; without it satellite heat is not counted")
    ap.add_argument("--snapshots", help="the folder given to wildfire_snapshot.py -o, to compare with the list at "
                    "the last 06:00 or 18:00 Pacific; needs --index")
    args = ap.parse_args()
    raw = Path(args.feed).read_bytes()
    feed = json.loads(gzip.decompress(raw) if args.feed.endswith(".gz") else raw)
    lines = functools.cache(lambda: _load_lines(args.index)) if args.index else None
    content = compared_board(feed, count_heat(feed, lines), args.snapshots, lines)
    write_fixed_gz(content, args.out)
    b = content["board"]
    heat = ("satellite heat not counted" if b["heat_places"] is None
            else f"{b['heat_places']} places of satellite heat, no fire report")
    print(f"wildfire board: {len(content['features'])} rows, {b['beyond_30mi']} beyond {MAX_MI} mi, "
          f"{b['planned_burns']} planned burns, {b['not_worked_out']} not worked out, {heat}, "
          f"{'compared with the list of ' + b['mark_utc'] if b['mark_utc'] else 'no earlier list'}", file=sys.stderr)


if __name__ == "__main__":
    main()
