#!/usr/bin/env python3
"""Shaded territories for the "WECC region" grouping: one polygon per zone.

Each zone is the union of its balancing authorities' polygons in the EIA BA
layer, unmoved; Baja California is Mexico's (CFE) polygon cut at the admin-1
line. Where two polygons overlap the smaller BA keeps the ground, and slivers
between polygons go to the neighbour with the longest shared edge. Work stays
in lon/lat, so an edge along a parallel stays on it.
Run from the repo root: venv/bin/python scripts/build_wecc_zone_shapes.py [OUT.json]"""
import json
import sys

import geopandas as gpd
from shapely import coverage_is_valid, coverage_simplify, get_parts, polygonize, set_precision, union_all
from shapely.geometry import mapping

# EIA's polygon codes: MPCO is NWMT, ELE is EPE. BHBA and SWPW have no polygon.
# GRID's small polygon inside the Northwest is shaded with it.
ZONES = {
    "NW": ["BPAT", "PACW", "PSEI", "SCL", "TPWR", "PGE", "AVA", "CHPD", "DOPD", "GCPD", "AVRN", "GRID"],
    "MT": ["MPCO", "GWA", "WWA"], "WAUW": ["WAUW"], "ID": ["IPCO"], "PACE": ["PACE"], "NV": ["NEVP"],
    "CAL": ["CISO", "BANC", "TIDC"], "LDWP": ["LDWP"], "IID": ["IID"],
    "AZ": ["AZPS", "SRP", "TEPC", "WALC", "DEAA", "HGMA", "GRMA", "GRIF"],
    "PNM": ["PNM"], "EPE": ["ELE"], "ROCK": ["PSCO", "WACM"],
    "BC": ["BCHA"], "AB": ["AESO"], "MX": ["CFE"],
}
SNAP, TOLERANCE, SLIVER = 1e-4, 0.002, 0.0005  # degrees, degrees, square degrees


def main(out_path):
    eia = gpd.read_file("data/build/eia_ba.gpkg").to_crs(4326).set_index("abbrev")
    adm = gpd.read_file("/vsigzip/data/layers/admin1_boundaries.geojson.gz").set_index("code")
    zone_of = {ba: z for z, bas in ZONES.items() for ba in bas}
    ter = eia.loc[list(zone_of), ["geometry"]].assign(zone=lambda d: d.index.map(zone_of))
    ter["geometry"] = ter.make_valid()
    ter.loc["CFE", "geometry"] = ter.geometry["CFE"].intersection(adm.make_valid()["MEXF"])
    ter["geometry"] = set_precision(ter.geometry.values, SNAP)
    ter = ter.assign(area=ter.to_crs(5070).area).sort_values("area").reset_index(drop=True)

    # Cut the ground along every boundary, so neighbours share their edges exactly.
    faces = gpd.GeoSeries(get_parts(polygonize(get_parts(union_all(ter.boundary.values, grid_size=SNAP)))), crs=4326)
    inside = gpd.sjoin(gpd.GeoDataFrame(geometry=faces.representative_point()), ter, predicate="within")
    zone = inside.sort_values("index_right").groupby(level=0).zone.first().reindex(faces.index)
    for i in zone.index[zone.isna()]:
        if faces[i].area > SLIVER:
            continue
        near = [j for j in faces.sindex.query(faces[i], predicate="intersects") if j != i and isinstance(zone[j], str)]
        shared = {j: faces[i].boundary.intersection(faces[j].boundary).length for j in near}
        if shared and max(shared.values()) > 0:
            zone[i] = zone[max(shared, key=shared.get)]

    zones = gpd.GeoDataFrame({"zone": zone}, geometry=faces).dropna(subset="zone").dissolve("zone", method="coverage")
    assert set(zones.index) == set(ZONES), set(ZONES) - set(zones.index)
    assert coverage_is_valid(zones.geometry.values)
    zones["geometry"] = coverage_simplify(zones.geometry.values, TOLERANCE)

    def rounded(c):
        return [rounded(x) for x in c] if isinstance(c[0], (list, tuple)) else [round(v, 4) for v in c]
    features = []
    for z in ZONES:
        m = mapping(zones.geometry[z])
        features.append({"type": "Feature", "properties": {"zone": z},
                         "geometry": {"type": m["type"], "coordinates": rounded(m["coordinates"])}})
    with open(out_path, "w") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f, separators=(",", ":"))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "src/registry/wecc-zones.json")
