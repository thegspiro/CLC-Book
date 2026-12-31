"""Finding words in all texts and transcripts at once.

MySQL looks which files have them, in the whole text of each as it is compared (folding.py). Where
that is, and what stands around it, is then looked up only in the parts that are shown.
"""

import unicodedata
from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import func, literal, select
from sqlalchemy.orm import Session

from clcbook.attached.folding import seek, sought
from clcbook.models import Source, SourceFile, SourcePart
from clcbook.writing.find import browser_length

LEAST = 2  # letters
MOST = 200  # places that are shown
MOST_OF_ONE = 10  # of one file, unless only that one is asked for
AROUND = 90  # characters on each side
# A line of a transcript is a few words, so what is around is in the ones beside it.
_BESIDE = 3
# So much of what is around is looked at: a part can have millions of characters.
_NEAR = 1_000


@dataclass(frozen=True)
class Match:
    """`start` and `end` are in the words of part `n`, as the browser counts. One that goes on in
    the next part ends there with this one, and `last` is the part that it ends in."""

    n: int
    last: int
    start: int
    end: int
    starts_ms: int | None
    ends_ms: int | None  # of the line that it ends in
    before: str
    words: str
    after: str


@dataclass(frozen=True)
class InFile:
    file_id: int
    count: int
    matches: list[Match]


@dataclass(frozen=True)
class Found:
    total: int
    files: list[InFile]


def find(db: Session, words: str, source_id: int | None, file_id: int | None) -> Found:
    wanted = sought(words)
    if len(wanted) < LEAST:
        return Found(0, [])
    # Both sides are compared by their bytes, as the column is.
    needle = literal(wanted)
    text = func.coalesce(SourceFile.sought, "")
    count = (func.char_length(text) - func.char_length(func.replace(text, needle, ""))) / len(
        wanted
    )
    rows = (
        select(SourceFile.id, count)
        .join(Source, Source.id == SourceFile.source_id)
        .where(SourceFile.removed_at.is_(None), Source.removed_at.is_(None))
        .where(func.instr(text, needle) > 0)
        .order_by(SourceFile.source_id, SourceFile.id)
    )
    if source_id is not None:
        rows = rows.where(SourceFile.source_id == source_id)
    if file_id is not None:
        rows = rows.where(SourceFile.id == file_id)
    counts = [(one, int(number)) for one, number in db.execute(rows)]
    left = MOST
    files = []
    for one, number in counts:
        most = min(left, MOST if file_id is not None else MOST_OF_ONE)
        matches = _in_file(db, one, wanted, most) if most > 0 else []
        left -= len(matches)
        files.append(InFile(one, number, matches))
    return Found(sum(number for _, number in counts), files)


def _in_file(db: Session, file_id: int, wanted: str, most: int) -> list[Match]:
    text = db.scalar(select(SourceFile.sought).where(SourceFile.id == file_id)) or ""
    places: list[int] = []
    at = text.find(wanted)
    while at >= 0 and len(places) < most:
        places.append(at)
        at = text.find(wanted, at + len(wanted))
    rows = select(SourcePart.begins).where(SourcePart.file_id == file_id).order_by(SourcePart.n)
    begins = list(db.scalars(rows))
    spans = [(at, _part_at(begins, at), _part_at(begins, at + len(wanted) - 1)) for at in places]
    needed = {
        n
        for _, first, last in spans
        for n in range(max(first - _BESIDE, 0), min(last + _BESIDE + 1, len(begins)))
    }
    parts = {
        part.n: part
        for part in db.scalars(
            select(SourcePart).where(SourcePart.file_id == file_id, SourcePart.n.in_(needed))
        )
    }
    # Once for each part, which can have many of them.
    places_in = {
        n: seek(parts[n].words)[1] for n in {n for _, first, last in spans for n in (first, last)}
    }
    return [
        _match(parts, places_in, begins, at, len(wanted), first, last) for at, first, last in spans
    ]


def _part_at(begins: Sequence[int], at: int) -> int:
    """Which part has this character. The space between two belongs to the one before."""
    return bisect_right(begins, at) - 1


def _match(
    parts: dict[int, SourcePart],
    places_in: dict[int, list[int]],
    begins: Sequence[int],
    at: int,
    length: int,
    first: int,
    last: int,
) -> Match:
    part = parts[first]
    places = places_in[first]
    start = _place(places, at - begins[first], part.words)
    if last == first:
        end = _end(places, at - begins[first] + length - 1, part.words)
        said, rest = part.words[start:end], part.words[end : end + _NEAR]
    else:
        end = len(part.words)
        places = places_in[last]
        ends = _end(places, at - begins[last] + length - 1, parts[last].words)
        between = [parts[n].words for n in range(first + 1, last)]
        said = " ".join([part.words[start:], *between, parts[last].words[:ends]])
        rest = parts[last].words[ends : ends + _NEAR]
    earlier = [parts[n].words[-_NEAR:] for n in range(first - _BESIDE, first) if n in parts]
    later = [parts[n].words[:_NEAR] for n in range(last + 1, last + _BESIDE + 1) if n in parts]
    return Match(
        n=first,
        last=last,
        start=browser_length(part.words[:start]),
        end=browser_length(part.words[:end]),
        starts_ms=part.starts_ms,
        ends_ms=parts[last].ends_ms,
        before=_before(_line([*earlier, part.words[max(start - _NEAR, 0) : start]])),
        words=" ".join(said.split()),
        after=_after(_line([rest, *later])),
    )


def _place(places: list[int], at: int, words: str) -> int:
    return places[at] if at < len(places) else len(words)


def _end(places: list[int], at: int, words: str) -> int:
    """After this character. An accent that is a character of its own belongs to it."""
    end = places[at] + 1 if at < len(places) else len(words)
    while end < len(words) and unicodedata.category(words[end])[0] == "M":
        end += 1
    return end


def _line(pieces: list[str]) -> str:
    """All of it in one line. Whether there is a space at an end is kept."""
    joined = " ".join(pieces)
    line = " ".join(joined.split())
    if not line:
        return ""
    return " " * joined[0].isspace() + line + " " * joined[-1].isspace()


def _before(line: str) -> str:
    return line if len(line) <= AROUND else "\u2026" + line[-AROUND:].partition(" ")[2]


def _after(line: str) -> str:
    return line if len(line) <= AROUND else line[:AROUND].rpartition(" ")[0] + "\u2026"
