"""Tells words of one's own from words that cite something."""

import re

from clcbook.transfer.names import words_of

_OWN_PAGE = re.compile(
    r"^\W*(?:please\s)?(?:see|refer to|turn to|read more|more)\b([^.;\"\u201c]{0,100}?)[\s(]"
    r"(?:pages?|pgs?|pp?|chapters?|chap|footnotes?|notes?)\b\.?\s?(?:[\d#_]|[ivxl]+\b)",
    re.IGNORECASE,
)
_ABOUT = re.compile(r"\b(?:about|of|on|for)\s")


def sends_to_this_book(words: str) -> bool:
    """Whether it only says "see page 45", with no name of another work before the page."""
    found = _OWN_PAGE.match(words)
    if not found:
        return False
    return found[1].islower() or not found[1].strip(" ,") or _ABOUT.search(found[1]) is not None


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
