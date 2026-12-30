"""What is known of a person, place, or thing: what it may be, and what a merge makes of it."""

from typing import Any

import pytest

from clcbook.errors import ApiError
from clcbook.subjects.facts import KINDS, clean
from clcbook.subjects.store import Content, both

Json = dict[str, Any]
ABOUT = {"date-parts": [[1901, 5]], "circa": True}


def row(row_id: str = "a" * 12, /, **content: Any) -> Json:
    return {
        **{"id": row_id, "kind": "role", "words": "Miller", "from": None, "to": None},
        **{"source_id": None, "pages": ""},
    } | content


def facts(*rows: Json, story: str = "") -> Json:
    return {"story": story, "rows": list(rows)}


def test_facts_are_stored_as_they_were_sent() -> None:
    whole = facts(
        row(kind="born", words="Springfield", source_id=3, pages="4\u20135", **{"from": ABOUT}),
        row("b" * 12, words="", to={"literal": "after the war"}),
        story=" One.\n\n\tTwo. ",
    )
    assert clean(whole) == whole
    trimmed = clean(facts(row(words=" Miller ", pages=" 4 ", source_id=1)))["rows"][0]
    assert (trimmed["words"], trimmed["pages"]) == ("Miller", "4")


@pytest.mark.parametrize("none", [{}, facts(), facts(story=" \n")])
def test_nothing_known_is_always_the_same(none: Json) -> None:
    assert clean(none) == {}


@pytest.mark.parametrize("kind", KINDS)
def test_a_fact_of_any_kind_may_stand_in_any_record(kind: str) -> None:
    assert clean(facts(row(kind=kind)))["rows"][0]["kind"] == kind


def test_as_much_as_there_may_be() -> None:
    rows = [row(f"{number:012}", words="😀" * 500, source_id=1) for number in range(200)]
    whole = facts(*rows, story="😀" * 100_000)
    assert clean(whole) == whole


@pytest.mark.parametrize(
    "wrong",
    [
        *(None, [], "x", {"story": ""}, {"rows": []}, facts() | {"more": 1}),
        *(facts() | {"story": None}, facts() | {"rows": {}}, facts() | {"rows": ["x"]}),
        *(facts(story="x" * 100_001), facts(story="a\0b"), facts(story="half \ud83d")),
        facts(*(row(f"{number:012}") for number in range(201))),
        facts(row(), row()),
        *(facts(row(row_id)) for row_id in ("", "A" * 12, "a" * 13, "a" * 12 + "\n")),
        facts(row() | {"id": 1}),
        *(facts(row(kind=kind)) for kind in ("", "Born", None, ["born"])),
        *(facts(row(words=words)) for words in ("x" * 501, "two\nlines", "\ud83d", None, 1)),
        *(facts(row(source_id=1, pages=pages)) for pages in ("x" * 101, "4\n5", None)),
        *(facts(row(source_id=source_id)) for source_id in (0, 2**63, "1", True, 1.0)),
        *(facts(row(to=date)) for date in ("1950", {"date-parts": [[1950, 13]]}, {"year": 1})),
        facts(row(pages="4")),  # of no source
        facts(row(words=" ")),  # nothing is in it
        facts({key: value for key, value in row().items() if key != "to"}),
        facts(row(more=1)),
    ],
)
def test_what_are_no_facts(wrong: Any) -> None:
    with pytest.raises(ValueError):
        clean(wrong)


# --- merging


def record(name: str, known: Json | None) -> Content:
    return Content("person", None, name, [], "", known)


def together(stays: Json, goes: Json) -> Json | None:
    return both(record("Avery, Thomas", stays), record("Tom", goes)).facts


def test_the_facts_of_both_are_there_and_the_texts_one_below_the_other() -> None:
    died, born = row("b" * 12, kind="died"), row("c" * 12, kind="born")
    found = together(facts(row(), story="One."), facts(died, born, story="Two.\nThree."))
    assert found == facts(born, died, row(), story="One.\n\nTom\nTwo.\nThree.")
    assert together({}, facts(born, story="Two.")) == facts(born, story="Tom\nTwo.")
    assert together(facts(row()), {}) == facts(row())
    assert together({}, {}) == {}


def test_what_is_there_already_is_not_added_again() -> None:
    first = facts(row("b" * 12), row(), story="One.")
    goes = facts(row("c" * 12), row(words="Baker"), story="Two.")
    once = together(first, goes)
    assert once is not None
    # The row of that number is another one here, so it gets a number of its own.
    (added,) = [one for one in once["rows"] if one["words"] == "Baker"]
    assert added["id"] not in ("a" * 12, "b" * 12)
    assert [one["words"] for one in once["rows"]] == ["Miller", "Miller", "Baker"]
    assert clean(once) == once
    assert together(once, goes) == once


def test_facts_that_do_not_fit_together() -> None:
    rows = [row(f"{number:012}", words=f"Role {number}") for number in range(199)]
    assert len((together(facts(*rows), facts(row())) or {})["rows"]) == 200
    room = 100_000 - len("\n\nTom\nTwo.")
    fits = together(facts(story="x" * room), facts(story="Two."))
    assert fits is not None and len(fits["story"]) == 100_000
    for stays, goes in (
        (facts(*rows), facts(row(), row("b" * 12, words="Baker"))),
        (facts(story="x" * (room + 1)), facts(story="Two.")),
    ):
        with pytest.raises(ApiError) as refused:
            together(stays, goes)
        assert (refused.value.status, refused.value.code) == (409, "facts_too_long")
