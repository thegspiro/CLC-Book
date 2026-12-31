"""The book as a Word file, in the page and letters of its look as closely as Word allows.

It is made from the same data as the PDF, after the formatter of citations has put the footnotes
and the bibliography into words. So both say the same, and nothing private is in either.

Only the index is one that Word makes. It is given the names, and marks in the text where they are.

This runs in the process of typesetting.py, which holds nothing of the database.
"""

import io
import re
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, BinaryIO, Literal

from clcbook.exports.looks import PAGE_SIZES
from clcbook.word import writer
from clcbook.word.model import IndexMark, IndexPassage, Photo, Piece, Spot
from clcbook.word.templates import Layout
from clcbook.word.writer import Bibliography, Contents, Index, Item, PartTitle, PhotoList, TitlePage
from clcbook.writing.document import Node

if TYPE_CHECKING:  # that module needs this one
    from clcbook.exports import typesetting
    from clcbook.exports.typesetting import (
        Block,
        Book,
        IndexEntry,
        IndexPlace,
        Note,
        NoteSpot,
        Run,
    )

_INCH = 72


@dataclass(frozen=True)
class _Letters:
    """A font that Word has everywhere. Word measures the distance from line to line by the
    font's own, so that each look has another number for the same distance."""

    font: str
    size: float
    line_spacing: float


# The sizes and the distance are those of the printed page, in typeset/book/looks.typ.
_LETTERS: Mapping[str, _Letters] = {
    "open": _Letters("Georgia", 10.5, 1.21),
    "old_style": _Letters("Garamond", 12, 1.07),
    "modern": _Letters("Cambria", 10.75, 1.15),
}


@dataclass(frozen=True)
class _Page:
    """The margins in inches, and the size of the letters against that of 6 by 9."""

    inside: float
    outside: float
    top: float
    bottom: float
    type: float


# As in typeset/book/pages.typ.
_PAGES: Mapping[str, _Page] = {
    "6x9": _Page(0.875, 0.625, 0.8, 0.8, 1),
    "5.5x8.5": _Page(0.8, 0.575, 0.75, 0.75, 0.96),
    "7x10": _Page(1.05, 0.8, 0.95, 0.95, 1.07),
}
_FIRST_LINE = 1.4  # how far it is set in, in the size of the letters
_FIRST_WORD = re.compile(r"\s*\S+")
_COUNTED = re.compile("\r\n|[^\u200b]", re.DOTALL)


def write(book: Book, folder: Path = Path()) -> bytes:
    """The .docx file. The citations must be words by now, and the photos be in the folder."""
    target = io.BytesIO()
    write_into(target, book, folder)
    return target.getvalue()


def write_into(target: BinaryIO, book: Book, folder: Path) -> None:
    """The same, for a book whose photos would not all fit into the memory."""
    writer.write_into(
        target,
        list(_items(book, folder)),
        layout=layout_of(book["look"], book["page_size"]),
        title=book["title"],
        author=book["author"],
    )


def layout_of(look: str, page_size: str) -> Layout:
    width, height = PAGE_SIZES[page_size]
    page, letters = _PAGES[page_size], _LETTERS[look]
    size = letters.size * page.type
    return Layout(
        width=float(width) * _INCH,
        height=float(height) * _INCH,
        inner=page.inside * _INCH,
        outer=page.outside * _INCH,
        top=page.top * _INCH,
        bottom=page.bottom * _INCH,
        mirrored=True,
        font=letters.font,
        size=size,
        line_spacing=letters.line_spacing,
        first_line=size * _FIRST_LINE,
    )


def _items(book: Book, folder: Path) -> Iterator[Item]:
    """In the order of the PDF: see typeset/book/whole.typ."""
    if not book["bibliography_only"]:
        if book["title_page"]:
            note = book.get("names_note", "")
            yield TitlePage(book["title"], book["subtitle"], book["author"], note)
        if book["contents"]:
            yield Contents("Contents")
        marks, seen = _index_marks(book)
        pieces = [
            _piece(piece, its, seen, folder)
            for piece, its in zip(book["pieces"], marks, strict=True)
        ]
        # Word makes the list from the captions, so without any there is nothing to list.
        if book.get("photo_list") and any(_has_captions(piece) for piece in pieces):
            yield PhotoList("Photo list")
        yield from pieces
    if book["bibliography"]:
        yield Bibliography("Bibliography", [_nodes(entry) for entry in book["bibliography"]])
    if book["index"] and not book["bibliography_only"]:
        yield Index("Index", [line for entry in book["index"] for line in _index_lines(entry)])


def _has_captions(item: Item) -> bool:
    return isinstance(item, Piece) and any(one.caption for one in item.photos.values())


def _piece(
    piece: typesetting.Piece,
    index_marks: list[IndexMark],
    seen: Mapping[int, list[IndexMark]],
    folder: Path,
) -> Item:
    """`seen` has who is in each photo, by its mark."""
    title, number = piece["title"], piece["number"]
    if piece["kind"] == "part":
        # Word numbers the chapters by itself, but a part has its number in its words.
        return PartTitle(f"Part {number}. {title}".strip())
    text = {"type": "doc", "content": _blocks(piece["blocks"])}
    place: Literal["body", "front"] = "body" if piece["kind"] == "chapter" else "front"
    photos = {
        block["id"]: _photo(block, seen.get(block["mark"], []), folder)
        for block in piece["blocks"]
        if block["t"] == "photo"
    }
    return Piece(place, title, text, number, index_marks=index_marks, photos=photos)


def _photo(block: typesetting.Photo, index_marks: list[IndexMark], folder: Path) -> Photo:
    path = block["path"]
    return Photo(
        file=None if path is None else folder / path.lstrip("/"),
        width=block["width"],
        height=block["height"],
        size=block["size"],
        caption=_line(block["caption"]),
        credit=block["credit"],
        index_marks=index_marks,
    )


def _blocks(blocks: list[Block]) -> list[Node]:
    return [_block(block) for block in blocks]


def _block(block: Block) -> Node:
    match block["t"]:
        case "p":
            return {"type": "paragraph", "content": _line(block["runs"])}
        case "h":
            attrs = {"level": block["level"]}
            return {"type": "heading", "attrs": attrs, "content": _line(block["runs"])}
        case "quote":
            return {"type": "blockquote", "content": _blocks(block["blocks"])}
        case "list":
            items = [{"type": "listItem", "content": _blocks(item)} for item in block["items"]]
            kind = "orderedList" if block["ordered"] else "bulletList"
            return {"type": kind, "content": items}
        case "break":
            return {"type": "sceneBreak"}
        case "photo":
            return {"type": "photo", "attrs": {"id": block["id"]}}  # the piece has the rest


def _line(runs: list[Run]) -> list[Node]:
    """Nothing if there is nothing to print, as has-words() in typeset/book/text.typ says. The
    writer leaves such a line out, unless it is an item of a list."""
    has_words = any(
        run["t"] in ("note", "needed") or (run["t"] == "text" and run["s"].strip()) for run in runs
    )
    return _nodes(runs) if has_words else []


def _nodes(runs: list[Run]) -> list[Node]:
    nodes: list[Node] = []
    for run in runs:
        match run["t"]:
            case "text":
                looks = {
                    "bold": run["b"],
                    "italic": run["i"],
                    "smallCaps": run.get("sc"),
                    "superscript": run.get("sup"),
                    "subscript": run.get("sub"),
                }
                marks = [{"type": kind} for kind, is_on in looks.items() if is_on]
                if run["s"]:
                    nodes.append({"type": "text", "text": run["s"], "marks": marks})
            case "br":
                nodes.append({"type": "hardBreak"})
            case "needed":
                nodes.append({"type": "sourceNeeded"})
            case "note":
                parts = [{"type": "words", "content": _nodes(run["runs"])}]
                # Its id is for whoever has other words for it, and here they are all in it. A mark
                # for the index finds it by that too.
                nodes.append({"type": "footnote", "attrs": {"id": _id_of(run), "parts": parts}})
    return nodes


def _id_of(note: Note) -> str:
    return str(note["spots"][0]["mark"]) if "spots" in note else ""


# --- the index


def _index_marks(book: Book) -> tuple[list[list[IndexMark]], dict[int, list[IndexMark]]]:
    """Those of each piece, and those of each photo, by its number. Word finds out on which page
    each is, and puts the names in order."""
    pieces = book["pieces"]
    at = {mark: (n, spot) for n, piece in enumerate(pieces) for mark, spot in _spots(piece)}
    # Each once, although two tags in one note can say the same.
    found: list[dict[IndexMark, None]] = [{} for _ in pieces]
    seen: dict[int, list[IndexMark]] = {}

    def add(place: IndexPlace, name: str, sub: str = "", see: str = "") -> None:
        if place.get("photo"):
            mark = IndexMark(Spot(-1), name, sub, see, slanted=not see)
            seen.setdefault(place["mark"], []).append(mark)
            return
        number, spot = at[place["mark"]]
        mark = IndexMark(spot, name, sub, see)
        if place["end"] is not None and not see:
            end = at[place["end"]][1]
            # If none of its lines prints, its end went to the line before, and is no end.
            if (end.block, end.offset) > (spot.block, spot.offset):
                mark = IndexPassage(spot, name, sub, end=end)
        found[number][mark] = None

    first: dict[str, IndexPlace] = {}  # where each name is first
    for entry in book["index"]:
        places = [*entry["places"], *(place for sub in entry["subs"] for place in sub["places"])]
        if places:
            first.setdefault(entry["name"], min(places, key=lambda place: place["mark"]))
        for place in entry["places"]:
            add(place, entry["name"])
        for sub in entry["subs"]:
            for place in sub["places"]:
                add(place, entry["name"], sub["words"])
    for entry in book["index"]:
        if entry["points_to"]:
            # It prints no page, and so stands where the name is that it leads to.
            add(first[entry["points_to"][0]], entry["name"], see="; ".join(entry["points_to"]))
    return [list(marks) for marks in found], seen


def _spots(piece: typesetting.Piece) -> Iterator[tuple[int, Spot]]:
    """Each mark in it, and where it is."""
    for mark in piece.get("marks", []):
        yield mark, Spot(-1, len(piece["title"]))
    for number, runs in enumerate(_lines(piece["blocks"])):
        offset = 0
        for run in runs:
            if run["t"] == "text":
                for at, mark, _ in run.get("marks", []):
                    yield mark, Spot(number, offset + _characters(run["s"], at))
                offset += len(run["s"])
            elif run["t"] == "br":
                offset += 1
            elif run["t"] == "note":
                for spot in run.get("spots", []):
                    yield spot["mark"], Spot(number, _in_note(run, spot), _id_of(run))


def _in_note(note: Note, spot: NoteSpot) -> int:
    """How many characters of the finished note stand before the mark. If the words that it is about
    are not there as they were typed, it stands after the first word."""
    said = "".join(run["s"] for run in note["runs"] if run["t"] == "text")
    after = 0
    for part in spot["parts"]:
        begins = said.find(part.strip(), after)
        after = max(after, begins + len(part.strip()))
    part, at = spot["parts"][-1], spot["at"]
    if begins >= 0:
        return begins + at - (len(part) - len(part.lstrip()))
    word = part[:at].split()[-1:]
    begins = said.find(word[0]) if word else -1
    if begins >= 0:
        return begins + len(word[0])
    first = _FIRST_WORD.match(said)
    return first.end() if first else 0


def _lines(blocks: list[Block]) -> Iterator[list[Run]]:
    """The runs of each paragraph and heading, also of those that do not print."""
    for block in blocks:
        match block["t"]:
            case "p" | "h":
                yield block["runs"]
            case "quote":
                yield from _lines(block["blocks"])
            case "list":
                for item in block["items"]:
                    yield from _lines(item)


def _characters(words: str, count: int) -> int:
    """How many characters stand before a mark, which counts them as add_mark() does."""
    ends = [found.end() for found in _COUNTED.finditer(words)]
    return ends[count - 1] if count else 0


def _index_lines(entry: IndexEntry) -> Iterator[tuple[int, str]]:
    """What stands there until Word has made its own, without the pages."""
    see = "; ".join(entry["points_to"])
    if not entry["places"] and not entry["subs"]:
        yield 1, f"{entry['name']}, see {see}"
        return
    yield 1, entry["name"]
    for sub in entry["subs"]:
        yield 2, sub["words"]
    if see:
        yield 2, f"see also {see}"
