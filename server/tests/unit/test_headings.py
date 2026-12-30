"""A heading in a text that becomes the title of a piece, and the way back."""

import copy
from typing import Any

import pytest

from clcbook.writing.document import (
    EMPTY,
    check,
    count_words,
    footnotes,
    marks,
    suggestions,
    tags,
    take,
)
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
    photo,
    photos_in,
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

BOLD = {"type": "bold"}


def kinds(made: dict[str, Any]) -> list[tuple[str, str, str]]:
    return [(mark.id, mark.kind, mark.note) for mark in marks(made)]


def test_title_of() -> None:
    assert title_of("  One\ttwo\x07 \x85") == ("One two", True)
    assert title_of(" \t") == (DEFAULT_TITLE, True)
    assert title_of("x" * 300) == ("x" * 300, True)
    assert title_of("x" * 301) == ("x" * 300, False)


def test_photos_go_along_when_a_section_becomes_a_piece_and_back() -> None:
    blocks = [h(1, A, "One"), photo(3), h(2, B, "Two"), photo(4, "k" * 12)]
    made = from_heading(blocks)
    check(made.text)
    assert made.text == doc(photo(3), h(1, B, "Two"), photo(4, "k" * 12))
    assert to_heading(made.title, made.status, made.note, made.text, 1, A) == blocks
    # A piece that is nothing but a photo stays one, and is told by no paragraph.
    alone = from_heading([h(1, A, "One"), photo(3)])
    assert alone.text == doc(photo(3))
    # What a heading had goes before the photo, as there is no paragraph to take it.
    noted = from_heading([titled(1, A, "One", footnote("a")), photo(3)])
    assert noted.text == doc(p(footnote("a")), photo(3))
    folded = fold(doc(h(1, A, "One"), photo(3), h(2, B, "Two"), photo(4, "k" * 12)), B)
    assert photos_in(check(folded)) == [3, 4]
    assert [block["type"] for block in folded["content"]] == [
        *("heading", "photo", "paragraph", "photo")
    ]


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


def under(heading: dict[str, Any], *blocks: Any) -> list[Any]:
    """What is in the piece that this heading and the blocks under it become."""
    content: list[Any] = check(from_heading([heading, *blocks]).text)["content"]
    return content


ONE, TWO = tag("1" * 12, 1), tag("2" * 12, 2, "mill")


def test_a_tag_on_a_heading_goes_to_the_same_words_under_it() -> None:
    heading = titled(1, A, text("Avery", ONE), text(" Mill", BOLD, ONE, TWO))
    own = tag("3" * 12, 3, "own")
    assert under(heading, p(), p("The Mill of ", text("Avery Mill", own), "."), p("Mill")) == [
        p(),
        p(
            "The ",
            text("Mill", TWO),
            " of ",
            text("Avery Mill", own, ONE),
            ".",
        ),
        p("Mill"),
    ]
    # Over what looks otherwise, a break, and a note.
    note = footnote("x")
    line = p("At ", text("Ave", BOLD), "ry", node("hardBreak"), note, "Mill's end")
    assert under(titled(1, A, text("Avery Mill", ONE)), line) == [
        p(
            "At ",
            text("Ave", BOLD, ONE),
            text("ry", ONE),
            marked(node("hardBreak"), ONE),
            marked(note, ONE),
            text("Mill", ONE),
            "'s end",
        )
    ]


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        # Only as whole words, and as they are written.
        (p("Annual of Anniversary"), p(text("Annual", ONE), " of Anniversary")),
        (p("The ann"), p(text("The", ONE), " ann")),
        (p("Joann, Ann\u0301 and Ann"), p("Joann, Ann\u0301 and ", text("Ann", ONE))),
        # The first word as they are counted.
        (p(" \u2014 ", text("It", BOLD), "s end"),
         p(" \u2014 ", text("It", BOLD, ONE), text("s", ONE), " end")),
        (p("1901\u20131905 was"), p(text("1901\u20131905", ONE), " was")),
        (p("one\u2014two"), p(text("one", ONE), "\u2014two")),
    ],
)  # fmt: skip
def test_what_a_tag_on_a_heading_is_put_on(line: Any, expected: Any) -> None:
    kept = copy.deepcopy(line)
    assert under(titled(1, A, text("Ann", ONE)), p(" \u2014 "), line, p("Ann")) == [
        p(" \u2014 "),
        expected,
        p("Ann"),
    ]
    assert line == kept


def test_a_tag_in_several_places_of_a_heading() -> None:
    heading = titled(1, A, text("Ann", ONE), " and ", text("Bea", ONE), " and ", text("Ann", ONE))
    assert under(heading, p("When Bea met Ann, Ann left")) == [
        p("When ", text("Bea", ONE), " met ", text("Ann", ONE), ", Ann left")
    ]
    assert under(heading, p("When Bea left")) == [p("When ", text("Bea", ONE), " left")]


def test_rename_keeps_a_tag_on_its_words_if_they_stay() -> None:
    heading = titled(1, A, text("Avery", ONE), text("'s", TWO), " barn")

    def renamed(title: str) -> list[Any]:
        content: list[Any] = check(rename(doc(heading, p("Avery")), A, title))["content"]
        assert content[1] == p("Avery")
        return list(content[0]["content"])

    assert renamed("The mill of Avery") == [
        text("The mill of ", TWO),
        text("Avery", ONE, TWO),
    ]
    assert renamed("New mill") == [text("New mill", ONE, TWO)]
    like = titled(1, A, text("Avery", private("like"), ONE), " barn")
    assert check(rename(doc(like), A, "Avery mill"))["content"][0]["content"] == [
        text("Avery", private("like"), ONE),
        text(" mill", private("like")),
    ]


@pytest.mark.parametrize("is_long_first", [True, False])
def test_a_tag_on_a_name_and_on_a_part_of_it_is_put_on_no_word_twice(is_long_first: bool) -> None:
    runs = ["Ann Lee", "Ann"] if is_long_first else ["Ann", "Ann Lee"]
    heading = titled(1, A, text(runs[0], ONE), " and ", text(runs[1], ONE))
    assert under(heading, p("Then Ann Lee came")) == [p("Then ", text("Ann Lee", ONE), " came")]
    assert under(heading, p("Ann Lee, not Ann")) == [
        p(text("Ann Lee", ONE), ", not ", text("Ann", ONE))
    ]
    assert under(heading, p("Ann, not Ann Lee")) == [
        p(text("Ann", ONE), ", not ", text("Ann Lee", ONE))
    ]
    made = check(rename(doc(heading), A, "The barn of Ann Lee"))
    assert made["content"][0]["content"] == [
        text("The barn of "),
        text("Ann Lee", ONE),
    ]


def test_a_tag_that_runs_on_from_the_heading_is_not_added_twice() -> None:
    body = [p("a"), p(text("b", tag()))]
    assert from_heading([titled(1, A, text("One", tag())), *body]).text == doc(*body)


def test_with_no_words_in_a_paragraph_a_tag_goes_to_a_heading_under_it() -> None:
    heading = titled(1, A, text("One", ONE))
    assert under(heading, p(), h(2, B, ""), titled(2, C, "Two mills"), h(1, "d" * 12, "One")) == [
        p(),
        h(1, B, ""),
        titled(1, C, text("Two", ONE), " mills"),
        h(1, "d" * 12, "One"),
    ]
    assert under(heading, titled(2, B, "Number One")) == [titled(1, B, "Number ", text("One", ONE))]


def test_with_no_words_at_all_a_tag_stands_on_a_stop() -> None:
    heading = titled(1, A, text("One", ONE), text(" two", TWO))
    for rest in ([], [p(), h(2, B, "")], [node("sceneBreak"), h(2, B, "")]):
        made = from_heading([heading, *rest])
        found = [n for b in check(made.text)["content"] for n in b.get("content", [])]
        [[_, kind, note]] = kinds(made.text)
        assert (kind, note) == ("comeBack", "")
        assert found == [marked(stop(kinds(made.text)[0][0]), ONE, TWO)]
        assert [(one.id, one.excerpt) for one in tags(made.text)] == [
            ("1" * 12, ""),
            ("2" * 12, ""),
        ]
        assert count_words(made.text) == 0


def test_words_never_get_more_tags_than_they_may_have() -> None:
    many = [tag(f"{n:012d}", n + 1) for n in range(21)]
    heading = titled(1, A, text("One", *many[:20]), text("two", many[20]))
    assert under(heading, p("a b"), p("c")) == [
        p(text("a", *many[:20]), " ", text("b", many[20])),
        p("c"),
    ]
    assert under(heading, p("a"), p("b")) == [p(text("a", *many[:20])), p(text("b", many[20]))]
    # And none goes: what a title or a text has no room for stands on a stop before it.
    for made in (
        check(rename(doc(heading), A, "New")),
        check(from_heading([heading, p("a")]).text),
    ):
        first, second = made["content"][0]["content"]
        assert (first["type"], first["marks"]) == ("stop", [many[20]])
        assert second["marks"] == many[:20]
    many = [tag(f"{n:012d}", n + 1) for n in range(45)]
    parts = [text(f"n{at} ", *many[at : at + 15]) for at in (0, 15, 30)]
    made = check(from_heading([titled(1, A, *parts)]).text)
    assert [len(stop_["marks"]) for stop_ in made["content"][0]["content"]] == [5, 20, 20]
    assert len(tags(made)) == 45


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


def test_suggestions_stay_when_a_section_becomes_a_piece_and_a_section_again() -> None:
    def teh(number: str) -> dict[str, Any]:
        return text("teh", suggested("teh", "the", id_=number * 12))

    long = "a long title " * 25
    note = footnote(words("By ", teh("4")))
    blocks = check(
        doc(
            h(1, A, "Title"),
            p("x ", teh("1")),
            h(2, B, "Topic"),
            p(teh("2"), note),
        )
    )["content"]
    whole = from_heading(blocks)
    assert suggestions(whole.text) == 3
    back = to_heading(whole.title, whole.status, whole.note, whole.text, 1, C)
    assert suggestions(check(doc(*back))) == 3
    assert suggestions(check(fold(doc(*back), B))) == 3

    heading = h(1, A, "")
    heading["content"] = [text(long), teh("5")]
    whole = from_heading([heading, p("x")])
    assert suggestions(check(whole.text)) == 1
    assert suggestions(doc(*to_heading(whole.title, "ready", "", whole.text, 1, C))) == 1


def test_a_tag_of_a_heading_may_stand_on_a_part_of_suggested_words() -> None:
    mark = suggested("teh mill", "the mill")
    made = check(
        from_heading([titled(1, A, text("mill", ONE)), p("At ", text("teh mill", mark))]).text
    )
    assert made == doc(p("At ", text("teh ", mark), text("mill", mark, ONE)))
    assert suggestions(made) == 1
