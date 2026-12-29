"""From the outline and the texts to the book as the templates take it, and the checks before.

What is printed goes through without_private(). Only the checks look at the private marks.
"""

import re
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session, defer

from clcbook.exports import typesetting
from clcbook.exports.characters import missing
from clcbook.exports.looks import DEFAULT_LOOK, DEFAULT_PAGE_SIZE
from clcbook.exports.typesetting import Block, Book, Run, Text
from clcbook.exports.worker import JobFailed
from clcbook.models import BookLayout, Piece, PieceKind, Place
from clcbook.writing.document import (
    EXCERPT_LENGTH,
    Doc,
    Node,
    marks,
    plain_text,
    textblocks,
    without_private,
)
from clcbook.writing.outline import chapters, members

LAYOUT_ID = 1  # of the one row in book_layout
MOST_PLACES = 50
# What is shown while a look is chosen: the first chapter with so many words, and no more of it.
SHOWN_FROM_WORDS = 50
SHOWN_WORDS = 1_500

# The parts of one footnote, as they are in the text.
type NoteParts = list[dict[str, Any]]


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
    )


def read_pieces(db: Session, *, with_texts: bool) -> list[Piece]:
    """All that is in the outline. A piece that went into another is in the trash, and so is not
    among them."""
    every = select(Piece).where(Piece.place != Place.TRASH)
    return list(db.scalars(every if with_texts else every.options(defer(Piece.text))))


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


def footnote_runs(notes: list[list[NoteParts]]) -> list[list[list[Run]]]:
    """What each footnote says. They are given, and given back, by text and in its order.

    This is the one place where notes are put into words. The formatter of citations is to be
    connected here: it needs all notes of a chapter at once, because the first one that names a
    source gives it in full and the later ones are short.
    """
    return [[_note(parts) for parts in text] for text in notes]


def _note(parts: NoteParts) -> list[Run]:
    runs: list[Run] = []
    for part in parts:
        if part["type"] != "words":
            raise JobFailed("needs_sources")
        for node in part["content"]:
            _add_text(runs, node)
    return runs


def _add_text(runs: list[Run], node: Node) -> None:
    """Adds a text, to the last run if that has the same style."""
    styles = {mark["type"] for mark in node.get("marks", [])}
    new: Text = {"t": "text", "s": node["text"], "b": "bold" in styles, "i": "italic" in styles}
    last = runs[-1] if runs else None
    if last is not None and last["t"] == "text" and (last["b"], last["i"]) == (new["b"], new["i"]):
        new["s"] = last["s"] + new["s"]
        runs[-1] = new
    else:
        runs.append(new)


def _inline(node: Node) -> list[Node]:
    content: list[Node] = node.get("content", [])
    return content


def _runs(nodes: list[Node], notes: Iterator[list[Run]]) -> list[Run]:
    runs: list[Run] = []
    for node in nodes:
        match node["type"]:
            case "text":
                _add_text(runs, node)
            case "hardBreak":
                runs.append({"t": "br"})
            case "footnote":
                runs.append({"t": "note", "runs": next(notes)})
            case "sourceNeeded":
                runs.append({"t": "needed"})
            case other:
                raise ValueError(f"no way to print a {other}")
    return runs


def _blocks(nodes: list[Node], notes: Iterator[list[Run]]) -> list[Block]:
    """In the order of the text, since each footnote takes the next of the notes."""
    blocks: list[Block] = []
    for node in nodes:
        match node["type"]:
            case "paragraph":
                blocks.append({"t": "p", "runs": _runs(_inline(node), notes)})
            case "heading":
                level = node["attrs"]["level"]
                blocks.append({"t": "h", "level": level, "runs": _runs(_inline(node), notes)})
            case "blockquote":
                blocks.append({"t": "quote", "blocks": _blocks(node["content"], notes)})
            case "bulletList" | "orderedList":
                items = [_blocks(item["content"], notes) for item in node["content"]]
                ordered = node["type"] == "orderedList"
                blocks.append({"t": "list", "ordered": ordered, "items": items})
            case "sceneBreak":
                blocks.append({"t": "break"})
            case other:
                raise ValueError(f"no way to print a {other}")
    return blocks


def _lines(text: Doc) -> Iterator[tuple[str | None, list[Node]]]:
    """What is in each paragraph and heading, with the heading that it is under."""
    heading_id: str | None = None
    for block in text["content"]:
        for textblock in textblocks(block):
            if textblock["type"] == "heading":
                heading_id = textblock["attrs"]["id"]
            yield heading_id, _inline(textblock)


def to_blocks(texts: Iterable[Doc]) -> list[list[Block]]:
    public = [without_private(text) for text in texts]
    notes = footnote_runs(
        [
            [n["attrs"]["parts"] for _, line in _lines(text) for n in line if _is_note(n)]
            for text in public
        ]
    )
    return [
        _blocks(text["content"], iter(its_notes))
        for text, its_notes in zip(public, notes, strict=True)
    ]


def _is_note(node: Node) -> bool:
    return bool(node["type"] == "footnote")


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
    }


def to_book(entries: list[Entry], layout: BookLayout, day: date, *, whole: bool) -> Book:
    texts = to_blocks(_text(entry.piece) for entry in entries)
    pieces: list[typesetting.Piece] = [
        {
            "kind": entry.piece.kind.value,
            "number": entry.number,
            "title": entry.piece.title,
            "blocks": blocks,
        }
        for entry, blocks in zip(entries, texts, strict=True)
    ]
    return _book(layout, day, pieces, whole=whole)


# --- the pages for choosing a look


def to_show(pieces: Iterable[Piece]) -> Entry | None:
    """The first chapter that has enough words to show a look, if there is one."""
    enough = (
        Entry(piece, number)
        for number, piece in enumerate(chapters(pieces), 1)
        if piece.words >= SHOWN_FROM_WORDS
    )
    return next(enough, None)


def shown_pages(entry: Entry, layout: BookLayout, day: date) -> Book:
    book = to_book([entry], layout, day, whole=False)
    for piece in book["pieces"]:
        piece["blocks"] = first_words(piece["blocks"], SHOWN_WORDS)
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
                case "break":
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
    "unsure_note",
    "nothing_written",
    "missing_characters",
    "no_title",
]


class CheckPlace(BaseModel):
    """`title` is the piece's. `excerpt` is words at the place, or the characters that are
    missing. Without a piece it is about the title page, and `title` is the book's."""

    piece_id: int | None
    heading_id: str | None
    title: str
    excerpt: str


class Check(BaseModel):
    """`count` is of all places, and `places` has the first of them."""

    code: Code
    count: int
    places: list[CheckPlace]


def checks(entries: list[Entry], layout: BookLayout, *, whole: bool) -> list[Check]:
    """What to look at before a PDF is made, and only what there is."""
    found: dict[Code, list[CheckPlace]] = {
        "come_back": [],
        "re_edit": [],
        "source_needed": [],
        "unsure_note": [],
        "nothing_written": [],
        "missing_characters": [],
    }
    if whole:
        printed = [layout.title, layout.subtitle, layout.author]
        _find_missing(found, layout.look, printed, None, None, layout.title)
    for entry in entries:
        _check_piece(found, entry.piece, layout.look)
    result = [
        Check(code=code, count=len(places), places=places[:MOST_PLACES])
        for code, places in found.items()
        if places
    ]
    if whole and not layout.title.strip():
        result.append(Check(code="no_title", count=1, places=[]))
    return result


def _check_piece(found: dict[Code, list[CheckPlace]], piece: Piece, look: str) -> None:
    def add(code: Code, heading_id: str | None, excerpt: str) -> None:
        place = CheckPlace(
            piece_id=piece.id, heading_id=heading_id, title=piece.title, excerpt=excerpt
        )
        found[code].append(place)

    for mark in marks(_text(piece)):
        if mark.kind == "comeBack":
            add("come_back", mark.section_id, mark.excerpt)
        elif mark.kind == "reEdit":
            add("re_edit", mark.section_id, mark.excerpt)
    if piece.kind != PieceKind.PART and piece.words == 0:
        add("nothing_written", None, "")

    printed: dict[str | None, list[str]] = {None: [piece.title]}  # by the heading it is under
    for heading_id, line in _lines(without_private(_text(piece))):
        said = printed.setdefault(heading_id, [])
        said.append(plain_text(line, " "))
        for position, node in enumerate(line):
            if node["type"] == "sourceNeeded":
                add("source_needed", heading_id, _beside(line, position))
            elif node["type"] == "footnote":
                words = _words_of(node)
                said.append(words)
                if node["attrs"]["unsure"]:
                    add("unsure_note", heading_id, words[:EXCERPT_LENGTH])
    for heading_id, said in printed.items():
        _find_missing(found, look, said, piece.id, heading_id, piece.title)


def _find_missing(
    found: dict[Code, list[CheckPlace]],
    look: str,
    printed: list[str],
    piece_id: int | None,
    heading_id: str | None,
    title: str,
) -> None:
    characters = missing(look, printed)
    if characters:
        excerpt = " ".join(characters)
        if len(excerpt) > EXCERPT_LENGTH:
            # Each takes two places with its space, and the sign that there are more takes one.
            excerpt = " ".join([*characters[: (EXCERPT_LENGTH - 1) // 2], "…"])
        place = CheckPlace(piece_id=piece_id, heading_id=heading_id, title=title, excerpt=excerpt)
        found["missing_characters"].append(place)


def _beside(line: list[Node], position: int) -> str:
    """The words before a place, or those after it if there are none, as marks() has them."""
    before = plain_text(line[:position], " ")
    return before[-EXCERPT_LENGTH:] if before.strip() else plain_text(line, " ")[:EXCERPT_LENGTH]


def _words_of(note: Node) -> str:
    return "".join(
        node["text"]
        for part in note["attrs"]["parts"]
        if part["type"] == "words"
        for node in part["content"]
    )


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
