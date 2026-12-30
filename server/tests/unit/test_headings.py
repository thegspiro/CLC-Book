"""A heading in a text that becomes the title of a piece, and the way back."""

import copy
from typing import Any

import pytest

from clcbook.writing.document import EMPTY, check, count_words, footnotes, marks, tags, take
from clcbook.writing.headings import (
    DEFAULT_TITLE,
    fold,
    from_heading,
    rename,
    title_of,
    to_heading,
)
from tests.unit.test_document import (
    A,
    B,
    C,
    doc,
    footnote,
    h,
    marked,
    needs,
    node,
    p,
    private,
    section_mark,
    source,
    stop,
    tag,
    text,
    titled,
    words,
)

BOLD = {"type": "bold"}


def kinds(made: dict[str, Any]) -> list[tuple[str, str, str]]:
    return [(mark.id, mark.kind, mark.note) for mark in marks(made)]


def test_title_of() -> None:
    assert title_of("  One\ttwo\x07 \x85") == ("One two", True)
    assert title_of(" \t") == (DEFAULT_TITLE, True)
    assert title_of("x" * 300) == ("x" * 300, True)
    assert title_of("x" * 301) == ("x" * 300, False)


def test_a_section_becomes_a_piece_and_a_section_again() -> None:
    blocks = [h(1, A, "One", note="plan"), p("a"), h(2, B, "Two", status="done"), p("b")]
    given = copy.deepcopy(blocks)
    made = from_heading(blocks)
    assert blocks == given
    assert (made.title, made.status, made.note) == ("One", "drafting", "plan")
    assert made.text == doc(p("a"), h(1, B, "Two", status="done"), p("b"))
    assert to_heading(made.title, made.status, made.note, made.text, 1, A) == blocks


def test_only_the_topics_of_the_first_heading_become_sections() -> None:
    blocks = [h(1, A), h(2, B), h(1, C), h(2, "d" * 12)]
    levels = [b["attrs"]["level"] for b in from_heading(blocks).text["content"]]
    assert levels == [1, 1, 2]


def test_a_section_with_nothing_under_it_becomes_an_empty_piece() -> None:
    assert from_heading([h(1, A)]).text == EMPTY
    assert from_heading([h(1, A, title="")]).title == DEFAULT_TITLE


def test_a_long_heading_stays_whole_and_comes_back() -> None:
    long = "word " * 80 + "end"
    heading = h(1, A, "")
    heading["content"] = [text(long, BOLD)]
    made = from_heading([heading, p("a")])
    assert made.title == long[:300].strip()
    assert made.text == doc(p(text(long, BOLD)), p("a"))
    assert to_heading(made.title, made.status, made.note, made.text, 1, A) == [heading, p("a")]


def test_marks_on_a_heading_go_to_the_first_paragraph() -> None:
    like, again = private("like", "1" * 12, "good"), private("reEdit", "2" * 12)
    heading = h(1, A, "", marks=[section_mark("comeBack", "3" * 12, "whole")])
    heading["content"] = [text("One", like, again), stop("4" * 12, "date")]
    made = from_heading([heading, p(), p("a", text("b", private("like", "5" * 12))), p("c")])
    check(made.text)
    assert made.title == "One"
    assert sorted(kinds(made.text)) == [
        ("1" * 12, "like", "good"),
        ("2" * 12, "reEdit", ""),
        ("3" * 12, "comeBack", "whole"),
        ("4" * 12, "comeBack", "date"),
        ("5" * 12, "like", ""),
    ]
    assert count_words(made.text) == 2


def test_a_mark_with_no_words_to_stand_on_becomes_a_stop() -> None:
    heading = h(1, A, marks=[section_mark("like", "1" * 12, "keep"), section_mark("reEdit", B)])
    made = from_heading([heading, h(2, C)])
    check(made.text)
    assert sorted(kinds(made.text)) == [("1" * 12, "comeBack", "keep"), (B, "comeBack", "")]


def test_a_mark_that_runs_on_from_the_heading_is_not_added_twice() -> None:
    like = private("like", "1" * 12)
    heading = h(1, A, "")
    heading["content"] = [text("One", like)]
    body = [p("a"), p(text("b", like))]
    assert from_heading([heading, *body]).text == doc(*body)


def test_rename_keeps_the_marks() -> None:
    heading = h(1, A, "", marks=[section_mark("comeBack", "3" * 12)])
    heading["content"] = [
        text("One", BOLD, private("like", "1" * 12, "x")),
        text("Two", private("like", "2" * 12, "y")),
        stop("4" * 12, "z"),
    ]
    made = check(rename(doc(p("a"), heading), A, "New"))
    found = made["content"][1]
    assert [n["text"] for n in found["content"] if n["type"] == "text"] == ["New"]
    assert found["attrs"] == heading["attrs"]
    assert {m[2] for m in kinds(made)} == {"", "x", "y", "z"}


def noted(*more: Any) -> dict[str, Any]:
    """A heading with a footnote, a source needed, and a stop among its words."""
    heading = h(1, A, "")
    heading["content"] = [text("One", *more), FIRST, text(" two"), SECOND, stop("4" * 12, "z")]
    return heading


FIRST = marked(footnote(source(3), "why"), BOLD)
SECOND = needs(note="look")


def test_notes_in_a_heading_go_to_the_first_paragraph_under_it() -> None:
    body = [node("blockquote", p("a", footnote("own", note_id="5" * 12))), p("b"), h(2, B)]
    made = from_heading([noted(), *body])
    assert made.title == "One two"
    first = check(made.text)["content"][0]["content"][0]
    assert first == p(stop("4" * 12, "z"), FIRST, SECOND, "a", footnote("own", note_id="5" * 12))
    alone = from_heading([noted(private("like", "1" * 12)), h(2, B)]).text
    assert check(alone)["content"][0]["content"][-2:] == [FIRST, SECOND]


@pytest.mark.parametrize("between", [[], [node("sceneBreak")]])
def test_notes_in_a_heading_never_go_under_another(between: list[Any]) -> None:
    mill, wheel = h(1, A, "Mill"), h(2, B, "Wheel")
    mill["content"].append(footnote("one", note_id="1" * 12))
    wheel["content"].append(footnote("two", note_id="2" * 12))
    blocks = [mill, *between, wheel, p("The wheel.", footnote("three", note_id="3" * 12))]
    made = from_heading(blocks)
    rest = check(made.text)["content"]
    assert rest[0] == p(footnote("one", note_id="1" * 12))
    assert rest[1:] == [*between, wheel | {"attrs": wheel["attrs"] | {"level": 1}}, blocks[-1]]
    back = doc(*to_heading(made.title, made.status, made.note, made.text, 1, A))
    assert footnotes(back) == footnotes(made.text) == footnotes(doc(*blocks))


def test_a_mark_on_words_and_a_note_is_on_words_again() -> None:
    like = private("like", "1" * 12, "good")
    heading = h(1, A, "")
    note = marked(footnote("x"), like)
    heading["content"] = [text("One", like), note]
    assert check(from_heading([heading, p("a"), p("b")]).text) == doc(
        p(note, text("a", like)), p("b")
    )
    renamed = rename(doc(heading, p("a")), A, "New")
    assert check(renamed)["content"][0]["content"] == [text("New", like), note]
    # With no words under that heading it stays on the note alone, and is not twice.
    for rest in ([], [h(1, B), p("b")]):
        assert check(from_heading([heading, *rest]).text) == doc(p(note), *rest)
    # And where it runs on into the text, nothing is added.
    body = [p("a"), p(text("b", like))]
    assert check(from_heading([heading, *body]).text) == doc(p(note, "a"), body[1])


def test_a_stop_with_the_id_of_a_mark_on_a_note_stays() -> None:
    heading = h(1, A, "")
    note = marked(footnote("x"), private("comeBack", "1" * 12, "z"))
    heading["content"] = [text("One"), note, stop("1" * 12, "z")]
    made = check(from_heading([heading, p("a")]).text)
    assert made == doc(p(stop("1" * 12, "z"), note, "a"))


def test_a_mark_on_a_note_goes_along_with_it() -> None:
    heading = h(1, A, "")
    note = marked(footnote("x"), private("reEdit", "1" * 12, "why"))
    heading["content"] = [text("One"), note]
    assert check(from_heading([heading, p("a")]).text) == doc(p(note, "a"))


def test_the_notes_of_a_long_heading_are_not_doubled() -> None:
    heading = noted()
    heading["content"][0]["text"] = "word " * 80
    made = from_heading([heading, p("a")])
    assert check(made.text) == doc(p(*heading["content"]), p("a"))
    assert to_heading(made.title, made.status, made.note, made.text, 1, A) == [heading, p("a")]


def test_rename_keeps_the_notes_after_the_new_name() -> None:
    made = check(rename(doc(noted(), p("a")), A, "New"))
    assert made["content"][0]["content"] == [stop("4" * 12, "z"), text("New"), FIRST, SECOND]


def test_fold_keeps_the_notes_of_the_topic() -> None:
    topic = noted()
    topic["attrs"] |= {"level": 2, "id": B}
    joined = check(fold(doc(h(1, A), topic, p("b")), B))
    assert joined == doc(h(1, A), p(*topic["content"]), p("b"))


def test_fold_joins_a_topic_to_what_is_before_it() -> None:
    made = doc(
        h(1, A, note="first"),
        p("a"),
        h(2, B, "Two", note="second", marks=[section_mark("like", "1" * 12, "x")]),
        p("b"),
    )
    joined = check(fold(made, B))
    assert joined == doc(
        h(1, A, note="first\nsecond"),
        p("a"),
        p(text("Two", private("like", "1" * 12, "x"))),
        p("b"),
    )
    assert count_words(joined) == count_words(made)


def test_a_piece_with_marked_breaks_goes_there_and_back() -> None:
    blocks = [h(1, A), p(marked(node("hardBreak"), private("like"))), p("b")]
    made = from_heading(blocks)
    assert to_heading(made.title, made.status, made.note, made.text, 1, A) == blocks


@pytest.mark.parametrize("level", [1, 2])
def test_to_heading_at_either_level(level: int) -> None:
    blocks = to_heading("One", "done", "n", doc(p("a")), level, A)
    assert (
        take(check(doc(*blocks)), A)[1]
        == blocks
        == [h(level, A, "One", status="done", note="n"), p("a")]
    )


def test_tags_on_a_heading_go_to_the_first_paragraph() -> None:
    bold = text(" Mill", BOLD, tag("1" * 12, 1), tag("2" * 12, 2))
    heading = titled(1, A, text("Avery", tag("1" * 12, 1)), bold)
    own = tag("3" * 12, 3, "own")
    made = from_heading([heading, p(), p("a", text("b", own)), p("c")])
    assert made.title == "Avery Mill"
    assert check(made.text) == doc(
        p(),
        p(
            text("a", tag("1" * 12, 1), tag("2" * 12, 2)),
            text("b", own, tag("1" * 12, 1), tag("2" * 12, 2)),
        ),
        p("c"),
    )
    renamed = check(rename(doc(heading, p("a")), A, "New"))
    assert renamed["content"][0]["content"] == [text("New", tag("1" * 12, 1), tag("2" * 12, 2))]


def test_a_tag_that_runs_on_from_the_heading_is_not_added_twice() -> None:
    body = [p("a"), p(text("b", tag()))]
    assert from_heading([titled(1, A, text("One", tag())), *body]).text == doc(*body)


def test_a_tag_on_a_title_with_no_words_under_it_goes() -> None:
    """There is nothing that it could be about, and a text never gets words of its own."""
    heading = titled(1, A, text("One", tag()))
    assert from_heading([heading]).text == EMPTY
    assert from_heading([heading, p(), h(2, B, "")]).text == doc(p(), h(1, B, ""))


def test_words_never_get_more_tags_than_they_may_have() -> None:
    many = [tag(f"{n:012d}", n + 1) for n in range(21)]
    heading = titled(1, A, text("One", *many[:20]), text("two", many[20]))
    made = check(from_heading([heading, p("a"), p("b")]).text)
    assert made == doc(p(text("a", *many[:20])), p(text("b", many[20])))
    assert len(tags(check(rename(doc(heading), A, "New")))) == 20


def test_tags_on_and_in_the_notes_of_a_heading_go_along() -> None:
    note = marked(footnote(words(text("why", tag("1" * 12)))), tag("2" * 12))
    heading = titled(1, A, "One", note)
    made = check(from_heading([heading, p("a")]).text)
    assert made == doc(p(note, "a"))
    assert check(rename(doc(heading), A, "New"))["content"][0]["content"] == [text("New"), note]


def test_a_tag_may_have_the_id_of_a_private_mark() -> None:
    like, own = private("like", A, "good"), tag(A)
    heading = titled(1, A, text("One", like), text("two", own), stop(B, "z"), text("x", tag(B)))
    made = check(from_heading([heading, p("a")]).text)
    assert sorted(kinds(made)) == [(A, "like", "good"), (B, "comeBack", "z")]
    assert sorted(one.id for one in tags(made)) == [A, B]


def test_fold_and_a_long_heading_keep_their_tags() -> None:
    topic = titled(2, B, text("Two", tag()), " mills")
    assert check(fold(doc(h(1, A), topic, p("b")), B)) == doc(h(1, A), p(*topic["content"]), p("b"))
    long = titled(1, A, text("word " * 80, tag()), "end")
    made = from_heading([long, p("a")])
    assert check(made.text) == doc(p(*long["content"]), p("a"))
    assert to_heading(made.title, made.status, made.note, made.text, 1, A) == [long, p("a")]
