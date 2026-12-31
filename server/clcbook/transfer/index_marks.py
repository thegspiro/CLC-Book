"""What the marks for the index in a Word file become: records, and tags in the texts of today.

A mark stands after the words that it is about, and says only where that was in the file. So the
words are looked for twice: in the text as it came in, before the mark, and then in the texts as
they are now, wherever that line has gone. A line that cannot be told for certain gets no tag, and
the screen says so.

Nothing is stored of this but the records and the tags themselves. A place that has a tag for that
record with that subheading is done, so all of it may be asked for again.
"""

import re
import unicodedata
from bisect import bisect_right
from collections import Counter
from collections.abc import Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.errors import ApiError
from clcbook.models import Import, Piece, PieceVersion, Place, Subject, VersionReason
from clcbook.subjects import store as subjects
from clcbook.subjects.names import spoken, turned
from clcbook.transfer import marks_again, store
from clcbook.word.model import Book, IndexMark
from clcbook.word.model import Piece as Found
from clcbook.writing import find
from clcbook.writing.document import EMPTY, MAX_TAGS, SUBHEADING_LENGTH, TAG, Doc
from clcbook.writing.find import fold
from clcbook.writing.hidden import holder_of
from clcbook.writing.mentions import Mention, Names, Tagging, can_have_tags, in_use
from clcbook.writing.outline import FROM_WORD, Outline

NEAR = 60  # a name that ends so many characters before the mark is what it is about
AROUND = 40  # characters on each side by which a place is known in a line that was changed
LEAST = 20  # so many must be there in all, as a few words can stand anywhere

# Why a place gets no tag:
#   title    it stood in the title of a chapter, where no tag can be
#   start    no word stands before it
#   other    of the name only a part of the name of another is there
#   passage  it is about a passage, and where that ends is not known
#   trash    the chapter is in the trash
#   gone     its line is not there any more, or there are several like it
Why = Literal["title", "start", "other", "passage", "trash", "gone"]


# --- what a mark is about

_WORDS = re.compile(r"[\w\u0300-\u036f]+(?:['\u2019-][\w\u0300-\u036f]+)*")
_OWNER = re.compile(r"['\u2019]s\Z")
_NOTHING_BETWEEN = re.compile(r"[\s\"'\u2018\u201c(\[]*")


@dataclass(frozen=True)
class Said:
    """The words in a line that a mark is about. If the name is not there, it is another word."""

    start: int
    end: int
    is_name: bool = True


def _family(name: str) -> str:
    return turned(spoken(name)).split(",")[0]


@lru_cache(maxsize=4096)
def _ways(entry: str) -> tuple[tuple[Names, Names], tuple[Names, Names]]:
    """The whole entry, either way round, and then its last name and the last word of that, or the
    last word of what is no name. Each as it is, and in small letters, as an entry is often written
    with a capital that the text does not have."""
    whole = [entry, turned(spoken(entry))]
    last = [_family(entry), *_family(entry).split()[-1:]]

    def both(names: list[str]) -> tuple[Names, Names]:
        return Names({0: names}, {}), Names({0: [name.lower() for name in names]}, {})

    return both(whole), both(last)


def _nearest(
    names: Names, words: str, offset: int, others: Collection[tuple[int, int]] = ()
) -> tuple[int, int] | None:
    """The place of a name that is nearest to the mark: before it, or beginning right at it."""
    near: list[tuple[int, int, tuple[int, int]]] = []
    for _, spots in names.places(words):
        for start, end in spots:
            if any(
                first <= start and end <= last and last - first > end - start
                for first, last in others
            ):
                continue
            if start < offset:
                if offset <= end + NEAR:
                    near.append((max(offset - end, 0), 0, (start, end)))
            elif _NOTHING_BETWEEN.fullmatch(words, offset, start):
                near.append((start - offset, 1, (start, end)))
    return min(near)[2] if near else None


def about(
    words: str,
    entry: str,
    offset: int,
    others: Collection[tuple[int, int]] = (),
    *,
    only_name: bool = False,
) -> Said | Why:
    """What a mark for this entry at this place is about: its name, or else its last name, shortly
    before it or right at it, and else the one word before it. `others` are the places where other
    names stand. A last name that is a part of one of these is not meant."""
    whole, last = _ways(entry)
    for names, taken in ((whole, ()), (last, others)):
        for way in names:
            spot = _nearest(way, words, offset, taken)
            if spot is not None:
                return Said(*spot)
    if others and any(_nearest(way, words, offset) for way in last):
        return "other"
    before = _word_before(words, offset)
    return "start" if only_name or before is None else before


def _word_before(words: str, offset: int) -> Said | None:
    before = [found for found in _WORDS.finditer(words) if found.start() < offset]
    if not before:
        return None
    start, end = before[-1].span()
    return Said(start, end - len("'s") * bool(_OWNER.search(words, start, end)), is_name=False)


# --- where that is now


@dataclass(frozen=True)
class Row:
    """A line in which a tag can stand, with the number that it has in find.lines()."""

    number: int
    line: find.Line

    @property
    def words(self) -> str:
        return self.line.words

    @property
    def is_note(self) -> bool:
        return self.line.note_id is not None


@dataclass(frozen=True)
class Spot:
    """Words in a line."""

    line: Row
    start: int
    end: int

    @property
    def words(self) -> str:
        return self.line.words[self.start : self.end]


class Unsure:
    """There are several places that it could be."""


UNSURE = Unsure()


class Text:
    """The lines of a text, to be looked for by their words. The words of footnotes are apart."""

    def __init__(self, doc: Doc) -> None:
        every = enumerate(find.lines({"title": ""}, doc))
        self.lines = [Row(number, line) for number, line in every if can_have_tags(line)]
        self._by_words: dict[tuple[bool, str], list[Row]] = {}
        for row in self.lines:
            self._by_words.setdefault((row.is_note, row.words), []).append(row)
        # All in one, with a sign between them that no text can have.
        self._rows = {kind: [r for r in self.lines if r.is_note == kind] for kind in (False, True)}
        self._joined = {kind: "\0".join(r.words for r in rows) for kind, rows in self._rows.items()}
        self._starts: dict[bool, list[int]] = {}
        for kind, rows in self._rows.items():
            at, starts = 0, []
            for row in rows:
                starts.append(at)
                at += len(row.words) + 1
            self._starts[kind] = starts

    def words(self) -> list[str]:
        """Without the footnotes, as those are others once they are confirmed."""
        return [row.words for row in self._rows[False]]

    def alike(self, row: Row) -> list[Row]:
        """The lines with the same words."""
        return self._by_words.get((row.is_note, row.words), [])

    def having(self, words: str, is_note: bool) -> list[tuple[Row, int]]:
        """Where these words begin."""
        joined, starts = self._joined[is_note], self._starts[is_note]
        found = []
        at = joined.find(words)
        while at >= 0:
            index = bisect_right(starts, at) - 1
            found.append((self._rows[is_note][index], at - starts[index]))
            at = joined.find(words, at + 1)
        return found


def _is_enough(words: str, spot: Spot) -> bool:
    return len(words) - (spot.end - spot.start) >= LEAST


def _around(spot: Spot) -> tuple[str, int]:
    """The words with those on each side, and how many of these are before them."""
    start = max(spot.start - AROUND, 0)
    return spot.line.words[start : spot.end + AROUND], spot.start - start


def _moved(spot: Spot, row: Row, start: int) -> Spot:
    return Spot(row, start, start + spot.end - spot.start)


def where_now(spot: Spot, was: Text, now: Text) -> Spot | Unsure | None:
    """The same words in the text that this one has become. None if the line is not in it."""
    alike = now.alike(spot.line)
    if spot.line.is_note:
        same = [row for row in alike if row.line.note_id == spot.line.line.note_id]
        alike = same if len(same) == 1 else alike
        if len(same) == 1:
            return _moved(spot, same[0], spot.start)
    if alike:
        before = was.alike(spot.line)
        if len(before) != len(alike):
            return UNSURE
        return _moved(spot, alike[before.index(spot.line)], spot.start)
    words, first = _around(spot)
    if not _is_enough(words, spot):
        return None
    having = now.having(words, spot.line.is_note)
    if not having:
        return None
    if len(having) > 1 or len(was.having(words, spot.line.is_note)) > 1:
        return UNSURE
    [(row, at)] = having
    return _moved(spot, row, at + first)


# --- the names in the file


@dataclass
class Name:
    """An entry of the index in Word, with all that was marked for it."""

    name: str = ""
    marks: list[tuple[int, IndexMark]] = field(default_factory=list)  # with their piece
    sees: list[str] = field(default_factory=list)  # the names that lead to it
    lost: list[str] = field(default_factory=list)  # those with a subheading, which none can have
    also: list[str] = field(default_factory=list)  # what it leads to beside its own places


def _one_line(words: str) -> str:
    kept = "".join(
        " " if unicodedata.category(one) in ("Cc", "Cs", "Zl", "Zp") else one for one in words
    )
    return " ".join(kept.split())


def _key(name: str) -> str:
    """The same for "Avery, Thomas" and "Thomas Avery". "Grace" and "grace" can be two."""
    return fold(spoken(name), True)[0]


def _alike(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


def names_in(book: Book, known: Collection[str] = ()) -> list[Name]:
    """By the alphabet. `known` are the names of the records, as _key() has them."""
    found: dict[str, Name] = {}
    ways: dict[str, Counter[str]] = {}
    sees: list[tuple[str, IndexMark]] = []

    def named(name: str) -> Name:
        key = _key(name)
        ways.setdefault(key, Counter())[name] += 1
        return found.setdefault(key, Name())

    for index, piece in enumerate(book.pieces):
        for mark in piece.index_marks:
            entry = _one_line(mark.entry)
            if not entry:
                continue
            sub = _one_line(mark.sub)[:SUBHEADING_LENGTH].strip()
            clean = replace(mark, entry=entry, sub=sub, see=_one_line(mark.see))
            if clean.see:
                sees.append((entry, clean))
            else:
                named(entry).marks.append((index, clean))
    own = set(found)
    for entry, mark in _each_see(sees, {*own, *known}):
        if not mark.sub and (mark.also or _key(entry) in own):
            # A name of its own is no other name of what it leads to.
            here = named(entry)
            if _key(mark.see) != _key(entry) and mark.see not in here.also:
                here.also.append(mark.see)
            continue
        # It can lead to a subheading of another.
        main = mark.see if _key(mark.see) in found else mark.see.split(":")[0].strip()
        if not main:
            continue
        leads_to = named(main)
        kept, name = (leads_to.lost, f"{entry}: {mark.sub}") if mark.sub else (leads_to.sees, entry)
        if _alike(name) not in {_alike(one) for one in (main, *kept)}:
            kept.append(name)
    for key, one in found.items():
        # As an index has it, if it stands there so anywhere.
        one.name = max(ways[key], key=lambda name: (spoken(name) != name, ways[key][name]))
    return sorted(found.values(), key=lambda one: fold(one.name, False)[0])


_SEE_AGAIN = re.compile(r"(?:and\s+)?(?:see\s+(?:also\s+)?)?", re.IGNORECASE)


def _front(part: str) -> str:
    found = _SEE_AGAIN.match(part)
    return found[0] if found else ""


def _parts(see: str) -> list[str]:
    """Those of "Avery, Thomas; see also Mill", without the words before each. A sign in brackets
    divides nothing."""
    parts = [""]
    depth = 0
    for at, char in enumerate(see):
        depth = max(depth + (char in "([") - (char in ")]"), 0)
        if char == ";" and depth == 0 and see[at + 1 : at + 2] in ("", " "):
            parts.append("")
        else:
            parts[-1] += char
    first, *others = (part.strip() for part in parts)
    return [first, *(part.removeprefix(_front(part)) for part in others)]


def _each_see(
    sees: Sequence[tuple[str, IndexMark]], known: Collection[str]
) -> Iterator[tuple[str, IndexMark]]:
    """One for each name of "See Avery, Thomas; Mill", unless that is one name."""
    for entry, mark in sees:
        parts = [mark.see] if _key(mark.see) in known else _parts(mark.see)
        for part in filter(None, parts):
            yield entry, replace(mark, see=part)


def pointed(content: subjects.Content, sees: Sequence[str]) -> tuple[subjects.Content, list[str]]:
    """What the record says once each of these is another name of it, with its pointer in the
    index, and those that it cannot have."""
    without = []
    for name in sees:
        others = [dict(other) for other in content.others]
        if _alike(name) == _alike(content.name):
            continue
        there = next((one for one in others if _alike(one["name"]) == _alike(name)), None)
        if there is None:
            others.append({"name": name, "points": True})
        else:
            there["points"] = True
        try:
            content = subjects.clean(
                content.kind, content.thing, content.name, others, content.note
            )
        except ValueError:
            without.append(name)
    return content, without


def _content(subject: Subject) -> subjects.Content:
    return subjects.Content(subject.kind, subject.thing, subject.name, subject.others, subject.note)


# --- the places of today


@dataclass(frozen=True)
class PlaceNow:
    """What became of a mark, or of several that say the same of the same words."""

    number: int  # of the first of its marks, among those of the name in the file
    sub: str
    before: str
    words: str  # that get the tag, or "" if it is not known which
    after: str
    was_in: str  # the title that the chapter had in Word
    why: Why | None = None
    by_word: bool = False  # the name is not there, so it is the word before the mark
    piece_id: int | None = None
    spot: Spot | None = None
    tagged: frozenset[int] = frozenset()  # the records that have a tag here with this subheading
    differs: frozenset[int] = frozenset()  # those that have one only with another subheading
    named: frozenset[int] = frozenset()  # those with a tag on exactly these words


@dataclass(frozen=True)
class NameNow:
    name: str
    places: list[PlaceNow]
    sees: list[str]
    lost: list[str]
    also: list[str]
    subject_ids: list[int]  # the records in use that it can be
    is_sure: bool  # whether they have exactly this name
    kin: list[int]  # the other people with this last name


class TextsNow:
    """The texts of today, and what each was when it came out of Word."""

    def __init__(self, db: Session, pieces: Mapping[int, Piece], held: Import, book: Book) -> None:
        self.db = db
        self.pieces = pieces
        self.book = book
        self.origins = {key: piece.came_from for key, piece in pieces.items()}
        self._was: dict[int, Text] = {}
        self._now: dict[int, Text] = {}
        self._from_word: dict[int, Text] | None = None
        self.copies = self._copies(held)

    def was(self, index: int) -> Text:
        if index not in self._was:
            self._was[index] = Text(self.book.pieces[index].text)
        return self._was[index]

    def now(self, piece: Piece) -> Text:
        if piece.id not in self._now:
            self._now[piece.id] = Text(piece.text or EMPTY)
        return self._now[piece.id]

    def _copies(self, held: Import) -> list[list[int]]:
        """For each piece of the file those that were made of it, the newest first. There are
        several if it was taken out, and somebody had written in one, and it was brought in
        again."""
        made = [*held.pieces.get("earlier", []), *held.pieces["pieces"]] if held.pieces else []
        ids = [each["id"] for each in made]
        count = len(self.book.pieces)
        # Those of the last time are all there, in the order of the file.
        copies = [[newest] for newest in ids[-count:]]
        for earlier in reversed(ids[:-count]):
            first = self.from_word.get(earlier)
            if first is None:
                continue
            for index in range(count):
                if first.words() == self.was(index).words():
                    copies[index].append(earlier)
                    break
        return copies

    @property
    def from_word(self) -> dict[int, Text]:
        """What each piece was that came out of a Word file, also out of another one."""
        if self._from_word is None:
            rows = (
                select(PieceVersion.piece_id, PieceVersion.text)
                .where(PieceVersion.name == FROM_WORD, PieceVersion.reason == VersionReason.NAMED)
                .order_by(PieceVersion.id)
            )
            self._from_word = {}
            for piece_id, text in self.db.execute(rows):
                if piece_id in self.pieces and piece_id not in self._from_word:
                    self._from_word[piece_id] = Text(text)
        return self._from_word

    def look(self, index: int, spot: Spot) -> tuple[Piece, Spot] | Why:
        """In the piece that was made of this one, or the one that it went into. If the line is
        not in it, then wherever else it can have gone."""
        was = self.was(index)
        looked_in = set()
        in_trash = False
        for piece_id in self.copies[index]:
            if piece_id not in self.pieces:
                continue  # it was deleted for good
            piece = self.pieces.get(holder_of(self.origins, piece_id))
            if piece is None or piece.place == Place.TRASH:
                in_trash = True
                continue
            looked_in.add(piece.id)
            found = where_now(spot, was, self.now(piece))
            if isinstance(found, Unsure):
                return "gone"
            if found is not None:
                return piece, found
        elsewhere = self._elsewhere(spot, was, looked_in, set(self.copies[index]))
        return elsewhere or ("trash" if in_trash else "gone")

    def _elsewhere(
        self, spot: Spot, was: Text, looked_in: set[int], copies: set[int]
    ) -> tuple[Piece, Spot] | None:
        """Where a section went that was split off or moved. The same words that came out of Word
        there, as with a file that was brought in twice, are other words."""
        is_note = spot.line.is_note
        around, first = _around(spot)
        for is_whole, words, before in (
            (True, spot.line.words, spot.start),
            (False, around, first),
        ):
            if not _is_enough(words, spot) or len(was.having(words, is_note)) > 1:
                return None
            others = [
                piece_id for piece_id, text in self.from_word.items()
                if piece_id not in copies and text.having(words, is_note)
            ]  # fmt: skip
            holders = {piece_id: holder_of(self.origins, piece_id) for piece_id in others}
            found: list[tuple[Piece, Spot]] = []
            for piece in self.pieces.values():
                if piece.id in looked_in or piece.id in holders.values():
                    continue
                if piece.place == Place.TRASH or piece.text is None:
                    continue
                found += [
                    (piece, _moved(spot, row, at + before))
                    for row, at in self.now(piece).having(words, is_note)
                    if not is_whole or row.words == words
                ]
            if not found:
                continue
            # If one of the others has lost that line, this may be where it went.
            is_theirs = any(
                holder not in self.pieces
                or not self.now(self.pieces[holder]).having(words, is_note)
                for holder in holders.values()
            )
            return found[0] if len(found) == 1 and not is_theirs else None
        return None


class _Others:
    """Where the names of others stand in a line: of the other entries in the file, and of the
    records that are not this one."""

    def __init__(self, names: Sequence[Name], records: Mapping[int, Sequence[str]]) -> None:
        # The entries have numbers below zero.
        entries = {-at: [one.name, *one.sees] for at, one in enumerate(names, start=1)}
        self._names = Names({**entries, **records}, {})
        self._places: dict[str, list[tuple[tuple[int, ...], list[tuple[int, int]]]]] = {}

    def spots(self, words: str, own: frozenset[int]) -> list[tuple[int, int]]:
        if words not in self._places:
            self._places[words] = self._names.places(words)
        return [
            spot for ids, spots in self._places[words] if not own.issuperset(ids) for spot in spots
        ]


def _in_word(
    piece: Found, text: Text, mark: IndexMark, others: _Others, own: frozenset[int]
) -> tuple[Spot | None, Why | None, bool]:
    """The words that it was about, why they get no tag, and whether it is only a word near it."""
    at = mark.at
    if at.block < 0:
        return None, "title", False
    row = next(
        (
            row for row in text.lines
            if row.line.note_id == at.note and (at.note or row.line.block == at.block)
        ),
        None,
    )  # fmt: skip
    if row is None:
        return None, "start", False
    if mark.is_passage:
        # The mark stands after its first word, or before it.
        after = _WORDS.search(row.words, min(at.offset, len(row.words)))
        said = _word_before(row.words, at.offset) or (Said(*after.span()) if after else None)
        spot = Spot(row, said.start, said.end) if said else Spot(row, 0, 0)
        return spot, "passage", False
    # What stood in a caption has the place of its picture, and is not about the words there.
    is_beside = any(shown.at == at and shown.caption for shown in piece.pictures)
    others_there = others.spots(row.words, own)
    found = about(row.words, mark.entry, at.offset, others_there, only_name=is_beside)
    if found == "other":
        last = _ways(mark.entry)[1]
        spot_there = next(filter(None, (_nearest(way, row.words, at.offset) for way in last)))
        return Spot(row, *spot_there), "other", False
    if not isinstance(found, Said):
        return Spot(row, 0, min(at.offset, len(row.words))), found, False
    return Spot(row, found.start, found.end), None, not found.is_name


def _tags_at(spot: Spot) -> Iterator[tuple[Any, tuple[int, int]]]:
    """What each tag on some of these words says, and from where to where it is in the line."""
    found: dict[str, tuple[Any, int, int]] = {}
    at = 0
    for run in spot.line.line.runs:
        end = at + len(run.words)
        for mark in run.holder.get("marks", []):
            if mark["type"] == TAG:
                attrs = mark["attrs"]
                start = found[attrs["id"]][1] if attrs["id"] in found else at
                found[attrs["id"]] = (attrs, start, end)
        at = end
    for attrs, start, end in found.values():
        if start < spot.end and spot.start < end:
            yield attrs, (start, end)


def _sentence(spot: Spot) -> Mention:
    return Mention(spot.line.number, spot.start, spot.end, (), spot.line.line)


def _place(
    texts: TextsNow,
    index: int,
    number: int,
    mark: IndexMark,
    ends: Mapping[int, int],
    others: _Others,
    own: frozenset[int],
) -> PlaceNow:
    piece = texts.book.pieces[index]
    spot, why, by_word = _in_word(piece, texts.was(index), mark, others, own)
    if spot is None:
        before = piece.title if why == "title" else ""
        return PlaceNow(number, mark.sub, before, "", "", piece.title, why)
    sentence = _sentence(spot)
    if why == "start" or spot.start == spot.end:
        return PlaceNow(number, mark.sub, sentence.words, "", sentence.after, piece.title, why)
    found = texts.look(index, spot)
    if isinstance(found, str):
        shown = (sentence.before, sentence.words, sentence.after)
        # To say that it was a passage helps more than that its line is another one now.
        reason = "passage" if why == "passage" and found == "gone" else found
        return PlaceNow(number, mark.sub, *shown, piece.title, reason)
    today, now = found
    sentence = _sentence(now)
    tags = [(ends.get(attrs["subject_id"]), attrs["sub"], span) for attrs, span in _tags_at(now)]
    tagged = {one for one, sub, _ in tags if one is not None and sub == mark.sub}
    return PlaceNow(
        number,
        mark.sub,
        sentence.before,
        sentence.words,
        sentence.after,
        piece.title,
        why,
        by_word,
        piece_id=today.id,
        spot=now,
        tagged=frozenset(tagged),
        differs=frozenset(one for one, _, _ in tags if one is not None and one not in tagged),
        named=frozenset(
            one for one, _, span in tags if one is not None and span == (now.start, now.end)
        ),
    )


def _each_once(places: list[PlaceNow]) -> list[PlaceNow]:
    """Two marks that say the same of the same words are one place."""
    kept: dict[Any, PlaceNow] = {}
    for one in places:
        where: Any = one.number
        if one.spot is not None:
            where = (
                one.piece_id,
                one.spot.line.number,
                one.spot.start,
                one.spot.end,
                one.sub,
                one.why,
            )
        kept.setdefault(where, one)
    return list(kept.values())


@dataclass(frozen=True)
class NamesNow:
    names: list[NameNow]
    # Whether it is known which marks are for a passage: not if the file was read before that was
    # kept, and cannot be read again.
    tells_passages: bool


def read(db: Session, held: Import, pieces: Mapping[int, Piece], data_dir: Path) -> NamesNow:
    """Every name with its places, in the texts as these pieces have them."""
    found = store.read(db, held)
    book = found.book
    if held.pieces is None:
        raise ApiError(409, "not_brought_in")
    tells = found.knows_passages or marks_again.tell(book, data_dir, held.sha256)
    texts = TextsNow(db, pieces, held, book)
    ends = in_use(db)
    exact: dict[str, set[int]] = {}
    roughly: dict[str, set[int]] = {}
    families: dict[str, set[int]] = {}
    records: dict[int, list[str]] = {}
    for one in subjects.every(db):
        if ends.get(one.id) == one.id:
            records[one.id] = [one.name, *(other["name"] for other in one.others)]
            for name in records[one.id]:
                exact.setdefault(_key(name), set()).add(one.id)
                roughly.setdefault(_key(name).lower(), set()).add(one.id)
                if one.kind == "person" and "," in turned(spoken(name)):
                    families.setdefault(_key(_family(name)).lower(), set()).add(one.id)
    names = names_in(book, exact)
    others = _Others(names, records)
    numbers = {_key(each.name): -at for at, each in enumerate(names, start=1)}
    result = []
    for each in names:
        key = _key(each.name)
        sure = exact.get(key, set())
        nearly = roughly.get(key.lower(), set())
        own = {numbers[one] for one in (key, *map(_key, each.sees)) if one in numbers}
        own |= sure or nearly
        places = _each_once(
            [
                _place(texts, index, number, mark, ends, others, frozenset(own))
                for number, (index, mark) in enumerate(each.marks)
            ]
        )
        ids = sure
        if not sure:
            # It may have been given another name since. A tag on the same words can also be for
            # another name, so it is only offered, and not if it is one that is in the file too.
            tagged = {subject_id for place in places for subject_id in place.named}
            theirs = {one for other in numbers if other != key for one in exact.get(other, ())}
            ids = nearly | (tagged - theirs)
        kin = families.get(_key(_family(each.name)).lower(), set()) - ids
        result.append(
            NameNow(
                each.name,
                places,
                each.sees,
                each.lost,
                each.also,
                subject_ids=sorted(ids),
                is_sure=bool(sure),
                kin=sorted(kin),
            )
        )
    return NamesNow(result, tells)


# --- making records and tags of them


@dataclass(frozen=True)
class Chosen:
    """What a name becomes: a record that is there, or a new one."""

    name: str
    subject_id: int | None = None
    key: str = ""  # of the new one, made by the browser
    content: subjects.Content | None = None
    seen: frozenset[int] = frozenset()  # the records that were offered in place of a new one
    without: frozenset[int] = frozenset()  # the numbers of places that are to get no tag


@dataclass
class Done:
    records: int = 0
    pointers: int = 0
    unpointed: int = 0  # other names for which the record has no room
    tags: int = 0
    full: int = 0  # places that have as many tags as they can have


def take_over(
    db: Session,
    outline: Outline,
    import_id: int,
    chosen: Sequence[Chosen],
    now: datetime,
    data_dir: Path,
) -> Done:
    """Does all of it or nothing. The tags are one step of the outline, which can be undone."""
    held = store.hold(db, import_id)
    names = {one.name: one for one in read(db, held, outline.pieces, data_dir).names}
    ends = in_use(db)
    done = Done()
    wanted: dict[int, set[Tagging]] = {}
    on_line: dict[tuple[int, int], list[Tagging]] = {}
    for choice in chosen:
        name = names.get(choice.name)
        if name is None:
            raise ApiError(409, "not_possible")
        subject = _record(db, choice, name, ends, done, outline.user_id, now)
        before = _content(subject)
        content, without = pointed(before, name.sees)
        done.unpointed += len(without)
        if content != before:
            subjects.save(db, subject.id, subject.revision, content, outline.user_id, now)
            has = {(_alike(one["name"]), one["points"]) for one in before.others}
            done.pointers += sum(
                (_alike(one["name"]), one["points"]) not in has for one in content.others
            )
        for place in name.places:
            if place.why is not None or place.piece_id is None or place.spot is None:
                continue
            if subject.id in place.tagged or place.number in choice.without:
                continue
            spot = place.spot
            tag = Tagging(spot.line.number, spot.start, spot.end, subject.id, place.sub)
            new = on_line.setdefault((place.piece_id, tag.line), [])
            beside = [one for one in new if one.start < tag.end and tag.start < one.end]
            if any((one.subject_id, one.sub) == (tag.subject_id, tag.sub) for one in beside):
                continue  # two names in the file are this record
            if len(list(_tags_at(spot))) + len(beside) >= MAX_TAGS:
                done.full += 1
                continue
            new.append(tag)
            wanted.setdefault(place.piece_id, set()).add(tag)
            done.tags += 1
    if wanted:
        outline.put_tags(
            {
                piece_id: sorted(tags, key=lambda one: (one.line, one.start, one.end))
                for piece_id, tags in wanted.items()
            }
        )
    return done


def _record(
    db: Session,
    choice: Chosen,
    name: NameNow,
    ends: dict[int, int],
    done: Done,
    user_id: int,
    now: datetime,
) -> Subject:
    """The record that it becomes, as it is now."""
    if choice.content is None:
        subject_id = choice.subject_id
    else:
        made = db.scalar(select(Subject.id).where(Subject.made_key == choice.key))
        if made is None:
            # Somebody may have added it since this was looked at.
            if not choice.seen.issuperset(name.subject_ids):
                raise ApiError(409, "changed_since")
            made = subjects.add(db, choice.key, choice.content, user_id, now).id
            ends[made] = made
            done.records += 1
        subject_id = made
    end = ends.get(subject_id or 0)
    if end is None:
        raise ApiError(409, "subject_removed")
    return db.get_one(Subject, end)
