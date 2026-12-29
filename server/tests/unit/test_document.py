"""The rules for a text: what is accepted, how words are counted, and how text is moved."""

import copy
import json
import random
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from clcbook.writing.document import (
    EMPTY,
    Doc,
    DocumentError,
    MarkPlace,
    check,
    count_words,
    marks,
    put,
    relevel,
    sections,
    take,
    with_new_ids,
    without_private,
)

CASES = json.loads(
    (Path(__file__).parents[3] / "shared/writing/cases.json").read_text(encoding="utf-8")
)
A, B, C, D = "a" * 12, "b" * 12, "c" * 12, "d" * 12
M, N = "m" * 12, "n" * 12


def text(value: str, *with_marks: dict[str, Any]) -> dict[str, Any]:
    node: dict[str, Any] = {"type": "text", "text": value}
    if with_marks:
        node["marks"] = list(with_marks)
    return node


def private(kind: str, mark_id: str = M, note: str = "") -> dict[str, Any]:
    return {"type": kind, "attrs": {"id": mark_id, "note": note}}


def stop(mark_id: str = M, note: str = "") -> dict[str, Any]:
    return {"type": "stop", "attrs": {"id": mark_id, "note": note}}


def marked(made: dict[str, Any], *with_marks: dict[str, Any]) -> dict[str, Any]:
    return made | {"marks": list(with_marks)}


def node(kind: str, *content: Any) -> dict[str, Any]:
    made: dict[str, Any] = {"type": kind}
    if content:
        made["content"] = [text(c) if isinstance(c, str) else c for c in content]
    return made


def p(*content: Any) -> dict[str, Any]:
    return node("paragraph", *content)


def h(level: Any, heading_id: str, title: str = "Title", **attrs: Any) -> dict[str, Any]:
    made = node("heading", *([title] if title else []))
    made["attrs"] = {
        "level": level,
        "id": heading_id,
        "status": "drafting",
        "note": "",
        "marks": [],
    } | attrs
    return made


def section_mark(kind: str, mark_id: str = M, note: str = "") -> dict[str, Any]:
    return {"kind": kind, "id": mark_id, "note": note}


def doc(*blocks: Any) -> Doc:
    return node("doc", *blocks)


def nested_list(depth: int) -> dict[str, Any]:
    made = node("bulletList", node("listItem", p("deep")))
    for level in range(1, depth):
        kind = "orderedList" if level % 2 else "bulletList"
        made = node(kind, node("listItem", p("x"), made))
    return made


def nested_quote(depth: int) -> dict[str, Any]:
    made = p("deep")
    for _ in range(depth):
        made = node("blockquote", made)
    return made


# --- shared cases


def test_there_are_enough_cases() -> None:
    assert len(CASES) >= 10
    assert len({case["name"] for case in CASES}) == len(CASES)


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_case(case: dict[str, Any]) -> None:
    checked = check(case["text"])
    assert checked == case["text"]
    assert count_words(checked) == case["words"]
    found = []
    for section in sections(checked):
        for entry in [section, *section.topics]:
            found.append({"title": entry.title, "level": entry.level, "words": entry.words})
    assert found == case["sections"]


# --- what is accepted


def everything() -> Doc:
    return doc(
        h(1, A, note="n" * 5000),
        h(
            2,
            B,
            title="",
            status="done",
            marks=[
                section_mark("comeBack", "1" * 12),
                section_mark("reEdit", "2" * 12),
                section_mark("like", "3" * 12),
            ],
        ),
        p(
            text(
                "all",
                {"type": "bold"},
                {"type": "italic"},
                private("comeBack", M, "n" * 2000),
                private("reEdit", N),
                private("like", "o" * 12),
            ),
            node("hardBreak"),
            stop("s" * 12),
        ),
        p(),
        node("blockquote", p("q")),
        node("sceneBreak"),
        nested_list(6),
    )


def test_every_allowed_thing_is_accepted_and_copied() -> None:
    given = everything()
    before = copy.deepcopy(given)
    checked = check(given)
    assert checked == before == given
    checked["content"][0]["attrs"]["note"] = "changed"
    checked["content"][2]["content"][0]["marks"][2]["attrs"]["note"] = "changed"
    checked["content"][1]["attrs"]["marks"][0]["note"] = "changed"
    assert given == before


def test_empty_is_accepted() -> None:
    assert check(EMPTY) == doc(p())
    assert check(EMPTY) is not EMPTY


def with_attrs(made: dict[str, Any], **changes: Any) -> dict[str, Any]:
    made["attrs"] |= changes
    return made


def without(made: dict[str, Any], *path: str) -> dict[str, Any]:
    inner = made
    for key in path[:-1]:
        inner = inner[key]
    del inner[path[-1]]
    return made


BAD: dict[str, Callable[[], object]] = {
    "not an object": lambda: [],
    "none": lambda: None,
    "not a doc": lambda: p(),
    "doc without content": lambda: {"type": "doc"},
    "doc with no block": lambda: {"type": "doc", "content": []},
    "content not a list": lambda: {"type": "doc", "content": {}},
    "extra key on doc": lambda: doc(p()) | {"attrs": {}},
    "node not an object": lambda: {"type": "doc", "content": ["x"]},
    "node without type": lambda: doc({}),
    "type not a string": lambda: doc({"type": ["paragraph"]}),
    "unknown node": lambda: doc(node("table")),
    "doc inside doc": lambda: doc(doc(p())),
    "text at the top": lambda: doc(text("x")),
    "stop at the top": lambda: doc(stop()),
    "list item at the top": lambda: doc(node("listItem", p())),
    "extra key": lambda: doc(p() | {"extra": 1}),
    "style attribute": lambda: doc(p() | {"attrs": {"style": "color: red"}}),
    "style key on text": lambda: doc(p(text("x") | {"style": "a"})),
    "style on a heading": lambda: doc(with_attrs(h(1, A), style="a")),
    "empty paragraph content": lambda: doc({"type": "paragraph", "content": []}),
    "block in a paragraph": lambda: doc(p(p())),
    "scene break with content": lambda: doc(node("sceneBreak", "x")),
    "hard break with content": lambda: doc(p(node("hardBreak", "x"))),
    "hard break with empty marks": lambda: doc(p(node("hardBreak") | {"marks": []})),
    "hard break with an unknown mark": lambda: doc(p(marked(node("hardBreak"), {"type": "link"}))),
    "hard break with attributes": lambda: doc(p(node("hardBreak") | {"attrs": {}})),
    "stop with empty marks": lambda: doc(p(stop() | {"marks": []})),
    "stop with a mark twice": lambda: doc(p(marked(stop(), {"type": "bold"}, {"type": "bold"}))),
    "stop with bold attributes": lambda: doc(p(marked(stop(), {"type": "bold", "attrs": {}}))),
    "scene break with marks": lambda: doc(marked(node("sceneBreak"), {"type": "bold"})),
    "paragraph with marks": lambda: doc(marked(p(), {"type": "bold"})),
    "one mark id, a break and text": lambda: doc(
        p(marked(node("hardBreak"), private("like")), text("y", private("reEdit")))
    ),
    "a stop and its own mark disagree": lambda: doc(
        p(marked(stop(M, "a"), private("comeBack", M, "b")))
    ),
    "heading without attributes": lambda: doc(without(h(1, A), "attrs")),
    "heading without status": lambda: doc(without(h(1, A), "attrs", "status")),
    "heading without marks": lambda: doc(without(h(1, A), "attrs", "marks")),
    "level 3": lambda: doc(h(3, A)),
    "level true": lambda: doc(h(True, A)),
    "level 1.0": lambda: doc(h(1.0, A)),
    "level a string": lambda: doc(h("1", A)),
    "short id": lambda: doc(h(1, "a" * 11)),
    "long id": lambda: doc(h(1, "a" * 13)),
    "upper case id": lambda: doc(h(1, "A" * 12)),
    "id with a line end": lambda: doc(h(1, "a" * 12 + "\n")),
    "id not a string": lambda: doc(h(1, A, id=1)),
    "unknown status": lambda: doc(h(1, A, status="finished")),
    "status not a string": lambda: doc(h(1, A, status=[])),
    "long heading note": lambda: doc(h(1, A, note="n" * 5001)),
    "note not a string": lambda: doc(h(1, A, note=None)),
    "heading marks not a list": lambda: doc(h(1, A, marks={})),
    "heading mark kind": lambda: doc(h(1, A, marks=[section_mark("bold")])),
    "heading mark kind not a string": lambda: doc(h(1, A, marks=[section_mark([])])),  # type: ignore[arg-type]
    "heading mark twice": lambda: doc(
        h(1, A, marks=[section_mark("like", M), section_mark("like", N)])
    ),
    "heading mark extra key": lambda: doc(h(1, A, marks=[section_mark("like") | {"x": 1}])),
    "heading mark without note": lambda: doc(h(1, A, marks=[{"kind": "like", "id": M}])),
    "heading mark bad id": lambda: doc(h(1, A, marks=[section_mark("like", "x")])),
    "heading mark long note": lambda: doc(h(1, A, marks=[section_mark("like", M, "n" * 2001)])),
    "repeated heading id": lambda: doc(h(1, A), h(2, A)),
    "heading in a quote": lambda: doc(node("blockquote", h(1, A))),
    "heading in a list": lambda: doc(node("bulletList", node("listItem", p(), h(1, A)))),
    "empty quote": lambda: doc(node("blockquote")),
    "list in a quote": lambda: doc(node("blockquote", nested_list(1))),
    "empty list": lambda: doc(node("bulletList")),
    "paragraph in a list": lambda: doc(node("orderedList", p())),
    "empty list item": lambda: doc(node("bulletList", node("listItem"))),
    "list item starting with a list": lambda: doc(
        node("bulletList", node("listItem", nested_list(1)))
    ),
    "quote in a list item": lambda: doc(
        node("bulletList", node("listItem", p(), node("blockquote", p())))
    ),
    "list attributes": lambda: doc(nested_list(1) | {"attrs": {"start": 1}}),
    "7 lists deep": lambda: doc(nested_list(7)),
    "100,000 lists deep": lambda: doc(nested_list(100_000)),
    "100,000 quotes deep": lambda: doc(nested_quote(100_000)),
    "empty text": lambda: doc(p(text(""))),
    "text not a string": lambda: doc(p({"type": "text", "text": 1})),
    "text without text": lambda: doc(p({"type": "text"})),
    "empty marks": lambda: doc(p({"type": "text", "text": "x", "marks": []})),
    "marks not a list": lambda: doc(p({"type": "text", "text": "x", "marks": None})),
    "mark not an object": lambda: doc(p({"type": "text", "text": "x", "marks": ["bold"]})),
    "unknown mark": lambda: doc(p(text("x", {"type": "link"}))),
    "mark type not a string": lambda: doc(p(text("x", {"type": {}}))),
    "bold with attributes": lambda: doc(p(text("x", {"type": "bold", "attrs": {}}))),
    "same mark twice": lambda: doc(p(text("x", private("like", M), private("like", N)))),
    "private mark without attributes": lambda: doc(p(text("x", {"type": "like"}))),
    "private mark extra attribute": lambda: doc(
        p(text("x", {"type": "like", "attrs": {"id": M, "note": "", "style": ""}}))
    ),
    "private mark bad id": lambda: doc(p(text("x", private("like", "x")))),
    "private mark long note": lambda: doc(p(text("x", private("like", M, "n" * 2001)))),
    "stop without attributes": lambda: doc(p({"type": "stop"})),
    "stop with a kind": lambda: doc(p(with_attrs(stop(), kind="like"))),
    "one mark id, two kinds": lambda: doc(
        p(text("x", private("like"))), p(text("y", private("reEdit")))
    ),
    "one mark id, two notes": lambda: doc(p(stop(M, "a")), p(stop(M, "b"))),
    "one mark id, heading and text": lambda: doc(
        h(1, A, marks=[section_mark("like")]), p(text("y", private("reEdit")))
    ),
    "lone surrogate": lambda: doc(p("a\ud800b")),
    "lone surrogate in a note": lambda: doc(h(1, A, note="\udfff")),
    "NUL": lambda: doc(p("a\x00b")),
    "NUL in a mark note": lambda: doc(p(stop(M, "\x00"))),
}


@pytest.mark.parametrize("make", BAD.values(), ids=BAD.keys())
def test_refused(make: Callable[[], object]) -> None:
    with pytest.raises(DocumentError) as error:
        check(make())
    assert error.value.code == "bad_text"


def test_size_is_bounded() -> None:
    empty: dict[str, Any] = {"type": "paragraph"}
    with pytest.raises(DocumentError):
        check({"type": "doc", "content": [empty] * 600_000})
    shared = p(*["x"] * 1000)
    with pytest.raises(DocumentError):
        check({"type": "doc", "content": [shared] * 1000})


def test_a_long_book_is_accepted() -> None:
    assert check({"type": "doc", "content": [p("a few words here")] * 100_000})


# --- sections and marks


def test_sections() -> None:
    made = check(
        doc(
            p("lead in"),
            h(1, A, "One", status="ready", note="plan", marks=[section_mark("like", N)]),
            p(text("here", private("comeBack"))),
            h(2, B, "Sub"),
            p(stop("s" * 12)),
            h(1, C, "Two"),
        )
    )
    one, two = sections(made)
    assert (one.id, one.title, one.level, one.status, one.note) == (A, "One", 1, "ready", "plan")
    assert one.words == 3
    assert [m.id for m in one.marks] == [N, M, "s" * 12]
    (sub,) = one.topics
    assert (sub.id, sub.level, sub.words, sub.topics) == (B, 2, 1, [])
    assert [m.id for m in sub.marks] == ["s" * 12]
    assert (two.id, two.topics, two.marks, two.words) == (C, [], [], 1)


def test_one_mark_over_several_paragraphs_is_one_place() -> None:
    mark = private("reEdit", M, "again")
    made = check(
        doc(
            h(1, A),
            p("plain ", text("first ", mark), text("bold", {"type": "bold"}, mark), " end"),
            node("blockquote", p(text("second", mark))),
            p(text("gap", mark), " and ", text("after", mark)),
        )
    )
    assert marks(made) == [
        MarkPlace(M, "reEdit", "again", "first bold second gap after", A, "words")
    ]


def test_mark_places() -> None:
    made = check(
        doc(
            p("Before the stop ", stop("1" * 12, "date"), "after it"),
            p(stop("2" * 12), "only after"),
            h(1, A, "A very long title " * 10, marks=[section_mark("like", "3" * 12, "keep")]),
            p(text("x" * 100, private("comeBack", "4" * 12))),
        )
    )
    first, second, third, fourth = marks(made)
    assert first == MarkPlace("1" * 12, "comeBack", "date", "Before the stop ", None, "place")
    assert second.excerpt == "only after"
    assert (third.kind, third.note, third.section_id) == ("like", "keep", A)
    assert third.excerpt == ("A very long title " * 10)[:80]
    assert fourth.excerpt == "x" * 80


# --- moving


def book() -> Doc:
    return check(
        doc(
            p("lead"),
            h(1, A, "One"),
            p("one text"),
            h(2, B, "Sub"),
            p("sub text"),
            h(2, C, "Sub two"),
            node("sceneBreak"),
            h(1, D, "Two"),
            p("two text"),
        )
    )


@pytest.mark.parametrize(
    "heading_id, start, end, neighbor",
    [(A, 1, 7, D), (B, 3, 5, C), (C, 5, 7, D), (D, 7, 9, None)],
)
def test_take_and_put_back(heading_id: str, start: int, end: int, neighbor: str | None) -> None:
    made = book()
    rest, blocks = take(made, heading_id)
    assert blocks == made["content"][start:end]
    assert rest["content"] == made["content"][:start] + made["content"][end:]
    check(rest)
    kept = copy.deepcopy((rest, blocks))
    assert put(rest, blocks, neighbor) == made == book()
    assert (rest, blocks) == kept


def test_results_share_nothing_with_the_arguments() -> None:
    made = book()
    rest, blocks = take(made, A)
    blocks[0]["attrs"]["note"] = "changed"
    rest["content"][0]["content"][0]["text"] = "changed"
    assert made == book()
    result = put(made, blocks, None)
    result["content"][-len(blocks)]["attrs"]["note"] = "again"
    assert blocks[0]["attrs"]["note"] == "changed"
    assert made == book()


def test_taking_everything_leaves_an_empty_paragraph() -> None:
    made = check(doc(h(1, A), p("all")))
    rest, blocks = take(made, A)
    assert rest == EMPTY
    rest["content"][0]["content"] = [text("x")]
    assert check(EMPTY) == doc(p())
    assert put(take(made, A)[0], blocks, None) == made
    assert put(EMPTY, [], None) == EMPTY
    assert put(EMPTY, [], None) is not EMPTY


@pytest.mark.parametrize("call", [lambda d: take(d, "z" * 12), lambda d: put(d, [p()], "z" * 12)])
def test_a_heading_that_is_not_there(call: Callable[[Doc], object]) -> None:
    with pytest.raises(DocumentError) as error:
        call(book())
    assert error.value.code == "not_found"


def test_put_gives_new_ids_where_the_incoming_ones_would_clash() -> None:
    target = check(doc(h(1, A), p(text("x", private("like", M, "here")))))
    incoming = [
        h(1, A, "Copy", marks=[section_mark("reEdit", M)]),
        p(text("y", private("reEdit", M)), text("z", private("like", N))),
    ]
    result = check(put(target, incoming, None))
    assert result["content"][:2] == target["content"]
    heading, paragraph = result["content"][2:]
    assert heading["attrs"]["id"] != A
    fresh = heading["attrs"]["marks"][0]["id"]
    assert fresh != M
    assert paragraph["content"][0]["marks"][0]["attrs"]["id"] == fresh
    assert paragraph["content"][1] == incoming[1]["content"][1]


def test_put_keeps_one_mark_that_was_split_between_two_texts() -> None:
    mark = private("comeBack", M, "same")
    made = check(doc(p(text("a", mark)), h(1, A), p(text("b", mark))))
    rest, blocks = take(made, A)
    assert put(rest, blocks, None) == made


def test_relevel() -> None:
    _, blocks = take(book(), A)
    changed = relevel(blocks, 2)
    assert [b["attrs"]["level"] for b in changed if b["type"] == "heading"] == [2, 2, 2]
    assert blocks[0]["attrs"]["level"] == 1
    assert relevel([p()], 1) == [p()]
    with pytest.raises(ValueError):
        relevel(blocks, 3)


def test_with_new_ids() -> None:
    mark = private("like", M)
    blocks = [
        h(1, A, marks=[section_mark("like", M)]),
        node("bulletList", node("listItem", p(text("x", mark), stop(N)))),
        h(2, B),
        p(text("y", mark)),
    ]
    kept = copy.deepcopy(blocks)
    fresh = with_new_ids(blocks)
    assert blocks == kept
    check(doc(*blocks, *fresh))
    heading_mark = fresh[0]["attrs"]["marks"][0]["id"]
    first = fresh[1]["content"][0]["content"][0]["content"]
    assert heading_mark != M
    assert first[0]["marks"][0]["attrs"]["id"] == heading_mark
    assert fresh[3]["content"][0]["marks"][0]["attrs"]["id"] == heading_mark
    assert first[1]["attrs"]["id"] != N
    assert {fresh[0]["attrs"]["id"], fresh[2]["attrs"]["id"]}.isdisjoint({A, B})


def test_without_private() -> None:
    bold = {"type": "bold"}
    italic = {"type": "italic"}
    made = check(
        doc(
            h(1, A, "One", status="done", note="secret", marks=[section_mark("like", N, "secret")]),
            p(
                "a ",
                text("b", private("comeBack", M, "secret")),
                stop("s" * 12, "secret"),
                " c",
                text("d", bold, italic),
                text("e", italic, private("reEdit", "r" * 12), bold),
            ),
            node("bulletList", node("listItem", p(stop("t" * 12, "secret")))),
        )
    )
    kept = copy.deepcopy(made)
    clean = without_private(made)
    assert made == kept
    assert check(clean) == doc(
        h(1, A, "One", status="not_started"),
        p("a b c", text("de", bold, italic)),
        node("bulletList", node("listItem", p())),
    )
    assert "secret" not in json.dumps(clean)
    assert marks(clean) == []


def test_without_private_empties_the_note_of_whatever_has_one() -> None:
    """Also of a kind that is not allowed in a text yet, such as a place that needs a source."""
    needed = {"type": "sourceNeeded", "attrs": {"id": N, "note": "secret"}}
    image = {"type": "image", "attrs": {"src": "a", "note": "secret"}}
    clean = without_private(doc(p("a", needed, "b"), image))
    assert clean["content"][0]["content"] == [
        text("a"),
        {"type": "sourceNeeded", "attrs": {"id": N, "note": ""}},
        text("b"),
    ]
    assert clean["content"][1]["attrs"] == {"src": "a", "note": ""}


def test_every_function_takes_every_allowed_text() -> None:
    made = check(everything())
    count_words(made)
    sections(made)
    marks(made)
    check(without_private(made))
    rest, blocks = take(made, A)
    check(put(rest, blocks, None))
    check(put(made, with_new_ids(relevel(blocks, 2)), B))
    check(put(made, blocks, None))


def test_a_hard_break_and_a_stop_carry_marks() -> None:
    every = [
        {"type": "bold"},
        {"type": "italic"},
        private("comeBack", "1" * 12, "one"),
        private("reEdit", "2" * 12),
        private("like", "3" * 12),
    ]
    made = doc(p(marked(node("hardBreak"), *every), marked(stop("s" * 12), *every)))
    given = copy.deepcopy(made)
    checked = check(made)
    assert checked == given
    checked["content"][0]["content"][0]["marks"][2]["attrs"]["note"] = "changed"
    assert made == given


def test_a_mark_on_only_a_break_or_a_stop_is_a_place() -> None:
    made = check(
        doc(
            h(1, A),
            p("one", marked(node("hardBreak"), private("like", "1" * 12)), "two"),
            p("three ", marked(stop("s" * 12, "date"), private("reEdit", "2" * 12))),
            p(node("hardBreak"), marked(node("hardBreak"), private("like", "3" * 12)), "four"),
        )
    )
    assert marks(made) == [
        MarkPlace("1" * 12, "like", "", "one", A, "words"),
        MarkPlace("s" * 12, "comeBack", "date", "three ", A, "place"),
        MarkPlace("2" * 12, "reEdit", "", "three ", A, "words"),
        MarkPlace("3" * 12, "like", "", "  four", A, "words"),
    ]


def test_excerpt_across_a_marked_break_or_stop() -> None:
    mark = private("like")
    made = check(
        doc(
            p(
                text("some", mark),
                marked(stop("s" * 12), mark),
                text("thing", mark),
                marked(node("hardBreak"), mark),
                text("new", mark),
                marked(node("hardBreak"), mark),
            )
        )
    )
    assert marks(made)[0] == MarkPlace(M, "like", "", "something new", None, "words")


def test_without_private_keeps_only_the_looks_of_a_break() -> None:
    bold = {"type": "bold"}
    made = check(
        doc(
            p(
                "a",
                marked(node("hardBreak"), bold, private("comeBack")),
                marked(node("hardBreak"), private("comeBack")),
                marked(stop("s" * 12), bold, private("comeBack")),
                "b",
            )
        )
    )
    assert check(without_private(made)) == doc(
        p("a", marked(node("hardBreak"), bold), node("hardBreak"), "b")
    )


def test_marks_on_breaks_and_stops_get_new_ids_too() -> None:
    blocks = [
        h(1, A),
        p(
            marked(node("hardBreak"), private("like", M)),
            marked(stop(N), private("like", M)),
        ),
    ]
    _, fresh = with_new_ids(blocks)
    first, second = (child["marks"][0]["attrs"]["id"] for child in fresh["content"])
    assert first == second != M
    target = check(doc(p(text("x", private("like", M, "other")))))
    result = check(put(target, blocks, None))
    assert result["content"][2]["content"][0]["marks"][0]["attrs"]["id"] != M


# --- random texts


def random_text(rng: random.Random, prefix: str, blocks: int) -> Doc:
    """An allowed text whose heading and mark ids begin with the prefix, so never clash."""

    def new_id() -> str:
        return prefix + "".join(rng.choices("abcdefgh0123456789", k=11))

    kinds = ("comeBack", "reEdit", "like")
    shared = {kind: private(kind, new_id(), rng.choice(["", "a note"])) for kind in kinds}

    def inline() -> list[Any]:
        made: list[Any] = []
        for _ in range(rng.randrange(5)):
            if rng.random() < 0.15:
                made.append(stop(new_id(), "here"))
                continue
            styles = [{"type": s} for s in ("bold", "italic") if rng.random() < 0.3]
            own = [shared[kind] for kind in kinds if rng.random() < 0.2]
            words = rng.choice(["one ", "two", "7\u20138", "a\u2013b ", " — ", "אב "])
            one = node("hardBreak") if rng.random() < 0.15 else text(words)
            made.append(marked(one, *styles, *own) if styles or own else one)
        return made

    result = []
    for _ in range(blocks):
        choice = rng.random()
        if choice < 0.35:
            section_marks = [section_mark("reEdit", new_id())] if rng.random() < 0.3 else []
            heading = h(rng.choice([1, 2]), new_id(), marks=section_marks, note="planned")
            heading["content"] = inline() or [text("Title")]
            result.append(heading)
        elif choice < 0.45:
            result.append(node("sceneBreak"))
        elif choice < 0.6:
            result.append(node("bulletList", node("listItem", p(*inline()), p(*inline()))))
        else:
            result.append(p(*inline()))
    return check(copy.deepcopy(doc(*(result or [p()]))))


def test_random_texts_keep_every_word() -> None:
    rng = random.Random(20261228)
    moved = 0
    for _ in range(400):
        made = random_text(rng, "x", rng.randrange(1, 12))
        kept = copy.deepcopy(made)
        clean = check(without_private(made))
        assert count_words(clean) == count_words(made)
        assert marks(clean) == []
        headings = [b["attrs"]["id"] for b in made["content"] if b["type"] == "heading"]
        if headings:
            heading_id = rng.choice(headings)
            rest, blocks = take(made, heading_id)
            check(rest)
            end = made["content"].index(blocks[0]) + len(blocks)
            after = made["content"][end]["attrs"]["id"] if end < len(made["content"]) else None
            if rest != EMPTY:
                assert put(rest, blocks, after) == made
            other = random_text(rng, "y", rng.randrange(1, 6))
            places = [b["attrs"]["id"] for b in other["content"] if b["type"] == "heading"]
            joined = check(put(other, blocks, rng.choice([None, *places])))
            assert count_words(rest) + count_words(joined) == count_words(made) + count_words(other)
            moved += 1
        assert made == kept
    assert moved > 200
