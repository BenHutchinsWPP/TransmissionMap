"""Paging tests for the ArcGIS "whole table" downloads (stdlib only; scripts/fake_arcgis.py, no network).

Covers `Layer` of arcgis_table.py, `arcgis_pages` and `arcgis_all` of fetch_route_inputs.py,
`download_arcgis_geojson` of extract_eia_ba.py and the download of extract_fema_nri.py. The letters and
numbers are the intended differences of docs/roadmap/arch-b8-arcgis-whole-table.plan.md: each has a test
of the wanted result.
"""

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import arcgis_table as A  # noqa: E402
import extract_fema_nri as N  # noqa: E402
import fetch_route_inputs as F  # noqa: E402
from fake_arcgis import URL, FakeArcGIS  # noqa: E402

# extract_eia_ba imports the geo stack at the top; the download needs none of it.
with mock.patch.dict(sys.modules, {m: mock.MagicMock() for m in ("geopandas", "pandas", "shapely", "shapely.ops")}):
    import extract_eia_ba as E  # noqa: E402

WHERE = "STATE='CO'"

PAGES_TEXT = (
    '{"type": "FeatureCollection", "features": ['
    '{"type": "Feature", "geometry": {"type": "Point", "coordinates": [1, 0]}, "properties": {"OBJECTID": 1, "NAME": "r1"}}, '
    '{"type": "Feature", "geometry": {"type": "Point", "coordinates": [2, 0]}, "properties": {"OBJECTID": 2, "NAME": "r2"}}, '
    '{"type": "Feature", "geometry": {"type": "Point", "coordinates": [3, 0]}, "properties": {"OBJECTID": 3, "NAME": "r3"}}'
    ']}'
)

NTAD_TEXT = (
    '{"attributes":{"OBJECTID":1,"NAME":"r1"},"geometry":{"x":1,"y":0}}\n'
    '{"attributes":{"OBJECTID":2,"NAME":"r2"},"geometry":{"x":2,"y":0}}\n'
    '{"attributes":{"OBJECTID":3,"NAME":"r3"},"geometry":{"x":3,"y":0}}\n'
)


def meta_text(paginates):
    return f"""{{
 "url": "http://fake/Layer/0",
 "features": 3,
 "paginates": {paginates},
 "maxRecordCount": 2,
 "fetched": "2026-01-02",
 "vintage": "test vintage",
 "sha256": "ce17a8a911fc1427af57022b72bf23ec6236a4bb1c22e3e67953673c98369263",
 "size": 403,
 "layer_edit": 1
}}"""


class Base(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.out = Path(d.name) / "x.geojson"
        for p in (mock.patch.object(F, "log"), mock.patch("time.sleep"),
                  mock.patch("time.strftime", return_value="2026-01-02"),
                  contextlib.redirect_stdout(io.StringIO())):
            p.__enter__()
            self.addCleanup(p.__exit__, None, None, None)

    def serve(self, rows, limit, **kw):
        fake = FakeArcGIS(rows, limit, **kw)
        p = mock.patch("urllib.request.urlopen", fake)
        p.start()
        self.addCleanup(p.stop)
        self.addCleanup(lambda: self.assertEqual(fake.bad, []))
        return fake

    def pages(self, page, **kw):
        return F.arcgis_pages(URL, WHERE, self.out, page, **kw)

    def eia(self):
        E.download_arcgis_geojson(URL, self.out)

    def written(self):
        return json.loads(self.out.read_text())["features"]

    def ids(self):
        return [f["properties"]["OBJECTID"] for f in self.written()]

    def torn_write(self, download):
        """Run `download` with its write_text cut halfway."""
        real = Path.write_text

        def torn(path, text, *a, **kw):
            real(path, text[:len(text) // 2], *a, **kw)
            raise OSError("planted")

        with mock.patch.object(Path, "write_text", autospec=True, side_effect=torn) as m:
            with self.assertRaisesRegex(OSError, "planted"):
                download()
        m.assert_called_once()


class WellBehavedTest(Base):
    def test_arcgis_pages_file(self):
        fake = self.serve(3, 2, where=WHERE)
        got = self.pages(2)
        self.assertEqual(self.out.read_text(), PAGES_TEXT)
        self.assertEqual(got, json.loads(PAGES_TEXT))
        self.assertEqual(fake.pages, 2)

    def check_all(self, paginates):
        fake = self.serve(3, 2, paginates=paginates)
        F.arcgis_all(URL, self.out, "test vintage")
        self.assertEqual(self.out.read_text(), PAGES_TEXT)
        self.assertEqual(self.out.with_suffix(".meta.json").read_text(), meta_text(str(paginates).lower()))
        self.assertEqual(fake.pages, 2)

    def test_arcgis_all_paginating_files(self):
        self.check_all(True)

    def test_arcgis_all_id_range_files(self):
        self.check_all(False)

    def test_ntad_fetch_layer_file(self):
        self.serve(3, 2)
        n, sha = A.Layer(URL).jsonl(self.out)
        self.assertEqual(self.out.read_text(), NTAD_TEXT)
        self.assertEqual((n, sha), (3, F.sha256(self.out)))

    def test_eia_ba_file(self):
        fake = self.serve(3, 2)
        self.eia()
        self.assertEqual(self.out.read_text(), json.dumps(json.loads(PAGES_TEXT), indent=2))
        self.assertEqual(fake.pages, 2)

    def test_ntad_refuses_an_early_empty_page(self):
        self.serve(5, 2, empty_page=2)
        with self.assertRaisesRegex(RuntimeError, "fetched 2 records, returnCountOnly 5"):
            A.Layer(URL).jsonl(self.out)
        self.assertFalse(self.out.exists())


class WhereTheIdSitsTest(Base):
    """A complete multi-page download is kept wherever the id is."""

    def check(self, **kw):
        self.serve(5, 2, where=WHERE, **kw)
        got = self.pages(2)
        names = ["r1", "r2", "r3", "r4", "r5"]
        self.assertEqual([f["properties"]["NAME"] for f in got["features"]], names)
        self.assertEqual([f["properties"]["NAME"] for f in self.written()], names)

    def test_named_property(self):
        self.check()

    def test_property_in_another_case(self):
        self.check(oid="ObjectId")

    def test_top_level_id_only(self):
        self.check(id_at="top")

    def test_no_id(self):
        self.check(id_at="none")


class ShortPageTest(Base):
    """(a) The server's page limit is below the size asked for."""

    def run_it(self):
        self.serve(1800, 500, where=WHERE, advertised=1000)
        self.pages(1000)

    def test_a_wanted_every_row(self):
        self.run_it()
        self.assertEqual(self.ids(), list(range(1, 1801)))


class CountAndIdTest(Base):
    """(b) The total differs from returnCountOnly. (c) An id repeats."""

    def short(self):
        self.serve(5, 2, where=WHERE, count=6)

    def repeated(self):
        self.serve(5, 2, where=WHERE, oid="ObjectId", repeat=4)

    def test_b_wanted_count_mismatch_fails(self):
        self.short()
        with self.assertRaises(RuntimeError, msg="count mismatch accepted"):
            self.pages(2)
        self.assertFalse(self.out.exists())

    def test_c_wanted_repeated_id_fails(self):
        self.repeated()
        with self.assertRaises(RuntimeError, msg="repeated id accepted"):
            self.pages(2)
        self.assertFalse(self.out.exists())


class TornPagesWriteTest(Base):
    """(d) The write of `arcgis_pages` is interrupted."""

    def test_d_wanted_nothing_under_the_final_name(self):
        self.serve(3, 2, where=WHERE)
        self.torn_write(lambda: self.pages(2))
        self.assertFalse(self.out.exists(), "torn file left under the final name")


class EiaFlagTest(Base):
    """(e) The "more pages" flag sits under `properties`."""

    def run_it(self):
        self.serve(85, 40, flag="properties")
        self.eia()

    def test_e_wanted_every_row(self):
        self.run_it()
        self.assertEqual(self.ids(), list(range(1, 86)))


class EiaErrorTest(Base):
    """(f) An error body on page 1. (g) On a later page."""

    def test_f_wanted_error_on_page_1_raises(self):
        self.serve(5, 2, error_page=1)
        with self.assertRaises(RuntimeError, msg="error body on page 1 accepted"):
            self.eia()
        self.assertFalse(self.out.exists())

    def test_g_wanted_error_on_page_2_raises(self):
        self.serve(5, 2, error_page=2)
        with self.assertRaises(RuntimeError, msg="error body on page 2 accepted"):
            self.eia()
        self.assertFalse(self.out.exists())


class EiaTornWriteTest(Base):
    """(h) The write of the EIA download is interrupted over an existing file."""

    OLD = b'{"old": true}\n'

    def test_h_wanted_old_file_whole(self):
        self.serve(3, 2)
        self.out.write_bytes(self.OLD)
        self.torn_write(self.eia)
        self.assertEqual(self.out.read_bytes(), self.OLD)


def drop(fake, n):
    """`fake`, with request n failing on the network."""
    seen = []

    def opener(*a, **kw):
        seen.append(1)
        if len(seen) == n:
            raise urllib.error.URLError("planted")
        return fake(*a, **kw)
    return mock.patch("urllib.request.urlopen", opener)


class EiaRetryAndCountTest(Base):
    """(5) One request fails on the network; the count does not match."""

    def test_eia_tries_again(self):
        fake = self.serve(5, 2)
        for n in (1, 2, 3, 4):
            with self.subTest(request=n), drop(fake, n):
                self.out.unlink(missing_ok=True)
                self.eia()
                self.assertEqual(self.ids(), [1, 2, 3, 4, 5])

    def test_eia_count_mismatch_fails(self):
        self.serve(5, 2, count=6)
        with self.assertRaises(RuntimeError, msg="count mismatch accepted"):
            self.eia()
        self.assertFalse(self.out.exists())


class EiaOrderTest(Base):
    """(8) The server names no order of its own."""

    def test_rows_come_in_id_order(self):
        self.serve(5, 2)
        self.eia()
        self.assertEqual(self.ids(), [1, 2, 3, 4, 5])


def fips(i):
    return f"{i * 3 % 7:05d}"  # ids 1..5 in this order: 5, 3, 1, 4, 2


RATINGS = ["Very Low", "Relatively Low", "Relatively Moderate", "Relatively High", "Very High"]
SCORE_AND_RATING = [f for h in N.HAZARDS for f in N.fields_for(h)]
FEMA_FIELDS = {"STCOFIPS": fips, "NRI_VER": lambda i: f"version {i}"}
for k, name in enumerate(SCORE_AND_RATING):
    FEMA_FIELDS[name] = ((lambda i, k=k: RATINGS[(i + k) % 5]) if name.endswith(("RATNG", "RISKR"))
                         else (lambda i, k=k: i + k / 100))
FEMA_ROWS = [{name: value(i) for name, value in FEMA_FIELDS.items()} for i in (5, 3, 1, 4, 2)]
RETRIEVED = "2026-01-02T03:04:05Z"


class Fema(Base):
    def setUp(self):
        super().setUp()
        d = self.out.parent
        self.raw = d / "raw" / "nri_counties.json"
        for name, value in (("RAW_DIR", self.raw.parent), ("RAW_FILE", self.raw),
                            ("OUT_FILE", d / "fema_nri.json"), ("COUNTY_GEOJSON", d / "absent.geojson")):
            p = mock.patch.object(N, name, value)
            p.start()
            self.addCleanup(p.stop)
        p = mock.patch.object(N, "datetime")
        p.start().now.return_value.strftime.return_value = RETRIEVED
        self.addCleanup(p.stop)
        p = mock.patch.object(N, "LAYER_URL", URL)
        p.start()
        self.addCleanup(p.stop)

    def serve_fema(self, **kw):
        return self.serve(5, 2, extra=FEMA_FIELDS, **kw)


class FemaDownloadTest(Fema):
    def test_rows_of_every_page_in_fips_order_with_the_fields_asked_for(self):
        self.serve_fema()
        self.assertEqual(N.fetch_rows(), FEMA_ROWS)

    def test_raw_file_text(self):
        self.serve_fema()
        N.main()
        self.assertEqual(self.raw.read_text(), json.dumps({"retrieved_utc": RETRIEVED, "rows": FEMA_ROWS}))

    def test_tries_again(self):
        """(5)"""
        fake = self.serve_fema()
        for n in (1, 2, 3, 4):
            with self.subTest(request=n), drop(fake, n):
                self.assertEqual(N.fetch_rows(), FEMA_ROWS)

    def test_count_mismatch_fails(self):
        """(5)"""
        self.serve_fema(count=6)
        with self.assertRaises(RuntimeError, msg="count mismatch accepted"):
            N.main()
        self.assertFalse(self.raw.exists())

    def test_interrupted_raw_write_leaves_nothing_under_the_final_name(self):
        """(9)"""
        self.serve_fema()
        real = Path.write_text

        def torn_text(path, text, *a, **kw):
            real(path, text[:len(text) // 2], *a, **kw)
            raise OSError("planted")

        def torn_dump(obj, fp, **kw):
            text = json.dumps(obj, **kw)
            fp.write(text[:len(text) // 2])
            raise OSError("planted")

        with mock.patch.object(Path, "write_text", autospec=True, side_effect=torn_text), \
                mock.patch.object(json, "dump", side_effect=torn_dump):
            with self.assertRaisesRegex(OSError, "planted"):
                N.main()
        self.assertFalse(self.raw.exists(), "torn file left under the final name")


class RetryTest(Base):
    """One request fails on the network."""

    def test_arcgis_pages_tries_again(self):
        fake = self.serve(5, 2, where=WHERE)
        for n in (1, 2, 3, 4):
            with self.subTest(request=n), drop(fake, n):
                self.out.unlink(missing_ok=True)
                self.pages(2)
                self.assertEqual(self.ids(), [1, 2, 3, 4, 5])

    def test_arcgis_all_tries_again(self):
        fake = self.serve(5, 2)
        for n in (1, 2, 3, 4):
            with self.subTest(request=n), drop(fake, n):
                self.out.unlink(missing_ok=True)
                F.arcgis_all(URL, self.out, "test vintage")
                self.assertEqual(self.ids(), [1, 2, 3, 4, 5])


class PaginationAbsentTest(Base):
    """The layer does not say it paginates."""

    def test_arcgis_pages_reads_it_whole(self):
        self.serve(5, 2, where=WHERE, paginates=False)
        self.pages(2)
        self.assertEqual(self.ids(), [1, 2, 3, 4, 5])


class CountTooLowTest(Base):
    """The server's count is below its rows, and no flag says there are more."""

    def test_arcgis_all_refuses(self):
        self.serve(5, 2, flag="absent", count=4)
        with self.assertRaises(RuntimeError, msg="count below the rows accepted"):
            F.arcgis_all(URL, self.out, "test vintage")
        self.assertFalse(self.out.exists())


class LayerTest(Base):
    def refused(self, *forms):
        for form in forms:
            with self.subTest(form=form):
                with self.assertRaises(RuntimeError):
                    A.Layer(URL).rows() if form == "rows" else getattr(A.Layer(URL), form)(self.out)
                self.assertFalse(self.out.exists())

    def test_short_server_fails_in_every_form(self):
        for form in ("rows", "geojson", "jsonl"):
            for kw in (dict(count=6), dict(count=4), dict(repeat=4), dict(empty_page=2)):
                for paginates in (True, False):
                    with self.subTest(form=form, paginates=paginates, **kw):
                        self.serve(5, 2, paginates=paginates, **kw)
                        layer = A.Layer(URL)
                        with self.assertRaises(RuntimeError):
                            layer.rows() if form == "rows" else getattr(layer, form)(self.out)
                        self.assertFalse(self.out.exists())
                        self.out.with_suffix(".geojson.part").unlink(missing_ok=True)

    def test_a_count_below_the_rows_is_refused_without_a_flag(self):
        self.serve(5, 2, flag="absent", count=4)
        self.refused("rows", "jsonl")

    def test_a_count_below_the_rows_is_refused_when_pages_are_short(self):
        """The layer advertises 1000 rows a page and gives 2; only the flag under `properties` tells."""
        self.serve(5, 2, flag="properties", count=2, advertised=1000)
        self.refused("rows", "geojson", "jsonl")

    def test_a_count_below_the_rows_is_refused_when_short_pages_carry_no_flag(self):
        for paginates in (True, False):
            with self.subTest(paginates=paginates):
                self.serve(7, 2, flag="absent", count=4, advertised=1000, paginates=paginates)
                self.refused("rows", "geojson", "jsonl")
                self.out.with_suffix(".geojson.part").unlink()

    def test_a_resumed_download_with_a_count_below_the_rows_is_refused(self):
        for paginates in (True, False):
            with self.subTest(paginates=paginates):
                self.serve(7, 2, flag="absent", count=4, advertised=1000, paginates=paginates)
                self.out.with_suffix(".geojson.part").write_text("".join(NTAD_TEXT.splitlines(True)[:2]))
                self.refused("jsonl")

    def test_an_ignored_offset_is_refused_without_ids(self):
        fake = self.serve(4, 2, flag="absent", id_at="none")
        with mock.patch.object(fake, "_page",
                               lambda url, q: FakeArcGIS._page(fake, url, {**q, "resultOffset": "0"})):
            self.refused("geojson")

    def test_a_full_last_page_is_kept(self):
        for kw in ({}, dict(id_at="none"), dict(paginates=False)):
            with self.subTest(**kw):
                self.serve(4, 2, flag="absent", **kw)
                self.assertEqual(len(A.Layer(URL).geojson(self.out)["features"]), 4)

    def test_one_page_without_ids_or_pagination_is_kept(self):
        self.serve(1, 2, paginates=False, id_at="none")
        self.assertEqual(len(A.Layer(URL).geojson(self.out)["features"]), 1)

    def test_an_empty_layer_is_an_empty_file(self):
        self.serve(0, 2)
        self.assertEqual(A.Layer(URL).geojson(self.out)["features"], [])

    def test_an_answer_without_its_key_names_the_layer(self):
        fake = self.serve(3, 2)
        for name in ("_page", "_count"):
            with self.subTest(name), mock.patch.object(fake, name, lambda url, q: {}):
                with self.assertRaisesRegex(RuntimeError, URL):
                    A.Layer(URL).geojson(self.out)

    def test_rows_leave_out_an_id_not_asked_for(self):
        self.serve(5, 2)
        self.assertEqual(A.Layer(URL).rows(fields="NAME"), [{"NAME": f"r{i}"} for i in range(1, 6)])

    def test_rows_come_in_the_order_asked_for(self):
        self.serve(3, 2, extra={"RANK": {1: 2, 2: 3, 3: 1}.get})
        self.assertEqual([r["OBJECTID"] for r in A.Layer(URL).rows(order="RANK")], [3, 1, 2])

    def test_an_error_body_is_tried_again(self):
        fake, seen = self.serve(5, 2), []

        def page(url, q):
            seen.append(1)
            return {"error": {"code": 429}} if len(seen) == 2 else FakeArcGIS._page(fake, url, q)
        with mock.patch.object(fake, "_page", page):
            self.assertEqual([r["OBJECTID"] for r in A.Layer(URL).rows()], [1, 2, 3, 4, 5])

    def test_jsonl_keeps_to_the_filter_fields_and_geometry_asked_for(self):
        self.serve(1, 2, where=WHERE, extra={"OTHER": str})
        A.Layer(URL).jsonl(self.out, WHERE, "NAME", geometry=False)
        self.assertEqual(json.loads(self.out.read_text()),
                         {"attributes": {"OBJECTID": 1, "NAME": "r1"}, "geometry": None})

    def test_a_download_cut_in_the_middle_resumes_to_the_same_bytes(self):
        fake = self.serve(5, 2)
        A.Layer(URL).jsonl(self.out)
        whole = self.out.read_text()
        self.out.unlink()
        calls = []

        def dying(*a, **kw):
            calls.append(1)
            if len(calls) > 3:
                raise urllib.error.URLError("planted")
            return fake(*a, **kw)
        with mock.patch("urllib.request.urlopen", dying), self.assertRaises(RuntimeError):
            A.Layer(URL).jsonl(self.out)
        self.assertFalse(self.out.exists())
        before = fake.pages
        A.Layer(URL).jsonl(self.out)
        self.assertEqual(self.out.read_text(), whole)
        self.assertEqual(fake.pages - before, 2)


if __name__ == "__main__":
    unittest.main()
