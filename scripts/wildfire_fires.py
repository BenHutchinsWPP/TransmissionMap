"""Group the wildfire feed's perimeter and incident records into one entry per fire.

For the wildfire table, the change detector and the distance step. Records are the features written by
fetch_wildfire_live.py; other record types, and records without a geometry, are left out. A caller that must
account for every record passes each through groupable() first.

Join rules:
  1. Records that share an irwin_id or a fire_id are one fire, through any chain of them.
  2. Then a fire with only incidents joins a fire with an outline when its incident's point lies in the outlines of
     exactly one fire, and both are planned burns or both are not. Incidents never join each other this way.
Names and complex ids never join records.

Stdlib only, no import from this folder.
"""
import gzip
import json
import os
from pathlib import Path

ID_FIELDS = ("irwin_id", "fire_id")


def _id(props, field):
    value = props.get(field)
    return value if value is not None and str(value).strip() else None


def _polygons(geometry):
    return geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]


def _moments(ring):
    """(twice the signed area, x moment, y moment), relative to the first vertex."""
    x0, y0 = ring[0][:2]
    area = mx = my = 0.0
    for a, b in zip(ring, ring[1:] + ring[:1]):
        ax, ay, bx, by = a[0] - x0, a[1] - y0, b[0] - x0, b[1] - y0
        cross = ax * by - bx * ay
        area += cross
        mx += (ax + bx) * cross
        my += (ay + by) * cross
    return area, mx, my


def _center(geometry):
    if geometry["type"] == "Point":
        return list(geometry["coordinates"][:2])
    ring, (area, mx, my) = max(((p[0], _moments(p[0])) for p in _polygons(geometry)), key=lambda r: abs(r[1][0]))
    if area:
        return [ring[0][0] + mx / (3 * area), ring[0][1] + my / (3 * area)]
    open_ring = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
    return [sum(p[axis] for p in open_ring) / len(open_ring) for axis in (0, 1)]


def record_key(props, geometry):
    """The id one record gives its fire: irwin_id, else fire_id, else the outline's centre to 2 decimals (about 1 km)."""
    for field in ID_FIELDS:
        if _id(props, field):
            return props[field]
    x, y = (f"{v:.2f}".replace("-0.00", "0.00") for v in _center(geometry))
    return f"ca-{x}-{y}"


def _dump(obj):
    return json.dumps(obj, sort_keys=True)


def _size(props):
    for field in ("gis_acres", "acres"):
        if props.get(field) is not None:
            return props[field]
    return float("-inf")


def _best(features, date_field, size):
    if not features:
        return None
    ranks = [(f["properties"].get(date_field) or "", size(f["properties"])) for f in features]
    top = max(ranks)
    tied = [f for f, rank in zip(features, ranks) if rank == top]
    return tied[0] if len(tied) == 1 else min(tied, key=_dump)


def _incident_acres(props):
    return float("-inf") if props.get("acres") is None else props["acres"]


def _grouped_by_id(records):
    parent = list(range(len(records)))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    seen = {}
    for i, record in enumerate(records):
        for field in ID_FIELDS:
            value = _id(record["properties"], field)
            if value:
                parent[root(i)] = root(seen.setdefault((field, value), i))
    groups = {}
    for i, record in enumerate(records):
        group = groups.setdefault(root(i), {"perimeter": [], "incident": [], "placed": []})
        group[record["properties"]["_type"]].append(record)
    return list(groups.values())


def _box(ring):
    xs, ys = [p[0] for p in ring], [p[1] for p in ring]
    return min(xs), min(ys), max(xs), max(ys)


def _in_ring(x, y, ring):
    inside = False
    for a, b in zip(ring, ring[1:] + ring[:1]):
        if (a[1] > y) != (b[1] > y) and x < a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]):
            inside = not inside
    return inside


def _contains(outlines, x, y):
    return any(
        x0 <= x <= x1 and y0 <= y <= y1 and _in_ring(x, y, rings[0])
        and not any(_in_ring(x, y, hole) for hole in rings[1:])
        for (x0, y0, x1, y1), rings in outlines
    )


def _planned(records):
    return any(r is not None and r["properties"].get("type_cat") == "RX" for r in records)


def _join_by_place(groups):
    mapped = [g for g in groups if g["perimeter"]]
    outlines = [[(_box(rings[0]), rings) for f in g["perimeter"] for rings in _polygons(f["geometry"])]
                for g in mapped]
    # The board leaves planned burns out, so a join across the two kinds would hide the wildfire.
    planned = [_planned(g["perimeter"] + g["incident"]) for g in mapped]
    alone = []
    for group in groups:
        if group["perimeter"]:
            continue
        x, y = _best(group["incident"], "modified_dt", _incident_acres)["geometry"]["coordinates"][:2]
        hits = [i for i, shape in enumerate(outlines) if _contains(shape, x, y)]
        if len(hits) == 1 and planned[hits[0]] == _planned(group["incident"]):
            mapped[hits[0]]["placed"] += group["incident"]
        else:
            alone.append(group)
    return mapped + alone


def _fire(group):
    """The entry of one group of records. `reports` has [time, percent contained, own] for each of them, as the feed
    gives them, in a fixed order: updated_dt of a perimeter, modified_dt of an incident; `own` is False for an incident
    joined by place alone. `sizes` has every size those records give, in acres."""
    perimeter = _best(group["perimeter"], "updated_dt", _size)
    incident = _best(group["incident"] or group["placed"], "modified_dt", _incident_acres)
    measured = perimeter or incident
    records = group["perimeter"] + group["incident"] + group["placed"]
    ids = {field: {_id(r["properties"], field) for r in records} - {None} for field in ID_FIELDS}
    for field in ID_FIELDS:
        if ids[field]:
            chosen = [_id(r["properties"], field) for r in (perimeter, incident) if r]
            key = next((v for v in chosen if v), min(ids[field], key=str))
            break
    else:
        key = record_key(measured["properties"], measured["geometry"])
    reports = [[r["properties"].get("updated_dt" if r["properties"]["_type"] == "perimeter" else "modified_dt"),
                r["properties"].get("pct_contained"), own]
               for own, part in ((True, group["perimeter"] + group["incident"]), (False, group["placed"])) for r in part]
    return {
        "key": key,
        "ids": sorted(ids["irwin_id"] | ids["fire_id"], key=str),
        # Without those of incidents joined by place alone (rule 2).
        "own_ids": sorted({_id(r["properties"], field) for r in group["perimeter"] + group["incident"]
                           for field in ID_FIELDS} - {None}, key=str),
        "perimeter": perimeter,
        "perimeters": len(group["perimeter"]),
        "incident": incident,
        "measured": measured,
        "point": list(incident["geometry"]["coordinates"][:2]) if incident else _center(perimeter["geometry"]),
        "planned_burn": _planned((perimeter, incident)),
        "reports": sorted(reports, key=_dump),
        "sizes": sorted((r["properties"][f] for r in records for f in ("gis_acres", "acres")
                         if r["properties"].get(f) is not None), key=_dump),
    }


def groupable(feature):
    """The record, or one with the same properties and a shape no fire lies in when its own cannot be read, so that
    one bad shape neither stops the grouping nor parts the fire's records."""
    outline = feature["properties"]["_type"] == "perimeter"
    geometry = feature.get("geometry")
    try:
        if geometry["type"] in (("Polygon", "MultiPolygon") if outline else ("Point",)):
            record_key({}, geometry)
            for hole in (h for rings in _polygons(geometry) for h in rings[1:]) if outline else ():
                if hole != []:
                    _moments(hole)
            return feature
    except (TypeError, KeyError, IndexError, ValueError, OverflowError):
        pass
    beyond_the_pole = [0, 91]
    return {**feature, "geometry": {"type": "Polygon", "coordinates": [[beyond_the_pole]]} if outline
            else {"type": "Point", "coordinates": beyond_the_pole}}


def assemble(features):
    """One dict per fire, ordered by its unique `key`."""
    records = [f for f in features
               if f["properties"].get("_type") in ("perimeter", "incident")
               and (f.get("geometry") or {}).get("coordinates")]
    by_key = {}
    for fire in map(_fire, _join_by_place(_grouped_by_id(records))):
        by_key.setdefault(fire["key"], []).append(fire)
    for key, same in by_key.items():
        if len(same) > 1:
            same.sort(key=lambda f: (-_size(f["measured"]["properties"]), _dump(f["measured"]["geometry"]), _dump(f)))
            for n, fire in enumerate(same[1:], 2):
                fire["key"] = f"{key}#{n}"
    return sorted((f for same in by_key.values() for f in same), key=lambda f: f["key"])


def write_fixed_gz(obj, path):
    """Write `obj` as gzipped JSON whose bytes depend on `obj` alone."""
    text = json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    tmp = Path(f"{path}.tmp")
    tmp.write_bytes(gzip.compress(text.encode(), mtime=0))
    os.replace(tmp, path)
