"""How much of one text is missing from another, to tell what would be lost with it.

What is only in another place, or looks otherwise, is not missing. So the texts are compared as
bags: first of whole paragraphs, then of pairs of neighboring words in those that differ. The
answer is rough, and quick for the longest texts, whatever is in them.
"""

import re
from collections import Counter

from clcbook.writing.document import (
    Block,
    Doc,
    notes,
    photo_blocks,
    plain_text,
    private_marks,
    textblocks,
    typed_in,
)

# What is written without spaces: Chinese, Japanese, Thai, Lao, Burmese, and Khmer.
_UNSPACED = (
    r"\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff"
    r"\U00020000-\U0003ffff"
)
_BETWEEN = r"\s.,;:!?\"'()\[\]\u2010-\u2027\u3000-\u3002\uff01-\uff1f"
_RUNS = re.compile(rf"([{_UNSPACED}]+)|[^{_BETWEEN}{_UNSPACED}]+")
# Longer than nearly all words, so it is taken as written without spaces too.
_LONG = 30
_TOGETHER = 4  # characters
# With more of all this than so many characters, each run of it is taken as one word. A picture
# that was pasted as letters would otherwise hold up its save for many seconds.
_MOST = 300_000


def missing(old: Doc, new: Doc) -> int:
    """About how many characters of the old text are nowhere in the new one, with its notes."""
    before, after = _trim(old["content"], new["content"])
    lines, others = _lines(before), _lines(after)
    first, second = _trim(
        "\n".join((lines - others).elements()), "\n".join((others - lines).elements())
    )
    # The same for both, or nothing in one would be found in the other.
    whole = _unspaced(first) > _MOST or _unspaced(second) > _MOST
    pieces = _pieces(first, whole)
    if not pieces:
        return 0
    other_pieces = _pieces(second, whole)
    gone = pieces - other_pieces
    # The first word has none before it, so it is looked for by itself.
    alone = next(iter(pieces))
    if alone in gone and any(piece.endswith(alone) for piece in other_pieces):
        del gone[alone]
    # The word that a piece adds comes after its space. Without a space, it adds one character.
    return sum(
        (len(piece) - piece.index(" ") if " " in piece else 1) * count
        for piece, count in gone.items()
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
    """The paragraphs and headings, each note to self once, and what is in each footnote, and each
    photo with its own caption."""
    found = Counter(
        plain_text(textblock.get("content", []), "\n")
        for block in blocks
        for textblock in textblocks(block)
    )
    found.update(block["attrs"]["note"] for block in blocks if block["type"] == "heading")
    found.update({attrs["id"]: attrs["note"] for _, attrs in private_marks(blocks)}.values())
    for note in notes(blocks):
        found[typed_in(note)] += 1
        # Nobody typed these, but to mark a place or to choose a source is work too.
        if note["type"] == "sourceNeeded":
            found["source needed"] += 1
            continue
        if note["attrs"]["unsure"]:
            found["unsure"] += 1
        for part in note["attrs"]["parts"]:
            if part["type"] == "source":
                where = part["locator"]["type"] if part["locator"] else ""
                found[f"source {part['source_id']} {where}"] += 1
    for block in photo_blocks(blocks):
        found[plain_text(block["attrs"]["caption"] or [], "\n")] += 1
        found[f"photo {block['attrs']['photo_id']}"] += 1
    del found[""]
    return found


def _unspaced(text: str) -> int:
    """How many characters are written without spaces."""
    return sum(len(run[0]) for run in _RUNS.finditer(text) if run[1] or len(run[0]) > _LONG)


def _pieces(text: str, whole: bool) -> Counter[str]:
    """Each word with the one before it, and each character of what has no spaces with the three
    before it.

    Not each by itself: any long text has most of the common words of another one on the same
    subject, and would seem to hold what is only in that. With `whole`, what has no spaces is
    not divided.
    """
    found: Counter[str] = Counter()
    last = ""
    for run in _RUNS.finditer(text):
        word = run[0]
        if whole and len(word) > _LONG:
            found[f" {word}"] += 1  # the same after any other word
            last = word
        elif not whole and (run[1] or len(word) > _LONG):
            found.update(word[max(0, end - _TOGETHER) : end] for end in range(1, len(word) + 1))
            last = word[-1]
        else:
            found[f"{last} {word}"] += 1
            last = word
    return found
