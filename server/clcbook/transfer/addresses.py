"""Addresses on the web, and DOIs, among other words."""

import re
from dataclasses import dataclass

_ADDRESS = re.compile(
    r"https?://[^\s<>\"\u201c\u201d/?#][^\s<>\"\u201c\u201d]*"
    r"|(?<![\w@.-])(?:[a-z0-9-]{1,63}\.){1,4}(?:com|org|net|edu|gov|info|church|tv|us|co\.uk)\b"
    r"(?!@)(?:/[^\s<>\"\u201c\u201d]*)?",
    re.IGNORECASE,
)
_DOI = re.compile(r"^(?:https?://)?(?:dx\.)?doi\.org/(10\.\d{4,9}/.+)$", re.IGNORECASE)
_BARE_DOI = re.compile(r"\bdoi:?\s?(10\.\d{4,9}/[^\s<>\"\u201d]+)", re.IGNORECASE)


@dataclass(frozen=True)
class Address:
    start: int
    end: int
    field: str
    value: str


def addresses_in(words: str) -> list[Address]:
    found = []
    for each in _BARE_DOI.finditer(words):
        end = _address_end(words, *each.span(1))
        found.append(Address(each.start(), end, "DOI", words[each.start(1) : end]))
    for each in _ADDRESS.finditer(words):
        end = _address_end(words, *each.span())
        value = words[each.start() : end]
        if doi := _DOI.match(value):
            found.append(Address(each.start(), end, "DOI", doi[1]))
        else:
            # One typed without its beginning would lead nowhere.
            value = value if "://" in value[:8] else f"http://{value}"
            found.append(Address(each.start(), end, "URL", value))
    return sorted(found, key=lambda each: each.start)


def _address_end(words: str, start: int, end: int) -> int:
    """Without the signs of the sentence around it. A bracket that it opened itself stays."""
    opened = words.count("(", start, end) - words.count(")", start, end)
    while end > start + 1 and words[end - 1] in ".,;:)]'\u2019!?":
        if words[end - 1] == ")":
            if opened >= 0:
                break
            opened += 1
        end -= 1
    return end
