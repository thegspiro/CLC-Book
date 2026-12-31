"""From the outline and the texts to what is typeset, and what is found in them before that."""

import copy
import json
import subprocess
from datetime import UTC, datetime
from itertools import pairwise
from pathlib import Path
from typing import Any

import pytest

from clcbook.exports import book, photos, stand_ins
from clcbook.exports.book import PieceNotFound, checks, chosen, first_words, has_index, to_blocks
from clcbook.exports.printed import printed_strings
from clcbook.exports.typesetting import Block, Only, Run
from clcbook.models import BookLayout, Piece, PieceKind, Place, Source, Subject
from clcbook.sources.fields import DATES, KINDS, NAMES, TEXTS
from clcbook.sources.formatter import CITATIONS_DIR
from clcbook.writing.document import Doc, Node, count_words, textblocks, without_private
from tests.unit.test_document import (
    CASES,
    A,
    B,
    doc,
    footnote,
    h,
    needs,
    node,
    p,
    photo,
    private,
    section_mark,
    source,
    stop,
    suggested,
    tag,
    text,
    titled,
    words,
)
from tests.word_files import ADDED_WORDS

BOLD, ITALIC = {"type": "bold"}, {"type": "italic"}
F = "f" * 12
SOURCE = source()
NEEDED = needs(note="Ask about the newsletter")


def run(s: str, b: bool = False, i: bool = False) -> Run:
    return {"t": "text", "s": s, "b": b, "i": i}


def runs_in(blocks: list[Block]) -> list[list[Run]]:
    """The runs of each paragraph and heading, in the order of the text."""
    found: list[list[Run]] = []
    for block in blocks:
        match block["t"]:
            case "p" | "h":
                found.append(block["runs"])
            case "quote":
                found += runs_in(block["blocks"])
            case "list":
                for item in block["items"]:
                    found += runs_in(item)
    return found


def plain(runs: list[Run]) -> str:
    """The words of the text itself, without those of its notes."""
    lines = {"br": "\n", "note": "", "needed": ""}
    return "".join(r["s"] if r["t"] == "text" else lines[r["t"]] for r in runs)


def one(*blocks: dict[str, Any]) -> list[Block]:
    return to_blocks(doc(*blocks))


# --- the words


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_every_word_of_a_text_is_in_its_runs(case: dict[str, Any]) -> None:
    given = copy.deepcopy(case["text"])
    made = to_blocks(case["text"])
    assert case["text"] == given
    found = runs_in(made)
    expected = [
        "".join(
            n["text"] if n["type"] == "text" else "\n"
            for n in textblock.get("content", [])
            if n["type"] in ("text", "hardBreak")
        )
        for block in given["content"]
        for textblock in textblocks(block)
    ]
    assert [plain(runs) for runs in found] == expected
    for runs in found:
        for a, b in pairwise(runs):  # neighbors with the same style are one
            assert not (a["t"] == b["t"] == "text" and (a["b"], a["i"]) == (b["b"], b["i"]))


def test_each_kind_of_block() -> None:
    made = one(
        h(1, A, "Section"),
        h(2, B, ""),
        p("a ", text("bold", BOLD), text("both", BOLD, ITALIC), {"type": "hardBreak"}, "b"),
        node("blockquote", p("quoted"), p("twice")),
        node("orderedList", node("listItem", p("1"), node("bulletList", node("listItem", p("x"))))),
        {"type": "sceneBreak"},
        p(),
    )
    assert made == [
        {"t": "h", "level": 1, "runs": [run("Section")]},
        {"t": "h", "level": 2, "runs": []},
        {
            "t": "p",
            "runs": [
                run("a "),
                run("bold", b=True),
                run("both", True, True),
                {"t": "br"},
                run("b"),
            ],
        },
        {
            "t": "quote",
            "blocks": [{"t": "p", "runs": [run("quoted")]}, {"t": "p", "runs": [run("twice")]}],
        },
        {
            "t": "list",
            "ordered": True,
            "items": [
                [
                    {"t": "p", "runs": [run("1")]},
                    {"t": "list", "ordered": False, "items": [[{"t": "p", "runs": [run("x")]}]]},
                ]
            ],
        },
        {"t": "break"},
        {"t": "p", "runs": []},
    ]


def test_a_photo_that_prints_nothing_leaves_no_block() -> None:
    caption = [text("The hall")]
    assert one(photo(caption=caption), p("a"), photo(3, "k" * 12)) == [
        {"t": "p", "runs": [run("a")]}
    ]
    assert one(photo(caption=caption)) == []


def test_nothing_private_is_in_it_and_what_it_had_divided_is_one() -> None:
    made = one(
        h(1, A, "Title", status="done", note="SECRET", marks=[section_mark("like", note="SECRET")]),
        p(
            "one ",
            text("two", private("comeBack", note="SECRET")),
            stop("s" * 12, "SECRET"),
            text(" three", private("like", "t" * 12, "SECRET")),
        ),
        p(NEEDED),
    )
    assert made == [
        {"t": "h", "level": 1, "runs": [run("Title")]},
        {"t": "p", "runs": [run("one two three")]},
        {"t": "p", "runs": [{"t": "needed"}]},
    ]


# --- footnotes, in the shape agreed for them


def test_a_footnote_of_words_and_a_needed_source() -> None:
    made = one(
        p(
            "before",
            footnote(words("See ", text("The ", ITALIC), text("Title", ITALIC)), ", twice."),
            " after",
            NEEDED,
        )
    )
    note: Run = {"t": "note", "runs": [run("See "), run("The Title", i=True), run(", twice.")]}
    assert made == [
        {"t": "p", "runs": [run("before"), note, run(" after"), {"t": "needed"}]},
    ]


def test_words_that_were_added_to_a_note_have_a_space_before_them() -> None:
    def said(*parts: str) -> str:
        [[note]] = runs_in(one(p(footnote(*(words(text(each)) for each in parts)))))
        assert note["t"] == "note"
        return plain(note["runs"])

    for first, other, space in ADDED_WORDS:
        assert said(first, other) == f"{first}{space}{other}"
    assert said("Exactly  as typed .Here") == "Exactly  as typed .Here"
    assert said("He said.", '"', 'Come in."') == 'He said. "Come in."'


def test_each_note_stays_at_its_own_place() -> None:
    def noted(name: str) -> dict[str, Any]:
        return p(name, footnote(f"note {name}"))

    first = doc(
        h(1, A, "x"),
        noted("a"),
        node("bulletList", node("listItem", noted("b"), noted("c"))),
        node("blockquote", noted("d")),
    )
    made = [to_blocks(text_) for text_ in (first, doc(p()), doc(noted("e")))]
    found = [(runs[0], runs[1]) for blocks in made for runs in runs_in(blocks) if len(runs) == 2]
    assert found == [(run(name), {"t": "note", "runs": [run(f"note {name}")]}) for name in "abcde"]


def test_taking_out_what_is_private_leaves_footnotes_as_they_are() -> None:
    note, marked = footnote("See ", SOURCE, unsure=True), private("reEdit", note="SECRET")
    given = doc(
        p("a", stop(), note, text("b", marked), NEEDED | {"marks": [marked]}, NEEDED, "c", "d"),
        p(note | {"marks": [BOLD, marked]}),
    )
    needed = {"type": "sourceNeeded", "attrs": {"id": "e" * 12, "note": ""}}
    before = copy.deepcopy(given)
    assert without_private(given) == doc(
        p("a", note, "b", needed, needed, "cd"), p(note | {"marks": [BOLD]})
    )
    assert given == before


def test_a_tag_on_nothing_but_a_stop_prints_nothing() -> None:
    lone = stop() | {"marks": [tag()]}
    assert one(p(lone), p(lone, "words")) == one(p(), p("words"))


def test_a_book_with_tags_is_the_same_as_without() -> None:
    def written(*first: Any, second: Any = (), third: Any = ()) -> Doc:
        cites = footnote(words("See ", text("Av", *second), text("ery", *third)), source(1))
        return doc(
            titled(1, A, text("Th", *first), text("e Mill", *second)),
            p(text("Thomas ", *first), text("Avery", *first, *second), " came.", cites),
            p("word " * 60, footnote(words(text("Avery", *third), text("'s", *second)), note_id=B)),
        )

    plain = without_private(written())
    with_tags = written(tag("1" * 12, 1), second=[tag("2" * 12, 2, "SUB")], third=[tag(F, 3)])
    library = ("18", [given(1)])
    made, expected = (book.Entry(piece(1, text=text_), 1) for text_ in (with_tags, plain))
    assert book.to_book([made], layout(), DAY, library, whole=True) == book.to_book(
        [expected], layout(), DAY, library, whole=True
    )
    assert book.shown_pages(made, layout(), DAY, library) == book.shown_pages(
        expected, layout(), DAY, library
    )
    assert checks([made], layout(), [], whole=True) == checks([expected], layout(), [], whole=True)


def test_no_suggestion_is_in_anything_that_is_made() -> None:
    def mark(number: str, was: str) -> dict[str, Any]:
        return suggested(was, "SECRET", by="SECRET", id_=number * 12)

    def written(suggests: bool) -> Doc:
        def line(number: str, before: str, said: str, after: str) -> list[dict[str, Any]]:
            if not suggests:
                return [text(before + said + after)]
            return [text(before), text(said, mark(number, said)), text(after)]

        cites = footnote(words(*line("1", "See ", "teh", " mill, ")), SOURCE)
        only_words = footnote(words(*line("2", "It ", "si", " so")), unsure=True, note_id=B)
        return doc(
            h(1, A, "Section"),
            p(*line("3", "In ", "teh", " mill"), cites, only_words, NEEDED),
        )

    def made(suggests: bool) -> list[Any]:
        pieces = [piece(3, text=written(suggests))]
        library = ("18", [given(12)])
        entries = chosen(pieces, None)
        return [
            book.to_book(entries, layout(), DAY, library, whole=True),
            book.shown_pages(entries[0], layout(), DAY, library),
            found_in(*pieces, sources=[saved(12)]),
        ]

    with_them = made(suggests=True)
    assert with_them == made(suggests=False)
    assert "SECRET" not in repr(with_them) and "suggestion" not in repr(with_them)


# --- which pieces


def piece(piece_id: int, place: str = "body", kind: str = "chapter", **more: Any) -> Piece:
    text: Doc | None = more.pop("text", None if kind == "part" else doc(p("some words")))
    values: dict[str, Any] = {
        "id": piece_id,
        "place": Place(place),
        "kind": PieceKind(kind),
        "position": piece_id,
        "title": f"T{piece_id}",
        "text": text,
        "words": count_words(text) if text else 0,
        "revision": 1,
        "updated_at": datetime.now(UTC),
    }
    return Piece(**(values | more))


def outline() -> list[Piece]:
    """In no order at all."""
    return [
        piece(9, "trash"),
        piece(8, "aside"),
        piece(7, "loose", "page"),
        piece(6, "back", "page"),
        piece(5, "body", position=9),
        piece(4, "body", position=1, part_id=2),
        piece(3, "body", position=0, part_id=2),
        piece(2, "body", "part", position=1),
        piece(12, "body", "part", position=2),
        piece(1, "body", position=0),
        piece(10, "front", "page"),
        piece(11, "trash", came_from={"joined": 1, "heading": None}),
    ]


def test_the_whole_book_in_order() -> None:
    assert [(e.piece.id, e.number) for e in chosen(outline(), None)] == [
        (10, None), (1, 1), (2, 1), (3, 2), (4, 3), (12, 2), (5, 4), (6, None),
    ]  # fmt: skip


def test_some_pieces_keep_the_order_and_numbers_of_the_book() -> None:
    entries = chosen(outline(), [8, 7, 6, 5, 3, 10])
    assert [(e.piece.id, e.number) for e in entries] == [
        (10, None), (3, 2), (5, 4), (6, None), (7, None), (8, None),
    ]  # fmt: skip


@pytest.mark.parametrize("ids", [[9], [11], [2], [1, 1], [99], [1, 99]])
def test_what_cannot_be_chosen(ids: list[int]) -> None:
    with pytest.raises(PieceNotFound):
        chosen(outline(), ids)


def layout(**more: str) -> BookLayout:
    values = {"look": "open", "page_size": "6x9", "title": "The Book", "subtitle": "", "author": ""}
    return BookLayout(id=1, **(values | more))


def saved(source_id: int, title: str = "A Title", **more: Any) -> Source:
    values = {"id": source_id, "kind": "book", "fields": {"title": title}, "always_listed": False}
    return Source(**(values | {"removed_at": None} | more))


def given(source_id: int, *, always: bool = False) -> dict[str, Any]:
    """A source as the formatter takes it."""
    fields = {"title": "A Title"}
    return {"id": source_id, "kind": "book", "fields": fields, "always_listed": always}


DAY = datetime(2026, 1, 9, tzinfo=UTC).date()
NONE: book.Library = ("18", [])


def test_the_book_that_is_typeset() -> None:
    entries = chosen(outline(), None)
    whole = book.to_book(entries, layout(author="A. Writer"), DAY, NONE, whole=True)
    assert whole["date"] == "January 9, 2026"
    assert (whole["title"], whole["author"]) == ("The Book", "A. Writer")
    assert whole["title_page"] and whole["contents"]
    assert [(e["kind"], e["number"], e["title"]) for e in whole["pieces"][:3]] == [
        ("page", None, "T10"),
        ("chapter", 1, "T1"),
        ("part", 1, "T2"),
    ]
    assert whole["pieces"][2]["blocks"] == []
    some = book.to_book(chosen(outline(), [3]), layout(), DAY, NONE, whole=False)
    assert not some["title_page"] and not some["contents"]
    assert [(e["number"], e["title"]) for e in some["pieces"]] == [(2, "T3")]
    for made in (whole, some):
        assert (made["bibliography"], made["bibliography_only"], made["first_page"]) == (
            [],
            False,
            1,
        )


def note_attrs(name: str, *parts: Any) -> dict[str, Any]:
    attrs: dict[str, Any] = footnote(*parts, note_id=name * 12)["attrs"]
    return attrs


def test_the_formatter_gets_each_piece_with_its_notes_and_every_source() -> None:
    first = doc(
        p("x", footnote("only words", note_id="a" * 12)),
        node("bulletList", node("listItem", p(footnote(source(1), note_id="b" * 12)))),
        p(NEEDED, stop(), footnote(SOURCE, note_id="c" * 12)),
    )
    pieces = [piece(1, kind="part"), piece(2, text=first), piece(3), piece(4, text=first)]
    library = ("17", [given(1), given(5)])
    made = book.to_book(chosen(pieces, [2, 3]), layout(), DAY, library, whole=False)
    notes = [
        note_attrs("a", "only words"),
        note_attrs("b", source(1)),
        note_attrs("c", SOURCE),
    ]
    assert made["citations"] == {
        "edition": "17",
        "sources": library[1],
        "chapters": [notes, []],
        "bibliography": False,
    }
    whole = book.to_book(chosen(pieces, None), layout(), DAY, library, whole=True)
    # A part has none, and what is not in a chapter is not in one either.
    assert [len(each) for each in whole["citations"]["chapters"]] == [0, 3, 0, 3]
    assert whole["citations"]["bibliography"]


def test_the_formatter_is_only_used_where_there_is_something_to_cite() -> None:
    noted = [piece(1, text=doc(p("x", footnote("words"))))]

    def uses(pieces: list[Piece], library: book.Library, *, whole: bool = True) -> bool:
        made = book.to_book(chosen(pieces, None), layout(), DAY, library, whole=whole)
        return "citations" in made

    assert not uses(noted, NONE)
    assert not uses(noted, ("18", [given(1)]))
    assert uses(noted, ("18", [given(1), given(2, always=True)]))
    assert not uses(noted, ("18", [given(1, always=True)]), whole=False)
    assert uses([piece(1, text=doc(p(footnote(SOURCE))))], NONE, whole=False)


def test_whether_there_is_a_bibliography() -> None:
    cites = [piece(1, text=doc(p(footnote(source(1), source(12)))))]

    def is_there(pieces: list[Piece], *sources: Source) -> bool:
        return bool(book.listed(chosen(pieces, None), list(sources)))

    assert not is_there([piece(1)], saved(1), saved(2))
    assert not is_there(cites, saved(2))
    assert is_there(cites, saved(2), saved(12, removed_at=DAY))
    assert is_there([piece(1)], saved(2, always_listed=True))
    assert not is_there([piece(1)], saved(2, always_listed=True, removed_at=DAY))


# --- the index. What is in it is tested in test_index.py.


def person(subject_id: int, name: str, *points: str, **more: Any) -> Subject:
    others = [{"name": other, "points": True} for other in points]
    values = {"id": subject_id, "name": name, "others": others, "note": "SECRET"}
    return Subject(**(values | {"removed_at": None, "merged_into": None} | more))


TAGGED = doc(
    p("On ", stop("s" * 12, "SECRET") | {"marks": [tag("1" * 12, 1)]}, "Sunday "),
    p(text("Tom", tag("2" * 12, 1, "youth")), footnote(words(text("Ann", tag("3" * 12, 2))))),
)


def test_the_whole_book_has_an_index_and_the_marks_for_it() -> None:
    subjects = [person(1, "Avery", "Tom"), person(2, "Berg"), person(3, "Crane")]
    entries = chosen([piece(1, text=TAGGED), piece(2, text=doc(p(stop()))), piece(3)], None)
    library = ("18", [given(1)])
    made = book.to_book(entries, layout(), DAY, library, subjects=subjects, whole=True)
    names = [(entry["name"], entry["letter"], entry["points_to"]) for entry in made["index"]]
    assert names == [("Avery", "A", []), ("Berg", "B", []), ("Tom", "T", ["Avery"])]
    assert made["index"][0]["places"] == [{"mark": 1, "end": None, "note": None}]
    assert made["index"][0]["subs"] == [
        {"words": "youth", "places": [{"mark": 2, "end": None, "note": None}]}
    ]
    assert made["index"][1]["places"] == [{"mark": 3, "end": None, "note": 1}]
    assert runs_in(made["pieces"][0]["blocks"]) == [
        [run("On Sunday ") | {"marks": [(3, 1, False)]}],
        [run("Tom") | {"marks": [(0, 2, False)]}, {"t": "note", "runs": [run("Ann")], "mark": 3}],
    ]
    assert "SECRET" not in json.dumps(made)
    assert not made["index_only"]
    for only, is_only in (("index", True), ("bibliography", False)):
        alone: Any = {"whole": True, "only": only}
        part = book.to_book(entries, layout(), DAY, library, subjects=subjects, **alone)
        # Both are in the whole book, whose pages the other one has.
        assert (part["index"], part["index_only"]) == (made["index"], is_only)
        assert part["bibliography_only"] is not is_only


def test_a_tag_where_nothing_prints_has_its_mark_at_the_title() -> None:
    lone = piece(1, text=doc(p(stop() | {"marks": [tag("1" * 12, 1)]}), p()))
    entries = chosen([lone], None)
    made = book.to_book(entries, layout(), DAY, NONE, subjects=[person(1, "Avery")], whole=True)
    assert made["pieces"][0]["marks"] == [1]
    assert runs_in(made["pieces"][0]["blocks"]) == [[], []]


def test_no_index_of_some_chapters_or_without_the_records() -> None:
    entries = chosen([piece(1, text=TAGGED)], None)
    people = [person(1, "Avery"), person(2, "Berg")]
    plain = book.to_book(entries, layout(), DAY, NONE, whole=True)
    assert plain["index"] == [] and "mark" not in json.dumps(plain)
    some = book.to_book(entries, layout(), DAY, NONE, subjects=people, whole=False)
    assert some["index"] == [] and some["pieces"] == plain["pieces"]
    assert book.has_index(entries, people)
    assert not book.has_index(entries, [person(1, "Avery", removed_at=DAY)])
    assert not book.has_index(chosen([piece(1)], None), people)


# --- the checks


def found_in(
    *pieces: Piece,
    whole: bool = True,
    sources: list[Source] | None = None,
    subjects: list[Subject] | None = None,
    only: Only | None = None,
    library: photos.Library | None = None,
    **more: str,
) -> dict[str, Any]:
    entries = chosen(pieces, None)
    made = checks(
        *(entries, layout(**more), sources or [], subjects),
        whole=whole,
        only=only,
        library=library,
    )
    return {check.code: check.model_dump()["places"] for check in made}


def place(
    title: str,
    excerpt: str,
    heading: str | None = None,
    id_: int | None = 1,
    source_id: int | None = None,
    subject_id: int | None = None,
    photo_id: int | None = None,
) -> Any:
    return {
        "piece_id": id_,
        "heading_id": heading,
        "source_id": source_id,
        "subject_id": subject_id,
        "photo_id": photo_id,
        "title": title,
        "excerpt": excerpt,
    }


def test_nothing_is_found_in_a_book_that_is_right() -> None:
    assert found_in(piece(1), piece(2, kind="part")) == {}


def test_each_thing_that_is_found() -> None:
    text_ = doc(
        p("one ", text("two", private("comeBack")), text("three", private("like", "l" * 12))),
        h(1, A, "Section", marks=[section_mark("reEdit", "r" * 12)]),
        p("Built in 1901", NEEDED, "."),
        h(2, B, "Topic"),
        p("x", footnote("Smith, ", "p. 4", unsure=True), footnote("sure")),
        p("漢字 and 字", footnote("漢 ☃")),
    )
    assert found_in(piece(1, text=text_), piece(2, text=doc(p())), title=" ") == {
        "come_back": [place("T1", "two")],
        "re_edit": [place("T1", "Section", A)],
        "source_needed": [place("T1", "Built in 1901", A)],
        "unsure_note": [place("T1", "Smith, p. 4", B)],
        "nothing_written": [place("T2", "", id_=2)],
        "missing_characters": [place("T1", "漢 字 ☃", B)],
        "no_title": [],
    }


def test_a_chapter_with_nothing_but_footnotes_is_written() -> None:
    assert found_in(piece(1, text=doc(p(footnote("words"))))) == {}
    assert found_in(piece(1, text=doc(p()))) == {"nothing_written": [place("T1", "")]}


def test_sources_that_were_removed_or_are_not_there() -> None:
    text_ = doc(
        p("Built in 1901", footnote("See ", source(1), source(1), source(2)), " and "),
        h(1, A, "Section"),
        p("lost", footnote(source(3), unsure=True), ", again", footnote(source(3), source(1))),
        p(footnote(source(4))),
    )
    long, names = "Long " * 40, [{"family": "Doe", "given": "Ann"}, {"literal": "A Club"}]
    sources = [
        saved(1, "Rivers", removed_at=DAY),
        saved(2, long, removed_at=DAY),
        saved(4, fields={"author": names}, kind="letter", removed_at=DAY),
    ]
    assert found_in(piece(1, text=text_), sources=sources) == {
        "source_removed": [
            place("T1", "Rivers", source_id=1),
            place("T1", long[:80], source_id=2),
            place("T1", "Rivers", A, source_id=1),
            place("T1", "Ann Doe", A, source_id=4),
        ],
        "source_missing": [
            place("T1", "lost", A, source_id=3),
            place("T1", "lost, again", A, source_id=3),
        ],
        # There are no words of its own to show, so it is those before it.
        "unsure_note": [place("T1", "lost", A)],
    }


def test_a_source_that_is_named_by_a_person_has_the_whole_name() -> None:
    def named(**name: str) -> str:
        sources = [saved(1, fields={"author": [name]}, removed_at=DAY)]
        found = found_in(piece(1, text=doc(p(footnote(source(1))))), sources=sources)
        return str(found["source_removed"][0]["excerpt"])

    # As nameWords() in web/src/sources/words.ts has it.
    jo = {"given": "Jo", "family": "Dyke", "suffix": "Jr."}
    assert named(**jo, **{"non-dropping-particle": "van"}) == "Jo van Dyke Jr."
    both = {"dropping-particle": "de", "non-dropping-particle": "la"}
    assert named(given="Ann", family="Rue", **both) == "Ann de la Rue"
    assert named(literal="A Club") == "A Club"


def test_characters_that_only_a_cited_source_has() -> None:
    fields = {
        "title": "漢 rivers",
        "author": [{"family": "字", "given": "Ann"}],
        "issued": {"literal": "一"},
        "accessed": {"date-parts": [[2026, 1]], "circa": True},
    }
    where = {"type": "page", "value": "丁"}
    text_ = doc(
        h(1, A, "Section"),
        p("x", footnote(source(1, locator=where, prefix="七", suffix="万"))),
    )
    sources = [
        saved(1, fields=fields),
        saved(2, "三"),  # nobody cites it
        saved(3, "上", always_listed=True),
        saved(4, "下", always_listed=True, removed_at=DAY),
    ]
    noted = piece(1, text=text_)
    in_text = place("T1", "漢 字 一 七 丁 万", A)
    of_source = place("上", "上", id_=None, source_id=3)
    assert found_in(noted, sources=sources) == {"missing_characters": [in_text, of_source]}
    # Some chapters are printed without the bibliography.
    assert found_in(noted, sources=sources, whole=False) == {"missing_characters": [in_text]}


def test_what_a_source_keeps_from_another_kind_is_not_looked_at() -> None:
    fields = {"title": "Minutes", "archive_collection": "漢", "recipient": [{"family": "字"}]}
    text_ = doc(p("x", footnote(source(1))))
    kept = [saved(1, fields=fields), saved(2, fields=fields, always_listed=True)]
    assert found_in(piece(1, text=text_), sources=kept) == {}
    assert found_in(piece(1, text=text_), sources=kept, only="bibliography") == {}
    held = [saved(2, kind="archive", fields=fields, always_listed=True)]
    assert found_in(piece(1), sources=held) == {
        "missing_characters": [place("Minutes", "漢 字", id_=None, source_id=2)]
    }
    # With nothing else to name it by, it is named by what its kind does not print.
    nameless = [saved(2, fields={"container-title": "漢"}, always_listed=True)]
    assert "missing_characters" in found_in(piece(1), sources=nameless)
    # Whom it went to names a letter only.
    sent = {"event-title": "漢", "recipient": [{"family": "Doe"}]}
    assert printed_strings("letter", sent) == ["Doe"]
    assert printed_strings("archive", sent) == ["漢", "Doe"]


def test_the_fields_that_are_printed_are_those_of_the_formatter() -> None:
    kinds = json.dumps((CITATIONS_DIR / "src" / "kinds.ts").as_uri())
    script = f"import {{ FIELDS_OF }} from {kinds}; console.log(JSON.stringify(FIELDS_OF))"
    node_ = ["node", "--input-type=module", "-e", script]
    answer = json.loads(subprocess.run(node_, check=True, capture_output=True).stdout)
    assert answer.keys() == set(KINDS)
    every = {name: name for name in (*TEXTS, *NAMES, *DATES)}
    for kind, fields in answer.items():
        assert set(printed_strings(kind, every)) == set(fields), kind


def test_the_checks_of_the_bibliography_alone() -> None:
    text_ = doc(p("漢 ", text("here", private("comeBack")), footnote(source(1), source(9), "字")))
    sources = [saved(1, "上"), saved(2, "下"), saved(3, "A Title", always_listed=True)]
    found = found_in(
        piece(1, text=text_, title="丁"),
        sources=sources,
        only="bibliography",
        title="",
        author="万",
    )
    assert found == {
        "come_back": [place("T1", "here") | {"title": "丁"}],
        "source_missing": [place("丁", "漢 here", source_id=9)],
        "missing_characters": [place("上", "上", id_=None, source_id=1)],
    }


def test_tags_of_a_record_that_was_removed_or_is_not_there() -> None:
    text_ = doc(
        p(text("Tom", tag("1" * 12, 1)), " and ", text("Ann", tag("2" * 12, 2))),
        h(1, A, "Section"),
        p(text("Thomas", tag("3" * 12, 3)), text(" once", tag("4" * 12, 1, listed=False))),
        p(text("Nobody", tag("5" * 12, 99))),
    )
    subjects = [
        person(1, "Avery, Thomas", removed_at=DAY),
        person(2, "Berg, Ann"),
        person(3, "Avery", merged_into=1),
    ]
    expected = {
        "subject_removed": [
            place("T1", "Avery, Thomas", subject_id=1),
            place("T1", "Avery, Thomas", A, subject_id=1),
        ],
        "subject_missing": [place("T1", "Nobody", A, subject_id=99)],
    }
    noted = piece(1, text=text_)
    assert found_in(noted, subjects=subjects) == expected
    assert found_in(noted, subjects=subjects, only="index") == expected
    # There is no index in these.
    assert found_in(noted, subjects=subjects, only="bibliography") == {}
    assert found_in(noted, subjects=subjects, whole=False) == {}


def test_records_that_look_alike_in_the_index() -> None:
    text_ = doc(
        p(text("John", tag("1" * 12, 1)), " and ", text("Smith", tag("2" * 12, 2))),
        h(1, A, "Section"),
        p(
            text("Ann", tag("3" * 12, 3)),
            text("Ann", tag("4" * 12, 4)),
            text("J", tag("5" * 12, 1)),
        ),
        p(text("Ann", tag("6" * 12, 5)), text("Ann", tag("7" * 12, 6, "", False))),
    )
    subjects = [
        person(1, "Smith, John"),
        person(2, "Smith,  john "),
        person(3, "Berg, Ann"),
        person(4, "Berg, Ann", merged_into=3),
        person(5, "Berg, Ann", removed_at=DAY),
        person(6, "Berg, Ann"),  # only in passing
        person(7, "Smith, John"),  # nowhere
    ]
    same = [
        place("Smith, John", "T1: John", id_=None, subject_id=1),
        place("Smith,  john ", "T1: Smith", id_=None, subject_id=2),
    ]
    noted = piece(1, text=text_)
    assert found_in(noted, subjects=subjects)["same_name"] == same
    assert found_in(noted, subjects=subjects, only="index")["same_name"] == same
    assert "same_name" not in found_in(noted, subjects=subjects, only="bibliography")
    assert "same_name" not in found_in(noted, subjects=subjects, whole=False)


def test_characters_that_only_the_index_has() -> None:
    sub = "漢 roof"
    text_ = doc(
        h(1, A, "Section"),
        p(text("Tom", tag("1" * 12, 1, sub)), text("Ann", tag("2" * 12, 2))),
        p(text("Tom", tag("3" * 12, 1, "一", False))),
    )
    subjects = [person(1, "Avery 字", "Tom 上"), person(2, "Berg"), person(3, "丁")]
    expected = {
        "missing_characters": [
            place("T1", "漢", A),
            place("Avery 字", "字 上", id_=None, subject_id=1),
        ]
    }
    noted = piece(1, text=text_)
    assert found_in(noted, subjects=subjects) == expected
    alone = found_in(noted, subjects=subjects, only="index", title="", author="万")
    assert alone == expected
    assert found_in(noted, subjects=subjects, only="bibliography") == {}
    assert found_in(noted, subjects=subjects, whole=False) == {}


def test_the_count_is_of_all_and_the_places_are_50() -> None:
    (check,) = checks(
        chosen([piece(1, text=doc(*[p("a", NEEDED)] * 70))], None), layout(), [], whole=True
    )
    assert (check.code, check.count, len(check.places)) == ("source_needed", 70, 50)
    (check,) = checks([], layout(title=""), [], whole=True)
    assert (check.code, check.count) == ("no_title", 1)


def test_characters_missing_in_titles() -> None:
    part = piece(1, kind="part", title="Part 漢")
    assert found_in(part, author="字") == {
        "missing_characters": [place("The Book", "字", id_=None), place("Part 漢", "漢")]
    }
    # Some pieces have no title page, so the book's title is not looked at.
    assert found_in(piece(1), whole=False, title="", author="字") == {}


def test_a_long_list_of_characters_says_that_there_are_more() -> None:
    def excerpt(count: int) -> str:
        title = "".join(chr(0x4E00 + n) for n in range(count))
        (found,) = found_in(piece(1, title=title))["missing_characters"]
        return str(found["excerpt"])

    assert len(excerpt(40)) == 79 and not excerpt(40).endswith("…")
    assert len(excerpt(41)) <= 80 and excerpt(41).endswith(" …")
    assert excerpt(41).startswith(excerpt(38))


# --- the pages for choosing a look


def test_the_first_chapter_with_50_words_is_shown() -> None:
    long = doc(p("word " * 50))
    pieces = [
        piece(1, "front", "page", text=long),
        piece(2, text=doc(p("word " * 49))),
        piece(3, text=long),
        piece(4, text=long),
    ]
    shown = book.to_show(pieces)
    assert shown is not None and (shown.piece.id, shown.number) == (3, 2)
    assert book.to_show(pieces[:2]) is None


def test_the_notes_of_what_is_shown_are_the_first_ones() -> None:
    noted = [p("word " * 600, footnote(source(1), note_id=name * 12)) for name in "abcd"]
    entry = book.Entry(piece(1, text=doc(node("blockquote", noted[0]), *noted[1:])), 1)
    made = book.shown_pages(entry, layout(), DAY, ("18", [given(1, always=True)]))
    # The third stands behind the 1,800th word, and the fourth behind that.
    assert made["citations"] == {
        "edition": "18",
        "sources": [given(1, always=True)],
        "chapters": [[note_attrs("a", source(1)), note_attrs("b", source(1))]],
        "bibliography": False,
    }
    assert len(json.dumps(made["pieces"]).split('"note"')) == 3


def test_the_sample() -> None:
    made = book.sample_pages(layout(look="modern"), datetime(2026, 1, 1, tzinfo=UTC).date())
    (shown,) = made["pieces"]
    count = sum(len(plain(runs).split()) for runs in runs_in(shown["blocks"]))
    assert 350 < count < 450
    assert made["look"] == "modern"


@pytest.mark.parametrize("n", [1, 4, 5, 7, 8, 100])
def test_only_the_first_words(n: int) -> None:
    text_ = doc(
        p("a b ", text("c d", BOLD)),
        node("bulletList", node("listItem", p("e")), node("listItem", p("f g"))),
        {"type": "sceneBreak"},
        p("h"),
    )
    cut = first_words(one(text_["content"][0], *text_["content"][1:]), n)
    found = " ".join(plain(runs) for runs in runs_in(cut)).split()
    assert found == list("abcdefgh")[:n]


# --- the photos. How they are set is tested in test_photo_pages.py.


def in_text(block_id: str, photo_id: int, size: str = "text", caption: Any = None) -> Node:
    attrs = {"id": block_id * 12, "photo_id": photo_id, "size": size, "caption": caption}
    return {"type": "photo", "attrs": attrs}


def record(caption: str = "The Mill", **more: Any) -> photos.Record:
    content = [text(caption)] if caption else []
    values: dict[str, Any] = {"width": 3000, "height": 2000} | more
    return photos.Record(caption=content, credit="Ann", **values)


def with_photos(library: photos.Library, *blocks: Node, **more: Any) -> Any:
    entries = chosen([piece(1, text=doc(p("a"), *blocks, p("b")))], None)
    values: dict[str, Any] = {"whole": True, "library_of_photos": library} | more
    return book.to_book(entries, layout(), DAY, NONE, **values)


def test_a_photo_in_a_text_is_a_block_of_the_book() -> None:
    own = [text("The "), text("old", ITALIC), text(" mill")]
    library = {1: record(original=Path("/data/one")), 2: record(is_removed=True)}
    blocks = [in_text("a", 1), in_text("b", 2), in_text("c", 1, "half", own), in_text("d", 9)]
    made = with_photos(library, *blocks, kind="reading", photo_list=True)
    [_, one, other, _] = made["pieces"][0]["blocks"]  # what was removed or is not there goes
    assert one == {
        **{"t": "photo", "id": "a" * 12, "path": "/photos/1.pdf", "size": "text"},
        **{"width": 3000, "height": 2000, "caption": [run("The Mill")], "credit": "Ann"},
        **{"listed": [run("The Mill")], "mark": 1},
    }
    assert (other["size"], other["mark"], other["credit"]) == ("half", 2, "Ann")
    assert other["caption"] == [run("The "), run("old", i=True), run(" mill")]
    assert made["photo_list"] and not made["photos_only"]
    # Once, for the larger of the two places.
    assert made["originals"] == {"/photos/1.pdf": {"file": "/data/one", "longest": 1650}}

    draft = with_photos(library, *blocks)
    assert [block.get("path") for block in draft["pieces"][0]["blocks"]] == [None] * 4
    assert "originals" not in draft and not draft["photo_list"]
    word = with_photos(library, *blocks, kind="word", photo_list=True)
    [_, its, _, _] = word["pieces"][0]["blocks"]
    assert its == one | {"path": "/photos/1.jpg"} and word["photo_list"]
    # The text is 4.5 inches wide there, at 220 dots per inch.
    assert word["originals"] == {"/photos/1.jpg": {"file": "/data/one", "longest": 990}}
    alone = with_photos(library, *blocks, kind="reading", only="photos")
    assert alone["photos_only"] and alone["originals"] == made["originals"]


@pytest.mark.parametrize(
    ("size", "shape", "longest"),
    [
        ("text", (3000, 2000), 1650),
        ("text", (2000, 4000), 1800),  # two thirds of the page high
        ("half", (3000, 2000), 825),
        ("page", (1000, 1000), 1650),
        ("page", (100, 400), 2700),
        ("half", (0, 0), 2700),  # nobody knows its shape
    ],
)
def test_a_photo_is_made_as_large_as_its_place(
    size: str, shape: tuple[int, int], longest: int
) -> None:
    library = {1: record(width=shape[0], height=shape[1], original=Path("/x"))}
    made = with_photos(library, in_text("a", 1, size), kind="reading")
    assert made["originals"]["/photos/1.pdf"]["longest"] == longest


def test_who_is_in_a_photo_is_in_the_index() -> None:
    subjects = [
        person(1, "Avery"),
        person(2, "Berg", removed_at=DAY),
        person(3, "Tom", merged_into=1),
    ]
    library = {1: record(people=(3, 1, 2, 9)), 2: record(people=(1,), is_removed=True)}
    text_ = doc(in_text("a", 1), in_text("b", 2), p(text("Tom", tag("1" * 12, 1))))
    entries = chosen([piece(1, text=text_)], None)
    given_: Any = {"subjects": subjects, "library_of_photos": library, "whole": True}
    made = book.to_book(entries, layout(), DAY, NONE, **given_)
    [avery] = made["index"]
    assert avery["name"] == "Avery"
    assert avery["places"] == [
        {"mark": 2, "end": None, "note": None},
        {"mark": 1, "end": None, "note": None, "photo": True},
    ]
    [word] = book.to_book(entries, layout(), DAY, NONE, **given_, kind="word")["index"]
    assert word["places"] == avery["places"]
    only_seen = chosen([piece(1, text=doc(in_text("a", 1)))], None)
    assert has_index(only_seen, subjects, library) and not has_index(only_seen, subjects)


def test_the_checks_of_photos() -> None:
    library = {
        1: record("", width=1649, height=1000),
        2: record(is_removed=True),
        3: record("", is_faulty=True, width=0, height=0),
        4: record("漢"),
    }
    text_ = doc(
        in_text("a", 1),
        in_text("b", 1, "half"),
        h(1, A, "Section"),
        *(in_text("c", 1, "half", []), in_text("d", 2), in_text("e", 9), in_text("f", 3)),
        in_text("g", 4, "page"),
    )
    found = {
        "photo_removed": [place("T1", "The Mill", A), place("T1", "", A)],
        "photo_faulty": [place("T1", "Ann", A)],
        "photo_no_caption": [
            *(place("T1", "Ann", photo_id=1), place("T1", "Ann", photo_id=1)),
            *(place("T1", "Ann", A), place("T1", "Ann", A, photo_id=3)),
        ],
        "photo_small": [place("T1", "Ann")],
    }
    missing = {"missing_characters": [place("T1", "漢", A)]}
    assert found_in(piece(1, text=text_), library=library) == found | missing
    assert found_in(piece(1, text=text_), library=library, only="photos") == found | missing
    assert found_in(piece(1, text=text_), library=library, only="index") == found
    # A chapter with nothing but a photo is no empty one.
    assert found_in(piece(1, text=doc(in_text("a", 5))), library={5: record()}) == {}


def test_a_real_name_in_a_caption_is_found() -> None:
    subject = person(1, "Hall, Edith", kind="person", published="Marsh, Ruth", others=[])
    library = {1: record("Edith Hall and a dog"), 2: record("A dog")}
    own = [text("With Edith Hall")]
    entries = chosen([piece(1, text=doc(in_text("a", 1), in_text("b", 2, caption=own)))], None)
    changed = stand_ins.change(entries, [subject], set())
    given_: Any = (entries, layout(), [], [subject], [], changed)
    wanted: list[tuple[Only | None, int]] = [(None, 2), ("photos", 2), ("index", 0)]
    for only, count in wanted:
        made = book.name_checks(*given_, whole=True, only=only, library=library)
        assert sum(check.count for check in made if check.code == "photo_names_person") == count
    [check] = book.name_checks(*given_, whole=True, only="photos", library=library)
    assert [one.model_dump() for one in check.places] == [
        place("T1", "Edith Hall and a dog", photo_id=1),
        place("T1", "With Edith Hall"),
    ]


def test_a_reading_copy_does_not_say_where_a_source_is_needed() -> None:
    lines = [
        (p("Built in 1901 ", NEEDED, ". Then"), "Built in 1901. Then"),
        (p("one ", NEEDED, " two"), "one two"),
        (p("one", NEEDED, " two"), "one two"),
        (p("one ", NEEDED, "two"), "one two"),
        (p("one ", NEEDED), "one"),
    ]
    entries = chosen([piece(1, text=doc(*(line for line, _ in lines)))], None)
    made = book.to_book(entries, layout(), DAY, NONE, whole=False, kind="reading")
    assert [plain(runs) for runs in runs_in(made["pieces"][0]["blocks"])] == [
        words_ for _, words_ in lines
    ]
    assert "needed" in repr(book.to_book(entries, layout(), DAY, NONE, whole=False))
