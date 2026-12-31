"""What the index of the book prints, and in which order. It is read from the tags in the texts.

Only what sets the pages knows their numbers. So each place in the index has the number of a mark,
and with_marks() puts these marks into the texts: where a tag begins, and where one that stands on
several paragraphs or on many words ends. A mark is a number and nothing else, and prints nothing.
The template looks for a place for it where no letter moves, or hardly.
"""

import copy
import re
import unicodedata
from bisect import bisect_left
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from clcbook.exports.typesetting import Block, IndexEntry, IndexPlace, NoteSpot, Run
from clcbook.models import Subject
from clcbook.subjects.store import follow
from clcbook.writing.document import (
    EMPTY,
    TAG,
    Doc,
    Node,
    Tagged,
    notes,
    plain_text,
    tags,
    textblocks,
    word_spots,
)

if TYPE_CHECKING:  # that module needs this one
    from clcbook.exports.book import Entry

MARK = "indexMark"  # the node that with_marks() puts into a line
_LONGEST_NAME = 25  # a tag on more words than this is a passage, also in one paragraph
_NAME_LENGTH = 60  # what is longer than this is no name, but a passage
_FIRST_WORD = re.compile(r"\s*\S+")


@dataclass(frozen=True)
class Place:
    piece: int  # which of the pieces it is in, counted from 0
    tag_id: str
    mark: int
    end: int | None  # the mark at the end of a passage: on several paragraphs, or on many words
    note: int | None  # the number of the footnote in whose words it stands
    photo: bool = False  # they are in a photo, and no tag is there


@dataclass
class Sub:
    words: str
    places: list[Place] = field(default_factory=list)


@dataclass
class Name:
    """An entry. With places of its own or under its subheadings, it can point to others too. One
    that has none does nothing else."""

    name: str
    letter: str  # that it stands under, or "" for a number or a sign
    places: list[Place] = field(default_factory=list)
    subs: list[Sub] = field(default_factory=list)
    points_to: list[str] = field(default_factory=list)  # the names of other entries


@dataclass
class Index:
    entries: list[Name]

    def places(self) -> list[Place]:
        """All of them, in the order of the index."""
        lists = ([one.places, *(sub.places for sub in one.subs)] for one in self.entries)
        return [place for each in lists for places in each for place in places]


@dataclass(frozen=True)
class OfSubject:
    """A tag, and the record that it counts for: the one at the end if its own was merged into
    another, and None if there is no such record."""

    piece: int
    tag: Tagged
    subject: Subject | None

    @property
    def prints(self) -> bool:
        return self.subject is not None and self.subject.removed_at is None


@dataclass(frozen=True)
class OfPhoto:
    """A photo that is printed, and who is in it."""

    piece: int
    mark: int
    people: tuple[int, ...]


def pictured(
    photos: Iterable[OfPhoto], subjects: Iterable[Subject]
) -> Iterator[tuple[OfPhoto, Subject]]:
    """Everyone in these photos who has an entry, once for each photo."""
    by_id = {subject.id: subject for subject in subjects}
    ends = follow({one.id: one.merged_into for one in by_id.values() if one.merged_into})
    for photo in photos:
        for subject_id in dict.fromkeys(ends.get(one, one) for one in photo.people):
            subject = by_id.get(subject_id)
            if subject is not None and subject.removed_at is None:
                yield photo, subject


def tagged(entries: Sequence[Entry], subjects: Iterable[Subject]) -> Iterator[OfSubject]:
    """The tags in these pieces that are no passing mentions, in the order of the book."""
    by_id = {subject.id: subject for subject in subjects}
    ends = follow({one.id: one.merged_into for one in by_id.values() if one.merged_into})
    for number, entry in enumerate(entries):
        for tag in tags(entry.piece.text or EMPTY):
            if tag.listed:
                end = ends.get(tag.subject_id, tag.subject_id)
                yield OfSubject(number, tag, by_id.get(end))


def build(
    entries: Sequence[Entry],
    subjects: Iterable[Subject],
    photos: Sequence[OfPhoto] = (),
    *,
    for_word: bool = False,
) -> Index:
    """The index of these pieces, sorted. It has no entries if nothing in them is tagged and nobody
    is in a photo.

    In a footnote each tag has a mark of its own `for_word`, and else the note has one for all."""
    found: dict[int, tuple[Subject, Name, dict[str, Sub]]] = {}
    numbers: dict[tuple[int, str], int] = {}  # of the notes in each piece, by their ids
    marks: dict[tuple[int, str], int] = {}  # of the notes that have one by now
    for number, entry in enumerate(entries):
        all_notes = notes((entry.piece.text or EMPTY)["content"])
        ids = [note["attrs"]["id"] for note in all_notes if note["type"] == "footnote"]
        numbers |= {(number, note_id): at for at, note_id in enumerate(ids, 1)}
    long = [_long(entry.piece.text or EMPTY) for entry in entries]
    subjects = list(subjects)
    last = max((photo.mark for photo in photos), default=0)
    for one in tagged(entries, subjects):
        if one.subject is None or not one.prints:
            continue
        tag, end, note = one.tag, None, None
        if tag.note_id is None:
            mark = last = last + 1
            if tag.blocks > 1 or tag.id in long[one.piece]:
                end = last = last + 1
        else:
            here = (one.piece, tag.note_id)
            if here not in marks or for_word:
                marks[here] = last = last + 1
            mark, note = marks[here], numbers[here]
        new = Name(one.subject.name, _letter(one.subject.name))
        _, name, subs = found.setdefault(one.subject.id, (one.subject, new, {}))
        words = " ".join(tag.sub.split())
        of = subs.setdefault(_alike(words), Sub(words)) if words else name
        of.places.append(Place(one.piece, tag.id, mark, end, note))
    for photo, subject in pictured(photos, subjects):
        new = Name(subject.name, _letter(subject.name))
        _, name, _ = found.setdefault(subject.id, (subject, new, {}))
        name.places.append(Place(photo.piece, "", photo.mark, None, None, photo=True))
    for _, name, subs in found.values():
        name.subs = sorted(subs.values(), key=lambda sub: _order_under_a_name(sub.words))
    names = [name for _, name, _ in found.values()]
    _add_pointers(names, [(subject, name) for subject, name, _ in found.values()])
    return Index(sorted(names, key=lambda name: order(name.name)))


def _long(text: Doc) -> set[str]:
    """The ids of the tags that stand on many words of one paragraph."""
    found: set[str] = set()
    for block in text["content"]:
        for line in textblocks(block):
            said: dict[str, str] = {}
            for node in line.get("content", []):
                for tag_id in _tag_ids(node):
                    said[tag_id] = said.get(tag_id, "") + plain_text([node], " ")
            for tag_id, words in said.items():
                if sum(1 for _ in word_spots(words)) > _LONGEST_NAME:
                    found.add(tag_id)
    return found


def same_names(subjects: Iterable[Subject]) -> list[list[Subject]]:
    """Those whose entries look the same, by the alphabet."""
    by_name: dict[str, list[Subject]] = {}
    for subject in sorted(subjects, key=lambda one: (order(one.name)[0], one.id)):
        by_name.setdefault(_alike(" ".join(subject.name.split())), []).append(subject)
    return [alike for alike in by_name.values() if len(alike) > 1]


def _add_pointers(names: list[Name], records: list[tuple[Subject, Name]]) -> None:
    """From the other names that are to have one. Where there is an entry of that very name, the
    pointer stands there."""
    by_name: dict[str, Name] = {}
    for name in names:
        by_name.setdefault(_alike(name.name), name)
    for subject, name in sorted(records, key=lambda record: order(record[1].name)):
        for other in subject.others:
            if not other["points"] or _alike(other["name"]) == _alike(name.name):
                continue
            there = by_name.get(_alike(other["name"]))
            if there is None:
                there = by_name[_alike(other["name"])] = Name(other["name"], _letter(other["name"]))
                names.append(there)
            if name.name not in there.points_to:
                there.points_to.append(name.name)


# --- the order

# Letters that are no other letter with an accent, but stand where these do.
_AS = str.maketrans(
    {"ø": "o", "ł": "l", "đ": "d", "ħ": "h", "ð": "d", "þ": "th", "æ": "ae", "œ": "oe"}
)
_NUMBER_OR_LETTERS = re.compile(r"\d+|[^\W\d_]+")

_SIGNS = ("", "(", ",")  # in the order in which they come
_UP_TO_A_SIGN = re.compile(r"(^|[,(])([^,(]*)")
# Articles, prepositions, and conjunctions.
_SMALL_WORDS = re.compile(
    r"\W*(?:a|about|above|across|after|against|along|among|an|and|around|as|at|before|behind|below"
    r"|beside|between|beyond|but|because|by|despite|during|except|for|from|in|into|like|near|nor"
    r"|of|off|on|onto|or|over|per|since|than|the|through|throughout|to|toward|towards|under|until"
    r"|up|upon|via|while|with|within|without)\s+(?=.*\w)",
    re.IGNORECASE,
)

type _Part = tuple[int, int, str]
type _Order = tuple[tuple[tuple[int, tuple[_Part, ...]], ...], str]


def _alike(name: str) -> str:
    """The same for two names that differ in capitals only."""
    return unicodedata.normalize("NFC", name).casefold()


def _parts(words: str) -> tuple[_Part, ...]:
    """The numbers and the letters in it. Letters that only a space or a sign divides are one."""
    apart = unicodedata.normalize("NFKD", words).casefold()
    plain = "".join(char for char in apart if not unicodedata.combining(char)).translate(_AS)
    parts: list[_Part] = []
    for found in _NUMBER_OR_LETTERS.findall(plain):
        if found[0].isdecimal():
            parts.append((0, int(found), ""))
        elif parts and parts[-1][0] == 1:
            parts[-1] = (1, 0, parts[-1][2] + found)
        else:
            parts.append((1, 0, found))
    return tuple(parts)


def order(name: str) -> _Order:
    """What names are sorted by: letter by letter up to a comma or a parenthesis, and then what
    follows it, as the Chicago Manual advises. Where two are the same so far, one that ends comes
    first, then a parenthesis, a comma, and more letters. Numbers come before letters."""
    pieces: list[tuple[int, tuple[_Part, ...]]] = []
    for sign, words in _UP_TO_A_SIGN.findall(name):
        if parts := _parts(words):
            pieces.append((_SIGNS.index(sign) if pieces else 0, parts))
    return tuple(pieces), name


def _order_under_a_name(words: str) -> _Order:
    """Of a subheading. The small words that it begins with are not looked at."""
    rest = words
    while found := _SMALL_WORDS.match(rest):
        rest = rest[found.end() :]
    return order(rest)[0], words


def _letter(name: str) -> str:
    first = next(iter(_parts(name)), (0, 0, ""))
    return first[2][:1].upper()


# --- the marks


def with_marks(text: Doc, places: Iterable[Place], *, after_words: bool = False) -> Doc:
    """The text with a mark at each of these places in it. A footnote has its marks on itself.

    A tag can stand on a stop, so this goes before without_private(), which leaves the marks.

    In a Word file a mark stands `after_words` that it is about. For a passage, which may go on over
    the page, these are its first word.
    """
    by_tag = {place.tag_id: place for place in places}
    if not by_tag:
        return text
    text = copy.deepcopy(text)
    lines = [line for block in text["content"] for line in textblocks(block) if "content" in line]
    ends: dict[str, tuple[int, int]] = {}
    lengths: dict[str, int] = {}
    for number, line in enumerate(lines):
        for at, node in enumerate(line["content"]):
            for tag_id in _tag_ids(node):
                ends[tag_id] = (number, at)
                lengths[tag_id] = lengths.get(tag_id, 0) + len(node.get("text", ""))
    names = {
        place.tag_id
        for place in by_tag.values()
        if after_words and place.end is None and lengths.get(place.tag_id, 0) <= _NAME_LENGTH
    }
    begun = set(names)
    for number, line in enumerate(lines):
        content: list[Node] = []
        begins: dict[int, list[tuple[int, int]]] = {}  # by node: how far into it, and the mark
        for at, node in enumerate(line["content"]):
            here = [by_tag[tag_id] for tag_id in _tag_ids(node) if tag_id in by_tag]
            for place in here:
                if place.tag_id not in begun:
                    begun.add(place.tag_id)
                    where, cut = at, 0
                    if after_words:
                        where, cut = _after_first_word(line["content"], at, place.tag_id)
                    begins.setdefault(where, []).append((cut, place.mark))
            done = 0
            for cut, mark in sorted(begins.get(at, [])):
                if cut > done:
                    content.append({**node, "text": node["text"][done:cut]})
                    done = cut
                content.append({"type": MARK, "mark": mark, "end": False})
            if done:
                node = {**node, "text": node["text"][done:]}
            if node["type"] == "footnote":
                if after_words:
                    node["spots"] = _spots_in(node, by_tag)
                for tag_id in () if after_words else _tag_ids_in(node):
                    if tag_id in by_tag:
                        node["mark"] = by_tag[tag_id].mark
            if not done or node["text"]:
                content.append(node)
            for place in here:
                last = place.mark if place.tag_id in names else place.end
                if last is not None and ends[place.tag_id] == (number, at):
                    content.append({"type": MARK, "mark": last, "end": True})
        line["content"] = content
    return text


def _after_first_word(nodes: list[Node], at: int, tag_id: str) -> tuple[int, int]:
    """Which of these nodes the first word of a tag ends in, and how far into it. The tag begins at
    `at`. A look, a suggestion, or a stop can divide the word."""
    ends: list[tuple[int, int]] = []  # of each text: which node it is, and how far all goes
    words = ""
    for number, node in enumerate(nodes[at:], at):
        if node["type"] == "text" and tag_id in _tag_ids(node):
            words += node["text"]
            ends.append((number, len(words)))
        elif node["type"] != "stop":
            break
    first = _FIRST_WORD.match(words)
    if first is None:
        return at, 0
    number, end = next(one for one in ends if one[1] >= first.end())
    return number, len(nodes[number]["text"]) - (end - first.end())


def _tag_ids(node: Node) -> list[str]:
    return [mark["attrs"]["id"] for mark in node.get("marks", []) if mark["type"] == TAG]


def _tag_ids_in(note: Node) -> Iterator[str]:
    for part in note["attrs"]["parts"]:
        for child in part.get("content", []):
            yield from _tag_ids(child)


def _spots_in(note: Node, by_tag: dict[str, Place]) -> list[NoteSpot]:
    """Where the marks for Word stand in it: after the tagged words, or the first of many."""
    spans: dict[str, tuple[int, int, int]] = {}  # the part, and where the words begin and end
    parts: list[str] = []
    for part in note["attrs"]["parts"]:
        if part["type"] != "words":
            continue
        parts.append("")
        for child in part["content"]:
            at = len(parts[-1])
            parts[-1] += child["text"]
            for tag_id in _tag_ids(child):
                number, begin, _ = spans.get(tag_id, (len(parts) - 1, at, 0))
                if number == len(parts) - 1:
                    spans[tag_id] = (number, begin, len(parts[-1]))
    spots: list[NoteSpot] = []
    for tag_id, (number, begin, end) in spans.items():
        if tag_id not in by_tag:
            continue
        words = parts[number][begin:end]
        first = _FIRST_WORD.match(words)
        length = first.end() if first and len(words) > _NAME_LENGTH else len(words.rstrip())
        spots.append(
            {"mark": by_tag[tag_id].mark, "parts": parts[: number + 1], "at": begin + length}
        )
    return spots


def add_mark(runs: list[Run], mark: int, is_end: bool) -> None:
    """Puts a mark behind these runs. The words that come next may join it."""
    last = runs[-1] if runs else None
    if last is None or last["t"] != "text":
        last = {"t": "text", "s": "", "b": False, "i": False}
        runs.append(last)
    last.setdefault("marks", []).append((length(last["s"]), mark, is_end))


def length(words: str) -> int:
    """As typeset/book/text.typ counts the characters."""
    return len(words.replace("\r\n", "\n").replace("\u200b", ""))


def settle(blocks: list[Block]) -> list[int]:
    """Takes the marks out of lines that do not print, and gives them to the next that does, or to
    the one before for the end of a passage. If no line prints, these are the marks it gives back.

    In a heading they stand at its edges, since no page ends between its words.
    """
    lines = list(_lines(blocks))
    printed = [at for at, (_, runs) in enumerate(lines) if _has_words(runs)]
    left: list[int] = []
    begins: dict[int, list[int]] = {}
    ends: dict[int, list[int]] = {}
    for at, (is_heading, runs) in enumerate(lines):
        after = bisect_left(printed, at)  # which of them is the next, if this is none itself
        before = after if printed[after : after + 1] == [at] else after - 1
        if before == after and not is_heading:
            continue
        for mark, is_end in _taken(runs):
            if not printed:
                left.append(mark)
            elif before >= 0 and (is_end or after == len(printed)):
                ends.setdefault(printed[before], []).append(mark)
            else:
                begins.setdefault(printed[after], []).append(mark)
    for at, marks in begins.items():
        runs = lines[at][1]
        if runs[0]["t"] != "text":
            runs.insert(0, {"t": "text", "s": "", "b": False, "i": False})
        first = runs[0]
        assert first["t"] == "text"
        first["marks"] = [*((0, mark, False) for mark in marks), *first.get("marks", [])]
    for at, marks in ends.items():
        for mark in marks:
            add_mark(lines[at][1], mark, True)
    return left


def _lines(blocks: list[Block]) -> Iterator[tuple[bool, list[Run]]]:
    """The runs of each paragraph and heading, and whether it is a heading."""
    for block in blocks:
        match block["t"]:
            case "p" | "h":
                yield block["t"] == "h", block["runs"]
            case "quote":
                yield from _lines(block["blocks"])
            case "list":
                for item in block["items"]:
                    yield from _lines(item)


def _has_words(runs: list[Run]) -> bool:
    """As has-words() in typeset/book/text.typ."""
    return any(
        run["t"] in ("note", "needed") or (run["t"] == "text" and run["s"].strip()) for run in runs
    )


def _taken(runs: list[Run]) -> list[tuple[int, bool]]:
    """The marks of these runs, which have none after it."""
    found: list[tuple[int, bool]] = []
    kept: list[Run] = []
    for run in runs:
        if run["t"] == "text" and "marks" in run:
            found += [(mark, is_end) for _, mark, is_end in run.pop("marks")]
            if run["s"] == "":  # it was there for the mark
                continue
        kept.append(run)
    runs[:] = kept
    return found


# --- for the templates


def to_print(index: Index) -> list[IndexEntry]:
    return [
        {
            "name": one.name,
            "letter": one.letter,
            "places": _places(one.places),
            "subs": [{"words": sub.words, "places": _places(sub.places)} for sub in one.subs],
            "points_to": one.points_to,
        }
        for one in index.entries
    ]


def _places(places: list[Place]) -> list[IndexPlace]:
    printed: list[IndexPlace] = []
    for place in places:
        printed.append({"mark": place.mark, "end": place.end, "note": place.note})
        if place.photo:
            printed[-1]["photo"] = True
    return printed
