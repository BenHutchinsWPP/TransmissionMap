"""One ArcGIS layer read whole, or a RuntimeError (stdlib only, plus geo_common's file hash).

`Layer(url)` hides paging, retry, the count and unique-id checks, and the `.part` file and rename. A
caller names the layer, the filter, the fields and the written form:

    rows(fields, order)   attribute dicts, in memory
    geojson(out)          a GeoJSON file, EPSG:4326
    jsonl(out)            one {attributes, geometry} per line; an interrupted download resumes

Whether an existing file may be skipped, and what is logged about it, stay with the caller.
Used by fetch_route_inputs.py, extract_eia_ba.py and extract_fema_nri.py.
"""
import functools
import http.client
import json
import time
import urllib.parse
import urllib.request

from geo_common import sha256_file

HEADERS = {"User-Agent": "Mozilla/5.0"}
WAITS = (5, 10, 65, 65, 65)  # seconds between tries; 65 outlasts a server that limits by the minute


def get(url, headers=HEADERS, **params):
    """One ArcGIS answer. A network, HTTP or JSON failure and an `error` body are tried again after WAITS."""
    req = urllib.request.Request(f"{url}?{urllib.parse.urlencode(params)}", headers=headers)
    for wait in (*WAITS, None):
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                answer = json.load(r)
            if not isinstance(answer, dict):
                failure = "the answer is not a JSON object"
            elif "error" in answer:
                failure = answer["error"]
            else:
                return answer
        except (OSError, ValueError, http.client.HTTPException) as e:
            failure = repr(e)
        print(f"  {url}: {failure}; " + ("giving up" if wait is None else f"next try in {wait} s"), flush=True)
        if wait is not None:
            time.sleep(wait)
    raise RuntimeError(f"{url}: failed after {len(WAITS) + 1} attempts: {failure}")


def _more(answer):
    """The "more rows" flag; f=geojson may put it under `properties`."""
    return answer.get("exceededTransferLimit") or (answer.get("properties") or {}).get("exceededTransferLimit")


class Layer:
    def __init__(self, url, headers=HEADERS):
        self.url, self.headers = url, headers

    @functools.cached_property
    def meta(self):
        """The layer's own description, as served."""
        return get(self.url, headers=self.headers, f="json")

    @property
    def _oid(self):
        return next((f["name"] for f in self.meta.get("fields") or [] if f.get("type") == "esriFieldTypeOID"), "OBJECTID")

    @property
    def paginates(self):
        return bool((self.meta.get("advancedQueryCapabilities") or {}).get("supportsPagination"))

    def count(self, where="1=1"):
        """The server's number of rows."""
        return self._query("count", int, where=where, returnCountOnly="true", f="json")[0]

    def rows(self, fields="*", order=None):
        """Every row's attributes, sorted by `order` (default: the id field)."""
        rows = [f["attributes"] for got in self._pages("json", fields=fields, geometry=False, order=order) for f in got]
        if fields != "*" and self._oid not in fields.split(","):
            for r in rows:
                r.pop(self._oid, None)
        return rows

    def geojson(self, out, where="1=1", page=None, indent=None):
        """Write `out` and return the FeatureCollection. `page` lowers the rows per request, for heavy geometry."""
        fc = {"type": "FeatureCollection", "features": [f for got in self._pages("geojson", where, page=page) for f in got]}
        out.parent.mkdir(parents=True, exist_ok=True)
        part = out.with_suffix(out.suffix + ".part")
        part.write_text(json.dumps(fc, indent=indent))
        part.replace(out)
        return fc

    def jsonl(self, out, where="1=1", fields="*", geometry=True):
        """Write `out` and return (row count, sha256). `out`.part of an interrupted run is continued, whatever
        that run asked for: never use one `out` for two queries or editions."""
        out.parent.mkdir(parents=True, exist_ok=True)
        part = out.with_suffix(out.suffix + ".part")
        ids = []
        if part.exists():  # keep the complete lines, drop a torn final one
            keep = []
            for line in part.read_text().split("\n"):
                try:
                    ids.append(json.loads(line)["attributes"][self._oid])
                except (ValueError, KeyError, TypeError):
                    break
                keep.append(line + "\n")
            part.write_text("".join(keep))
            print(f"  resume {part}: {len(ids)} rows; remove it to start again", flush=True)
        n = len(ids)
        with open(part, "a") as f:
            for got in self._pages("json", where, fields, geometry, resume=ids):
                for ft in got:
                    f.write(json.dumps({"attributes": ft["attributes"], "geometry": ft.get("geometry")},
                                       separators=(",", ":")) + "\n")
                f.flush()
                n += len(got)
        part.replace(out)
        return n, sha256_file(out)

    def _query(self, key, kind, **params):
        """(answer[key], answer) of one /query."""
        answer = get(self.url + "/query", headers=self.headers, **params)
        if not isinstance(answer.get(key), kind):
            raise RuntimeError(f"{self.url}: no {key} in the answer")
        return answer[key], answer

    def _id(self, feature):
        """The id field (in any case) of a feature, else its top-level `id`, else None."""
        for k, v in (feature.get("properties") or feature.get("attributes") or {}).items():
            if k.lower() == self._oid.lower() and v is not None:
                return v
        return feature.get("id")

    def _pages(self, form, where="1=1", fields="*", geometry=True, page=None, order=None, resume=None):
        """Pages of features, after the rows whose ids are in `resume`. Raises at the end unless they are the
        whole table: use a page's rows for good only after the last one."""
        by_id = resume is not None or not self.paginates
        if by_id and order:
            raise RuntimeError(f"{self.url}: does not paginate, so it cannot be read in the order of {order}")
        total = self.count(where)
        limit = self.meta.get("maxRecordCount") or 1000
        size = min(page or limit, limit)
        query = dict(outFields=fields if fields == "*" or self._oid in fields.split(",") else f"{self._oid},{fields}",
                     returnGeometry="true" if geometry else "false", outSR=4326, orderByFields=order or self._oid,
                     resultRecordCount=size, f=form)
        ids = list(resume or [])
        n, last, done = len(ids), max(ids, default=-1), False
        longest = 1 if ids else 0  # a resumed download's page length is not known: ask once more
        while not done:
            at = dict(where=f"({where}) AND {self._oid}>{last}") if by_id else dict(where=where, resultOffset=n)
            got, answer = self._query("features", list, **at, **query)
            found = [i for i in map(self._id, got) if i is not None]
            n += len(got)
            ids += found
            # After a full page the count alone proves nothing: the server is asked once more. A page as long
            # as the longest before it is full too, since a server may give fewer rows than it advertises.
            # A short first page with no flag is taken at the count.
            done = not got or n > total or (n == total and not _more(answer) and len(got) < (longest or size))
            longest = max(longest, len(got))
            if by_id and len(found) < len(got) and (resume is not None or not done):
                raise RuntimeError(f"{self.url}: rows without {self._oid}, needed to ask for the next page")
            last = max(found, default=last)
            yield got
        if n != total:
            raise RuntimeError(f"{self.url}: fetched {n} records, returnCountOnly {total}")
        if len(set(ids)) != len(ids):
            raise RuntimeError(f"{self.url}: {len(ids) - len(set(ids))} repeated ids in {n} records")
        if n and not ids:
            print(f"  {self.url}: no row carries an id; checked by count only", flush=True)
