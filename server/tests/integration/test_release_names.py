"""Which real names are told before a part is published, and which are not. Nobody is real."""

from typing import Any

import pytest
from sqlalchemy.orm import Session

from clcbook.models import MentionRefusal, Piece, Subject, User
from clcbook.writing.mentions import Names, look
from tests.integration.conftest import NOW
from tests.integration.test_release import Desk, said
from tests.unit.test_document import A, footnote, h, p, source, tag, text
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


# --- names in addresses, and in small letters


HIM = "Thomas Avery"
UNREACHED = [("name_out_of_reach", HIM)]
IN_SOURCE = [("source_names_person", HIM)]


@pytest.mark.parametrize(
    ("line", "times"),
    [
        ("Write to t.avery@example.org.", 1),
        ("See www.averyfamily.org.", 1),
        ("See https://example.org/people/thomas-avery?a=1", 1),
        ("See averyhouse.net and avery.example.org.", 2),
        ("See WWW.AVERYHOUSE.NET", 1),
        ("They came at ten.Nobody knew.", 0),
        ("See www.example.org.", 0),
        ("They went to the aviary.", 0),
    ],
)
def test_an_address_with_a_name_in_it(desk: Desk, tom: int, line: str, times: int) -> None:
    assert told(desk, p(line)) == UNREACHED * times
    assert told(desk, p("So", footnote(line))) == UNREACHED * times
    assert told(desk, p("So", footnote(source(desk.source("Rivers"), suffix=line)))) == (
        UNREACHED * times
    )
    release = desk.make(desk.chapter(h(1, A), p(line)), A)
    assert [one.heading_id for one in release.problems] == [A] * times


def test_an_address_on_the_title_page_or_in_a_title(desk: Desk, tom: int) -> None:
    assert told(desk, p("So"), title="averyhouse.net") == UNREACHED
    desk.book(title="averyhouse.net")
    assert told(desk, p("So")) == UNREACHED


def test_an_address_is_told_once(desk: Desk, tom: int) -> None:
    # Find mentions knows the first, and a tag changes it.
    assert told(desk, p("See www.Avery.org.")) == [("name_untagged", HIM)]
    line = p("See www.", text("Avery", tag(ids("1"), tom)), ".org.")
    release = desk.make(desk.chapter(line))
    assert (release.problems, said(release.blocks)) == ([], "See www.Hale.org.|")
    # A tag on the first name leaves the last one there.
    line = p("Write to ", text("Thomas", tag(ids("1"), tom)), ".avery@example.org.")
    assert told(desk, line) == UNREACHED


@pytest.mark.parametrize(
    ("line", "is_told"),
    [
        ("ann.lee@example.org", True),
        ("annlee.example.org", True),
        ("www.leeann.org", True),
        ("a.lee@example.org", True),
        ("alee@example.org", True),
        ("lee_1960@example.org", True),
        ("www.sleep.org", False),
        ("www.leeward.org", False),
    ],
)
def test_a_short_last_name_in_an_address(desk: Desk, line: str, is_told: bool) -> None:
    desk.person("Lee, Ann", "Marsh, Eve")
    assert told(desk, p(line)) == [("name_out_of_reach", "Ann Lee")] * is_told


@pytest.mark.parametrize(
    ("fields", "is_told"),
    [
        ({"URL": "https://example.org/averyhouse"}, True),
        ({"DOI": "10.1000/AVERY.5"}, True),
        ({"publisher": "avery press"}, True),
        ({"publisher": "AVERY PRESS"}, True),
        ({"publisher": "aviary press"}, False),
        ({"archive": "avery papers"}, False),  # a book does not print it
        ({"kind": "archive", "archive": "avery papers"}, True),
        ({"URL": "https://example.org/thomas"}, False),
    ],
)
def test_a_source_that_has_a_name_in_small_letters(
    desk: Desk, tom: int, fields: dict[str, str], is_told: bool
) -> None:
    book = desk.source("Rivers", **fields)
    assert told(desk, p("So", footnote(source(book)))) == IN_SOURCE * is_told


def test_an_address_with_the_name_of_somebody_who_gets_a_published_one(desk: Desk) -> None:
    tom = desk.person("Avery, Thomas")
    book = desk.source("Rivers", URL="https://example.org/averyhouse")
    chapters = [desk.chapter(p("averyhouse.net")), desk.chapter(p("So", footnote(source(book))))]
    before = [desk.make(one).names_digest for one in chapters]
    desk.db.get_one(Subject, tom).published = "Hale, Bertram"
    desk.db.commit()
    assert not {desk.make(one).names_digest for one in chapters} & set(before)


# --- characters that nobody sees

SOFT, ZERO, JOINER, NON_JOINER = "\u00ad", "\u200b", "\u200d", "\u200c"


@pytest.mark.parametrize("unseen", [SOFT, ZERO, JOINER, NON_JOINER, "\u2060", "\ufeff"])
def test_a_name_with_a_character_in_it_that_nobody_sees(desk: Desk, tom: int, unseen: str) -> None:
    name = f"Av{unseen}ery"
    on = tag(ids("1"), tom)
    piece_id = desk.chapter(
        h(1, A, f"The {name}s"),
        p(
            f"Then {name} came. ",
            text(f"Thomas {name}", on),
            footnote(f"So {name}", note_id=ids("n")),
        ),
        p("So", footnote(source(desk.source(f"Rivers of {name}"), prefix=f"as {name} says"))),
        title=f"{name}\u2019s Mill",
    )
    desk.book(title=f"The {name}s{unseen}")
    release = desk.make(piece_id)
    kinds = [one.kind for one in release.problems]
    assert kinds == [
        *("name_out_of_reach", "name_untagged", "name_untagged", "name_untagged"),
        *("name_out_of_reach", "name_out_of_reach", "source_names_person"),
    ]
    assert "Then Avery came. Bertram Hale[So Avery]|" in said(release.blocks)
    assert unseen not in repr((release.title, release.blocks, release.book, release.problems))
    assert release.book["title"] == "The Averys"
    # Nobody sees it, so it is no change either.
    seen = desk.make(desk.chapter(p("Then Avery came."), title="One"))
    hidden = desk.make(desk.chapter(p(f"Then {name} came.{unseen}"), title=f"O{unseen}ne"))
    assert (seen.text_digest, seen.names_digest) == (hidden.text_digest, hidden.names_digest)


def test_a_record_with_such_a_character_in_it(desk: Desk) -> None:
    other = {"name": f"T{SOFT}ommy", "points": False, "published": f"Ber{ZERO}tie"}
    tom = desk.person(f"Av{SOFT}ery, Thomas", f"Ha{SOFT}le, Bertram", other)
    line = [text("Avery", tag(ids("1"), tom)), " and ", text("Tommy", tag(ids("2"), tom)), "."]
    release = desk.make(desk.chapter(p("Avery came."), p(*line)))
    assert [(one.kind, one.name) for one in release.problems] == [("name_untagged", HIM)]
    assert said(release.blocks) == "Avery came.|Hale and Bertie.|"


def test_what_joins_letters_that_need_it_stays(desk: Desk) -> None:
    persian = f"\u0645\u06cc{NON_JOINER}\u062e\u0648\u0627\u0647\u0645"
    hindi = f"\u0915\u094d{JOINER}\u0937"
    family = f"\U0001f468{JOINER}\U0001f469"
    line = f"{persian} {hindi} {family} a{JOINER}b"
    release = desk.make(desk.chapter(p(line)))
    assert said(release.blocks) == f"{persian} {hindi} {family} ab|"


def test_nothing_but_what_nobody_sees(desk: Desk) -> None:
    piece_id = desk.chapter(p(SOFT, footnote(ZERO), text(ZERO, {"type": "bold"})), p(ZERO))
    release = desk.make(piece_id)
    assert (said(release.blocks), release.warnings) == ("||", ["nothing_written"])


def test_a_no_holds_beside_a_character_that_nobody_sees(desk: Desk, tom: int, admin: User) -> None:
    piece_id = desk.chapter(p(f"In the win{SOFT}ter Avery came to the ri{SOFT}ver."))
    piece = desk.db.get_one(Piece, piece_id)
    [mention] = look(Names({tom: ["Avery"]}, {}), "", piece.text)
    assert told(desk, *(piece.text or {})["content"]) == [("name_untagged", HIM)]
    no = {"subject_id": tom, "key": mention.key, "refused_at": NOW, "refused_by": admin.id}
    desk.db.add(MentionRefusal(**no))
    desk.db.commit()
    assert desk.make(piece_id).problems == []
