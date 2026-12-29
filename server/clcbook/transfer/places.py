"""Where in a source: a page, a time in a recording, a chapter."""

import re
from dataclasses import dataclass

from clcbook.transfer.bible import BIBLE_BEFORE
from clcbook.transfer.dates import YEAR, undated

_ROMAN = r"(?=[ivxlc])c{0,3}(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})\b"
_NUMBER = rf"(?:[A-Za-z]?\d{{1,5}}[a-z]?(?:n\d{{1,3}})?(?:ff?\b)?|{_ROMAN})(?![\w/]|[.:]\d)"
NUMBERS = rf"{_NUMBER}(?:\s?(?:[-\u2013\u2014&]|,(?:\s?and\b)?|and\b)\s?{_NUMBER}){{0,15}}"
_TIME = r"\d{1,2}:\d\d(?::\d\d)?(?!\d|:)"
_TIMES = re.compile(rf"(?<![\d:.])({_TIME}(?:\s?[-\u2013\u2014]\s?{_TIME})?)")
_AT = re.compile(r"(?:\bat|@|\btime(?:stamp)?:?)\s?$", re.IGNORECASE)
_PAGES = re.compile(
    rf"\b(?:pages?|pgs?|pp?)\b\.?\s?({NUMBERS})|\b(?:pages?|pgs?|pp?)\.?\s?(\d{{1,5}})(?![\w:/])",
    re.IGNORECASE,
)
_PLAIN = re.compile(rf"({NUMBERS})(?=\s?(?:[.,;:()\]?]|$|(?:&|and)\s[A-Z]))")
_LAST = re.compile(rf"[,)\s]\s?({NUMBERS})[\s.)]*$")
_ONE = rf"({_NUMBER}(?:\s?[-\u2013]\s?{_NUMBER})?)"
_LABELLED = (
    ("chapter", re.compile(rf"\bchap(?:ter|s|\b)\.?\s?{_ONE}", re.IGNORECASE)),
    ("section", re.compile(rf"\bsec(?:tion|s|\b)\.?\s?{_ONE}", re.IGNORECASE)),
    ("volume", re.compile(rf"\bvol(?:ume|s|\b)\.?\s?{_ONE}", re.IGNORECASE)),
    ("number", re.compile(rf"\bn(?:o|os|umber)\b\.?\s?{_ONE}", re.IGNORECASE)),
)
_IS_YEAR = re.compile(YEAR)
_YEAR_FIRST = re.compile(rf"{YEAR},\s?(?=\w)")
_LOCATOR_LENGTH = 100  # of document.LOCATOR_LENGTH


@dataclass(frozen=True)
class Place:
    start: int
    end: int
    type: str
    value: str


def place_in(words: str, start: int, end: int, may_be_year: bool = True) -> Place | None:
    """Where in the source, as in "45", "p. 45" or "2:09", between these two places."""
    words = undated(words)
    for time in _TIMES.finditer(words, start, end):
        if not BIBLE_BEFORE.search(words[max(0, time.start() - 30) : time.start()]):
            before = _AT.search(words, max(start, time.start() - 12), time.start())
            return _place(before.start() if before else time.start(), time, "time")
    if pages := _PAGES.search(words, start, end):
        return _place(pages.start(), pages, "page", 1 if pages[1] else 2)
    at = start
    while at < end and words[at] in " ,.:;()]":
        at += 1
    if not may_be_year and (year := _YEAR_FIRST.match(words, at, end)):
        at = year.end()  # "Lee, 1950, 45"
    plain = _PLAIN.match(words, at, end)
    if plain and at > start and (may_be_year or not _IS_YEAR.fullmatch(plain[1])):
        return _place(at, plain, "page")
    for kind, expression in _LABELLED:
        if labelled := expression.search(words, start, end):
            return _place(labelled.start(), labelled, kind)
    return None


def last_number(words: str, start: int, end: int) -> Place | None:
    """A page at the very end, whatever stands before it."""
    begin = max(start, end - 150)
    last = _LAST.search(undated(words[:end])[begin:])
    if last is None or _IS_YEAR.fullmatch(last[1]):
        return None
    return _place(begin + last.start(1), last, "page", offset=begin)


def _place(
    start: int, found: re.Match[str], kind: str, group: int = 1, offset: int = 0
) -> Place | None:
    value = found[group].strip()
    if len(value) > _LOCATOR_LENGTH:
        return None
    return Place(start, offset + found.end(group), kind, value)
