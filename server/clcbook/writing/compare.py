"""How much of one text is missing from another, to tell what would be lost with it.

What is only in another place, or looks otherwise, is not missing. So the texts are compared as
bags: first of whole paragraphs, then of the words in those that differ. The answer is rough, and
quick for the longest texts, whatever is in them.
"""

import re
from collections import Counter

from clcbook.writing.document import Block, Doc, plain_text, private_marks, textblocks

_BETWEEN = re.compile(r"[\s.,;:!?\"'()\[\]\u2010-\u2027\u3000-\u3002\uff01-\uff1f]+")
# Longer than nearly all words, so it is from a script that puts no spaces between them. That is
# compared by pairs of characters, or one change in it would make all of it new.
_LONG = 30


def missing(old: Doc, new: Doc) -> int:
    """About how many characters of the old text are nowhere in the new one, with its notes."""
    before, after = _trim(old["content"], new["content"])
    lines, others = _lines(before), _lines(after)
    first, second = _trim(
        "\n".join((lines - others).elements()), "\n".join((others - lines).elements())
    )
    words, pairs = _count(first)
    if not words and not pairs:
        return 0
    other_words, other_pairs = _count(second)
    gone = words - other_words
    return (
        sum((len(word) + 1) * count for word, count in gone.items()) + (pairs - other_pairs).total()
    )


def _trim[T: (str, list[Block])](first: T, second: T) -> tuple[T, T]:
    """Both without what they begin and end with in common."""
    start = _common(first, second, from_end=False)
    first, second = first[start:], second[start:]
    end = _common(first, second, from_end=True)
    return first[: len(first) - end], second[: len(second) - end]


def _common[T: (str, list[Block])](first: T, second: T, *, from_end: bool) -> int:
    """How long that is. By halves, since comparing two slices is far quicker than a loop."""
    low, high = 0, min(len(first), len(second))
    while low < high:
        middle = (low + high + 1) // 2
        if from_end:
            same = (
                first[len(first) - middle : len(first) - low]
                == (second[len(second) - middle : len(second) - low])
            )
        else:
            same = first[low:middle] == second[low:middle]
        if same:
            low = middle
        else:
            high = middle - 1
    return low


def _lines(blocks: list[Block]) -> Counter[str]:
    """The paragraphs and headings, and each note once."""
    found = Counter(
        plain_text(textblock.get("content", []), "\n")
        for block in blocks
        for textblock in textblocks(block)
    )
    found.update(block["attrs"]["note"] for block in blocks if block["type"] == "heading")
    found.update({attrs["id"]: attrs["note"] for _, attrs in private_marks(blocks)}.values())
    del found[""]
    return found


def _count(text: str) -> tuple[Counter[str], Counter[str]]:
    """Its words, and the pairs of characters in what is too long for a word."""
    words: Counter[str] = Counter()
    pairs: Counter[str] = Counter()
    for word in _BETWEEN.split(text):
        if len(word) > _LONG:
            pairs.update(word[index : index + 2] for index in range(len(word)))
        elif word:
            words[word] += 1
    return words, pairs
