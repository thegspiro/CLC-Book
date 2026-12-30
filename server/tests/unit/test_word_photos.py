"""The photos of a book in its Word file. What is written is read back by the own reader.

Every person, place, and photo here is invented, and the pictures are drawn by the tests.
"""

import io
import json
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any, Literal

import pytest
from PIL import Image
from pypdf import PdfReader

from clcbook.exports import photos
from clcbook.exports.photos import prepare, shortened
from clcbook.exports.typesetting import PHOTOS, Block, Book, Json, Photo, Run, result, start
from clcbook.exports.word_file import layout_of, write
from clcbook.word.model import Picture
from clcbook.word.reader import read
from tests.drawn import grainy, jpeg
from tests.pdfs import page_texts, squash
from tests.photo_files import ORIENTATION, drawn, exif, laid_down
from tests.photo_files import saved as photo_file
from tests.unit.test_typesetting import SENTENCE, book, chapter, h, p, text
from tests.unit.test_word_file import in_libreoffice, paragraphs, styled, xml

POINT = 12_700
SHAPES = {"wide": (900, 600), "tall": (400, 2000), "upright": (600, 800)}
PAGE = layout_of("open", "6x9")
Size = Literal["text", "half", "page"]


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    """That of a book, with its pictures as they are prepared."""
    (tmp_path / PHOTOS).mkdir()
    for name, (width, height) in SHAPES.items():
        jpeg(tmp_path / PHOTOS / f"{name}.jpg", width, height)
    return tmp_path


def photo(
    mark: int,
    caption: str | list[Run] = "",
    size: Size = "text",
    shape: str = "wide",
    credit: str = "",
    *,
    is_there: bool = True,
) -> Photo:
    runs = [text(caption)] if isinstance(caption, str) else caption
    width, height = SHAPES[shape]
    return {
        "t": "photo",
        "id": f"{mark:012}",
        "path": f"/{PHOTOS}/{shape}.jpg" if is_there else None,
        "size": size,
        "width": width,
        "height": height,
        "caption": runs if caption else [],
        "credit": credit,
        "listed": shortened(runs),
        "mark": mark,
    }


def pictures(data: bytes) -> list[Picture]:
    return [shown for piece in read(io.BytesIO(data)).pieces for shown in piece.pictures]


def new_pages(data: bytes) -> list[str]:
    """The words of each paragraph that begins a page, or its style if it has none."""
    found = []
    for paragraph in xml(data).iter("w:p"):
        if any(True for _ in paragraph.iter("w:pageBreakBefore")):
            words = "".join(each.text or "" for each in paragraph.iter("w:t"))
            found.append(words or next(paragraph.iter("w:pStyle")).get("w:val", ""))
    return found


# --- what is in the file


def test_a_photo_with_its_caption_and_credit(folder: Path) -> None:
    caption = [text("The "), text("old", i=True), text(" mill")]
    its = photo(1, caption, credit="Ann Berg")
    blocks: list[Block] = [p("before"), {"t": "break"}, its, p("after")]
    data = write(book(chapter(1, "One", *blocks)), folder)
    [shown] = pictures(data)
    assert shown.data == (folder / PHOTOS / "wide.jpg").read_bytes()
    assert shown.content_type == "image/jpeg"
    assert "".join(node["text"] for node in shown.caption) == "The old mill"
    assert [node for node in shown.caption if "marks" in node] == [
        {"type": "text", "text": "old", "marks": [{"type": "italic"}]}
    ]
    assert shown.credit == "Ann Berg"
    assert shown.description == "The old mill"  # for those who cannot see it
    assert [style for style, _ in paragraphs(data)] == [
        *("Heading1", "BodyText", "SceneBreak", "Photo", "Caption", "PhotoCredit", "BodyText")
    ]
    [piece] = read(io.BytesIO(data)).pieces
    assert [block["type"] for block in piece.text["content"]] == [
        *("paragraph", "sceneBreak", "paragraph")
    ]


def test_the_words_stay_with_the_photo(folder: Path) -> None:
    data = write(book(chapter(1, "One", photo(1, "Cap", credit="Ann"), photo(2), p("a"))), folder)
    kept = [
        next(paragraph.iter("w:pStyle")).get("w:val", "")
        for paragraph in xml(data).iter("w:p")
        if any(True for _ in paragraph.iter("w:keepNext"))
    ]
    assert kept == ["Photo", "Caption"]


def test_without_a_caption_there_is_only_the_photo(folder: Path) -> None:
    data = write(book(chapter(1, "One", photo(1), photo(2, credit="Ann"))), folder)
    first, second = pictures(data)
    assert (first.caption, first.credit, first.description) == ([], "", "Photo")
    assert (second.caption, second.credit) == ([], "Ann")
    assert styled(data, "Caption") == []


@pytest.mark.parametrize("look", ["open", "old_style", "modern"])
@pytest.mark.parametrize("page_size", ["6x9", "5.5x8.5", "7x10"])
def test_how_large_a_photo_is(folder: Path, look: str, page_size: str) -> None:
    page = layout_of(look, page_size)
    of = [
        *(photo(1), photo(2, size="half"), photo(3, size="page"), photo(4, shape="tall")),
        *(photo(5, "Words", "page", "tall"), photo(6, "Many words. " * 100, "page", "upright")),
    ]
    shown = pictures(write(book(chapter(1, "T", *of), look=look, page_size=page_size), folder))
    widths = [one.width / page.text_width for one in shown]
    assert widths[:3] == pytest.approx([1, 0.5, 1], abs=0.001)
    for one, (width, height) in zip(
        shown, [SHAPES["wide"]] * 3 + [SHAPES["tall"]] * 2, strict=False
    ):
        assert one.width / one.height == pytest.approx(width / height, rel=0.01)
    assert shown[3].height == pytest.approx(page.text_height * 2 / 3, rel=0.05)
    assert 0.85 < shown[4].height / page.text_height < 0.97  # its words fit under it
    assert shown[5].height < 0.75 * page.text_height


def test_a_photo_with_a_page_of_its_own(folder: Path) -> None:
    blocks = [
        *(p("a"), photo(1, "First", "page"), photo(2, "Second", "page"), p("b"), p("c")),
        *(photo(3, "Last", "page"),),
    ]
    data = write(book(chapter(1, "One", *blocks), chapter(2, "Two", p("d"))), folder)
    # What comes after one begins a page too, but a chapter does so by itself.
    assert new_pages(data) == ["Photo", "Photo", "b", "Photo"]
    # At the very beginning there is no page to end.
    assert new_pages(write(book(chapter(None, "", photo(1, size="page"), p("a"))), folder)) == ["a"]


def test_no_heading_is_left_alone_before_a_page_for_a_photo(folder: Path) -> None:
    blocks = [p("a"), h(1, "Section"), h(2, "Topic"), photo(1, "Cap", "page"), p("b"), p("c")]
    data = write(book(chapter(1, "One", *blocks)), folder)
    words = [words for _, words in paragraphs(data)]
    assert words == ["One", "a", "Section", "Topic", "b", "", "Cap", "c"]
    # If there are no more words, it stays where it is.
    data = write(book(chapter(1, "One", h(1, "Section"), photo(1, "Cap", "page"))), folder)
    assert [words for _, words in paragraphs(data)] == ["One", "Section", "", "Cap"]


def test_the_same_photo_twice_is_in_the_file_once(folder: Path) -> None:
    data = write(book(chapter(1, "One", photo(1, "One way"), photo(2, "Another", "half"))), folder)
    assert [shown.caption[0]["text"] for shown in pictures(data)] == ["One way", "Another"]
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        [media] = [each for each in archive.infolist() if each.filename.startswith("word/media/")]
        assert media.filename == "word/media/image1.jpeg"
        # A JPEG is packed already.
        assert media.compress_type == zipfile.ZIP_STORED
    assert data == write(
        book(chapter(1, "One", photo(1, "One way"), photo(2, "Another", "half"))), folder
    )


def test_a_photo_that_could_not_be_read_is_a_box_with_its_caption(folder: Path) -> None:
    data = write(book(chapter(1, "One", photo(1, "The well", is_there=False), p("a"))), folder)
    assert pictures(data) == []
    assert paragraphs(data)[1:3] == [
        ("Photo", "PHOTOThis photo could not be read"),
        ("Caption", "The well"),
    ]
    assert any(True for _ in xml(data).iter("w:pBdr"))


def test_a_book_without_photos_has_nothing_of_them(folder: Path) -> None:
    of = book(chapter(1, "One", p("a")), contents=True, photo_list=True)
    data = write(of, folder)
    assert data == write(book(chapter(1, "One", p("a")), contents=True))
    names = {each.get("w:styleId", "") for each in xml(data, "styles").iter("w:style")}
    assert "Caption" in names and not {"Photo", "PhotoCredit"} & names


# --- the list of photos


def fields(data: bytes) -> list[str]:
    return [(each.text or "").strip() for each in xml(data).iter("w:instrText")]


def test_the_list_of_photos_is_one_that_word_makes(folder: Path) -> None:
    blocks = [photo(1, "The mill", credit="Ann"), p("a"), photo(2), photo(3, "The barn", "page")]
    of = book(chapter(1, "One", *blocks), title_page=True, contents=True, photo_list=True)
    data = write(of, folder)
    # From the captions as they are in the file by then, so also from those that were changed.
    assert 'TOC \\h \\z \\t "Caption,1"' in fields(data)
    assert paragraphs(data)[3:10] == [
        ("TOCHeading", "Contents"),
        ("TOC1", "Photo list"),
        ("TOC1", "Chapter 1. One"),
        ("BodyText", ""),
        ("Heading1", "Photo list"),
        ("TOC1", "The mill"),
        ("TOC1", "The barn"),
    ]
    settings = xml(data, "settings")
    assert any(True for _ in settings.iter("w:updateFields"))
    back = read(io.BytesIO(data))
    assert [piece.title for piece in back.pieces if piece.number] == ["One"]
    assert "The mill" in " ".join(each.words for each in back.left_out)
    assert not any("The mill" in json.dumps(piece.text) for piece in back.pieces)


def test_no_list_of_photos_without_a_caption(folder: Path) -> None:
    data = write(book(chapter(1, "One", photo(1)), photo_list=True), folder)
    assert "Photo list" not in styled(data, "Heading1")


# --- who is in them


def test_a_page_with_someone_in_a_photo_is_in_italics_in_the_index(folder: Path) -> None:
    index: Any = [
        {
            "name": "Avery, Thomas",
            "letter": "A",
            "places": [
                {"mark": 7, "end": None, "note": None},
                {"mark": 1, "end": None, "note": None, "photo": True},
            ],
            "subs": [],
            "points_to": [],
        },
        {"name": "Tom", "letter": "T", "places": [], "subs": [], "points_to": ["Avery, Thomas"]},
    ]
    marked: Any = text("Avery") | {"marks": [(5, 7, True)]}
    of = book(chapter(1, "One", photo(1, "Cap"), p(marked)), index=index)
    data = write(of, folder)
    entries = [code for code in fields(data) if code.startswith("XE")]
    assert entries.count('XE "Avery, Thomas" \\i') == 1
    assert entries.count('XE "Avery, Thomas"') == 1
    assert 'XE "Tom" \\t "' in " ".join(entries)
    [first, *_] = [
        each for each in xml(data).iter("w:p") if any(True for _ in each.iter("w:drawing"))
    ]
    assert "\\i" in "".join(each.text or "" for each in first.iter("w:instrText"))


# --- the files


def run(folder: Path) -> int:
    given = [sys.executable, "-m", photos.__name__, str(folder)]
    return subprocess.run(given, check=False).returncode


def test_for_word_a_photo_is_prepared_as_a_picture(tmp_path: Path) -> None:
    good, torn = tmp_path / "good.jpg", tmp_path / "torn.jpg"
    good.write_bytes(photo_file(laid_down(drawn(300, 200), 6), exif=exif({ORIENTATION: 6})))
    torn.write_bytes(good.read_bytes()[:700])
    before = good.read_bytes()
    wanted: dict[str, Json] = {
        f"/{PHOTOS}/{name}.jpg": {"file": str(tmp_path / f"{name}.jpg"), "longest": 150}
        for name in ("torn", "gone", "good")
    }
    work = tmp_path / "work"
    work.mkdir()
    assert prepare(work, wanted, run) == {f"/{PHOTOS}/torn.jpg", f"/{PHOTOS}/gone.jpg"}
    assert photos.shape_of(work, f"/{PHOTOS}/good.jpg") == (150, 100)
    with Image.open(work / PHOTOS / "good.jpg") as made:  # upright, smaller, and with no more said
        assert (made.format, made.size) == ("JPEG", (150, 100))
        assert not made.getexif()
    assert [path.name for path in work.rglob("*.jpg")] == ["good.jpg"]
    assert good.read_bytes() == before


def typeset(folder: Path, of: Book) -> tuple[bytes, list[str]]:
    done = result(folder, start(folder, of, "word").wait(timeout=300))
    return (folder / "book.docx").read_bytes(), done.notices


def test_the_process_makes_the_pictures_and_tells_which_it_could_not_read(tmp_path: Path) -> None:
    good, torn = tmp_path / "good.jpg", tmp_path / "torn.jpg"
    good.write_bytes(photo_file(drawn(300, 200)))
    torn.write_bytes(good.read_bytes()[:700])
    of = book(chapter(1, "One", photo(1, "Good"), photo(2, "Torn", shape="tall"), p("a")))
    for block in of["pieces"][0]["blocks"]:
        if block["t"] == "photo":
            block["width"] = block["height"] = 1  # nobody knows its shape
    of["originals"] = {
        f"/{PHOTOS}/{name}.jpg": {"file": str(path), "longest": 200}
        for name, path in (("wide", good), ("tall", torn))
    }
    work = tmp_path / "work"
    work.mkdir()
    data, notices = typeset(work, of)
    assert notices == ["photo_unread:1"]
    [shown] = pictures(data)
    assert shown.width / shown.height == pytest.approx(1.5, rel=0.01)
    assert styled(data, "Caption") == ["Good", "Torn"]
    assert str(tmp_path).encode() not in data


def test_300_photos_take_little_memory_and_a_file_that_word_opens(tmp_path: Path) -> None:
    """As sharp as in a book, and as large as photos are. Word opens no more than 512 MB."""
    code = (
        "import resource, sys, subprocess;"
        "code = subprocess.run(sys.argv[1:]).returncode;"
        "print(code, resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)"
    )
    originals: dict[str, Json] = {}
    blocks: list[Any] = []
    longest = round(PAGE.text_width / 72 * 220)
    kept = [grainy(tmp_path / f"{n}.jpg", 1650, 1100, seed=n) for n in range(10)]
    for n in range(300):
        path = f"/{PHOTOS}/{n}.jpg"
        originals[path] = {"file": str(kept[n % 10]), "longest": longest}
        blocks += [p(SENTENCE * 10), {**photo(n + 1, f"Photo {n}"), "path": path}]
    made = book(chapter(1, "T", *blocks), photo_list=True, originals=originals)
    work = tmp_path / "work"
    work.mkdir()
    (work / "book.json").write_text(json.dumps(made))
    start_with = [sys.executable, "-c", code, sys.executable, "-m", "clcbook.exports.typesetting"]
    done = subprocess.run(
        [*start_with, str(work), "word"], capture_output=True, text=True, check=True
    )
    code_of, kilobytes = map(int, done.stdout.split())
    size = (work / "book.docx").stat().st_size
    assert code_of == 0 and 20_000_000 < size < 200_000_000
    assert kilobytes < 300_000
    with zipfile.ZipFile(work / "book.docx") as archive:
        media = [name for name in archive.namelist() if name.startswith("word/media/")]
    assert len(media) == 300


# --- as LibreOffice shows it


@pytest.mark.skipif(shutil.which("soffice") is None, reason="LibreOffice is not here")
def test_libreoffice_keeps_each_photo_with_its_words(tmp_path: Path, folder: Path) -> None:
    blocks: list[Any] = []
    for n in range(1, 13):
        size: Size = ("text", "half", "page")[n % 3]
        shape = ("wide", "upright", "tall")[n % 5 % 3]
        blocks += [
            p(SENTENCE * (n % 4 + 1)),
            photo(n, f"CAP{n:02} " + "words " * n * 8, size, shape),
        ]
    of = book(chapter(1, "One", *blocks, p("END")), photo_list=True)
    (folder / "book.docx").write_bytes(write(of, folder))
    in_libreoffice(folder)
    pdf = PdfReader(folder / "out" / "book.pdf")
    pages = [squash(each) for each in page_texts(pdf)]
    begin = next(n for n, words in enumerate(pages) if "Chapter1" in words)
    for n in range(1, 13):
        [at] = [k for k, words in enumerate(pages) if k >= begin and f"CAP{n:02}" in words]
        assert pdf.pages[at].images, n
    drawn_ = sum(len(page.images) for page in pdf.pages[begin:])
    assert drawn_ >= 12
    assert not re.search("TOC|XE", "".join(pages))
