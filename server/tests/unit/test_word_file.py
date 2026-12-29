"""The book as a Word file, compared with what the PDF is made of, and with the PDF.

Every person, place, and event in these texts is invented.
"""

import copy
import io
import re
import shutil
import subprocess
import zipfile
from pathlib import Path
from typing import Any

import pytest
from pypdf import PdfReader

from clcbook.exports.looks import LOOKS, PAGE_SIZES, typeset_dir
from clcbook.exports.typesetting import (
    Block,
    Book,
    Run,
    Typeset,
    TypesettingError,
    notes_in,
    put_into_words,
    result,
    start,
)
from clcbook.exports.word_file import layout_of, write
from clcbook.word.package import Element, Package
from clcbook.word.reader import read
from clcbook.writing.document import plain_text, textblocks
from tests.pdfs import page_texts, squash
from tests.unit.test_typesetting import (
    book,
    chapter,
    h,
    note,
    numbered,
    p,
    parts_and_pages,
    text,
)
from tests.unit.test_typesetting import with_citations as citations_of_a_pdf


def with_citations(whole: bool = True, **changes: Any) -> Book:
    """The same, but without a quote inside a list, which no stored text can have."""
    pieces = [
        chapter(
            1,
            "One",
            p("a", note()),
            numbered([p("b", {"t": "needed"}, note())]),
            {"t": "quote", "blocks": [p("c", note())]},
            p({"t": "needed"}, "d", note()),
        ),
        chapter(2, "Two", p("e", note(), "f", note())),
    ]
    # The formatter's words go into these, so nothing may be shared.
    return copy.deepcopy(citations_of_a_pdf(whole, **({"pieces": pieces} | changes)))


def xml(data: bytes, name: str = "document") -> Element:
    return Package(io.BytesIO(data)).xml(f"word/{name}.xml")


def paragraphs(data: bytes) -> list[tuple[str, str]]:
    """The style and the words of each."""
    found = []
    for paragraph in xml(data).iter("w:p"):
        style = next(paragraph.iter("w:pStyle")).get("w:val", "")
        found.append((style, "".join(each.text or "" for each in paragraph.iter("w:t"))))
    return found


def styled(data: bytes, style: str) -> list[str]:
    return [words for its, words in paragraphs(data) if its == style]


def looks_of(run: Element) -> set[str]:
    kinds = {"w:b": "b", "w:i": "i", "w:smallCaps": "sc"}
    found = {kinds[each.tag] for each in run.iter() if each.tag in kinds}
    return found | {each.get("w:val", "")[:3] for each in run.iter("w:vertAlign")}


def footnotes(data: bytes) -> list[list[tuple[str, set[str]]]]:
    """Each as its words and how they look, without its number."""
    found = []
    for footnote in xml(data, "footnotes").iter("w:footnote"):
        if footnote.get("w:type"):
            continue  # the lines that Word draws above them
        runs = [
            ("".join(each.text or "" for each in run.iter("w:t")), looks_of(run))
            for run in footnote.iter("w:r")
        ]
        found.append([(words, looks) for words, looks in runs[2:] if words])
    return found


def as_formatted(runs: list[Run]) -> list[tuple[str, set[str]]]:
    return [
        (run["s"], {name for name in ("b", "i", "sc", "sup", "sub") if run.get(name)})
        for run in runs
        if run["t"] == "text" and run["s"]
    ]


def made(folder: Path, of: Book) -> bytes:
    folder.mkdir(exist_ok=True)
    done = result(folder, start(folder, of, "word").wait(timeout=100))
    assert done == Typeset(pages=0, notices=[])
    return (folder / "book.docx").read_bytes()


# --- what is in it


def test_the_whole_book_has_all_that_is_around_the_text(tmp_path: Path) -> None:
    whole = with_citations(pieces=[*with_citations()["pieces"], *parts_and_pages()[4:]])
    whole["citations"]["chapters"] += [[], [], []]
    data = made(tmp_path, whole)
    assert paragraphs(data)[:4] == [
        ("Title", "The Lamp on Quarry Road"),
        ("Subtitle", "A history of Cedar Hollow Fellowship"),
        ("Author", "Edith Hall"),
        ("TOCHeading", "Contents"),
    ]
    assert styled(data, "TOC1") == [
        "Chapter 1. One",
        "Chapter 2. Two",
        "Part 2. The Later Years",
        "Chapter 3. A Door",
        "Afterword",
        "Bibliography",
    ]
    assert styled(data, "PartTitle") == ["Part 2. The Later Years"]
    assert styled(data, "Heading1") == ["One", "Two", "A Door", "Afterword", "Bibliography"]
    back = read(io.BytesIO(data))
    assert [piece.number for piece in back.pieces if piece.number] == [1, 2, 3]
    entries = [words[:11] for words in styled(data, "Bibliography")]
    assert entries == ["Alder, Ann.", "Birch, Ann.", "Marsh, Ann."]


def test_only_the_title_page_has_no_number() -> None:
    data = write(book(chapter(1, "One", p("a")), chapter(2, "Two", p("b")), title_page=True))
    sections = list(xml(data).iter("w:sectPr"))
    assert [len(list(each.iter("w:footerReference"))) for each in sections] == [0, 1, 1]


def test_a_title_page_with_nothing_on_it() -> None:
    data = write(book(title="", subtitle=" ", author="", title_page=True, contents=True))
    assert [style for style, _ in paragraphs(data)][:2] == ["Title", "TOCHeading"]


def test_some_chapters_have_nothing_around_them_and_keep_their_numbers(tmp_path: Path) -> None:
    some = with_citations(whole=False)
    some["pieces"][0]["number"], some["pieces"][1]["number"] = 4, 7
    data = made(tmp_path, some)
    assert {style for style, _ in paragraphs(data)} == {
        *("Heading1", "BodyText", "ListParagraph", "Quote")
    }
    assert [piece.number for piece in read(io.BytesIO(data)).pieces] == [4, 7]
    assert len(footnotes(data)) == 6


def test_the_bibliography_alone(tmp_path: Path) -> None:
    data = made(tmp_path / "alone", with_citations(bibliography_only=True))
    assert {style for style, _ in paragraphs(data)} == {"Heading1", "Bibliography"}
    assert len(styled(data, "Bibliography")) == 3
    whole = made(tmp_path / "whole", with_citations())
    assert styled(data, "Bibliography") == styled(whole, "Bibliography")


def test_no_bibliography_where_there_are_no_entries(tmp_path: Path) -> None:
    assert "Bibliography" not in [words for _, words in paragraphs(write(book()))]
    with pytest.raises(TypesettingError) as failed:
        made(tmp_path, book(bibliography_only=True))
    assert failed.value.code == "no_bibliography"


def test_all_that_a_text_can_hold() -> None:
    blocks: list[Block] = [
        p("plain ", text("bold", b=True), text("both", b=True, i=True), {"t": "br"}, "after"),
        h(1, "A section"),
        h(2, "A topic"),
        {"t": "quote", "blocks": [p("quoted")]},
        numbered([p("one"), numbered([p("inner")])], [p("two")]),
        {"t": "list", "ordered": False, "items": [[p("point")]]},
        {"t": "break"},
        p("Here", {"t": "needed"}, " and on", note("typed ", text("words", i=True))),
    ]
    data = write(book(chapter(1, "One", *blocks)))
    assert paragraphs(data) == [
        ("Heading1", "One"),
        ("BodyText", "plain boldbothafter"),
        ("Heading2", "A section"),
        ("Heading3", "A topic"),
        ("Quote", "quoted"),
        ("ListParagraph", "one"),
        ("ListParagraph", "inner"),
        ("ListParagraph", "two"),
        ("ListParagraph", "point"),
        ("SceneBreak", "* * *"),
        ("BodyText", "Here [source needed] and on"),
    ]
    assert footnotes(data) == [[("typed ", set()), ("words", {"i"})]]


@pytest.mark.parametrize("sign", "\n\r\x0b\x0c\x85\u2028\u2029")
def test_a_sign_that_ends_a_line_in_the_pdf_keeps_the_words_apart(sign: str) -> None:
    of = book(chapter(1, "One", p(f"a{sign}b", note(f"c{sign}d"))))
    assert styled(write(of), "BodyText") == ["a b"]
    assert footnotes(write(of)) == [[("c d", set())]]


def test_a_line_that_the_pdf_leaves_out_is_not_here_either() -> None:
    """Such as the ones that come along when something is pasted."""
    blank: list[Block] = [p(" "), p("\u00a0"), p({"t": "br"}), h(1, "\u00a0"), h(2, " ")]
    lists = numbered([p("one"), p(" ")], [p(" ")])
    of = book(chapter(1, "One", *blank, lists, p({"t": "needed"}, "b")), contents=True)
    assert paragraphs(write(of)) == [
        ("TOCHeading", "Contents"),
        ("TOC1", "Chapter 1. One"),
        ("BodyText", ""),  # carries the end of the page
        ("Heading1", "One"),
        ("ListParagraph", "one"),
        ("ListParagraph", ""),  # keeps its number
        ("BodyText", "[source needed]b"),
    ]


# --- as in the PDF


@pytest.mark.parametrize("edition", ["17", "18"])
def test_every_footnote_says_what_the_pdf_says(tmp_path: Path, edition: str) -> None:
    of = with_citations()
    of["citations"]["edition"] = edition
    data = made(tmp_path / "word", copy.deepcopy(of))
    (tmp_path / "pdf").mkdir()
    process = start(tmp_path / "pdf", copy.deepcopy(of), "draft")
    result(tmp_path / "pdf", process.wait(timeout=100))
    printed = squash("".join(page_texts(PdfReader(tmp_path / "pdf" / "book.pdf"))))
    put_into_words(of)
    expected = [
        as_formatted(n["runs"]) for piece in of["pieces"] for n in notes_in(piece["blocks"])
    ]
    assert footnotes(data) == expected and len(expected) == 6
    assert any("i" in looks for runs in expected for _, looks in runs)
    for runs in footnotes(data):
        words = "".join(words for words, _ in runs)
        assert words and squash(words) in printed
    entries = styled(data, "Bibliography")
    assert len(entries) == 3 and all(squash(entry) in printed for entry in entries)


def test_small_capitals_and_what_stands_high_or_low() -> None:
    runs: list[Any] = [
        {**text("small"), "sc": True},
        {**text("high", i=True), "sup": True},
        {**text("low"), "sub": True},
    ]
    data = write(book(chapter(1, "One", p("a", note(*runs)))))
    assert footnotes(data) == [[("small", {"sc"}), ("high", {"i", "sup"}), ("low", {"sub"})]]


def test_what_is_read_back_has_the_same_words(tmp_path: Path) -> None:
    pieces = [*parts_and_pages()[:1], *parts_and_pages()[2:4]]
    back = read(io.BytesIO(made(tmp_path, book(*pieces))))
    assert [piece.title for piece in back.pieces] == ["Preface", "A Room", "A House"]
    for piece, given in zip(back.pieces, pieces, strict=True):
        found = [
            plain_text(block.get("content", []), " ")
            for outer in piece.text["content"]
            for block in textblocks(outer)
        ]
        said = [
            "".join(run["s"] for run in block["runs"] if run["t"] == "text").strip()
            for block in given["blocks"]
            if block["t"] in ("p", "h")
        ]
        assert [words.strip() for words in found] == said


# --- the page and its letters


def margins() -> dict[str, dict[str, float]]:
    """Those of the pictures of the printed page."""
    source = (typeset_dir() / "book" / "pages.typ").read_text(encoding="utf-8")
    return {
        size: {name: float(value) for name, value in re.findall(r"(\w+): ([\d.]+)", its)}
        for size, its in re.findall(r'"([\dx.]+)": \((inside[^)]*)\)', source)
    }


@pytest.mark.parametrize("size", PAGE_SIZES)
@pytest.mark.parametrize("look", LOOKS)
def test_the_page_is_that_of_the_printed_book(look: str, size: str) -> None:
    layout, its = layout_of(look, size), margins()[size]
    assert [layout.width / 72, layout.height / 72] == [float(side) for side in PAGE_SIZES[size]]
    given = [layout.inner, layout.outer, layout.top, layout.bottom]
    wanted = [its[name] * 72 for name in ("inside", "outside", "top", "bottom")]
    assert given == pytest.approx(wanted) and layout.mirrored
    source = (typeset_dir() / "book" / "looks.typ").read_text(encoding="utf-8")
    bodies = re.findall(r"page: \(body: ([\d.]+)pt", source)
    body = float(bodies[list(LOOKS).index(look)])
    assert layout.size == pytest.approx(body * its["type"])


def test_the_fonts_are_ones_that_word_has() -> None:
    fonts = {look: layout_of(look, "6x9").font for look in LOOKS}
    assert fonts == {"open": "Georgia", "old_style": "Garamond", "modern": "Cambria"}
    data = write(book(chapter(1, "One", p("a")), look="old_style", page_size="7x10"))
    (font,) = xml(data, "styles").iter("w:rFonts")
    assert font.get("w:ascii") == "Garamond"
    (size,) = xml(data).iter("w:pgSz")
    assert (size.get("w:w"), size.get("w:h")) == (str(7 * 1440), str(10 * 1440))


# --- the file


def test_the_same_book_gives_the_same_file(tmp_path: Path) -> None:
    one, two = made(tmp_path / "one", with_citations()), made(tmp_path / "two", with_citations())
    assert one == two
    with zipfile.ZipFile(io.BytesIO(one)) as archive:
        inside = b"".join(archive.read(name) for name in archive.namelist())
    assert str(tmp_path).encode() not in inside


@pytest.mark.skipif(shutil.which("soffice") is None, reason="LibreOffice is not here")
def test_libreoffice_opens_it(tmp_path: Path) -> None:
    pieces = [*with_citations()["pieces"], *parts_and_pages()]
    whole = with_citations(pieces=pieces)
    whole["citations"]["chapters"] += [[] for _ in parts_and_pages()]
    made(tmp_path, whole)
    subprocess.run(
        [
            *("soffice", f"-env:UserInstallation=file://{tmp_path}/office", "--headless"),
            *("--convert-to", "pdf", "--outdir", tmp_path / "out", tmp_path / "book.docx"),
        ],
        check=True,
        capture_output=True,
        timeout=100,
    )
    pages = page_texts(PdfReader(tmp_path / "out" / "book.pdf"))
    printed = squash("".join(pages))
    assert squash("The Lamp on Quarry Road") in squash(pages[0])
    for words in ("Contents", "Chapter 1. One", "Part 2. The Later Years", "OPENS4", "Alder, Ann."):
        assert squash(words) in printed, words
