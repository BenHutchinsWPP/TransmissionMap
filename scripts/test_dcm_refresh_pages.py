"""Table tests of the page slots and the unread outcomes of the moratorium refresh (stdlib only, no fixtures)."""
import unittest

from moratoriums.refresh import pages


def slots(seeds=0, max_pages=5, discovery_pages=2, is_idle=lambda c: False):
    return pages.PageSlots([(f"s{i}", f"s{i}") for i in range(seeds)], max_pages, discovery_pages, is_idle)


def fill(s, prefix, n, discovery=False, row="r"):
    for i in range(n):
        s.add(f"{prefix}{i}", f"{prefix}{i}", discovery, "" if discovery else row)
    return s


def names(found):
    return [c.key for c in found]


class Slots(unittest.TestCase):
    def test_seeds_over_the_cap_leave_no_reserve(self):
        s = slots(seeds=5, max_pages=3)
        self.assertEqual((s.room_for(False), s.room_for(True)), (False, False))
        self.assertEqual((names(s.select().fetch), names(s.select().cut)), (["s0", "s1", "s2"], ["s3", "s4"]))

    def test_follow_ups_fill_all_but_the_reserve(self):
        s = fill(slots(seeds=1), "f", 1)
        self.assertTrue(s.room_for(False))
        fill(s, "f", 2)
        self.assertEqual((s.room_for(False), s.room_for(True)), (False, True))

    def test_unused_slots_go_to_the_other_side(self):
        s = fill(fill(slots(), "f", 6), "d", 1, True)
        self.assertEqual((names(s.select().fetch), names(s.select().cut)), (["f0", "f1", "f2", "f3", "d0"], ["f4", "f5"]))
        s = fill(fill(slots(), "f", 1), "d", 3, True)
        self.assertTrue(s.room_for(True))
        fill(s, "d", 6, True)
        self.assertFalse(s.room_for(True))
        self.assertEqual((names(s.select().fetch), names(s.select().cut)), (["f0", "d0", "d1", "d2", "d3"], ["d4", "d5"]))

    def test_both_over_keep_the_reserve(self):
        s = fill(fill(slots(), "f", 6), "d", 3, True)
        self.assertEqual((names(s.select().fetch), names(s.select().cut)), (["f0", "f1", "f2", "d0", "d1"], ["f3", "f4", "f5", "d2"]))

    def test_an_idle_page_takes_no_slot_until_it_gains_a_row(self):
        s = fill(slots(max_pages=1, discovery_pages=0, is_idle=lambda c: c.rows == ["r"]), "f", 1)
        self.assertTrue(s.room_for(False))
        self.assertEqual((names(s.select().fetch), names(s.select().idle)), ([], ["f0"]))
        s.add("f0", "f0", False, "r2")
        self.assertFalse(s.room_for(False))
        self.assertEqual(names(s.select().fetch), ["f0"])

    def test_a_known_page_keeps_its_kind_and_url_and_gains_rows(self):
        s = slots()
        s.add("k", "first", False, "r1")
        s.add("k", "second", True)
        s.add("k", "third", False, "r2")
        s.add("k", "third", False, "r2")
        self.assertEqual(s.select().fetch, [pages.Candidate("k", "first", False, ["r1", "r2"])])
        self.assertEqual(len(s), 1)


class Outcomes(unittest.TestCase):
    def test_table(self):
        table = [  # outcome, lead, rows stay due, cap, detail
            (pages.NO_SLOT, "not fetched (max_pages)", True, "max_pages", ""),
            (pages.no_text("wall_clock"), "no page text", True, "wall_clock", "wall_clock"),
            *((pages.no_text(e), "fetch failed", True, "", e)
              for e in ("timeout", "url_error", "error_OSError", "http_408", "http_429", "http_503")),
            *((pages.no_text(e), "fetch failed", False, "", e) for e in ("http_403", "http_404", "bad_scheme")),
            (pages.no_text(""), "no page text", False, "", "empty"),
            (pages.no_text("pdf_unsupported"), "no page text", False, "", "pdf_unsupported"),
            (pages.PAST_CALL_CAP, "not extracted (max_llm_calls)", True, "max_llm_calls", ""),
            (pages.no_answer("refusal"), "model refused", True, "", ""),
            (pages.no_answer("wall_clock"), "not extracted (wall_clock)", True, "wall_clock", ""),
            (pages.no_answer("error: HTTP 429"), "extraction error", True, "", "error: HTTP 429"),
        ]
        for got, *want in table:
            with self.subTest(want):
                self.assertEqual(list(got), want)


if __name__ == "__main__":
    unittest.main()
