"""Typesetting. Every check reads the finished PDF or picture, never Typst's own records.

Every person, place, and event in these texts is invented.
"""

import json
import logging
import re
import struct
import time
import unicodedata
from pathlib import Path
from typing import Any, Literal, cast

import pytest
import typst
from pypdf import PageObject, PdfReader

from clcbook.exports.characters import missing
from clcbook.exports.looks import LOOKS, PAGE_SIZES, typeset_dir
from clcbook.exports.typesetting import (
    Block,
    Book,
    Piece,
    Run,
    Typeset,
    TypesettingError,
    result,
    start,
)
from tests.pdfs import boxes, chunks, font_of, fonts, lines, page_of, page_texts, squash

every_look = pytest.mark.parametrize("look", LOOKS)

LEFT = 108.0  # where the text of the draft begins
FAMILIES = {
    "open": ("Literata",),
    "old_style": ("EBGaramond",),
    "modern": ("SourceSerif4", "SourceSans3"),
}
# What a look prints at a scene break.
ORNAMENTS = {"open": "*  *  *", "old_style": "❦", "modern": "◆"}

SENTENCE = "The lamp on the landing was lit before anyone had climbed the stair. "


def text(s: str, b: bool = False, i: bool = False) -> Run:
    return {"t": "text", "s": s, "b": b, "i": i}


def p(*runs: Run | str) -> Block:
    return {"t": "p", "runs": [text(run) if isinstance(run, str) else run for run in runs]}


def h(level: Literal[1, 2], title: str) -> Block:
    return {"t": "h", "level": level, "runs": [text(title)]}


def note(*runs: Run | str) -> Run:
    return {"t": "note", "runs": [text(run) if isinstance(run, str) else run for run in runs]}


def numbered(*items: list[Block]) -> Block:
    return {"t": "list", "ordered": True, "items": list(items)}


def chapter(number: int | None, title: str, *blocks: Block) -> Piece:
    return {"kind": "chapter", "number": number, "title": title, "blocks": list(blocks)}


def book(*pieces: Piece, **changes: Any) -> Book:
    made = {
        "look": "open",
        "page_size": "6x9",
        "date": "December 29, 2026",
        "title": "The Lamp on Quarry Road",
        "subtitle": "A history of Cedar Hollow Fellowship",
        "author": "Edith Hall",
        "title_page": False,
        "contents": False,
        "pieces": list(pieces),
    }
    return cast(Book, made | changes)


def run(folder: Path, made: Book, kind: Literal["draft", "pages"] = "draft") -> Typeset:
    folder.mkdir(exist_ok=True)
    return result(folder, start(folder, made, kind).wait(timeout=100))


def draft(folder: Path, made: Book) -> PdfReader:
    done = run(folder, made)
    pdf = PdfReader(folder / "book.pdf")
    assert done == Typeset(pages=len(pdf.pages), notices=[])
    return pdf


def body(pdf: PdfReader) -> str:
    """Everything between the margins, without the numbers of the lines."""
    return "\n".join(
        c.text for page in pdf.pages for c in chunks(page) if c.x > LEFT - 2 and 66 < c.y < 720
    )


# --- the words come back as typed

SIGNS = [
    "#", "$", "*", "_", "@", "<", ">", "\\", "//", "/*", "`", "~", "=", "[", "]", "{", "}",
    "'", '"', "--", "---", "...", "- ", "+ ", "1. ", "https://",
]  # fmt: skip
SIGNED = " ".join(f"a{sign}b" for sign in SIGNS)
CODE = '#read("/etc/passwd") #import "x.typ" $x^2$ *bold* _it_ @ref <label> \\u{41} // gone'


@every_look
@pytest.mark.parametrize("typed", [SIGNED, CODE], ids=["signs", "code"])
def test_typsts_own_signs_print_as_typed_everywhere(tmp_path: Path, look: str, typed: str) -> None:
    pdf = draft(
        tmp_path,
        book(
            chapter(
                1,
                "TITLE" + typed,
                h(1, "SECTION" + typed),
                h(2, "TOPIC" + typed),
                p("PARAGRAPH" + typed, note("NOTE" + typed)),
                {"t": "quote", "blocks": [p("QUOTE" + typed)]},
                numbered([p("ITEM" + typed)]),
            ),
            look=look,
            title="BOOK" + typed,
            subtitle="SUBTITLE" + typed,
            author="AUTHOR" + typed,
            title_page=True,
            contents=True,
        ),
    )
    read = squash(body(pdf))
    for place in ["BOOK", "SUBTITLE", "AUTHOR", "SECTION", "TOPIC", "PARAGRAPH", "NOTE"]:
        assert squash(place + typed) in read, place
    for place in ["QUOTE", "ITEM"]:
        assert squash(place + typed) in read, place
    assert read.count(squash("TITLE" + typed)) == 3  # the subtitle, the contents, the chapter
    assert boxes(pdf) == 0


def test_spaces_tabs_and_new_lines_in_a_text_keep_the_words_apart(tmp_path: Path) -> None:
    pdf = draft(tmp_path, book(chapter(1, "One\ntwo", p("tab\there new\nline sep\u2028arated"))))
    assert "One two" in body(pdf)
    assert "tab here new" in body(pdf)
    assert not re.search("newline|separated", body(pdf))


@every_look
def test_every_character_the_look_has_prints_in_every_style(tmp_path: Path, look: str) -> None:
    codes = map(chr, range(0x21, 0x3001))
    every = [char for char in codes if char.isprintable() or unicodedata.category(char)[0] == "Z"]
    lacking = set(missing(look, every))
    there = [char for char in every if char not in lacking]
    assert len(there) > 800
    # A letter before each, so that an accent has one to stand on.
    joined = " ".join("o" + char for char in there)
    pdf = draft(
        tmp_path,
        book(
            chapter(
                1,
                "T",
                p(text(joined)),
                p(text(joined, i=True)),
                p(text(joined, b=True)),
                p(text(joined, b=True, i=True)),
                h(1, joined),
                h(2, joined),
            ),
            look=look,
        ),
    )
    assert boxes(pdf) == 0


def test_a_missing_character_prints_a_box(tmp_path: Path) -> None:
    """Shows that the counting of boxes, on which the test above rests, does count."""
    assert boxes(draft(tmp_path, book(chapter(1, "T", p("a 漢 b 😀"))))) == 2


# --- the parts of a text


@every_look
def test_bold_italic_and_both(tmp_path: Path, look: str) -> None:
    pdf = draft(
        tmp_path,
        book(
            chapter(
                1,
                "T",
                p("plain ", text("heavy", b=True), " ", text("slanted", i=True)),
                p(text("twofold", b=True, i=True)),
            ),
            look=look,
        ),
    )
    found = {word: font_of(pdf, word) for word in ["plain", "heavy", "slanted", "twofold"]}
    assert len(set(found.values())) == 4
    if look == "open":  # one variable font for all weights, whose name does not tell them
        return
    assert {word for word, font in found.items() if "Bold" in font} == {"heavy", "twofold"}
    assert {word for word, font in found.items() if "Italic" in font} == {"slanted", "twofold"}


@every_look
def test_lists_six_deep_keep_their_numbers(tmp_path: Path, look: str) -> None:
    def nested(depth: int) -> Block:
        first = [p(f"first{depth}")]
        second = [p(f"second{depth}")] + ([nested(depth + 1)] if depth < 6 else [])
        return numbered(first, second, [p(f"third{depth}")])

    pdf = draft(tmp_path, book(chapter(1, "T", nested(1)), look=look))
    read = squash(body(pdf))
    for depth in range(1, 7):
        for number, word in enumerate(["first", "second", "third"], 1):
            assert f"{number}.{word}{depth}" in read
    placed = {c.text.strip(): c.x for page in pdf.pages for c in chunks(page)}
    starts = [placed[f"first{depth}"] for depth in range(1, 7)]
    assert starts == sorted(starts) and len(set(starts)) == 6


def test_bullets_paragraphs_in_an_item_and_an_empty_item(tmp_path: Path) -> None:
    items = [[p("alpha"), p("still alpha")], [p()], [p("gamma")]]
    ordered = draft(tmp_path / "o", book(chapter(1, "T", numbered(*items))))
    assert "1.alphastillalpha2.3.gamma" in squash(body(ordered))
    bullets = draft(
        tmp_path / "b", book(chapter(1, "T", {"t": "list", "ordered": False, "items": items}))
    )
    assert body(bullets).count("•") == 3
    assert boxes(bullets) == 0


@every_look
def test_quotes_stand_in_and_a_scene_break_prints_the_ornament(tmp_path: Path, look: str) -> None:
    pdf = draft(
        tmp_path,
        book(
            chapter(
                1,
                "T",
                p("before"),
                {"t": "quote", "blocks": [p("quoted"), p("again")]},
                {"t": "break"},
                p("after"),
            ),
            look=look,
        ),
    )
    placed = {c.text.strip(): c for c in chunks(pdf.pages[0])}
    assert placed["quoted"].x > placed["before"].x + 15
    read = body(pdf)
    assert len([c for c in chunks(pdf.pages[0]) if c.x < LEFT - 2]) == 4  # none for the ornament
    assert read.index("again") < read.rindex(ORNAMENTS[look]) < read.index("after")


def test_a_line_break_and_a_needed_source(tmp_path: Path) -> None:
    pdf = draft(
        tmp_path,
        book(
            chapter(
                1,
                "T",
                p("one", {"t": "br"}, "two ", {"t": "needed"}, note("see ", {"t": "needed"})),
            )
        ),
    )
    placed = {c.text.strip(): c.y for c in chunks(pdf.pages[0])}
    assert placed["one"] > next(y for word, y in placed.items() if word.startswith("two"))
    assert body(pdf).count("[source needed]") == 2


# --- footnotes


def note_openings(pdf: PdfReader) -> list[int]:
    """The numbers that open the footnotes: small type at the indent of a note's first line."""
    return [
        int(opening.group(1))
        for page in pdf.pages
        for c in chunks(page)
        if c.size == 9.5
        and abs(c.x - LEFT - 9.5) < 1
        and (opening := re.match(r"(\d+)\. ", c.text))
    ]


@every_look
@pytest.mark.parametrize("words", ["words", "in 1897–1898"])  # noqa: RUF001
def test_the_number_of_a_note_is_upright_and_regular(tmp_path: Path, look: str, words: str) -> None:
    styles = [(False, False), (True, False), (False, True), (True, True)]
    runs = [[text(words, b=b, i=i), note("the note")] for b, i in styles]
    blocks: list[Block] = [p(*run) for run in runs]
    blocks += [{"t": "h", "level": 1, "runs": runs[3]}, {"t": "h", "level": 2, "runs": runs[2]}]
    page = draft(tmp_path, book(chapter(None, "", *blocks), look=look)).pages[0]
    numbers = [
        c for c in chunks(page) if c.x > LEFT + 20 and c.y > 100 and c.text.strip() in "123456"
    ]
    assert [c.text.strip() for c in numbers] == list("123456")
    assert len({c.font for c in numbers[:4]}) == 1  # of the text; a heading may have its own font
    for c in numbers:
        assert "Italic" not in c.font and "Bold" not in c.font
    # The words of the note itself.
    assert len({c.font for c in chunks(page) if "the note" in c.text}) == 1


def test_notes_begin_at_1_in_each_piece(tmp_path: Path) -> None:
    pdf = draft(
        tmp_path,
        book(
            chapter(1, "A", p("x", note("a one"), "y", note("a two")), p("z", note("a three"))),
            chapter(2, "B", p("x", note("b one")), numbered([p("y", note("b two"))])),
            {"kind": "page", "number": None, "title": "C", "blocks": [p("x", note("c one"))]},
        ),
    )
    assert note_openings(pdf) == [1, 2, 3, 1, 2, 1]


@every_look
def test_a_note_of_400_words_runs_over_pages_and_is_complete(tmp_path: Path, look: str) -> None:
    words = " ".join(f"word{number}" for number in range(450))
    pdf = draft(
        tmp_path,
        book(chapter(1, "T", p(SENTENCE * 15, note(words)), p(SENTENCE * 20)), look=look),
    )
    found = re.findall(r"word\d+", squash(body(pdf)).replace("word", " word"))
    assert found == words.split()
    assert page_of(pdf, "word449") > page_of(pdf, "word0 ")


# --- the pages around the text


def parts_and_pages() -> list[Piece]:
    return [
        {"kind": "page", "number": None, "title": "Preface", "blocks": [p("OPENS0 ", SENTENCE)]},
        {"kind": "part", "number": 1, "title": "The Early Years", "blocks": []},
        chapter(1, "A Room", p("OPENS1 ", SENTENCE * 60), h(1, "A Section"), p(SENTENCE)),
        chapter(2, "A House", p("OPENS2 ", SENTENCE * 90)),
        {"kind": "part", "number": 2, "title": "The Later Years", "blocks": []},
        chapter(3, "A Door", p("OPENS3 ", SENTENCE)),
        {"kind": "page", "number": None, "title": "Afterword", "blocks": [p("OPENS4 ", SENTENCE)]},
    ]


@every_look
def test_the_contents_name_the_page_where_each_piece_opens(tmp_path: Path, look: str) -> None:
    pdf = draft(tmp_path, book(*parts_and_pages(), look=look, title_page=True, contents=True))
    contents = pdf.pages[page_of(pdf, "Contents") - 1].extract_text()
    listed = re.sub(r"[ .\n]+", " ", contents)
    opens = [page_of(pdf, f"OPENS{number}") for number in range(5)]
    for entry in [
        f"Preface {opens[0]}",
        f"The Early Years {opens[1] - 1}",
        f"1 A Room {opens[1]}",
        f"2 A House {opens[2]}",
        f"The Later Years {opens[3] - 1}",
        f"3 A Door {opens[3]}",
        f"Afterword {opens[4]}",
    ]:
        assert entry in listed, entry
    assert "A Section" not in contents
    # The number at the foot of a page is the one that the contents name.
    for number in opens:
        foot = [c.text for c in chunks(pdf.pages[number - 1]) if c.y < 66]
        assert foot == [str(number)]
    assert opens[2] > opens[1] + 1


@pytest.mark.parametrize("look", ["open", "old_style"])
def test_the_dots_of_the_contents_end_in_one_column(tmp_path: Path, look: str) -> None:
    pdf = draft(tmp_path, book(*parts_and_pages(), look=look, contents=True))
    last_dot: dict[int, float] = {}
    for c in chunks(pdf.pages[0]):
        if c.text.strip() == ".":
            last_dot[round(c.y)] = max(c.x, last_dot.get(round(c.y), 0))
    ends = last_dot.values()
    assert len(ends) == 7
    assert max(ends) - min(ends) < 0.1


@every_look
def test_lines_are_numbered_from_1_and_every_page_has_the_date(tmp_path: Path, look: str) -> None:
    pdf = draft(tmp_path, book(*parts_and_pages(), look=look, title_page=True, contents=True))
    numbered_pages = 0
    for page in pdf.pages:
        placed = chunks(page)
        date = [c for c in placed if c.y > 720]
        assert [c.text for c in date] == ["Draft of December 29, 2026"]
        assert date[0].x > 306
        lines = sorted((c for c in placed if c.x < LEFT - 2), key=lambda c: -c.y)
        assert [int(c.text) for c in lines] == list(range(1, len(lines) + 1))
        has_text = SENTENCE[:20] in " ".join(page.extract_text().split())
        assert bool(lines) == has_text
        numbered_pages += bool(lines)
    assert numbered_pages >= 8


def test_the_draft_has_the_measures_of_the_sample(tmp_path: Path) -> None:
    pdf = draft(
        tmp_path,
        book(chapter(1, "A Room", p(SENTENCE * 15, note(SENTENCE * 5)), h(1, "Winter"), p("x"))),
    )
    page = pdf.pages[0]
    assert (page.mediabox.width, page.mediabox.height) == (612, 792)
    placed = chunks(page)
    lines = sorted((c for c in placed if c.x < LEFT - 2), key=lambda c: -c.y)
    # As in sample-chapter-draft.pdf: the type, the first line, and from line to line.
    assert {c.size for c in placed if c.text.startswith("The lamp")} == {11.5}
    assert lines[0].y == pytest.approx(605.35, abs=0.02)
    assert lines[0].y - lines[1].y == pytest.approx(23.05, abs=0.02)
    title = next(c for c in placed if c.text == "A Room")
    assert title.size == 17
    assert title.y == pytest.approx(652.04, abs=0.02)
    section = next(c for c in placed if c.text == "Winter")
    after = next(c for c in lines if c.y < section.y)
    assert section.y - after.y == pytest.approx(21.85, abs=0.02)


@every_look
def test_no_heading_or_single_line_is_left_at_the_edge_of_a_page(tmp_path: Path, look: str) -> None:
    line = "one two three four five six seven"
    breaks: list[Run] = [text(line), {"t": "br"}]
    pieces = [
        chapter(
            count,
            "T",
            p(*(breaks * count), "the end of it"),
            h(1, "SECTION"),
            h(2, "TOPIC"),
            p(*(breaks * 3), f"LAST{count}"),
        )
        for count in range(14, 28)
    ]
    pdf = draft(tmp_path, book(*pieces, look=look))
    turned = 0
    for page in pdf.pages:
        read = lines(page, LEFT - 2)[1:-1]  # without the date and the page's number
        assert read[-1] not in ("SECTION", "TOPIC")
        assert read[1:2] != ["SECTION"]  # the last line of a paragraph, alone at the top
        turned += read[0] in ("SECTION", line)
    assert turned > 5


def test_only_what_is_asked_for_is_printed(tmp_path: Path) -> None:
    piece = chapter(7, "A Room", p("words"))
    bare = draft(tmp_path / "bare", book(piece))
    assert len(bare.pages) == 1
    assert "Quarry" not in bare.pages[0].extract_text()
    full = draft(tmp_path / "full", book(piece, title_page=True, contents=True))
    texts = page_texts(full)
    assert len(texts) == 3
    assert "The Lamp on Quarry Road" in texts[0] and "Edith Hall" in texts[0]
    assert "Contents" in texts[1] and "words" in texts[2]


# --- books that are hardly there, and words that hardly fit


@every_look
def test_a_book_with_nothing_in_it(tmp_path: Path, look: str) -> None:
    empty = book(look=look, title="", subtitle="", author="")
    assert len(draft(tmp_path / "none", empty).pages) == 1
    both = book(look=look, title="", subtitle="", author="", title_page=True, contents=True)
    assert "Contents" in draft(tmp_path / "both", both).pages[1].extract_text()
    assert run(tmp_path / "pages", empty, "pages").pages == 1


@every_look
def test_pieces_without_words_or_titles(tmp_path: Path, look: str) -> None:
    pdf = draft(
        tmp_path,
        book(
            chapter(1, "Only a Title"),
            chapter(2, ""),
            chapter(3, "", p()),
            {"kind": "part", "number": 1, "title": "", "blocks": []},
            {"kind": "page", "number": None, "title": "", "blocks": []},
            chapter(4, "Last", p(), h(1, ""), {"t": "break"}),
            look=look,
            contents=True,
        ),
    )
    assert len(pdf.pages) == 7
    assert pdf.pages[0].extract_text().count("Untitled") == 4
    assert "Last" in pdf.pages[6].extract_text()


@every_look
def test_a_long_title_and_a_long_word_stay_inside_the_page(tmp_path: Path, look: str) -> None:
    title = ("The Long and Careful Account of Everything " * 7)[:300].strip()
    word = "abcdefghij" * 30
    address = "https://example.org/" + word
    pdf = draft(
        tmp_path,
        book(
            chapter(1, title, p(title)),
            chapter(
                2,
                word,
                h(1, word),
                h(2, word),
                p("Before " + word + " after", note(word)),
            ),
            chapter(
                3,
                "The Rest",
                p(text(word, b=True)),
                {"t": "quote", "blocks": [p(word)]},
                numbered([p(word), numbered([p(word)])]),
            ),
            chapter(4, "An Address", p("See " + address)),
            look=look,
            title=title,
            subtitle=word,
            author=word,
            title_page=True,
            contents=True,
        ),
    )
    read = squash(body(pdf))
    assert read.count(squash(title)) == 4  # title page, contents, opening, paragraph
    assert read.count(word) == 13
    # A letter is at least 2 points wide, so a line that ran out would show here.
    for page in pdf.pages:
        for c in chunks(page):
            assert c.x + 2.0 * len(c.text.strip()) < 612, c.text


def nested_in_lists(block: Block, depth: int = 6) -> Block:
    for _ in range(depth):
        block = numbered([block])
    return block


@every_look
@pytest.mark.parametrize("word", ["abcdefghij" * 30, "a.b_c@" * 50, "1-2/" * 75, "...." * 75])
def test_what_cannot_fit_is_divided_even_six_lists_deep(
    tmp_path: Path, look: str, word: str
) -> None:
    pieces = [chapter(1, word, nested_in_lists(p(word))), chapter(2, "", p("www.a.org/" + word))]
    pdf = draft(tmp_path, book(*pieces, look=look))
    assert squash(body(pdf)).count(squash(word)) == 3
    assert "\u200b" not in body(pdf)
    for page in pdf.pages:
        for c in chunks(page):
            assert c.x + 2.0 * len(c.text.strip()) < 612, c.text


ADDRESS = (
    "https://www.examplearchive.org/collections/quarry-road/letters?box=12&folder=7&page_id=20931"
)


@every_look
@pytest.mark.parametrize("address", [ADDRESS, ADDRESS.removeprefix("https://")])
def test_an_address_is_divided_only_after_its_signs_and_holds_nothing_hidden(
    tmp_path: Path, look: str, address: str
) -> None:
    # Words of different lengths before it, so that lines end at many places in it.
    pieces = [
        chapter(None, "", p("ab " * n + address, note("cd " * n + address))) for n in range(24)
    ]
    pdf = draft(tmp_path, book(*pieces, look=look))
    divided = 0
    for page in pdf.pages:
        whole = "".join(lines(page, LEFT - 2))
        assert "\u200b" not in whole and "\u2060" not in whole
        assert whole.count(address) == 2
        for line in lines(page, LEFT - 2):
            # What stands on this line of the address, if the rest is on the next.
            for end in range(4, len(address)):
                if line.endswith((" " + address[:end], ". " + address[:end])):
                    divided += 1
                    assert not address[end - 1].isalnum(), line
    assert divided > 24


def book_pages(folder: Path, made: Book) -> PdfReader:
    """The book pages as a PDF, which the server itself makes into pictures only."""
    width, height = PAGE_SIZES[made["page_size"]]
    templates = typeset_dir() / "book"
    typst.compile(
        templates / "pages.typ",
        output=folder / "pages.pdf",
        root=templates,
        font_paths=[typeset_dir() / "fonts"],
        ignore_system_fonts=True,
        sys_inputs={"book": json.dumps(made), "width": str(width), "height": str(height)},
    )
    return PdfReader(folder / "pages.pdf")


def outside(page: PageObject, margin: float) -> list[str]:
    """The chunks that reach into the margins, where a W is at least 0.8 of its size wide."""
    return [
        c.text
        for c in chunks(page)
        if "W" in c.text
        and (
            c.x < margin - 1
            or c.x + 0.8 * c.size * c.text.count("W") > float(page.mediabox.width) - margin + 1
        )
    ]


TITLES = ["W" * 26, "W" * 30, "The " + "W" * 30 + " of 1900", "“" + "W.W" * 10 + "”"]


@every_look
@pytest.mark.parametrize("size", PAGE_SIZES)
@pytest.mark.parametrize("kind", ["chapter", "part"])
def test_a_wide_word_in_a_title_stays_between_the_margins_of_the_book(
    tmp_path: Path, look: str, size: str, kind: Literal["chapter", "part"]
) -> None:
    for title in TITLES:
        piece: Piece = {"kind": kind, "number": 1, "title": title, "blocks": []}
        page = book_pages(tmp_path, book(piece, look=look, page_size=size)).pages[0]
        assert outside(page, 0.575 * 72) == []
        assert squash(title) in squash(page.extract_text())


@every_look
def test_a_wide_word_in_a_title_stays_between_the_margins_of_the_draft(
    tmp_path: Path, look: str
) -> None:
    for title in TITLES:
        part: Piece = {"kind": "part", "number": 1, "title": title, "blocks": []}
        made = book(chapter(1, title), part, look=look, title=title, title_page=True)
        pdf = draft(tmp_path, made)
        assert len(pdf.pages) == 3
        for page in pdf.pages:
            assert outside(page, LEFT) == []
            assert squash(title) in squash(page.extract_text())


@every_look
@pytest.mark.parametrize("size", PAGE_SIZES)
def test_real_words_in_a_title_are_whole(tmp_path: Path, look: str, size: str) -> None:
    words = ["Congregationalism,", "Internationalization,", "Counterrevolutionaries"]
    title = " ".join(words)
    page = book_pages(tmp_path, book(chapter(1, title), look=look, page_size=size)).pages[0]
    assert all(any(word in line for line in lines(page, 0)) for word in words)
    for page in draft(tmp_path, book(chapter(1, title), look=look, title_page=True)).pages[1:]:
        assert all(any(word in line for line in lines(page, 0)) for word in words)


@every_look
def test_long_words_are_divided_with_a_hyphen(tmp_path: Path, look: str) -> None:
    word = "antidisestablishmentarianism"
    pieces = [chapter(None, "", p("ab " * n + word)) for n in range(24)]
    ends = []
    for page in draft(tmp_path, book(*pieces, look=look)).pages:
        read = lines(page, LEFT - 2)[1:-1]
        assert "\u200b" not in "".join(read)
        ends += [line for line in read[:-1] if "anti" in line]
    assert ends and all(line[-1] in "-\u2010\u00ad" for line in ends), ends


@every_look
@pytest.mark.parametrize("years", ["1897–1898", "1897-1898", "(1897–98),", "2026-12-29"])  # noqa: RUF001
def test_a_range_of_numbers_stays_on_one_line(tmp_path: Path, look: str, years: str) -> None:
    pieces = [
        chapter(None, "", p("x" * n + " " + "in the years " * 5 + years, note("n"), " and later"))
        for n in range(1, 30)
    ]
    pdf = draft(tmp_path, book(*pieces, look=look))
    begun = 0
    for page in pdf.pages:
        read = lines(page, LEFT - 2)
        assert [line for line in read if years + "1" in line], read  # with the note's number
        assert not re.search("[\u200b\u2060]", "".join(read))
        begun += any(years in line and "years " not in line for line in read)
    assert begun  # some would have been divided


@every_look
@pytest.mark.parametrize("size", PAGE_SIZES)
def test_running_heads_of_any_length_are_one_line(tmp_path: Path, look: str, size: str) -> None:
    title = "The Long and Careful Account of Everything " * 7
    made = book(chapter(1, title, p(SENTENCE * 80)), look=look, page_size=size, title=title)
    assert run(tmp_path, made, "pages").pages == 2


# --- the file


@every_look
def test_only_the_fonts_of_the_look_are_in_the_file(tmp_path: Path, look: str) -> None:
    rich = chapter(
        1,
        "T",
        h(1, "Section"),
        h(2, "Topic"),
        p("a", text("b", b=True), text("c", i=True), text("d", b=True, i=True), note("e")),
        {"t": "break"},
        {"t": "list", "ordered": False, "items": [[p("f")]]},
        p("Hebrew שלום and an emoji 😀"),
    )
    names = fonts(draft(tmp_path, book(rich, look=look, title_page=True, contents=True)))
    assert names and all(name.startswith(FAMILIES[look]) for name in names), names


def test_the_same_book_gives_the_same_file(tmp_path: Path) -> None:
    made = book(*parts_and_pages(), title_page=True, contents=True)
    draft(tmp_path / "a", made)
    time.sleep(1.1)  # so that a clock read anywhere would show
    draft(tmp_path / "b", made)
    first, second = ((tmp_path / name / "book.pdf").read_bytes() for name in "ab")
    assert first == second


def test_the_file_knows_its_title_author_date_and_chapters(tmp_path: Path) -> None:
    pdf = draft(tmp_path, book(*parts_and_pages(), contents=True))
    assert pdf.metadata is not None
    assert pdf.metadata.title == "The Lamp on Quarry Road"
    assert pdf.metadata.author == "Edith Hall"
    assert "20261229" in str(pdf.metadata.creation_date_raw)
    marked = [entry for entry in pdf.outline if not isinstance(entry, list)]
    assert [entry.title for entry in marked][:3] == [
        "Preface",
        "Part 1. The Early Years",
        "1. A Room",
    ]


@every_look
@pytest.mark.parametrize("size", PAGE_SIZES)
def test_pages_are_pictures_of_the_right_size(tmp_path: Path, look: str, size: str) -> None:
    def pictures(name: str, *blocks: Block) -> list[tuple[int, int]]:
        folder = tmp_path / name
        made = book(
            chapter(1, "A Room", *blocks),
            chapter(2, "Never Shown", p("x")),
            look=look,
            page_size=size,
            title_page=True,
            contents=True,
        )
        done = run(folder, made, "pages")
        files = sorted(folder.glob("*.png"))
        assert [file.name for file in files] == [f"{n}.png" for n in range(1, done.pages + 1)]
        for file in files:
            assert file.read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
        return [struct.unpack(">II", file.read_bytes()[16:24]) for file in files]

    width, height = PAGE_SIZES[size]
    right = (round(width * 110), round(height * 110))
    assert pictures("short", p("A few words.")) == [right]
    assert pictures("long", p(SENTENCE * 200)) == [right, right]


def test_200000_words_take_less_than_a_minute(tmp_path: Path) -> None:
    paragraph = p(SENTENCE * 8, note(SENTENCE * 2))
    pieces = [
        chapter(n, f"Chapter Title {n}", *([h(1, "Section"), *[paragraph] * 10] * 5))
        for n in range(1, 32)
    ]
    words = 31 * 50 * 10 * len(SENTENCE.split())
    assert words >= 200_000
    began = time.monotonic()
    done = run(tmp_path, book(*pieces, title_page=True, contents=True))
    assert time.monotonic() - began < 60
    assert done.pages > 500


# --- the process


def test_the_process_is_told_nothing_of_the_database(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATABASE_URL", "mysql://secret")
    seen: dict[str, Any] = {}

    class Fake:
        def __init__(self, command: list[str], **options: Any) -> None:
            seen.update(options, command=command)

    monkeypatch.setattr("subprocess.Popen", Fake)
    start(tmp_path, book(), "draft")
    assert set(seen["env"]) <= {"PYTHONPATH", "PYTHONDONTWRITEBYTECODE", "PYTHONUTF8"}
    assert not any("secret" in str(value) for value in seen.values())


def test_it_works_from_any_folder_and_leaves_nothing_else(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "typst.py").write_text("raise SystemExit(9)")
    monkeypatch.chdir(elsewhere)
    Path("work").mkdir()
    assert run(Path("work"), book(chapter(1, "T", p("x")))).pages == 1
    assert {file.name for file in Path("work").iterdir()} == {"book.json", "book.pdf", "done.json"}


@pytest.mark.parametrize("written", ["", '{"pages": 3, "warn'])
def test_a_result_that_was_cut_off_is_a_failure(tmp_path: Path, written: str) -> None:
    (tmp_path / "done.json").write_text(written)
    with pytest.raises(TypesettingError):
        result(tmp_path, 0)


@pytest.mark.parametrize("change", [{"look": "none"}, {"date": "someday"}, {"title": 5}])
def test_a_failure_is_an_error_that_quotes_nothing(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, change: dict[str, Any]
) -> None:
    made = book(chapter(1, "PRIVATE", p("PRIVATE")), **change)
    with caplog.at_level(logging.INFO), pytest.raises(TypesettingError) as failed:
        run(tmp_path, made)
    assert failed.value.code == "typesetting_failed"
    assert not (tmp_path / "book.pdf").exists()
    assert caplog.text and "PRIVATE" not in caplog.text


def test_a_process_that_was_killed_is_a_failure(tmp_path: Path) -> None:
    process = start(tmp_path, book(chapter(1, "T", p("x"))), "draft")
    process.kill()
    with pytest.raises(TypesettingError):
        result(tmp_path, process.wait())


def test_a_warning_about_a_font_fails_and_another_is_a_notice(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    def finished(message: str) -> Typeset:
        (tmp_path / "done.json").write_text(json.dumps({"pages": 3, "warnings": [message]}))
        return result(tmp_path, 0)

    with pytest.raises(TypesettingError):
        finished("unknown font family: literata")
    kept = finished("layout did not converge within 5 attempts " + "x" * 500)
    assert kept == Typeset(pages=3, notices=["check_pages"])
    assert "layout did not converge" in caplog.text
    assert "x" * 200 not in caplog.text
