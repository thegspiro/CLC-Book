"""From the outline and the texts to what is typeset, and what is found in them before that."""

import copy
from datetime import UTC, datetime
from itertools import pairwise
from typing import Any

import pytest

from clcbook.exports import book
from clcbook.exports.book import PieceNotFound, checks, chosen, first_words, to_blocks
from clcbook.exports.typesetting import Block, Run
from clcbook.exports.worker import JobFailed
from clcbook.models import BookLayout, Piece, PieceKind, Place
from clcbook.writing.document import Doc, count_words, textblocks, without_private
from tests.unit.test_document import (
    CASES,
    A,
    B,
    doc,
    h,
    node,
    p,
    private,
    section_mark,
    stop,
    text,
)

BOLD, ITALIC = {"type": "bold"}, {"type": "italic"}
F = "f" * 12


def footnote(*parts: Any, unsure: bool = False, note_id: str = F) -> dict[str, Any]:
    return {
        "type": "footnote",
        "attrs": {
            "id": note_id,
            "unsure": unsure,
            "parts": [words(part) if isinstance(part, str) else part for part in parts],
        },
    }


def words(*content: Any) -> dict[str, Any]:
    return {"type": "words", "content": [text(c) if isinstance(c, str) else c for c in content]}


SOURCE = {"type": "source", "source_id": 12, "locator": None, "prefix": "", "suffix": ""}
NEEDED = {"type": "sourceNeeded", "attrs": {"id": "e" * 12, "note": "Ask about the newsletter"}}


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
    return "".join(r["s"] if r["t"] == "text" else "\n" for r in runs)


def one(*blocks: dict[str, Any]) -> list[Block]:
    (made,) = to_blocks([doc(*blocks)])
    return made


# --- the words


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_every_word_of_a_text_is_in_its_runs(case: dict[str, Any]) -> None:
    given = copy.deepcopy(case["text"])
    (made,) = to_blocks([case["text"]])
    assert case["text"] == given
    found = runs_in(made)
    expected = [
        "".join(
            n["text"] if n["type"] == "text" else "\n"
            for n in textblock.get("content", [])
            if n["type"] != "stop"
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


def test_each_note_stays_at_its_own_place() -> None:
    def noted(name: str) -> dict[str, Any]:
        return p(name, footnote(f"note {name}"))

    first = doc(
        h(1, A, "x"),
        noted("a"),
        node("bulletList", node("listItem", noted("b"), noted("c"))),
        node("blockquote", noted("d")),
    )
    made = to_blocks([first, doc(p()), doc(noted("e"))])
    found = [(runs[0], runs[1]) for blocks in made for runs in runs_in(blocks) if len(runs) == 2]
    assert found == [(run(name), {"t": "note", "runs": [run(f"note {name}")]}) for name in "abcde"]


def test_a_source_cannot_be_named_yet() -> None:
    with pytest.raises(JobFailed) as failed:
        one(p("a", footnote("See ", SOURCE)))
    assert failed.value.code == "needs_sources"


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


def test_the_book_that_is_typeset() -> None:
    day = datetime(2026, 1, 9, tzinfo=UTC).date()
    whole = book.to_book(chosen(outline(), None), layout(author="A. Writer"), day, whole=True)
    assert whole["date"] == "January 9, 2026"
    assert (whole["title"], whole["author"]) == ("The Book", "A. Writer")
    assert whole["title_page"] and whole["contents"]
    assert [(e["kind"], e["number"], e["title"]) for e in whole["pieces"][:3]] == [
        ("page", None, "T10"),
        ("chapter", 1, "T1"),
        ("part", 1, "T2"),
    ]
    assert whole["pieces"][2]["blocks"] == []
    some = book.to_book(chosen(outline(), [3]), layout(), day, whole=False)
    assert not some["title_page"] and not some["contents"]
    assert [(e["number"], e["title"]) for e in some["pieces"]] == [(2, "T3")]


# --- the checks


def found_in(*pieces: Piece, whole: bool = True, **more: str) -> dict[str, Any]:
    made = checks(chosen(pieces, None), layout(**more), whole=whole)
    return {check.code: check.model_dump()["places"] for check in made}


def place(title: str, excerpt: str, heading: str | None = None, id_: int | None = 1) -> Any:
    return {"piece_id": id_, "heading_id": heading, "title": title, "excerpt": excerpt}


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


def test_the_count_is_of_all_and_the_places_are_50() -> None:
    (check,) = checks(
        chosen([piece(1, text=doc(*[p("a", NEEDED)] * 70))], None), layout(), whole=True
    )
    assert (check.code, check.count, len(check.places)) == ("source_needed", 70, 50)
    (check,) = checks([], layout(title=""), whole=True)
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
