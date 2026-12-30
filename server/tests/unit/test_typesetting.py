"""Typesetting. Every check reads the finished PDF or picture, never Typst's own records.

Every person, place, and event in these texts is invented.
"""

import json
import logging
import os
import re
import signal
import struct
import subprocess
import sys
import time
import unicodedata
from bisect import bisect
from collections.abc import Callable
from itertools import pairwise
from pathlib import Path
from typing import Any, Literal, cast

import pytest
import typst
from pypdf import PageObject, PdfReader

from clcbook.exports.book import to_blocks
from clcbook.exports.characters import missing
from clcbook.exports.index import Place, with_marks
from clcbook.exports.looks import LOOKS, PAGE_SIZES, typeset_dir
from clcbook.exports.typesetting import (
    Block,
    Book,
    IndexEntry,
    IndexPlace,
    IndexSub,
    Json,
    Note,
    Piece,
    Run,
    Typeset,
    TypesettingError,
    end_group,
    main,
    result,
    start,
)
from clcbook.sources import formatter
from clcbook.sources.formatter import format_book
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


def note(*runs: Run | str) -> Note:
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
        "bibliography": [],
        "bibliography_only": False,
        "index": [],
        "index_only": False,
        "first_page": 1,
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


def test_a_chapter_with_nothing_to_print_is_its_title(tmp_path: Path) -> None:
    """Such as one that has only a photo, as long as photos are passed over."""
    assert "Alone" in body(draft(tmp_path, book(chapter(1, "Alone"), chapter(2, "Next", p("a")))))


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


def test_a_needed_source_stands_apart_from_the_word_before_as_in_word(tmp_path: Path) -> None:
    needed: Run = {"t": "needed"}
    pdf = draft(
        tmp_path,
        book(
            chapter(
                1,
                "T",
                p(needed, " at first"),
                p("winter.", needed, " Then"),
                p("spring ", needed),
                p("a", {"t": "br"}, needed),
                p(text("bold", b=True), note("N"), needed),
            )
        ),
    )
    read = pdf.pages[0].extract_text()
    assert "winter. [source needed] Then" in read
    assert "spring [source needed]" in read
    assert read.count("[source needed]") == 5
    assert re.search(r"bold\s?1 ?\[source needed\]", read)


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


# --- citations, put into words by the real formatter


def cited(source_id: int, prefix: str = "", suffix: str = "", page: str = "") -> Json:
    return {
        "type": "source",
        "source_id": source_id,
        "locator": {"type": "page", "value": page} if page else None,
        "prefix": prefix,
        "suffix": suffix,
    }


def typed(words: str, *marks: str) -> Json:
    node: Json = {"type": "text", "text": words}
    if marks:
        node["marks"] = [{"type": mark} for mark in marks]
    return {"type": "words", "content": [node]}


def attrs(*parts: Json) -> Json:
    return {"id": "a" * 12, "unsure": False, "parts": list(parts)}


def a_source(source_id: int, title: str, family: str, *, always: bool = False) -> Json:
    fields = {
        "title": title,
        "author": [{"given": "Ann", "family": family}],
        "publisher": "Example Press",
        "issued": {"date-parts": [[1980 + source_id]]},
    }
    return {"id": source_id, "kind": "book", "fields": fields, "always_listed": always}


SOURCES = [
    a_source(1, "Willow Water", "Marsh"),
    a_source(2, "Old Barns", "Alder"),
    a_source(3, "Unread Letters", "Birch", always=True),
    a_source(4, "Nobody Cites This", "Crane"),
]
# In a list and a quote too, and with a needed source between them.
FIRST = [
    attrs(typed("See "), cited(1, "esp. ", ", with a map", "45-47"), typed(" for it")),
    attrs(typed("Only "), typed("words", "italic")),
    attrs(cited(1, page="3")),
    attrs(cited(2), cited(1)),
]
SECOND = [attrs(cited(1)), attrs(cited(9, page="7"))]


def with_citations(whole: bool = True, **changes: Any) -> Book:
    pieces = [
        chapter(
            1,
            "One",
            p("a", note()),
            numbered([p("b", {"t": "needed"}, note()), {"t": "quote", "blocks": [p("c", note())]}]),
            p({"t": "needed"}, "d", note()),
        ),
        chapter(2, "Two", p("e", note(), "f", note())),
    ]
    citations = {
        "edition": "18",
        "sources": SOURCES,
        "chapters": [FIRST, SECOND],
        "bibliography": whole,
    }
    more = {"title_page": whole, "contents": whole, "citations": citations}
    return book(*pieces, **(more | changes))


def plain(runs: list[Json]) -> str:
    return "".join(run["text"] for run in runs)


@every_look
def test_notes_and_the_bibliography_print_as_the_formatter_gives_them(
    tmp_path: Path, look: str
) -> None:
    made = format_book("18", SOURCES, [FIRST, SECOND])
    notes = [plain(each["runs"]) for each in [*made.chapters[0], *made.chapters[1]]]
    entries = [plain(each["runs"]) for each in made.bibliography]
    # What the formatter is trusted with, as a person would check it.
    assert notes[0].startswith("See esp. Ann Marsh, Willow Water (Example Press, 1981), 45–47")  # noqa: RUF001
    assert notes[1:] == [
        "Only words",
        "Marsh, Willow Water, 3.",
        "Ann Alder, Old Barns (Example Press, 1982); Marsh, Willow Water.",
        "Ann Marsh, Willow Water (Example Press, 1981).",
        "[source missing], 7.",
    ]
    assert [entry[:6] for entry in entries] == ["Alder,", "Birch,", "Marsh,"]

    pdf = draft(tmp_path, with_citations(look=look))
    read = squash(body(pdf))
    places = [read.index(squash(f"{n}. {note}")) for n, note in enumerate(notes[:4], 1)]
    places += [read.rindex(squash(f"{n}. {note}")) for n, note in enumerate(notes[4:], 1)]
    places += [read.index(squash(entry)) for entry in entries]
    assert places == sorted(places)
    assert "Nobody" not in read
    assert boxes(pdf) == 0
    if look != "open":
        for words in ("Willow Water", "Old Barns", "Unread Letters", "words"):
            found = [c for page in pdf.pages for c in chunks(page) if words in c.text]
            assert found and all("Italic" in c.font for c in found), words


def test_no_bibliography_with_some_chapters_or_without_entries(tmp_path: Path) -> None:
    some = draft(tmp_path / "some", with_citations(whole=False))
    assert "Unread" not in body(some) and "Bibliography" not in body(some)
    assert body(some).count("Ann Marsh") == 2  # in full, once in each chapter
    citations = {"edition": "18", "sources": SOURCES[3:], "chapters": [[]], "bibliography": True}
    none = book(chapter(1, "One", p("x")), citations=citations, title_page=True, contents=True)
    pdf = draft(tmp_path / "none", none)
    assert len(pdf.pages) == 3
    assert "Bibliography" not in "".join(page_texts(pdf))


def an_entry(number: int) -> list[Run]:
    return [text(f"ENTRY{number}. "), text("A Long Title " * 9, i=True), text(". Example Press.")]


@every_look
def test_the_bibliography_comes_last_and_the_contents_name_its_page(
    tmp_path: Path, look: str
) -> None:
    entries = [an_entry(number) for number in range(25)]
    around = {"look": look, "title_page": True, "contents": True, "bibliography": entries}
    pdf = draft(tmp_path / "whole", book(*parts_and_pages(), **around))
    first = page_of(pdf, "ENTRY0.")
    assert first == page_of(pdf, "OPENS4") + 1
    contents = re.sub(r"[ .\n]+", " ", pdf.pages[1].extract_text())
    assert contents.endswith(f"Bibliography {first} 2")
    assert [entry.title for entry in pdf.outline if not isinstance(entry, list)][-1] == (
        "Bibliography"
    )
    placed = chunks(pdf.pages[first - 1])
    numbers = [c for c in placed if c.x < LEFT - 2]
    assert [int(c.text) for c in numbers] == list(range(1, len(numbers) + 1))
    # Each entry begins at the edge, and its other lines half an inch further in.
    starts: dict[int, float] = {}
    for c in placed:
        if c.x > LEFT - 2 and 66 < c.y < max(n.y for n in numbers) + 1:
            starts[round(c.y)] = min(c.x, starts.get(round(c.y), 999))
    openings = [round(c.y) for c in placed if c.text.startswith("ENTRY")]
    assert openings
    for y, x in starts.items():
        assert x == pytest.approx(LEFT if y in openings else LEFT + 36, abs=1.5)
    gaps = [a - b for a, b in pairwise(sorted(starts, reverse=True))]
    assert all(gap == pytest.approx(23.05, abs=1) for gap in gaps)

    alone = draft(tmp_path / "alone", book(*parts_and_pages(), **around, bibliography_only=True))
    assert len(alone.pages) == len(pdf.pages) - first + 1 > 1
    assert page_texts(alone) == page_texts(pdf)[first - 1 :]  # with the number at the foot
    marked = [entry for entry in alone.outline if not isinstance(entry, list)]
    assert [entry.title for entry in marked] == ["Bibliography"]


def test_the_bibliography_alone_with_nothing_in_it(tmp_path: Path) -> None:
    for made in (
        with_citations(bibliography_only=True, citations=None),
        with_citations(
            bibliography_only=True,
            citations={"edition": "18", "sources": [], "chapters": [[], []], "bibliography": True},
        ),
    ):
        if made["citations"] is None:
            del made["citations"]
        for piece in made["pieces"]:
            piece["blocks"] = []
        with pytest.raises(TypesettingError) as failed:
            run(tmp_path, made)
        assert failed.value.code == "no_bibliography"


# --- the index


def at(mark: int, end: int | None = None, note: int | None = None) -> IndexPlace:
    return {"mark": mark, "end": end, "note": note}


def in_index(name: str, *places: IndexPlace, **more: Any) -> IndexEntry:
    entry = {"name": name, "letter": name[0], "places": list(places), "subs": [], "points_to": []}
    return cast(IndexEntry, entry | more)


def sub(words: str, *places: IndexPlace) -> IndexSub:
    return {"words": words, "places": list(places)}


def m(s: str, *marks: tuple[int, int, bool]) -> Run:
    """Words with marks in them."""
    return {"t": "text", "s": s, "b": False, "i": False, "marks": list(marks)}


def read_index(pdf: PdfReader) -> list[str]:
    """The lines of the index, down each column, without what stands above and below them."""
    first = next(n for n, page in enumerate(pdf.pages) if is_title(page, "Index"))
    found: list[str] = []
    for page in pdf.pages[first:]:
        columns: tuple[dict[float, str], dict[float, str]] = ({}, {})
        for c in chunks(page):
            if 66 < c.y < 720 and c.text.strip() not in ("Index", "❦"):
                rows = columns[c.x > 306]
                key = round(c.y)
                rows[key] = rows.get(key, "") + c.text
        found += [" ".join(rows[y].split()) for rows in columns for y in sorted(rows, reverse=True)]
    return found


def is_title(page: PageObject, title: str) -> bool:
    return any(c.text.strip() == title and c.size > 14 for c in chunks(page))


@every_look
def test_the_index_has_the_pages_where_the_words_are(tmp_path: Path, look: str) -> None:
    """Some of the words are the first of a page."""
    words = [f"Name{n:03}" for n in range(900)]
    said = [f"{'word ' * (n * n % 7 % 4)}{word} and " for n, word in enumerate(words)]
    blocks = [
        p(*(m(said[n], (said[n].index("Name"), n, False)) for n in range(number, number + 10)))
        for number in range(0, 900, 10)
    ]
    entries = [in_index(word, at(n)) for n, word in enumerate(words)]
    made = book(chapter(1, "One", *blocks), look=look, title_page=True, contents=True)
    pdf = draft(tmp_path, {**made, "index": entries})
    text_pages = page_texts(pdf)
    pages = {word: next(n for n, t in enumerate(text_pages, 1) if word in t) for word in words}
    assert read_index(pdf) == [f"{word}, {pages[word]}" for word in words]
    firsts = [lines(page, LEFT - 2)[1].split()[0] for page in pdf.pages]
    assert sum(first in words for first in firsts) > 1
    assert boxes(pdf) == 0


def pages_of_tags(
    folder: Path, look: str, words: list[str], *, slanted: bool = False
) -> list[tuple[int, int, int]]:
    """Of each of these words, tagged one after another with a few between them: the page where it
    begins, the page where it ends, and the page that is printed."""
    line: list[Json] = []
    spans = []
    length = 0
    for number, word in enumerate(words):
        between = f"{'so it was ' * (number % 3)}{'o' * (number * number % 7 + 1)} "
        marks: list[Json] = [{"type": "italic"}] if slanted else []
        marks.append({"type": "tag", "attrs": {"id": f"{number:012}"}})
        line += [{"type": "text", "text": between}, {"type": "text", "text": word, "marks": marks}]
        line.append({"type": "text", "text": " "})
        begin = length + len(squash(between))
        length = begin + len(word)
        spans.append((begin, length - 1))
    places = [Place(0, f"{number:012}", number, None, None) for number in range(len(words))]
    # Each paragraph has 60 of them, of three nodes each.
    content = [
        {"type": "paragraph", "content": line[n : n + 180]} for n in range(0, len(line), 180)
    ]
    given = {"type": "doc", "content": content}
    entries = [in_index(f"N{number}", at(number)) for number in range(len(words))]
    made = book(chapter(1, "", *to_blocks(with_marks(given, places))), look=look, index=entries)
    pdf = draft(folder, made)
    printed = [int(line.split(", ")[1]) for line in read_index(pdf)]
    whole, firsts = "", []  # without the hyphens at the ends of lines
    for page in pdf.pages:
        said = "".join(c.text for c in chunks(page) if c.x > LEFT - 2 and 66 < c.y < 720)
        firsts.append(len(whole))
        whole += squash(said).replace("-", "")
    first = whole.index(squash("".join(node["text"] for node in line))[:40])
    return [
        (bisect(firsts, first + begin), bisect(firsts, first + end), page)
        for (begin, end), page in zip(spans, printed, strict=True)
    ]


@every_look
def test_a_tagged_word_has_the_page_where_it_begins(tmp_path: Path, look: str) -> None:
    """Also if it is divided over the end of a page."""
    words = ["understanding", "Tavernkeeper", "Westwatershed", "Yellowstone", "Voluntarily"]
    found = pages_of_tags(tmp_path, look, [words[n % 5] for n in range(2000)])
    assert any(begin < end for begin, end, _ in found)
    assert [printed for _, _, printed in found] == [begin for begin, _, _ in found]


@every_look
def test_a_slanted_word_that_begins_a_page_has_that_page(tmp_path: Path, look: str) -> None:
    found = pages_of_tags(tmp_path, look, ["Tom"] * 1500, slanted=True)
    assert [printed for _, _, printed in found] == [begin for begin, _, _ in found]


def with_words_that_are_divided(**changes: Any) -> Book:
    """Some of their marks are a page late when they are first set."""
    words = ["understanding", "Tavernkeeper", "Westwatershed", "Yellowstone", "Voluntarily"]
    said = ["o" * (n * n % 7 + 1) + " " + words[n % 5] + " " for n in range(1500)]
    blocks = [
        p(*(m(said[n], (said[n].index(" ") + 1, n, False)) for n in range(at, at + 50)))
        for at in range(0, 1500, 50)
    ]
    entries = [in_index(f"N{n}", at(n)) for n in range(1500)]
    return book(chapter(1, "One", *blocks), **({"index": entries} | changes))


def test_each_layout_of_a_book_with_tags_has_a_process_of_its_own(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """None of them is kept while the next is made. The memory of each goes with its process."""
    ran: list[int] = []
    ask = subprocess.run

    def seen(*given: Any, **more: Any) -> Any:
        ran.append(1)
        return ask(*given, **more)

    monkeypatch.setattr("clcbook.exports.typesetting.subprocess.run", seen)
    set_here = 0

    def compiler(*_: Any) -> None:
        nonlocal set_here
        set_here += 1
        raise AssertionError

    made = with_words_that_are_divided()
    (tmp_path / "book.json").write_text(json.dumps(made))
    monkeypatch.setattr("clcbook.exports.typesetting._compiler", compiler)
    assert main(tmp_path, "draft") == 0
    assert len(ran) > 1 and set_here == 0
    assert result(tmp_path, 0).notices == []
    assert {file.name for file in tmp_path.iterdir()} == {"book.json", "book.pdf", "done.json"}
    whole = PdfReader(tmp_path / "book.pdf")
    alone = draft(tmp_path / "alone", with_words_that_are_divided(index_only=True))
    assert read_index(alone) == read_index(whole)


def test_marks_that_stay_late_are_a_notice(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("clcbook.exports.typesetting.MOST_TIMES_SET_AGAIN", 0)
    for only in (False, True):
        made = with_words_that_are_divided(index_only=only)
        (tmp_path / "book.json").write_text(json.dumps(made))
        assert result(tmp_path, main(tmp_path, "draft")).notices == ["check_index"]


@pytest.mark.parametrize("dies_first", [False, True])
def test_no_layout_is_left_when_the_process_is_ended(tmp_path: Path, dies_first: bool) -> None:
    process = start(tmp_path, with_words_that_are_divided(), "draft")
    children = Path(f"/proc/{process.pid}/task/{process.pid}/children")
    try:
        wait_for(lambda: bool(children.read_text()))
        pid = int(children.read_text().split()[0])
        if dies_first:
            process.kill()
            process.wait()
            assert is_running(pid)
    finally:
        end_group(process)
    wait_for(lambda: not is_running(pid))
    assert not (tmp_path / "done.json").exists()


def test_a_layout_that_dies_is_a_failure_that_quotes_nothing(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    made = with_words_that_are_divided()
    made["pieces"][0]["title"] = cast(str, 5)
    with pytest.raises(TypesettingError) as failed:
        run(tmp_path, made)
    assert failed.value.code == "typesetting_failed"
    assert re.search(r"at \S*text\.typ:\d+", caplog.text) and "Tavern" not in caplog.text
    # As when memory runs out.
    process = start(tmp_path, with_words_that_are_divided(), "draft")
    children = Path(f"/proc/{process.pid}/task/{process.pid}/children")
    wait_for(lambda: bool(children.read_text()))
    os.kill(int(children.read_text().split()[0]), signal.SIGKILL)
    with pytest.raises(TypesettingError) as failed:
        result(tmp_path, process.wait(timeout=60))
    assert failed.value.code == "typesetting_failed"
    assert "a layout ended with code -9" in caplog.text


def test_a_short_word_before_a_dash_has_the_page_where_it_begins(tmp_path: Path) -> None:
    """A line can end after the dash, and so a page can."""
    for look in LOOKS:
        found = pages_of_tags(tmp_path / look, look, ["T—V", "W—Y", "Y—T"] * 700)
        assert [printed for _, _, printed in found] == [begin for begin, _, _ in found]


def test_many_tags_in_one_paragraph_cost_no_more_than_in_many(tmp_path: Path) -> None:
    def seconds(in_each: int) -> float:
        said = "We came to the hall at Waterford then. "
        blocks = [
            p(m(said * in_each, *((n * len(said), at + n, False) for n in range(in_each))))
            for at in range(0, 1200, in_each)
        ]
        entries = [in_index(f"N{n}", at(n)) for n in range(1200)]
        made = book(chapter(1, "One", *blocks), index=entries)
        began = time.monotonic()
        run(tmp_path / str(in_each), made)
        return time.monotonic() - began

    assert seconds(1200) < 3 * seconds(20) + 2


SPREAD = "The lamp on the landing. " * 60


def test_ranges_notes_and_pages_that_come_twice(tmp_path: Path) -> None:
    long = "They sang on the way home. " * 90  # this note runs over to the next page
    pieces = chapter(
        1,
        "One",
        p(m("Ann TWICE", (0, 1, False), (0, 2, False), (4, 3, False))),
        p(m("BEGINS " + SPREAD, (0, 4, False))),
        p(m("INSIDE " + SPREAD, (0, 5, False)), {**note("in it"), "mark": 6}),
        p(m(SPREAD + "ENDS", (len(SPREAD) + 4, 7, True))),
        p(m("SHORT", (0, 8, False))),
        p(m("too.", (4, 9, True)), note("no tag"), {**note(m("Tom " + long)), "mark": 10}, " z"),
    )
    entries = [
        in_index("Avery", at(4, 7), at(5), at(6, note=1), at(1), at(2)),
        in_index("Berg", at(8, 9), subs=[sub("youth", at(10, note=3), at(3))]),
        in_index("Crane", at(5), at(4, 5), at(5, 7)),
        in_index("Dunn", at(10, note=3)),
    ]
    pdf = draft(tmp_path, book(pieces, index=entries))
    first, last = page_of(pdf, "BEGINS"), page_of(pdf, "ENDS")
    assert last == first + 2
    inside, short, noted = page_of(pdf, "INSIDE"), page_of(pdf, "SHORT"), page_of(pdf, "3. Tom")
    assert "They sang" in pdf.pages[noted].extract_text()
    assert read_index(pdf) == [
        f"Avery, {first}–{last}, {inside}n1",  # noqa: RUF001
        f"Berg, {short}",
        f"youth, {page_of(pdf, 'TWICE')}, {noted}n3",
        f"Crane, {first}–{last}",  # noqa: RUF001
        f"Dunn, {noted}n3",
    ]


@every_look
def test_pointers_and_what_stands_under_an_entry(tmp_path: Path, look: str) -> None:
    entries = [
        in_index("Avery, Thomas", subs=[sub("early ministry", at(1)), sub("youth", at(1))]),
        in_index("Hall", at(1), subs=[sub("roof", at(1))], points_to=["Mill", "Barn, The"]),
        in_index("Tom", points_to=["Avery, Thomas"]),
    ]
    pdf = draft(
        tmp_path, book(chapter(1, "One", p(m("x", (0, 1, False)))), look=look, index=entries)
    )
    assert read_index(pdf) == [
        "Avery, Thomas",
        "early ministry, 1",
        "youth, 1",
        "Hall, 1",
        "roof, 1",
        "see also Mill; Barn, The",
        "Tom, see Avery, Thomas",
    ]
    placed = [c for c in chunks(pdf.pages[1]) if 66 < c.y < 720]
    see = [c for c in placed if c.text.strip().startswith("see")]
    assert len(see) == 2
    if look != "open":
        assert all("Italic" in c.font for c in see)
    assert next(c.x for c in placed if "youth" in c.text) > LEFT + 8
    assert boxes(pdf) == 0


@every_look
def test_the_index_comes_last_in_two_columns(tmp_path: Path, look: str) -> None:
    """A long entry goes on further in, and the index is listed and made alone as it is there."""
    entries = [
        in_index(
            f"{letter}ery{n}, A Rather Long Name That Goes On",
            *(at(mark) for mark in range(12)),
            subs=[sub(f"topic {k}", at(k)) for k in range(3)],
        )
        for letter in "ABC"
        for n in range(12)
    ]
    pieces = parts_and_pages()
    pieces[2]["blocks"] = [p(m(SENTENCE * 5, (0, n, False))) for n in range(12)]
    around = {
        **{"look": look, "title_page": True, "contents": True, "index": entries},
        "bibliography": [an_entry(number) for number in range(3)],
    }
    pdf = draft(tmp_path / "whole", book(*pieces, **around))
    first = page_of(pdf, "ENTRY0.") + 1
    assert is_title(pdf.pages[first - 1], "Index") and len(pdf.pages) > first
    contents = re.sub(r"[ .\n]+", " ", pdf.pages[1].extract_text())
    assert contents.endswith(f"Bibliography {first - 1} Index {first} 2")
    titles = [entry.title for entry in pdf.outline if not isinstance(entry, list)]
    assert titles[-2:] == ["Bibliography", "Index"]
    in_both = 0
    for page in pdf.pages[first - 1 :]:
        rows: dict[tuple[bool, int], tuple[float, str]] = {}
        for c in chunks(page):
            if 66 < c.y < 720 and c.size < 14 and c.text.strip() != "❦":
                key = (c.x > 306, round(c.y))
                rows[key] = min(rows.get(key, (999.0, "")), (c.x, c.text))
        in_both += {column for column, _ in rows} == {False, True}
        for (column, _), (x, words) in rows.items():
            edge = x - (LEFT if not column else LEFT + 198 + 10.8)
            if "ery" in words:
                assert edge == pytest.approx(0, abs=1)
            else:
                assert edge > 9  # and so no line has a number either
    assert in_both >= len(pdf.pages) - first > 0
    for only in ("bibliography", "index"):
        alone = draft(tmp_path / only, book(*pieces, **around, **{f"{only}_only": True}))
        its = page_texts(pdf)[first - 1 :] if only == "index" else [page_texts(pdf)[first - 2]]
        assert page_texts(alone) == its
        marked = [entry.title for entry in alone.outline if not isinstance(entry, list)]
        assert marked == [only.capitalize()]


def test_the_index_alone_with_nothing_in_it(tmp_path: Path) -> None:
    with pytest.raises(TypesettingError) as failed:
        run(tmp_path, book(chapter(1, "One", p("x")), index_only=True))
    assert failed.value.code == "no_index"


@every_look
def test_marks_move_no_line(tmp_path: Path, look: str) -> None:
    """Typst sets the letters beside a mark apart from each other, without what a font has for
    that pair. So wherever a tag begins or ends, no line may be another for it."""
    long = (
        "Thomas Avery (Tom) walked Yvonne's father to West Water. Vera “Tilly” Wren—and her aunt"
        "—saw Tamar's barn in 1897–1899, before the flood. The Yates family went on to York. "  # noqa: RUF001
    ) * 4
    starts = [found.start() for found in re.finditer(r"\b\w", long)]
    ends = [found.end() for found in re.finditer(r"\w\b", long)]

    def made(*, with_marks: bool) -> tuple[list[float], list[list[str]]]:
        blocks = []
        for n in range(200):
            # Most are one line, and where what follows the note stands tells how long it is. Its
            # mark can stand behind its first letter.
            said = long[n : n + 50] if n % 5 else long[n:]
            runs = [text(said), note("Tilly's own words"), text("END")]
            if with_marks:
                begin = next(at - n for at in starts[n % 50 :] if at >= n)
                end = next(at - n for at in ends[(n + 9) % 50 :] if at > n)
                here = [(begin, n, False)] if begin < len(said) else []
                here += [(end, 5000 + n, True)] if end < len(said) else []
                noted = cast(Run, {**note("Tilly's own words"), "mark": 1000 + n})
                runs = [m(said, *here), noted, m("END", (0, 2000 + n, False))]
            blocks.append(p(*runs))
            title = [m("Vera", (0, 3000 + n, False), (4, 4000 + n, True))]
            blocks.append({"t": "h", "level": 1, "runs": title if with_marks else [text("Vera")]})
        pdf = draft(tmp_path / f"{with_marks}", book(chapter(1, "One", *blocks), look=look))
        ends_at = [
            c.x for page in pdf.pages for c in chunks(page) if c.text.strip() in ("END", "E")
        ]
        return ends_at, [[squash(line) for line in lines(page, LEFT - 2)] for page in pdf.pages]

    (ends_at, its_lines), (others, other_lines) = (made(with_marks=on) for on in (True, False))
    assert its_lines == other_lines
    assert len(ends_at) == len(others) == 200
    assert ends_at == pytest.approx(others, abs=0.2)


def test_marks_in_words_that_are_divided_or_kept_together(tmp_path: Path) -> None:
    address = "https://example.org/" + "long-words/" * 8
    pieces = chapter(
        1,
        "One",
        p(m("tab\t1897–1899,\r\nX and " + "y" * 50, (5, 1, False), (17, 2, False), (30, 3, False))),  # noqa: RUF001
        p(m("", (0, 4, False)), note("n")),
        p(m(address, (3, 5, False), (len(address), 6, True))),
        p({"t": "needed"}, m("", (0, 7, False))),
    )
    entries = [in_index(f"N{n}", at(n)) for n in range(1, 8)]
    pdf = draft(tmp_path, book(pieces, index=entries))
    assert read_index(pdf) == [f"N{n}, 1" for n in range(1, 8)]
    printed = squash(body(pdf))
    assert "tab1897–1899,Xand" + "y" * 50 in printed and squash(address) in printed  # noqa: RUF001


def test_marks_of_a_piece_in_which_no_line_prints(tmp_path: Path) -> None:
    empty: Piece = {**chapter(1, "One", p()), "marks": [1]}
    pdf = draft(tmp_path, book(empty, title_page=True, index=[in_index("Avery", at(1))]))
    assert read_index(pdf) == ["Avery, 2"]


def test_2000_tags_in_a_long_book_take_seconds(tmp_path: Path) -> None:
    pieces = [
        chapter(
            n + 1,
            f"Chapter {n}",
            *(p(m(SENTENCE * 8, (9 + k, n * 100 + k, False))) for k in range(100)),
            *[p(SENTENCE * 8, note(SENTENCE))] * 40,
        )
        for n in range(20)
    ]
    entries = [
        in_index(f"Name {n}", at(n), subs=[sub(f"topic {k}", at(k * 250 + n)) for k in range(1, 8)])
        for n in range(250)
    ]
    began = time.monotonic()
    run(tmp_path, book(*pieces, contents=True, index=entries, index_only=True))
    assert time.monotonic() - began < 60


@every_look
def test_small_capitals_and_what_stands_high_or_low(tmp_path: Path, look: str) -> None:
    """The look's own small letters are used, so they show in how wide the words are."""

    def end_of(**style: bool) -> float:
        styled = cast(Run, {**text("some words and 12"), **style})
        made = book(chapter(1, "T", p("x", note(styled, text("END", b=True)))), look=look)
        pdf = draft(tmp_path / "-".join(["f", *style]), made)
        assert "somewordsand12END" in squash(body(pdf))
        assert boxes(pdf) == 0
        return next(c.x for c in chunks(pdf.pages[0]) if c.text == "END")

    plain_end = end_of()
    assert end_of(sc=True) > plain_end + 2
    assert end_of(sup=True) < plain_end - 10
    assert end_of(sub=True) < plain_end - 10


@pytest.fixture
def fake_node(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Stands in for node. Each test writes what it does."""
    folder = tmp_path / "bin"
    folder.mkdir()
    monkeypatch.setenv("PATH", f"{folder}{os.pathsep}{os.environ['PATH']}")
    path = folder / "node"
    path.touch(mode=0o755)
    return path


def wait_for(ready: Callable[[], bool]) -> None:
    deadline = time.monotonic() + 20
    while not ready():
        assert time.monotonic() < deadline
        time.sleep(0.05)


def is_running(pid: int) -> bool:
    try:
        # After the name, which stands in brackets. One that is dead may wait to be collected.
        return Path(f"/proc/{pid}/stat").read_text().rpartition(")")[2].split()[0] != "Z"
    except FileNotFoundError, ProcessLookupError:  # the second if it ends while this reads
        return False


def test_a_formatter_that_fails(
    tmp_path: Path, fake_node: Path, caplog: pytest.LogCaptureFixture
) -> None:
    for script in ("echo Marsh >&2; exit 1", "echo '[\"Marsh\"]'"):
        fake_node.write_text(f"#!/bin/sh\ncat >/dev/null\n{script}\n")
        with pytest.raises(TypesettingError) as failed:
            run(tmp_path / "work", with_citations())
        assert failed.value.code == "citations_failed"
    fake_node.unlink()
    os.environ["PATH"] = str(fake_node.parent)  # which the fixture puts back
    with pytest.raises(TypesettingError) as failed:
        run(tmp_path / "work", with_citations())
    assert failed.value.code == "citations_failed"
    assert "Node could not be started" in caplog.text
    assert not re.search("Marsh|Willow|One", caplog.text)
    # A book that cites nothing does not need it.
    assert run(tmp_path / "work", book(chapter(1, "T", p("x", note("y"))))).pages == 1


@pytest.mark.parametrize("kind", ["draft", "word", "pages"])
def test_a_formatter_that_takes_too_long(
    tmp_path: Path, fake_node: Path, monkeypatch: pytest.MonkeyPatch, kind: Any
) -> None:
    fake_node.write_text("#!/bin/sh\nexec sleep 60\n")
    monkeypatch.setattr(formatter, "TIME_LIMIT_SECONDS", 0.5)
    monkeypatch.setattr("clcbook.exports.typesetting.PICTURES_FORMATTER_SECONDS", 0.5)
    (tmp_path / "book.json").write_text(json.dumps(with_citations()))
    began = time.monotonic()
    code = main(tmp_path, kind)
    assert time.monotonic() - began < 5
    with pytest.raises(TypesettingError) as failed:
        result(tmp_path, code)
    assert failed.value.code == "citations_failed"


@pytest.mark.parametrize("dies_first", [False, True])
def test_no_formatter_is_left_when_the_process_is_ended(
    tmp_path: Path, fake_node: Path, dies_first: bool
) -> None:
    said = tmp_path / "pid"
    fake_node.write_text(f"#!/bin/sh\necho $$ >{said}\nexec sleep 60\n")
    (tmp_path / "work").mkdir()
    process = start(tmp_path / "work", with_citations(), "draft")
    try:
        wait_for(lambda: said.exists() and said.read_text().endswith("\n"))
        pid = int(said.read_text())
        assert is_running(pid)
        if dies_first:  # as when memory runs out
            process.kill()
            process.wait()
            assert is_running(pid)
    finally:
        end_group(process)
    wait_for(lambda: not is_running(pid))
    assert process.returncode == -9


def test_the_process_loads_nothing_of_the_database() -> None:
    code = "import sys, clcbook.exports.typesetting; print('sqlalchemy' in sys.modules)"
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
    assert done.stdout == "False\n"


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
    assert lines[0].y == pytest.approx(605.35, abs=0.2)
    assert lines[0].y - lines[1].y == pytest.approx(23.05, abs=0.2)
    title = next(c for c in placed if c.text == "A Room")
    assert title.size == 17
    assert title.y == pytest.approx(652.04, abs=0.2)
    section = next(c for c in placed if c.text == "Winter")
    after = next(c for c in lines if c.y < section.y)
    assert section.y - after.y == pytest.approx(21.85, abs=0.2)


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
def test_the_bookmark_of_a_heading_has_its_words_and_not_those_of_its_notes(
    tmp_path: Path, look: str
) -> None:
    def titled(level: int, *runs: Run | str) -> Block:
        return {**p(*runs), "t": "h", "level": level}  # type: ignore[return-value]

    pdf = draft(
        tmp_path,
        book(
            chapter(
                1,
                "T",
                titled(1, "The first", note("Private NOTEWORDS"), " gathering"),
                p("x"),
                titled(2, "In spring", note("More NOTEWORDS")),
                p("y"),
            ),
            look=look,
        ),
    )

    def titles(entries: Any) -> list[str]:
        return [
            title
            for entry in entries
            for title in (titles(entry) if isinstance(entry, list) else [str(entry.title)])
        ]

    assert titles(pdf.outline) == ["1. T", "The first gathering", "In spring"]
    read = pdf.pages[0].extract_text()
    assert "1. Private NOTEWORDS" in read and "2. More NOTEWORDS" in read
    assert read.count("NOTEWORDS") == 2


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
    assert set(seen["env"]) <= {"PYTHONPATH", "PYTHONDONTWRITEBYTECODE", "PYTHONUTF8", "PATH"}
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
