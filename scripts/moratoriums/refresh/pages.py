"""What becomes of the pages a refresh run could read: which get a slot, and what an unread one leaves behind.

Role: two rules of run.research(), as values. `PageSlots` holds the candidate pages and shares out
max_pages between seeds, follow-ups and discovery. `Unread` is the outcome of a page that was not read:
its lead, whether the tracked rows it was wanted for stay due, and the cap that stopped it.
Imported by run.py. Dependencies: stdlib only. No network, no files.
"""
from __future__ import annotations

import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import NamedTuple


@dataclass
class Candidate:
    """A page the run could fetch, and the tracked rows it is wanted for."""
    key: str  # its normalized URL
    url: str
    discovery: bool = False
    rows: list[str] = field(default_factory=list)


class Selection(NamedTuple):
    fetch: list[Candidate]
    cut: list[Candidate]   # no slot left
    idle: list[Candidate]  # not worth a slot


class PageSlots:
    """The candidate pages and the max_pages slots. Seeds come first and are never cut for discovery, which
    has discovery_pages slots of what the seeds leave, so its queries, last in the plan, still run and read
    their own pages when follow-ups fill the rest; a slot either side leaves unused goes to the other.
    A page `is_idle` accepts takes no slot. It is asked again each time, since a page gains rows."""

    def __init__(self, seeds: Iterable[tuple[str, str]], max_pages: int, discovery_pages: int,
                 is_idle: Callable[[Candidate], bool]):
        self._pages = {key: Candidate(key, url) for key, url in seeds}
        self._max = max_pages
        self._reserve = min(discovery_pages, max(0, max_pages - len(self._pages)))
        self._is_idle = is_idle

    def __len__(self) -> int:
        return len(self._pages)

    def add(self, key: str, url: str, discovery: bool, row_id: str = "") -> None:
        """A search hit. A page already known keeps its URL and its kind, and gains the row."""
        page = self._pages.setdefault(key, Candidate(key, url, discovery))
        if row_id and row_id not in page.rows:
            page.rows.append(row_id)

    def room_for(self, discovery: bool) -> bool:
        """Whether another query of this kind could still get a page read."""
        live = [p for p in self._pages.values() if not self._is_idle(p)]
        if not discovery:
            return len(live) < self._max - self._reserve
        found = sum(p.discovery for p in live)
        return found < max(self._reserve, self._max - (len(live) - found))

    def select(self) -> Selection:
        """The pages to fetch and the pages cut, each with follow-ups before discovery, in the order found."""
        idle, follow, disc = [], [], []
        for p in self._pages.values():
            (idle if self._is_idle(p) else disc if p.discovery else follow).append(p)
        n = min(len(follow), self._max - min(len(disc), self._reserve))
        return Selection(follow[:n] + disc[:self._max - n], follow[n:] + disc[self._max - n:], idle)


# Fetch errors that may pass by the next run (a timeout, a rate limit, a server error): a row whose page
# failed this way stays due. A 403 or 404 is how that page answers every time, so it does not hold the row.
TRANSIENT_FETCH = re.compile(r"timeout|url_error|error_|http_(?:408|429|5\d\d)$")
FETCH_ERRORS = ("http_", "timeout", "url_error", "error_", "bad_scheme")


class Unread(NamedTuple):
    """What a page that was not read leaves behind."""
    reason: str  # its lead
    due: bool    # the rows it was wanted for stay due for the next run
    cap: str = ""
    detail: str = ""


NO_SLOT = Unread("not fetched (max_pages)", True, "max_pages")
PAST_CALL_CAP = Unread("not extracted (max_llm_calls)", True, "max_llm_calls")


def no_text(error: str) -> Unread:
    """A page that gave no text; `error` is Page.error, "" when it was fetched and was empty."""
    if error == "wall_clock":
        return Unread("no page text", True, "wall_clock", error)
    return Unread("fetch failed" if error.startswith(FETCH_ERRORS) else "no page text",
                  bool(TRANSIENT_FETCH.match(error)), detail=error or "empty")


def no_answer(err: str) -> Unread:
    """A page whose standing model call gave `err`: "refusal", "wall_clock" (not sent) or "error: ..."."""
    if err == "refusal":
        return Unread("model refused", True)
    if err == "wall_clock":
        return Unread("not extracted (wall_clock)", True, "wall_clock")
    return Unread("extraction error", True, detail=err)
