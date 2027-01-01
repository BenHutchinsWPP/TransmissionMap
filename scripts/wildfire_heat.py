"""Count the places where satellites saw heat beside a mapped power line and no listed fire explains it.

    n = heat_places(hotspots, fires, index, nearest)   # index and nearest: wildfire_near.py, or a stand-in

`hotspots` are features of the live wildfire feed (others are passed over), `fires` its perimeter and incident
records, planned burns included. Detections in North America of the last 24 hours that lie within 1 mi of each other,
through any chain, are one place. A place with a detection inside a fire's outline, or within 2 mi of an outline or
reported point, belongs to that fire. Of the rest, a place counts when a line of recorded voltage is within 2 mi and
that line is in the US or Canada: the feed lists no fires of Mexico.
A shape that cannot be read raises. Method and limits: docs/layers/wildfire-board.md.

Stdlib only; imports wildfire_snapshot.py, wildfire_near_fields.py and wildfire_fires.py. For
build_wildfire_board.py.
"""
import math
from collections import defaultdict

from wildfire_fires import _box, _contains, _polygons
from wildfire_near_fields import HEAT_M, KNOWN_CLASSES, M_PER_DEG, MILE_M, _is_beside
from wildfire_snapshot import _in_north_america

MAX_AGE_H = 24
LISTED_COUNTRIES = {"USA", "CAN"}  # those whose fires the feed lists


def _point(position):
    """(lon, lat) of a GeoJSON position."""
    x, y = position[:2]
    if not (math.isfinite(x) and math.isfinite(y) and abs(x) <= 360 and abs(y) <= 90):
        raise ValueError("coordinates outside lon/lat")
    return x, y


def _detections(features):
    """(lon, lat) of each recent hotspot in North America."""
    found = []
    for feature in features:
        p = feature["properties"]
        age = p.get("age_hours")
        if p.get("_type") != "hotspot" or not isinstance(age, (int, float)) or not age <= MAX_AGE_H:
            continue
        geometry = feature["geometry"]
        if geometry["type"] != "Point":
            raise ValueError("a hotspot that is no point")
        x, y = _point(geometry["coordinates"])
        if _in_north_america(x, y):
            found.append((x, y))
    return found


def _places(points):
    """The points in groups, each within 1 mi of another of its group."""
    if not points:
        return []
    height = MILE_M / M_PER_DEG
    width = height / max(1e-9, math.cos(math.radians(max(abs(y) for _, y in points))))
    parent = list(range(len(points)))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    cells = defaultdict(list)
    for i, (x, y) in enumerate(points):
        cx, cy = math.floor(x / width), math.floor(y / height)
        for nx in (cx - 1, cx, cx + 1):
            for ny in (cy - 1, cy, cy + 1):
                for j in cells.get((nx, ny), ()):
                    u, v = points[j]
                    east = (x - u) * math.cos(math.radians((y + v) / 2))
                    if math.hypot(east, y - v) * M_PER_DEG <= MILE_M:
                        parent[root(i)] = root(j)
        cells[cx, cy].append(i)
    groups = defaultdict(list)
    for i, point in enumerate(points):
        groups[root(i)].append(point)
    return list(groups.values())


def _outlines(feature):
    """The polygons of a fire record as rings of (lon, lat); a reported point is a ring of one vertex."""
    geometry = feature["geometry"]
    if feature["properties"]["_type"] == "incident":
        if geometry["type"] != "Point":
            raise ValueError("an incident that is no point")
        return [[[_point(geometry["coordinates"])]]]
    if geometry["type"] not in ("Polygon", "MultiPolygon"):
        raise ValueError("a perimeter that is no polygon")
    polygons = [[[_point(p) for p in ring] for ring in rings] for rings in _polygons(geometry)]
    if not polygons or not all(rings and rings[0] for rings in polygons):
        raise ValueError("an empty outline")
    return polygons


def _fire_cells(fires):
    """(widened box, box, rings) of every polygon, by each whole degree the widened box meets."""
    cells = defaultdict(list)
    dy = HEAT_M / M_PER_DEG
    for feature in fires:
        for rings in _outlines(feature):
            box = west, south, east, north = _box(rings[0])
            dx = dy / max(0.01, math.cos(math.radians(max(abs(south), abs(north)) + dy)))
            wide = west - dx, south - dy, east + dx, north + dy
            for cx in range(math.floor(wide[0]), math.floor(wide[2]) + 1):
                for cy in range(math.floor(wide[1]), math.floor(wide[3]) + 1):
                    cells[cx, cy].append((wide, box, rings))
    return cells


def _of_a_fire(x, y, cells):
    return any(
        west <= x <= east and south <= y <= north
        and (_contains([(box, rings)], x, y) or _is_beside(x, y, [rings]))
        for (west, south, east, north), box, rings in cells.get((math.floor(x), math.floor(y)), ())
    )


def _counts(hit):
    """True for a hit of `nearest` within 2 mi whose line is in a country with a fire list."""
    return bool(hit) and hit[0] <= HEAT_M and not LISTED_COUNTRIES.isdisjoint(hit[1][5].split("|"))


def heat_places(hotspots, fires, index, nearest):
    """The number of places of satellite heat with no fire report and a mapped line within 2 mi."""
    cells = _fire_cells(fires)
    count = 0
    for place in _places(_detections(hotspots)):
        if any(_of_a_fire(x, y, cells) for x, y in place):
            continue
        classes = nearest({"type": "MultiPoint", "coordinates": [list(p) for p in place]}, index)["classes"]
        if any(_counts(classes[name]) for name in KNOWN_CLASSES):
            count += 1
    return count
