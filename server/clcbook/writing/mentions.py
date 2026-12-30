"""Finding where the texts name a person, a place, or a thing, and tagging it there.

Like a search, this reads all texts every time, and stores nothing but where somebody said no.
Lines are those of find.py, and so are the letters that count as the same. A name is found where
it stands as whole words: "Smith" in "Smith's", but not in "Smithson". A capital in a name has to
be one in the text too, while a small letter can be either, as at the beginning of a sentence.
Between initials a space makes no difference: "C.J. Avery" is "C. J. Avery".

A no is kept with the record and a key, which is a fingerprint of the words and of those around
them. So it holds wherever the text is moved, and does not hold once those words are others.
"""

import copy
import hashlib
import re
from bisect import bisect
from collections import Counter
from collections.abc import Collection, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from itertools import pairwise, zip_longest
from types import MappingProxyType

from sqlalchemy import delete, select, tuple_
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from clcbook.models import MentionRefusal, Subject
from clcbook.subjects import store
from clcbook.subjects.names import spoken
from clcbook.subjects.published import names_said
from clcbook.writing.document import (
    MAX_TAGS,
    TAG,
    Doc,
    Node,
    first_sentence,
    last_sentence,
    new_id,
    tag_marks,
    textblocks,
)
from clcbook.writing.find import AROUND, Line, fold, from_browser, lines, tidy

NAME_LENGTH = 60  # a tag on more than this in one line is about a passage, and not a name
_SHOWN = 200  # characters of its sentence that are shown on each side of a place

_WORD = re.compile(r"\w+")
_BETWEEN_INITIALS = re.compile(r"(?<!\w)[^\W\d_]\.( )(?=[^\W\d_]\.)")


@dataclass(frozen=True)
class Mention:
    """A place that names one of these records. Line and characters count as in find.py."""

    line: int
    start: int
    end: int
    subject_ids: tuple[int, ...]
    found_in: Line

    @property
    def words(self) -> str:
        return self.found_in.words[self.start : self.end]

    @property
    def before(self) -> str:
        """The sentence up to here, or the end of it."""
        first = max(self.start - _SHOWN, 0)
        near = self.found_in.words[first : self.end].lstrip()
        sentence = last_sentence(near)
        said = sentence[: max(len(sentence) - len(self.words), 0)]
        return "\u2026" + said.partition(" ")[2] if first and sentence == near else said

    @property
    def after(self) -> str:
        near = self.found_in.words[self.end : self.end + _SHOWN]
        said = first_sentence(near)
        is_cut = said == near.rstrip() and self.end + _SHOWN < len(self.found_in.words)
        return near.rpartition(" ")[0] + "\u2026" if is_cut else said

    @property
    def key(self) -> str:
        words, start, end = self.found_in.words, self.start, self.end
        parts = words[max(start - AROUND, 0) : start], words[start:end], words[end : end + AROUND]
        return hashlib.sha256("\n".join(fold(one, False)[0] for one in parts).encode()).hexdigest()


# --- the names


def evened(words: str) -> tuple[str, Sequence[int]]:
    """The words as they are compared, still with their capitals, and for each character of that
    the place it came from. Several spaces are one, as there may be one beside a line break, and
    between initials they are none."""
    folded, given = fold(words, True)
    places = range(len(folded)) if given is None else given
    if "  " in folded:
        kept = [at for at, char in enumerate(folded) if char != " " or folded[at - 1 : at] != " "]
        folded, places = "".join(folded[at] for at in kept), [places[at] for at in kept]
    without = {match.start(1) for match in _BETWEEN_INITIALS.finditer(folded)}
    if without:
        kept = [at for at in range(len(folded)) if at not in without]
        folded, places = "".join(folded[at] for at in kept), [places[at] for at in kept]
    return folded, places


@dataclass(frozen=True, eq=False)
class _Name:
    words: str  # in small letters
    capitals: tuple[int, ...]  # which of them have to be capitals
    first: int  # where its first word begins, as a sign can be before it
    subject_ids: set[int]


class Names:
    """All that is looked for: the names of each record in use, as they are and as they are said.
    `ends` tells which record a tag of a merged one stands for now, and `in_use` for which records
    a tag says something: one for a record that was removed does not. Without it all do."""

    def __init__(
        self,
        names: Mapping[int, Iterable[str]],
        ends: Mapping[int, int],
        in_use: Collection[int] | None = None,
    ) -> None:
        self.ends = ends
        self._in_use = in_use
        known: dict[str, _Name] = {}
        # By its first two words, or by its only one, so that few are tried at each word.
        self._by_words: dict[tuple[str, ...], list[_Name]] = {}
        # For the names that are in a line, the records that have the same ones of them.
        self._shared: dict[frozenset[_Name], list[tuple[tuple[int, ...], list[_Name]]]] = {}
        for subject_id, given in names.items():
            for way in {way for name in given for way in (name, spoken(name))}:
                even = evened(way.strip())[0]
                words = list(_WORD.finditer(even.lower()))[:2]
                if not words:  # nothing but signs
                    continue
                if even not in known:
                    capitals = tuple(at for at, char in enumerate(even) if char.isupper())
                    known[even] = _Name(even.lower(), capitals, words[0].start(), set())
                    begins = tuple(word.group() for word in words)
                    self._by_words.setdefault(begins, []).append(known[even])
                known[even].subject_ids.add(subject_id)

    def is_in_use(self, subject_id: int) -> bool:
        return self._in_use is None or subject_id in self._in_use

    def places(self, line: str) -> list[tuple[tuple[int, ...], list[tuple[int, int]]]]:
        """For the records that are named in it, where. Those with the same names in it are
        together. Of several names of a record at one place it is the longest."""
        found: dict[_Name, list[tuple[int, int]]] = {}
        even, places = evened(line)
        low = even.lower()
        words = list(_WORD.finditer(low))
        for word, after in zip_longest(words, words[1:]):
            one = word.group()
            names = self._by_words.get((one,), [])
            if after is not None:
                names = names + self._by_words.get((one, after.group()), [])
            for name in names:
                start = word.start() - name.first
                end = start + len(name.words)
                if (
                    start < 0
                    or not low.startswith(name.words, start)
                    or (_WORD.match(low, end) and _WORD.match(low, end - 1))
                    or not all(even[start + at].isupper() for at in name.capitals)
                ):
                    continue
                last = places[end - 1] + 1
                # An accent that is a character of its own belongs to the letter before it.
                while last < len(line) and fold(line[last], True)[0] == "":
                    last += 1
                found.setdefault(name, []).append((places[start], last))
        return [
            (subject_ids, _longest([spot for name in names for spot in found[name]]))
            for subject_ids, names in self._sharing(frozenset(found))
        ]

    def _sharing(self, names: frozenset[_Name]) -> list[tuple[tuple[int, ...], list[_Name]]]:
        if names not in self._shared:
            of_each: dict[int, list[_Name]] = {}
            for name in names:
                for subject_id in name.subject_ids:
                    of_each.setdefault(subject_id, []).append(name)
            alike: dict[tuple[_Name, ...], list[int]] = {}
            for subject_id, own in of_each.items():
                alike.setdefault(tuple(own), []).append(subject_id)
            self._shared[names] = [(tuple(sorted(ids)), list(own)) for own, ids in alike.items()]
        return self._shared[names]


def _longest(spots: list[tuple[int, int]]) -> list[tuple[int, int]]:
    # In the order of the line and none on another, so only two can be in the way of one more.
    kept: list[tuple[int, int]] = []
    for spot in sorted(set(spots), key=lambda spot: (spot[0] - spot[1], spot[0])):
        at = bisect(kept, spot)
        if (at == 0 or kept[at - 1][1] <= spot[0]) and (at == len(kept) or spot[1] <= kept[at][0]):
            kept.insert(at, spot)
    return kept


# --- looking


@dataclass
class TagHere:
    """A tag in one line."""

    subject_id: int
    spots: list[tuple[int, int]]

    @property
    def is_name(self) -> bool:
        return self.spots[-1][1] - self.spots[0][0] <= NAME_LENGTH

    def is_on(self, start: int, end: int) -> bool:
        return any(first < end and start < last for first, last in self.spots)

    def is_around(self, start: int, end: int) -> bool:
        return self.spots[0][0] <= start and end <= self.spots[-1][1]


def can_have_tags(line: Line) -> bool:
    """Not the title of a piece, nor the words before and after a source."""
    return line.block is not None or any(run.key == "text" for run in line.runs)


def tags_in(line: Line) -> dict[str, TagHere]:
    found: dict[str, TagHere] = {}
    at = 0
    for run in line.runs:
        end = at + len(run.words)
        for mark in run.holder.get("marks", []):
            if mark["type"] == TAG:
                attrs = mark["attrs"]
                here = found.setdefault(attrs["id"], TagHere(attrs["subject_id"], []))
                here.spots.append((at, end))
        at = end
    return found


def look(names: Names, title: str, doc: Doc | None) -> list[Mention]:
    """Every place that names a record and that a tag for it could still be put on, in the order
    of the text. Where a place names several records, it is one place."""
    every = list(enumerate(lines({"title": title}, doc)))
    tagged = {number: tags_in(line) for number, line in every if can_have_tags(line)}
    on_lines = Counter(tag_id for here in tagged.values() for tag_id in here)
    found: list[Mention] = []
    for number, line in every:
        if number not in tagged:
            continue
        every_tag = tagged[number]
        tags = {tag_id: tag for tag_id, tag in every_tag.items() if names.is_in_use(tag.subject_id)}
        whose: dict[tuple[int, int], tuple[int, ...]] = {}
        for subject_ids, spots in names.places(line.words):
            for spot in spots:
                has = {
                    names.ends.get(tag.subject_id, tag.subject_id)
                    for tag in tags.values() if tag.is_on(*spot)
                }  # fmt: skip
                left = tuple(one for one in subject_ids if one not in has) if has else subject_ids
                if left:
                    whose[spot] = whose.get(spot, ()) + left
        named = [tag for tag_id, tag in tags.items() if on_lines[tag_id] == 1 and tag.is_name]
        found += [
            Mention(number, *spot, tuple(sorted(subject_ids)), line)
            for spot, subject_ids in sorted(whose.items())
            if not any(tag.is_around(*spot) for tag in named)
            and sum(tag.is_on(*spot) for tag in every_tag.values()) < MAX_TAGS
        ]
    return found


def to_offer(
    found: list[Mention], refused: Collection[tuple[int, str]]
) -> tuple[list[Mention], list[Mention]]:
    """Without what somebody said no to, each a record and a key. Then those that wait: a name
    that is part of a longer one, as "Avery" in "Ruth Avery", until that is answered. With a yes
    it is inside a tagged name, and with a no it comes."""
    left: list[Mention] = []
    for one in found:
        key = one.key if refused else ""
        ids = tuple(each for each in one.subject_ids if (each, key) not in refused)
        if ids:
            left.append(replace(one, subject_ids=ids))
    kept: list[Mention] = []
    waiting: list[Mention] = []
    for one in sorted(left, key=lambda one: (one.line, one.start, -one.end)):
        # What begins earlier, or is longer, is there already.
        around = kept[-1] if kept else None
        is_in = around is not None and around.line == one.line and one.end <= around.end
        (waiting if is_in else kept).append(one)
    return kept, waiting


def refused_only(found: list[Mention], refused: Collection[tuple[int, str]]) -> list[Mention]:
    """The others: what somebody said no to."""
    kept = []
    for one in found:
        key = one.key
        ids = tuple(each for each in one.subject_ids if (each, key) in refused)
        if ids:
            kept.append(replace(one, subject_ids=ids))
    return kept


# --- tagging


@dataclass(frozen=True)
class Tagging:
    """A place that is to have a tag for this record. It counts as a Mention does."""

    line: int
    start: int
    end: int
    subject_id: int
    sub: str = ""


def _new_tag(place: Tagging) -> Node:
    said = {"id": new_id(), "subject_id": place.subject_id}
    return said | {"sub": place.sub, "listed": True}


def put_tags(doc: Doc, places: Iterable[Tagging]) -> Doc:
    """The text with a tag of its own on each place, which is listed. No word changes. IndexError
    for a place that is not there, or that can have no tag."""
    result = copy.deepcopy(doc)
    every = list(lines({"title": ""}, result))
    # For each line, by the first thing in it.
    wanted: dict[int, list[tuple[int, int, Node]]] = {}
    for place in places:
        line = every[place.line] if place.line >= 0 else None
        if line is None or not can_have_tags(line):
            raise IndexError(place.line)
        if not 0 <= place.start < place.end <= len(line.words):
            raise IndexError(place.start)
        mark = {"type": TAG, "attrs": _new_tag(place)}
        spots = wanted.setdefault(id(line.runs[0].holder), [])
        spots.append((place.start, place.end, mark))
    for holder in list(with_words(result)):
        first = next((node for node in holder["content"] if _length(node) > 0), None)
        if id(first) in wanted:
            holder["content"] = _tagged(holder["content"], wanted[id(first)])
    return result


def put_tags_over(
    doc: Doc, places: Sequence[Tagging], in_use: Collection[int]
) -> tuple[Doc, dict[str, list[Node]]]:
    """As put_tags(). A tag for a record that is not in use says nothing, so it makes way for the
    new ones on the same words. By the id of each of these, what those said that made way."""
    dead = _making_way(doc, places, in_use)
    instead: dict[str, list[Node]] = {}
    # They change places where they stand, so that the way back gives the same text again.
    swapped: dict[str, list[Node]] = {}
    for place, old in dead.items():
        new = _new_tag(place)
        instead[new["id"]] = old
        swapped.setdefault(old[0]["id"], []).append(new)
        for other in old[1:]:
            swapped.setdefault(other["id"], [])
    result = put_tags(doc, [place for place in places if place not in dead])
    return (without_tags(result, swapped.keys(), swapped) if swapped else result), instead


def _making_way(
    doc: Doc, places: Sequence[Tagging], in_use: Collection[int]
) -> dict[Tagging, list[Node]]:
    """What the tags say that make way at each place, if there are any. Only those that are on just
    what a new tag is on: not with a gap, nor on a footnote beside the words."""
    said: dict[str, Node] = {}
    held: Counter[str] = Counter()  # in how many lines each is
    contents: dict[int, list[Node]] = {}
    for holder in with_words(doc):
        own = {attrs["id"]: attrs for _, attrs in tag_marks([holder])}
        said |= {tag_id: one for tag_id, one in own.items() if one["subject_id"] not in in_use}
        held.update(own.keys())
        first = next((node for node in holder["content"] if _length(node) > 0), None)
        contents[id(first)] = holder["content"]
    if not said:
        return {}
    every = list(lines({"title": ""}, doc))
    result: dict[Tagging, list[Node]] = {}
    for place in places:
        content = contents.get(id(every[place.line].runs[0].holder)) if place.line >= 0 else None
        if not content:
            continue
        spots: list[tuple[int, int]] = []
        for node in content:
            at = spots[-1][1] if spots else 0
            spots.append((at, at + _length(node)))
        within = [
            number for number, (first_at, last) in enumerate(spots)
            if _is_in(first_at, last, place.start, place.end)
        ]  # fmt: skip
        if not within or (spots[within[0]][0], spots[within[-1]][1]) != (place.start, place.end):
            continue
        found = [
            said[tag_id]
            for tag_id in dict.fromkeys(_tag_ids(content[within[0]]))
            if tag_id in said
            and held[tag_id] == 1
            and [n for n, node in enumerate(content) if tag_id in _tag_ids(node)] == within
        ]
        if found:
            result[place] = found
    return result


def _tag_ids(node: Node) -> list[str]:
    return [mark["attrs"]["id"] for mark in node.get("marks", []) if mark["type"] == TAG]


def coming_back(
    instead: Mapping[str, Sequence[Node]], going: Iterable[str], staying: Collection[str]
) -> dict[str, list[Node]]:
    """Of what put_tags_over() told, what comes back when these new tags go: each once, and only
    if none stays that it made way for."""
    done = {old["id"] for tag_id in staying for old in instead.get(tag_id, ())}
    result: dict[str, list[Node]] = {}
    for tag_id in dict.fromkeys(going):
        for old in instead.get(tag_id, ()):
            if old["id"] not in done:
                done.add(old["id"])
                result.setdefault(tag_id, []).append(old)
    return result


def counted_here(doc: Doc, places: Iterable[Tagging]) -> list[Tagging]:
    """These, as the browser counts them, as they count here. IndexError if one is not there."""
    every = [line.words for line in lines({"title": ""}, doc)]
    return [
        replace(
            place,
            start=from_browser(every[place.line], place.start),
            end=from_browser(every[place.line], place.end),
        )
        for place in places
    ]


def with_words(doc: Doc) -> Iterator[Node]:
    """What has the words of a line in it: a paragraph, a heading, or a part of a footnote."""
    for block in doc["content"]:
        for textblock in textblocks(block):
            if "content" not in textblock:
                continue
            yield textblock
            for node in textblock["content"]:
                if node["type"] == "footnote":
                    yield from (part for part in node["attrs"]["parts"] if part["type"] == "words")


def _length(node: Node) -> int:
    """As the lines count it."""
    if node["type"] == "text":
        return len(node["text"])
    return 1 if node["type"] == "hardBreak" else 0


def _is_in(first: int, last: int, start: int, stop: int) -> bool:
    """Whether what stands from first to last gets the tag of start to stop. What has no length
    does only if there are words of it on both sides."""
    return start <= first and last <= stop and (first < last or start < first < stop)


def _tagged(content: list[Node], spots: list[tuple[int, int, Node]]) -> list[Node]:
    """The same content, with texts divided where a tag begins or ends. What stands between two
    letters of a name, such as a footnote, has the tag too, so that it is on one stretch."""
    cuts = sorted({at for start, end, _ in spots for at in (start, end)})
    result: list[Node] = []
    at = 0
    for node in content:
        end = at + _length(node)
        edges = [at, *(cut for cut in cuts if at < cut < end), end]
        for first, last in pairwise(edges):
            piece = dict(node)
            if node["type"] == "text":
                piece["text"] = node["text"][first - at : last - at]
            marks = [
                copy.deepcopy(mark) for start, stop, mark in spots
                if _is_in(first, last, start, stop)
            ]  # fmt: skip
            if marks:
                piece["marks"] = [*node.get("marks", []), *marks]
            result.append(piece)
        at = end
    return result


def without_tags(
    doc: Doc, tag_ids: Collection[str], instead: Mapping[str, Sequence[Node]] = MappingProxyType({})
) -> Doc:
    """The text without these tags, and with what they had divided in one again. `instead` has
    what others say that come in the place of some."""
    result = copy.deepcopy(doc)
    for holder in list(with_words(result)):
        if not any(attrs["id"] in tag_ids for _, attrs in tag_marks([holder])):
            continue
        for node in holder["content"]:
            marks: list[Node] = []
            for mark in node.get("marks", []):
                if mark["type"] != TAG or mark["attrs"]["id"] not in tag_ids:
                    marks.append(mark)
                else:
                    others = instead.get(mark["attrs"]["id"], ())
                    marks += [{"type": TAG, "attrs": dict(attrs)} for attrs in others]
            if marks:
                node["marks"] = marks
            else:
                node.pop("marks", None)
        holder["content"] = tidy(holder["content"], ())
    return result


# --- the records, and what was said no to


def in_use(db: Session) -> dict[int, int]:
    """For each record, also a merged one, that which it stands for now, unless that is removed."""
    ends = store.ends(db)
    rows = db.execute(select(Subject.id, Subject.removed_at)).all()
    removed = {row.id for row in rows if row.removed_at is not None}
    found = {row.id: ends.get(row.id, row.id) for row in rows}
    return {subject_id: end for subject_id, end in found.items() if end not in removed}


def names_in_use(db: Session) -> Names:
    names = {
        one.id: names_said(one)
        for one in store.every(db)
        if one.removed_at is None and one.merged_into is None
    }
    return Names(names, store.ends(db), in_use(db))


def refusals(db: Session, ends: Mapping[int, int]) -> set[tuple[int, str]]:
    """Each with the record that it counts for now, as a no follows a merged one."""
    rows = db.execute(select(MentionRefusal.subject_id, MentionRefusal.key))
    return {(ends.get(subject_id, subject_id), key) for subject_id, key in rows}


def refuse(db: Session, places: Iterable[tuple[int, str]], user_id: int, now: datetime) -> None:
    """KeyError if there is no such record. A second no is the same one."""
    known = set(db.scalars(select(Subject.id)))
    values = [
        {"subject_id": subject_id, "key": key, "refused_at": now, "refused_by": user_id}
        for subject_id, key in sorted(set(places))
    ]
    for value in values:
        if value["subject_id"] not in known:
            raise KeyError(value["subject_id"])
    row = insert(MentionRefusal).values(values)
    db.execute(row.on_duplicate_key_update(key=row.inserted.key))


def take_back(db: Session, places: Iterable[tuple[int, str]]) -> None:
    """Also what was said of those that were merged into the record since."""
    ends = store.ends(db)
    asked = {(ends.get(subject_id, subject_id), key) for subject_id, key in places}
    keys = {key for _, key in asked}
    own = (MentionRefusal.subject_id, MentionRefusal.key)
    rows = db.execute(select(*own).where(MentionRefusal.key.in_(keys))).all()
    gone = [(one, key) for one, key in rows if (ends.get(one, one), key) in asked]
    if gone:
        db.execute(delete(MentionRefusal).where(tuple_(*own).in_(gone)))
