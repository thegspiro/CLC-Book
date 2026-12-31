"""Which real names are told before a part is published, and which are not. Nobody is real."""

from typing import Any

import pytest
from sqlalchemy.orm import Session

from tests.integration.conftest import NOW
from tests.integration.test_release import Desk
from tests.unit.test_document import footnote, p, source, tag, text
from tests.unit.test_index import ids


@pytest.fixture
def desk(db: Session) -> Desk:
    return Desk(db)


@pytest.fixture
def tom(desk: Desk) -> int:
    return desk.person("Avery, Thomas", "Hale, Bertram")


def told(desk: Desk, *blocks: Any, title: str = "One", **more: Any) -> list[tuple[str, str]]:
    """The kind of each problem in a chapter with these blocks, and whom it is about."""
    made = desk.make(desk.chapter(*blocks, title=title), **more)
    return [(one.kind, one.name) for one in made.problems]


# --- a real name in the longer name of another record


HALL = "Thomas Avery Memorial Hall"


def test_a_place_with_a_real_name_in_its_name(desk: Desk, tom: int) -> None:
    hall = desk.person(HALL, kind="place")
    once = [("name_in_another", HALL)]
    tagged = text("the hall", tag(ids("1"), hall))
    assert told(desk, p(f"We met in {HALL}.")) == once
    assert told(desk, p("We met in ", text(HALL, tag(ids("1"), hall)), ".")) == once
    assert told(desk, p("We met in ", tagged, ".")) == once
    # Once for all places, wherever they are.
    assert told(desk, p(f"{HALL}. ", tagged), p("So", footnote(HALL)), title=HALL) == once
    [problem] = desk.make(desk.chapter(p(HALL))).problems
    assert (problem.subject_id, problem.source_id, problem.heading_id) == (hall, None, None)
    assert problem.words == "Avery, Thomas"
    assert told(desk, p("We met elsewhere.")) == []


@pytest.mark.parametrize("name", ["The Averys\u2019 Mill", "Avery Creek", "T. J. Avery Fund"])
def test_a_thing_with_the_last_name_in_its_name(desk: Desk, tom: int, name: str) -> None:
    desk.person(name, kind="thing", thing="other")
    assert told(desk, p(f"Then {name} came.")) == [("name_in_another", name)]


def test_a_name_of_a_place_that_gives_nobody_away(desk: Desk, tom: int) -> None:
    for name in ("Thomas Street", "Averyville", "The Mill"):
        desk.person(name, kind="place")
    desk.person("Avery Mill", kind="place", removed_at=NOW)
    assert told(desk, p("Thomas Street, Averyville, and The Mill.")) == []


def test_a_place_that_only_a_source_or_the_title_page_names(desk: Desk, tom: int) -> None:
    desk.person(HALL, kind="place")
    titled = desk.source(f"A History of {HALL}")
    published = desk.source("Rivers", publisher=HALL.lower())
    for book in (titled, published):
        assert ("name_in_another", HALL) in told(desk, p("So", footnote(source(book))))
    desk.book(title=f"The Years at {HALL}")
    assert told(desk, p("So")) == [("name_in_another", HALL)]


@pytest.mark.parametrize("name", ["Avery, Thomas Jr.", "Avery, Ruth", "Avery Berg, Ann"])
def test_somebody_with_the_same_last_name_and_no_link(desk: Desk, tom: int, name: str) -> None:
    desk.person(name)
    shown = {
        "Avery, Thomas Jr.": "Thomas Avery Jr.",
        "Avery, Ruth": "Ruth Avery",
        "Avery Berg, Ann": "Ann Avery Berg",
    }[name]
    once = [("relative_unchanged", shown)]
    assert told(desk, p(f"Then {shown} came."), p(f"{shown} left.")) == once
    author = {"given": "Ruth", "family": "Avery"} if name == "Avery, Ruth" else {"literal": shown}
    book = desk.source("Rivers", author=[author])
    assert once[0] in told(desk, p("So", footnote(source(book))))


def test_an_earlier_name_of_somebody_else(desk: Desk, tom: int) -> None:
    ann = desk.person("Berg, Ann", "", {"name": "Avery, Ann", "points": True})
    once = [("relative_unchanged", "Ann Berg")]
    assert told(desk, p(text("Ann", tag(ids("1"), ann)), " came.")) == once
    assert told(desk, p("Ann Avery came.")) == once


def test_words_that_are_tagged_for_somebody_else(desk: Desk, tom: int) -> None:
    """The tag settles whose name it is, but readers see it all the same."""
    mill = desk.person("The Mill", kind="place")
    on = tag(ids("1"), mill)
    assert told(desk, p("At ", text("Avery Mill", on), ".")) == [("name_in_another", "The Mill")]
    both = [text("the ", on), text("Avery", on, tag(ids("2"), tom)), text(" mill", on)]
    assert told(desk, p("At ", *both, ".")) == []


def test_a_record_with_a_real_name_in_it_that_came_later(desk: Desk, tom: int) -> None:
    piece_id = desk.chapter(p(f"We met in {HALL}."))
    first = desk.make(piece_id)
    desk.person("Avery Creek", kind="place")
    assert desk.make(piece_id).names_digest == first.names_digest
    desk.person(HALL, kind="place")
    later = desk.make(piece_id)
    assert later.text_digest == first.text_digest and later.names_digest != first.names_digest


def test_they_are_the_same_each_time(desk: Desk, tom: int) -> None:
    desk.person("Avery, Ann", "Hale, Cora")
    for name in (HALL, "Avery Creek", "The Avery Fund"):
        desk.person(name, kind="place")
    piece_id = desk.chapter(p(f"{HALL}, Avery Creek, and The Avery Fund."))
    first = desk.make(piece_id)
    assert [one.words for one in first.problems] == ["Avery, Ann; Avery, Thomas"] * 3
    for _ in range(10):
        again = desk.make(piece_id)
        assert (again.problems, again.names_digest) == (first.problems, first.names_digest)
