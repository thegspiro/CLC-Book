"""The rules for a text: what is accepted, how words are counted, and how text is moved."""

import copy
import json
import random
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from clcbook.writing.document import (
    EMPTY,
    Cited,
    Doc,
    DocumentError,
    MarkPlace,
    Needed,
    Placed,
    Tagged,
    check,
    cited,
    count_words,
    footnotes,
    marks,
    needed,
    photos,
    plain_text,
    put,
    relevel,
    sections,
    suggestions,
    tags,
    take,
    typed_in,
    with_new_ids,
    without_private,
    without_suggestions,
)

SHARED = [
    case
    for name in ("cases.json", "tag-cases.json", "photo-cases.json")
    for case in json.loads(
        (Path(__file__).parents[3] / "shared/writing" / name).read_text(encoding="utf-8")
    )
]
SUGGESTED = json.loads(
    (Path(__file__).parents[3] / "shared/writing/suggestions.json").read_text(encoding="utf-8")
)
CASES = [case for case in SHARED if "refused" not in case]
REFUSED = [case for case in SHARED + SUGGESTED if "refused" in case]
SUGGESTIONS = [case for case in SUGGESTED if "refused" not in case]
A, B, C, D = "a" * 12, "b" * 12, "c" * 12, "d" * 12
M, N = "m" * 12, "n" * 12
T, U = "t" * 12, "u" * 12


def text(value: str, *with_marks: dict[str, Any]) -> dict[str, Any]:
    node: dict[str, Any] = {"type": "text", "text": value}
    if with_marks:
        node["marks"] = list(with_marks)
    return node


def private(kind: str, mark_id: str = M, note: str = "") -> dict[str, Any]:
    return {"type": kind, "attrs": {"id": mark_id, "note": note}}


def tag(tag_id: str = T, subject_id: Any = 12, sub: Any = "", listed: Any = True) -> dict[str, Any]:
    attrs = {"id": tag_id, "subject_id": subject_id, "sub": sub, "listed": listed}
    return {"type": "tag", "attrs": attrs}


def stop(mark_id: str = M, note: str = "") -> dict[str, Any]:
    return {"type": "stop", "attrs": {"id": mark_id, "note": note}}


def words(*content: Any) -> dict[str, Any]:
    return {"type": "words", "content": [text(c) if isinstance(c, str) else c for c in content]}


def source(source_id: Any = 12, **more: Any) -> dict[str, Any]:
    made = {"type": "source", "source_id": source_id, "locator": None, "prefix": "", "suffix": ""}
    return made | more


def footnote(*parts: Any, unsure: bool = False, note_id: str = "f" * 12) -> dict[str, Any]:
    return {
        "type": "footnote",
        "attrs": {
            "id": note_id,
            "unsure": unsure,
            "parts": [words(part) if isinstance(part, str) else part for part in parts],
        },
    }


def needs(note_id: str = "e" * 12, note: str = "") -> dict[str, Any]:
    """A place that needs a source."""
    return {"type": "sourceNeeded", "attrs": {"id": note_id, "note": note}}


def photo(photo_id: Any = 12, block_id: str = "i" * 12, **more: Any) -> dict[str, Any]:
    attrs = {"id": block_id, "photo_id": photo_id, "size": "text", "caption": None}
    return {"type": "photo", "attrs": attrs | more}


def suggested(was: str, *new: Any, by: str = "Editor", id_: str = "g" * 12) -> dict[str, Any]:
    made = [text(c) if isinstance(c, str) else c for c in new]
    return {"type": "suggestion", "attrs": {"id": id_, "by": by, "was": was, "words": made}}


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


def titled(level: int, heading_id: str, *content: Any) -> dict[str, Any]:
    """A heading with these words, which may be marked."""
    return h(level, heading_id, "") | {"content": p(*content)["content"]}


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


def nested_suggestion(depth: int) -> dict[str, Any]:
    made = suggested("x", "y")
    for _ in range(depth):
        made = suggested("x", text("y", made))
    return made


# --- shared cases


def test_there_are_enough_cases() -> None:
    assert len(CASES) >= 10
    assert len({case["name"] for case in SHARED}) == len(SHARED)
    assert {case["refused"] for case in REFUSED} == {"shape", "ids"}
    assert len({case["name"] for case in SUGGESTED}) == len(SUGGESTED)
    assert {bool(case["live"]) for case in SUGGESTIONS} == {True, False}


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


@pytest.mark.parametrize("case", REFUSED, ids=[case["name"] for case in REFUSED])
def test_refused_case(case: dict[str, Any]) -> None:
    with pytest.raises(DocumentError) as error:
        check(case["text"])
    assert error.value.code == "bad_text"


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
                *[tag(f"{n:012d}", n + 1, "s" * 200) for n in range(20)],
            ),
            node("hardBreak"),
            stop("s" * 12),
            footnote("x" * 10_000, source(prefix="p" * 500), unsure=True),
            footnote(words(text("Avery", tag())), note_id="g" * 12),
            needs(note="n" * 2000),
        ),
        p(),
        node("blockquote", p("q")),
        node("sceneBreak"),
        nested_list(6),
        photo(size="page", caption=[text("c" * 2000, {"type": "bold"}, {"type": "italic"})]),
    )


def test_every_allowed_thing_is_accepted_and_copied() -> None:
    given = everything()
    before = copy.deepcopy(given)
    checked = check(given)
    assert checked == before == given
    checked["content"][0]["attrs"]["note"] = "changed"
    checked["content"][2]["content"][0]["marks"][2]["attrs"]["note"] = "changed"
    checked["content"][2]["content"][0]["marks"][5]["attrs"]["sub"] = "changed"
    checked["content"][1]["attrs"]["marks"][0]["note"] = "changed"
    checked["content"][2]["content"][3]["attrs"]["parts"][1]["prefix"] = "changed"
    checked["content"][7]["attrs"]["caption"][0]["text"] = "changed"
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
    # JSON has no way to tell these from what is allowed, so they are not among the shared cases.
    "source 1.0": lambda: doc(p(footnote(source(1.0)))),
    "NUL in a footnote": lambda: doc(p(footnote("\x00"))),
    "NUL in a prefix": lambda: doc(p(footnote(source(prefix="\x00")))),
    "NUL in a place": lambda: doc(p(footnote(source(locator={"type": "page", "value": "1\x00"})))),
    "NUL in a source needed": lambda: doc(p(needs(note="\x00"))),
    "lone surrogate in a footnote": lambda: doc(p(footnote("\ud800"))),
    "lone surrogate in a suffix": lambda: doc(p(footnote(source(suffix="\udfff")))),
    "tag 1.0": lambda: doc(p(text("a", tag(subject_id=1.0)))),
    "NUL in a subheading": lambda: doc(p(text("a", tag(sub="\x00")))),
    "lone surrogate in a subheading": lambda: doc(p(text("a", tag(sub="\ud800")))),
    "locator type not a string": lambda: doc(
        p(footnote(source(locator={"type": [], "value": "1"})))
    ),
    "NUL in who suggested it": lambda: doc(p(text("x", suggested("x", by="\x00")))),
    "NUL in the words before": lambda: doc(p(text("x", suggested("x\x00")))),
    "NUL in new words": lambda: doc(p(text("x", suggested("x", "\x00")))),
    "lone surrogate in new words": lambda: doc(p(text("x", suggested("x", "\ud800")))),
    "photo 1.0": lambda: doc(photo(1.0)),
    "NUL in a caption": lambda: doc(photo(caption=[text("\x00")])),
    "lone surrogate in a caption": lambda: doc(photo(caption=[text("\ud800")])),
    "100,000 suggestions deep": lambda: doc(p(text("x", nested_suggestion(100_000)))),
    "one note id in two blocks": lambda: doc(h(1, A, "x"), p(footnote("a")), p(needs("f" * 12))),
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
    """Also of a kind that is not allowed in a text yet, such as a picture."""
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
    tags(made)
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


# --- footnotes, and sources that are needed


def test_footnotes_in_the_order_of_the_text() -> None:
    made = check(
        doc(
            h(1, A, ""),
            p(footnote("one", note_id="1" * 12)),
            node(
                "bulletList", node("listItem", p(needs()), p(footnote(source(), note_id="2" * 12)))
            ),
            node("blockquote", p("q", footnote("three", note_id="3" * 12, unsure=True))),
        )
    )
    found = footnotes(made)
    assert found == [
        {"id": "1" * 12, "unsure": False, "parts": [words("one")]},
        {"id": "2" * 12, "unsure": False, "parts": [source()]},
        {"id": "3" * 12, "unsure": True, "parts": [words("three")]},
    ]
    found[0]["parts"][0]["content"][0]["text"] = "changed"
    assert footnotes(made)[0]["parts"] == [words("one")]


def test_notes_are_no_words_and_no_marks() -> None:
    line = ["so", footnote("not a word"), "me ", needs(note="nor this"), "thing"]
    made = check(doc(h(1, A, ""), p(*line)))
    assert count_words(made) == 2
    assert plain_text(made["content"][1]["content"], " ") == "some thing"
    assert marks(made) == []


def test_what_was_typed_in_a_note() -> None:
    page = {"type": "page", "value": "12"}
    parts = [
        words("So ", text("it", {"type": "bold"}), " was. "),
        source(locator=page, prefix="See"),
    ]
    assert typed_in(footnote(*parts, source(suffix=" too"))) == "So it was. See 12 too"
    assert typed_in(needs(note="ask")) == "ask"


def test_a_mark_goes_on_across_a_note_and_may_stand_on_one_alone() -> None:
    mark = private("like")
    made = check(
        doc(
            p(text("some", mark), marked(footnote("x"), mark), text("thing", mark)),
            p("before ", marked(needs(), private("reEdit", N))),
        )
    )
    assert marks(made) == [
        MarkPlace(M, "like", "", "something", None, "words"),
        MarkPlace(N, "reEdit", "", "before ", None, "words"),
    ]


def test_what_is_cited_once_for_each_source_and_section() -> None:
    def cites(number: int, *source_ids: int) -> dict[str, Any]:
        return footnote(*map(source, source_ids), "and so", note_id=f"{number:012d}")

    made = check(
        doc(
            p("a", cites(1, 9), cites(2, 4, 9)),
            h(1, A, "One"),
            p(cites(3, 4), footnote("only words")),
            h(2, B, "Topic"),
            node("blockquote", p(cites(4, 4, 4), cites(5, 4))),
            h(1, C, "Two"),
        )
    )
    # Two parts of one footnote are one footnote.
    assert cited(made) == [
        Cited(9, 2, None),
        Cited(4, 1, None),
        Cited(4, 1, A),
        Cited(4, 2, B),
    ]


@pytest.mark.parametrize(
    ("line", "excerpt"),
    [
        (["Built in 1901", needs()], "Built in 1901"),
        (["It burned. It was built in 1901", needs(), ". Then"], "It was built in 1901"),
        (["It burned. It was built in 1901.", needs(), " Then"], "It was built in 1901."),
        (["It burned. It was built in 1901. ", needs(), "Then"], "It was built in 1901."),
        (["“Is it?” she asked. “It is.” He left", needs()], "He left"),
        (["Where? Here! There", needs()], "There"),
        (["Seen by Dr. Roe at St. Ann", needs()], "Seen by Dr. Roe at St. Ann"),
        (
            ["Seen by J. Roe ca. 1900, e.g. at noon", needs()],
            "Seen by J. Roe ca. 1900, e.g. at noon",
        ),
        (["x" * 100, needs()], "x" * 80),
        (["One. " + "word " * 40, needs()], ("word " * 40).strip()[-80:].strip()),
        (["so", footnote("no"), "me ", text("bold", {"type": "bold"}), needs()], "some bold"),
        (["one", node("hardBreak"), "two", needs()], "one two"),
        ([needs(), "Only after"], "Only after"),
        (["  ", needs(), "x" * 100], "x" * 80),
        ([needs()], ""),
    ],
)
def test_the_excerpt_of_a_source_needed(line: list[Any], excerpt: str) -> None:
    (found,) = needed(check(doc(h(1, A), p("Another one. Not this."), p(*line))))
    assert found == Needed("e" * 12, "", excerpt, A)


def test_new_ids_for_notes() -> None:
    blocks = [
        p("a", footnote("x"), needs(note="y")),
        node("blockquote", p(footnote("z", note_id=N))),
    ]
    kept = copy.deepcopy(blocks)
    fresh = with_new_ids(blocks)
    assert blocks == kept
    assert notes_in(check(doc(*blocks, *fresh))) == notes_in(doc(*blocks, *blocks))


def test_put_gives_a_note_a_new_id_only_where_its_own_is_taken() -> None:
    # Two notes with one id are never the same note, also when they say the same.
    target = check(doc(p(footnote("x"), needs(M, "a"))))
    incoming = [p(footnote("x"), footnote("y", note_id=M), needs(N, "b"))]
    result = check(put(target, incoming, None))
    assert result["content"][0] == target["content"][0]
    first, second, third = result["content"][1]["content"]
    assert first["attrs"]["parts"] == [words("x")] and second["attrs"]["parts"] == [words("y")]
    assert third == needs(N, "b")
    assert put(EMPTY, incoming, None) == doc(*incoming)


def test_a_text_of_300_footnotes_is_quick() -> None:
    line = "It is said that the mill was built in the year of the flood. "
    blocks = [
        p(line * 3, footnote(source(n % 40 + 1), "So it is said.", note_id=f"n{n:011d}"), line)
        for n in range(300)
    ]
    # And as many in one paragraph, which must not be read once for each.
    inline: list[Any] = []
    for n in range(300):
        inline += [line, needs(f"m{n:011d}")]
    given = doc(*blocks, p(*inline))
    taken = []
    for _ in range(5):
        start = time.perf_counter()
        made = check(given)
        count_words(made), sections(made), footnotes(made), cited(made), needed(made)
        with_new_ids(made["content"]), without_private(made)
        taken.append(time.perf_counter() - start)
    assert min(taken) < 0.2


@pytest.mark.parametrize("before", ["", "It was so. " * 20])
def test_many_places_that_need_a_source_in_a_row_are_quick(before: str) -> None:
    marks_ = [needs(f"m{n:011d}") for n in range(5_000)]
    line = [before] if before else []
    for made in (doc(p(*line, *marks_, "After")), doc(p(*line, "  ", *marks_, *["b "] * 5_000))):
        start = time.perf_counter()
        found = needed(made)
        assert time.perf_counter() - start < 0.2
        assert len(found) == 5_000 and len({one.excerpt for one in found}) == 1


# --- tags


def tagged(tag_id: str, excerpt: str, section_id: str | None = None, **more: Any) -> Tagged:
    given: dict[str, Any] = {
        "subject_id": 12,
        "sub": "",
        "listed": True,
        "note_id": None,
        "blocks": 1,
    } | more
    return Tagged(id=tag_id, excerpt=excerpt, section_id=section_id, **given)


def tag_ids(made: Doc) -> list[str]:
    return [one.id for one in tags(made)]


def test_tags_in_the_order_of_the_text() -> None:
    fire = tag("4" * 12, 4, "the fire")
    made = check(
        doc(
            p("Then ", text("Thomas ", tag(T)), text("Avery", tag(T), {"type": "bold"}), " came."),
            titled(1, A, text("Mill", tag("3" * 12, 3)), text(" and barn", tag(U, 5))),
            node("bulletList", node("listItem", p(text("It burned", fire)), p())),
            p("not this"),
            titled(2, B, text("On", fire)),
            p("said", footnote(words("See ", text("Avery", tag("2" * 12, listed=False))))),
            node("blockquote", p(text("x" * 70, fire))),
        )
    )
    assert tags(made) == [
        tagged(T, "Thomas Avery"),
        tagged("3" * 12, "Mill", A, subject_id=3),
        tagged(U, " and barn", A, subject_id=5),
        tagged("4" * 12, "It burned On " + "x" * 67, A, subject_id=4, sub="the fire", blocks=3),
        tagged("2" * 12, "Avery", B, listed=False, note_id="f" * 12),
    ]


def test_tags_that_overlap_each_stand_on_their_own() -> None:
    whole, inner = tag(T, 1), [tag(U, 2), tag(M, 1, "again")]
    before, after = text("The mill of ", whole), text(" burned", whole)
    assert tags(check(doc(p(before, text("Avery", whole, *inner), after, ".")))) == [
        tagged(T, "The mill of Avery burned", subject_id=1),
        tagged(U, "Avery", subject_id=2),
        tagged(M, "Avery", subject_id=1, sub="again"),
    ]
    assert tags(check(doc(p(before, text("Avery", *inner), after)))) == [
        tagged(T, "The mill of   burned", subject_id=1),
        tagged(U, "Avery", subject_id=2),
        tagged(M, "Avery", subject_id=1, sub="again"),
    ]


def test_the_excerpt_of_a_tag_with_no_words_across_a_break_and_in_a_note() -> None:
    note = footnote(
        words("See ", text("Avery", tag(M))),
        source(3),
        words(text("Mill", tag(M)), text(", 1901", tag(N))),
    )
    made = check(
        doc(
            p("one ", marked(node("hardBreak"), tag(T)), "two"),
            p(
                text("some", tag(U)),
                marked(needs(), tag(U)),
                text("thing", tag(U)),
                marked(node("hardBreak"), tag(U)),
                text("new", tag(U)),
            ),
            p(note),
        )
    )
    assert tags(made) == [
        tagged(T, "one "),
        tagged(U, "something new"),
        tagged(M, "Avery Mill", note_id="f" * 12),
        tagged(N, ", 1901", note_id="f" * 12),
    ]


def test_put_gives_a_tag_a_new_id_where_its_own_is_taken() -> None:
    target = check(doc(p(text("x", tag(T))), p("y", footnote(words(text("z", tag(U)))))))
    incoming = [
        p(text("a", tag(T), tag(M)), "b", text("c", tag(T))),  # it agrees, and is another mention
        p("d", footnote(words(text("e", tag(U, 7)), "f", text("g", tag(U, 7))))),
        p(text("h", tag(T))),
    ]
    kept = copy.deepcopy(incoming)
    result = check(put(target, incoming, None))
    assert incoming == kept
    assert result["content"][:2] == target["content"]
    first, second, third, fourth, fifth = tags(result)
    assert (first.id, second.id, fourth.id) == (T, U, M)
    assert (third.excerpt, third.blocks) == ("a c h", 2) and third.id not in {T, U, M}
    assert (fifth.excerpt, fifth.subject_id) == ("e g", 7) and fifth.id not in {T, U, M}
    assert put(EMPTY, incoming, None) == doc(*incoming)


def test_a_passage_that_is_divided_is_a_tag_in_each_text() -> None:
    made = check(doc(p(text("a", tag())), h(1, A), p(text("b", tag()))))
    rest, blocks = take(made, A)
    assert tag_ids(rest) == tag_ids(doc(*blocks)) == [T]
    assert len(tag_ids(check(put(rest, blocks, None)))) == 2
    # What is only moved within its text, or back to it, stays the one tag that it is.
    assert put(rest, blocks, None, moved=True) == made
    # But never one with another that says something else, or that is in a note.
    for other in (p(text("a", tag(sub="other"))), p(footnote(words(text("a", tag()))))):
        assert len(tag_ids(check(put(doc(other), blocks, None, moved=True)))) == 2


def test_new_ids_for_tags() -> None:
    blocks = [
        titled(1, A, text("a", tag(T), tag(U, 2))),
        p(marked(node("hardBreak"), tag(T)), footnote(words(text("b", tag(M)), text("c", tag(M))))),
    ]
    kept = copy.deepcopy(blocks)
    fresh = with_new_ids(blocks)
    assert blocks == kept
    found = tags(check(doc(*blocks, *fresh)))
    assert len(found) == 6
    said = [(one.subject_id, one.excerpt, one.blocks) for one in found]
    assert said[:3] == said[3:] == [(12, "a", 2), (2, "a", 1), (12, "bc", 1)]


def test_without_private_has_no_tags_and_what_they_had_divided_is_one() -> None:
    italic = {"type": "italic"}
    note = footnote(words("See ", text("Ave", tag(M)), "ry", text(" Mill", italic, tag(M))), "x")
    made = check(
        doc(
            titled(1, A, "The ", text("Mill", tag(T))),
            p("a", text("b", tag(T), italic), text("c", italic), marked(note, tag(U)), "d"),
        )
    )
    kept = copy.deepcopy(made)
    assert check(without_private(made)) == doc(
        h(1, A, "The Mill", status="not_started"),
        p("a", text("bc", italic), footnote(words("See Avery", text(" Mill", italic)), "x"), "d"),
    )
    assert made == kept


def test_a_long_text_with_2000_tags_is_quick() -> None:
    line = "It is said that the old mill was built in the year of "
    blocks = [
        p(line, text("Thomas Avery", tag(f"t{n:011d}", n % 90 + 1)), " and of the flood.")
        for n in range(1_800)
    ]
    # And many on the same words, all in one paragraph, and many in footnotes.
    many = [tag(f"u{n:011d}", n + 1) for n in range(20)]
    blocks.append(p(*[text("the flood ", *many[: 10 + n % 11]) for n in range(80)]))
    for n in range(180):
        words_ = words("See ", text("Avery", tag(f"v{n:011d}")))
        blocks.append(p(line, footnote(words_, note_id=f"{n:012d}")))
    given = doc(*blocks)
    taken, copied = [], []
    for _ in range(5):
        start = time.perf_counter()
        made = check(given)
        assert count_words(made) > 20_000 and len(tags(made)) == 2_000
        sections(made), marks(made), without_private(made)
        taken.append(time.perf_counter() - start)
        start = time.perf_counter()
        fresh = with_new_ids(made["content"])
        put(made, made["content"], None)  # every tag that comes in is there already
        copied.append(time.perf_counter() - start)
    assert len({one.id for one in tags(check(doc(*made["content"], *fresh)))}) == 4_000
    assert min(taken) < 0.2 and min(copied) < 0.5


# --- suggestions


def bare(value: Any) -> Any:
    """The same with no suggestion anywhere. Texts that then look the same are one."""
    if isinstance(value, list):
        made: list[Any] = []
        for one in map(bare, value):
            last: Any = made[-1] if made else None
            if is_text(one) and is_text(last) and one.get("marks") == last.get("marks"):
                last["text"] += one["text"]
            else:
                made.append(one)
        return made
    if not isinstance(value, dict):
        return value
    result = {key: bare(one) for key, one in value.items() if key != "marks"}
    kept = [one for one in value.get("marks", []) if not is_suggestion(one)]
    # In the attributes of a heading an empty list stays.
    return result | ({"marks": kept} if kept or "level" in value else {})


def is_text(value: Any) -> bool:
    return isinstance(value, dict) and value.get("type") == "text"


def is_suggestion(mark: Any) -> bool:
    return bool(mark.get("type") == "suggestion")


@pytest.mark.parametrize("case", SUGGESTIONS, ids=[case["name"] for case in SUGGESTIONS])
def test_suggestion_case(case: dict[str, Any]) -> None:
    given = copy.deepcopy(case["text"])
    made = check(case["text"])
    assert made == given
    assert suggestions(made) == case["live"]
    plain = check(bare(made))
    assert count_words(made) == count_words(plain)
    assert marks(made) == marks(plain)
    assert sections(made) == sections(plain)
    clean = check(without_private(made))
    assert clean == without_private(plain)
    assert "suggestion" not in json.dumps([clean, footnotes(made)])
    assert made == given


def test_a_checked_suggestion_shares_nothing_with_what_was_given() -> None:
    given = doc(p(text("teh", suggested("teh", text("the", {"type": "bold"})))))
    kept = copy.deepcopy(given)
    made = check(given)
    made["content"][0]["content"][0]["marks"][0]["attrs"]["words"][0]["marks"][0]["type"] = "italic"
    assert given == kept


def test_without_suggestions() -> None:
    bold, like = {"type": "bold"}, private("like")
    one, other = suggested("teh", "the", id_="1" * 12), suggested("a", id_="2" * 12)
    given = [
        text("On ", like),
        text("teh", like, one),
        text("a", bold, other),
        text("b", bold),
        marked(stop(), one),
        text("c"),
        text("d"),  # what a suggestion did not divide stays as it was
        text("e", other),
        marked(node("hardBreak"), bold, one),
        footnote(words("See ", text("teh", one), " mill"), source()),
    ]
    kept = copy.deepcopy(given)
    clean = without_suggestions(given)
    assert clean == [
        text("On teh", like),
        text("ab", bold),
        stop(),
        text("c"),
        text("de"),
        marked(node("hardBreak"), bold),
        footnote(words("See teh mill"), source()),
    ]
    clean[0]["marks"][0]["attrs"]["note"] = "changed"
    assert given == kept
    assert without_suggestions([]) == []


def test_a_suggestion_that_was_live_is_so_again_when_its_words_are() -> None:
    mark = suggested("two", "too")
    assert suggestions(doc(p("one ", text("two", mark)))) == 1
    assert suggestions(doc(p("one ", text("twos", mark)))) == 0
    assert suggestions(doc(p("one ", text("tw", mark), text("o", {"type": "bold"}, mark)))) == 1


def ids_of_suggestions(value: Any) -> list[str]:
    """Of every place where one stands."""
    if isinstance(value, list):
        return [found for one in value for found in ids_of_suggestions(one)]
    if not isinstance(value, dict):
        return []
    own = [value["attrs"]["id"]] if is_suggestion(value) else []
    return own + [found for one in value.values() for found in ids_of_suggestions(one)]


def test_put_gives_a_suggestion_a_new_id_where_its_own_is_taken() -> None:
    here = suggested("teh", "the", id_=M)
    there = doc(p("x", footnote(words(text("teh", here)))))
    bold = {"type": "bold"}
    other = suggested("mil", "mill", id_=M)
    incoming = [
        p(text("mi", other), text("l", bold, other), text("a", suggested("a", "b", id_=N))),
    ]
    kept = copy.deepcopy((there, incoming))
    made = check(put(there, incoming, None))
    assert (there, incoming) == kept
    first, second, third, fourth = ids_of_suggestions(made)
    assert first == M and second == third and second not in (M, N) and fourth == N
    assert suggestions(made) == 3
    assert bare(made) == bare(doc(*there["content"], *incoming))


def test_put_keeps_both_of_two_suggestions_that_are_alike() -> None:
    """As after a restore: with one id they would stand in two paragraphs, and so be stale."""
    here = doc(p(text("teh", suggested("teh", "the"))))
    made = check(put(here, here["content"], None))
    assert suggestions(made) == 2


def test_new_ids_for_suggestions() -> None:
    bold = {"type": "bold"}
    line = suggested("teh mill", "the mill", id_=M)
    in_note = suggested("it", id_=N)
    made = check(
        doc(
            h(1, A),
            p(text("teh", line), marked(stop(), line), text(" mill", bold, line)),
            p("x", footnote(words("So ", text("it", in_note), " was"))),
        )
    )
    fresh = with_new_ids(made["content"])
    check(doc(*made["content"], *fresh))
    first, second, third, fourth = ids_of_suggestions(fresh)
    assert first == second == third != fourth
    assert {first, fourth}.isdisjoint({M, N})
    assert suggestions(doc(*fresh)) == suggestions(made) == 2


def test_400_suggestions_are_quick() -> None:
    inline: list[Any] = []
    for n in range(400):
        mark = suggested("recieve", "receive", id_=f"s{n:011d}")
        inline += ["They were to ", text("recieve", mark), " it by the road. "]
    given = doc(p(*inline))
    taken = []
    for _ in range(5):
        start = time.perf_counter()
        made = check(given)
        assert suggestions(made) == 400
        without_private(made), without_suggestions(made["content"][0]["content"])
        with_new_ids(made["content"]), put(made, made["content"], None)
        taken.append(time.perf_counter() - start)
    assert min(taken) < 0.2


# --- tags, private marks, and suggestions on the same words


def all_at_once() -> Doc:
    """One id for all of the suggestion, a tag, and a private mark. That is allowed, and each is
    still its own."""
    bold, mark, own = {"type": "bold"}, suggested("teh old mil", "the old mill", id_=M), tag(M)
    line = [
        "In ",
        text("teh ", mark),
        text("old", bold, private("like", M), mark, own),
        marked(stop(N), mark, own),
        text(" mil", mark, own, tag(U, 2)),
        text(" there", own),
    ]
    in_note = suggested("teh mil", "the mill", id_=N)
    note = words("See ", text("teh ", in_note), text("mil", in_note, tag(T)), text(", 9", tag(T)))
    return check(doc(p(*line, footnote(note))))


def test_all_marks_may_stand_on_the_same_words() -> None:
    made = all_at_once()
    assert suggestions(made) == 2
    assert [(one.id, one.excerpt, one.note_id) for one in tags(made)] == [
        (M, "old mil there", None),
        (U, " mil", None),
        (T, "mil, 9", "f" * 12),
    ]
    assert [(one.id, one.excerpt) for one in marks(made)] == [(M, "old"), (N, "In teh old")]
    assert tags(check(bare(made))) == tags(made)

    looks = [{"type": "bold"}, {"type": "italic"}]
    most = [tag(f"{n:012d}", n + 1) for n in range(20)]
    kinds = [private("comeBack", "1" * 12), private("reEdit", "2" * 12), private("like", "3" * 12)]
    check(doc(p(text("x", *looks, *kinds, suggested("x"), *most))))
    check(doc(p("x", footnote(words(text("x", *looks, suggested("x"), *most))))))
    with pytest.raises(DocumentError):
        check(doc(p(text("x", suggested("x", text("y", tag()))))))


def test_new_ids_where_all_marks_stand_on_the_same_words() -> None:
    made = all_at_once()
    fresh = check(doc(*with_new_ids(made["content"])))
    copied = check(put(made, made["content"], None))
    assert copied["content"][0] == made["content"][0]
    for other in (fresh, doc(*copied["content"][1:])):
        assert suggestions(other) == 2
        assert set(ids_of_suggestions(other)).isdisjoint({M, N})
        assert [one.excerpt for one in tags(other)] == [one.excerpt for one in tags(made)]
        assert set(tag_ids(other)).isdisjoint({M, U, T})
        assert check(without_private(other))["content"][0]["content"][0] == text("In teh ")
    assert suggestions(copied) == 4 and len(tags(copied)) == 6


def test_a_suggestion_and_a_tag_that_runs_on_when_a_section_is_moved_in_its_text() -> None:
    def teh(id_: str) -> dict[str, Any]:
        return text("teh", suggested("teh", "the", id_=id_), tag())

    made = check(doc(p(teh(M)), h(1, A), p(teh(N))))
    rest, blocks = take(made, A)
    assert put(rest, blocks, None, moved=True) == made
    # The same suggestion there and here, as after a restore, is one in each paragraph.
    again = check(put(doc(p(teh(N))), blocks, None, moved=True))
    assert suggestions(again) == 2 and len(tags(again)) == 1


def test_others_see_no_mark_of_any_kind() -> None:
    made = all_at_once()
    note = footnote(words("See teh mil, 9"))
    assert check(without_private(made)) == doc(
        p("In teh ", text("old", {"type": "bold"}), " mil there", note)
    )
    assert footnotes(made) == [note["attrs"]]
    # Only suggestions go, and the rest is as it was.
    mark = suggested("a")
    assert without_suggestions([text("a", tag(), mark), text("b", tag()), text("c")]) == [
        text("ab", tag()),
        text("c"),
    ]


# --- photos


def test_photos_in_the_order_of_the_text() -> None:
    own = [text("The "), text("hall", {"type": "italic"})]
    made = check(
        doc(
            photo(3, M),
            h(1, A),
            photo(7, N, size="half", caption=own),
            p("x"),
            h(2, B),
            photo(3, T, size="page", caption=[]),
        )
    )
    assert photos(made) == [
        Placed(M, 3, "text", None, None),
        Placed(N, 7, "half", own, A),
        Placed(T, 3, "page", [], B),
    ]
    assert photos(EMPTY) == []
    photos(made)[1].caption.append(text("!"))  # type: ignore[union-attr]
    assert photos(made)[1].caption == own


def test_a_section_takes_its_photos_along_and_may_leave_one_behind() -> None:
    made = check(doc(photo(1, M), h(1, A), photo(2, N), h(1, B), photo(3, T)))
    rest, blocks = take(made, A)
    assert [one.id for one in photos(rest)] == [M, T]
    assert [one.id for one in photos(doc(*blocks))] == [N]
    assert put(rest, blocks, B) == made
    # What is left of a chapter may be one photo, and nothing takes its place.
    rest, blocks = take(check(doc(photo(1, M), h(1, A), p("x"))), A)
    assert rest == doc(photo(1, M))
    assert put(rest, blocks, None)["content"][0] == photo(1, M)


def test_put_gives_a_photo_a_new_id_only_where_its_own_is_taken() -> None:
    there, coming = doc(photo(1, M)), [photo(2, M, caption=[text("Here")]), photo(3, N)]
    joined = check(put(there, coming, None))
    first, second, third = photos(joined)
    assert (first, third) == (Placed(M, 1, "text", None, None), Placed(N, 3, "text", None, None))
    assert (second.photo_id, second.caption) == (2, [text("Here")])
    assert second.id not in (M, N)
    assert coming[0]["attrs"]["id"] == M


def test_new_ids_for_photos() -> None:
    made = [photo(1, M), p("x"), photo(1, N)]
    copied = with_new_ids(made)
    assert len({M, N, *(one.id for one in photos(doc(*copied)))}) == 4
    assert [one.photo_id for one in photos(check(doc(*made, *copied)))] == [1] * 4


def test_others_see_a_photo_as_it_is() -> None:
    made = check(doc(photo(caption=[text("The hall")]), p(text("x", private("like")))))
    assert without_private(made) == doc(photo(caption=[text("The hall")]), p("x"))


def test_what_is_beside_a_photo_does_not_run_on_across_it() -> None:
    """One suggestion on both sides is on two paragraphs, and so is stale."""
    one, other = suggested("a", "b"), suggested("c", "d", id_="k" * 12)
    assert suggestions(check(doc(p(text("a", one)), photo(), p(text("c", other))))) == 2
    assert suggestions(check(doc(p(text("a", one)), photo(), p(text("a", one))))) == 0
    (passage,) = tags(check(doc(p(text("a", tag())), photo(), p(text("b", tag())))))
    assert (passage.excerpt, passage.blocks) == ("a b", 2)


# --- random texts


def random_note(rng: random.Random, note_id: str) -> dict[str, Any]:
    if rng.random() < 0.3:
        return needs(note_id, rng.choice(["", "Ask at the library"]))
    parts: list[Any] = []
    for _ in range(rng.randint(1, 3)):
        kind = rng.choice(["page", "time", "chapter", "section", "number", "volume"])
        locator = rng.choice([None, {"type": kind, "value": str(rng.randint(1, 99))}])
        cites = source(rng.randint(1, 5), locator=locator, prefix=rng.choice(["", "See"]))
        parts.append(
            rng.choice([cites, "So it was said.", words("In ", text("it", {"type": "bold"}))])
        )
    return footnote(*parts, unsure=rng.random() < 0.2, note_id=note_id)


def notes_in(*texts: Doc) -> list[str]:
    """Every footnote and source needed as it is, but for the ids."""
    found = []

    def walk(node: Any) -> None:
        if node["type"] in ("footnote", "sourceNeeded"):
            found.append(json.dumps(node["attrs"] | {"id": ""}))
        for child in node.get("content", []):
            walk(child)

    for made in texts:
        walk(made)
    return sorted(found)


def photos_in(*texts: Doc) -> list[int]:
    return sorted(one.photo_id for made in texts for one in photos(made))


def said_by_tags(made: Doc) -> list[tuple[int, str, str, int]]:
    """Every tag as it is, but for its id and the section."""
    return [(one.subject_id, one.sub, one.excerpt, one.blocks) for one in tags(made)]


def random_text(rng: random.Random, prefix: str, blocks: int) -> Doc:
    """An allowed text whose heading and mark ids begin with the prefix, so never clash."""

    def new_id() -> str:
        return prefix + "".join(rng.choices("abcdefgh0123456789", k=11))

    kinds = ("comeBack", "reEdit", "like")
    shared = {kind: private(kind, new_id(), rng.choice(["", "a note"])) for kind in kinds}

    for_tags = random.Random(1)  # its own, so that the texts stay those of the seed
    passage = tag(prefix + "t" * 11, 1, "a passage")

    def tagging() -> list[dict[str, Any]]:
        own = [passage] if for_tags.random() < 0.2 else []
        while for_tags.random() < 0.2:
            tag_id = prefix + "".join(for_tags.choices("ijklmn", k=11))
            own.append(tag(tag_id, for_tags.randint(2, 9)))
        return own

    def inline() -> list[Any]:
        made: list[Any] = []
        for _ in range(rng.randrange(5)):
            if rng.random() < 0.15:
                made.append(stop(new_id(), "here"))
                continue
            if rng.random() < 0.2:
                note = random_note(rng, new_id())
                like = rng.random() < 0.2
                made.append(marked(note, {"type": "italic"}, shared["like"]) if like else note)
                continue
            styles = [{"type": s} for s in ("bold", "italic") if rng.random() < 0.3]
            own = [shared[kind] for kind in kinds if rng.random() < 0.2] + tagging()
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
        elif choice < 0.4:
            result.append(node("sceneBreak"))
        elif choice < 0.45:
            result.append(photo(for_tags.randint(1, 5), new_id()))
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
        assert tags(clean) == []
        assert footnotes(clean) == footnotes(made)
        assert [(n.id, n.note) for n in needed(clean)] == [(n.id, "") for n in needed(made)]
        copied = check(doc(*made["content"], *with_new_ids(made["content"])))
        assert notes_in(copied) == notes_in(made, made)
        assert photos_in(copied) == photos_in(made, made)
        assert said_by_tags(copied) == said_by_tags(made) * 2
        headings = [b["attrs"]["id"] for b in made["content"] if b["type"] == "heading"]
        if headings:
            heading_id = rng.choice(headings)
            rest, blocks = take(made, heading_id)
            check(rest)
            end = made["content"].index(blocks[0]) + len(blocks)
            after = made["content"][end]["attrs"]["id"] if end < len(made["content"]) else None
            if rest != EMPTY:
                assert put(rest, blocks, after, moved=True) == made
            other = random_text(rng, "y", rng.randrange(1, 6))
            places = [b["attrs"]["id"] for b in other["content"] if b["type"] == "heading"]
            joined = check(put(other, blocks, rng.choice([None, *places])))
            assert count_words(rest) + count_words(joined) == count_words(made) + count_words(other)
            assert notes_in(rest, joined) == notes_in(made, other)
            assert photos_in(rest, joined) == photos_in(made, other)
            taken = said_by_tags(doc(*blocks))
            assert sorted(said_by_tags(joined)) == sorted([*said_by_tags(other), *taken])
            # Put where it is already, as after a restore, nothing shares an id either.
            twice = check(put(made, blocks, None))
            assert notes_in(twice) == notes_in(made, doc(*blocks))
            assert photos_in(twice) == photos_in(made, doc(*blocks))
            moved += 1
        assert made == kept
    assert moved > 200


def with_suggestions(rng: random.Random, made: Doc) -> Doc:
    """The text with a suggestion on some of its texts, each on one or two."""
    result = copy.deepcopy(made)

    def add(line: list[Any]) -> None:
        texts = [one for one in line if one["type"] == "text"]
        while texts:
            some, texts = texts[: (many := rng.randint(1, 2))], texts[many:]
            if rng.random() < 0.6:
                was = "".join(one["text"] for one in some)
                id_ = "s" + "".join(rng.choices("abcdefgh0123456789", k=11))
                for one in some:
                    one["marks"] = [*one.get("marks", []), suggested(was, "new", id_=id_)]

    def walk(node: Any) -> None:
        line = node.get("content", [])
        if node["type"] in ("paragraph", "heading"):
            add(line)
        for child in line:
            walk(child)
        if node["type"] == "footnote":
            for part in node["attrs"]["parts"]:
                add(part.get("content", []))

    walk(result)
    return check(result)


def test_random_texts_keep_every_suggestion() -> None:
    rng = random.Random(20261230)
    moved = 0
    for _ in range(300):
        plain = random_text(rng, "x", rng.randrange(1, 12))
        made = with_suggestions(rng, plain)
        assert count_words(made) == count_words(plain)
        assert marks(made) == marks(plain)
        assert without_private(made) == without_private(plain)
        many = suggestions(made)
        assert suggestions(doc(*with_new_ids(made["content"]))) == many
        headings = [b["attrs"]["id"] for b in made["content"] if b["type"] == "heading"]
        if headings and many:
            rest, blocks = take(made, rng.choice(headings))
            other = with_suggestions(rng, random_text(rng, "y", rng.randrange(1, 6)))
            joined = check(put(other, blocks, None))
            assert suggestions(rest) + suggestions(joined) == many + suggestions(other)
            assert suggestions(check(put(made, blocks, None))) == many + suggestions(doc(*blocks))
            moved += 1
    assert moved > 100
