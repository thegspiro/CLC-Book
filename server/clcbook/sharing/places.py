"""Where the words that a comment is about stand in the copy that readers get.

A copy counts as one long text, and a place in it is counted in the units of a browser's string,
in which an emoji is two. The page works out the same: web/src/reading/comments/places.ts. Both are
held to shared/reading/places.json.
"""

import re
from bisect import bisect_left, bisect_right
from collections.abc import Callable, Iterable, Iterator
from functools import lru_cache
from itertools import accumulate
from typing import Any

type Block = dict[str, Any]

# Written out, as \s is not the same in Python and in a browser.
_SPACES = re.compile("[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+")
# What takes two units.
_PAIR = re.compile("[\U00010000-\U0010ffff]")
# In characters: words that have fewer are short, and what has to agree on a side for it to hold.
_LONG = 20
_HOLDS = 10


# --- the text


def plain(blocks: Iterable[Block]) -> str:
    """Each paragraph and heading is a line. A footnote is nothing, and so is what is not known."""
    return "\n".join(_lines(blocks))


def _lines(blocks: Iterable[Block]) -> Iterator[str]:
    for block in blocks:
        match block["t"]:
            case "p" | "h":
                yield "".join(_said(run) for run in block["runs"])
            case "quote":
                yield from _lines(block["blocks"])
            case "list":
                for item in block["items"]:
                    yield from _lines(item)


def _said(run: Block) -> str:
    match run["t"]:
        case "text":
            return str(run["s"])
        case "br":
            return "\n"
    return ""


# --- the units


def to_units(text: str, index: int) -> int:
    """Where a character stands, or the end, as a browser counts. ValueError outside the text."""
    if not 0 <= index <= len(text):
        raise ValueError("outside the text")
    return index + bisect_left(_pairs(text), index)


def from_units(text: str, units: int) -> int:
    """The other way round. ValueError outside the text, and in the middle of a character."""
    # Each character that takes two moves all that come after it by one.
    begins = [at + before for before, at in enumerate(_pairs(text))]
    index = units - bisect_left(begins, units)
    if to_units(text, index) != units:
        raise ValueError("in the middle of a character")
    return index


# These three are asked for again with each comment on the same text.
@lru_cache(maxsize=4)
def _pairs(text: str) -> list[int]:
    return [found.start() for found in _PAIR.finditer(text)]


@lru_cache(maxsize=4)
def _evened(text: str) -> str:
    """With one space for each run of white space."""
    return _SPACES.sub(" ", text)


@lru_cache(maxsize=4)
def _taken_out(text: str) -> tuple[list[int], list[int]]:
    """For each longer run of white space: where what follows it stands in the evened text, and
    how many characters were taken out up to there."""
    runs = [found.span() for found in _SPACES.finditer(text) if found.end() - found.start() > 1]
    taken = list(accumulate(end - start - 1 for start, end in runs))
    return [end - so_far for (_, end), so_far in zip(runs, taken, strict=True)], taken


# --- where words stand


def find(text: str, words: str, before: str, after: str, place: int) -> int | None:
    """Where the words stand now, or None if they are nowhere. `place` is where they stood, and
    both are in units.

    Of all places that have them it is the one with the most characters around it that agree with
    `before` and `after`, and of those the nearest to `place`. The text can be another since, so
    `place` may be beyond its end or in the middle of a character.

    Short words are in many places, also inside other words. So they are only where one side holds:
    where it agrees in ten characters, or in all it has if that is less. With nothing on either
    side they have to be the whole text.

    If they are nowhere as they are, all runs of white space count as one space, in all of this.
    """
    found = stand(text, words, before, after, place)
    return None if found is None else to_units(text, found[0])


def stand(text: str, words: str, before: str, after: str, place: int) -> tuple[int, int] | None:
    """The same, with where they begin and end in the text itself, and not in units."""
    if not words:
        return None
    found = _best(text, words, before, after, place, lambda index: to_units(text, index))
    if found is not None:
        return found, found + len(words)

    follow, taken = _taken_out(text)

    def given(index: int) -> int:
        """Where a character of the evened text stands in the text."""
        runs = bisect_right(follow, index)
        return index + (taken[runs - 1] if runs else 0)

    even, around = _evened(words), (_evened(before), _evened(after))
    found = _best(_evened(text), even, *around, place, lambda index: to_units(text, given(index)))
    return None if found is None else (given(found), given(found + len(even)))


def _best(
    text: str, words: str, before: str, after: str, place: int, units: Callable[[int], int]
) -> int | None:
    is_short = len(words) < _LONG
    if is_short and not before and not after:
        return 0 if text == words else None
    if words not in text:
        return None
    # Most often nothing around them has changed, and then no other place can be better.
    unchanged = [at + len(before) for at in _every(text, before + words + after)]
    if unchanged:
        return _nearest(unchanged, place, units)
    # The best place agrees in no fewer characters than the longest agreement on one side alone,
    # so on one of its sides it has at least half of those, and on each what the longest on the
    # other side leaves open. Few places do, and only they are looked at one by one.
    most_before = _most(len(before), lambda count: _last(before, count) + words in text)
    most_after = _most(len(after), lambda count: words + after[:count] in text)
    longest = max(most_before, most_after)
    if not is_short and not longest:
        return _nearest(_every(text, words), place, units)
    half = (longest + 1) // 2
    least_before, least_after = half, half
    if is_short and half < _HOLDS:
        least_before, least_after = min(len(before), _HOLDS), min(len(after), _HOLDS)
    in_order = _agreeing(
        text,
        words,
        before,
        after,
        max(least_before, longest - most_after),
        max(least_after, longest - most_before),
    )
    return _nearest(in_order, place, units) if in_order else None


def _nearest(in_order: list[int], place: int, units: Callable[[int], int]) -> int:
    next_one = bisect_left(in_order, place, key=units)
    return min(in_order[max(next_one - 1, 0) : next_one + 1], key=lambda at: abs(units(at) - place))


def _agreeing(
    text: str, words: str, before: str, after: str, least_before: int, least_after: int
) -> list[int]:
    """Of the places where one side agrees in at least so many characters, those with the most
    around them that agree."""
    places: set[int] = set()
    if 0 < least_before <= len(before):
        beside = _last(before, least_before)
        places.update(at + least_before for at in _every(text, beside + words))
    if 0 < least_after <= len(after):
        places.update(_every(text, words + after[:least_after]))

    backward = before[::-1]  # they are read away from the words

    def agreement(at: int) -> int:
        end = at + len(words)
        there = text[max(at - len(before), 0) : at]
        return _alike(backward, there[::-1]) + _alike(after, text[end : end + len(after)])

    agreements = {at: agreement(at) for at in places}
    most = max(agreements.values(), default=0)
    return sorted(at for at, count in agreements.items() if count == most)


def _last(words: str, count: int) -> str:
    return words[len(words) - count :]


def _most(limit: int, is_so: Callable[[int], bool]) -> int:
    """The highest count up to this limit for which it is so. It is for 0, and for all below one
    for which it is."""
    if is_so(limit):
        return limit
    return bisect_left(range(limit), True, key=lambda count: not is_so(count)) - 1


def _every(text: str, words: str) -> list[int]:
    """Each place that has them, also where two of these overlap."""
    found = []
    at = text.find(words)
    while at >= 0:
        found.append(at)
        at = text.find(words, at + 1)
    return found


def _alike(one: str, other: str) -> int:
    """How many characters they have in common before the first that differs."""
    for count, (mine, theirs) in enumerate(zip(one, other, strict=False)):
        if mine != theirs:
            return count
    return min(len(one), len(other))
