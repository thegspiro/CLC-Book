"""Reads and draws files of texts. It runs as a process of its own: see outside.py.

What is in a file that somebody was sent can bring down the library that reads PDFs, and this
process with it, but not the server or the worker.
"""

import io
import json
import os
import subprocess
import sys
from collections.abc import Callable, Iterable, Iterator
from dataclasses import asdict, dataclass
from pathlib import Path

import pypdfium2 as pdfium
from PIL import Image
from pypdfium2 import raw

from clcbook.attached.words import ReadingError, clean, decoded
from clcbook.word.model import WordError
from clcbook.word.package import Element, Package, child

MOST_PAGES = 5_000
# One statement carries the whole text to MySQL, once more as it is compared, and 16 MB is the most
# that PyMySQL sends.
MOST_BYTES = 7_000_000
# A stretch of a file that has no pages.
STRETCH = 4_000
# With fewer letters than this, a page that is mostly a picture is a scan. Some libraries print a
# line of their own on each page of one.
_FEW_LETTERS = 100
_MOSTLY = 0.4

_MOST_PIXELS = 24_000_000
# Dots per inch for reading a scan. Tesseract asks for 300.
_SHARP = 300
_JPEG_QUALITY = 82
SCAN_SECONDS = 120


@dataclass(frozen=True)
class Page:
    """A page, or a stretch of a file without pages. A scan has only a picture of its words."""

    words: str
    is_scan: bool = False


@dataclass(frozen=True)
class Reading:
    pages: list[Page]
    has_pages: bool


def read(path: Path, extension: str) -> Reading:
    if extension == "pdf":
        found = Reading(list(_pdf_pages(path)), has_pages=True)
    elif extension == "docx":
        found = Reading([Page(words) for words in _stretches(_paragraphs(path))], has_pages=False)
    else:
        found = _plain(decoded(path.read_bytes()))
    if not any(page.words or page.is_scan for page in found.pages):
        raise ReadingError("no_words")
    if sum(len(page.words.encode()) + 1 for page in found.pages) > MOST_BYTES:
        raise ReadingError("too_long")
    return found


# --- PDF


def _open(path: Path) -> pdfium.PdfDocument:
    try:
        return pdfium.PdfDocument(path)
    except pdfium.PdfiumError as error:
        is_locked = error.err_code in (raw.FPDF_ERR_PASSWORD, raw.FPDF_ERR_SECURITY)
        raise ReadingError("locked_pdf" if is_locked else "damaged_pdf") from None


def _pdf_pages(path: Path) -> Iterator[Page]:
    with _open(path) as document:
        if len(document) > MOST_PAGES:
            raise ReadingError("too_long")
        for n in range(len(document)):
            try:
                page = document[n]
            except pdfium.PdfiumError:
                yield Page("")  # the others may be whole, and keep their numbers
                continue
            text = page.get_textpage()
            # This is how it gives a hyphen at the end of a line, together with the end.
            words = clean(text.get_text_range(errors="replace").replace("\ufffe", "-\n"))
            text.close()
            letters = sum(map(str.isalnum, words))
            yield Page(words, letters < _FEW_LETTERS and _is_mostly_picture(page))
            page.close()


def _is_mostly_picture(page: pdfium.PdfPage) -> bool:
    left, bottom, right, top = page.get_bbox()
    covered = 0.0
    for picture in page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE]):
        try:
            x0, y0, x1, y1 = picture.get_bounds()
        except pdfium.PdfiumError:
            continue
        # A scan can be cut into strips, so all of them count together.
        width, height = min(x1, right) - max(x0, left), min(y1, top) - max(y0, bottom)
        covered += max(width, 0) * max(height, 0)
    enough: bool = covered >= _MOSTLY * (right - left) * (top - bottom)
    return enough


def draw(path: Path, n: int, width: int) -> bytes:
    """Page n, counted from 0, so many pixels wide. A JPEG."""
    with _open(path) as document:
        image = _drawn(document, n, lambda page_width: width / page_width, False)
        found = io.BytesIO()
        image.convert("RGB").save(found, "JPEG", quality=_JPEG_QUALITY)
        return found.getvalue()


def _drawn(
    document: pdfium.PdfDocument, n: int, scale_for: Callable[[float], float], grayscale: bool
) -> Image.Image:
    if not 0 <= n < len(document):
        raise ReadingError("no_page")
    try:
        page = document[n]
        width, height = page.get_size()
        scale = scale_for(width)
        # A page can say that it is a mile wide.
        scale = min(scale, (_MOST_PIXELS / (width * height)) ** 0.5)
        image: Image.Image = page.render(scale=scale, grayscale=grayscale).to_pil()
    except pdfium.PdfiumError, ZeroDivisionError, ValueError, MemoryError:
        raise ReadingError("damaged_pdf") from None
    return image


def scanned(path: Path, n: int) -> str:
    """The words on the picture of page n, as well as a machine can read them."""
    with _open(path) as document:
        image = _drawn(document, n, lambda _: _SHARP / 72, True)
    given = io.BytesIO()
    image.save(given, "PNG", dpi=(_SHARP, _SHARP), compress_level=1)
    try:
        done = subprocess.run(
            ["tesseract", "stdin", "stdout", "-l", "eng"],
            input=given.getvalue(),
            capture_output=True,
            timeout=SCAN_SECONDS,
            check=False,
            # One thread: whoever writes meanwhile needs the others.
            env={"PATH": os.environ.get("PATH", os.defpath), "OMP_THREAD_LIMIT": "1"},
        )
    except subprocess.TimeoutExpired:
        return ""  # a page of nothing but dots; the person can type what matters
    if done.returncode != 0:
        raise ReadingError("scan_failed")
    return clean(done.stdout.decode(errors="replace"))


# --- Word


def _paragraphs(path: Path) -> Iterator[str]:
    try:
        with path.open("rb") as file:
            package = Package(file)
            yield from _paragraphs_in(package.xml(package.main))
            for related in package.related(package.main).values():
                if related.kind in ("footnotes", "endnotes") and related.target in package:
                    yield from _paragraphs_in(package.xml(related.target))
    except WordError as error:
        raise ReadingError(error.code) from None


def _paragraphs_in(element: Element) -> Iterator[str]:
    """Those in tables and boxes too. A box in a paragraph comes after it."""
    if element.tag == "w:p":
        beside: list[Element] = []
        yield "".join(_said(element, beside))
        for one in beside:
            yield from _paragraphs_in(one)
        return
    for one in element:
        if one.tag != "mc:Fallback":  # the same again, for old programs
            yield from _paragraphs_in(one)


def _said(element: Element, beside: list[Element]) -> Iterator[str]:
    for one in element:
        if one.tag == "w:t":
            yield one.text or ""
        elif one.tag in ("w:tab", "w:ptab"):
            yield "\t"
        elif one.tag in ("w:br", "w:cr"):
            yield "\n"
        elif one.tag == "w:noBreakHyphen":
            yield "-"
        elif one.tag in ("w:txbxContent", "w:p"):
            beside.append(one)
        elif one.tag not in ("w:del", "w:moveFrom", "w:pPr", "w:rPr", "mc:Fallback"):
            # What Word itself does not show either.
            if one.tag == "w:r" and child(one, "w:rPr", "w:vanish") is not None:
                continue
            yield from _said(one, beside)


# --- plain text, and what has no pages


def _plain(words: str) -> Reading:
    if "\f" in words.strip("\f\n\r "):
        return Reading([Page(clean(page)) for page in words.rstrip("\f\n\r ").split("\f")], True)
    return Reading([Page(one) for one in _stretches(clean(words).split("\n"))], False)


def _stretches(lines: Iterable[str]) -> Iterator[str]:
    """Paragraphs together, so that a book is not one single part. A very long one is divided."""
    kept: list[str] = []
    size = 0
    for line in lines:
        line = clean(line)
        while len(line) > STRETCH:
            at = line.rfind(" ", STRETCH // 2, STRETCH)
            at = STRETCH if at < 0 else at
            yield from _together(kept)
            yield line[:at].rstrip()
            kept, size, line = [], 0, line[at:].lstrip()
        if size + len(line) > STRETCH:
            yield from _together(kept)
            kept, size = [], 0
        kept.append(line)
        size += len(line) + 1
    yield from _together(kept)


def _together(lines: list[str]) -> Iterator[str]:
    if words := "\n".join(lines).strip("\n"):
        yield words


# --- the process


def main(what: str, path: Path, about: str, folder: Path) -> int:
    """Leaves result.json or page.jpg in the folder, or why.json with the code of what is wrong."""
    try:
        if what == "read":
            made = json.dumps(asdict(read(path, about))).encode()
        elif what == "scan":
            made = json.dumps(scanned(path, int(about))).encode()
        else:
            n, width = about.split(",")
            made = draw(path, int(n), int(width))
    except ReadingError as error:
        (folder / "why").write_text(error.code)
        return 1
    (folder / "made").write_bytes(made)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1], Path(sys.argv[2]), sys.argv[3], Path(sys.argv[4])))
