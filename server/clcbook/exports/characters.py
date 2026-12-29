"""Which characters the fonts of a look cannot print.

Typst prints an empty box for such a character and says nothing about it.
"""

import unicodedata
from collections.abc import Iterable
from functools import cache
from itertools import chain, pairwise

from fontTools.ttLib import TTFont

from clcbook.exports.looks import LOOKS

# They print nothing by themselves: joiners, marks of direction, and variation selectors.
_INVISIBLE = frozenset(
    chr(code)
    for first, last in (
        (0xAD, 0xAD),
        (0x34F, 0x34F),
        (0x61C, 0x61C),
        (0x200B, 0x200F),
        (0x202A, 0x202E),
        (0x2060, 0x206F),
        (0xFE00, 0xFE0F),
        (0xFEFF, 0xFEFF),
        (0xE0100, 0xE01EF),
    )
    for code in range(first, last + 1)
)
_CONTROL_SPACES = frozenset("\t\n\v\f\r\x85")
_OGHAM_SPACE = "\u1680"  # the one space that is a stroke
_NO_BREAK_HYPHEN, _HYPHEN = "\u2011", "\u2010"


@cache
def _has(look: str) -> frozenset[str]:
    """The characters that are in an upright font of the look.

    Where the italics lack one of them, the templates print it upright.
    """
    codes: set[int] = set()
    for path in LOOKS[look].fonts:
        if "Italic" not in path.name:
            with TTFont(path, lazy=True) as font:
                codes.update(font.getBestCmap())
    return frozenset(map(chr, codes))


def _prints(char: str, before: str, has: frozenset[str]) -> bool:
    if char in has or char in _INVISIBLE or char in _CONTROL_SPACES:
        return True
    if unicodedata.category(char).startswith("Z") and char != _OGHAM_SPACE:
        return True
    # Typst looks for a stand-in in the same three ways.
    if char == _NO_BREAK_HYPHEN:
        return _HYPHEN in has
    apart = unicodedata.normalize("NFD", char)
    if apart != char and has.issuperset(apart):  # a letter with its accent
        return True
    # An accent that was typed by itself, after its letter.
    joined = unicodedata.normalize("NFC", before + char)
    return before != "" and len(joined) == 1 and joined in has


def missing(look: str, words: Iterable[str]) -> list[str]:
    """The characters that no font of the look has, each once, in the order of the words."""
    has = _has(look)
    found: dict[str, None] = {}  # which keeps the order
    for text in words:
        # Most texts have none, and this tells it fast.
        if has.issuperset(text):
            continue
        for before, char in pairwise(chain([""], text)):
            if char not in found and not _prints(char, before, has):
                found[char] = None
    return list(found)
