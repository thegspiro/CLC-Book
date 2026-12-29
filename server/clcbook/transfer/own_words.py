"""Tells words of one's own from words that cite something."""

import re

from clcbook.transfer.names import words_of
from clcbook.transfer.places import place_in

_OWN_PAGE = re.compile(
    r"^\W*(?:please\s)?(?:see|refer to|turn to|read more|more)\b([^.;\"\u201c]{0,100}?)[\s(]"
    r"(?:pages?|pgs?|pp?|chapters?|chap|footnotes?|notes?)\b\.?\s?(?:[\d#_]|[ivxl]+\b)",
    re.IGNORECASE,
)
# "See page (Topic)", whose number is still to come.
_NO_NUMBER = re.compile(
    r"^\W*(?:please\s)?see\s(?:pages?|chapters?)\b\W*(?:[(\[][^()\[\]]{0,200}[)\]])?\W*$",
    re.IGNORECASE,
)
_ABOUT = re.compile(r"\b(?:about|of|on|for)\s")


# "You can read more about this on page 130", or "Chapter 8 goes into more detail".
_TOLD_THERE = re.compile(
    r"\b(?:(?:read|find|learn|see|hear)\s(?:more\s)?(?:about|more|on)|"
    r"(?:is|are|was|were)\s(?:[a-z]+\s){0,3}"
    r"(?:described|discussed|explained|covered|told|shown|mentioned|found|treated))\b"
    r"([^.;\"\u201c]{0,100}?)\s(?:on|in|at)\s(?:pages?|pgs?|pp?|chapters?|chap)\b\.?\s?[\d#_]+"
    r"(?:\s?[-\u2013]\s?\d+)?"
    r"|(?:^|[.!?]\s)(?:page|chapter|section)\s\d+\s(?!(?:of|in|and|to|on|by)\b)[a-z]+",
    re.IGNORECASE,
)
_IN_A_NAME = re.compile(r"\b(?:in|by)\s[A-Z]")
_PAGE = re.compile(r",\s?(?!(?:1[5-9]|20)\d\d\b)\d{1,4}(?:\W*$|\s?[:;.(]\s)")


def sends_to_this_book(words: str) -> bool:
    """Whether it only says "see page 45", with no name of another work before the page."""
    if _NO_NUMBER.match(words):
        return True
    if found := _OWN_PAGE.match(words):
        between = found[1]
        return between.islower() or not between.strip(" ,") or _ABOUT.search(between) is not None
    if not (told := _TOLD_THERE.search(words)) or _IN_A_NAME.search(told[1] or ""):
        return False
    rest = f"{words[: told.start()]}. {words[told.end() :]}"
    return not re.search(r"[_\"\u201c\u201d]", rest) and not has_page(rest)


# What a writer still has to do: "(Find)", or "(Verify the year)".
TO_DO = re.compile(
    r"[(\[]\s?(?:find|verify|check|cite|confirm|look up|add)\b[^()\[\]]{0,80}[)\]]", re.IGNORECASE
)
_ONLY_TO_DO = re.compile(r"\W*(?:find|verify|check|cite|confirm|look up)\b[^,\d/]{0,80}", re.I)


def is_to_do(words: str) -> bool:
    """Whether it says only that something is still to be found."""
    return _ONLY_TO_DO.fullmatch(words) is not None


def has_page(words: str) -> bool:
    """Whether a page or a time stands in it, as in a citation."""
    return _PAGE.search(words) is not None or place_in(words, 0, len(words)) is not None


CITING = words_of(
    "a an and at by for from in of on the to with or as is ed eds edited edition trans vol no pp "
    "pg pgs page pages accessed retrieved online available interview letter email message sermon "
    "talk author minutes bulletin newsletter chap chapter sec section van von de der la le du op "
    "cit loc conversation discussion"
)


def lowercase_words(words: str) -> int:
    """How many words are neither names nor of the kind that a citation is made of."""
    return sum(
        word.isalpha() and word.islower() and len(word) > 1 and word not in CITING
        for word in re.findall(r"[^\W\d_]+", words)
    )
