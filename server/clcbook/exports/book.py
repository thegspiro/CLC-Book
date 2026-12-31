"""From the outline and the texts to the book as the templates take it, and the checks before.

What is printed goes through without_private(). Only the checks look at the private marks.
"""

import copy
import re
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, Literal, get_args

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session, defer

from clcbook.exports import index, photos, stand_ins, typesetting
from clcbook.exports.characters import missing
from clcbook.exports.looks import DEFAULT_LOOK, DEFAULT_PAGE_SIZE
from clcbook.exports.printed import printed_strings, strings
from clcbook.exports.typesetting import Block, Book, Json, Kind, Note, Only, Photo, Run, Text
from clcbook.exports.word_file import layout_of
from clcbook.models import (
    NAMES_NOTE,
    BookLayout,
    PhotoPerson,
    PhotoState,
    Piece,
    PieceKind,
    Place,
    Source,
    Subject,
)
from clcbook.models import Photo as LibraryPhoto
from clcbook.sources import store
from clcbook.sources.fields import NAMES
from clcbook.subjects.links import Link
from clcbook.uploads.files import path_of
from clcbook.writing.document import (
    EXCERPT_LENGTH,
    Doc,
    Node,
    marks,
    plain_text,
    textblocks,
    typed_words,
    without_private,
)
from clcbook.writing.outline import chapters, members

LAYOUT_ID = 1  # of the one row in book_layout
MOST_PLACES = 50
# What is shown while a look is chosen: the first chapter with so many words, and no more of it.
SHOWN_FROM_WORDS = 50
SHOWN_WORDS = 1_500

# The edition and every source, as store.for_formatter() gives them.
type Library = tuple[str, list[Json]]
# Whether people have their published names in a file, or their real ones.
type WhichNames = Literal["published", "real"]


class PieceNotFound(Exception):
    """A piece was chosen that is not there, or cannot be chosen."""


# --- reading


def read_layout(db: Session) -> BookLayout:
    """How the book looks. Until somebody has saved it, the defaults, which are not stored."""
    return db.get(BookLayout, LAYOUT_ID) or BookLayout(
        id=LAYOUT_ID,
        look=DEFAULT_LOOK,
        page_size=DEFAULT_PAGE_SIZE,
        title="",
        subtitle="",
        author="",
        names_note=NAMES_NOTE,
    )


def read_pieces(db: Session, *, with_texts: bool) -> list[Piece]:
    """All that is in the outline. A piece that went into another is in the trash, and so is not
    among them."""
    every = select(Piece).where(Piece.place != Place.TRASH)
    return list(db.scalars(every if with_texts else every.options(defer(Piece.text))))


def read_photos(db: Session, data_dir: Path) -> photos.Library:
    """What a book needs of each photo in the library."""
    people: dict[int, list[int]] = {}
    in_order = select(PhotoPerson.photo_id, PhotoPerson.subject_id).order_by(PhotoPerson.position)
    for photo_id, subject_id in db.execute(in_order):
        people.setdefault(photo_id, []).append(subject_id)
    rows = db.execute(
        select(
            *(LibraryPhoto.id, LibraryPhoto.caption, LibraryPhoto.credit, LibraryPhoto.state),
            *(LibraryPhoto.width, LibraryPhoto.height, LibraryPhoto.removed_at),
            *(LibraryPhoto.sha256, LibraryPhoto.extension),
        )
    )
    found: dict[int, photos.Record] = {}
    for row in rows:
        # Also of one that still waits for its copies.
        original = path_of(data_dir, row.sha256, row.extension)
        found[row.id] = photos.Record(
            caption=row.caption,
            credit=row.credit,
            width=row.width or 0,
            height=row.height or 0,
            people=tuple(people.get(row.id, ())),
            original=original,
            is_removed=row.removed_at is not None,
            is_faulty=row.state == PhotoState.FAULTY or not original.is_file(),
        )
    return found


def citations_state(db: Session) -> tuple[str, int, int]:
    """Is another as soon as the edition or a source is, and costs no reading of the sources.

    Nothing deletes a source, and its revision only grows. Removing one changes no footnote.
    """
    revisions = func.coalesce(func.sum(Source.revision), 0)
    count, total = db.execute(select(func.count(), revisions).select_from(Source)).one()
    return store.edition(db), count, int(total)


# --- which pieces


@dataclass(frozen=True)
class Entry:
    piece: Piece
    number: int | None  # of a part or a chapter in the book


def chosen(pieces: Iterable[Piece], piece_ids: Sequence[int] | None) -> list[Entry]:
    """These pieces in the order of the outline, or the whole book.

    They keep the numbers they have in the whole book. Raises PieceNotFound.
    """
    every = list(pieces)
    parts = [p for p in members(every, Place.BODY) if p.kind == PieceKind.PART]
    numbers = {
        piece.id: number for row in (parts, chapters(every)) for number, piece in enumerate(row, 1)
    }
    body: list[Piece] = []
    for piece in members(every, Place.BODY):
        body.append(piece)
        if piece.kind == PieceKind.PART:
            body += members(every, Place.BODY, piece.id)
    order = [*members(every, Place.FRONT), *body, *members(every, Place.BACK)]
    if piece_ids is not None:
        order += [*members(every, Place.LOOSE), *members(every, Place.ASIDE)]
        wanted = set(piece_ids)
        order = [p for p in order if p.id in wanted and p.kind != PieceKind.PART]
        if len(order) != len(piece_ids):  # unknown, a part, or named twice
            raise PieceNotFound
    return [Entry(piece, numbers.get(piece.id)) for piece in order]


# --- from a text to blocks


def _note(parts: list[Json]) -> list[Run]:
    """The words that were typed. What cites a source gets its runs from the formatter, in the
    process that typesets: see typesetting.py."""
    runs: list[Run] = []
    for node in typed_words(parts):
        _add_text(runs, node)
    return runs


def _add_text(runs: list[Run], node: Node) -> None:
    """Adds a text, to the last run if that has the same style, or if it only holds a mark."""
    styles = {mark["type"] for mark in node.get("marks", [])}
    new: Text = {"t": "text", "s": node["text"], "b": "bold" in styles, "i": "italic" in styles}
    last = runs[-1] if runs else None
    if last is None or last["t"] != "text":
        runs.append(new)
    elif last["s"] == "" or (last["b"], last["i"]) == (new["b"], new["i"]):
        runs[-1] = {**last, **new, "s": last["s"] + new["s"]}
    else:
        # A tag that begins here is about these words, and not about those before them.
        at_end = index.length(last["s"])
        begins = [one for one in last.get("marks", []) if one[0] == at_end and not one[2]]
        if begins:
            last["marks"] = [one for one in last["marks"] if one not in begins]
            new["marks"] = [(0, mark, is_end) for _, mark, is_end in begins]
            if not last["marks"]:
                del last["marks"]
        runs.append(new)


def _inline(node: Node) -> list[Node]:
    content: list[Node] = node.get("content", [])
    return content


def _runs(nodes: list[Node]) -> list[Run]:
    runs: list[Run] = []
    for node in nodes:
        match node["type"]:
            case "text":
                _add_text(runs, node)
            case "hardBreak":
                runs.append({"t": "br"})
            case "footnote":
                note: Note = {"t": "note", "runs": _note(node["attrs"]["parts"])}
                if "mark" in node:
                    note["mark"] = node["mark"]
                if node.get("spots"):
                    note["spots"] = node["spots"]
                runs.append(note)
            case "sourceNeeded":
                runs.append({"t": "needed"})
            case index.MARK:
                index.add_mark(runs, node["mark"], node["end"])
            case other:
                raise ValueError(f"no way to print a {other}")
    return runs


def _blocks(nodes: list[Node], pictures: Mapping[str, Photo] | None = None) -> list[Block]:
    """`pictures` has the photos that print, by the id of their block. Any other is left out."""
    blocks: list[Block] = []
    for node in nodes:
        match node["type"]:
            case "paragraph":
                blocks.append({"t": "p", "runs": _runs(_inline(node))})
            case "heading":
                level = node["attrs"]["level"]
                blocks.append({"t": "h", "level": level, "runs": _runs(_inline(node))})
            case "blockquote":
                blocks.append({"t": "quote", "blocks": _blocks(node["content"])})
            case "bulletList" | "orderedList":
                items = [_blocks(item["content"]) for item in node["content"]]
                ordered = node["type"] == "orderedList"
                blocks.append({"t": "list", "ordered": ordered, "items": items})
            case "sceneBreak":
                blocks.append({"t": "break"})
            case "photo":
                if pictures and node["attrs"]["id"] in pictures:
                    blocks.append(pictures[node["attrs"]["id"]])
            case other:
                raise ValueError(f"no way to print a {other}")
    return blocks


def without_needed(text: Doc) -> Doc:
    """For a reading copy, which does not say where a source is still needed. The space before it
    goes too, if the words go on with one or with a stop."""
    text = copy.deepcopy(text)
    for block in text["content"]:
        for line in textblocks(block):
            kept: list[Node] = []
            is_gone = False
            for node in line.get("content", []):
                if node["type"] == "sourceNeeded":
                    is_gone = True
                    continue
                if is_gone and node["type"] == "text" and _GOES_ON.match(node["text"]):
                    _drop_last_space(kept)
                is_gone = is_gone and node["type"] == "stop"
                kept.append(node)
            if is_gone:
                _drop_last_space(kept)
            if "content" in line:
                line["content"] = kept
    return text


_GOES_ON = re.compile(r"[\s,.;:!?)\]\u2019\u201d]")


def _drop_last_space(line: list[Node]) -> None:
    last = next((node for node in reversed(line) if node["type"] != "stop"), None)
    if last is not None and last["type"] == "text":
        last["text"] = last["text"].rstrip(" ")


def _lines(text: Doc) -> Iterator[tuple[str | None, list[Node]]]:
    """What is in each paragraph and heading, with the heading that it is under."""
    heading_id: str | None = None
    for block in text["content"]:
        for textblock in textblocks(block):
            if textblock["type"] == "heading":
                heading_id = textblock["attrs"]["id"]
            yield heading_id, _inline(textblock)


def to_blocks(text: Doc) -> list[Block]:
    blocks = _blocks(without_private(text)["content"])
    index.settle(blocks)
    return blocks


def _footnotes(text: Doc) -> list[Json]:
    """What the formatter takes of each, in the order of the text."""
    return [node["attrs"] for _, line in _lines(text) for node in line if _is_note(node)]


def _is_note(node: Node) -> bool:
    return bool(node["type"] == "footnote")


def _cited(notes: Iterable[Json]) -> Iterator[Json]:
    """The parts of these footnotes that cite a source."""
    return (part for note in notes for part in note["parts"] if part["type"] == "source")


# --- the book


def _text(piece: Piece) -> Doc:
    return piece.text or {"type": "doc", "content": []}  # a part has none


def _book(layout: BookLayout, day: date, pieces: list[typesetting.Piece], *, whole: bool) -> Book:
    return {
        "look": layout.look,
        "page_size": layout.page_size,
        "date": f"{day:%B} {day.day}, {day.year}",
        "title": layout.title,
        "subtitle": layout.subtitle,
        "author": layout.author,
        "title_page": whole,
        "contents": whole,
        "pieces": pieces,
        "bibliography": [],  # comes from the formatter too
        "bibliography_only": False,
        "index": [],
        "index_only": False,
        "photo_list": False,
        "photos_only": False,
        "first_page": 1,
    }


def _add_citations(
    book: Book, chapters: list[list[Json]], library: Library, *, whole: bool
) -> None:
    """What the formatter is to put into words. A book that cites nothing does without it."""
    edition, sources = library
    is_listed = whole and any(source["always_listed"] for source in sources)
    if is_listed or any(True for notes in chapters for _ in _cited(notes)):
        book["citations"] = {
            "edition": edition,
            "sources": sources,
            "chapters": chapters,
            "bibliography": whole,
        }


def to_book(
    entries: list[Entry],
    layout: BookLayout,
    day: date,
    library: Library,
    *,
    subjects: Iterable[Subject] | None = None,
    names_note: str = "",
    whole: bool,
    only: Only | None = None,
    kind: Kind = "draft",
    library_of_photos: photos.Library | None = None,
    photo_list: bool = False,
) -> Book:
    """Only the whole book has an index, and only if it is given the records of the people, places,
    and things. A Word file has the marks for it elsewhere. The `names_note` tells
    the readers that names were changed, which was done before this: see stand_ins.py."""
    for_word, paper = kind == "word", _paper(kind, layout)
    texts = [_text(entry.piece) for entry in entries]
    if kind == "reading":
        texts = [without_needed(text) for text in texts]
    all_photos = photos.placed([entry.piece for entry in entries], library_of_photos or {})
    printed = [one for one in all_photos if one.prints]
    has_index = whole and subjects is not None
    its_index = index.build(
        *(entries if has_index else [], subjects or []),
        photos.in_index(printed) if has_index else [],
        for_word=for_word,
    )
    places: dict[int, list[index.Place]] = {}
    for place in its_index.places():
        if not place.photo:
            places.setdefault(place.piece, []).append(place)
    pictures: dict[int, dict[str, Photo]] = {}
    for mark, one in enumerate(printed, 1):
        block = photos.to_block(one, mark, paper)
        pictures.setdefault(one.piece, {})[one.id] = block
    pieces = [
        _piece(
            entry,
            index.with_marks(text, places.get(number, []), after_words=for_word),
            pictures.get(number, {}),
        )
        for number, (entry, text) in enumerate(zip(entries, texts, strict=True))
    ]
    book = _book(layout, day, pieces, whole=whole)
    _add_citations(book, [_footnotes(without_private(t)) for t in texts], library, whole=whole)
    if names_note.strip():
        book["names_note"] = names_note
    book["bibliography_only"] = only == "bibliography"
    book["index"], book["index_only"] = index.to_print(its_index), only == "index"
    book["photo_list"], book["photos_only"] = whole and photo_list, only == "photos"
    if paper is not None:  # also for a part alone, whose page numbers are those of the book
        book["originals"] = photos.originals(printed, paper)
    return book


def _paper(kind: Kind, layout: BookLayout) -> photos.Paper | None:
    """What the photos are printed on, if they are."""
    if kind == "reading":
        return photos.READING
    if kind != "word":
        return None
    page = layout_of(layout.look, layout.page_size)
    return photos.in_word(page.text_width / 72, page.text_height / 72)


def _piece(entry: Entry, text: Doc, pictures: Mapping[str, Photo]) -> typesetting.Piece:
    blocks = _blocks(without_private(text)["content"], pictures)
    left = index.settle(blocks)
    piece: typesetting.Piece = {
        "kind": entry.piece.kind.value,
        "number": entry.number,
        "title": entry.piece.title,
        "blocks": blocks,
    }
    if left:
        piece["marks"] = left
    return piece


def listed(entries: list[Entry], sources: Iterable[Source]) -> list[Source]:
    """What the bibliography of these pieces is made of.

    The formatter leaves out of it what no reader could look up, such as a letter in no archive.
    So there may be no bibliography although this finds something, but never the other way round.
    """
    notes = (note for entry in entries for note in _footnotes(_text(entry.piece)))
    cited = {part["source_id"] for part in _cited(notes)}
    return [
        source
        for source in sources
        if source.id in cited or (source.always_listed and source.removed_at is None)
    ]


def printed_photos(entries: list[Entry], library: photos.Library) -> list[photos.Placed]:
    return [one for one in photos.placed([e.piece for e in entries], library) if one.prints]


def has_index(
    entries: list[Entry], subjects: Iterable[Subject], library: photos.Library | None = None
) -> bool:
    """Whether the index of these pieces has an entry."""
    subjects = list(subjects)
    if any(one.prints for one in index.tagged(entries, subjects)):
        return True
    seen = photos.in_index(printed_photos(entries, library or {}))
    return any(True for _ in index.pictured(seen, subjects))


# --- the pages for choosing a look


def to_show(pieces: Iterable[Piece]) -> Entry | None:
    """The first chapter that has enough words to show a look, if there is one."""
    enough = (
        Entry(piece, number)
        for number, piece in enumerate(chapters(pieces), 1)
        if piece.words >= SHOWN_FROM_WORDS
    )
    return next(enough, None)


def shown_pages(entry: Entry, layout: BookLayout, day: date, library: Library) -> Book:
    text = without_private(_text(entry.piece))
    blocks = first_words(_blocks(text["content"]), SHOWN_WORDS)
    piece: typesetting.Piece = {
        "kind": entry.piece.kind.value,
        "number": entry.number,
        "title": entry.piece.title,
        "blocks": blocks,
    }
    book = _book(layout, day, [piece], whole=False)
    # Only the first notes are left. No later one changes what they say.
    notes = _footnotes(text)[: len(list(typesetting.notes_in(blocks)))]
    _add_citations(book, [notes], library, whole=False)
    return book


def sample_pages(layout: BookLayout, day: date) -> Book:
    """For a book that has no such chapter yet."""
    sample: typesetting.Piece = {
        "kind": "chapter",
        "number": 1,
        "title": "The Road by the River",
        "blocks": _SAMPLE,
    }
    return _book(layout, day, [sample], whole=False)


def first_words(blocks: list[Block], count: int) -> list[Block]:
    """The blocks up to that many words. The last may end in the middle."""
    return _Cut(count).blocks(blocks)


class _Cut:
    def __init__(self, count: int) -> None:
        self.left = count

    def blocks(self, given: list[Block]) -> list[Block]:
        kept: list[Block] = []
        for block in given:
            if self.left <= 0:
                break
            match block["t"]:
                case "p":
                    kept.append({"t": "p", "runs": self.runs(block["runs"])})
                case "h":
                    runs = self.runs(block["runs"])
                    kept.append({"t": "h", "level": block["level"], "runs": runs})
                case "quote":
                    kept.append({"t": "quote", "blocks": self.blocks(block["blocks"])})
                case "list":
                    items = [self.blocks(item) for item in block["items"]]
                    items = [item for item in items if item]
                    kept.append({"t": "list", "ordered": block["ordered"], "items": items})
                case "break" | "photo":
                    kept.append(block)
        return kept

    def runs(self, given: list[Run]) -> list[Run]:
        kept: list[Run] = []
        for run in given:
            if self.left <= 0:
                break
            if run["t"] == "text":
                ends = [found.end() for found in re.finditer(r"\S+", run["s"])]
                if len(ends) > self.left:
                    run = {**run, "s": run["s"][: ends[self.left - 1]]}
                self.left -= len(ends)
            kept.append(run)
        return kept


# --- the checks

Code = Literal[
    "come_back",
    "re_edit",
    "source_needed",
    "source_removed",
    "source_missing",
    "subject_removed",
    "subject_missing",
    "same_name",
    "unsure_note",
    "nothing_written",
    "missing_characters",
    "photo_removed",
    "photo_faulty",
    "photo_no_caption",
    "photo_small",
    "no_title",
    # These are only of a file with published names: see stand_ins.py.
    "name_untagged",
    "name_out_of_reach",
    "stand_in_missing",
    "photo_names_person",
    "source_names_person",
    "relative_unchanged",
    "stand_in_taken",
]


class CheckPlace(BaseModel):
    """`title` is the piece's. `excerpt` is words at the place, the name of a source or a record
    that was removed, or the characters that are missing. For a record that has the name of another
    it is where the first tag for it is.

    `source_id` is there if it is about one source, and `subject_id` if it is about the record of
    a person, place, or thing, and `photo_id` if what is to be changed is in the library of photos
    and not in the text. Without a piece, `title` is the name of the one or the other, as it
    stands in the bibliography or the index only. With none of them it is about the title page,
    and `title` is the book's.
    """

    piece_id: int | None
    heading_id: str | None
    source_id: int | None = None
    subject_id: int | None = None
    photo_id: int | None = None
    title: str
    excerpt: str


class Check(BaseModel):
    """`count` is of all places, and `places` has the first of them."""

    code: Code
    count: int
    places: list[CheckPlace]


def checks(
    entries: list[Entry],
    layout: BookLayout,
    sources: list[Source],
    subjects: list[Subject] | None = None,
    *,
    names_note: str = "",
    whole: bool,
    only: Only | None = None,
    library: photos.Library | None = None,
) -> list[Check]:
    """What to look at before a PDF is made, and only what there is.

    For a part of the book alone the title page is not looked at, and characters are only in what
    it is made of. All else is as for the whole book, whose pages it names.
    """
    looking = _Looking(layout.look, sources, is_printed=only is None)
    if whole and only is None:
        on_title_page = [layout.title, layout.subtitle, layout.author, names_note]
        looking.for_missing(on_title_page, layout.title)
    for entry in entries:
        looking.at_piece(entry.piece)
    looking.at_photos(entries, library or {}, are_printed=only in (None, "photos"))
    if whole and only in (None, "bibliography"):
        for source in listed(entries, sources):
            # In the whole book, what is cited was looked at where it is.
            if only is not None or source.id not in looking.cited:
                name = _name_of(source)
                looking.for_missing(
                    printed_strings(source.kind, source.fields), name, source_id=source.id
                )
    if whole and only in (None, "index") and subjects is not None:
        looking.at_index(entries, subjects, photos.in_index(printed_photos(entries, library or {})))
    result = [
        Check(code=code, count=len(places), places=places[:MOST_PLACES])
        for code, places in looking.found.items()
        if places
    ]
    if whole and only is None and not layout.title.strip():
        result.append(Check(code="no_title", count=1, places=[]))
    return result


def name_checks(
    entries: list[Entry],
    layout: BookLayout,
    sources: list[Source],
    subjects: list[Subject],
    links: list[Link],
    changed: stand_ins.Changed,
    *,
    whole: bool,
    only: Only | None = None,
    library: photos.Library | None = None,
) -> list[Check]:
    """What could still give a real name away in a file with published names. The pieces and the
    records are as they were before the names in them were changed."""
    cited = {part["source_id"] for one in entries for part in _cited(_footnotes(_text(one.piece)))}
    printed = [one for one in listed(entries, sources) if whole or one.id in cited]
    # The file itself has the title and the author in it, also if it is only some chapters.
    on_title_page = [layout.title, layout.subtitle, layout.author]
    left = [
        *changed.left,
        *stand_ins.beside(
            *(entries, subjects, links, printed, on_title_page),
            printed_photos(entries, library or {}),
        ),
    ]
    if only == "bibliography":
        left = [one for one in left if one.kind == "source_names_person"]
    elif only == "index":
        left = [one for one in left if one.is_in_index]
    elif only == "photos":
        left = [one for one in left if one.kind == "photo_names_person"]
    by_id = {one.id: one for one in subjects}
    by_source = {one.id: one for one in printed}
    found: dict[Code, list[CheckPlace]] = {}
    about: dict[str, Any]
    for one in left:
        if one.piece is not None:
            piece = entries[one.piece].piece
            about = {"piece_id": piece.id, "title": piece.title}
        elif one.source_id is not None:
            about = {"piece_id": None, "title": _name_of(by_source[one.source_id])}
        elif one.kind == "name_out_of_reach":
            about = {"piece_id": None, "title": layout.title}
        else:
            about = {"piece_id": None, "title": by_id[one.subject_id].name}
        place = CheckPlace(
            heading_id=one.section_id,
            source_id=one.source_id,
            # Without a piece, this would be the place to go to.
            subject_id=None
            if one.kind in ("name_out_of_reach", "source_names_person", "photo_names_person")
            else one.subject_id,
            photo_id=one.photo_id,
            excerpt=one.words[:EXCERPT_LENGTH],
            **about,
        )
        found.setdefault(one.kind, []).append(place)
    order: tuple[Code, ...] = get_args(stand_ins.Kind)
    return [
        Check(code=code, count=len(found[code]), places=found[code][:MOST_PLACES])
        for code in order
        if code in found
    ]


class _Looking:
    """Goes through the pieces and gathers the places."""

    def __init__(self, look: str, sources: list[Source], *, is_printed: bool) -> None:
        self.found: dict[Code, list[CheckPlace]] = {
            "come_back": [],
            "re_edit": [],
            "source_needed": [],
            "source_removed": [],
            "source_missing": [],
            "subject_removed": [],
            "subject_missing": [],
            "same_name": [],
            "unsure_note": [],
            "nothing_written": [],
            "missing_characters": [],
            "photo_removed": [],
            "photo_faulty": [],
            "photo_no_caption": [],
            "photo_small": [],
        }
        self.cited: set[int] = set()
        self._look = look
        self._is_printed = is_printed  # the pieces themselves, and not only what they cite
        self._sources = {source.id: source for source in sources}

    def at_piece(self, piece: Piece) -> None:
        text = _text(piece)

        def add(
            code: Code, heading_id: str | None, excerpt: str, source_id: int | None = None
        ) -> None:
            place = CheckPlace(
                piece_id=piece.id,
                heading_id=heading_id,
                source_id=source_id,
                title=piece.title,
                excerpt=excerpt,
            )
            self.found[code].append(place)

        for mark in marks(text):
            if mark.kind == "comeBack":
                add("come_back", mark.section_id, mark.excerpt)
            elif mark.kind == "reEdit":
                add("re_edit", mark.section_id, mark.excerpt)
        has_photos = any(block["type"] == "photo" for block in text["content"])
        is_empty = piece.words == 0 and not _footnotes(text) and not has_photos
        if piece.kind != PieceKind.PART and is_empty:
            add("nothing_written", None, "")

        printed: dict[str | None, list[str]] = {None: [piece.title]}  # by the heading it is under
        for heading_id, line in _lines(without_private(text)):
            said = printed.setdefault(heading_id, [])
            said.append(plain_text(line, " "))
            for position, node in enumerate(line):
                if node["type"] == "sourceNeeded":
                    add("source_needed", heading_id, _beside(line, position))
                elif _is_note(node):
                    note = node["attrs"]
                    words = _words_of(note)
                    said.append(words)
                    if note["unsure"]:
                        excerpt = words[:EXCERPT_LENGTH] or _beside(line, position)
                        add("unsure_note", heading_id, excerpt)
                    # A source that is cited twice in one note is one place.
                    for source_id in dict.fromkeys(part["source_id"] for part in _cited([note])):
                        self.cited.add(source_id)
                        source = self._sources.get(source_id)
                        if source is None:
                            add("source_missing", heading_id, _beside(line, position), source_id)
                            continue
                        said += printed_strings(source.kind, source.fields)
                        if source.removed_at is not None:
                            name = _name_of(source)[:EXCERPT_LENGTH]
                            add("source_removed", heading_id, name, source_id)
                    for part in _cited([note]):
                        said += strings([part["prefix"], part["locator"], part["suffix"]])
        if self._is_printed:
            for heading_id, said in printed.items():
                self.for_missing(said, piece.title, piece.id, heading_id)

    def at_photos(
        self, entries: list[Entry], library: photos.Library, *, are_printed: bool
    ) -> None:
        """`are_printed`: their words, in the text or in the list of photos."""
        for one in photos.placed([entry.piece for entry in entries], library):
            piece, record = entries[one.piece].piece, one.record
            codes: list[Code] = []
            if record is None or record.is_removed:
                codes.append("photo_removed")
            else:
                if record.is_faulty:
                    codes.append("photo_faulty")
                if not one.words:
                    codes.append("photo_no_caption")
                if one.is_small:
                    codes.append("photo_small")
                if are_printed:
                    self.for_missing([one.words, one.credit], piece.title, piece.id, one.section_id)
            for code in codes:
                # Whoever chose no caption for this place changes that in the text.
                is_there = code == "photo_no_caption" and one.own_caption is None
                place = CheckPlace(
                    piece_id=piece.id,
                    heading_id=one.section_id,
                    photo_id=one.photo_id if is_there else None,
                    title=piece.title,
                    excerpt=(one.words or one.credit)[:EXCERPT_LENGTH],
                )
                self.found[code].append(place)

    def at_index(
        self, entries: list[Entry], subjects: list[Subject], seen: list[index.OfPhoto]
    ) -> None:
        """What it leaves out, and characters that are missing in what is only there."""
        printed: dict[int, Subject] = {}
        first: dict[int, str] = {}  # where each is tagged first
        subheadings: set[str] = set()
        for one in index.tagged(entries, subjects):
            piece, tag, subject = entries[one.piece].piece, one.tag, one.subject
            if subject is not None and one.prints:
                printed[subject.id] = subject
                first.setdefault(subject.id, f"{piece.title.strip() or 'Untitled'}: {tag.excerpt}")
                if tag.sub not in subheadings:  # where it stands first
                    subheadings.add(tag.sub)
                    self.for_missing([tag.sub], piece.title, piece.id, tag.section_id)
                continue
            place = CheckPlace(
                piece_id=piece.id,
                heading_id=tag.section_id,
                subject_id=tag.subject_id if subject is None else subject.id,
                title=piece.title,
                excerpt=tag.excerpt if subject is None else subject.name[:EXCERPT_LENGTH],
            )
            self.found["subject_missing" if subject is None else "subject_removed"].append(place)
        for photo, subject in index.pictured(seen, subjects):
            title = entries[photo.piece].piece.title.strip() or "Untitled"
            printed[subject.id] = subject
            first.setdefault(subject.id, f"{title}: in a photo")
        for subject in printed.values():
            names = [subject.name, *(each["name"] for each in subject.others if each["points"])]
            self.for_missing(names, subject.name, subject_id=subject.id)
        for alike in index.same_names(printed.values()):
            self.found["same_name"] += [
                CheckPlace(
                    piece_id=None,
                    heading_id=None,
                    subject_id=one.id,
                    title=one.name,
                    excerpt=first[one.id][:EXCERPT_LENGTH],
                )
                for one in alike
            ]

    def for_missing(
        self,
        printed: Iterable[str],
        title: str,
        piece_id: int | None = None,
        heading_id: str | None = None,
        source_id: int | None = None,
        subject_id: int | None = None,
    ) -> None:
        characters = missing(self._look, printed)
        if not characters:
            return
        excerpt = " ".join(characters)
        if len(excerpt) > EXCERPT_LENGTH:
            # Each takes two places with its space, and the sign that there are more takes one.
            excerpt = " ".join([*characters[: (EXCERPT_LENGTH - 1) // 2], "…"])
        place = CheckPlace(
            piece_id=piece_id,
            heading_id=heading_id,
            source_id=source_id,
            subject_id=subject_id,
            title=title,
            excerpt=excerpt,
        )
        self.found["missing_characters"].append(place)


# In this order, as nameWords() in web/src/sources/words.ts has them: "Jo van Dyke Jr."
_IN_A_NAME = (
    "literal",
    "given",
    "dropping-particle",
    "non-dropping-particle",
    "family",
    "suffix",
)


def _name_of(source: Source) -> str:
    """What tells a person which source it is. Each has one of these: see sources/fields.py."""
    fields = source.fields
    for field in ("title", "container-title", *NAMES, "URL"):
        value = fields.get(field)
        if isinstance(value, str):
            return value
        if value:
            first: Json = value[0]
            return " ".join(first[part] for part in _IN_A_NAME if part in first)
    return ""


def _beside(line: list[Node], position: int) -> str:
    """The words before a place, or those after it if there are none, as marks() has them."""

    def said(nodes: list[Node]) -> str:
        # Other notes on the way are not words, and leave no gap.
        return plain_text([n for n in nodes if n["type"] in ("text", "hardBreak")], " ")

    before = said(line[:position])
    return before[-EXCERPT_LENGTH:] if before.strip() else said(line)[:EXCERPT_LENGTH]


def _words_of(note: Json) -> str:
    """Those that were typed, without what a source says."""
    return "".join(node["text"] for node in typed_words(note["parts"]))


# --- the sample. Nobody and nothing in it is real.


def _say(words: str) -> Run:
    return {"t": "text", "s": words, "b": False, "i": False}


_SAMPLE: list[Block] = [
    {
        "t": "p",
        "runs": [
            _say(
                "The first families came by the river, because there was no road. They brought two "
                "wagons, a stove, and a box of hymnals that had been wet and dried so often that "
                "the pages no longer lay flat. By the end of that summer they had raised a barn, "
                "and it was in the barn, between the hay and the harness, that they met on Sunday "
                "mornings. Nobody wrote down who spoke on the first of them. What was remembered "
                "is that it rained, and that the singing was louder than the rain."
            ),
        ],
    },
    {
        "t": "p",
        "runs": [
            _say(
                "They met there for six years. In winter the men came early to light the stove, "
                "and the children sat nearest to it in a row, the smallest at the end. When the "
                "barn was needed for the harvest, they met under the trees instead."
            ),
            {
                "t": "note",
                "runs": [
                    _say(
                        "The trees are gone, but their place can still be seen as a rise in the "
                        "ground beside the lower field."
                    )
                ],
            },
            _say(
                " A visitor who passed through in the third year wrote home that he had never "
                "seen so plain a church, nor one so full."
            ),
        ],
    },
    {"t": "h", "level": 1, "runs": [_say("A house of their own")]},
    {
        "t": "p",
        "runs": [
            _say(
                "The question of a building came up every spring and was put off every fall. "
                "There was land enough, for a widow had offered the corner of her pasture, but "
                "there was no money, and those who had some were not agreed on what it was for. "
                "One wanted a bell. Another held that a bell was the last thing they needed, since "
                "everyone knew when Sunday was."
            )
        ],
    },
    {
        "t": "quote",
        "blocks": [
            {
                "t": "p",
                "runs": [
                    _say(
                        "We shall build it small, and we shall build it so that it can be made "
                        "larger. Let those who come after us complain that we thought too little "
                        "of ourselves, and not too much."
                    )
                ],
            }
        ],
    },
    {
        "t": "p",
        "runs": [
            _say(
                "So it was done. The stones were drawn up from the river on sleds while the ground "
                "was frozen, and the walls stood by the time the apple trees were in flower. The "
                "bell was not mentioned again until the roof was on, and then it was found that "
                "three people had each, without a word to the others, begun to put money aside "
                "for it."
            )
        ],
    },
    {
        "t": "p",
        "runs": [
            _say(
                "On the day the doors were opened, the box of hymnals was carried up the road from "
                "the barn, and the oldest of the children, who was by now nearly grown, was given "
                "the honor of lighting the stove."
            )
        ],
    },
]
