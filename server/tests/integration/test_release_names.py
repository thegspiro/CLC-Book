"""Which real names are told before a part is published, and which are not. Nobody is real."""

from collections import Counter
from typing import Any

import pytest
from sqlalchemy.orm import Session

from clcbook.models import MentionRefusal, Piece, Subject, User
from clcbook.writing.mentions import Names, look
from tests.integration.conftest import NOW
from tests.integration.test_release import Desk, said
from tests.unit.test_document import A, footnote, h, p, source, tag, text, words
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
    assert told(desk, p("At ", text("Avery Mill", on), ".")) == UNDER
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
UNDER = [("name_under_another_tag", HIM)]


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


# --- names that are other words too


def people(desk: Desk) -> None:
    for name, published in (
        *(("Carter, John", "Hale, Bertram"), ("Stone, Paul", "Marsh, Edwin")),
        *(("Young, Mark", "Dell, Oscar"), ("Church, Grace", "Lind, Cora")),
    ):
        desk.person(name, published)


def names_told(desk: Desk, *lines: str, **more: Any) -> list[str]:
    return [name for _, name in told(desk, *(p(line) for line in lines), **more)]


@pytest.mark.parametrize(
    "line",
    [
        *("We read John 3:16.", "Our verses were in Mark 4.", "The Bible lay open at John 14."),
        *("The Gospel of John is long.", "They read the Gospel according to Mark aloud."),
        *("The Gospels of Mark and John differ.", "The Book of Mark was read."),
        *("So the apostle Paul said.", "The Apostle Paul went on.", "He left St. John for later."),
        *("The apostles Paul and John were there.", "The church of Saint Paul stood there."),
        *("They read First John.", "He knew Second John, too.", "See 1 John 4:8 and 2 John 1."),
        *("Then II John 1 was read.", "He taught Mark\u2019s Gospel.", "It is in I John 4."),
        *("We heard the apostles Peter, Paul, and John.", "In St. John it is written."),
        # What follows, or "the", makes it another thing.
        *("The Young People came.", "Young People sang.", "The Young People\u2019s hour."),
        *("The Church came.", "In the Church\u2019s name.", "We lived on Church Street."),
        *("It was the Stone Age.", "Young men came."),
    ],
)
def test_what_is_no_name_of_somebody_in_the_list(desk: Desk, line: str) -> None:
    people(desk)
    assert names_told(desk, line) == names_told(desk, "So", title=line) == []
    assert told(desk, p("So", footnote(line))) == []


@pytest.mark.parametrize(
    ("line", "names"),
    [
        ("John came.", ["John Carter"]),
        ("John 12 years later came.", ["John Carter"]),
        ("John 1921 was his mark.", ["John Carter"]),
        ("We saw John, 14, there.", ["John Carter"]),
        ("First John came in.", ["John Carter"]),
        ("They read First John together.", ["John Carter"]),
        ("They were John 12, Mark 10, and Paul 8.", ["John Carter", "Mark Young", "Paul Stone"]),
        ("It is in Mark 4.", ["Mark Young"]),
        ("After World War II John served.", ["John Carter"]),
        ("On May 3 John was ordained.", ["John Carter"]),
        ("On May 3 John 12 others came.", ["John Carter"]),
        ("At age 3 John moved.", ["John Carter"]),
        ("Then see 1 John.", ["John Carter"]),
        ("We met John 10:30 a.m. there.", ["John Carter"]),
        ("The apostles taught, and John came.", ["John Carter"]),
        ("The apostles Peter and Paul, and John came.", ["John Carter"]),
        ("The Apostles Creed and John came.", ["John Carter"]),
        ("He brought the gospel to John.", ["John Carter"]),
        ("They lived on Main St. John came.", ["John Carter"]),
        ("John\u2019s gospel tent burned.", ["John Carter"]),
        ("John\u2019s Gospel Hall burned.", ["John Carter"]),
        ("It stood behind the Stone barn.", ["Paul Stone"]),
        ("The Stone wedding was in May.", ["Paul Stone"]),
        ("It was at the Stone.", ["Paul Stone"]),
        ("The Young barn burned.", ["Mark Young"]),
        ("Then the Young men came.", ["Mark Young"]),
        ("They built the Stone wall.", ["Paul Stone"]),
        ("The book of John was lost.", ["John Carter"]),
        ("The letters of Paul were lost.", ["Paul Stone"]),
        ("The apostle Paul Stone said.", ["Paul Stone"]),
        ("St. John B. Carter said.", ["John Carter"] * 2),
        ("The apostle Paul and John came.", ["John Carter"]),
        ("Paul 4 was no book.", ["Paul Stone"]),
        ("The Churches came.", ["Grace Church"]),
        ("The Church family came.", ["Grace Church"]),
        ("Church came.", ["Grace Church"]),
        ("Sister Church came.", ["Grace Church"]),
        ("G. Church Street", ["Grace Church"]),
        ("Grace E. Church Street", ["Grace Church"] * 2),
        ("Young came.", ["Mark Young"]),
        ("The Youngs came.", ["Mark Young"]),
        ("Mr. Young People", ["Mark Young"]),
        ("The Carters came.", ["John Carter"]),
        ("The Carter came.", ["John Carter"]),
        ("Carter Street", ["John Carter"]),
    ],
)
def test_what_is_told_when_in_doubt(desk: Desk, line: str, names: list[str]) -> None:
    people(desk)
    assert names_told(desk, line) == names


def test_such_words_are_changed_where_a_tag_says_so(desk: Desk) -> None:
    john = desk.person("Carter, John", "Hale, Bertram")
    line = p("Then ", text("John", tag(ids("1"), john)), " 3 times, and John 3:16.")
    release = desk.make(desk.chapter(line))
    assert (said(release.blocks), release.problems) == (
        "Then Bertram 3 times, and John 3:16.|",
        [],
    )


def test_such_words_on_the_title_page_and_in_a_source(desk: Desk) -> None:
    people(desk)
    desk.book(title="The Gospel of John", subtitle="The Church on Church Street")
    book = desk.source("The Young People of the Church", publisher="springfield church press")
    assert told(desk, p("So", footnote(source(book)))) == []
    kind = "source_names_person"
    for more in (
        {"title": "The Young People and Grace Church"},
        {"title": "Rivers", "publisher": "grace church"},
        {"title": "Rivers", "URL": "https://example.org/gracechurch"},
        {"title": "Rivers", "author": [{"family": "Church", "given": "G."}]},
    ):
        found = told(desk, p("So", footnote(source(desk.source(**more)))))
        assert found == [(kind, "Grace Church")], more
    book = desk.source("Rivers", URL="https://example.org/springfieldchurch")
    assert told(desk, p("So", footnote(source(book)))) == []


def test_places_with_such_a_word_in_their_name(desk: Desk) -> None:
    people(desk)
    for name in ("Springfield Church", "The Church", "Church Street", "Young People\u2019s Hour"):
        thing = desk.person(name, kind="thing", thing="other")
        on = tag(ids("1"), thing)
        assert told(desk, p("Then ", text(name, on), " and the ", text("Church", on), ".")) == []
    for name in (
        "Grace Church Fund",
        "Stone Hall",
        "Old Stone Barn",
        "The Stone",
        "The Stones\u2019 Farm",
        "Carter Street",
    ):
        desk.person(name, kind="thing", thing="other")
        assert told(desk, p(f"Then {name}.")) == [("name_in_another", name)], name


def test_a_source_by_somebody_else_in_the_list(desk: Desk, tom: int) -> None:
    ted = desk.person("Berg, Ted", "", {"name": "Avery, T. B.", "points": False})
    author = {"given": "T. B.", "family": "Avery"}
    line = p("So", footnote(source(desk.source("Rivers", author=[author]))))
    # Only that somebody else has the same last name, once for the whole book.
    assert told(desk, line) == [("relative_unchanged", "Ted Berg")]
    his = {"given": "T.", "family": "Avery"}
    by_him = p("So", footnote(source(desk.source("Rivers", author=[his]))))
    assert ("source_names_person", HIM) in told(desk, by_him)
    in_title = desk.source("Letters of Thomas Avery", author=[author])
    assert ("source_names_person", HIM) in told(desk, p("So", footnote(source(in_title))))
    desk.db.get_one(Subject, ted).removed_at = NOW
    desk.db.commit()
    assert told(desk, line) == IN_SOURCE


# --- a chapter as he writes them

CHAPTER = (
    "In the spring of that year the Church met in a rented hall behind the feed store. John Carter "
    "opened the first evening with a reading from John 3:16, and Paul Stone followed with a few "
    "verses from Mark 4. Nobody had brought a hymnal, so Grace Church wrote the words on a long "
    "sheet of brown paper and pinned it to the wall.",
    "The Young People came later. They were nine at first, and by the summer they were thirty. "
    "Mark Young taught them the Gospel of John, one chapter each week, and made them learn the "
    "names of the twelve in order. He said that the apostle Paul had walked farther than any of "
    "them would ever drive. When the Young People asked for a room of their own, the Church gave "
    "them the loft.",
    "By then the Carters had moved into the house on the corner. John kept a list of who was ill, "
    "and Grace carried soup to each of them. On Sundays the reading was from First John or from "
    "the letters of Paul, and in the evening from St. Mark or St. John. The Church had no bell, "
    "and nobody missed one.",
    "The hard winter came next. Carter wrote to the owner of the hall and asked for another month. "
    "Stone sold his truck. Every night that week they read from John 14 and prayed, and on Friday "
    "a letter came. The Church could stay. Young read it aloud twice, because the ones at the back "
    "had not believed it the first time.",
    "What the Church remembered of those years was not the cold. It was the sound of the Young "
    "People on the stairs, the apostle John read aloud by lamplight, and the coffee, which was "
    "always too weak. The Stones brought a better pot in the end. Paul said that Second Timothy "
    "had nothing to say against it, and that he had looked.",
)


def test_a_chapter_with_names_that_are_also_in_the_bible(desk: Desk) -> None:
    people(desk)
    assert 280 <= sum(len(each.split()) for each in CHAPTER) <= 340
    release = desk.make(desk.chapter(*(p(each) for each in CHAPTER), title="The Rented Hall"))
    assert Counter(one.name for one in release.problems) == {
        "John Carter": 6,  # John Carter, the Carters, John, First John or, Carter, John 14 and
        "Paul Stone": 5,  # Paul Stone, the letters of Paul, Stone, the Stones, Paul
        "Mark Young": 2,  # Mark Young, Young
        "Grace Church": 2,  # Grace Church, Grace
    }


@pytest.mark.parametrize(
    ("line", "name"),
    [
        ("We left the Hill property.", "Hill"),
        ("It was near the King store.", "King"),
        ("He passed the West farm.", "West"),
        ("See hillfarm.example.org.", "Hill"),
    ],
)
def test_the_last_name_of_a_family_that_is_a_common_word(desk: Desk, line: str, name: str) -> None:
    for each, published in (("Hill", "Marsh"), ("King", "Lind"), ("West", "Dell")):
        desk.person(f"{each}, Ann", f"{published}, Ida")
    assert [one for _, one in told(desk, p(line))] == [f"Ann {name}"]


# --- what a source is called


@pytest.mark.parametrize(
    ("title", "is_told"),
    [
        ("Songs of Tommy", True),
        ("Thomas James Remembers", True),
        ("Thomas Remembers", False),
        # The formatter gives these their capitals.
        ("the story of thomas avery", True),
        ("the story of thomas james avery", True),
        ("songs of tommy", True),
        ("thomas james remembers", True),
        ("the story of thomas", False),
        ("the avery of the valley", False),
    ],
)
def test_a_title_with_a_name_in_it(desk: Desk, title: str, is_told: bool) -> None:
    other = {"name": "Tommy", "points": False, "published": "Bertie"}
    desk.person("Avery, Thomas James", "Hale, Bertram", other)
    line = p("So", footnote(source(desk.source(title))))
    assert told(desk, line) == [("source_names_person", "Thomas James Avery")] * is_told


def test_a_letter_with_a_first_name_in_small_letters(desk: Desk, tom: int) -> None:
    letter = desk.source("a note to thomas", kind="letter")
    assert told(desk, p("So", footnote(source(letter)))) == IN_SOURCE


def test_other_first_names_that_are_books_of_the_bible(desk: Desk) -> None:
    desk.person("Carter, John", "Hale, Bertram", {"name": "Mark", "points": False})
    for title in ("The Gospel of Mark", "the gospel of mark"):
        assert told(desk, p("So", footnote(source(desk.source(title))))) == []


# --- a name in words that are tagged for somebody else


@pytest.fixture
def ruth(desk: Desk) -> int:
    return desk.person("Berg, Ruth")


@pytest.mark.parametrize(
    "words",
    ["Thomas\u2019s wife", "Thomas Avery\u2019s wife", "the Avery farm", "Mrs. Thomas Avery"],
)
def test_a_name_in_words_that_are_tagged_for_another(
    desk: Desk, tom: int, ruth: int, words: str
) -> None:
    farm = desk.person("Old Farm", kind="place")
    for who, name in ((ruth, "Ruth Berg"), (farm, "Old Farm"), (999_999, None)):
        line = p("Then ", text(words, tag(ids("1"), who)), " was there.")
        [problem] = desk.make(desk.chapter(h(1, A, "One"), line)).problems
        assert (problem.kind, problem.name, problem.other) == (
            *("name_under_another_tag", HIM),
            name,
        )
        assert (problem.subject_id, problem.heading_id) == (tom, A)
        assert problem.words == f"Then {words} was there."


def test_each_place_under_another_tag_is_told_in_its_order(desk: Desk, tom: int, ruth: int) -> None:
    on, more = tag(ids("1"), ruth), tag(ids("2"), ruth)
    lines = (
        p("One ", text("Thomas\u2019s wife", on)),
        p("Two Avery came."),
        p("So", footnote(words("three ", text("Avery\u2019s wife", more)))),
    )
    found = desk.make(desk.chapter(*lines)).problems
    assert [one.kind for one in found] == [UNDER[0][0], "name_untagged", UNDER[0][0]]
    assert len({one.key for one in found}) == 3 and not any(one.is_beside for one in found)


def test_what_is_the_name_of_the_other_one_too(desk: Desk, tom: int) -> None:
    thomas = desk.person("Berg, Thomas")
    sister = desk.person("Avery, Ruth")
    assert told(desk, p(text("Thomas", tag(ids("1"), thomas)), " came.")) == []
    # That is told of her already, once for the whole book.
    line = p(text("The Averys", tag(ids("1"), sister)), " came.")
    assert told(desk, line) == [("relative_unchanged", "Ruth Avery")]
    # But not for a record that is no longer in the list.
    desk.db.get_one(Subject, sister).removed_at = NOW
    desk.db.commit()
    assert told(desk, line) == UNDER


def test_a_name_under_the_tag_of_somebody_who_is_hidden_too(desk: Desk, tom: int) -> None:
    ann = desk.person("Berg, Ann", "Marsh, Eve")
    on = tag(ids("1"), ann)
    assert told(desk, p(text("Thomas\u2019s Ann", on), " came.")) == UNDER
    # What is left of a name that both have.
    eve = desk.person("Avery, Eve", "Lind, Ida")
    release = desk.make(desk.chapter(p(text("Thomas Avery", tag(ids("1"), eve)), " came.")))
    assert said(release.blocks) == "Thomas Lind came.|"
    assert [(one.kind, one.name) for one in release.problems] == UNDER


# --- a stand-in with a real name in it


def test_a_stand_in_with_the_last_name_of_somebody_who_is_hidden(desk: Desk, tom: int) -> None:
    eve = desk.person("Avery, Eve", "Avery, Edith")
    release = desk.make(desk.chapter(p(text("Eve", tag(ids("1"), eve)), " came.")))
    [problem] = release.problems
    assert (problem.kind, problem.name, problem.words, problem.subject_id) == (
        *("real_name_in_stand_in", "Eve Avery", "Avery, Thomas", eve),
    )
    assert problem.is_beside
    assert told(desk, p("Nobody came.")) == []


def test_a_stand_in_for_another_name_counts_and_the_own_last_name_does_not(desk: Desk) -> None:
    other = {"name": "Evie", "points": False, "published": "Edie Lee"}
    eve = desk.person("Avery, Eve", "Avery, Edith", other)
    line = p(text("Eve", tag(ids("1"), eve)), " came.")
    assert told(desk, line) == []
    lee = desk.person("Lee, Ann")
    before = desk.make(desk.chapter(line)).names_digest
    desk.db.get_one(Subject, lee).published = "Marsh, Ida"
    desk.db.commit()
    release = desk.make(desk.chapter(line))
    assert [one.kind for one in release.problems] == ["real_name_in_stand_in"]
    assert release.names_digest != before
