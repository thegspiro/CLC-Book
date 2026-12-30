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
    IndexPlace,
    Run,
    Typeset,
    TypesettingError,
    notes_in,
    put_into_words,
    result,
    start,
)
from clcbook.exports.word_file import layout_of, write
from clcbook.word.model import IndexMark, Spot
from clcbook.word.package import Element, Package
from clcbook.word.reader import read
from clcbook.writing.document import plain_text, textblocks
from tests.pdfs import page_texts, squash
from tests.unit.test_typesetting import (
    FIRST,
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


def test_the_note_about_names_is_on_a_page_of_its_own() -> None:
    data = write(book(title_page=True, contents=True, names_note="Some names were changed."))
    found = [style for style, _ in paragraphs(data)]
    assert found[found.index("BookNote") + 1] == "TOCHeading"
    assert styled(data, "BookNote") == ["Some names were changed."]
    [note] = [
        one
        for one in xml(data).iter("w:p")
        if "BookNote" in [each.get("w:val", "") for each in one.iter("w:pStyle")]
    ]
    assert list(note.iter("w:pageBreakBefore"))
    for changes in ({"title_page": True, "names_note": " "}, {"title_page": True}):
        assert styled(write(book(**changes)), "BookNote") == []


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


def test_a_chapter_with_nothing_to_print_is_its_title() -> None:
    of = book(chapter(1, "Alone"), chapter(2, "Next", p("a")))
    assert paragraphs(write(of)) == [
        ("Heading1", "Alone"),
        ("BodyText", ""),  # carries the end of the page
        ("Heading1", "Next"),
        ("BodyText", "a"),
    ]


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


# --- the index


def place(mark: int, end: int | None = None, note: int | None = None) -> IndexPlace:
    return {"mark": mark, "end": end, "note": note}


def entry(name: str, *places: IndexPlace, **more: Any) -> Any:
    return {
        "name": name,
        "letter": name[0],
        "places": list(places),
        "subs": [],
        "points_to": [],
    } | (more)


def with_mark(words: str, at: int, mark: int, is_end: bool = True) -> Run:
    return {"t": "text", "s": words, "b": False, "i": False, "marks": [(at, mark, is_end)]}


def index_marks(data: bytes) -> list[list[IndexMark]]:
    return [piece.index_marks for piece in read(io.BytesIO(data)).pieces]


def with_index(**changes: Any) -> Book:
    first = p(
        with_mark("Tom came. ", 3, 1),
        {"t": "br"},
        with_mark("a\r\nb\u200bcd", 4, 2),
        {**note("So Tom said"), "spots": [{"mark": 3, "parts": ["So Tom said"], "at": 6}]},
    )
    pieces: list[Any] = [
        chapter(1, "One", p(" "), first, p(with_mark("In all ", 2, 4, False))),
        chapter(2, "Two", p(with_mark("the hall", 8, 6))) | {"marks": [5]},
    ]
    pieces[0]["blocks"].append(p(with_mark("the end.", 7, 7)))
    subs = [{"words": "youth", "places": [place(2), place(4, 7)]}]
    index = [
        entry("Avery, Thomas", place(1), place(3, note=1), place(3, note=1), subs=subs),
        entry("Hall", place(5), points_to=["Avery, Thomas"]),
        entry("Mill", place(6)),
        entry("Tom Jr.", points_to=["Avery, Thomas", "Mill"]),
    ]
    return book(*pieces, **({"index": index} | changes))


def test_what_the_index_prints_becomes_marks_and_an_index_that_word_makes() -> None:
    data = write(with_index())
    first, second = index_marks(data)
    [(_, note_id)] = {(at.at.block, at.at.note) for at in first if at.at.note}
    assert first == [
        IndexMark(Spot(0, 3), "Avery, Thomas"),
        IndexMark(Spot(0, 3), "Hall", see="Avery, Thomas", also=True),
        IndexMark(Spot(0, 3), "Tom Jr.", see="Avery, Thomas; Mill"),
        IndexMark(Spot(0, 17), "Avery, Thomas", "youth"),
        IndexMark(Spot(0, 6, note_id), "Avery, Thomas"),
        IndexMark(Spot(1, 2), "Avery, Thomas", "youth", is_passage=True),
    ]
    assert second == [IndexMark(Spot(-1, 3), "Hall"), IndexMark(Spot(0, 8), "Mill")]
    assert paragraphs(data)[-7:] == [
        ("Heading1", "Index"),
        ("Index1", "Avery, Thomas"),
        ("Index2", "youth"),
        ("Index1", "Hall"),
        ("Index2", "see also Avery, Thomas"),
        ("Index1", "Mill"),
        ("Index1", "Tom Jr., see Avery, Thomas; Mill"),
    ]


def test_a_mark_in_a_note_stands_after_its_words_also_if_it_cites_a_source() -> None:
    """The formatter puts such a note into words, and what was typed is looked for in these."""

    def before(at: int, *parts: Any, typed_as: list[str] | None = None) -> str:
        of = with_citations()
        of["citations"]["chapters"][0][0]["parts"] = list(parts)
        first = next(notes_in(of["pieces"][0]["blocks"]))
        said = [part["content"][0]["text"] for part in parts if part["type"] == "words"]
        first["spots"] = [{"mark": 1, "parts": typed_as or said, "at": at}]
        of["index"] = [entry("Avery", place(1, note=1))]
        put_into_words(of)
        data = write(of)
        [mark] = [mark for marks in index_marks(data) for mark in marks]
        words = "".join(words for words, _ in footnotes(data)[0])
        assert mark.at.note is not None
        return words[: mark.at.offset]

    def typed(words: str) -> Any:
        return {"type": "words", "content": [{"type": "text", "text": words}]}

    [source] = [part for part in FIRST[0]["parts"] if part["type"] == "source"][:1]
    assert before(6, typed("So Tom said")) == "So Tom"
    # Words that were added to others have a space before them.
    assert before(3, typed("Tom."), typed("Tom said")) == "Tom. Tom"
    assert before(7, typed("See Tom in"), source).endswith("See Tom")
    after = before(8, source, typed(", as Tom says"))
    assert "Willow Water" in after and after.endswith(", as Tom")
    # One that has the name of an author, and one whose words are not there any more.
    twice = before(3, source, typed("Ann told it"))
    assert twice.endswith(" Ann") and twice.count("Ann") == 2
    assert before(3, source, typed("Tom"), typed_as=["Joe there"]) == "esp."
    assert before(7, source, typed("Tom"), typed_as=["So, Tom."]).endswith(" Tom")


def test_a_passage_of_which_nothing_prints_has_no_bookmark() -> None:
    def bookmarks(end: int, begin: int) -> int:
        blocks = [p(with_mark("one", 3, end)), p(" "), p(with_mark("two", 0, begin, False))]
        index = [entry("Mill", place(1, 2))]
        data = write(book(chapter(1, "One", *blocks), index=index))
        assert [each.entry for each in index_marks(data)[0]] == ["Mill"]
        return len(list(xml(data).iter("w:bookmarkStart")))

    assert bookmarks(end=2, begin=1) == 0
    assert bookmarks(end=1, begin=2) == 1


def test_the_index_is_the_last_and_in_the_contents() -> None:
    whole = with_index(contents=True, bibliography=[[text("Alder, Ann.")]])
    data = write(whole)
    assert styled(data, "TOC1")[-2:] == ["Bibliography", "Index"]
    assert styled(data, "Heading1")[-2:] == ["Bibliography", "Index"]
    alone = write({**whole, "bibliography_only": True})
    assert {style for style, _ in paragraphs(alone)} == {"Heading1", "Bibliography"}


def test_the_words_are_the_same_with_an_index_as_without() -> None:
    marked, plain = with_index(), without_index(with_index())
    [one, two] = [read(io.BytesIO(write(of))).pieces for of in (marked, plain)]
    ids = re.compile(r"'id': '\w+'")
    assert [ids.sub("", repr(piece.text)) for piece in one] == [
        ids.sub("", repr(piece.text)) for piece in two
    ]
    # A mark in a note divides a run, and changes no word.
    said, its = [
        ["".join(words for words, _ in runs) for runs in footnotes(write(of))]
        for of in (marked, plain)
    ]
    assert said == its


def without_index(of: Any) -> Any:
    """Without its marks too."""
    if isinstance(of, list):
        return [without_index(each) for each in of]
    if not isinstance(of, dict):
        return of
    kept = {
        name: without_index(each) for name, each in of.items() if name not in ("marks", "spots")
    }
    return kept | ({"index": []} if "index" in kept else {})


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


def in_libreoffice(folder: Path) -> list[str]:
    """The pages of the book in this folder, as LibreOffice prints them."""
    subprocess.run(
        [
            *("soffice", f"-env:UserInstallation=file://{folder}/office", "--headless"),
            *("--convert-to", "pdf", "--outdir", folder / "out", folder / "book.docx"),
        ],
        check=True,
        capture_output=True,
        timeout=100,
    )
    return page_texts(PdfReader(folder / "out" / "book.pdf"))


@pytest.mark.skipif(shutil.which("soffice") is None, reason="LibreOffice is not here")
def test_libreoffice_opens_it(tmp_path: Path) -> None:
    pieces = [*with_citations()["pieces"], *parts_and_pages()]
    whole = with_citations(pieces=pieces)
    whole["citations"]["chapters"] += [[] for _ in parts_and_pages()]
    made(tmp_path, whole)
    pages = in_libreoffice(tmp_path)
    printed = squash("".join(pages))
    assert squash("The Lamp on Quarry Road") in squash(pages[0])
    for words in ("Contents", "Chapter 1. One", "Part 2. The Later Years", "OPENS4", "Alder, Ann."):
        assert squash(words) in printed, words


@pytest.mark.skipif(shutil.which("soffice") is None, reason="LibreOffice is not here")
def test_libreoffice_opens_one_with_an_index(tmp_path: Path) -> None:
    made(tmp_path, with_index())
    pages = in_libreoffice(tmp_path)
    assert "XE" not in "".join(pages)
    last = squash(pages[-1])
    assert last.startswith("Index") and squash("Tom Jr., see Avery, Thomas; Mill") in last
