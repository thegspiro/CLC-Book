"""Finding words in a text, and replacing them."""

import random
import time
from typing import Any

import pytest

from clcbook.writing.document import check, suggestions, tags, without_private
from clcbook.writing.find import NothingLeftError, Query, becomes, comes_off, find, replace
from tests.unit.test_document import (
    A,
    M,
    T,
    U,
    doc,
    footnote,
    h,
    needs,
    node,
    p,
    photo,
    private,
    source,
    stop,
    suggested,
    tag,
    text,
    words,
)

BOLD = {"type": "bold"}


def said(query: Query, *blocks: Any, title: str = "") -> list[str]:
    return [match.words for match in find(query, title, check(doc(*blocks)))]


@pytest.mark.parametrize(
    ("words", "line", "found"),
    [
        ("hall", "The Hall, a hallway", ["Hall", "hall"]),
        ("zoe", "Zoë and Zoe\u0308 and ZOE", ["Zoë", "Zoe\u0308", "ZOE"]),
        ("Zoë", "Zoe", ["Zoe"]),
        ("the church's", "the church\u2019s roof", ["the church\u2019s"]),
        ('"yes"', "\u201cYes\u201d", ["\u201cYes\u201d"]),
        ("1977-1980", "in 1977\u20131980", ["1977\u20131980"]),
        ("rented hall", "a rented\u00a0hall", ["rented\u00a0hall"]),
        ("strasse", "Straße", ["Straße"]),
        ("s", "ß", ["ß"]),
        ("aa", "aaaaa", ["aa", "aa"]),
        (" hall ", "the hall.", ["hall"]),
        (" ", "a b", []),
        ("a.c", "abc a.c", ["a.c"]),
        ("piano", "\U0001f3b9 piano", ["piano"]),
    ],
)
def test_what_counts_as_the_same(words: str, line: str, found: list[str]) -> None:
    assert said(Query(words), p(line)) == found


def test_capitals_and_whole_words_if_they_are_asked_for() -> None:
    line = p("Ann, ann, Anniversary, Joann, Ann\u2019s, Zoë-Ann")
    assert len(said(Query("ann"), line)) == 6
    assert said(Query("Ann", match_case=True), line) == ["Ann", "Ann", "Ann", "Ann"]
    assert said(Query("ann", whole_words=True), line) == ["Ann", "ann", "Ann", "Ann"]


def test_where_it_looks_and_in_which_order() -> None:
    text_ = check(
        doc(
            p("x one", footnote("x two", source(prefix="x three ", suffix=" x four")), " x five"),
            h(1, A, "x six", note="x hidden"),
            node("bulletList", node("listItem", p("x seven", needs(note="x hidden")))),
            p(text("no", private("comeBack", note="x hidden")), stop("s" * 12, "x hidden")),
        )
    )
    found = find(Query("x", whole_words=True), "x zero", text_)
    lines = [(match.line.where, match.after, match.line.section_id) for match in found]
    assert lines == [
        ("title", " zero", None),
        ("text", " one x five", None),
        ("text", " five", None),
        ("footnote", " two", None),
        ("footnote", " three ", None),
        ("footnote", " four", None),
        ("title", " six", A),
        ("text", " seven", A),
    ]
    assert [match.line.block for match in found] == [None, 0, 0, None, None, None, 1, 2]


def test_the_caption_of_a_photo_is_not_looked_through_and_the_blocks_keep_their_numbers() -> None:
    caption = [text("The hall")]
    made = check(doc(p("a hall"), photo(caption=caption), p("the hall")))
    found = find(Query("hall"), "", made)
    assert [match.line.block for match in found] == [0, 1]
    _, now = replace(Query("hall"), "room", "", made, [0, 1])
    assert now == doc(p("a room"), photo(caption=caption), p("the room"))


def test_a_match_goes_through_looks_notes_and_line_breaks() -> None:
    line = p("a ren", text("ted", BOLD), footnote("n"), node("hardBreak"), "hall")
    (match,) = find(Query("rented hall"), "", check(doc(line)))
    assert match.words == "rented hall"
    assert match.place() == (2, 13)


def test_places_are_counted_as_the_browser_does() -> None:
    (match,) = find(Query("b"), "", check(doc(p("\U0001f3b9\U0001f3b9b"))))
    assert match.place() == (4, 5)


def test_a_long_line_is_shown_only_around_the_match() -> None:
    (match,) = find(Query("here"), "", check(doc(p("word " * 50 + "here" + " word" * 50))))
    assert match.before.startswith("\u2026word") and len(match.before) <= 61
    assert match.after.endswith("word\u2026") and len(match.after) <= 61


def test_only_the_chosen_ones_are_replaced() -> None:
    before = check(doc(p("hall Hall HALL hall")))
    title, after = replace(Query("hall"), "big room", "The Hall", before, [0, 2, 3])
    assert title == "The Big room"
    assert after == doc(p("hall Big room BIG ROOM hall"))
    assert before == doc(p("hall Hall HALL hall"))
    with pytest.raises(IndexError):
        replace(Query("hall"), "x", "", before, [4])


@pytest.mark.parametrize(
    ("sought", "old", "new", "result"),
    [
        ("hall", "Hall", "room", "Room"),
        ("Hall", "Hall", "room", "room"),
        ("Hall", "hall", "Room", "Room"),
        ("hall", "HALL", "room", "ROOM"),
        ("c.j.", "C.J.", "Charles", "CHARLES"),
        ("C.J.", "C.J.", "Charles", "Charles"),
        ("a", "A", "one", "One"),
        ("hall", "Hall", "", ""),
    ],
)
def test_capitals_of_what_is_replaced(sought: str, old: str, new: str, result: str) -> None:
    assert becomes(Query(sought), old, new) == result
    assert becomes(Query(sought, match_case=True), old, new) == new


def test_looks_marks_and_notes_stay_around_what_is_replaced() -> None:
    mark = private("reEdit")
    line = p("a ren", text("ted", BOLD, mark), footnote("n"), node("hardBreak"), "hall now")
    _, after = replace(Query("rented hall"), "borrowed", "", check(doc(line)), [0])
    assert after == doc(p("a borrowed", footnote("n"), " now"))
    line = p(text("old hall", BOLD, mark), " here")
    _, after = replace(Query("hall"), "room", "", check(doc(line)), [0])
    assert after == doc(p(text("old room", BOLD, mark), " here"))


def test_neighbors_that_look_the_same_become_one() -> None:
    line = p("a ", text("b", BOLD), " c")
    _, after = replace(Query("b "), "", "", check(doc(line)), [0])
    assert after == doc(p("a  c"))


AVERY = tag(T)
TOM = tag(U, 13)


def swapped(sought: str, new: str, *blocks: Any, chosen: list[int] | None = None) -> Any:
    """After replacing the chosen ones, or all. What was said to come off has to be what did."""
    before = check(doc(*blocks))
    query = Query(sought)
    found = find(query, "", before)
    picked = [*range(len(found))] if chosen is None else chosen
    _, after = replace(query, new, "", before, picked)
    assert after is not None and check(after) == after
    said_ = comes_off(before, found, new)
    for kind, read in (("tag", tag_ids), ("private", private_ids)):
        where: dict[str, set[int]] = {}
        for number, one in enumerate(said_):
            for mark_id in getattr(one, "tags" if kind == "tag" else "marks"):
                where.setdefault(mark_id, set()).add(number)
        off = {mark_id for mark_id, numbers in where.items() if numbers <= set(picked)}
        assert read(before) - read(after) == off
    return after


def tag_ids(made: Any) -> set[str]:
    return {one.id for one in tags(made)}


def private_ids(made: Any) -> set[str]:
    return {
        mark["attrs"]["id"]
        for block in made["content"]
        for child in block.get("content", [])
        for mark in child.get("marks", [])
        if mark["type"] in ("comeBack", "reEdit", "like")
    }


@pytest.mark.parametrize(
    ("sought", "new", "line", "after"),
    [
        # All of its words: the tag goes. So it does for another spelling, as nobody can tell.
        ("Avery", "Baker", ["Then ", text("Avery", AVERY), " came"], ["Then Baker came"]),
        ("Avery", "", ["Then ", text("Avery", AVERY), " came"], ["Then  came"]),
        ("Avery", "Baker", [text("Avery\u2019s", AVERY), " piano"], ["Baker\u2019s piano"]),
        ("Avery", "Baker", [text("(Avery),", AVERY), " he"], ["(Baker), he"]),
        ("Avery", "Baker", [text("Av", AVERY, BOLD), text("ery", AVERY)], [text("Baker", BOLD)]),
        # Together they are all of it.
        ("Avery", "Baker", [text("Avery Avery", AVERY)], ["Baker Baker"]),
        # A part of its words: it stays, on the new ones too.
        ("Thomas", "Tom", [text("Thomas Avery", AVERY)], [text("Tom Avery", AVERY)]),
        ("Avery", "Baker", [text("Averyville", AVERY)], [text("Bakerville", AVERY)]),
        ("mas Av", "m O", [text("Thomas Avery", AVERY)], [text("Thom Oery", AVERY)]),
        # Across its edge the new words are outside.
        ("Mr. Avery", "Dr. Baker", ["Then Mr. ", text("Avery", AVERY), " came"],
         ["Then Dr. Baker came"]),
        ("Avery came", "Baker went away", [text("Avery", AVERY), " came home"],
         ["Baker went away home"]),
        ("Avery came", "He left", [text("Thomas Avery", AVERY), " came home"],
         [text("Thomas ", AVERY), "He left home"]),
        ("Mr. Thomas", "Dr. T.", ["Mr. ", text("Thomas Avery", AVERY)],
         ["Dr. T.", text(" Avery", AVERY)]),
        ("Ruth and Tom", "They", [text("Ruth", AVERY), " and ", text("Tom", TOM), " sang"],
         ["They sang"]),
        # Of two on the same words each goes by itself.
        ("Avery", "Baker", [text("Thomas ", TOM), text("Avery", TOM, AVERY)],
         [text("Thomas Baker", TOM)]),
    ],
)  # fmt: skip
def test_tags_when_words_are_replaced(
    sought: str, new: str, line: list[Any], after: list[Any]
) -> None:
    assert swapped(sought, new, p(*line)) == doc(p(*after))
    # The same in a footnote.
    note = footnote(words(*after))
    assert swapped(sought, new, p("x", footnote(words(*line)))) == doc(p("x", note))


def test_a_tag_stays_until_all_of_its_words_are_replaced() -> None:
    line = p(text("Avery, Avery", AVERY))
    assert swapped("Avery", "Baker", line, chosen=[1]) == doc(p(text("Avery, Baker", AVERY)))


def test_a_tag_on_a_passage_stays_when_one_paragraph_of_it_is_replaced() -> None:
    before = [p("Then ", text("Avery", AVERY)), p(text("came home", AVERY), " late")]
    assert swapped("Avery", "Baker", *before) == doc(p("Then ", text("Baker", AVERY)), before[1])
    assert swapped("then avery", "Baker", *before) == doc(p("Baker"), before[1])


def test_a_tag_goes_from_what_is_not_a_word_too() -> None:
    note = footnote("n") | {"marks": [AVERY]}
    line = p(text("Thomas", AVERY), note, text(" Avery", AVERY), " came")
    assert swapped("Thomas Avery", "He", line) == doc(p("He", footnote("n"), " came"))
    within = p("x", footnote(words(text("Avery", AVERY)), source(), words(text(" came", AVERY))))
    after = p("x", footnote(words(text("Baker", AVERY)), source(), words(text(" came", AVERY))))
    assert swapped("Avery", "Baker", within) == doc(after)


def test_a_private_mark_does_not_grow_over_words_that_had_none() -> None:
    mark = private("reEdit", note="who?")
    whole = p("Then ", text("Avery", mark), " came")
    assert swapped("Avery", "Baker", whole) == doc(p("Then ", text("Baker", mark), " came"))
    assert swapped("Avery came", "He left", whole) == doc(p("Then He left"))
    part = p(text("Then Avery", mark), " came")
    assert swapped("Avery came", "he left", part) == doc(p(text("Then ", mark), "he left"))
    assert private_ids(swapped("Avery", "", whole)) == set()
    assert private_ids(doc(whole)) == {M}


def test_marks_and_tags_at_random_come_off_as_it_was_said() -> None:
    rng = random.Random(5)
    for _ in range(400):
        blocks = []
        for _ in range(2):
            line = []
            for _ in range(rng.randint(1, 5)):
                on = [one for one in (AVERY, TOM, private("reEdit"), BOLD) if rng.random() < 0.3]
                line.append(text(rng.choice(["a b", "a", " b", "b\u2019s ", ", a"]), *on))
            blocks.append(p(*line))
        blocks = check(doc(*blocks))["content"]
        for sought in ("a", "b", "a b", "b, a"):
            many = len(find(Query(sought), "", doc(*blocks)))
            swapped(sought, rng.choice(["", "x", "x y"]), *blocks,
                    chosen=[n for n in range(many) if rng.random() < 0.7])  # fmt: skip


def test_a_private_mark_goes_from_a_line_break_too() -> None:
    mark = private("reEdit")
    line = p("a ", text("Avery", mark), node("hardBreak") | {"marks": [mark]}, "came")
    assert swapped("Avery", "", line) == doc(p("a ", node("hardBreak"), "came"))
    assert swapped("a Avery", "He", line) == doc(p("He", node("hardBreak"), "came"))
    # While some of its words are left, it stays there as well.
    more = p("a ", text("Avery he", mark), node("hardBreak") | {"marks": [mark]}, "came")
    assert private_ids(swapped("a Avery", "So", more)) == {M}


def test_a_tag_on_signs_alone_is_said_to_come_off() -> None:
    line = p("a", text(", ", AVERY), "b ", text("\u2014", TOM), " c")
    before = check(doc(line))
    assert [one.tags for one in comes_off(before, find(Query("a, b"), "", before), "x")] == [[T]]
    assert swapped("a, b", "x", line) == doc(p("x ", text("\u2014", TOM), " c"))
    # A part of the signs is left.
    dots = p("a", text("...", AVERY), " b")
    assert tag_ids(swapped("a.", "x", dots)) == {T}


def test_an_owner_is_counted_once() -> None:
    line = p("The ", text("as\u2019s", AVERY), " of it")
    assert swapped("s", "z", line) == doc(p("The ", text("az\u2019z", AVERY), " of it"))


def test_in_a_footnote() -> None:
    note = footnote("Hall, ", source(prefix="see hall", suffix=""), "hall")
    _, after = replace(Query("hall"), "room", "", check(doc(p("x", note))), [0, 1, 2])
    assert after == doc(p("x", footnote("Room, ", source(prefix="see room", suffix=""), "room")))
    _, after = replace(Query("hall"), "", "", check(doc(p("x", note))), [2])
    assert after == doc(p("x", footnote("Hall, ", source(prefix="see hall", suffix=""))))


def test_a_paragraph_can_become_empty_but_no_title_or_footnote() -> None:
    assert replace(Query("hall"), "", "", check(doc(p("hall"))), [0])[1] == doc(p())
    for title, block in (("Hall", p()), ("", h(1, A, "Hall")), ("", p("x", footnote("hall")))):
        with pytest.raises(NothingLeftError):
            replace(Query("hall"), "", title, check(doc(block)), [0])


def test_what_comes_out_is_always_a_text() -> None:
    line = p("e\u0301 ", text("é", BOLD), footnote("é"), " ﬁne é", node("hardBreak"), "é")
    before = check(doc(line, h(2, A, "é")))
    for sought in ("e", "é", "f", "e e", "i"):
        for new in ("", "x", "éé"):
            many = len(find(Query(sought), "t", before))
            for chosen in ([*range(many)], [0]):
                try:
                    _, after = replace(Query(sought), new, "t", before, chosen)
                except NothingLeftError:
                    continue
                assert check(after) == after


def test_suggestions_make_no_difference() -> None:
    one, other = suggested("teh old", "the old", id_="1" * 12), suggested("mil", id_="2" * 12)
    note = suggested("teh", "the", id_="3" * 12)
    plain = doc(p("So teh old mil was"), p("x", footnote("By teh mil")))
    given = check(
        doc(
            p("So t", text("eh", one), text(" old", one), " ", text("mil", other), " was"),
            p("x", footnote(words("By ", text("teh", note), " mil"))),
        )
    )
    for sought in ("teh", "teh old", "old mil", "So", "h", "mil was"):
        found = find(Query(sought), "", given)
        assert [(m.words, m.before, m.after, m.place()) for m in found] == [
            (m.words, m.before, m.after, m.place()) for m in find(Query(sought), "", plain)
        ]
        for new in ("", "x", "teh"):
            for chosen in ([*range(len(found))], [0]):
                _, after = replace(Query(sought), new, "", given, chosen)
                assert after is not None
                _, expected = replace(Query(sought), new, "", plain, chosen)
                assert expected is not None
                assert without_private(check(after)) == without_private(expected)


def test_words_with_a_tag_and_a_suggestion_keep_the_tag_when_they_are_replaced() -> None:
    own, mark = tag(), suggested("teh mil", "the mill")
    before = check(doc(p(text("teh ", mark), text("mil", mark, own), text(" there", own))))
    assert suggestions(before) == 1
    _, after = replace(Query("mil"), "barn", "", before, [0])
    assert after == doc(p(text("teh ", mark), text("barn there", own)))
    assert suggestions(after) == 0


def test_a_suggestion_does_not_hold_for_words_that_were_replaced() -> None:
    line = p("So ", text("teh mil", suggested("teh mil", "the mill")), " was")
    before = check(doc(line))
    assert suggestions(before) == 1
    for sought, live in (("teh", 0), ("mil was", 0), ("mil", 0), ("So", 1), ("was", 1)):
        _, after = replace(Query(sought), "barn", "", before, [0])
        assert after is not None
        assert suggestions(check(after)) == live


def test_a_whole_book_is_searched_quickly() -> None:
    sentence = "It was \u201cthe\u201d caf\u00e9 on Hill Street, people said, for many years. "
    book = check(doc(*[p(sentence * 10) for _ in range(1_500)]))  # 150,000 words
    began = time.perf_counter()
    assert len(find(Query("hill street"), "", book)) == 15_000
    assert time.perf_counter() - began < 5
