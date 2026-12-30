"""Makes a release: a chapter or a section as a copy that strangers may read.

People have their published names in it, and its footnotes are finished. Its blocks are built anew
from what is known to be meant for readers, so whatever else is in a text stays behind. Beside the
copy it tells what could still give a real name away. That, the warnings, and the names of who has
no published one are for the author alone.
"""

import copy
import hashlib
import json
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import date
from itertools import takewhile
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.errors import ApiError
from clcbook.exports import stand_ins
from clcbook.exports.book import Entry, Library, read_layout, to_blocks, to_book
from clcbook.exports.printed import printed_strings
from clcbook.exports.typesetting import TypesettingError, put_into_words
from clcbook.models import Audience, Piece, Place, Share, Subject
from clcbook.sources import store
from clcbook.subjects import links
from clcbook.subjects import store as subject_store
from clcbook.subjects.names import spoken
from clcbook.subjects.published import forms, has_one, names_said
from clcbook.writing.document import (
    TAG,
    Doc,
    DocumentError,
    Node,
    cited,
    count_words,
    footnotes,
    marks,
    needed,
    notes,
    plain_text,
    suggestions,
    tag_marks,
    tags,
    take,
    textblocks,
)
from clcbook.writing.find import lines
from clcbook.writing.headings import find, levels, title_of
from clcbook.writing.mentions import Names, refusals

type Block = dict[str, Any]

# What a text can look like in a release. Each is named only where it is so.
_LOOKS = ("b", "i", "sc", "sup", "sub")


@dataclass(frozen=True)
class Problem:
    """What has to be fixed, or ticked as fine, before anything is published."""

    key: str  # the same for as long as it is about the same words
    kind: str  # a stand_ins.Kind, or "holds_guests_section"
    name: str  # whose real name it is, or the title of the section
    words: str  # with some around them
    subject_id: int | None
    source_id: int | None
    heading_id: str | None


@dataclass(frozen=True)
class Release:
    """Only the title and the blocks are for readers."""

    title: str
    blocks: list[Block]
    problems: list[Problem]
    warnings: list[str]  # codes, most with a count: "come_back:2"
    real_names: list[str]  # of the people tagged in it who have no published name
    text_digest: bytes
    names_digest: bytes


class NotThere(Exception):
    """There is no such chapter or section, or it cannot be shared."""


# --- the part


def part_of(piece: Piece, heading_id: str) -> Piece:
    """A copy that no session knows, of all of it for "", or else of that section or topic.

    A section begins with its heading, as a tag in that says whose name is there. It has no title,
    because the chapter's is nowhere in it. Raises NotThere.
    """
    if piece.text is None:  # a part of the book
        raise NotThere
    if not heading_id:
        return _copy(piece, piece.title, copy.deepcopy(piece.text))
    try:
        _, blocks = take(piece.text, heading_id)
    except DocumentError:
        raise NotThere from None
    return _copy(piece, "", {"type": "doc", "content": blocks})


def _copy(piece: Piece, title: str, text: Doc) -> Piece:
    return Piece(
        id=piece.id,
        kind=piece.kind,
        place=piece.place,
        title=title,
        words=count_words(text),
        text=text,
    )


def _text(part: Piece) -> Doc:
    assert part.text is not None  # part_of() gives none without
    return part.text


def _cited_ids(part: Piece) -> set[int]:
    return {one.source_id for one in cited(_text(part))}


# --- what it was made of


def _digest(value: object) -> bytes:
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).digest()


def digests(part: Piece, subjects: Iterable[Subject], library: Library) -> tuple[bytes, bytes]:
    """Of what readers get from the text, and of the published names of whoever is named in it.

    The first is another once the words, a cited source, or the edition is. The second is another
    once somebody who is named there gets a published name, also if nobody ever tagged them.
    """
    edition, sources = library
    ids = _cited_ids(part)
    used = [one for one in sources if one["id"] in ids]
    text = _text(part)
    said = _digest(
        [
            part.title,
            _Cleaning().blocks(to_blocks(text)),
            [note["parts"] for note in footnotes(text)],
            [[one["id"], one["kind"], one["fields"]] for one in used],
            edition,
        ]
    )
    return said, _digest([[one.id, forms(one)] for one in _named(part, subjects, used)])


def _named(
    part: Piece, subjects: Iterable[Subject], sources: Iterable[store.Json]
) -> list[Subject]:
    """Whoever has a published name and is named anywhere in it, tagged or not, or in a source
    that it cites."""
    known = {one.id: one for one in subjects if has_one(one)}
    names = Names({one.id: names_said(one) for one in known.values()}, {})
    found = {
        subject_id
        for words in _every_line(part, sources)
        for subject_ids, _ in names.places(words)
        for subject_id in subject_ids
    }
    return [known[subject_id] for subject_id in sorted(found)]


def _every_line(part: Piece, sources: Iterable[store.Json]) -> Iterator[str]:
    text = _text(part)
    yield from (line.words for line in lines({"title": part.title}, text))
    for note in footnotes(text):
        yield from (one["locator"]["value"] for one in note["parts"] if one.get("locator"))
    for source in sources:
        yield from printed_strings(source["kind"], source["fields"])


# --- the copy


class _Cleaning:
    """Builds blocks anew with nothing in them but what readers may get."""

    def __init__(self) -> None:
        self.left_out = 0  # blocks of a kind that nobody has decided about here

    def blocks(self, given: Iterable[Any]) -> list[Block]:
        found = (self._block(block) for block in given)
        return [block for block in found if block is not None]

    def _block(self, block: Any) -> Block | None:
        match block["t"]:
            case "p":
                return {"t": "p", "runs": self._runs(block["runs"])}
            case "h":
                level = 1 if block["level"] == 1 else 2
                return {"t": "h", "level": level, "runs": self._runs(block["runs"])}
            case "quote":
                return {"t": "quote", "blocks": self.blocks(block["blocks"])}
            case "list":
                items = [self.blocks(item) for item in block["items"]]
                return {"t": "list", "ordered": bool(block["ordered"]), "items": items}
            case "break":
                return {"t": "break"}
        self.left_out += 1
        return None

    def _runs(self, given: Iterable[Any]) -> list[Block]:
        runs: list[Block] = []
        for run in given:
            match run["t"]:
                case "text":
                    looks = {look: True for look in _LOOKS if run.get(look)}
                    last = runs[-1] if runs else {"t": ""}
                    # A place that needed a source had divided them, and nobody is to see that.
                    if last["t"] == "text" and last == {"t": "text", "s": last["s"]} | looks:
                        last["s"] += run["s"]
                    else:
                        runs.append({"t": "text", "s": str(run["s"])} | looks)
                case "br":
                    runs.append({"t": "br"})
                case "note":
                    runs.append({"t": "note", "runs": self._runs(run["runs"])})
        return runs


def _on_its_own(text: Doc) -> tuple[str, Doc, int]:
    """A section as readers get it: its title, all that is under that, and how many footnotes of
    the title have no place there.

    A title that is too long for one is the first paragraph too, as where a section becomes a
    chapter.
    """
    first, *rest = copy.deepcopy(text["content"])
    inline: list[Node] = first.get("content", [])
    title, fits = title_of(plain_text(inline, " "))
    for block in rest:
        if block["type"] == "heading":
            block["attrs"]["level"] = 1
    lost = 0
    if not fits:
        rest.insert(0, {"type": "paragraph", "content": inline})
    elif of_title := [note for note in notes([first]) if note["type"] == "footnote"]:
        opening = takewhile(lambda block: block["type"] != "heading", rest)
        paragraph = next((found for block in opening for found in textblocks(block)), None)
        if paragraph is None:
            lost = len(of_title)
        else:
            # Before the footnotes are made, so that the first to cite a source says all of it.
            paragraph["content"] = [*paragraph.get("content", []), *of_title]
    return title, {"type": "doc", "content": rest}, lost


# --- the names


def _with_published_names(
    piece: Piece, part: Piece, subjects: list[Subject], refused: set[tuple[int, str]]
) -> tuple[Piece, list[stand_ins.Left]]:
    """The part with published names, and where in it a real one is left.

    A tag on more than one paragraph is about a passage, and one on a short line says whose name
    that is. So a tag that goes on outside of the part has to be on one more line here too, or a
    name of somebody else in it would be taken for settled.
    """
    text = _text(part)
    inside = {attrs["id"]: attrs for _, attrs in tag_marks(text["content"])}
    outside = _count_tags(_text(piece)) - _count_tags(text)
    going_on = [{"type": TAG, "attrs": inside[one]} for one in outside if one in inside]
    more = [{"type": "text", "text": " ", "marks": going_on}] if going_on else []
    line = {"type": "paragraph", "content": more}
    longer = _copy(part, part.title, {"type": "doc", "content": [*text["content"], line]})
    changed = stand_ins.change([Entry(longer, None)], subjects, refused)
    made = _text(changed.entries[0].piece)
    found = _copy(part, part.title, {"type": "doc", "content": made["content"][:-1]})
    # What it tells of the index is about subheadings, which no reader of this gets.
    return found, [one for one in changed.left if not one.is_in_index]


def _count_tags(text: Doc) -> Counter[str]:
    return Counter(attrs["id"] for _, attrs in tag_marks(text["content"]))


def _in_order(left: Iterable[stand_ins.Left], every_line: Iterable[str]) -> list[stand_ins.Left]:
    """As they stand in these lines, and after that by source and by person. The names of one line
    are found in no order, and what the author looked at has to be the same as what he publishes."""
    said = list(every_line)

    def place(one: stand_ins.Left) -> tuple[int, int, bool, int, str, int]:
        at = (len(said), 0)
        if one.source_id is None:
            found = ((n, line.find(one.words)) for n, line in enumerate(said) if one.words in line)
            at = next(found, at)
        return (*at, one.source_id is None, one.source_id or 0, one.kind, one.subject_id)

    return sorted(left, key=place)


class _Problems:
    def __init__(self) -> None:
        self.found: list[Problem] = []
        self._keys: Counter[str] = Counter()

    def add(
        self,
        kind: str,
        about: int | str,
        name: str,
        words: str,
        *,
        source: store.Json | None = None,
        **where: Any,
    ) -> None:
        """`about` is the record or the section. The second place with the same words gets a key
        of its own, or a tick for the one would count for the other. For a source all that it says
        counts, as which of several names in it is told can be another each time."""
        said = [kind, about, words if source is None else [source["kind"], source["fields"]]]
        first = _digest(said).hex()
        again = self._keys[first]
        self._keys[first] += 1
        key = _digest([*said, again]).hex() if again else first
        places = {"subject_id": None, "source_id": None, "heading_id": None} | where
        self.found.append(Problem(key, kind, name, words, **places))


def _guests_sections(db: Session, part: Piece, heading_id: str) -> Iterator[tuple[str, str]]:
    """The sections and topics inside this part that are for guests, each with its title."""
    inside = [one for one, _ in levels(_text(part)) if one != heading_id]
    # A share can still have the chapter that its section was in before, so only the heading tells.
    asked = select(Share.heading_id).where(
        Share.audience == Audience.GUESTS, Share.heading_id.in_(inside)
    )
    for_guests = set(db.scalars(asked)) if inside else set()
    for one in inside:
        if one in for_guests:
            yield one, title_of(plain_text(find(_text(part), one).get("content", []), " "))[0]


# --- all of it


def _warnings(part: Piece, removed: set[int], left_out: int, *, is_empty: bool) -> list[str]:
    """`removed` are the sources that are no longer in the list."""
    text = _text(part)
    counts = {
        "come_back": sum(mark.kind == "comeBack" for mark in marks(text)),
        "source_needed": len(needed(text)),
        "suggestions": suggestions(text),
        "unsure_note": sum(note["unsure"] for note in footnotes(text)),
        "source_removed": sum(one.count for one in cited(text) if one.source_id in removed),
        "left_out": left_out,
    }
    found = [f"{code}:{count}" for code, count in counts.items() if count]
    return [*found, "nothing_written"] if is_empty else found


def make(db: Session, piece_id: int, heading_id: str, audience: Audience) -> Release:
    """What would be published now. Raises NotThere, and an ApiError if the footnotes cannot be
    made."""
    piece = db.get(Piece, piece_id)
    if piece is None or piece.place == Place.TRASH:
        raise NotThere
    part = part_of(piece, heading_id)
    subjects, library, layout = subject_store.every(db), store.for_formatter(db), read_layout(db)
    ends = subject_store.ends(db)
    named, left = _with_published_names(piece, part, subjects, refusals(db, ends))

    title, text, left_out = title_of(named.title)[0], _text(named), 0
    if heading_id:
        title, text, left_out = _on_its_own(text)
    entry = Entry(_copy(part, title, text), None)
    book = to_book([entry], layout, date.today(), library, whole=False)
    try:
        put_into_words(book)
    except TypesettingError:
        raise ApiError(503, "citations_failed") from None
    cleaning = _Cleaning()
    blocks = cleaning.blocks(book["pieces"][0]["blocks"])

    cited_ids = _cited_ids(part)
    used = [one for one in store.every(db) if one.id in cited_ids]
    # Readers see the title and the author of the book beside it.
    title_page = [layout.title, layout.subtitle, layout.author]
    beside = stand_ins.beside([Entry(part, None)], subjects, links.every(db), used, title_page)
    by_id = {one.id: one for one in subjects}
    tagged = {ends.get(tag.subject_id, tag.subject_id) for tag in tags(_text(part))}
    by_source = {one["id"]: one for one in library[1] if one["id"] in cited_ids}
    in_it = tagged | {one.id for one in _named(part, subjects, by_source.values())}
    problems = _Problems()
    for one in [
        *_in_order(left, _every_line(part, [])),
        *_in_order(beside, title_page),
    ]:
        # That one is told of the whole book, also of people who are not in this part.
        if one.kind != "stand_in_taken" or one.subject_id in in_it:
            problems.add(
                *(one.kind, one.subject_id, spoken(by_id[one.subject_id].name), one.words),
                subject_id=one.subject_id,
                source=by_source.get(one.source_id) if one.source_id is not None else None,
                source_id=one.source_id,
                heading_id=one.section_id,
            )
    if audience == Audience.PUBLIC:
        for section_id, name in _guests_sections(db, part, heading_id):
            problems.add("holds_guests_section", section_id, name, name, heading_id=section_id)

    in_list = {one.id for one in used if one.removed_at is None}
    text_digest, names_digest = digests(part, subjects, library)
    return Release(
        title=title,
        blocks=blocks,
        problems=problems.found,
        warnings=_warnings(
            part,
            cited_ids - in_list,
            left_out + cleaning.left_out,
            is_empty=count_words(text) == 0 and not footnotes(text),
        ),
        real_names=sorted(
            {
                spoken(by_id[one].name)
                for one in tagged & by_id.keys()
                if by_id[one].kind == "person" and not has_one(by_id[one])
            }
        ),
        text_digest=text_digest,
        names_digest=names_digest,
    )
