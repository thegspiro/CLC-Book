"""Dates as people type them, in the form in which a source has them."""

import re
from dataclasses import dataclass

from clcbook.sources.fields import FieldsError, Json, clean

_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_MONTH = (
    r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|"
    r"Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b\.?"
)
_SEASONS = {"spring": 1, "summer": 2, "autumn": 3, "fall": 3, "winter": 4}
_TH = r"(?:st|nd|rd|th)?"
YEAR = r"(?:1[5-9]|20)\d\d"
DATE = re.compile(
    r"(?:\b(?:Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day,?\s)?(?:"
    rf"\b(?P<m1>{_MONTH})\s?(?P<d1>\d{{1,2}}){_TH}(?:\s?[-\u2013]\s?(?P<to>\d{{1,2}}){_TH})?"
    rf"(?:\s?,\s?|\s)(?P<y1>{YEAR})\b"
    rf"|\b(?P<d2>\d{{1,2}}){_TH}\s(?:of\s)?(?P<m2>{_MONTH})\s?,?\s?(?P<y2>{YEAR})\b"
    rf"|\b(?P<m3>{_MONTH})(?:\s?[-\u2013/]\s?(?P<m4>{_MONTH}))?\s?,?\s?(?P<y3>{YEAR})\b"
    rf"|\b(?P<season>spring|summer|autumn|fall|winter)\s?,?\s?(?P<y4>{YEAR})\b"
    rf"|(?<![\d/-])(?P<y5>{YEAR})-(?P<m5>\d\d)-(?P<d5>\d\d)(?![\d-])"
    r"|(?<![\d/])(?P<figures>\d{1,2}/\d{1,2}/(?:\d{4}|\d\d))(?![\d/]))",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Dated:
    start: int
    end: int
    value: Json


def dates_in(words: str) -> list[Dated]:
    """The dates that say more than a year."""
    return [Dated(*found.span(), date_of(found)) for found in DATE.finditer(words)]


def date_of(found: re.Match[str]) -> Json:
    if found["figures"]:
        value: Json = {"literal": found["figures"]}  # May 4 or April 5: only its writer knows
        first, second, year = map(int, found["figures"].split("/"))
        if year > 99 and second > 12:
            value = {"date-parts": [[year, first, second]]}
        elif year > 99 and first > 12:
            value = {"date-parts": [[year, second, first]]}
    elif found["season"]:
        value = {"date-parts": [[int(found["y4"])]], "season": _SEASONS[found["season"].lower()]}
    elif found["m1"]:
        month, year = _month(found["m1"]), int(found["y1"])
        days = [int(day) for day in (found["d1"], found["to"]) if day]
        value = {"date-parts": [[year, month, day] for day in days]}
    elif found["m2"]:
        value = {"date-parts": [[int(found["y2"]), _month(found["m2"]), int(found["d2"])]]}
    elif found["m3"]:
        months = [_month(month) for month in (found["m3"], found["m4"]) if month]
        value = {"date-parts": [[int(found["y3"]), month] for month in months]}
    else:
        value = {"date-parts": [[int(found["y5"]), int(found["m5"]), int(found["d5"])]]}
    try:
        clean("other", {"title": "-", "issued": value})
    except FieldsError:
        return {"literal": found[0]}  # there is no such day
    return value


def _month(name: str) -> int:
    return _MONTHS.index(name[:3].lower()) + 1


def undated(words: str) -> str:
    """The 4 of "May 4, 1950" is no page, nor is it the end of one."""
    return DATE.sub(lambda date: "\0" * len(date[0]), words)
