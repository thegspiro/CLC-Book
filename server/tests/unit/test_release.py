"""The part that is to be published, and the digests that tell what has changed. Nobody is real."""

import copy
import json
from typing import Any

import pytest

from clcbook.models import Audience, Piece, Subject
from clcbook.sharing.release import NotThere, _Cleaning, _Problems, digests, part_of
from clcbook.writing.document import Doc, check
from tests.unit.test_book import NONE, layout, piece
from tests.unit.test_document import (
    A,
    B,
    C,
    D,
    doc,
    footnote,
    h,
    needs,
    p,
    private,
    source,
    stop,
    suggested,
    tag,
    text,
    words,
)
from tests.unit.test_index import ids
from tests.unit.test_stand_ins import HALE, JONES, RUTH, THOMAS, other, someone

BOLD = {"type": "bold"}


def made(*blocks: Any, title: str = "The Mill", heading_id: str = "") -> Piece:
    return part_of(piece(1, title=title, text=check(doc(*blocks))), heading_id)


def said(part: Piece) -> str:
    return json.dumps(part.text)


# --- the part


CHAPTER = (
    p("before"),
    h(1, A, "One"),
    p("first"),
    h(2, B, "Topic"),
    p("second"),
    h(1, C, "Two"),
    p("third"),
)


@pytest.mark.parametrize(
    ("heading_id", "blocks"),
    [("", CHAPTER), (A, CHAPTER[1:5]), (B, CHAPTER[3:5]), (C, CHAPTER[5:])],
)
def test_a_part_of_a_chapter(heading_id: str, blocks: tuple[Any, ...]) -> None:
    whole = piece(1, title="The Mill", text=check(doc(*CHAPTER)))
    before = copy.deepcopy(whole.text)
    part = part_of(whole, heading_id)
    assert part.text == doc(*blocks)
    # The title of the chapter goes with the whole of it only.
    assert part.title == ("" if heading_id else "The Mill")
    assert part is not whole
    part.text["content"].clear()
    assert whole.text == before


def test_what_is_not_there() -> None:
    with pytest.raises(NotThere):
        part_of(piece(1), D)
    with pytest.raises(NotThere):
        part_of(piece(1, kind="part"), "")


# --- the digests


def text_digest(part: Piece, library: Any = NONE) -> bytes:
    return digests(part, part, [], library, set(), layout())[0]


def names_digest(part: Piece, *people: Subject, library: Any = NONE) -> bytes:
    return digests(part, part, people, library, set(), layout())[1]


def test_what_readers_do_not_get_is_not_in_the_digest() -> None:
    plain = made(h(1, A, "One", status="done"), p("So it was.", footnote("a note")))
    private_too = made(
        h(1, B, "One", note="SECRET", marks=[{"kind": "like", "id": ids("k"), "note": "SECRET"}]),
        p(
            text("So ", private("comeBack", note="SECRET")),
            needs(note="SECRET"),
            text("it", tag(sub="SECRET")),
            text(" was.", suggested(" was.", "SECRET")),
            stop("s" * 12, "SECRET"),
            footnote("a note", unsure=True, note_id=ids("q")),
        ),
    )
    assert text_digest(plain) == text_digest(private_too)


@pytest.mark.parametrize(
    "changed",
    [
        made(p("So it is.", footnote("a note"))),
        made(p("So it was.", footnote("a word"))),
        made(p("So it was."), p(footnote("a note"))),
        made(p(text("So it was.", BOLD), footnote("a note"))),
        made(p("So it was.", footnote("a note")), title="The Barn"),
        made(p("So it was.", footnote("a note", source(3)))),
    ],
)
def test_what_readers_get_is_in_the_digest(changed: Piece) -> None:
    assert text_digest(made(p("So it was.", footnote("a note")))) != text_digest(changed)


def test_of_the_sources_only_those_that_are_cited() -> None:
    def library(edition: str = "18", kind: str = "book", **titles: str) -> Any:
        fields = {3: titles.get("cited", "Rivers"), 4: titles.get("not_cited", "Boats")}
        return edition, [
            {"id": one, "kind": kind, "fields": {"title": title}, "always_listed": False}
            for one, title in fields.items()
        ]

    part = made(p("So", footnote(source(3))))
    first = text_digest(part, library())
    assert text_digest(part, library(not_cited="Ships")) == first
    others = [library(cited="Ships"), library("17"), library(kind="website")]
    assert first not in [text_digest(part, one) for one in others]
    later = made(p("So", footnote(source(3, locator={"type": "page", "value": "5"}))))
    assert text_digest(later, library()) != first


@pytest.mark.parametrize(
    "part",
    [
        made(p("Then Avery came.")),
        made(p(text("Then Avery came.", tag(subject_id=THOMAS)))),
        made(p("Then", footnote("so Thomas Avery"))),
        made(p("Then"), title="Avery\u2019s Barn"),
        made(h(1, A, "The Averys"), p("Then"), heading_id=A),
        made(p("Then", footnote(source(3, prefix="says Avery,")))),
        made(p("Then", footnote(source(3, locator={"type": "page", "value": "Avery 5"})))),
    ],
)
def test_somebody_who_is_named_gets_a_published_name(part: Piece) -> None:
    without = names_digest(part, someone(THOMAS, "Avery, Thomas"))
    given = names_digest(part, HALE)
    other_one = names_digest(part, someone(THOMAS, "Avery, Thomas", "Marsh, Bertram"))
    assert len({without, given, other_one}) == 3
    assert text_digest(part) == digests(part, part, [HALE], NONE, set(), layout())[0]


def test_a_source_that_names_them_counts_too() -> None:
    fields = {"title": "Letters", "author": [{"family": "Avery", "given": "Thomas"}]}
    library = "18", [{"id": 3, "kind": "book", "fields": fields, "always_listed": False}]
    part, not_cited = made(p("So", footnote(source(3)))), made(p("So"))
    nobody = names_digest(part, library=library)
    assert names_digest(part, HALE, library=library) != nobody
    assert names_digest(not_cited, HALE, library=library) == nobody


def test_a_source_that_has_only_a_part_of_the_last_name_counts_too() -> None:
    fields = {"title": "Letters", "author": [{"family": "Dyke", "given": "A."}]}
    library = "18", [{"id": 3, "kind": "book", "fields": fields, "always_listed": False}]
    part = made(p("So", footnote(source(3))))
    given = someone(THOMAS, "van Dyke, Ann", "Marsh, Eve")
    assert names_digest(part, given, library=library) != names_digest(part, library=library)


def test_who_is_not_named_does_not_count() -> None:
    part = made(p("Then Avery came."), h(1, A), p("Nobody."), heading_id=A)
    assert names_digest(part, HALE) == names_digest(part)


def test_another_stand_in_counts() -> None:
    part = made(p("Then Tommy came."))
    before = someone(THOMAS, "Avery, Thomas", "Hale, Bertram", others=[other("Tommy")])
    after = someone(THOMAS, "Avery, Thomas", "Hale, Bertram", others=[other("Tommy", "Bertie")])
    assert names_digest(part, before) != names_digest(part, after)


def test_a_word_that_is_tagged_for_another_now() -> None:
    """The text says the same, and so do the records, but readers get another name."""
    people = HALE, someone(RUTH, "Avery, Ruth", "Marsh, Eve"), someone(JONES, "Jones, Ann")

    def one(who: int, *more: Any) -> bytes:
        tagged = p("Then ", text("Avery", tag(ids("k"), who)), " came.", footnote("a note"))
        return names_digest(made(tagged, *more), *people)

    assert len({one(THOMAS), one(RUTH), one(JONES)}) == 3
    assert one(THOMAS) == one(THOMAS)
    # Other words are for the other digest to tell.
    assert one(THOMAS, p("More.")) == one(THOMAS)
    other_id = p("Then ", text("Avery", tag(ids("q"), THOMAS)), " came.", footnote("a note"))
    assert names_digest(made(other_id), *people) == one(THOMAS)


def test_every_name_of_who_is_in_it_counts() -> None:
    part = made(p("Then Avery came."))
    more = someone(THOMAS, "Avery, Thomas", "Hale, Bertram", others=[other("Red")])
    assert names_digest(part, HALE) != names_digest(part, more)


def test_what_nobody_knows_yet_stops_no_digest() -> None:
    text_ = doc(p("So", {"type": "map"}), {"type": "photo", "attrs": {"id": ids("k")}})
    part = part_of(piece(1, title="The Mill", text=text_), "")
    so = made(p("So"))
    assert digests(part, part, [HALE], NONE, set(), layout()) == digests(
        so, so, [HALE], NONE, set(), layout()
    )


# --- the blocks


def test_only_what_is_known_goes_through() -> None:
    cleaning = _Cleaning()
    looks = {"b": False, "i": True, "sc": True, "secret": 1, "marks": [(0, 7, False)]}
    note = {"t": "note", "mark": 3, "spots": [], "id": "x"}
    given = [
        {"t": "p", "id": "x", "runs": [
            {"t": "text", "s": "one ", "b": False, "i": False, "marks": [(0, 1, False)]},
            {"t": "needed", "note": "secret"},
            {"t": "text", "s": "word", "b": False, "i": False},
            {"t": "br", "id": "x"},
            {"t": "secret", "s": "secret"},
            note | {"runs": [{"t": "text", "s": "n"} | looks]},
        ]},
        {"t": "picture", "file": "secret"},
        {"t": "quote", "by": "x", "blocks": [{"t": "picture"}, {"t": "break", "id": "x"}]},
        {"t": "list", "ordered": True, "id": "x", "items": [[{"t": "p", "runs": []}]]},
        {"t": "h", "level": 2, "id": "x", "note": "secret", "runs": []},
    ]  # fmt: skip
    assert cleaning.blocks(given) == [
        {
            "t": "p",
            "runs": [
                {"t": "text", "s": "one word"},
                {"t": "br"},
                {"t": "note", "runs": [{"t": "text", "s": "n", "i": True, "sc": True}]},
            ],
        },
        {"t": "quote", "blocks": [{"t": "break"}]},
        {"t": "list", "ordered": True, "items": [[{"t": "p", "runs": []}]]},
        {"t": "h", "level": 2, "runs": []},
    ]
    assert cleaning.left_out == 2


def keys(*places: tuple[str, int, str]) -> list[str]:
    problems = _Problems(Audience.PUBLIC)
    for kind, about, near in places:
        problems.add(kind, about, "Thomas Avery", near)
    return [one.key for one in problems.found()]


def test_what_was_fine_for_guests_is_asked_again_for_anyone() -> None:
    keys = set()
    for audience in (Audience.GUESTS, Audience.PUBLIC):
        problems = _Problems(audience)
        problems.add("name_untagged", 1, "Thomas Avery", "Avery came", subject_id=1)
        keys.add(problems.found()[0].key)
    assert len(keys) == 2


def test_a_tick_never_moves_to_another_place_with_the_same_words() -> None:
    one = ("name_untagged", THOMAS, "then Avery came")
    many = [keys(*[one] * count) for count in (1, 2, 3)]
    every = [key for each in many for key in each]
    # Once one of three is fixed, nobody can tell which two are left. So all are asked again.
    assert len(set(every)) == 6
    assert many[1] == keys(one, one)
    assert all(len(key) == 64 for key in every)


def test_a_key_is_of_the_kind_the_person_and_the_words() -> None:
    one = ("name_untagged", THOMAS, "then Avery came")
    others = [("name_out_of_reach", *one[1:]), (one[0], 2, one[2]), (*one[:2], "Avery came")]
    together = keys(one, *others)
    assert len(set(together)) == 4 and together[0] == keys(one)[0]


def test_the_words_of_a_text_are_the_words_of_its_part() -> None:
    given: Doc = doc(h(1, A, "One"), p("two three", footnote(words("four"))))
    assert part_of(piece(1, text=check(given)), A).words == 3
    assert "four" in said(made(*given["content"]))
