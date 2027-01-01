"""Smoke tests for fetch_nws_alerts.py's pure parsing/curation logic:
UGC->FIPS derivation, zone-URL parsing, coordinate rounding, and curate()'s
polygon/zone-join split. Guards the malformed-SAME-code regression (a 5-char
SAME code must never leak into a joined FIPS list). Also runs main() against
canned replies: one without a `features` list, or an empty US list, counts as a
failed fetch.
fixtures/wildfire/nws-fire-alerts.json is a real reply cut to two fire alerts.
"""
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

import fetch_nws_alerts
from fetch_nws_alerts import (
    _county_ugc_to_fips,
    _parse_zone_url,
    _round_coords,
    curate,
)


class TestCountyUgcToFips(unittest.TestCase):
    def test_valid_county_ugc(self):
        # TXC201 -> Texas (48) county 201.
        self.assertEqual(_county_ugc_to_fips("TXC201"), "48201")

    def test_zone_ugc_returns_none(self):
        # 'Z' in position 2 means forecast zone, not county.
        self.assertIsNone(_county_ugc_to_fips("TXZ211"))

    def test_malformed_short_string_returns_none(self):
        self.assertIsNone(_county_ugc_to_fips("TX1"))

    def test_unknown_state_prefix_returns_none(self):
        self.assertIsNone(_county_ugc_to_fips("ZZC201"))

    def test_non_digit_county_part_returns_none(self):
        self.assertIsNone(_county_ugc_to_fips("TXCabc"))


class TestParseZoneUrl(unittest.TestCase):
    def test_forecast_zone_url(self):
        self.assertEqual(
            _parse_zone_url("https://api.weather.gov/zones/forecast/TXZ211"),
            ("forecast", "TXZ211"),
        )

    def test_county_zone_url(self):
        self.assertEqual(
            _parse_zone_url("https://api.weather.gov/zones/county/TXC201"),
            ("county", "TXC201"),
        )

    def test_marine_prefixed_ugc_reclassified(self):
        # Served under /zones/forecast/ but AM is a marine prefix -> "marine".
        self.assertEqual(
            _parse_zone_url("https://api.weather.gov/zones/forecast/AMZ150"),
            ("marine", "AMZ150"),
        )

    def test_junk_url_returns_none(self):
        self.assertIsNone(_parse_zone_url("https://example.com/foo"))

    def test_too_short_path_returns_none(self):
        self.assertIsNone(_parse_zone_url("https://api.weather.gov/zones"))


class TestRoundCoords(unittest.TestCase):
    def test_nested_coords_rounded(self):
        coords = [[[-97.123456789, 32.987654321], [-97.0, 33.0]]]
        rounded = _round_coords(coords)
        self.assertEqual(rounded, [[[-97.1235, 32.9877], [-97.0, 33.0]]])

    def test_flat_number_rounded(self):
        self.assertEqual(_round_coords(1.123456), 1.1235)


def _alert(event, geometry=None, same=None, zones=None, alert_id="id-1"):
    props = {
        "event": event,
        "severity": "Moderate",
        "certainty": "Likely",
        "urgency": "Expected",
        "headline": f"{event} headline",
        "onset": "2026-07-16T00:00:00Z",
        "ends": None,
        "expires": "2026-07-16T06:00:00Z",
        "areaDesc": "Somewhere",
        "senderName": "NWS",
        "id": alert_id,
    }
    if same is not None:
        props["geocode"] = {"SAME": same}
    if zones is not None:
        props["affectedZones"] = zones
    return {"type": "Feature", "geometry": geometry, "properties": props}


class TestCurate(unittest.TestCase):
    def test_curate_polygon_zone_join_and_malformed_same(self):
        generated_utc = "2026-07-16T12:00:00Z"
        features = [
            # (a) polygon geometry -> kept.
            _alert(
                "Tornado Warning",
                geometry={"type": "Point", "coordinates": [-97.123456, 32.654321]},
                alert_id="polygon-1",
            ),
            # (b) geometry-null, valid SAME county code (6 chars: portion+FIPS).
            _alert(
                "Heat Advisory",
                geometry=None,
                same=["148201"],
                zones=["https://api.weather.gov/zones/forecast/TXZ211"],
                alert_id="zone-valid",
            ),
            # (c) geometry-null, MALFORMED SAME code (5 chars, not 6) alongside
            # a valid zone url so the alert isn't fully dropped -- regression
            # guard: the malformed code must not appear in the joined fips list.
            _alert(
                "Heat Advisory",
                geometry=None,
                same=["48201"],
                zones=["https://api.weather.gov/zones/forecast/TXZ212"],
                alert_id="zone-malformed-same",
            ),
        ]

        kept, zone_alerts, kept_counts, zone_joined_counts, stats = curate(
            features, generated_utc
        )

        # (a) polygon alert kept with rounded coords + curated props.
        self.assertEqual(len(kept), 1)
        self.assertEqual(kept[0]["properties"]["id"], "polygon-1")
        self.assertEqual(kept[0]["geometry"]["coordinates"], [-97.1235, 32.6543])
        self.assertEqual(kept[0]["properties"]["_group"], "convective")
        self.assertEqual(kept[0]["properties"]["country"], "US")
        self.assertEqual(kept_counts.get("convective"), 1)

        # (b) + (c) both zone-joined (each carried a valid affectedZones url).
        self.assertEqual(len(zone_alerts), 2)
        self.assertEqual(zone_joined_counts.get("heat"), 2)

        valid_entry = next(z for z in zone_alerts if z["id"] == "zone-valid")
        malformed_entry = next(z for z in zone_alerts if z["id"] == "zone-malformed-same")

        # Valid SAME code "148201" -> fips "48201" present.
        self.assertIn("48201", valid_entry["fips"])

        # Malformed SAME code "48201" (5 chars) must be dropped entirely --
        # it must NOT show up in the joined fips output for that entry.
        self.assertEqual(malformed_entry["fips"], [])
        self.assertEqual(stats["malformed_same"], 1)

    def test_curate_skips_unallowlisted_event(self):
        features = [_alert("Some Random Statement", geometry=None)]
        kept, zone_alerts, kept_counts, zone_joined_counts, stats = curate(
            features, "2026-07-16T12:00:00Z"
        )
        self.assertEqual(kept, [])
        self.assertEqual(zone_alerts, [])

    def test_curate_drops_when_no_zones_and_no_fips(self):
        features = [_alert("Heat Advisory", geometry=None)]
        kept, zone_alerts, kept_counts, zone_joined_counts, stats = curate(
            features, "2026-07-16T12:00:00Z"
        )
        self.assertEqual(kept, [])
        self.assertEqual(zone_alerts, [])
        self.assertEqual(stats["dropped"], 1)

    def test_curate_keeps_sent_time_references_and_event_code(self):
        path = Path(__file__).parent / "fixtures" / "wildfire" / "nws-fire-alerts.json"
        watch, warning = json.loads(path.read_text(encoding="utf-8"))["features"]
        warning["geometry"] = {"type": "Point", "coordinates": [-98, 28]}
        kept, zone_alerts, *_ = curate([watch, warning], "2026-07-16T12:00:00Z")
        picked = [{k: p[k] for k in ("sent", "references", "eventCode")}
                  for p in (zone_alerts[0], kept[0]["properties"])]
        self.assertEqual(picked, [
            {
                "sent": "2026-12-22T12:48:00-06:00",
                "references": ["urn:oid:2.49.0.1.840.0.6ef5aabc96c31790e61041a77783629859a4e0a0.001.1"],
                "eventCode": "FWA",
            },
            {"sent": "2026-12-22T12:48:00-06:00", "references": [], "eventCode": "FWW"},
        ])

    def test_curate_without_references_or_event_code(self):
        alert = _alert("Heat Advisory", same=["048201"])
        for references in (None, [{"sender": "NWS"}]):
            with self.subTest(references):
                alert["properties"].update(references=references, eventCode={"SAME": ["NWS"]})
                entry = curate([alert], "2026-07-16T12:00:00Z")[1][0]
                self.assertEqual((entry["sent"], entry["references"], entry["eventCode"]), (None, [], None))


NO_LIST = {"title": "Unexpected Problem", "status": 200}
US_ALERT = _alert(
    "Tornado Warning",
    geometry={"type": "Point", "coordinates": [-97.1, 32.6]},
    alert_id="us-1",
)
PREVIOUS = {
    "type": "FeatureCollection",
    "generated_utc": "2026-07-16T11:00:00Z",
    "features": [{
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [-75.0, 45.0]},
        "properties": {"id": "ca-1", "country": "CA", "generated_utc": "2026-07-16T11:00:00Z"},
    }],
}


class TestMainReplies(unittest.TestCase):
    """main() against canned replies, over a known previous output."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = os.path.join(tmp.name, "nws_alerts.geojson")
        with open(self.out, "w") as f:
            json.dump(PREVIOUS, f)
        with open(self.out, "rb") as f:
            self.before = f.read()

    def run_main(self, us, ca):
        """`us` maps a URL to its reply; `ca` is the reply to every Canadian request."""
        def reply(req, timeout=None):
            host = urllib.parse.urlparse(req.full_url).hostname
            body = us[req.full_url] if host == "api.weather.gov" else ca
            return io.BytesIO(json.dumps(body).encode())

        with (
            mock.patch("urllib.request.urlopen", reply),
            mock.patch("time.sleep"),
            mock.patch.object(sys, "argv", ["fetch_nws_alerts.py", "-o", self.out]),
            contextlib.redirect_stderr(io.StringIO()),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            fetch_nws_alerts.main()

    def assert_fails_and_keeps_file(self, us):
        with self.assertRaises(SystemExit) as ctx:
            self.run_main(us, {"features": []})
        self.assertEqual(ctx.exception.code, 1)
        with open(self.out, "rb") as f:
            self.assertEqual(f.read(), self.before)

    def written(self):
        with open(self.out) as f:
            return json.load(f)

    def test_us_reply_without_a_list_fails_and_keeps_the_file(self):
        self.assert_fails_and_keeps_file({fetch_nws_alerts.NWS_ALERTS_URL: NO_LIST})

    def test_us_second_page_without_a_list_fails_and_keeps_the_file(self):
        page2 = "https://api.weather.gov/alerts/active?cursor=2"
        self.assert_fails_and_keeps_file({
            fetch_nws_alerts.NWS_ALERTS_URL: {"features": [US_ALERT], "pagination": {"next": page2}},
            page2: NO_LIST,
        })

    def test_empty_us_list_fails_and_keeps_the_file(self):
        self.assert_fails_and_keeps_file({fetch_nws_alerts.NWS_ALERTS_URL: {"features": []}})

    def test_us_list_without_a_curated_event_is_a_good_reply(self):
        advisory = _alert("Small Craft Advisory", alert_id="us-2")
        self.run_main({fetch_nws_alerts.NWS_ALERTS_URL: {"features": [advisory]}}, {"features": []})
        out = self.written()
        self.assertEqual((out["features"], out["stats"]["fetched"]), ([], 1))
        self.assertGreater(out["generated_utc"], PREVIOUS["generated_utc"])

    def test_canadian_reply_without_a_list_carries_the_previous_alerts(self):
        self.run_main({fetch_nws_alerts.NWS_ALERTS_URL: {"features": [US_ALERT]}}, NO_LIST)
        out = self.written()
        self.assertEqual(out["feed_status"], {"eccc": "failed"})
        self.assertEqual([f["properties"]["id"] for f in out["features"]], ["us-1", "ca-1"])

    def test_carried_canadian_alerts_take_this_runs_pull_time(self):
        """The page reads the feed's age from the first feature, here a carried alert: no US alert has a polygon."""
        zone_only = _alert("Heat Advisory", same=["048201"], alert_id="us-3")
        self.run_main({fetch_nws_alerts.NWS_ALERTS_URL: {"features": [zone_only]}}, NO_LIST)
        out = self.written()
        self.assertEqual(len(out["zone_alerts"]), 1)
        self.assertGreater(out["generated_utc"], PREVIOUS["generated_utc"])
        self.assertEqual([(f["properties"]["id"], f["properties"]["generated_utc"]) for f in out["features"]],
                         [("ca-1", out["generated_utc"])])

    def test_empty_canadian_list_is_a_good_reply(self):
        self.run_main({fetch_nws_alerts.NWS_ALERTS_URL: {"features": [US_ALERT]}}, {"features": []})
        out = self.written()
        self.assertEqual(out["feed_status"], {"eccc": "ok"})
        self.assertEqual([f["properties"]["id"] for f in out["features"]], ["us-1"])


if __name__ == "__main__":
    unittest.main()
