"""A fake ArcGIS layer for scripts/test_arcgis_paging.py (stdlib only, no network).

`FakeArcGIS` stands in for `urllib.request.urlopen`: it answers layer metadata, `returnCountOnly`, offset
queries and id-range queries for one layer at `URL`. A request it does not understand raises
AssertionError and is kept in `bad`, since the code under test may catch the exception.
"""
import io
import json
import re
import urllib.parse

URL = "http://fake/Layer/0"
QUERY_KEYS = {"where", "outFields", "outSR", "f", "orderByFields", "resultOffset", "resultRecordCount",
              "returnGeometry"}


class FakeArcGIS:
    """Layer of `rows` features with ids 1..rows and NAME r1..; `limit` is the most rows it gives per page.

    Rows come in the order of `orderByFields`; with none named, in reverse id order. `outFields` picks the
    fields answered.

    advertised: the maxRecordCount in its metadata (default `limit`).
    extra: more fields, name -> function of the id.

    flag: where "exceededTransferLimit" sits when more rows remain: "top", "properties" or "absent".
    id_at: where f=geojson puts the id: "property" (named `oid`), "top" (the feature's `id`) or "none".
    Faults: error_page=n answers page request n and later with an error body; empty_page=n answers page
    request n with no features; count replaces the true total; repeat=n gives row n the id of row n-1.
    """

    def __init__(self, rows, limit, *, where="1=1", flag="top", paginates=True, oid="OBJECTID",
                 id_at="property", error_page=None, empty_page=None, count=None, repeat=None, advertised=None,
                 extra=None):
        self.values = {oid: lambda i: i, "NAME": lambda i: f"r{i}", **(extra or {})}
        self.ids = [i - 1 if i == repeat else i for i in range(1, rows + 1)]
        self.limit, self.where, self.flag, self.paginates = limit, where, flag, paginates
        self.advertised = limit if advertised is None else advertised
        self.oid, self.id_at = oid, id_at
        self.error_page, self.empty_page, self.count = error_page, empty_page, count
        self.pages = 0
        self.bad = []

    def __call__(self, req, data=None, timeout=None):
        url = req if isinstance(req, str) else req.full_url
        base, _, query = url.partition("?")
        q = dict(urllib.parse.parse_qsl(query, keep_blank_values=True))
        if data is None and base == URL and q == {"f": "json"}:
            body = self._metadata()
        elif data is None and base == URL + "/query" and "returnCountOnly" in q:
            body = self._count(url, q)
        elif data is None and base == URL + "/query":
            body = self._page(url, q)
        else:
            self._refuse(url)
        return io.BytesIO(json.dumps(body).encode())

    def _refuse(self, url):
        self.bad.append(url)
        raise AssertionError(f"request not understood: {url}")

    def _metadata(self):
        return {"maxRecordCount": self.advertised,
                "fields": [{"name": n, "type": "esriFieldTypeOID" if n == self.oid else "esriFieldTypeString"}
                           for n in self.values],
                "advancedQueryCapabilities": {"supportsPagination": self.paginates},
                "editingInfo": {"dataLastEditDate": 1}}

    def _count(self, url, q):
        if q != {"where": self.where, "returnCountOnly": "true", "f": "json"}:
            self._refuse(url)
        return {"count": len(self.ids) if self.count is None else self.count}

    def _field(self, name):
        """The layer's field of that name (the id field in any case), else None."""
        if name.lower() == self.oid.lower():
            return self.oid
        return name if name in self.values else None

    def _page(self, url, q):
        fields = q.get("outFields", "")
        fields = list(self.values) if fields == "*" else [self._field(n) for n in fields.split(",")]
        order = self._field(q["orderByFields"]) if "orderByFields" in q else None
        # outSR says nothing about rows without geometry.
        sr = q.get("outSR", "4326" if q.get("returnGeometry") == "false" else None)
        if (set(q) - QUERY_KEYS or q.get("f") not in ("json", "geojson") or None in fields
                or sr != "4326" or ("orderByFields" in q and order is None)
                or "resultRecordCount" not in q or ("resultOffset" in q and not self.paginates)):
            self._refuse(url)
        ids = sorted(self.ids, key=self.values[order]) if order else self.ids[::-1]
        if q.get("where") != self.where:
            m = re.fullmatch(r"(?:\((.*)\) AND )?(\w+)>(-?\d+)", q.get("where", ""))
            if not m or (m[1] or "1=1") != self.where or m[2].lower() != self.oid.lower():
                self._refuse(url)
            ids = [i for i in ids if i > int(m[3])]
        start = int(q.get("resultOffset", 0))
        end = start + min(int(q["resultRecordCount"]), self.limit)
        more = end < len(ids)
        got = ids[start:end]
        self.pages += 1
        if self.error_page and self.pages >= self.error_page:
            return {"error": {"code": 500, "message": "planted"}}
        if self.pages == self.empty_page:
            got, more = [], False
        feature = self._geojson if q["f"] == "geojson" else self._esri
        body = {"features": [feature(i, fields, q.get("returnGeometry") != "false") for i in got]}
        if q["f"] == "geojson":
            body = {"type": "FeatureCollection", **body}
        if more and self.flag == "top":
            body["exceededTransferLimit"] = True
        if more and self.flag == "properties":
            body["properties"] = {"exceededTransferLimit": True}
        return body

    def _geojson(self, i, fields, geometry):
        props = {n: self.values[n](i) for n in fields if n != self.oid or self.id_at == "property"}
        f = {"type": "Feature", "geometry": {"type": "Point", "coordinates": [i, 0]} if geometry else None,
             "properties": props}
        if self.id_at == "top":
            f["id"] = i
        return f

    def _esri(self, i, fields, geometry):
        f = {"attributes": {n: self.values[n](i) for n in fields}}
        if geometry:
            f["geometry"] = {"x": i, "y": 0}
        return f
