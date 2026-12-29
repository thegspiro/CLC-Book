"""Reads facts back out of a finished PDF: which words, numbers, and fonts are where.

Nothing here asks Typst or the templates anything.
"""

import re
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any, cast

from pypdf import PageObject, PdfReader
from pypdf.generic import ContentStream, DictionaryObject


@dataclass(frozen=True)
class Chunk:
    x: float  # in points, from the left edge of the page
    y: float  # from its bottom edge
    size: float
    font: str  # its full name, which differs for each weight cut from one variable font
    text: str


def chunks(page: PageObject) -> list[Chunk]:
    """The pieces of text on a page, in the order in which they were set."""
    found: list[Chunk] = []

    def visit(text: str, cm: Any, tm: Any, font: Any, size: float) -> None:
        if not text.strip():
            return
        x = tm[4] * cm[0] + tm[5] * cm[2] + cm[4]
        y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
        scale = abs(tm[0] * cm[0] + tm[1] * cm[2])
        name = str((font or {}).get("/BaseFont", ""))
        found.append(Chunk(x, y, round(size * scale, 2), name, text.strip("\n")))

    page.extract_text(visitor_text=visit)
    return found


def squash(text: str) -> str:
    """Without what the breaking of lines adds or takes away: spaces and hyphens."""
    return re.sub(r"[\s\u00ad\u2010-]", "", text)


def lines(page: PageObject, left: float) -> list[str]:
    """What is printed on each line of a page, from the top, without what begins before `left`."""
    rows: dict[int, str] = {}
    for c in sorted(chunks(page), key=lambda c: c.x):
        if c.x >= left:
            rows[round(c.y)] = rows.get(round(c.y), "") + c.text
    return [rows[y].strip() for y in sorted(rows, reverse=True)]


def page_texts(pdf: PdfReader) -> list[str]:
    return [page.extract_text() for page in pdf.pages]


def page_of(pdf: PdfReader, word: str) -> int:
    """The one page, counted from 1, that holds the word."""
    found = [number for number, text in enumerate(page_texts(pdf), 1) if word in text]
    assert len(found) == 1, f"{word} should be on one page, found on {found}"
    return found[0]


def fonts(pdf: PdfReader) -> set[str]:
    names = set()
    for page in pdf.pages:
        resources = cast(DictionaryObject, page["/Resources"].get_object())
        for font in cast(DictionaryObject, resources.get("/Font", DictionaryObject())).values():
            names.add(font.get_object()["/BaseFont"].split("+")[-1])
    return names


def font_of(pdf: PdfReader, word: str) -> str:
    """The font in which the one chunk holding the word is set."""
    found = {c.font for page in pdf.pages for c in chunks(page) if word in c.text}
    assert len(found) == 1, f"{word} should be in one font, found in {found}"
    return found.pop()


def _codes(pdf: PdfReader) -> Iterator[bytes]:
    """The strings of glyph numbers, two bytes each, that the pages print."""
    for page in pdf.pages:
        contents = page.get_contents()
        if contents is None:
            continue
        for operands, operator in ContentStream(contents, pdf).operations:
            if operator == b"TJ":
                yield from (
                    part.original_bytes for part in operands[0] if hasattr(part, "original_bytes")
                )
            elif operator == b"Tj":
                yield operands[0].original_bytes


def boxes(pdf: PdfReader) -> int:
    """How many empty boxes are printed: glyph 0, which a font shows for a missing character."""
    return sum(
        code[at : at + 2] == b"\0\0" for code in _codes(pdf) for at in range(0, len(code), 2)
    )
