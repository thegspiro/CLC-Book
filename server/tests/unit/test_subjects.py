"""What a record of a person, place, or thing may hold, and what merging two makes of it."""

from typing import Any

import pytest

from clcbook.errors import ApiError
from clcbook.subjects.store import Content, both, clean, follow

PERSON: dict[str, Any] = {
    "kind": "person",
    "thing": None,
    "name": "Avery, Thomas",
    "others": [],
    "note": "",
}


def other(name: str, points: bool = False) -> dict[str, Any]:
    return {"name": name, "points": points}


def record(**content: Any) -> Content:
    return clean(**(PERSON | content))


def test_names_are_trimmed_and_the_note_is_not() -> None:
    made = record(name=" Avery, Thomas\n", others=[other(" Tom ", True)], note=" a\n\n\tb ")
    assert made == Content("person", None, "Avery, Thomas", [other("Tom", True)], " a\n\n\tb ")


@pytest.mark.parametrize("kind", ["person", "place"])
def test_only_a_thing_has_a_kind_of_its_own(kind: str) -> None:
    assert record(kind=kind).thing is None
    with pytest.raises(ValueError):
        record(kind=kind, thing="other")


@pytest.mark.parametrize(
    "thing", ["organization", "event", "ministry", "publication", "subject", "other"]
)
def test_the_kinds_of_things(thing: str) -> None:
    assert record(kind="thing", thing=thing).thing == thing


@pytest.mark.parametrize(
    "content",
    [
        {"kind": "scroll"},
        {"kind": "Person"},
        {"kind": "thing"},
        {"kind": "thing", "thing": ""},
        {"kind": "thing", "thing": "person"},
        {"name": ""},
        {"name": " \n "},
        {"name": "x" * 301},
        {"name": "two\nlines"},
        {"name": "two\u2028lines"},
        {"name": "a\0b"},
        {"name": "half \ud83d"},
        {"others": [other(" ")]},
        {"others": [other("x" * 301)]},
        {"others": [other("two\nlines")]},
        {"others": [other("Tom"), other("Ann"), other(" TOM", True)]},
        {"others": [other("Émile"), other("e\u0301mile")]},
        {"others": [other(f"Name {number}") for number in range(51)]},
        {"note": "x" * 20_001},
        {"note": "a\0b"},
        {"note": "half \ud83d"},
    ],
)
def test_what_is_no_record(content: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        record(**content)


def test_as_much_as_a_record_may_hold() -> None:
    others = [other(f"{number:02}" + "\U0001f600" * 298) for number in range(50)]
    full = {"name": "\U0001f600" * 300, "others": others, "note": "\U0001f600" * 20_000}
    made = record(**full)
    assert (made.name, made.others, made.note) == tuple(full.values())


def test_names_that_only_look_alike_may_stand_together() -> None:
    others = [other("Emile"), other("Émile"), other("Avery, Thomas"), other("Avery Thomas")]
    assert record(others=others).others == others


# --- what the one that stays says after a merge


def test_the_names_and_the_note_are_added() -> None:
    stays = record(others=[other("Tom", True)], note="in the blue box")
    goes = record(kind="place", name="T. Avery", others=[other("Tommy", True)], note="a\nb\n")
    assert both(stays, goes) == Content(
        "person",
        None,
        "Avery, Thomas",
        [other("Tom", True), other("T. Avery"), other("Tommy", True)],
        "in the blue box\n\nT. Avery\na\nb\n",
    )


def test_no_name_comes_twice() -> None:
    stays = record(others=[other("Tom")])
    goes = record(name="TOM", others=[other("avery, thomas", True), other("Tommy")])
    assert both(stays, goes).others == [other("Tom"), other("Tommy")]
    assert both(stays, record(name="AVERY, Thomas")) == stays


@pytest.mark.parametrize("note", ["", " \n"])
def test_a_note_without_words_is_left_out(note: str) -> None:
    stays, goes = record(note="kept"), record(name="Tom", note="added")
    assert both(stays, record(name="Tom", note=note)).note == "kept"
    assert both(record(note=note), goes).note == "Tom\nadded"


def test_a_note_that_was_added_before_is_not_added_again() -> None:
    goes = record(name="Tom", note="added")
    once = both(record(note="kept"), goes)
    assert both(once, goes) == once
    # But one that only begins like it is another.
    assert both(once, record(name="Tom", note="add")).note == "kept\n\nTom\nadded\n\nTom\nadd"


def test_a_note_that_does_not_fit() -> None:
    goes = record(name="Tom", note="x" * 100)
    room = 20_000 - len("\n\nTom\n") - 100
    assert len(both(record(note="y" * room), goes).note) == 20_000
    with pytest.raises(ApiError) as refused:
        both(record(note="y" * (room + 1)), goes)
    assert (refused.value.status, refused.value.code) == (409, "note_too_long")


def test_more_names_than_a_record_may_have() -> None:
    stays = record(others=[other(f"Name {number}") for number in range(49)])
    assert len(both(stays, record(name="Tom")).others) == 50
    with pytest.raises(ApiError) as refused:
        both(stays, record(name="Tom", others=[other("Tommy")]))
    assert (refused.value.status, refused.value.code) == (409, "cannot_merge")


def test_following_to_the_end() -> None:
    assert follow({}) == {}
    assert follow({1: 2, 2: 5, 5: 3, 7: 3, 8: 9}) == {1: 3, 2: 3, 5: 3, 7: 3, 8: 9}
    # As long as it may be.
    assert set(follow({number: number + 1 for number in range(5000)}).values()) == {5000}
