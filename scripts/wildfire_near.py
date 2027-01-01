"""wildfire_near.py — the mapped power lines nearest a fire, and the lines inside its outline.

    index = load_index(path)          # the file build_wildfire_line_index.py writes
    near = nearest(geometry, index)   # GeoJSON Point, MultiPoint, Polygon or MultiPolygon, lon/lat WGS84
    near == {"classes": {"500": hit, "345": hit, "200": hit, "100": hit, "unk": hit},
             "inside": [[row, metres_inside], ...]}

  hit     [metres, row, [lon, lat] on the fire, [lon, lat] on the line] for the nearest line of the
          voltage class, or None when none lies within 200 miles. A line crossing or inside an outline
          is at 0 m and both points are one point of it.
  inside  every row with length inside a polygon, longest first; [] for points.
  row     the index row object itself.

`load_index` returns the file's top-level keys other than `lines`, plus the search structures.
`nearest` raises ValueError for any other geometry type and for a geometry that is empty or has no
area or point left after repair.

Edges of lines and outlines are straight in lon/lat, as GeoJSON draws them; they are cut to MAX_EDGE_DEG
and distances are measured in an azimuthal equidistant plane on a sphere, centred on the fire. A row
whose vertices are all one point is no line. Longitudes are not wrapped at the antimeridian when
candidate lines are picked.

Deps: shapely and numpy, imported inside the functions.
"""
import gzip
import json
import math
import numbers

EARTH_R_M = 6371008.8
MAX_M = 200 * 1609.344
SEARCH_M = (10_000.0, 40_000.0, 130_000.0, MAX_M)  # search radii, widened until a class is found
CLASS_FLOORS = (("500", 500), ("345", 345), ("200", 200), ("100", 100))
UNKNOWN_KV = -1
CLASSES = tuple(name for name, _ in CLASS_FLOORS) + ("unk",)
MIN_INSIDE_M = 0.1  # shorter than this inside an outline is a touch
MAX_EDGE_DEG = 0.1


def kv_class(kv):
    """The class name of a row's kV; None below the lowest class."""
    if kv == UNKNOWN_KV:
        return "unk"
    return next((name for name, floor in CLASS_FLOORS if kv >= floor), None)


def _densify(lonlat, sizes):
    """(the vertex runs of `sizes` with every edge cut to MAX_EDGE_DEG or less, their new sizes)."""
    import numpy as np
    if not len(sizes):
        return lonlat, sizes
    ends = np.cumsum(sizes)
    step = np.zeros_like(lonlat)
    step[:-1] = lonlat[1:] - lonlat[:-1]
    step[ends - 1] = 0.0
    pieces = np.maximum(np.ceil(np.hypot(step[:, 0], step[:, 1]) / MAX_EDGE_DEG), 1).astype(np.intp)
    at = np.repeat(np.arange(len(lonlat)), pieces)
    part = np.arange(len(at)) - np.repeat(np.cumsum(pieces) - pieces, pieces)
    return lonlat[at] + step[at] * (part / pieces[at])[:, None], np.add.reduceat(pieces, ends - sizes)


def load_index(path):
    """The index file as a dict ready for `nearest`."""
    import numpy as np
    from shapely import STRtree, box

    with gzip.open(path, "rt", encoding="utf-8") as f:
        index = json.load(f)
    if not isinstance(index, dict) or not isinstance(index.get("lines"), list):
        raise ValueError(f"not a line index: {path}")
    rows = index.pop("lines")
    sizes = np.array([len(row[4]) for row in rows], dtype=np.intp)
    if (sizes < 2).any():
        raise ValueError(f"a line with under two vertices: {path}")
    lonlat = np.array([p[:2] for row in rows for p in row[4]], dtype=float).reshape(-1, 2)
    lonlat, sizes = _densify(lonlat, sizes)
    start = np.concatenate(([0], np.cumsum(sizes)))
    low = np.minimum.reduceat(lonlat, start[:-1]) if rows else lonlat
    high = np.maximum.reduceat(lonlat, start[:-1]) if rows else lonlat
    lat = np.radians(lonlat[:, 1])
    cls = np.array([kv_class(row[1]) or "" for row in rows], dtype="U3")
    if rows:
        cls[(low == high).all(axis=1)] = ""
    index.update(
        rows=rows,
        start=start,
        lon=np.radians(lonlat[:, 0]),
        sin_lat=np.sin(lat),
        cos_lat=np.cos(lat),
        cls=cls,
        tree=STRtree(box(low[:, 0], low[:, 1], high[:, 0], high[:, 1])),
    )
    return index


class _Plane:
    """Azimuthal equidistant projection on a sphere, centred on (lon, lat) in degrees."""

    def __init__(self, lon, lat):
        self.lon0 = math.radians(lon)
        self.sin0 = math.sin(math.radians(lat))
        self.cos0 = math.cos(math.radians(lat))

    def xy(self, lon, sin_lat, cos_lat):
        """Metres from radians of longitude and the sine and cosine of latitude."""
        import numpy as np
        d = lon - self.lon0
        a = cos_lat * np.sin(d)
        b = self.cos0 * sin_lat - self.sin0 * cos_lat * np.cos(d)
        sin_c = np.hypot(a, b)
        c = np.arctan2(sin_c, self.sin0 * sin_lat + self.cos0 * cos_lat * np.cos(d))
        k = EARTH_R_M * np.divide(c, sin_c, out=np.ones_like(c), where=sin_c > 0)
        return np.column_stack((k * a, k * b))

    def forward(self, lonlat):
        import numpy as np
        lat = np.radians(lonlat[:, 1])
        return self.xy(np.radians(lonlat[:, 0]), np.sin(lat), np.cos(lat))

    def inverse(self, x, y):
        """[lon, lat] in degrees."""
        rho = math.hypot(x, y)
        if not rho:
            return [math.degrees(self.lon0), math.degrees(math.asin(self.sin0))]
        sin_c, cos_c = math.sin(rho / EARTH_R_M), math.cos(rho / EARTH_R_M)
        lat = math.asin(cos_c * self.sin0 + y * sin_c * self.cos0 / rho)
        lon = self.lon0 + math.atan2(x * sin_c, rho * self.cos0 * cos_c - y * self.sin0 * sin_c)
        return [(math.degrees(lon) + 180) % 360 - 180, math.degrees(lat)]


def _all_numbers(value):
    if isinstance(value, (list, tuple)):
        return all(map(_all_numbers, value))
    return isinstance(value, numbers.Real)


def _dense_ring(ring):
    """A polygon ring with its edges cut to MAX_EDGE_DEG."""
    import numpy as np
    if not ring:
        return ring
    lonlat = np.array([p[:2] for p in ring], dtype=float)
    if lonlat.ndim != 2 or lonlat.shape[1] != 2 or not (np.abs(lonlat) <= (360, 90)).all():
        raise ValueError("ring coordinates outside lon/lat")
    return _densify(lonlat, np.array([len(lonlat)]))[0].tolist()


def _fire(geometry):
    """(shape in the plane, plane, lon/lat bounds) of a GeoJSON geometry, polygons repaired."""
    import numpy as np
    import shapely
    from shapely.errors import GEOSException
    from shapely.geometry import shape

    kind = geometry.get("type") if isinstance(geometry, dict) else None
    if kind not in ("Point", "MultiPoint", "Polygon", "MultiPolygon"):
        raise ValueError(f"unsupported geometry type: {kind}")
    try:
        coordinates = geometry["coordinates"]
        if not _all_numbers(coordinates):
            raise ValueError("coordinates that are not numbers")
        if kind == "Polygon":
            coordinates = [_dense_ring(ring) for ring in coordinates]
        elif kind == "MultiPolygon":
            coordinates = [[_dense_ring(ring) for ring in part] for part in coordinates]
        lonlat = shape({"type": kind, "coordinates": coordinates})
        if lonlat.is_empty or not np.isfinite(shapely.get_coordinates(lonlat)).all():
            raise ValueError("empty or non-finite geometry")
        west, south, east, north = lonlat.bounds
        plane = _Plane((west + east) / 2, (south + north) / 2)
        fire = shapely.transform(lonlat, plane.forward)
        if "Polygon" in kind and not fire.is_valid:
            parts = shapely.get_parts(shapely.get_parts(shapely.make_valid(fire, method="structure")))
            fire = shapely.multipolygons(parts[shapely.get_type_id(parts) == shapely.GeometryType.POLYGON])
    except (TypeError, KeyError, IndexError, GEOSException) as error:
        raise ValueError(f"bad geometry: {error}") from error
    if fire.is_empty:
        raise ValueError("geometry with no area")
    return fire, plane, (west, south, east, north)


def _rows_near(index, bounds, metres):
    """Row numbers whose box meets a box holding everything within `metres` of `bounds`."""
    from shapely import box
    west, south, east, north = bounds
    angle = metres * 1.02 / 6_335_000.0  # the smallest radius of curvature of the Earth
    dlat = math.degrees(angle)
    cos_lat = math.cos(math.radians(min(90.0, max(abs(south), abs(north)))))
    dlon = math.degrees(math.asin(math.sin(angle) / cos_lat)) if math.sin(angle) < cos_lat else 360.0
    return index["tree"].query(box(west - dlon, south - dlat, east + dlon, north + dlat))


def _vertices(index, rows, plane):
    """(vertices of `rows` in the plane, the position in `rows` each belongs to)."""
    import numpy as np
    start = index["start"]
    sizes = start[rows + 1] - start[rows]
    owner = np.repeat(np.arange(len(rows)), sizes)
    at = np.arange(sizes.sum()) + np.repeat(start[rows] - (np.cumsum(sizes) - sizes), sizes)
    return plane.xy(index["lon"][at], index["sin_lat"][at], index["cos_lat"][at]), owner


def _segments(xy, owner):
    """(two-point lines between consecutive vertices of one owner, their owners)."""
    import numpy as np
    from shapely import linestrings
    first = np.flatnonzero(owner[:-1] == owner[1:])
    return linestrings(np.stack((xy[first], xy[first + 1]), axis=1)), owner[first]


def _outline(fire):
    """What distances are measured from: a polygon's boundary segments, else the points."""
    import numpy as np
    import shapely
    if "Polygon" not in fire.geom_type:
        return shapely.get_parts(fire)
    rings = shapely.get_rings(shapely.get_parts(fire))
    xy, owner = shapely.get_coordinates(rings, return_index=True)
    return _segments(xy, np.asarray(owner))[0]


def _inside(index, fire, plane, bounds):
    """([row number, metres inside, a point of the line inside] for every row meeting the polygon)."""
    import numpy as np
    import shapely
    rows = _rows_near(index, bounds, 100.0)
    if not len(rows):
        return []
    xy, owner = _vertices(index, rows, plane)
    lines = shapely.linestrings(xy, indices=owner)
    shapely.prepare(fire)
    meets = shapely.intersects(fire, lines)
    out = []
    for row, piece in zip(rows[meets], shapely.intersection(lines[meets], fire)):
        parts = shapely.get_parts(piece)
        if not len(parts):
            continue
        longest = parts[np.argmax(shapely.length(parts))]
        point = shapely.line_interpolate_point(longest, 0.5, normalized=True) if longest.length else longest
        length = float(piece.length)
        out.append((int(row), length if length >= MIN_INSIDE_M else 0.0, point))
    return sorted(out, key=lambda hit: (-hit[1], hit[0]))


def nearest(geometry, index):
    """The nearest line of each class and the lines inside the outline; see the module header."""
    import numpy as np
    import shapely
    from shapely import STRtree

    fire, plane, bounds = _fire(geometry)
    rows, cls = index["rows"], index["cls"]
    classes = dict.fromkeys(CLASSES)
    inside = []
    if "Polygon" in fire.geom_type:
        for row, length, point in _inside(index, fire, plane, bounds):
            if length:
                inside.append([rows[row], length])
            name = str(cls[row])
            if name and classes[name] is None:
                on = plane.inverse(point.x, point.y)
                classes[name] = [0.0, rows[row], on, list(on)]

    outline = None
    open_classes = [name for name in CLASSES if classes[name] is None]
    for radius in SEARCH_M:
        if not open_classes:
            break
        found = _rows_near(index, bounds, radius)
        found = np.sort(found[np.isin(cls[found], open_classes)])
        if not len(found):
            continue
        segments, owner = _segments(*_vertices(index, found, plane))
        names = cls[found][owner]
        if outline is None:
            outline = _outline(fire)
        for name in list(open_classes):
            mine = np.flatnonzero(names == name)
            if not len(mine):
                continue
            (source, target), metres = STRtree(segments[mine]).query_nearest(
                outline, max_distance=radius, return_distance=True, all_matches=False)
            if not len(metres):
                continue
            best = int(np.argmin(metres))
            segment = mine[target[best]]
            ends = shapely.get_coordinates(shapely.shortest_line(outline[source[best]], segments[segment]))
            classes[name] = [float(metres[best]), rows[found[owner[segment]]],
                             plane.inverse(*ends[0]), plane.inverse(*ends[1])]
            open_classes.remove(name)
    return {"classes": classes, "inside": inside}
