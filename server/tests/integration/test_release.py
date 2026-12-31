"""Releases made from a real database, with footnotes from the real formatter. Nobody is real."""

import json
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.errors import ApiError
from clcbook.exports.book import read_layout
from clcbook.models import (
    Audience,
    BookLayout,
    MentionRefusal,
    Piece,
    PieceKind,
    Place,
    Share,
    Source,
    Subject,
    SubjectLink,
    User,
)
from clcbook.sharing.release import NotThere, Release, digests, make, part_of
from clcbook.sources import formatter, store
from clcbook.subjects import store as subject_store
from clcbook.writing.document import check, count_words
from clcbook.writing.mentions import Names, look
from tests.integration.conftest import NOW
from tests.unit.test_document import (
    A,
    B,
    C,
    D,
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
    suggested,
    tag,
    text,
    titled,
    words,
)
from tests.unit.test_index import ids

GUESTS, PUBLIC = Audience.GUESTS, Audience.PUBLIC
BOLD, ITALIC = {"type": "bold"}, {"type": "italic"}


class Desk:
    """Puts things straight into the database."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.count = 0

    def _add[T: (Piece, Subject, Source, SubjectLink, Share, BookLayout)](self, row: T) -> T:
        self.db.add(row)
        self.db.commit()
        return row

    def key(self) -> str:
        self.count += 1
        return f"{self.count:012}"

    def chapter(self, *blocks: Any, title: str = "The Mill", **more: Any) -> int:
        made = check(doc(*blocks))
        values = {"kind": PieceKind.CHAPTER, "place": Place.BODY, "position": 1} | more
        piece = Piece(title=title, text=made, words=count_words(made), updated_at=NOW, **values)
        return self._add(piece).id

    def person(self, name: str, published: str = "", *others: Any, **more: Any) -> int:
        values = {"kind": "person", "note": "SECRET", "facts": {}, "revision": 1} | more
        times = {"created_at": NOW, "updated_at": NOW, "made_key": self.key()}
        row = Subject(name=name, published=published, others=list(others), **values, **times)
        return self._add(row).id

    def source(self, title: str, **fields: Any) -> int:
        kind = fields.pop("kind", "book")
        removed = {"removed_at": NOW} if fields.pop("removed", False) else {}
        times = {"created_at": NOW, "updated_at": NOW, "made_key": self.key()}
        about = {"kind": kind, "note": "SECRET", "always_listed": False, "revision": 1}
        return self._add(Source(fields={"title": title} | fields, **about, **times, **removed)).id

    def link(self, one: int, other: int) -> None:
        self._add(SubjectLink(from_id=one, to_id=other, kind="parent", words=""))

    def share(self, piece_id: int, heading_id: str, audience: Audience) -> None:
        body: dict[str, Any] | None = None if audience == Audience.PRIVATE else {"blocks": []}
        more: dict[str, Any] = {"audience": audience, "body": body, "fine": []}
        self._add(Share(slug=self.key(), piece_id=piece_id, heading_id=heading_id, **more))

    def book(self, **more: str) -> None:
        values = {"look": "open", "page_size": "6x9", "title": "", "subtitle": "", "author": ""}
        self._add(BookLayout(id=1, names_note="", updated_at=NOW, **(values | more)))

    def make(self, piece_id: int, heading_id: str = "", audience: Audience = PUBLIC) -> Release:
        self.db.rollback()
        made = make(self.db, piece_id, heading_id, audience)
        assert not self.db.new and not self.db.dirty  # nothing of it is ever stored
        return made


@pytest.fixture
def desk(db: Session) -> Desk:
    return Desk(db)


def problems(release: Release) -> list[tuple[str, str, str]]:
    return [(one.kind, one.name, one.words) for one in release.problems]


def said(blocks: Any) -> str:
    """The words, with what a footnote says in brackets."""
    if isinstance(blocks, list):
        return "".join(said(one) for one in blocks)
    inner = said([*blocks.get("runs", []), *blocks.get("blocks", []), *blocks.get("items", [])])
    if blocks["t"] == "note":
        return f"[{inner}]"
    return str(blocks.get("s", "")) + inner + ("|" if blocks["t"] in ("p", "h") else "")


# --- nothing private


def test_nothing_private_is_in_a_release(desk: Desk) -> None:
    tom = desk.person("Avery, Thomas", "Hale, Bertram", {"name": "Tommy", "points": True})
    ann = desk.person("Berg, Ann")
    book = desk.source("Rivers", publisher="Example Press")
    secret = [private(kind, ids(n), "SECRET") for kind, n in (("comeBack", "1"), ("reEdit", "2"))]
    his = tag(ids("t"), tom, "SECRET of Thomas Avery")
    note_words = words("So said ", text("Avery", his), text(".", suggested(".", "SECRET")))
    inner = node("orderedList", node("listItem", p("two")))
    piece_id = desk.chapter(
        titled(1, A, text("Avery", tag(ids("3"), tom)), "\u2019s mill")
        | {
            "attrs": {
                "level": 1,
                "id": A,
                "status": "done",
                "note": "SECRET",
                "marks": [section_mark("like", ids("4"), "SECRET")],
            }
        },
        p(
            text("bold", BOLD, *secret),
            text(" both", BOLD, ITALIC),
            node("hardBreak"),
            stop(ids("5"), "SECRET"),
            text("Thomas Avery", tag(ids("6"), tom, "SECRET")),
            text(" came", suggested(" came", "SECRET", by="SECRET", id_=ids("7"))),
            needs(ids("8"), "SECRET"),
            " home.",
            footnote(note_words, unsure=True, note_id=ids("9")),
            footnote(source(book, prefix="see", suffix="too"), note_id=ids("z")),
        ),
        node("blockquote", p("said ", text("Ann", tag(ids("y"), ann)))),
        node("bulletList", node("listItem", p("one"), inner)),
        node("sceneBreak"),
        h(2, B, "A topic"),
    )
    release = desk.make(piece_id)
    assert release.blocks == [
        {"t": "h", "level": 1, "runs": [{"t": "text", "s": "Hale\u2019s mill"}]},
        {
            "t": "p",
            "runs": [
                {"t": "text", "s": "bold", "b": True},
                {"t": "text", "s": " both", "b": True, "i": True},
                {"t": "br"},
                {"t": "text", "s": "Bertram Hale came home."},
                {"t": "note", "runs": [{"t": "text", "s": "So said Hale."}]},
                {
                    "t": "note",
                    "runs": [
                        {"t": "text", "s": "see "},
                        {"t": "text", "s": "Rivers", "i": True},
                        {"t": "text", "s": " (Example Press, n.d.) too."},
                    ],
                },
            ],
        },
        {"t": "quote", "blocks": [{"t": "p", "runs": [{"t": "text", "s": "said Ann"}]}]},
        {
            "t": "list",
            "ordered": False,
            "items": [
                [
                    {"t": "p", "runs": [{"t": "text", "s": "one"}]},
                    {
                        "t": "list",
                        "ordered": True,
                        "items": [[{"t": "p", "runs": [{"t": "text", "s": "two"}]}]],
                    },
                ]
            ],
        },
        {"t": "break"},
        {"t": "h", "level": 2, "runs": [{"t": "text", "s": "A topic"}]},
    ]
    sent = json.dumps([release.title, release.blocks])
    every_id = [A, B, *(ids(letter) for letter in "123456789tzy")]
    for hidden in ("SECRET", "Avery", "Thomas", "Tommy", *every_id):
        assert hidden not in sent, hidden
    assert release.title == "The Mill"
    # What the tags say for the index is no problem, as no reader gets it.
    assert release.problems == []
    assert release.warnings == [
        *("come_back:2", "source_needed:1", "suggestions:2", "unsure_note:1"),
    ]
    assert release.real_names == ["Ann Berg"]


def test_a_section_with_its_topics(desk: Desk) -> None:
    piece_id = desk.chapter(
        p(text("OTHER", private("comeBack"))),
        h(1, A, "One"),
        p("first"),
        h(2, B, "Topic"),
        p("second"),
        h(1, C, "Two"),
        p("OTHER"),
        title="OTHER",
    )
    release = desk.make(piece_id, A)
    assert release.title == "One"
    assert [(one["t"], one.get("level")) for one in release.blocks] == [
        ("p", None),
        ("h", 1),
        ("p", None),
    ]
    assert said(release.blocks) == "first|Topic|second|"
    assert "OTHER" not in repr(release) and release.warnings == []
    topic = desk.make(piece_id, B)
    assert (topic.title, said(topic.blocks)) == ("Topic", "second|")


def test_a_later_section_gives_its_source_in_full(desk: Desk) -> None:
    author = [{"family": "Doe", "given": "Ann"}]
    book = desk.source("A History of Rivers", author=author, publisher="Example Press")
    cites = [footnote(source(book), note_id=ids(n)) for n in "xyz"]
    piece_id = desk.chapter(
        h(1, A, "One"), p("a", cites[0]), h(1, B, "Two"), p("b", cites[1]), p("c", cites[2])
    )
    whole = said(desk.make(piece_id).blocks)
    assert whole.count("Example Press") == 1 and "b[Doe, " in whole
    assert said(desk.make(piece_id, B).blocks).startswith(
        "b[Ann Doe, A History of Rivers (Example Press, n.d.).]|c[Doe, "
    )


# --- a heading becomes a title


def test_the_footnotes_of_a_heading(desk: Desk) -> None:
    tom = desk.person("Avery, Thomas", "Hale, Bertram")
    book = desk.source("A History of Rivers", publisher="Example Press")
    first, second = (footnote(source(book), note_id=ids(n)) for n in "xy")
    piece_id = desk.chapter(
        titled(1, A, text("Avery", tag(subject_id=tom)), first, needs()),
        node("blockquote", p("said", second)),
        p("then"),
        titled(1, B, "Two", footnote("lost", note_id=ids("z"))),
        h(2, C, "Topic"),
        p("under the topic"),
        titled(1, D, "Three", footnote("alone", note_id=ids("w"))),
    )
    release = desk.make(piece_id, A)
    assert (release.title, release.problems) == ("Hale", [])
    # The one that comes first now is the one that says all of it.
    assert said(release.blocks) == (
        "said[A History of Rivers (Example Press, n.d.).][A History of Rivers.]|then|"
    )
    # With no paragraph to go to, they have one of their own, before the next heading.
    for heading_id, blocks in ((B, "[lost]|Topic|under the topic|"), (D, "[alone]|")):
        release = desk.make(piece_id, heading_id)
        assert (said(release.blocks), release.warnings) == (blocks, [])
    # In the whole chapter each stays where it is.
    assert "Two[lost]|" in said(desk.make(piece_id).blocks)


def test_a_heading_that_is_too_long_for_a_title(desk: Desk) -> None:
    long = "word " * 80
    piece_id = desk.chapter(titled(1, A, long, footnote("a note")), p("then"))
    release = desk.make(piece_id, A)
    assert len(release.title) <= 300 and long.startswith(release.title)
    assert said(release.blocks) == f"{long}[a note]|then|"


@pytest.mark.parametrize(
    ("blocks", "warnings"),
    [
        ((p(),), ["nothing_written"]),
        ((p(needs()),), ["source_needed:1", "nothing_written"]),
        ((p(footnote("a note")),), []),
        ((h(1, A, "One"), p()), []),
    ],
)
def test_whether_anything_is_written(desk: Desk, blocks: Any, warnings: list[str]) -> None:
    assert desk.make(desk.chapter(*blocks)).warnings == warnings


def test_a_section_of_only_its_heading(desk: Desk) -> None:
    release = desk.make(desk.chapter(h(1, A, "One")), A)
    assert (release.blocks, release.warnings) == ([], ["nothing_written"])


# --- names


def test_nobody_has_a_published_name(desk: Desk) -> None:
    tom, ann = desk.person("Avery, Thomas"), desk.person("Berg, Ann")
    mill = desk.person("The Mill", kind="place")
    merged = desk.person("Avery, Tommy", merged_into=tom)
    piece_id = desk.chapter(
        *(
            p(text(name, tag(ids(n), who)))
            for name, n, who in (
                *(("Tommy", "1", merged), ("Ann", "2", ann), ("Thomas", "3", tom)),
                *(("Mill", "4", mill), ("Nobody", "5", 999_999)),
            )
        )
    )
    release = desk.make(piece_id)
    assert release.problems == []
    assert release.real_names == ["Ann Berg", "Thomas Avery"]
    assert said(release.blocks) == "Tommy|Ann|Thomas|Mill|Nobody|"


def test_each_kind_of_problem(desk: Desk) -> None:
    desk.book(title="The Averys", author="A. Writer")
    tom = desk.person("Avery, Thomas", "Hale, Bertram", {"name": "Red", "points": False})
    son = desk.person("Avery, John")
    desk.person("Hale, Bertram")
    # Whose stand-in is taken too, but who is not in this chapter.
    desk.person("Colby, Ruth", "Marsh, Eve")
    desk.person("Marsh, Eve")
    desk.link(tom, son)
    book = desk.source("Letters of Thomas Avery")
    desk.source("Thomas Avery, not cited here")
    piece_id = desk.chapter(
        h(1, A, "One"),
        p("Then Thomas came with ", text("Red", tag(ids("1"), tom)), "."),
        p("And ", text("John", tag(ids("2"), son)), footnote(source(book, prefix="as Avery says"))),
        h(1, B, "Two"),
        title="Avery\u2019s Mill",
    )
    desk.share(piece_id, A, GUESTS)
    release = desk.make(piece_id)
    him = "Thomas Avery"
    assert problems(release) == [
        ("name_out_of_reach", him, "Avery\u2019s Mill"),
        ("name_untagged", him, "Then Thomas came with Red."),
        ("stand_in_missing", him, "Then Thomas came with Red."),
        ("name_out_of_reach", him, "as Avery says"),
        ("name_out_of_reach", him, "The Averys"),
        ("source_names_person", him, "Letters of Thomas Avery"),
        ("stand_in_taken", him, "Hale, Bertram"),
        ("relative_unchanged", "John Avery", "Avery, Thomas"),
        ("holds_guests_section", "One", "One"),
    ]
    places = [(one.subject_id, one.source_id, one.heading_id) for one in release.problems]
    assert places == [
        (tom, None, None),
        (tom, None, A),
        (tom, None, A),
        (tom, None, A),
        (tom, None, None),
        (tom, book, None),
        (tom, None, None),
        (son, None, None),
        (None, None, A),
    ]
    assert len({one.key for one in release.problems}) == len(release.problems)
    # A section is asked about what is in it, and what is beside it.
    assert [kind for kind, _, _ in problems(desk.make(piece_id, B))] == ["name_out_of_reach"]


def test_a_no_in_find_mentions_settles_it(desk: Desk, admin: User) -> None:
    tom = desk.person("Avery, Thomas", "Hale, Bertram")
    piece_id = desk.chapter(p("Then Avery came."))
    piece = desk.db.get_one(Piece, piece_id)
    [mention] = look(Names({tom: ["Avery"]}, {}), "", piece.text)
    assert len(desk.make(piece_id).problems) == 1
    no = {"subject_id": tom, "key": mention.key, "refused_at": NOW, "refused_by": admin.id}
    desk.db.add(MentionRefusal(**no))
    desk.db.commit()
    assert desk.make(piece_id).problems == []


def test_a_key_stays_as_long_as_its_words_do(desk: Desk) -> None:
    desk.person("Avery, Thomas", "Hale, Bertram")

    def keys(*lines: str) -> list[str]:
        made = desk.make(desk.chapter(*(p(line) for line in lines), title="One"))
        return [one.key for one in made.problems]

    [key] = keys("Then Avery came.")
    assert keys("Something else.", "Then Avery came.", "And more.") == [key]
    assert keys("Then Avery left.") != [key]
    twice = keys("Then Avery came.", "Then Avery came.")
    assert len({key, *twice}) == 3


def about(desk: Desk, *lines: Any, kind: str, heading_id: str = "") -> list[tuple[str, str]]:
    """The problems of this kind in a chapter with these blocks."""
    found = problems(desk.make(desk.chapter(*lines), heading_id))
    return [(name, near) for one, name, near in found if one == kind]


@pytest.mark.parametrize(
    ("name", "shown"),
    [
        ({"given": "Thomas J.", "family": "Avery"}, "Thomas J. Avery"),
        ({"given": "T. J.", "family": "Avery"}, "T. J. Avery"),
        ({"given": "T.", "family": "Avery"}, "T. Avery"),
        ({"given": "Tom", "family": "Avery"}, "Tom Avery"),
        ({"given": "Rev. T. J.", "family": "AVERY"}, "Rev. T. J. AVERY"),
        ({"given": "Thomas", "family": "Avery"}, "Thomas Avery"),
        ({"literal": "Thomas J. Avery"}, "Thomas J. Avery"),
        ({"literal": "Avery, T. J."}, "Avery, T. J."),
        ({"given": "T. J.", "family": "Avery Jr."}, "T. J. Avery Jr."),
        ({"given": "T. J.", "family": "Avery, Jr."}, "T. J. Avery, Jr."),
        ({"family": "Avery Jr."}, "Avery Jr."),
        ({"given": "T.", "family": "Avery-Berg"}, "T. Avery-Berg"),
        ({"literal": "The Avery Family"}, "The Avery Family"),
        ({"literal": "Ruth Avery"}, None),
        ({"given": "Ruth", "family": "Avery"}, None),
        ({"given": "Ruth", "family": "Avery Jr."}, None),
        ({"given": "Thomas", "family": "Jones"}, None),
        ({"literal": "The Mill Trust"}, None),
    ],
)
def test_a_source_by_somebody_whose_name_is_published(
    desk: Desk, name: dict[str, str], shown: str | None
) -> None:
    desk.person("Avery, Thomas", "Hale, Bertram")
    book = desk.source("Rivers", author=[{"given": "Ann", "family": "Berg"}, name])
    found = about(desk, p("So", footnote(source(book))), kind="source_names_person")
    assert found == ([("Thomas Avery", shown)] if shown else [])


@pytest.mark.parametrize(
    ("record", "given", "is_told"),
    [
        ("Avery, J. Thomas", "Thomas", True),
        ("Avery, J. Thomas", "T.", True),
        ("Avery, J. Thomas", "John", True),
        ("Avery, Thomas Jonah", "Jonah", True),
        ("Avery, Thomas Jonah", "J.", True),
        ("Avery, Thomas Jonah", "Ruth", False),
    ],
)
def test_each_first_name_of_somebody_counts_in_a_source(
    desk: Desk, record: str, given: str, is_told: bool
) -> None:
    desk.person(record, "Hale, Bertram")
    book = desk.source("Rivers", author=[{"given": given, "family": "Avery"}])
    found = about(desk, p("So", footnote(source(book))), kind="source_names_person")
    assert [near for _, near in found] == [f"{given} Avery"] * is_told


def test_a_last_name_with_more_than_one_word_in_a_source(desk: Desk) -> None:
    desk.person("van Dyke, Ann", "Marsh, Eve")
    name = {"given": "A. L.", "non-dropping-particle": "van", "family": "Dyke"}
    book = desk.source("Rivers", editor=[name])
    line = p("So", footnote(source(book)))
    assert about(desk, line, kind="source_names_person") == [("Ann van Dyke", "A. L. van Dyke")]


def test_a_name_that_a_source_does_not_print_is_not_told(desk: Desk) -> None:
    desk.person("Avery, Thomas", "Hale, Bertram")
    book = desk.source("Rivers", recipient=[{"given": "T. J.", "family": "Avery"}])
    assert about(desk, p("So", footnote(source(book))), kind="source_names_person") == []


def test_a_relative_who_is_named_without_a_tag(desk: Desk) -> None:
    tom = desk.person("Avery, Thomas", "Hale, Bertram")
    son = desk.person("Avery, John Paul", "", {"name": "Avery, Jack", "points": False})
    desk.link(tom, son)
    told = [("John Paul Avery", "Avery, Thomas")]
    kind = "relative_unchanged"
    tagged = p(text("John", tag(ids("1"), son)), " was his son.")
    for line in ("John Paul Avery came.", "John Avery came.", "J. P. Avery came.", "Jack Avery"):
        # The chapter tells it for the tag, and the section because he is named in it.
        for heading_id in ("", A):
            assert about(desk, tagged, h(1, A), p(line), kind=kind, heading_id=heading_id) == told
        assert about(desk, p(line), kind=kind) == told
    for line in ("Nobody came.", "The Averys came.", "Avery came."):
        assert about(desk, p(line), kind=kind) == []


@pytest.mark.parametrize(
    ("tagged", "printed", "is_told"),
    [
        ("Tommy", "Tommy", True),
        ("Tommy Avery", "Tommy Hale", True),
        ("Thomas Jonah Avery", "Bertram Jonah Hale", True),
        ("T. Jonah Avery", "T. Jonah Hale", True),
        ("Old Tommy Avery", "Old Tommy Hale", True),
        ("Tommy the baker", "Tommy the baker", True),
        ("Avery\u2019s Tommy", "Hale\u2019s Tommy", True),
        ("\u201cTiger\u201d", "\u201cTiger\u201d", True),
        ("E\u0301tienne", "E\u0301tienne", True),
        ("Thomas Avery", "Bertram Hale", False),
        ("Rev. Thomas Avery", "Rev. Bertram Hale", False),
        ("Old Brother Avery", "Old Brother Hale", False),
        ("Mrs. Avery", "Mrs. Hale", False),
        ("The Averys", "The Hales", False),
        ("he", "he", False),
        ("He", "He", False),
        ("the pastor", "the pastor", False),
        ("The Pastor", "The Pastor", False),
    ],
)
def test_what_is_left_of_a_tagged_name(
    desk: Desk, tagged: str, printed: str, is_told: bool
) -> None:
    tom = desk.person("Avery, Thomas", "Hale, Bertram")
    in_note = words(text(tagged, tag(ids("2"), tom)))
    piece_id = desk.chapter(
        h(1, A),
        p("So ", text(tagged, tag(ids("1"), tom)), " came."),
        h(1, B),
        p("x", footnote(in_note)),
    )
    for heading_id, line in ((A, f"So {printed} came.|"), (B, f"x[{printed}]|")):
        release = desk.make(piece_id, heading_id)
        assert said(release.blocks) == line
        near = f"So {tagged} came." if heading_id == A else tagged
        told = [("stand_in_missing", "Thomas Avery", near)] if is_told else []
        assert problems(release) == told
        assert [one.heading_id for one in release.problems] == [heading_id] * is_told


def test_each_place_of_a_name_that_is_left_is_told(desk: Desk) -> None:
    tom = desk.person("Avery, Thomas", "Hale, Bertram")

    def told(*lines: str) -> list[str]:
        made = (
            p(before, text("Tommy", tag(f"{n:012}", tom)), " came.")
            for n, before in enumerate(lines)
        )
        found = desk.make(desk.chapter(*made)).problems
        assert {one.kind for one in found} <= {"stand_in_missing"}
        return [one.key for one in found]

    first = told("Once ")
    both = told("Once ", "Later ")
    assert both[0] == first[0] and len(set(both)) == 2
    assert len({*first, *told("Once ", "Once ")}) == 3


def test_a_tag_for_somebody_else_within_the_words_settles_them(desk: Desk) -> None:
    tom, ann = desk.person("Avery, Thomas", "Hale, Bertram"), desk.person("Berg, Ann")
    his, hers = tag(ids("1"), tom), tag(ids("2"), ann)
    line = p(text("Thomas and ", his), text("Ann", his, hers))
    assert about(desk, line, kind="stand_in_missing") == []


def test_a_tag_on_a_passage_or_on_no_words_is_no_name(desk: Desk) -> None:
    tom = desk.person("Avery, Thomas", "Hale, Bertram")
    on = tag(ids("1"), tom)
    piece_id = desk.chapter(
        titled(1, A, text("Winter", on)), titled(1, B, text("Spring", on)), p("then")
    )
    assert desk.make(piece_id).problems == desk.make(piece_id, B).problems == []
    lone = marked(stop(ids("5")), tag(ids("2"), tom))
    assert about(desk, p("Ruth", lone), kind="stand_in_missing") == []


def test_a_kind_of_block_that_nobody_knows_here(desk: Desk) -> None:
    tom = desk.person("Avery, Thomas", "Hale, Bertram")
    photo = {"type": "photo", "attrs": {"id": ids("1"), "caption": "Thomas Avery, SECRET"}}
    unknown = {"type": "map", "attrs": {"note": "SECRET"}}
    piece_id = desk.chapter(p("x"))
    text_ = doc(
        photo,
        h(1, A, "One"),
        p(text("Avery", tag(subject_id=tom)), unknown, " came."),
        photo,
        node("blockquote", photo),
        node("bulletList", node("listItem", p("one"), photo), node("listItem", photo)),
    )  # fmt: skip
    desk.db.get_one(Piece, piece_id).text = text_
    desk.db.commit()
    release = desk.make(piece_id)
    assert said(release.blocks) == "One|Hale came.|one|"
    assert [one["t"] for one in release.blocks] == ["h", "p", "list"]
    assert release.warnings == ["photos:2", "left_out:4"]
    section = desk.make(piece_id, A)
    assert (said(section.blocks), section.warnings) == (
        "Hale came.|one|",
        ["photos:1", "left_out:4"],
    )
    assert "SECRET" not in repr((release, section))


def test_a_tag_that_goes_on_in_a_block_of_an_unknown_kind(desk: Desk) -> None:
    desk.person("Avery, Thomas", "Hale, Bertram")
    ann = desk.person("Berg, Ann")
    on = tag(ids("1"), ann)
    piece_id = desk.chapter(p("x"))
    photo = {"type": "photo", "content": [text("SECRET", on)]}
    desk.db.get_one(Piece, piece_id).text = doc(h(1, A), p(text("Avery came", on)), photo)
    desk.db.commit()
    told = [("name_untagged", "Thomas Avery", "Avery came")]
    assert problems(desk.make(piece_id)) == problems(desk.make(piece_id, A)) == told


def test_a_name_beside_what_is_of_an_unknown_kind_is_still_a_name(desk: Desk) -> None:
    on = tag(ids("1"), desk.person("Avery, Thomas", "Hale, Bertram"))
    piece_id = desk.chapter(p("x"))
    line = p(text("Tommy", on), marked({"type": "map"}, on), " came.")
    desk.db.get_one(Piece, piece_id).text = doc(line)
    desk.db.commit()
    assert problems(desk.make(piece_id)) == [("stand_in_missing", "Thomas Avery", "Tommy came.")]


def test_what_he_looked_at_is_the_same_each_time(desk: Desk) -> None:
    """Names are looked up in sets, which have no order."""
    red = {"name": "Red", "points": False}
    desk.person("Avery, Thomas", "Hale, Bertram", red)
    desk.person("Berg, Ann", "Colby, Ruth")
    desk.book(title="Thomas and Ann and Red")
    book = desk.source(
        "Red and all that came of him, a story of the river, by Thomas Avery and Ann Berg"
    )
    line = "Red and Ann and Thomas and Berg and Avery."
    piece_id = desk.chapter(p(line, footnote(source(book))), p(line), title="Ann and Red")
    first = desk.make(piece_id)
    assert len(first.problems) == 2 + 2 * 5 + 3 + 2
    for _ in range(15):
        again = desk.make(piece_id)
        assert [one.key for one in again.problems] == [one.key for one in first.problems]
        assert again.names_digest == first.names_digest


def test_a_tag_that_goes_on_outside_of_the_section_names_nobody_in_it(desk: Desk) -> None:
    """In the chapter it is about a passage. In the section alone it would be on one short line,
    and say that the name there is somebody else's."""
    desk.person("Avery, Thomas", "Hale, Bertram")
    ann = desk.person("Berg, Ann")
    on = tag(ids("1"), ann, "SECRET")
    piece_id = desk.chapter(p(text("before", on)), titled(1, A, text("Avery came", on)), p("then"))
    whole, section = desk.make(piece_id), desk.make(piece_id, A)
    assert problems(section) == problems(whole) == [("name_untagged", "Thomas Avery", "Avery came")]
    assert said(section.blocks) == "then|"


# --- sections for guests


def test_when_a_section_for_guests_is_told(desk: Desk) -> None:
    piece_id = desk.chapter(h(1, A, "One"), h(2, B, "Topic"), p("x"), h(1, C, "Two"), p("y"))
    elsewhere = desk.chapter(p("other"))
    desk.share(piece_id, A, GUESTS)
    desk.share(elsewhere, B, GUESTS)  # shared before it was moved here
    desk.share(piece_id, C, PUBLIC)
    desk.share(piece_id, "", GUESTS)

    def told(heading_id: str, audience: Audience) -> list[tuple[str, str | None]]:
        made = desk.make(piece_id, heading_id, audience)
        return [(one.name, one.heading_id) for one in made.problems]

    assert told("", PUBLIC) == [("One", A), ("Topic", B)]
    assert told(A, PUBLIC) == [("Topic", B)]
    assert told(C, PUBLIC) == told("", GUESTS) == told(A, GUESTS) == []


# --- sources, and what is not there


def test_sources_that_were_removed(desk: Desk) -> None:
    gone, kept = desk.source("Boats", removed=True), desk.source("Rivers")
    cites = [footnote(source(one), note_id=f"{n:012}") for n, one in enumerate((gone, gone, kept))]
    piece_id = desk.chapter(p("x", *cites), h(1, A), p("y", footnote(source(gone))))
    assert desk.make(piece_id).warnings == ["source_removed:3"]
    assert desk.make(piece_id, A).warnings == ["source_removed:1"]


def test_what_cannot_be_shared(desk: Desk) -> None:
    part = desk.chapter(p("x"), kind=PieceKind.PART)
    desk.db.get_one(Piece, part).text = None
    desk.db.commit()
    trashed = desk.chapter(h(1, A), p("x"), place=Place.TRASH)
    there = desk.chapter(h(1, A), p("x"))
    for piece_id, heading_id in ((part, ""), (trashed, ""), (trashed, A), (there, B), (9999, "")):
        with pytest.raises(NotThere):
            desk.make(piece_id, heading_id)


def test_the_formatter_fails(desk: Desk, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(*_: object) -> None:
        raise formatter.FormatterError("no")

    piece_id = desk.chapter(p("x", footnote(source(desk.source("Rivers")))))
    monkeypatch.setattr(formatter, "format_book", fail)
    with pytest.raises(ApiError) as error:
        desk.make(piece_id)
    assert (error.value.status, error.value.code) == (503, "citations_failed")


def test_the_digests_need_no_formatter(desk: Desk, monkeypatch: pytest.MonkeyPatch) -> None:
    tom = desk.person("Avery, Thomas")
    piece_id = desk.chapter(h(1, A), p("Avery", footnote(source(desk.source("Rivers")))))
    release = desk.make(piece_id, A)
    monkeypatch.setattr(formatter, "format_book", None)

    def now() -> tuple[bytes, bytes]:
        desk.db.rollback()
        piece = desk.db.get_one(Piece, piece_id)
        subjects, library = subject_store.every(desk.db), store.for_formatter(desk.db)
        return digests(piece, part_of(piece, A), subjects, library, set(), read_layout(desk.db))

    assert now() == (release.text_digest, release.names_digest)
    assert [len(one) for one in now()] == [32, 32]
    desk.db.scalars(select(Subject).where(Subject.id == tom)).one().published = "Hale, Bertram"
    desk.db.commit()
    after = now()
    assert after[0] == release.text_digest and after[1] != release.names_digest
