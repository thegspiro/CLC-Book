"""Read facts back out of a finished trial PDF: where words and numbers really are.

Nothing here asks Typst anything. The margins and type sizes repeat book.typ, so a
change there that is not made here shows up as a failing test.
"""

import re
from dataclasses import dataclass

from pypdf import PageObject, PdfReader
from pypdf.generic import ContentStream


@dataclass(frozen=True)
class Layout:
    inside: float  # margins in points, from the trimmed page
    outside: float
    top: float
    bottom: float
    text_width: float
    note_size: float


PRINT = Layout(inside=63, outside=45, top=57.6, bottom=57.6, text_width=324, note_size=8.5)
DRAFT = Layout(inside=108, outside=108, top=72, bottom=72, text_width=396, note_size=9.5)
COLUMN_GUTTER = 18
HEADING_SIZE = 17


@dataclass(frozen=True)
class Chunk:
    x: float  # from the left edge of the trimmed page
    y: float  # from its bottom edge
    size: float
    font: str
    text: str


@dataclass(frozen=True)
class Image:
    left: float  # in PDF points on the page
    right: float
    bottom: float
    top: float
    dpi: float  # the lower of the two directions, at the size placed


class Entries(dict[str, list[int | str]]):
    """Index entries by "name" or "name, subheading", plus the names in printed order.

    A plain page number is an int. Ranges, notes (45n3), and "see" stay as text.
    """

    def __init__(self) -> None:
        super().__init__()
        self.mains: list[str] = []


def _layout(page: PageObject) -> Layout:
    return PRINT if page.trimbox.width == 432 else DRAFT


def _chunks(page: PageObject) -> list[Chunk]:
    found: list[Chunk] = []
    left, bottom = float(page.trimbox.left), float(page.trimbox.bottom)

    def visit(text, cm, tm, font, size):
        if not text.strip():
            return
        x = tm[4] * cm[0] + tm[5] * cm[2] + cm[4]
        y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
        scale = abs(tm[0] * cm[0] + tm[1] * cm[2])
        name = str((font or {}).get("/BaseFont", ""))
        found.append(Chunk(x - left, y - bottom, round(size * scale, 2), name, text.strip("\n")))

    page.extract_text(visitor_text=visit)
    return found


def _text_area(page: PageObject) -> list[Chunk]:
    """Chunks inside the margins: no running head, folio, or line numbers."""
    layout = _layout(page)
    top = float(page.trimbox.height) - layout.top
    return [
        c
        for c in _chunks(page)
        if layout.bottom - 2 <= c.y <= top and c.x >= min(layout.inside, layout.outside) - 2
    ]


def _lines(chunks: list[Chunk]) -> list[list[Chunk]]:
    rows: dict[int, list[Chunk]] = {}
    for chunk in chunks:
        rows.setdefault(round(chunk.y), []).append(chunk)
    return [sorted(rows[y], key=lambda c: c.x) for y in sorted(rows, reverse=True)]


def _left_margin(page: PageObject, number: int) -> float:
    layout = _layout(page)
    return layout.inside if number % 2 else layout.outside


def furniture(page: PageObject) -> tuple[str, str, bool]:
    """(running head, foot, whether anything is set inside the margins)."""
    layout = _layout(page)
    top = float(page.trimbox.height) - layout.top
    chunks = _chunks(page)
    head = "".join(c.text for c in chunks if c.y > top).strip()
    foot = "".join(c.text for c in chunks if c.y < layout.bottom - 6).strip()
    return head, foot, bool(_text_area(page) or images(page))


def page_of(pdf: PdfReader, marker: str) -> int:
    """The one page, counted from 1, that holds `marker`."""
    found = [n for n, page in enumerate(pdf.pages, 1) if marker in page.extract_text()]
    assert len(found) == 1, f"{marker} should be on exactly one page, found on {found}"
    return found[0]


def printed_page(pdf: PdfReader, marker: str) -> int:
    """The page number printed at the foot of the page that holds `marker`."""
    page = pdf.pages[page_of(pdf, marker) - 1]
    foot = [c for c in _chunks(page) if c.y < _layout(page).bottom - 6]
    assert len(foot) == 1 and foot[0].text.isdigit(), f"no page number under {marker}: {foot}"
    return int(foot[0].text)


def line_numbers(page: PageObject) -> list[int]:
    """The numbers in the left margin of a draft page, top to bottom."""
    margin = _layout(page).inside
    found = [c for c in _chunks(page) if c.x < margin - 2 and c.text.strip().isdigit()]
    return [int(c.text) for c in sorted(found, key=lambda c: -c.y)]


def footnote_text(pdf: PdfReader, number: int) -> str:
    """Everything set in footnote type on one page."""
    page = pdf.pages[number - 1]
    size = _layout(page).note_size
    notes = [c for c in _text_area(page) if c.size == size]
    return " ".join("".join(c.text for c in line) for line in _lines(notes))


def _index_page(pdf: PdfReader) -> int:
    found = [
        n
        for n, page in enumerate(pdf.pages, 1)
        if any(c.text == "Index" and c.size == HEADING_SIZE for c in _text_area(page))
    ]
    assert len(found) == 1, f"expected one index heading, found on {found}"
    return found[0]


def note_numbers(pdf: PdfReader, chapter: int) -> list[int]:
    """The numbers that open the footnotes of chapter 1 or 2, in printed order."""
    starts = [page_of(pdf, "CHAPTERONE"), page_of(pdf, "CHAPTERTWO"), _index_page(pdf)]
    numbers = []
    for number in range(starts[chapter - 1], starts[chapter]):
        page = pdf.pages[number - 1]
        size = _layout(page).note_size
        indented = _left_margin(page, number) + size  # first lines are indented 1em
        for line in _lines([c for c in _text_area(page) if c.size == size]):
            opening = re.match(r"(\d+)\.", line[0].text)
            if opening and abs(line[0].x - indented) < 1:
                numbers.append(int(opening.group(1)))
    return numbers


def _index_lines(pdf: PdfReader) -> list[tuple[float, list[Chunk]]]:
    """(indent within its column, chunks) for each index line, in reading order."""
    result = []
    for number in range(_index_page(pdf), len(pdf.pages) + 1):
        page = pdf.pages[number - 1]
        margin = _left_margin(page, number)
        column_width = (_layout(page).text_width - COLUMN_GUTTER) / 2
        body = [c for c in _text_area(page) if c.size < HEADING_SIZE]
        for column in (0, 1):
            edge = margin + column * (column_width + COLUMN_GUTTER)
            inside = [c for c in body if edge - 2 <= c.x < edge + column_width]
            result += [(line[0].x - edge, line) for line in _lines(inside)]
    assert result, "the index is empty"
    return result


@dataclass(frozen=True)
class _Entry:
    is_main: bool
    locators: str  # what follows the name, as printed
    chunks: list[Chunk]


def _index(pdf: PdfReader) -> dict[str, _Entry]:
    raw: list[tuple[float, str, list[Chunk]]] = []
    for indent, line in _index_lines(pdf):
        text = "".join(c.text for c in line).strip()
        if indent >= 15:  # a turned-over line
            level, before, chunks = raw.pop()
            raw.append((level, f"{before} {text}", chunks + line))
        else:
            raw.append((indent, text, list(line)))
    entries: dict[str, _Entry] = {}
    main = None
    for indent, text, chunks in raw:
        head = re.split(r", see |(?:, \d+(?:n\d+)?(?:–\d+)?)+$", text)[0]
        if indent < 5:
            main = head
            key = head
        else:
            key = f"{main}, {head}"
        assert key not in entries, f"{key} is printed twice"
        entries[key] = _Entry(indent < 5, text[len(head) :], chunks)
    return entries


def index_entries(pdf: PdfReader) -> Entries:
    entries = Entries()
    for key, entry in _index(pdf).items():
        if entry.locators.startswith(", see "):
            entries[key] = [entry.locators.removeprefix(", ")]
        else:
            parts = [part for part in entry.locators.split(", ") if part]
            entries[key] = [int(p) if p.isdigit() else p for p in parts]
        if entry.is_main:
            entries.mains.append(key)
    return entries


def index_font(pdf: PdfReader, key: str) -> str:
    """The font of the last page number of an entry."""
    entry = _index(pdf)[key]
    assert entry.locators, f"{key} has no page numbers"
    return entry.chunks[-1].font


def images(page: PageObject) -> list[Image]:
    """Every picture drawn on the page, with where it landed."""
    found: list[Image] = []

    def times(a, b):
        return (
            a[0] * b[0] + a[1] * b[2],
            a[0] * b[1] + a[1] * b[3],
            a[2] * b[0] + a[3] * b[2],
            a[2] * b[1] + a[3] * b[3],
            a[4] * b[0] + a[5] * b[2] + b[4],
            a[4] * b[1] + a[5] * b[3] + b[5],
        )

    def walk(stream, resources, matrix):
        stack = []
        for operands, operator in ContentStream(stream, page.pdf).operations:
            if operator == b"q":
                stack.append(matrix)
            elif operator == b"Q":
                matrix = stack.pop()
            elif operator == b"cm":
                matrix = times([float(v) for v in operands], matrix)
            elif operator == b"Do":
                thing = resources["/XObject"][operands[0]].get_object()
                if thing["/Subtype"] == "/Image":
                    a, b, c, d, e, f = matrix
                    assert b == 0 and c == 0, "a rotated picture cannot be measured here"
                    dpi = min(thing["/Width"] * 72 / abs(a), thing["/Height"] * 72 / abs(d))
                    xs, ys = sorted((e, e + a)), sorted((f, f + d))
                    found.append(Image(xs[0], xs[1], ys[0], ys[1], dpi))
                else:
                    inner = times(
                        [float(v) for v in thing.get("/Matrix", (1, 0, 0, 1, 0, 0))], matrix
                    )
                    walk(thing, thing["/Resources"], inner)

    contents = page.get_contents()
    if contents is not None:
        walk(contents, page["/Resources"], (1, 0, 0, 1, 0, 0))
    return found
