"""Published names in place of the real names of people, on copies of the texts and the records.

Whatever makes a file goes on with these copies, and knows nothing of it. No saved text changes.

A tag tells who a name is about. So a name changes where a tag for that person is on any of it, and
in a passage that is tagged for them, unless a tag there says that it is somebody else. All other
places that name them are told, and so is what no tag can reach.
"""

import copy
from collections import Counter
from collections.abc import Collection, Iterable, Iterator, Sequence
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Literal

from clcbook.exports.printed import printed_strings
from clcbook.models import Piece, Source, Subject
from clcbook.sources.fields import NAMES, Json
from clcbook.subjects.links import Link
from clcbook.subjects.names import parts, spoken
from clcbook.subjects.published import forms, has_one, has_stand_in, is_telling
from clcbook.subjects.store import follow
from clcbook.writing.document import EMPTY, EXCERPT_LENGTH, TAG, Doc, Node, notes, tags
from clcbook.writing.find import Line, lines
from clcbook.writing.mentions import (
    Mention,
    Names,
    TagHere,
    can_have_tags,
    evened,
    tags_in,
    with_words,
)

if TYPE_CHECKING:  # that module needs this one
    from clcbook.exports.book import Entry
    from clcbook.exports.photos import Placed

Kind = Literal[
    "name_untagged",  # a tag, or a no in Find mentions, settles it
    "name_out_of_reach",  # in a title, beside a source, in a subheading, or on the title page
    "stand_in_missing",  # another name of theirs, which nothing stands in for
    "photo_names_person",  # its caption or its credit, where no tag can be
    "source_names_person",
    "relative_unchanged",
    "stand_in_taken",
]
# Whose title is about somebody. In any other, a first name alone is most likely another's.
_PERSONAL = ("letter", "interview")
_BEFORE = 30  # characters that are told before a name


@dataclass(frozen=True)
class Left:
    """What could still give a real name away. `piece` counts from 0 in the chosen ones."""

    kind: Kind
    subject_id: int
    words: str  # with some around them
    piece: int | None = None
    section_id: str | None = None
    source_id: int | None = None
    photo_id: int | None = None  # if the words are those of the library
    is_in_index: bool = False


@dataclass
class Changed:
    entries: list[Entry]
    subjects: list[Subject]
    left: list[Left] = field(default_factory=list)
    is_changed: bool = False  # whether a published name is in it


# --- the ways to say a name


def _key(words: str) -> str:
    return evened(words.strip())[0].lower()


def without_stand_in(subject: Subject) -> list[str]:
    """The other names that nothing is given for, and that do not follow from the name either."""
    known = {_key(way) for one in forms(subject) for way in (one, spoken(one))}
    return [
        other["name"]
        for other in subject.others
        if not has_stand_in(other)
        and not {_key(other["name"]), _key(spoken(other["name"]))} <= known
    ]


# --- where names are


@dataclass(frozen=True)
class _Spot:
    start: int
    end: int
    subject_id: int
    is_bare: bool  # another name without a stand-in

    def is_in(self, other: _Spot) -> bool:
        """Whether it is a part of a longer name."""
        return (
            other.start <= self.start
            and self.end <= other.end
            and other.end - other.start > self.end - self.start
        )


class _People:
    """Whoever has a published name, and all who could be taken for them."""

    def __init__(self, subjects: Iterable[Subject]) -> None:
        subjects = list(subjects)
        self.by_id = {one.id: one for one in subjects}
        self.ends = follow({one.id: one.merged_into for one in subjects if one.merged_into})
        self.changed = {one.id: one for one in subjects if has_one(one)}
        self._new: dict[int, dict[str, tuple[str, str]]] = {}
        said: dict[int, list[str]] = {}
        for one in subjects:
            if one.id in self.changed:
                its = forms(one)
                said[one.id] = list(its)
                said[-one.id] = without_stand_in(one)
                table = self._new[one.id] = {}
                for form, new in its.items():
                    for real, published in ((form, new), (spoken(form), spoken(new))):
                        table.setdefault(_key(real), (real, published))
            elif one.merged_into is None and one.removed_at is None:
                said[one.id] = [one.name, *(other["name"] for other in one.others)]
        self._names = Names(said, {})

    def spots(self, words: str) -> list[_Spot]:
        """All the names in it, also those of whoever has no published one: they tell where a name
        is only a part of somebody else's."""
        return [
            _Spot(start, end, abs(subject_id), subject_id < 0)
            for ids, places in self._names.places(words)
            for start, end in places
            for subject_id in ids
        ]

    def telling(self, words: str) -> list[_Spot]:
        """Those that give a real name away in words that have no tags."""
        every = self.spots(words)
        kept = [
            spot
            for spot in every
            if spot.subject_id in self.changed
            and is_telling(words[spot.start : spot.end])
            and not any(spot.is_in(other) for other in every)
        ]
        return list({(spot.start, spot.end, spot.subject_id): spot for spot in kept}.values())

    def new_words(self, spot: _Spot, said: str) -> str:
        form, new = self._new[spot.subject_id][_key(said)]
        if said.isupper() and not form.isupper():
            return new.upper()
        # As at the beginning of a sentence: "Van Dyke".
        return new[0].upper() + new[1:] if said[0].isupper() and not form[0].isupper() else new


def _around(words: str, start: int, end: int) -> str:
    first = max(start - _BEFORE, 0)
    if first:
        first = words.find(" ", first, start) + 1 or start
    return words[first : max(first + EXCERPT_LENGTH, end)][:EXCERPT_LENGTH]


# --- changing a text


class _Text:
    """One piece, on a copy of its text."""

    def __init__(
        self, number: int, piece: Piece, people: _People, refused: Collection[tuple[int, str]]
    ) -> None:
        self.left: list[Left] = []
        self.is_changed = False
        self.doc: Doc | None = copy.deepcopy(piece.text)
        self._number = number
        self._people = people
        self._refused = refused
        every = list(lines({"title": piece.title}, self.doc))
        tagged = [tags_in(line) if can_have_tags(line) else {} for line in every]
        on_lines = Counter(tag_id for here in tagged for tag_id in here)
        for at, (line, here) in enumerate(zip(every, tagged, strict=True)):
            spots = people.spots(line.words)
            if any(spot.subject_id in people.changed for spot in spots):
                named = [tag for tag_id, tag in here.items() if on_lines[tag_id] == 1]
                self._line(at, line, spots, here, [tag for tag in named if tag.is_name])
        for note in notes((self.doc or EMPTY)["content"]):
            for part in note["attrs"].get("parts", []):
                self._locator(part)
        for holder in with_words(self.doc or EMPTY) if self.is_changed else ():
            holder["content"] = [node for node in holder["content"] if node.get("text") != ""]

    def _owner(self, tag: TagHere) -> int:
        return self._people.ends.get(tag.subject_id, tag.subject_id)

    def _line(
        self,
        at: int,
        line: Line,
        spots: list[_Spot],
        here: dict[str, TagHere],
        names: list[TagHere],
    ) -> None:
        change: list[_Spot] = []
        left: list[tuple[_Spot, Kind]] = []
        for spot in spots:
            if spot.subject_id not in self._people.changed:
                continue
            on = [tag for tag in names if tag.is_on(spot.start, spot.end)]
            # Of a name within a name, the shorter one says whose it is.
            on.sort(key=lambda tag: (_length(tag), self._owner(tag) != spot.subject_id))
            is_theirs = bool(on) and self._owner(on[0]) == spot.subject_id
            if not is_theirs:
                if on or any(spot.is_in(other) for other in spots if _is_another(spot, other)):
                    continue  # it is somebody else
                mention = Mention(at, spot.start, spot.end, (spot.subject_id,), line)
                if self._refused and (spot.subject_id, mention.key) in self._refused:
                    continue
                is_theirs = any(
                    self._owner(tag) == spot.subject_id and tag.is_on(spot.start, spot.end)
                    for tag in here.values()
                )
            if not is_theirs:
                if is_telling(line.words[spot.start : spot.end]):
                    can = can_have_tags(line)
                    left.append((spot, "name_untagged" if can else "name_out_of_reach"))
            elif spot.is_bare:
                left.append((spot, "stand_in_missing"))
            else:
                change.append(spot)
        told = [spot for spot, _ in left]
        for spot, kind in left:
            if not any(spot.is_in(other) for other in told if other.subject_id == spot.subject_id):
                self._tell(kind, spot.subject_id, line, spot)
        taken: list[_Spot] = []
        for spot in sorted(change, key=lambda one: (one.start - one.end, one.start)):
            if all(spot.end <= other.start or other.end <= spot.start for other in taken):
                taken.append(spot)
        for spot in sorted(taken, key=lambda one: -one.start):
            its = {tag_id for tag_id, tag in here.items() if self._owner(tag) == spot.subject_id}
            new = self._people.new_words(spot, line.words[spot.start : spot.end])
            _write(line, spot, new, its)
            self.is_changed = True

    def _tell(self, kind: Kind, subject_id: int, line: Line, spot: _Spot) -> None:
        words = _around(line.words, spot.start, spot.end)
        self.left.append(Left(kind, subject_id, words, self._number, line.section_id))

    def _locator(self, part: Json) -> None:
        """The words that say where in a source it is. Nobody can tag them."""
        words = part["locator"]["value"] if part.get("locator") else ""
        for spot in self._people.telling(words):
            said = _around(words, spot.start, spot.end)
            self.left.append(Left("name_out_of_reach", spot.subject_id, said, self._number))


def _length(tag: TagHere) -> int:
    return tag.spots[-1][1] - tag.spots[0][0]


def _is_another(spot: _Spot, other: _Spot) -> bool:
    return other.subject_id != spot.subject_id


def _write(line: Line, spot: _Spot, new: str, tag_ids: Collection[str]) -> None:
    """The new words come where the tag is, so that it stays on all of them. Do the last one in a
    line first, as this does not change where the others before it are."""
    pieces = [one for one in line.parts(spot.start, spot.end) if one[0].key is not None]
    tagged = [one for one in pieces if not _tags_on(one[0].holder).keys().isdisjoint(tag_ids)]
    chosen = (tagged or pieces)[0][0]
    for run, first, last in pieces:
        assert run.key is not None
        said = run.words
        run.holder[run.key] = said[:first] + (new if run is chosen else "") + said[last:]
        if run is not chosen and run.words == "":
            # What says that the name is here must not go with it.
            there = _tags_on(chosen.holder)
            for tag_id, mark in _tags_on(run.holder).items():
                if tag_id not in there:
                    chosen.holder.setdefault("marks", []).append(mark)


def _tags_on(node: Node) -> dict[str, Node]:
    return {one["attrs"]["id"]: one for one in node.get("marks", []) if one["type"] == TAG}


def change(
    entries: Sequence[Entry],
    subjects: Iterable[Subject],
    refused: Collection[tuple[int, str]],
    photos: Iterable[Placed] = (),
) -> Changed:
    """These pieces with published names, the records as the index is to have them, and where a
    real name is left. `refused` is what somebody said no to in Find mentions. `photos` are those
    that are printed: the index has the names of whoever is in them, also if no text does."""
    subjects = list(subjects)
    people = _People(subjects)
    result = Changed([], [_published(one) if has_one(one) else one for one in subjects])
    in_photos = {people.ends.get(one, one) for one in _in_photos(photos)}
    result.is_changed = any(
        one.id in in_photos and one.removed_at is None for one in people.changed.values()
    )
    subs: set[tuple[int, str]] = set()
    for number, entry in enumerate(entries):
        text = _Text(number, entry.piece, people, refused)
        result.left += text.left
        result.is_changed |= text.is_changed
        result.entries.append(replace(entry, piece=_copy(entry.piece, text.doc)))
        for tag in tags(entry.piece.text or EMPTY):
            result.is_changed |= people.ends.get(tag.subject_id, tag.subject_id) in people.changed
            for spot in people.telling(tag.sub) if tag.listed else ():
                if (spot.subject_id, tag.sub) not in subs:
                    subs.add((spot.subject_id, tag.sub))
                    its = (tag.sub[:EXCERPT_LENGTH], number, tag.section_id)
                    result.left.append(
                        Left("name_out_of_reach", spot.subject_id, *its, is_in_index=True)
                    )
    return result


def _in_photos(photos: Iterable[Placed]) -> Iterator[int]:
    for photo in photos:
        if photo.record is not None:
            yield from photo.record.people


def _copy(piece: Piece, text: Doc | None) -> Piece:
    """One that no session knows, so that nothing of it is ever stored."""
    return Piece(
        id=piece.id,
        kind=piece.kind,
        place=piece.place,
        title=piece.title,
        words=piece.words,
        text=text,
    )


def _published(subject: Subject) -> Subject:
    """As the index is to have it. A pointer from a real name would tell who it is."""
    return Subject(
        id=subject.id,
        kind=subject.kind,
        thing=subject.thing,
        name=subject.published,
        others=[
            {"name": other["published"], "points": True}
            for other in subject.others
            if has_stand_in(other) and other["points"]
        ],
        published=subject.published,
        note="",
        removed_at=subject.removed_at,
        merged_into=None,
    )


# --- beside the texts


def beside(
    entries: Sequence[Entry],
    subjects: Iterable[Subject],
    links: Iterable[Link],
    sources: Iterable[Source],
    title_page: Iterable[str],
    photos: Iterable[Placed] = (),
) -> list[Left]:
    """What gives a real name away, or a stand-in, that is in no text. The sources and the photos
    are those that are printed, and the pieces are as they were."""
    subjects = list(subjects)
    people = _People(subjects)
    left = [
        Left("name_out_of_reach", spot.subject_id, _around(words, spot.start, spot.end))
        for words in title_page
        for spot in people.telling(words)
    ]
    for photo in photos:
        its = photo.photo_id if photo.own_caption is None else None
        # Once for what is changed in the library, and once for what is changed in the text.
        named_in: dict[tuple[int, int | None], str] = {}
        for words, photo_id in ((photo.credit, photo.photo_id), (photo.words, its)):
            for spot in people.telling(words):
                said = _around(words, spot.start, spot.end)
                named_in.setdefault((spot.subject_id, photo_id), said)
        left += [
            Left(
                *("photo_names_person", subject_id, words, photo.piece, photo.section_id),
                photo_id=photo_id,
            )
            for (subject_id, photo_id), words in named_in.items()
        ]
    for source in sources:
        told: set[int] = set()
        for words, subject_id in _in_source(source, people):
            if subject_id not in told:
                told.add(subject_id)
                left.append(Left("source_names_person", subject_id, words, source_id=source.id))
    named = {
        people.ends.get(tag.subject_id, tag.subject_id)
        for entry in entries
        for tag in tags(entry.piece.text or EMPTY)
    }
    left += _relatives(people, links, named)
    left += _taken(people)
    return left


def _in_source(source: Source, people: _People) -> Iterator[tuple[str, int]]:
    printed = set(printed_strings(source.kind, source.fields))
    for name, value in source.fields.items():
        if name in NAMES:
            for one in value:
                order = ("literal", "given", "dropping-particle", "non-dropping-particle", "family")
                said = " ".join(one[part] for part in order if part in one)
                if printed.isdisjoint(one.values()):
                    continue
                for spot in people.telling(said):
                    # Many have the same last name, and here the first one is beside it.
                    if " " in said[spot.start : spot.end] or spot.end - spot.start == len(said):
                        yield said, spot.subject_id
        elif isinstance(value, str) and value in printed:
            for spot in people.telling(value):
                first = parts(people.changed[spot.subject_id].name)[0].split()[0]
                is_first = _key(value[spot.start : spot.end]) == _key(first)
                if not is_first or source.kind in _PERSONAL:
                    yield _around(value, spot.start, spot.end), spot.subject_id


def _relatives(people: _People, links: Iterable[Link], named: set[int]) -> Iterator[Left]:
    """Who keeps the last name that somebody in their family has another one for."""
    told: set[int] = set()
    for link in links:
        for one, other in ((link.from_id, link.to_id), (link.to_id, link.from_id)):
            relative = people.by_id.get(other)
            if (
                one in people.changed
                and relative is not None
                and relative.kind == "person"
                and relative.removed_at is None
                and other not in people.changed
                and other in named
                and other not in told
            ):
                last, its = parts(people.changed[one].name)[1], parts(relative.name)[1]
                if last and _key(last) == _key(its):
                    told.add(other)
                    yield Left("relative_unchanged", other, people.changed[one].name)


def _taken(people: _People) -> Iterator[Left]:
    """Whose stand-in is what somebody else is called in the same book."""
    said: dict[str, set[int]] = {}
    for one in people.by_id.values():
        if one.merged_into is None and one.removed_at is None:
            if one.id in people.changed:
                given = (other["published"] for other in one.others if has_stand_in(other))
                theirs = [one.published, *given]
            else:
                theirs = [one.name, *(other["name"] for other in one.others)]
            for name in theirs:
                said.setdefault(_key(spoken(name)), set()).add(one.id)
    for one in people.changed.values():
        if one.removed_at is None and said[_key(spoken(one.published))] - {one.id}:
            yield Left("stand_in_taken", one.id, one.published, is_in_index=True)
