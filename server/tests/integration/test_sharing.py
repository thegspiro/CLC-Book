"""Publishing parts of the book and taking them down, through HTTP. Nobody is real."""

from collections import Counter
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text, update
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.config import Settings
from clcbook.models import (
    Audience,
    AuditEntry,
    BookLayout,
    MentionRefusal,
    Piece,
    Place,
    Role,
    Share,
    Source,
    Subject,
)
from clcbook.sharing import release, store
from clcbook.sharing.harmless import Harmless
from clcbook.sharing.names import Addresses
from clcbook.sharing.store import readable
from clcbook.sources import formatter
from clcbook.writing.find import lines
from clcbook.writing.mentions import Mention
from tests.integration.conftest import NOW, wait_for_lock_waits
from tests.integration.test_outline import Json, Writer, item
from tests.integration.test_release import Desk, said
from tests.unit.test_document import A, B, C, doc, footnote, h, node, p, source, tag
from tests.unit.test_document import text as words_of
from tests.unit.test_index import ids

NOWHERE = 9_999
STATUS = {"not_found": 404, "not_allowed": 403, "invalid_request": 422}


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


class Author(Writer):
    """An admin, who also puts records straight into the database."""

    def __init__(self, app: FastAPI, db: Session, role: Role = Role.ADMIN) -> None:
        super().__init__(app, db, role)
        self.desk = Desk(db)

    def call(self, method: str, path: str = "", body: Any = None, status: int = 200) -> Any:
        answer = self.http.request(method, f"/api/sharing{path}", json=body)
        assert answer.status_code == status, (answer.status_code, answer.text[:300])
        return answer.json() if answer.content else None

    def refuse(self, code: str, method: str, path: str = "", body: Any = None) -> None:
        assert self.call(method, path, body, STATUS.get(code, 409)) == {"error": code}

    def parts(self) -> list[Json]:
        found: list[Json] = self.call("GET")["parts"]
        return found

    def part(self) -> Json:
        (found,) = self.parts()
        return found

    def look(self, piece_id: int, heading_id: str | None = None, audience: str = "public") -> Json:
        body = {"piece_id": piece_id, "heading_id": heading_id, "audience": audience}
        found: Json = self.call("POST", "/preview", body)
        return found

    def order(self, piece_id: int, heading_id: str | None = None, audience: str = "public") -> Json:
        """What the button sends once all is ticked."""
        seen = self.look(piece_id, heading_id, audience)
        about = {"piece_id": piece_id, "heading_id": heading_id, "audience": audience}
        fine = [one["key"] for one in seen["problems"]]
        return about | {"digest": seen["digest"], "fine": fine}

    def publish(
        self, piece_id: int, heading_id: str | None = None, audience: str = "public"
    ) -> Json:
        """The part as it is then in the list."""
        listed = self.call("POST", "/publish", self.order(piece_id, heading_id, audience))
        (found,) = [
            one for one in listed["parts"]
            if (one["piece_id"], one["heading_id"]) == (piece_id, heading_id)
        ]  # fmt: skip
        return dict(found)

    def share(self, share_id: int) -> Share:
        self.db.rollback()
        self.db.expire_all()
        return self.db.get_one(Share, share_id)

    def is_readable(self, share_id: int) -> bool:
        return readable(self.db, self.share(share_id))

    def put(self, row_type: type[Subject | Source | Piece], row_id: int, **values: Any) -> None:
        self.db.rollback()
        row = self.db.get_one(row_type, row_id)
        for name, value in values.items():
            setattr(row, name, value)
        self.db.commit()

    def logged(self) -> list[tuple[str, Any]]:
        self.db.rollback()
        rows = self.db.scalars(
            select(AuditEntry).where(AuditEntry.action.like("part%")).order_by(AuditEntry.id)
        )
        return [(row.action, row.detail) for row in rows]


@pytest.fixture
def author(app: FastAPI, db: Session) -> Author:
    return Author(app, db)


def two_sections(author: Author, title: str = "The Mill") -> int:
    return author.chapter(
        title, p("First."), h(1, A, "Rain"), p("It fell."), h(1, B, "Sun"), p("It shone.")
    )


def a_no(author: Author, piece_id: int, name: str) -> str:
    """The key of a no to the first place in this piece where the name is."""
    author.db.rollback()
    piece = author.db.get_one(Piece, piece_id)
    for line in lines({"title": piece.title}, piece.text):
        if (start := line.words.find(name)) >= 0:
            return Mention(0, start, start + len(name), (1,), line).key
    raise AssertionError(name)


# --- who, and what is refused


@pytest.mark.parametrize("role", [Role.CONTRIBUTOR, Role.REVIEWER])
def test_only_admins_share(app: FastAPI, db: Session, role: Role) -> None:
    other = Author(app, db, role)
    about = {"piece_id": 1, "heading_id": None, "audience": "public"}
    for method, path, body in (
        ("GET", "", None),
        ("POST", "/preview", about),
        ("POST", "/publish", about | {"digest": "0" * 64, "fine": []}),
        ("POST", "/1/take-down", None),
    ):
        other.refuse("not_allowed", method, path, body)
        other_http = TestClient(app, base_url=str(other.http.base_url))
        origin = {"Origin": str(other.http.base_url)}
        answer = other_http.request(method, f"/api/sharing{path}", json=body, headers=origin)
        assert (answer.status_code, answer.json()) == (401, {"error": "not_signed_in"})


def test_what_cannot_be_asked_for(author: Author) -> None:
    piece_id = two_sections(author)
    good = author.order(piece_id)
    for wrong in (
        {"audience": "private"},
        {"heading_id": ""},
        {"heading_id": "A" * 12},
        {"digest": "x"},
        {"fine": ["x"]},
        {"more": 1},
    ):
        author.refuse("invalid_request", "POST", "/publish", good | wrong)
    assert author.parts() == []


def test_what_is_not_there(author: Author) -> None:
    piece_id = two_sections(author)
    good = author.order(piece_id)
    trashed = two_sections(author, "Gone")
    author.ask("POST", "/trash", {"item": item(trashed)})
    part_id = author.add("Part one", kind="part")
    for about in (
        {"piece_id": NOWHERE},
        {"piece_id": trashed},
        {"piece_id": part_id},
        {"heading_id": C},
    ):
        order = good | about
        author.refuse("not_found", "POST", "/publish", order)
        del order["digest"], order["fine"]
        author.refuse("not_found", "POST", "/preview", order)
    author.refuse("not_found", "POST", f"/{NOWHERE}/take-down")


def test_nothing_is_written(author: Author) -> None:
    piece_id = author.chapter("Empty", p())
    assert author.look(piece_id)["warnings"] == [{"code": "nothing_written", "count": 1}]
    author.refuse("nothing_written", "POST", "/publish", author.order(piece_id))
    assert author.parts() == []


# --- publishing


def test_publishing_and_taking_down(author: Author) -> None:
    piece_id = two_sections(author)
    seen = author.look(piece_id)
    assert (seen["title"], seen["problems"], seen["warnings"]) == ("The Mill", [], [])
    assert author.parts() == []  # looking changes nothing

    made = author.publish(piece_id)
    assert made | {"id": 0, "slug": "", "published_at": ""} == {
        "id": 0,
        "slug": "",
        "piece_id": piece_id,
        "heading_id": None,
        "audience": "public",
        "title": "The Mill",
        "published_at": "",
        "text_changed": False,
        "names_changed": False,
        "is_there": "yes",
        "open_comments": 0,
    }
    assert len(made["slug"]) == 22
    assert author.share(made["id"]).body == {
        "blocks": seen["blocks"],
        "book": {"title": "", "author": ""},
    }
    assert author.is_readable(made["id"])

    # For others, under the same link.
    again = author.publish(piece_id, audience="guests")
    assert (again["id"], again["slug"]) == (made["id"], made["slug"])
    assert again["audience"] == "guests"

    for _ in range(2):  # also when it is down already
        assert author.call("POST", f"/{made['id']}/take-down")["parts"] == []
        share = author.share(made["id"])
        assert (share.audience, share.body) == (Audience.PRIVATE, None)
        assert not author.is_readable(made["id"])
    assert author.publish(piece_id)["slug"] == made["slug"]
    slug = {"slug": made["slug"]}
    assert author.logged() == [
        ("part_published", slug),
        ("part_published", slug),
        ("part_taken_down", slug),
        ("part_published", slug),
    ]


def test_a_section_is_a_part_of_its_own(author: Author) -> None:
    piece_id = two_sections(author)
    section = author.publish(piece_id, B, "guests")
    chapter = author.publish(piece_id, audience="guests")
    first = author.publish(piece_id, A, "guests")
    assert section["title"] == "Sun"
    assert said(author.share(section["id"]).body["blocks"]) == "It shone.|"  # type: ignore[index]
    # As they are in the outline, not as they were published.
    assert [one["id"] for one in author.parts()] == [chapter["id"], first["id"], section["id"]]


def test_each_problem_has_to_be_ticked(author: Author) -> None:
    author.desk.person("Avery, Thomas", "Hale, Bertram")
    piece_id = author.chapter("The Mill", p("Thomas Avery came."), p("Then Avery left."))
    order = author.order(piece_id)
    first, second = order["fine"]
    for fine in ([], [first], ["0" * 64, second]):
        author.refuse("names_left", "POST", "/publish", order | {"fine": fine})
    assert [one["fine"] for one in author.look(piece_id)["problems"]] == [False, False]
    author.call("POST", "/publish", order | {"fine": [first, second, "0" * 64]})
    share_id = author.part()["id"]
    assert author.share(share_id).fine == [first, second]

    # It stays ticked, also after it was taken down, but a new place is not.
    author.call("POST", f"/{share_id}/take-down")
    author.write(piece_id, p("Thomas Avery came."), p("Avery slept."), p("Then Avery left."))
    problems = author.look(piece_id)["problems"]
    assert [(one["words"], one["fine"]) for one in problems] == [
        ("Thomas Avery came.", True),
        ("Avery slept.", False),
        ("Then Avery left.", True),
    ]


# --- what he looked at is what he publishes


def test_what_changed_since_he_looked_is_refused(author: Author) -> None:
    tom = author.desk.person("Avery, Thomas", "Hale, Bertram")
    book = author.desk.source("Rivers", publisher="Example Press")
    piece_id = author.chapter(
        "The Mill",
        p(words_of("Thomas", tag(ids("1"), tom)), " came.", footnote(source(book))),
    )
    changes: list[Callable[[], object]] = [
        lambda: author.write(piece_id, p(words_of("Thomas", tag(ids("1"), tom)), " met Berg.")),
        lambda: author.ask("PATCH", "/items", {"item": item(piece_id), "title": "The Dam"}),
        lambda: author.put(Subject, tom, published="Hale, Bert"),
        lambda: author.desk.person("Berg, Ann", "Lund, Eva"),  # now a real name is in the text
    ]
    for change in changes:
        order = author.order(piece_id)
        change()
        author.refuse("changed_since", "POST", "/publish", order)
        assert author.parts() == []
    order = author.order(piece_id)
    author.refuse("changed_since", "POST", "/publish", order | {"audience": "guests"})
    author.call("POST", "/publish", order)


@pytest.mark.parametrize("what", ["text", "name", "source", "trash", "no", "guests"])
def test_what_changes_while_the_copy_is_made_is_refused(
    author: Author, monkeypatch: pytest.MonkeyPatch, engine: Engine, what: str
) -> None:
    tom = author.desk.person("Avery, Thomas", "Hale, Bertram")
    book = author.desk.source("Rivers")
    passage = tag(ids("1"), tom)
    piece_id = author.chapter(
        "The Mill",
        p(words_of("Thomas", passage), footnote(source(book))),
        h(1, A, "Rain"),
        p(words_of("It fell.", passage)),
    )
    section = author.publish(piece_id, A)
    author.call("POST", f"/{section['id']}/take-down")
    order = author.order(piece_id)
    key = a_no(author, piece_id, "Thomas")
    make = release.make

    def slow(*args: Any) -> release.Release:
        made = make(*args)
        with Session(engine) as other:
            if what == "text":
                piece = other.get_one(Piece, piece_id)
                piece.text, piece.revision = doc(p("Thomas")), piece.revision + 1
            elif what == "name":
                other.get_one(Subject, tom).published = "Hale, Bert"
            elif what == "no":
                other.add(MentionRefusal(subject_id=tom, key=key, refused_at=NOW))
            elif what == "guests":
                other.get_one(Share, section["id"]).audience = Audience.GUESTS
            elif what == "source":
                other.get_one(Source, book).fields = {"title": "Streams"}
            else:
                other.get_one(Piece, piece_id).place = Place.TRASH
            other.commit()
        return made

    monkeypatch.setattr(release, "make", slow)
    author.refuse("changed_since", "POST", "/publish", order)
    assert piece_id not in [one["piece_id"] for one in author.parts() if not one["heading_id"]]


@pytest.mark.parametrize("heading_id", [None, A])
def test_a_no_that_came_later(author: Author, heading_id: str | None) -> None:
    """In a passage that is tagged with somebody, it leaves the name as it is. The passage can go
    on outside of the section."""
    tom = author.desk.person("Avery, Thomas", "Hale, Bertram")
    passage = tag(ids("1"), tom)
    piece_id = author.chapter(
        "The Mill",
        h(1, A, "Rain"),
        p(words_of("So Thomas Avery came.", passage)),
        h(1, B, "Sun"),
        p(words_of("It shone.", passage)),
    )
    author.publish(piece_id, heading_id)
    assert "Bertram Hale" in said(author.look(piece_id, heading_id)["blocks"])
    key = a_no(author, piece_id, "Thomas Avery")
    author.db.add(MentionRefusal(subject_id=tom, key=key, refused_at=NOW))
    author.db.commit()
    assert "Thomas Avery" in said(author.look(piece_id, heading_id)["blocks"])
    part = author.part()
    assert (part["text_changed"], part["names_changed"]) == (False, True)
    author.publish(piece_id, heading_id)
    assert not author.part()["names_changed"]


def test_two_publish_at_once(author: Author, engine: Engine, root_engine: Engine) -> None:
    piece_id = two_sections(author)
    order = author.order(piece_id)
    with ThreadPoolExecutor(2) as pool:
        with engine.connect() as holder:
            holder.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
            both = [pool.submit(author.call, "POST", "/publish", order) for _ in range(2)]
            wait_for_lock_waits(root_engine, 2)
            holder.rollback()
        (one,), (other,) = (each.result(timeout=30)["parts"] for each in both)
    assert (one["id"], one["slug"]) == (other["id"], other["slug"])
    assert len(author.logged()) == 2


# --- what has changed since


def test_a_published_name_that_came_later(author: Author) -> None:
    """Also of somebody who was never tagged there."""
    tom = author.desk.person("Avery, Thomas")
    named = author.publish(author.chapter("One", p("Thomas Avery came.")))
    other = author.publish(author.chapter("Two", p("Nobody came.")))

    def changed() -> dict[int, tuple[bool, bool]]:
        return {one["id"]: (one["text_changed"], one["names_changed"]) for one in author.parts()}

    assert changed() == {named["id"]: (False, False), other["id"]: (False, False)}
    author.put(Subject, tom, published="Hale, Bertram")
    assert changed() == {named["id"]: (False, True), other["id"]: (False, False)}
    author.publish(named["piece_id"])
    assert changed()[named["id"]] == (False, False)
    author.write(other["piece_id"], p("Somebody came."))
    assert changed() == {named["id"]: (False, False), other["id"]: (True, False)}


def test_another_title_of_the_book(author: Author) -> None:
    author.desk.book(title="By the River", subtitle="Some Years", author="An Author")
    piece_id = author.chapter("One", p("Nobody came."))
    order = author.order(piece_id)

    def put(**values: str) -> None:
        author.db.rollback()
        author.db.execute(update(BookLayout).values(**values))
        author.db.commit()

    def changed() -> tuple[bool, bool]:
        return author.part()["text_changed"], author.part()["names_changed"]

    # He looked at the part with the title that was there then.
    put(title="Rivers")
    author.refuse("changed_since", "POST", "/publish", order)
    author.publish(piece_id)
    assert changed() == (False, False)
    for values in ({"title": "Ponds"}, {"author": "Somebody"}):
        put(**values)
        assert changed() == (True, False)
        author.publish(piece_id)
        assert changed() == (False, False)
    # Readers are not told the subtitle, and a name that comes later is no other text.
    put(subtitle="The Years of Thomas Avery")
    assert changed() == (False, False)
    author.desk.person("Avery, Thomas", "Hale, Bertram")
    assert changed() == (False, True)


def test_what_is_about_no_place_is_asked_once(author: Author) -> None:
    """The place, the relative, the source, and the title page were looked at with the first."""
    tom = author.desk.person("Avery, Thomas", "Hale, Bertram")
    author.desk.person("Hale, Bertram")
    author.desk.person("Avery, Ruth")
    author.desk.person("Avery Hall", kind="place")
    author.desk.book(title="The Averys")
    book = author.desk.source("Letters of Thomas Avery")
    lines = p("Avery came to Avery Hall with Ruth Avery."), p("So", footnote(source(book)))
    first, second = (author.chapter(name, *lines) for name in ("One", "Two"))

    def asked(piece_id: int, audience: str = "guests") -> dict[str, bool]:
        problems = author.look(piece_id, None, audience)["problems"]
        assert len({one["kind"] for one in problems}) == len(problems)
        return {one["kind"]: one["fine"] for one in problems}

    once = {"name_in_another", "relative_unchanged", "source_names_person", "stand_in_taken"}
    once |= {"name_out_of_reach"}
    assert asked(first) == dict.fromkeys(once | {"name_untagged"}, False)
    author.publish(first, audience="guests")
    # Only what stands in this text is left to look at, though the words there are the same.
    assert asked(second) == dict.fromkeys(once, True) | {"name_untagged": False}
    assert not any(asked(second, "public").values())
    author.publish(second, audience="guests")
    assert all(asked(first).values()) and all(asked(second).values())
    # The other one keeps what was ticked, also once this one is taken down or has other words.
    author.write(first, p("Nobody came."))
    author.publish(first, audience="guests")
    assert all(asked(second).values())
    author.put(Subject, tom, others=[{"name": "Tommy", "points": False}])
    author.put(Source, book, fields={"title": "More Letters of Thomas Avery"})
    assert [kind for kind, fine in asked(second).items() if not fine] == ["source_names_person"]


def test_a_name_under_another_tag_is_asked_at_each_place(author: Author) -> None:
    """Fine for "the Avery farm" says nothing of "Thomas Avery's farm" in another chapter."""
    author.desk.person("Avery, Thomas", "Hale, Bertram")
    farm = author.desk.person("Old Farm", kind="place")
    on = tag(ids("1"), farm)
    first = author.chapter("One", p("At ", words_of("the Avery farm", on), "."))
    second = author.chapter("Two", p("At ", words_of("Thomas Avery\u2019s farm", on), "."))
    author.publish(first)
    [problem] = author.look(second)["problems"]
    assert (problem["kind"], problem["other"], problem["fine"]) == (
        *("name_under_another_tag", "Old Farm"),
        False,
    )
    assert author.look(first)["problems"][0]["fine"]


def test_the_list_looks_at_the_people_once(author: Author, monkeypatch: pytest.MonkeyPatch) -> None:
    author.desk.person("Avery, Thomas", "Hale, Bertram")
    for name in ("One", "Two", "Three"):
        author.publish(author.chapter(name, p("Avery came. See averyhouse.net.")))
    made: list[str] = []
    for one in (Addresses, Harmless):
        init = one.__init__

        def counted(self: Any, *given: Any, _init: Any = init, **more: Any) -> None:
            made.append(type(self).__name__)
            _init(self, *given, **more)

        monkeypatch.setattr(one, "__init__", counted)
    assert len(author.parts()) == 3
    assert Counter(made) == {"Addresses": 1, "Harmless": 1}


def test_a_title_of_a_chapter_is_no_title_page(author: Author) -> None:
    author.desk.person("Avery, Thomas", "Hale, Bertram")
    author.publish(author.chapter("The Averys", p("Nobody came.")))
    author.desk.book(title="The Averys")
    problems = author.look(author.chapter("Two", p("Nobody came.")))["problems"]
    assert [(one["kind"], one["fine"]) for one in problems] == [("name_out_of_reach", False)]


def test_the_list_needs_no_formatter(author: Author, monkeypatch: pytest.MonkeyPatch) -> None:
    book = author.desk.source("Rivers")
    author.publish(author.chapter("One", p("So.", footnote(source(book)))))

    def fail(*args: Any, **more: Any) -> None:
        raise AssertionError

    monkeypatch.setattr(formatter, "format_book", fail)
    monkeypatch.setattr(release, "put_into_words", fail)
    assert not author.part()["text_changed"]


# --- where it is


def test_a_section_goes_to_another_chapter(author: Author) -> None:
    piece_id = two_sections(author)
    made = author.publish(piece_id, A)
    other = author.chapter("Another", p("Before."))
    author.move(piece_id, A, piece_id=other)
    part = author.part()
    assert (part["piece_id"], part["is_there"], part["text_changed"]) == (other, "yes", False)
    assert author.is_readable(made["id"])
    # Publishing it there is publishing the same part, with what was ticked and its link.
    again = author.publish(other, A)
    assert (again["id"], again["slug"]) == (made["id"], made["slug"])
    assert author.share(made["id"]).piece_id == other
    # The old chapter no longer matters to it, and the new one does.
    author.ask("POST", "/trash", {"item": item(piece_id)})
    assert author.is_readable(made["id"])
    author.ask("POST", "/trash", {"item": item(other)})
    assert not author.is_readable(made["id"])


def test_a_chapter_is_joined_to_another(author: Author) -> None:
    """Its own text stays in the hidden piece. The words that count are in the other."""
    before = author.chapter("Before", p("Early."))
    piece_id = two_sections(author)
    section, chapter = author.publish(piece_id, A), author.publish(piece_id)
    author.ask("POST", "/reshape", {"item": item(piece_id), "combine_with_previous": True})
    found = {one["id"]: one for one in author.parts()}
    there = found[section["id"]]
    assert (there["piece_id"], there["is_there"]) == (before, "yes")
    assert author.is_readable(section["id"])
    # The chapter as such is no more, so it is closed.
    assert found[chapter["id"]]["is_there"] == "trash"
    assert not author.is_readable(chapter["id"])
    author.call("POST", f"/{chapter['id']}/take-down")
    assert author.call("POST", f"/{section['id']}/take-down")["parts"] == []


@pytest.mark.parametrize("heading_id", [None, A])
def test_a_chapter_goes_to_the_trash_and_back(author: Author, heading_id: str | None) -> None:
    piece_id = two_sections(author)
    made = author.publish(piece_id, heading_id)
    author.ask("POST", "/trash", {"item": item(piece_id)})
    assert author.part()["is_there"] == "trash"
    assert not author.is_readable(made["id"])
    author.ask("POST", "/put-back", {"item": item(piece_id)})
    assert author.part()["is_there"] == "yes"
    assert author.is_readable(made["id"])
    author.ask("POST", "/trash", {"item": item(piece_id)})
    assert author.call("POST", f"/{made['id']}/take-down")["parts"] == []


def test_a_section_goes_to_the_trash_alone(author: Author) -> None:
    """There it is a piece of its own, whose title was its heading."""
    piece_id = author.chapter(
        "The Mill", p("First."), h(1, A, "Rain"), p("It fell."), h(2, B, "Hail"), p("Hard.")
    )
    section, topic = author.publish(piece_id, A), author.publish(piece_id, B)
    author.ask("POST", "/trash", {"item": item(piece_id, A)})
    assert [one["is_there"] for one in author.parts()] == ["trash", "trash"]
    assert not author.is_readable(section["id"])
    assert not author.is_readable(topic["id"])
    trashed = author.parts()[0]["piece_id"]
    author.ask("POST", "/put-back", {"item": item(trashed)})
    assert [one["is_there"] for one in author.parts()] == ["yes", "yes"]
    assert author.is_readable(section["id"])


def test_a_heading_is_gone(author: Author) -> None:
    piece_id = two_sections(author)
    made = author.publish(piece_id, A)
    author.write(piece_id, p("First. It fell."), h(1, B, "Sun"), p("It shone."))
    part = author.part()
    assert (part["piece_id"], part["is_there"]) == (piece_id, "gone")
    assert (part["text_changed"], part["names_changed"]) == (False, False)
    assert not author.is_readable(made["id"])
    # The chapter it was in takes it along to the trash.
    author.ask("POST", "/trash", {"item": item(piece_id)})
    assert not author.is_readable(made["id"])
    assert author.part()["is_there"] == "trash"
    assert author.call("POST", f"/{made['id']}/take-down")["parts"] == []


def delete_for_good(author: Author, piece_id: int, heading_id: str | None = None) -> None:
    author.ask("POST", "/trash", {"item": item(piece_id, heading_id)})
    for each in author.outline()["trash"]:
        author.ask("DELETE", f"/trash/{each['id']}")


def test_a_section_that_was_deleted_for_good_stays_closed(author: Author) -> None:
    piece_id = two_sections(author)
    made = author.publish(piece_id, A)
    delete_for_good(author, piece_id, A)
    part = author.part()
    assert (part["piece_id"], part["is_there"]) == (piece_id, "gone")
    assert not author.is_readable(made["id"])
    assert author.call("POST", f"/{made['id']}/take-down")["parts"] == []


def test_a_section_outlives_the_chapter_it_was_in(author: Author) -> None:
    """The list notes where it is now, also of one that is private."""
    piece_id = two_sections(author)
    made, private = author.publish(piece_id, A), author.publish(piece_id, B)
    author.call("POST", f"/{private['id']}/take-down")
    other = author.chapter("Another", p("Before."))
    author.move(piece_id, A, piece_id=other)
    author.move(piece_id, B, piece_id=other)
    assert author.part()["piece_id"] == other
    assert author.share(made["id"]).piece_id == author.share(private["id"]).piece_id == other
    delete_for_good(author, piece_id)
    part = author.part()
    assert (part["piece_id"], part["is_there"], part["slug"]) == (other, "yes", made["slug"])
    assert author.is_readable(made["id"])
    assert author.publish(other, B)["slug"] == private["slug"]


def test_taking_down_notes_where_it_is(author: Author) -> None:
    piece_id = two_sections(author)
    made = author.publish(piece_id, A)
    other = author.chapter("Another", p("Before."))
    author.move(piece_id, A, piece_id=other)
    author.db.rollback()
    store.take_down(author.db, made["id"], author.id, None)
    author.db.commit()
    assert author.share(made["id"]).piece_id == other


def test_a_section_that_moved_and_was_never_looked_at_again(author: Author) -> None:
    """Closed is the safe side. It can be published again under its link."""
    piece_id = two_sections(author)
    made = author.publish(piece_id, A)
    other = author.chapter("Another", p("Before."))
    author.move(piece_id, A, piece_id=other)
    assert author.is_readable(made["id"])
    delete_for_good(author, piece_id)
    assert not author.is_readable(made["id"])
    part = author.part()
    assert (part["piece_id"], part["is_there"]) == (None, "gone")
    again = author.publish(other, A)
    assert (again["id"], again["slug"], again["is_there"]) == (made["id"], made["slug"], "yes")
    assert author.is_readable(made["id"])


def test_a_section_does_not_open_through_its_double(author: Author) -> None:
    """It is in two chapters, and the one it was published from goes to the trash and then for
    good. Nobody has asked for the other one to be read."""
    piece_id = two_sections(author)
    made = author.publish(piece_id, A)
    author.chapter("Another", h(1, A, "Rain"), p("Not yet for anyone."))
    author.ask("POST", "/trash", {"item": item(piece_id)})
    assert author.part()["is_there"] == "trash"
    assert author.share(made["id"]).piece_id == piece_id
    author.ask("DELETE", f"/trash/{piece_id}")
    for _ in range(2):
        assert not author.is_readable(made["id"])
        part = author.part()
        assert (part["piece_id"], part["is_there"]) == (None, "gone")
    assert author.call("POST", f"/{made['id']}/take-down")["parts"] == []


def test_a_section_in_the_trash_does_not_open_through_its_double(author: Author) -> None:
    piece_id = two_sections(author)
    made = author.publish(piece_id, A)
    author.chapter("Another", h(1, A, "Rain"), p("Not yet for anyone."))
    author.ask("POST", "/trash", {"item": item(piece_id, A)})
    assert not author.is_readable(made["id"])
    part = author.part()
    assert part["is_there"] == "trash"
    author.ask("DELETE", f"/trash/{part['piece_id']}")
    assert not author.is_readable(made["id"])
    assert author.part()["is_there"] == "gone"


def test_a_private_part_whose_chapter_is_gone_is_forgotten(author: Author) -> None:
    rows = [author.publish(two_sections(author, title)) for title in ("One", "Two", "Three")]
    for row in rows[:2]:
        author.call("POST", f"/{row['id']}/take-down")
    delete_for_good(author, rows[0]["piece_id"])
    delete_for_good(author, rows[2]["piece_id"])
    assert [one["id"] for one in author.parts()] == [rows[2]["id"]]
    author.db.rollback()
    assert list(author.db.scalars(select(Share.id).order_by(Share.id))) == [
        rows[1]["id"],
        rows[2]["id"],
    ]


def test_a_chapter_that_was_deleted_for_good(author: Author) -> None:
    kept = author.publish(two_sections(author, "Kept"))
    rows = [author.publish(two_sections(author, title)) for title in ("One", "Two")]
    for row in rows:
        delete_for_good(author, row["piece_id"])
        assert not author.is_readable(row["id"])
    found = author.parts()
    assert [one["id"] for one in found] == [kept["id"], *(row["id"] for row in rows)]
    for one in found[1:]:
        assert (one["piece_id"], one["is_there"]) == (None, "gone")
        assert (one["text_changed"], one["names_changed"]) == (False, False)
        author.call("POST", f"/{one['id']}/take-down")
        # Nothing can ever be published under its link again.
        author.refuse("not_found", "POST", f"/{one['id']}/take-down")
    assert author.part()["id"] == kept["id"]


def test_taking_down_one_of_two_with_the_same_heading(author: Author) -> None:
    """An earlier version can bring a section back that has moved. Each chapter has one row."""
    piece_id, other = two_sections(author), author.chapter("Another", h(1, A, "Rain"), p("So."))
    one, two = author.publish(piece_id, A), author.publish(other, A)
    author.write(piece_id, p("First."))
    assert [part["piece_id"] for part in author.parts()] == [other, other]
    author.call("POST", f"/{one['id']}/take-down")
    assert author.part()["id"] == two["id"]


def test_the_ids_of_headings_alone_are_read_from_the_texts(author: Author) -> None:
    """MySQL finds the same ones as the author's list does."""
    empty = author.chapter("Empty", p())
    piece_id = author.chapter(
        "The Mill", node("blockquote", p("Said.")), h(1, A, "Rain"), p("It."), h(2, B, "Sun")
    )
    part_id = author.add("Part one", kind="part")
    author.db.rollback()
    found = store.read_outline(author.db)._heading_ids
    assert found == {empty: [], piece_id: [A, B], part_id: []}


def test_after_a_restore_it_is_private(author: Author) -> None:
    """The title, the time, and what it was made of are still there then."""
    piece_id = two_sections(author)
    made = author.publish(piece_id)
    author.db.execute(text("UPDATE shares SET audience = 'private', body = NULL"))
    author.db.commit()
    assert author.parts() == []
    assert not author.is_readable(made["id"])
    assert author.publish(piece_id)["slug"] == made["slug"]
