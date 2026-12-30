"""The marks for the index in a Word file: what they are about, and where that is today."""

import time
from typing import Any

import pytest

from clcbook.subjects.store import Content
from clcbook.transfer.index_marks import (
    UNSURE,
    Said,
    Spot,
    Text,
    about,
    names_in,
    pointed,
    where_now,
)
from clcbook.word.model import Book, IndexMark, Piece
from clcbook.word.model import Spot as At
from tests.unit.test_document import A, B, doc, footnote, p, source, titled

LONG = "The first winter in the valley was the hardest that anybody there had known. "


def words(line: str, entry: str, *others: str, only_name: bool = False) -> str | None:
    """The words that a mark at the | is about, or why it is about none."""
    offset = line.index("|")
    said = line.replace("|", "")
    spots = [(said.index(one), said.index(one) + len(one)) for one in others]
    found = about(said, entry, offset, spots, only_name=only_name)
    if not isinstance(found, Said):
        return f"({found})"
    return said[found.start : found.end] + ("" if found.is_name else "?")


@pytest.mark.parametrize(
    ("line", "entry", "is_about"),
    [
        ("Then Thomas Avery| came.", "Avery, Thomas", "Thomas Avery"),
        ("The list: Avery, Thomas| and more", "Avery, Thomas", "Avery, Thomas"),
        ("Then Thomas Avery came| in.", "Thomas Avery", "Thomas Avery"),
        ("Then Brother Avery| came.", "Avery, Thomas", "Avery"),
        ("Then Brother Avery's| barn", "Avery, Thomas", "Avery"),
        ("The van Dykes met Mr. van Dyke|.", "van Dyke, Ann", "van Dyke"),
        ("They met Dyke|.", "van Dyke, Ann", "Dyke"),
        ("Avery Jr.| came", "Avery, Thomas, Jr.", "Avery"),
        ("At the Hall| they sang", "Hill Street Hall", "Hall"),
        ("Then Tom| came, and Avery", "Avery, Thomas", "Tom?"),
        ("Tom\u2019s| barn", "Avery, Thomas", "Tom?"),
        ("The mortar| dried", "Mortar", "mortar"),
        ("They sang well-known| songs", "music", "well-known?"),
        ("Old Avery was there, and later Avery| left", "Avery, Thomas", "Avery"),
        ("The Mill, not the mill|", "Mill", "Mill"),
        ("Av|ery came", "Avery, Thomas", "Avery"),
        ("They sa|ng", "music", "sang?"),
        ("They sang. |Then", "music", "sang?"),
        ("Šimek| came", "Simek, Zoe", "Šimek"),
        # It ends within 60 characters before the mark, or it is another word.
        ("Avery" + " " + "x" * 58 + ".|", "Avery", "Avery"),
        ("Avery" + " " + "x" * 60 + "|", "Avery", "x" * 60 + "?"),
        ("|She came", "Avery", "(start)"),
        # The name begins right at the mark.
        ("|Avery came", "Avery", "Avery"),
        ("They sang, and |Thomas Avery came", "Avery, Thomas", "Thomas Avery"),
        ("They sang.| \u201cThomas Avery came", "Avery, Thomas", "Thomas Avery"),
        ("They sang |and Thomas Avery came", "Avery, Thomas", "sang?"),
        # The whole name counts before the last name alone, and either way round.
        ("Thomas Avery and the old Avery| came", "Avery, Thomas", "Thomas Avery"),
        ("See Roe, Ann| there", "Ann Roe", "Roe, Ann"),
        ("... |", "Avery", "(start)"),
        ("", "Avery", "(start)"),
    ],
)
def test_what_a_mark_is_about(line: str, entry: str, is_about: str) -> None:
    assert words(line or "|", entry) == is_about


def test_beside_a_picture_only_the_name_itself_counts() -> None:
    assert words("Then Avery| came", "Avery", only_name=True) == "Avery"
    assert words("Then she| came", "Avery", only_name=True) == "(start)"


def test_a_last_name_in_the_name_of_somebody_else_does_not_count() -> None:
    line = "Then Thomas Avery and Ruth Avery| came."
    both = "Thomas Avery", "Ruth Avery"
    assert words(line, "Avery, Thomas", both[1]) == "Thomas Avery"
    assert words(line, "Avery, Ruth", both[0]) == "Ruth Avery"
    assert words(line, "Avery, Ann", *both) == "(other)"
    assert words("Then Ruth Avery| came.", "Avery, Ann", "Ruth Avery", only_name=True) == "(other)"
    # One that stands alone does, also if it is further away.
    assert words("Old Avery and Ruth Avery| came.", "Avery, Ann", "Ruth Avery") == "Avery"
    # The same words are not a part.
    assert words("Then Avery| came.", "Avery, Ann", "Avery") == "Avery"
    # That there is another name says nothing of an entry that is not there at all.
    assert words("Then Ruth Avery| came.", "ordination", "Ruth Avery") == "Avery?"


# --- where it is now


def now(was: Any, today: Any, which: int, sought: str) -> Any:
    """Where these words of one line are now: the line and the character."""
    before, after = Text(doc(*was)), Text(doc(*today))
    line = before.lines[which]
    start = line.words.index(sought)
    found = where_now(Spot(line, start, start + len(sought)), before, after)
    if not isinstance(found, Spot):
        return found
    assert found.words == sought
    return found.line.number, found.start


def test_a_line_that_is_the_same_is_found_wherever_it_is() -> None:
    was = [p("One Avery."), p("Two Avery.")]
    assert now(was, was, 1, "Avery") == (2, 4)
    assert now(was, [p("New"), *reversed(was)], 1, "Avery") == (2, 4)
    assert now(was, [p("One Avery."), titled(1, A, "Two Avery.")], 1, "Avery") == (2, 4)
    assert now(was, [p("One Avery.")], 1, "Avery") is None


def test_lines_that_are_alike_are_told_apart_only_if_all_are_there() -> None:
    was = [p("Ann, amen."), p("x"), p("Ann, amen.")]
    assert now(was, [p("new"), *was], 2, "Ann") == (4, 0)
    assert now(was, [p("Ann, amen."), p("x")], 2, "Ann") is UNSURE
    assert now(was, [*was, p("Ann, amen.")], 2, "Ann") is UNSURE


def test_a_line_that_was_changed_is_known_by_what_is_around_the_words() -> None:
    line = f"{LONG}Then Thomas Avery came down the river. {LONG}"
    was = [p(line), p("x")]
    longer = p(f"Before it. {line} And after it.")
    assert now(was, [p("x"), longer], 0, "Avery") == (2, 11 + line.index("Avery"))
    # Something within the 40 characters is another.
    assert now(was, [p(line.replace("came down", "ran down"))], 0, "Avery") is None
    # It is there twice.
    assert now(was, [p(f"a {line}"), p(f"b {line}")], 0, "Avery") is UNSURE


def test_few_words_around_it_are_not_enough() -> None:
    assert now([p("Ann came.")], [p("Then Ann came. She sang.")], 0, "Ann") is None
    was = [p("The Averys came in June, by train.")]
    assert now(was, [p("The Averys came in June, by train. It rained.")], 0, "Averys") == (1, 4)


def test_a_footnote_is_looked_for_among_the_footnotes() -> None:
    was = [p("Avery", footnote("Avery", note_id=A), "x", footnote("Avery", note_id=B))]
    # The note with the same id, as "Ibid." can be there often.
    assert now(was, [p("Avery", footnote("Avery", note_id=B))], 2, "Avery") == (2, 0)
    assert now(was, [p("Avery")], 1, "Avery") is None
    assert now(was, [p("a", footnote("Avery", note_id=A))], 0, "Avery") is None
    # Its words went when it was confirmed.
    assert now(was, [p("Avery", footnote(source(), note_id=A))], 1, "Avery") is None


# --- the names


def book(*marks: IndexMark) -> Book:
    return Book([Piece("body", "One", doc(p("x")), index_marks=list(marks))])


def test_the_names_and_what_they_have() -> None:
    at = At(0, 1)
    found = names_in(
        book(
            IndexMark(at, "Mills"),
            IndexMark(at, "Thomas  Avery"),
            IndexMark(at, "Avery, Thomas", "youth"),
            IndexMark(at, "Avery, Thomas", "youth"),
            IndexMark(at, "mills"),
            IndexMark(at, "Tom", see="Avery, Thomas"),
            IndexMark(at, "Tom", see="Avery, Thomas"),
            IndexMark(at, "Hall", see="Hill Street: The Hall"),
            IndexMark(at, "Mill", "old", see="Mills"),
            IndexMark(at, "Mills", see="Mills"),
            IndexMark(at, "", "x"),
        )
    )
    assert [(one.name, len(one.marks), one.sees, one.lost, one.also) for one in found] == [
        ("Avery, Thomas", 3, ["Tom"], [], []),
        ("Hill Street", 0, ["Hall"], [], []),
        ("Mills", 1, [], ["Mill: old"], []),
        ("mills", 1, [], [], []),
    ]


def test_what_has_places_of_its_own_or_says_see_also_is_no_other_name() -> None:
    at = At(0, 1)
    found = names_in(
        book(
            IndexMark(at, "hymns", see="music"),
            IndexMark(at, "hymns"),
            IndexMark(at, "music"),
            IndexMark(at, "psalms", see="music", also=True),
            IndexMark(at, "psalms", see="Music of the valley", also=True),
            IndexMark(at, "songs", see="music"),
        )
    )
    assert [(one.name, len(one.marks), one.sees, one.also) for one in found] == [
        ("hymns", 1, [], ["music"]),
        ("music", 1, ["songs"], []),
        ("psalms", 0, [], ["music", "Music of the valley"]),
    ]


def test_a_see_with_several_names_leads_to_each() -> None:
    at = At(0, 1)
    marks = [
        IndexMark(at, "Avery, Thomas"),
        IndexMark(at, "Tom", see="Avery, Thomas; Mill, the"),
        IndexMark(at, "Weirs; dams"),
        IndexMark(at, "locks", see="Weirs; dams"),
        IndexMark(at, "psalms", see="hymns; songs;", also=True),
        IndexMark(at, "boats", see="Rafts; sleds"),
        IndexMark(at, "ice", see="Winter; see also Frost; and Snow; See Sleet"),
        IndexMark(at, "smith", see="Smith, John (1820; d. 1870); Smiths [the old; the new]"),
        IndexMark(at, "x", see="y; See, Ann; Andrews; Seeds"),
    ]
    found = {one.name: (one.sees, one.also) for one in names_in(book(*marks), {"Rafts; sleds"})}
    assert found == {
        "Avery, Thomas": (["Tom"], []),
        "Mill, the": (["Tom"], []),
        "Weirs; dams": (["locks"], []),
        "psalms": ([], ["hymns", "songs"]),
        "Rafts; sleds": (["boats"], []),
        **{name: (["ice"], []) for name in ("Winter", "Frost", "Snow", "Sleet")},
        "Smith, John (1820; d. 1870)": (["smith"], []),
        "Smiths [the old; the new]": (["smith"], []),
        **{name: (["x"], []) for name in ("y", "See, Ann", "Andrews", "Seeds")},
    }


def test_another_name_gets_its_pointer() -> None:
    def content(name: str, *others: tuple[str, bool]) -> Content:
        given: list[Any] = [{"name": other, "points": points} for other, points in others]
        return Content("person", None, name, given, "")

    one = content("Avery, Thomas", ("Tom", False), ("Tommy", True))
    assert pointed(one, ["TOM", "Tommy", "Brother Avery"]) == (
        content("Avery, Thomas", ("Tom", True), ("Tommy", True), ("Brother Avery", True)),
        [],
    )
    # What it cannot have is said.
    assert pointed(one, ["Avery, thomas", "x" * 301]) == (one, ["x" * 301])
    full = content("A", *((f"n{number}", True) for number in range(50)))
    assert pointed(full, ["B"]) == (full, ["B"])


def test_many_marks_are_quick() -> None:
    blocks = [p(f"{LONG}In week {week} Thomas Avery came. {LONG}") for week in range(3000)]
    changed = [p("New. ", *block["content"]) for block in blocks]
    started = time.perf_counter()
    was, today = Text(doc(*blocks)), Text(doc(*changed))
    for line in was.lines:
        spot = about(line.words, "Avery, Thomas", len(LONG) + 26)
        assert isinstance(spot, Said)
        assert isinstance(where_now(Spot(line, spot.start, spot.end), was, today), Spot)
    assert time.perf_counter() - started < 5
