"""Photos on the finished pages. As in test_typesetting.py, all is read from the PDF itself.

Every person, place, and photo here is invented, and the pictures are drawn by the tests.
"""

import json
import os
import re
import subprocess
import sys
import time
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path
from typing import Any, Literal, cast

import pytest
from pypdf import PageObject, PdfReader
from pypdf.generic import ContentStream

from clcbook.exports import photos
from clcbook.exports.photos import NoRoom, as_pdf, prepare, shortened
from clcbook.exports.typesetting import (
    PHOTOS,
    Block,
    Book,
    Json,
    Photo,
    Run,
    Typeset,
    TypesettingError,
    result,
    start,
)
from tests.drawn import grainy, jpeg
from tests.pdfs import boxes, chunks, lines, page_of, page_texts, squash
from tests.photo_files import ORIENTATION, drawn, exif, laid_down
from tests.photo_files import saved as photo_file
from tests.unit.test_typesetting import (
    LEFT,
    SENTENCE,
    an_entry,
    at,
    book,
    chapter,
    every_look,
    h,
    in_index,
    m,
    p,
    read_index,
    text,
)

Size = Literal["text", "half", "page"]
INCH = 72
# Between the margins of a page.
LOW, HIGH, RIGHT = 72.0, 720.0, 504.0


@pytest.fixture(scope="session")
def pictures(tmp_path_factory: pytest.TempPathFactory) -> dict[str, tuple[Path, int, int]]:
    """Prepared as they are for a book."""
    folder = tmp_path_factory.mktemp("pictures")
    shapes = {"wide": (900, 600), "tall": (400, 2000), "flat": (2000, 200), "upright": (600, 800)}
    made = {}
    for name, (width, height) in shapes.items():
        as_pdf(jpeg(folder / f"{name}.jpg", width, height), folder / f"{name}.pdf")
        made[name] = (folder / f"{name}.pdf", width, height)
    return made


class Album:
    """Photos for one book, whose files go into its folder."""

    def __init__(self, folder: Path, pictures: dict[str, tuple[Path, int, int]]) -> None:
        self.folder = folder
        self._pictures = pictures
        self._last = 1000

    def photo(
        self,
        shape: str = "wide",
        size: Size = "text",
        caption: str | list[Run] = "",
        credit: str = "",
        *,
        is_there: bool = True,
    ) -> Photo:
        self._last += 1
        source, width, height = self._pictures[shape]
        folder = self.folder / PHOTOS
        folder.mkdir(parents=True, exist_ok=True)
        if is_there and not (folder / source.name).exists():
            (folder / source.name).write_bytes(source.read_bytes())
        runs = [text(caption)] if isinstance(caption, str) else caption
        return {
            "t": "photo",
            "id": f"{self._last:012}",
            "path": f"/{PHOTOS}/{source.name}" if is_there else None,
            "size": size,
            "width": width,
            "height": height,
            "caption": runs if caption else [],
            "credit": credit,
            "listed": shortened(runs),
            "mark": self._last,
        }


@pytest.fixture
def album(tmp_path: Path, pictures: dict[str, tuple[Path, int, int]]) -> Album:
    return Album(tmp_path / "work", pictures)


def make(
    album: Album, made: Book, kind: Literal["draft", "reading"] = "reading", timeout: float = 100
) -> PdfReader:
    album.folder.mkdir(exist_ok=True)
    done = result(album.folder, start(album.folder, made, kind).wait(timeout=timeout))
    pdf = PdfReader(album.folder / "book.pdf")
    assert done == Typeset(pages=len(pdf.pages), notices=[])
    return pdf


@dataclass(frozen=True)
class Shown:
    """A picture on a page, in points from its left and bottom edge."""

    x: float
    y: float
    width: float
    height: float

    @property
    def top(self) -> float:
        return self.y + self.height

    @property
    def middle(self) -> float:
        return self.x + self.width / 2


def shown(page: PageObject) -> list[Shown]:
    """The pictures, from the top. Each is a form as large as its pixels, which is scaled."""
    found: list[Shown] = []

    def go(stream: Any, resources: Any, matrix: tuple[float, ...]) -> None:
        kept: list[tuple[float, ...]] = []
        for operands, operator in ContentStream(stream, page.pdf).operations:
            if operator == b"q":
                kept.append(matrix)
            elif operator == b"Q":
                matrix = kept.pop()
            elif operator == b"cm":
                matrix = _times(tuple(float(one) for one in operands), matrix)
            elif operator == b"Do":
                each = resources["/XObject"][operands[0]].get_object()
                if each["/Subtype"] == "/Image":
                    a, _, _, d, x, y = matrix
                    found.append(Shown(x, min(y, y + d), a, abs(d)))
                else:
                    own = tuple(float(one) for one in each.get("/Matrix", (1, 0, 0, 1, 0, 0)))
                    go(each, each.get("/Resources", resources), _times(own, matrix))

    go(page.get_contents(), page["/Resources"].get_object(), (1, 0, 0, 1, 0, 0))
    return sorted(found, key=lambda one: -one.top)


def _times(one: tuple[float, ...], other: tuple[float, ...]) -> tuple[float, ...]:
    a, b, c, d, e, f = one
    g, h, i, j, k, m = other
    return (
        a * g + b * i,
        a * h + b * j,
        c * g + d * i,
        c * h + d * j,
        e * g + f * i + k,
        e * h + f * j + m,
    )


def pages_with_photos(pdf: PdfReader) -> list[int]:
    return [number for number, page in enumerate(pdf.pages, 1) if shown(page)]


def is_inside(page: PageObject) -> bool:
    """No picture and no line of the text reaches into a margin."""
    return all(
        one.x > LEFT - 0.5
        and one.x + one.width < RIGHT + 0.5
        and one.y > LOW - 0.5
        and one.top < HIGH + 0.5
        for one in shown(page)
    ) and all(c.y > LOW - 1 or c.y < 60 for c in chunks(page))


# --- one photo


@every_look
def test_how_large_a_photo_is(album: Album, look: str) -> None:
    sizes: list[tuple[str, Size]] = [
        (shape, size)
        for shape in ("wide", "tall", "flat", "upright")
        for size in ("text", "half", "page")
    ]
    pieces = [
        chapter(
            n, "T", p("Before. "), album.photo(shape, size, "CAPTION of it.", "CREDIT"), p("After.")
        )
        for n, (shape, size) in enumerate(sizes, 1)
    ]
    pdf = make(album, book(*pieces, look=look))
    assert len(pages_with_photos(pdf)) == len(sizes)
    for (shape, size), number in zip(sizes, pages_with_photos(pdf), strict=True):
        page = pdf.pages[number - 1]
        [one] = shown(page)
        caption = min(c.y for c in chunks(page) if "CREDIT" in c.text)
        whole = one.top - caption
        widest = 198 if size == "half" else 396
        assert one.middle == pytest.approx(306, abs=0.5)
        ratio = {"wide": 1.5, "tall": 0.2, "flat": 10, "upright": 0.75}[shape]
        assert one.width / one.height == pytest.approx(ratio, rel=0.01)
        assert is_inside(page)
        if size == "page":
            assert "After" not in page.extract_text() and "Before" not in page.extract_text()
            assert one.width == pytest.approx(widest, abs=1) or whole > 640
        else:
            assert whole < 648 * 2 / 3 + 1
            assert one.width == pytest.approx(widest, abs=1) or whole > 648 * 2 / 3 - 8


@every_look
def test_the_caption_and_the_credit(album: Album, look: str) -> None:
    caption = [text("The "), text("Mill", i=True), text(" and the "), text("bridge", b=True)]
    pdf = make(
        album,
        book(chapter(1, "T", album.photo("wide", "text", caption, "Photo by Ann")), look=look),
    )
    page = pdf.pages[0]
    its = {c.text.strip(): c for c in chunks(page)}
    assert "The Mill and the bridge Photo by Ann" in " ".join(page.extract_text().split())
    assert its["Mill"].font != its["bridge"].font
    assert its["Photo by Ann"].size < its["and the"].size < 11.5
    assert its["Photo by Ann"].y == pytest.approx(its["Mill"].y)
    assert boxes(pdf) == 0


def test_without_words_there_is_only_the_photo(album: Album) -> None:
    pdf = make(album, book(chapter(1, "T", p("Before."), album.photo(), p("After."))))
    [one] = shown(pdf.pages[0])
    after = next(c for c in chunks(pdf.pages[0]) if c.text == "After.")
    assert 15 < one.y - after.y < 45


def alternatives(pdf: PdfReader) -> list[str]:
    """What is read aloud in place of each picture."""
    found: list[str] = []

    def go(node: Any) -> None:
        node = node.get_object() if hasattr(node, "get_object") else node
        if isinstance(node, list):
            for each in node:
                go(each)
        elif isinstance(node, dict):
            if "/Alt" in node:
                found.append(str(node["/Alt"]))
            if "/K" in node:
                go(node["/K"])

    go(cast(Any, pdf.trailer["/Root"])["/StructTreeRoot"])
    return found


def test_the_caption_is_told_to_those_who_cannot_see_it(album: Album) -> None:
    said = [text("The "), text("Mill", i=True)]
    made = book(chapter(1, "T", album.photo(caption=said, credit="Ann"), album.photo("tall")))
    assert alternatives(make(album, made)) == ["The Mill", "Photo"]


def test_the_colors_stay(album: Album) -> None:
    """The very bytes of the prepared file are in the PDF, and only once."""
    photos = [album.photo(), album.photo(size="half")]
    make(album, book(chapter(1, "T", *photos)))
    prepared = (album.folder / PHOTOS / "wide.pdf").read_bytes()
    begin = prepared.index(b"\xff\xd8\xff")
    data = prepared[begin : prepared.rindex(b"\nendstream")]
    assert (album.folder / "book.pdf").read_bytes().count(data) == 1


def test_a_gray_photo_and_what_is_no_jpeg(tmp_path: Path) -> None:
    as_pdf(jpeg(tmp_path / "a.jpg", 60, 40, gray=True), tmp_path / "a.pdf")
    image = PdfReader(tmp_path / "a.pdf").pages[0].images[0]
    assert image.image is not None and (image.image.mode, image.image.size) == ("L", (60, 40))
    image.image.save(tmp_path / "b.png")
    with pytest.raises(ValueError, match="no JPEG"):
        as_pdf(tmp_path / "b.png", tmp_path / "b.pdf")


def asks_for(*names: str) -> dict[str, Json]:
    return {f"/{PHOTOS}/{name}.pdf": {"file": name, "longest": 9} for name in names}


def test_a_photo_that_brings_its_process_down_is_left_out_and_no_other(tmp_path: Path) -> None:
    rounds: list[list[str]] = []

    def run(folder: Path) -> int:
        asked = json.loads((folder / "originals.json").read_text())
        rounds.append([its["file"] for its in asked.values()])
        for path, its in asked.items():
            target = folder / path.lstrip("/")
            if its["file"] == "deadly":
                return -9
            if its["file"] == "torn":
                target.with_suffix(".faulty").touch()
            elif its["file"] != "silent":
                target.touch()
        return 0

    wanted = asks_for("a", "torn", "deadly", "b", "silent")
    faulty = prepare(tmp_path, wanted, run)
    assert faulty == asks_for("torn", "deadly", "silent").keys()
    assert rounds == [["a", "torn", "deadly", "b", "silent"], ["b", "silent"]]
    assert prepare(tmp_path, asks_for("a"), run) == set() and len(rounds) == 2


def test_a_full_drive_is_no_fault_of_the_photo(tmp_path: Path) -> None:
    with pytest.raises(NoRoom):
        prepare(tmp_path, asks_for("a"), lambda _: 3)


def test_the_process_makes_what_it_can_and_never_writes_to_the_original(tmp_path: Path) -> None:
    good, torn = tmp_path / "good.jpg", tmp_path / "torn.jpg"
    good.write_bytes(photo_file(laid_down(drawn(300, 200), 6), exif=exif({ORIENTATION: 6})))
    torn.write_bytes(good.read_bytes()[:700])
    before = [(path.read_bytes(), path.stat().st_mtime_ns) for path in (good, torn)]
    wanted: dict[str, Json] = {
        f"/{PHOTOS}/{name}.pdf": {"file": str(tmp_path / f"{name}.jpg"), "longest": 150}
        for name in ("torn", "gone", "good")
    }

    def run(folder: Path) -> int:
        given = [sys.executable, "-m", photos.__name__, str(folder)]
        return subprocess.run(given, check=False).returncode

    work = tmp_path / "work"
    work.mkdir()
    faulty = prepare(work, wanted, run)
    assert faulty == {f"/{PHOTOS}/torn.pdf", f"/{PHOTOS}/gone.pdf"}
    assert photos.shape_of(work, f"/{PHOTOS}/good.pdf") == (150, 100)  # upright, and smaller
    assert not list(work.rglob("*.jpg")) and not list(work.rglob("*.part"))
    assert before == [(path.read_bytes(), path.stat().st_mtime_ns) for path in (good, torn)]


def test_a_photo_on_which_the_process_hangs_is_unread_and_no_other(tmp_path: Path) -> None:
    os.mkfifo(tmp_path / "endless.jpg")  # nobody writes into it, so reading it never ends
    (tmp_path / "good.jpg").write_bytes(photo_file(drawn(60, 40)))
    (tmp_path / "late.jpg").write_bytes(photo_file(drawn(60, 40)))
    wanted: dict[str, Json] = {
        f"/{PHOTOS}/{name}": {"file": str(tmp_path / f"{name[:-4]}.jpg"), "longest": 30}
        for name in ("good.pdf", "endless.pdf", "late.jpg")  # as for a PDF, and for Word
    }
    code = (
        "import sys, pathlib; from clcbook.exports import photos;"
        "photos.MOST_SECONDS_FOR_ONE = 1; sys.exit(photos.main(pathlib.Path(sys.argv[1])))"
    )

    def run(folder: Path) -> int:
        return subprocess.run(
            [sys.executable, "-c", code, folder], check=False, timeout=9
        ).returncode

    assert prepare(tmp_path, wanted, run) == {f"/{PHOTOS}/endless.pdf"}


def test_the_server_and_the_worker_open_no_picture() -> None:
    """Only processes that can be ended do."""
    code = (
        "import sys, clcbook.app, clcbook.exports.worker, clcbook.exports.draft\n"
        "assert not {'PIL', 'pillow_heif', 'clcbook.photos.making'} & set(sys.modules)"
    )
    subprocess.run([sys.executable, "-c", code], check=True)


# --- where the pages end


@every_look
@pytest.mark.parametrize("size", ["text", "half"])
def test_a_caption_stays_with_its_photo_wherever_the_page_ends(
    album: Album, look: str, size: Size
) -> None:
    long = "The CAPTION goes on for ten lines of words. " * 18 + "ENDS"
    line: list[Run] = [text("A line."), {"t": "br"}]
    pieces = [
        chapter(
            count,
            "T",
            p(*(line * count), "The last."),
            album.photo("wide", size, long, "Lent by Ann"),
            album.photo("upright", size, "SECOND"),
            h(1, "SECTION"),
            p(SENTENCE * 8),
        )
        for count in range(2, 40, 3)
    ]
    pdf = make(album, book(*pieces, look=look))
    together = 0
    for page in pdf.pages:
        read, photos = page.extract_text(), shown(page)
        assert is_inside(page)
        assert ("CAPTION" in read) == ("ENDS" in read) == ("Lent by" in read)
        together += "CAPTION" in read
        assert len(photos) == ("CAPTION" in read) + ("SECOND" in read)
        said = [c for c in chunks(page) if "SECTION" in c.text]
        if said:  # words follow it on this page
            assert any("The lamp" in c.text and c.y < said[0].y for c in chunks(page))
        for one in photos:  # nothing is printed over it
            assert not any(one.y < c.y < one.top for c in chunks(page))
        for one, other in pairwise(photos):
            assert one.y > other.top + 20
    assert together == len(pieces)


@every_look
def test_words_run_on_before_a_photo_with_a_page_of_its_own(album: Album, look: str) -> None:
    words = " ".join(f"word{n}" for n in range(1200))
    paragraphs = [p(" ".join(words.split()[n : n + 60])) for n in range(0, 1200, 60)]
    for at_block in (0, 5, 6, 7, 8):
        one, two = album.photo("upright", "page", "FIRST"), album.photo("wide", "page", "SECOND")
        blocks = [*paragraphs[:at_block], one, two, h(1, "SECTION"), *paragraphs[at_block:]]
        pdf = make(album, book(chapter(1, "T", *blocks), look=look))
        first, second = page_of(pdf, "FIRST"), page_of(pdf, "SECOND")
        assert second == first + 1 and pages_with_photos(pdf) == [first, second]
        for number in (first, second):
            assert "word" not in pdf.pages[number - 1].extract_text()
        # Every page before them is full, and the words are there once and in their order.
        for page in pdf.pages[: first - 1]:
            assert min(c.y for c in chunks(page) if c.y > LOW - 1) < 72 + 3 * 15.85
        assert re.findall(r"word\d+", " ".join(page_texts(pdf)).replace("-\n", "")) == words.split()
        assert first <= page_of(pdf, f"word{at_block * 60} ") + 1


@every_look
def test_photos_with_a_page_of_their_own_at_the_edges_of_a_chapter(album: Album, look: str) -> None:
    pieces = [
        chapter(1, "One", album.photo(size="page", caption="FIRST")),
        chapter(2, "Two", p("words"), album.photo(size="page", caption="SECOND")),
        chapter(
            3,
            "Three",
            p("the end", {"t": "note", "runs": [text(SENTENCE * 90)]}),
            album.photo(size="page", caption="THIRD"),
        ),
    ]
    pdf = make(album, book(*pieces, look=look))
    assert (page_of(pdf, "FIRST"), page_of(pdf, "Two"), page_of(pdf, "SECOND")) == (2, 3, 4)
    assert page_of(pdf, "Three") == 5
    assert "THIRD" in pdf.pages[-1].extract_text() and "lamp" not in pdf.pages[-1].extract_text()
    assert all(is_inside(page) for page in pdf.pages)


@every_look
def test_what_stands_before_the_last_photo_of_a_chapter_is_never_left_alone(
    album: Album, look: str
) -> None:
    """A heading or a scene break, with nothing behind it but photos that have a page each."""
    shapes = ("wide", "tall", "upright")
    leads: list[list[Block]] = [
        [h(1, "SECTION")],
        [h(1, "SECTION"), p(""), h(2, "TOPIC")],
        [h(1, "SECTION " * 40)],
        [{"t": "break"}],
    ]
    pieces: list[Any] = []
    wanted: list[tuple[str, int]] = []
    for count in (0, 1, 2, 3, 11):
        for number, lead in enumerate(leads):
            name = f"P{len(pieces)}X"
            first_photo = album.photo(shapes[number % 3], "page", f"{name}ONE")
            two = album.photo("wide", "page", f"{name}TWO")
            words = [p(SENTENCE * 5) for _ in range(count)]
            more: list[Block] = [h(1, f"{name}NEXT"), two, p("")] if number == 1 else [two]
            pieces.append(chapter(len(pieces) + 1, name, *words, *lead, first_photo, p(""), *more))
            wanted.append((name, number))
    pdf = make(album, book(*pieces, look=look))
    texts = page_texts(pdf)
    for page, read in zip(pdf.pages, texts, strict=True):
        assert is_inside(page)
        assert "CHAPTER" in squash(read).upper() or shown(page) or "lamp" in read
    for name, number in wanted:
        first = page_of(pdf, f"{name}ONE")
        assert page_of(pdf, f"{name}TWO") == first + 1
        assert len(shown(pdf.pages[first - 1])) == len(shown(pdf.pages[first])) == 1
        [one] = shown(pdf.pages[first - 1])
        # What stands before it is over it, on its page.
        above = [c for c in chunks(pdf.pages[first - 1]) if one.top < c.y < HIGH]
        assert above and ("SECTION" in texts[first - 1]) == (number != 3)
        if number == 1:
            assert "TOPIC" in texts[first - 1] and f"{name}NEXT" in texts[first]


@every_look
def test_the_note_of_the_last_heading_is_on_the_page_of_its_photo(album: Album, look: str) -> None:
    pieces: list[Any] = []
    cases = [(times, count) for times in (1, 6, 25) for count in (0, 2)]
    for number, (times, count) in enumerate(cases):
        note: Run = {"t": "note", "runs": [text(f"NOTE{number} " + SENTENCE * times + "ENDS")]}
        other: Run = {"t": "note", "runs": [text("OTHER")]}
        blocks: list[Block] = [
            *(p(SENTENCE * 5) for _ in range(count)),
            {"t": "h", "level": 1, "runs": [text(f"SECTION{number}"), note]},
            {"t": "h", "level": 2, "runs": [text("TOPIC"), other]},
            album.photo("upright", "page", f"MILL{number}"),
        ]
        pieces.append(chapter(number + 1, f"T{number}", *blocks))
    pdf = make(album, book(*pieces, look=look))
    # A page where each chapter opens, and one with the heading, the photo, and both notes.
    assert len(pdf.pages) == 2 * len(cases)
    for number in range(len(cases)):
        page = pdf.pages[2 * number + 1]
        read = page.extract_text()
        for word in ("SECTION", "MILL", "NOTE"):
            assert f"{word}{number}" in read
        assert "ENDS" in read and "OTHER" in read
        assert is_inside(page) and len(shown(page)) == 1


@every_look
def test_a_note_of_the_last_heading_that_is_longer_than_a_page_goes_on(
    album: Album, look: str
) -> None:
    note: Run = {"t": "note", "runs": [text("NOTE " + SENTENCE * 120 + "ENDS")]}
    heading: Block = {"t": "h", "level": 1, "runs": [text("SECTION"), note]}
    made = book(chapter(1, "T", heading, album.photo("wide", "page", "MILL")), look=look)
    pdf = make(album, made)
    page = pdf.pages[page_of(pdf, "MILL") - 1]
    assert "SECTION" in page.extract_text() and "NOTE" in page.extract_text()
    assert "ENDS" in pdf.pages[-1].extract_text()  # and make() saw that these pages are counted
    assert all(is_inside(one) for one in pdf.pages)


@every_look
def test_a_heading_before_a_photo_with_a_page_of_its_own_stays_with_words_that_follow(
    album: Album, look: str
) -> None:
    blocks = [h(1, "SECTION"), album.photo(size="page", caption="MILL"), p("the words")]
    for lead, faulty in ((blocks, True), ([*blocks[:2]], False)):
        photo = {**lead[1], "path": None if faulty else lead[1].get("path")}
        made = book(chapter(1, "T", p("a"), lead[0], cast(Photo, photo), *lead[2:]), look=look)
        texts = page_texts(make(album, made))
        assert len(texts) == (1 if faulty else 2)
        assert "SECTION" in texts[-1]
    pdf = make(album, book(chapter(1, "T", p("a"), *blocks), look=look))
    assert page_of(pdf, "SECTION") == page_of(pdf, "the words") == 1


@every_look
@pytest.mark.parametrize("kind", ["draft", "reading"])
def test_a_caption_that_is_longer_than_a_page_goes_on(
    album: Album, look: str, kind: Literal["draft", "reading"]
) -> None:
    longest = ["The families met there. " * 83, "W" * 2000, "WWWW " * 400]
    blocks = [
        album.photo("tall", size, words, "C" * 300)
        for words in longest
        for size in ("text", "half", "page")
    ]
    pdf = make(album, book(chapter(1, "T", *blocks), look=look), kind)
    said = "".join(c.text for page in pdf.pages for c in chunks(page) if LOW - 1 < c.y < HIGH)
    assert said.count("W") == 3 * (2000 + 4 * 400)
    assert squash(said).count("families") == 3 * 83
    assert all(is_inside(page) for page in pdf.pages)


# --- the box


@every_look
def test_the_editing_draft_has_a_box_with_the_caption(album: Album, look: str) -> None:
    blocks: list[Block] = [p("Before.")]
    for size in ("text", "half", "page"):
        blocks += [album.photo("wide", size, f"CAPTION {size}", "Lent by Ann"), p("After.")]
    pdf = make(album, book(chapter(1, "T", *blocks), look=look), "draft")
    read = " ".join(" ".join(page_texts(pdf)).split())
    assert not any(shown(page) for page in pdf.pages)
    assert read.count("PHOTO") == 3
    for words in ("half as wide as the text", "on a page of its own", "CAPTION text Lent by Ann"):
        assert words in read
    for page in pdf.pages:  # only the lines of the text are numbered
        numbers = [c for c in chunks(page) if c.x < LEFT - 2]
        said = [c for c in chunks(page) if c.text.strip() in ("Before.", "After.")]
        assert {round(c.y) for c in numbers} == {round(c.y) for c in said}


def test_a_photo_that_could_not_be_read_is_a_box_too(album: Album) -> None:
    made = book(chapter(1, "T", p("x"), album.photo(caption="The Mill", is_there=False), p("y")))
    pdf = make(album, made)
    read = pdf.pages[0].extract_text()
    assert "PHOTO" in read and "This photo could not be read" in read and "The Mill" in read
    assert len(pdf.pages) == 1 and shown(pdf.pages[0]) == []


# --- the reading copy


@every_look
def test_the_reading_copy_is_single_spaced_letter_and_not_numbered(album: Album, look: str) -> None:
    pieces = [
        chapter(n, f"Chapter {n}", p(SENTENCE * 90, {"t": "note", "runs": [text("A note.")]}))
        for n in (1, 2)
    ]
    around = {"look": look, "title_page": True, "contents": True, "bibliography": [an_entry(1)]}
    pdf = make(album, book(*pieces, **around))
    assert {(page.mediabox.width, page.mediabox.height) for page in pdf.pages} == {(612, 792)}
    texts = page_texts(pdf)
    assert "Edith Hall" in texts[0] and "Contents" in texts[1] and "Bibliography" in texts[-1]
    assert not any("Draft of" in each for each in texts)
    for number, page in enumerate(pdf.pages, 1):
        placed = chunks(page)
        assert all(c.x > LEFT - 2 for c in placed)
        opens = number in (1, 2) or any(
            "Chapter" in c.text or "Bibliography" in c.text for c in placed
        )
        head = [c.text for c in placed if c.y > HIGH]
        assert [squash("".join(head)).lower()] == (
            ["" if opens else squash("The Lamp on Quarry Road").lower()]
        )
        assert [c.text for c in placed if c.y < 60] == ([] if number == 1 else [str(number)])
    rows = sorted({round(c.y, 1) for c in chunks(pdf.pages[3]) if LOW < c.y < HIGH and c.size > 11})
    gaps = [b - a for a, b in pairwise(rows)]
    assert gaps and all(gap == pytest.approx(15.85, abs=0.3) for gap in gaps)
    assert "A note." in "".join(texts)


# --- the list of photos, and the index


def told(pdf: PdfReader, title: str) -> list[str]:
    """The lines of a page of contents or of the list, each with its number."""
    first = next(
        n
        for n, page in enumerate(pdf.pages)
        if any(c.text.strip() == title and c.size > 14 for c in chunks(page))
    )
    rows = lines(pdf.pages[first], LEFT - 2)
    found = [re.sub(r"[ .]*\.[ .]+| +", " ", line).strip() for line in rows if "Draft" not in line]
    return [line for line in found if re.search(r".\s?\d+$", line)]


@every_look
def test_the_list_of_photos_has_the_pages_where_they_are(album: Album, look: str) -> None:
    """In the order of the pages: a photo with one of its own comes after the words behind it."""
    pieces = [
        chapter(
            1,
            "One",
            p(SENTENCE * 4),
            album.photo(size="page", caption="ALONE"),
            album.photo(caption="BEHIND"),
            p(SENTENCE * 90),
        ),
        chapter(
            2,
            "Two",
            album.photo("upright", "half", "UPPER"),
            album.photo("upright", "half", "LOWER"),
            album.photo(),
        ),
    ]
    around: dict[str, Any] = {
        "look": look,
        "title_page": True,
        "contents": True,
        "photo_list": True,
    }
    pdf = make(album, book(*pieces, **around))
    assert "Photo list" in pdf.pages[2].extract_text()
    assert re.sub(r"\s", "", told(pdf, "Contents")[0]) == "Photolist3"
    after = pdf.pages[3:]

    def page(word: str) -> int:
        [number] = [n for n, each in enumerate(after, 4) if word in each.extract_text()]
        return number

    order = [
        ("BEHIND", page("BEHIND")),
        ("ALONE", page("ALONE")),
        ("UPPER", page("UPPER")),
        ("LOWER", page("LOWER")),
    ]
    assert order == sorted(order, key=lambda one: one[1])
    wanted = [f"{word}{number}" for word, number in order]
    listed = [re.sub(r"\s", "", line) for line in told(pdf, "Photo list")]
    assert listed[:4] == wanted and listed[4].startswith("Photowithoutacaption")
    assert "Photo list" in [str(one.title) for one in pdf.outline if not isinstance(one, list)]
    alone = make(album, book(*pieces, **around, photos_only=True))
    assert page_texts(alone) == page_texts(pdf)[2:3]
    # It counts the pages of the list also if only something else was asked for, or none.
    without = make(album, book(*pieces, **(around | {"photo_list": False})))
    assert page_of(without, "BEHIND") == page("BEHIND") - 1


def test_the_editing_draft_has_the_list_too(album: Album) -> None:
    pieces = chapter(1, "One", p(SENTENCE * 90), album.photo(caption="MILL"))
    made = book(pieces, photo_list=True, contents=True)
    pdf = make(album, made, "draft")
    number = next(n for n, t in enumerate(page_texts(pdf), 1) if "PHOTO" in t)
    assert [re.sub(r"\s", "", line) for line in told(pdf, "Photo list")] == [f"MILL{number}"]
    assert page_texts(make(album, {**made, "photos_only": True}, "draft")) == page_texts(pdf)[1:2]


def test_no_list_without_photos(album: Album) -> None:
    made = book(chapter(1, "One", p("x")), photo_list=True, contents=True)
    assert "Photo list" not in "".join(page_texts(make(album, made)))
    with pytest.raises(TypesettingError) as failed:
        make(album, {**made, "photos_only": True})
    assert failed.value.code == "no_photos"


def test_a_long_caption_is_cut_in_the_list() -> None:
    assert shortened([text("The Mill"), text(" in May", i=True)]) == [
        text("The Mill"),
        text(" in May", i=True),
    ]
    [first, second] = shortened([text("word " * 20), text("other, " * 20, b=True)])
    assert first == text("word " * 20)
    assert second == text("other, " * 4 + "other…", b=True)
    assert shortened([text("w" * 300)]) == [text("w" * 140 + "…")]
    assert shortened([]) == shortened([text("  ")]) == [text("Photo without a caption")]


@every_look
def test_the_page_of_a_photo_is_in_italics_in_the_index(album: Album, look: str) -> None:
    photos = [album.photo(size="page", caption=f"SEEN{n}") for n in range(3)]
    blocks: list[Block] = [
        p(m("Ann " + SENTENCE * 100, (0, 1, False))),
        photos[0],
        p(m("Tom " + SENTENCE * 2, (0, 2, False), (90, 3, True))),
        album.photo("flat", caption="BOTH"),
        photos[1],
        photos[2],
    ]
    marks = [one["mark"] for one in photos]
    both = blocks[3]["mark"] if blocks[3]["t"] == "photo" else 0

    def seen(mark: int) -> Any:
        return {**at(mark), "photo": True}

    entries = [
        in_index("Avery", at(1), seen(marks[0]), seen(marks[1])),
        in_index("Berg", at(2), seen(both)),
        in_index("Crane", seen(marks[2])),
        in_index("Dunn", at(1, 3), seen(both), seen(marks[0])),
    ]
    pdf = make(album, book(chapter(1, "One", *blocks), look=look, index=entries))
    pages = [page_of(pdf, f"SEEN{n}") for n in range(3)]
    tom, both_page = page_of(pdf, "Tom"), page_of(pdf, "BOTH")
    assert tom == both_page < pages[0]
    assert read_index(pdf) == [
        f"Avery, 1, {pages[0]}, {pages[1]}",
        f"Berg, {tom}",
        f"Crane, {pages[2]}",
        f"Dunn, 1–{tom}, {both_page}, {pages[0]}",  # noqa: RUF001
    ]
    if look != "open":
        placed = [c for c in chunks(pdf.pages[-1]) if "Italic" in c.font and c.size < 14]
        said = [int(number) for c in placed for number in re.findall(r"\d+", c.text)]
        assert said == [pages[0], pages[1], pages[2], both_page, pages[0]]


@every_look
def test_no_page_is_wrong_in_a_book_with_many_photos(album: Album, look: str) -> None:
    """Contents, list, and index, against the pages where the words are."""
    sizes: tuple[Size, ...] = ("text", "half", "page")
    shapes = ("wide", "upright", "flat")
    pieces, entries, wanted = [], [], []
    for number in range(1, 13):
        blocks: list[Block] = []
        for n in range(8):
            name = f"Name{number:02}{n}"
            photo = album.photo(shapes[(number + n) % 3], sizes[(number * n) % 3], f"SEEN{name}")
            mark = number * 10 + n
            said = f"{'so it was ' * (n * 13 + number)}{name} and on. "
            blocks += [p(m(said + SENTENCE * n, (said.index(name), mark, False))), photo]
            seen: Any = {**at(photo["mark"]), "photo": True}
            entries += [in_index(name, at(mark)), in_index(f"{name}s", seen)]
            wanted.append(name)
        pieces.append(chapter(number, f"OPENS{number:02}", *blocks))
    around = {"look": look, "title_page": True, "contents": True, "photo_list": True}
    pdf = make(album, book(*pieces, **around, index=entries))
    texts = [t.replace("-\n", "") for t in page_texts(pdf)]
    begin = next(n for n, t in enumerate(texts) if "OPENS01" in t and "Contents" not in t)
    end = next(n for n, t in enumerate(texts) if "Name010, " in t)

    def page(word: str) -> int:
        [number] = [
            n
            for n, t in enumerate(texts[begin:end], begin + 1)
            if re.search(rf"(?<!SEEN){word}\b", t)
        ]
        return number

    printed = dict(line.split(", ") for line in read_index(pdf))
    for name in wanted:
        assert (int(printed[name]), int(printed[f"{name}s"])) == (page(name), page(f"SEEN{name}"))
    listed = "".join(re.sub(r"[\s.]", "", t) for t in texts[2:begin])
    for name in wanted:
        assert f"SEEN{name}{page(f'SEEN{name}')}" in listed
    contents = re.sub(r"[\s.]", "", texts[1])
    for number in range(1, 13):
        assert f"OPENS{number:02}{page(f'OPENS{number:02}')}" in contents


def test_300_photos_take_little_memory(tmp_path: Path, album: Album) -> None:
    """Of the sharpness and the number that a book can have. The guide promises room with 4 GB."""
    code = (
        "import resource, sys, subprocess;"
        "code = subprocess.run(sys.argv[1:]).returncode;"
        "print(code, resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)"
    )
    folder = album.folder / PHOTOS
    folder.mkdir(parents=True)
    blocks: list[Block] = []

    for n in range(300):
        as_pdf(grainy(tmp_path / "one.jpg", 1650, 1100, seed=n), folder / f"{n}.pdf")
        one = album.photo("wide", "text", f"Photo {n}", is_there=False)
        blocks += [p(SENTENCE * 10), {**one, "path": f"/{PHOTOS}/{n}.pdf"}]
    made = book(chapter(1, "T", *blocks[:300]), chapter(2, "U", *blocks[300:]), photo_list=True)
    start_with = [sys.executable, "-c", code, sys.executable, "-m", "clcbook.exports.typesetting"]

    (album.folder / "book.json").write_text(json.dumps(made))
    began = time.monotonic()
    done = subprocess.run(
        [*start_with, str(album.folder), "reading"], capture_output=True, text=True, check=True
    )
    code_of, kilobytes = map(int, done.stdout.split())
    size = sum(file.stat().st_size for file in folder.iterdir())
    assert code_of == 0 and size > 150_000_000
    assert kilobytes < 1_600_000
    assert time.monotonic() - began < 60
