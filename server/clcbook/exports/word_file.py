"""The book as a Word file, in the page and letters of its look as closely as Word allows.

It is made from the same data as the PDF, after the formatter of citations has put the footnotes
and the bibliography into words. So both say the same, and nothing private is in either.

This runs in the process of typesetting.py, which holds nothing of the database.
"""

from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING

from clcbook.exports.looks import PAGE_SIZES
from clcbook.word import writer
from clcbook.word.model import Piece
from clcbook.word.templates import Layout
from clcbook.word.writer import Bibliography, Contents, Item, PartTitle, TitlePage
from clcbook.writing.document import Node

if TYPE_CHECKING:  # that module needs this one
    from clcbook.exports import typesetting
    from clcbook.exports.typesetting import Block, Book, Run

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


def write(book: Book) -> bytes:
    """The .docx file. The citations must be words by now."""
    layout = layout_of(book["look"], book["page_size"])
    return writer.write(
        list(_items(book)), layout=layout, title=book["title"], author=book["author"]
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


def _items(book: Book) -> Iterator[Item]:
    """In the order of the PDF: see typeset/book/draft.typ."""
    if not book["bibliography_only"]:
        if book["title_page"]:
            yield TitlePage(book["title"], book["subtitle"], book["author"])
        if book["contents"]:
            yield Contents("Contents")
        yield from map(_piece, book["pieces"])
    if book["bibliography"]:
        yield Bibliography("Bibliography", [_nodes(entry) for entry in book["bibliography"]])


def _piece(piece: typesetting.Piece) -> Item:
    title, number = piece["title"], piece["number"]
    if piece["kind"] == "part":
        # Word numbers the chapters by itself, but a part has its number in its words.
        return PartTitle(f"Part {number}. {title}".strip())
    text = {"type": "doc", "content": _blocks(piece["blocks"])}
    return Piece("body" if piece["kind"] == "chapter" else "front", title, text, number)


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
                # Its id is for whoever has other words for it, and here they are all in it.
                nodes.append({"type": "footnote", "attrs": {"id": "", "parts": parts}})
    return nodes
