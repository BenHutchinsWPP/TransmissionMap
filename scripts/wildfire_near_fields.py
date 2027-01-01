"""The near fields of wildfire perimeters and incidents: which mapped power line is nearest each fire, and how far.

    status = add_near(features, index, nearest)   # index and nearest: wildfire_near.py, or a stand-in

`features` are records as fetch_wildfire_live.py writes them, changed in place. The fields and their meaning are in
docs/layers/wildfire-live.md § Nearest power line. The wildfire feed is one caller; it imports this module when it
runs, so a feed without it still publishes its fires.

One answer per fire: records are grouped by wildfire_fires.assemble, and an incident of a fire with a perimeter
copies the answer of the perimeter that stands for the fire. Its own point is not measured, also when the perimeter
could not be.

Stdlib only; imports wildfire_fires.py. Distances to lines come from `nearest`, distances to satellite heat are
measured here.
"""
import math
from collections import Counter, defaultdict
from datetime import datetime, timezone

from wildfire_fires import ID_FIELDS, assemble, groupable, record_key

MILE_M = 1609.344
NEAR_M = 30 * MILE_M  # no line farther than this is stated as near
HEAT_M = 2 * MILE_M
M_PER_DEG = 111_195.0
UNKNOWN_KV = -1
KNOWN_CLASSES = ("500", "345", "200", "100")
ROW_FIELDS = 8  # fid, kv, operator, ba, coords, countries, admin1, nerc
FAILED = {"near_result": "failed"}
FIELDS = (
    "near_result", "near_id", "near_kv", "near_mi", "near_owner", "near_ba",
    *(f"near_{name}" for name in KNOWN_CLASSES), "near_unk_mi", "near_inside_mi", "near_inside_kv",
    "heat_outside_utc", "near_countries", "near_admin1", "near_nerc", "near_key", "near_from",
)


def _miles(metres):
    return round(metres / MILE_M, 4)


def _stated(miles):
    """A distance above 0 as the popup and the table print it."""
    return f"{max(0.1, miles):.1f}" if miles < 9.95 else f"{miles:.0f}"


def _when(text):
    """An ISO date and time as a datetime (UTC when it names no zone), or None."""
    try:
        when = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except (AttributeError, ValueError):
        return None
    return when if when.tzinfo else when.replace(tzinfo=timezone.utc)


# ── Satellite heat outside an outline ─────────────────────────────────────────

def _heat_cells(features):
    """Hotspots as (time, lon, lat), by the whole degree they lie in."""
    cells = defaultdict(list)
    for feature in features:
        p = feature["properties"]
        if p.get("_type") != "hotspot":
            continue
        try:
            when = datetime.strptime(f"{p['acq_date']} {p['acq_time'].zfill(4)}", "%Y-%m-%d %H%M")
        except (AttributeError, KeyError, ValueError):
            continue
        x, y = feature["geometry"]["coordinates"][:2]
        cells[math.floor(x), math.floor(y)].append((when.replace(tzinfo=timezone.utc), x, y))
    return cells


def _is_beside(x, y, polygons):
    """True when the point is outside every polygon and within HEAT_M of an edge."""
    kx, reach = math.cos(math.radians(y)), HEAT_M / M_PER_DEG
    beside = False
    for rings in polygons:
        inside = False
        for ring in rings:
            for a, b in zip(ring, ring[1:] + ring[:1]):
                ay, by = a[1] - y, b[1] - y
                if (ay > 0) != (by > 0) and a[0] - x - ay * (b[0] - a[0]) / (by - ay) > 0:
                    inside = not inside
                if beside or min(ay, by) > reach or max(ay, by) < -reach:
                    continue
                ax, dx, dy = (a[0] - x) * kx, (b[0] - a[0]) * kx, by - ay
                length2 = dx * dx + dy * dy
                t = min(1.0, max(0.0, -(ax * dx + ay * dy) / length2)) if length2 else 0.0
                beside = math.hypot(ax + t * dx, ay + t * dy) <= reach
        if inside:
            return False
    return beside


def _heat_outside(geometry, mapped, cells):
    """Time of the newest hotspot beside the outline that is newer than its map, or None."""
    if mapped is None:
        return None
    polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
    xs, ys = zip(*(p[:2] for rings in polygons for p in rings[0]))
    dy = HEAT_M / M_PER_DEG
    dx = dy / max(0.01, math.cos(math.radians(max(map(abs, ys)) + dy)))
    west, south, east, north = min(xs) - dx, min(ys) - dy, max(xs) + dx, max(ys) + dy
    heat = [h for cx in range(math.floor(west), math.floor(east) + 1)
            for cy in range(math.floor(south), math.floor(north) + 1) for h in cells.get((cx, cy), ())
            if h[0] > mapped and west <= h[1] <= east and south <= h[2] <= north]
    for when, x, y in sorted(heat, reverse=True):
        if _is_beside(x, y, polygons):
            return when.strftime("%Y-%m-%dT%H:%M:%SZ")
    return None


# ── One record ────────────────────────────────────────────────────────────────

def _measure(geometry, index, nearest, points):
    """The fields that come from the lines."""
    near = nearest(geometry, index)
    classes = near["classes"]
    out = dict.fromkeys(FIELDS)
    if not any(classes.values()):
        return {**out, "near_result": "outside"}

    # A shorter overlap than the index is accurate to is a touch: a distance of 0, and not inside.
    inside = [(row, metres) for row, metres in near["inside"] if metres > index["error_m"]]
    known_inside = [(row, metres) for row, metres in inside if row[1] != UNKNOWN_KV]
    within = {name: hit for name, hit in classes.items() if hit and hit[0] <= NEAR_M}

    if "unk" in within:
        is_inside = len(inside) > len(known_inside)
        out["near_unk_mi"] = 0 if is_inside else _miles(within["unk"][0]) or 0.1
    known = [within[name] for name in KNOWN_CLASSES if name in within]
    if not known:
        return {**out, "near_result": "none"}

    metres, row, *ends = min(known, key=lambda hit: hit[0])  # of equal distances the higher class
    if known_inside:
        metres, ends = 0, (None, None)
        row = max(known_inside, key=lambda hit: (hit[0][1], hit[1]))[0]
        out["near_inside_mi"] = _miles(sum(m for _, m in known_inside))
        out["near_inside_kv"] = ", ".join(map(str, sorted({r[1] for r, _ in known_inside}, reverse=True)))
    fid, kv, owner, ba, _, countries, admin1, nerc = row
    out.update(
        near_result="line", near_id=fid, near_kv=kv, near_mi=_miles(metres), near_owner=owner, near_ba=ba,
        near_countries=countries, near_admin1=admin1, near_nerc=nerc,
        **{f"near_{name}": _miles(within[name][0]) for name in KNOWN_CLASSES if name in within},
    )
    if points:
        out.update(near_from_pt=ends[0], near_line_pt=ends[1])
    return out


def _answer(feature, index, nearest, points, cells, used):
    """The near fields of a record measured by itself. `used` counts the keys given so far."""
    p, geometry = feature["properties"], feature["geometry"]
    outline = p["_type"] == "perimeter"
    try:
        out = _measure(geometry, index, nearest, points)
        out["near_from"] = "outline" if outline else "point"
        if outline:
            out["heat_outside_utc"] = _heat_outside(geometry, _when(p.get("updated_dt")), cells)
        if out["near_result"] == "line":
            inside = out["near_inside_mi"]
            key = (f"{'p' if outline else 'i'}:{record_key(p, geometry)}"
                   f":{'0' if inside else _stated(out['near_mi'])}:{_stated(inside) if inside else '0'}")
            used[key] += 1
            out["near_key"] = key if used[key] == 1 else f"{key}#{used[key]}"
        return out
    except Exception:
        return FAILED


# ── All records ───────────────────────────────────────────────────────────────

def _perimeters_of_incidents(fires):
    """id() of an incident's properties -> properties of the perimeter that stands for its fire."""
    by_id, out, records, reports = {}, {}, [], []
    for n, feature in enumerate(fires):
        p, record = feature["properties"], groupable(feature)
        if p["_type"] == "incident":
            ids = [p[field] for field in ID_FIELDS if str(p.get(field) or "").strip()]
            if not ids:  # joined by place alone: an id for the grouping tells which fire each one went to
                ids = [f"report {n}"]
                record = {**record, "properties": {**p, ID_FIELDS[0]: ids[0]}}
            reports.append((p, ids))
        records.append(record)
    for fire in assemble(records):
        if fire["perimeter"]:
            by_id.update(dict.fromkeys(fire["ids"], fire["perimeter"]["properties"]))
    for p, ids in reports:
        found = next((by_id[i] for i in ids if i in by_id), None)
        if found is not None:
            out[id(p)] = found
    return out


def add_near(features, index, nearest, points=False):
    """Give every perimeter and incident its near fields, worked out afresh. Returns "ok", or "failed" when there
    are fires and none could be measured. A record that cannot be measured is "failed" by itself.

    With `points` a `line` record also gets `near_from_pt` and `near_line_pt`, the [lon, lat] ends of the shortest
    way from the fire to the line, null with a line inside.

    ValueError for an index whose rows are not the ones build_wildfire_line_index.py writes now."""
    if any(len(row) != ROW_FIELDS for row in index.get("rows", ())):
        raise ValueError("the line index has another row form; run `make wildfire-line-index` again")
    fires = [f for f in features if f["properties"].get("_type") in ("perimeter", "incident")]
    perimeter_of = _perimeters_of_incidents(fires)
    cells = _heat_cells(features)
    used = Counter()
    answers = {id(f["properties"]): _answer(f, index, nearest, points, cells, used)
               for f in fires if id(f["properties"]) not in perimeter_of}
    status = "failed" if answers and all(a is FAILED for a in answers.values()) else "ok"

    for feature in fires:
        p = feature["properties"]
        perimeter = perimeter_of.get(id(p))
        answer = answers[id(p if perimeter is None else perimeter)]
        if perimeter is not None and answer is not FAILED:
            answer = {**answer, "near_from": "perimeter", "near_map_dt": perimeter.get("updated_dt")}
        for name in [n for n in p if n.startswith("near_") or n == "heat_outside_utc"]:
            del p[name]
        p.update(answer)
    return status
