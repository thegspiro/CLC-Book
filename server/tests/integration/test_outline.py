"""The outline, through HTTP, against a real database."""

import copy
import json
import logging
import random
import re
import threading
import time
from collections import Counter
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.auth.guard import COOKIE
from clcbook.auth.sessions import add_session
from clcbook.config import Settings
from clcbook.models import (
    AuditEntry,
    OutlineStep,
    Piece,
    PieceKind,
    PieceVersion,
    Place,
    Role,
    VersionReason,
)
from clcbook.writing.document import (
    EMPTY,
    Doc,
    check,
    count_words,
    footnotes,
    new_id,
    notes,
    plain_text,
    tags,
    textblocks,
    typed_in,
)
from clcbook.writing.outline import KEEP_STEPS
from tests.factories import ORIGIN
from tests.integration.conftest import make_user, wait_for_lock_waits
from tests.unit.test_document import (
    A,
    B,
    C,
    D,
    T,
    U,
    doc,
    footnote,
    h,
    needs,
    p,
    private,
    section_mark,
    source,
    stop,
    suggested,
    tag,
    titled,
)
from tests.unit.test_document import text as words_of
from tests.unit.test_document import words as note_words

Json = dict[str, Any]
E, F, G = "e" * 12, "f" * 12, "g" * 12
PLACES = ("front", "body", "back", "loose", "aside", "trash")


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


class Writer:
    """Someone signed in, who works on the outline."""

    def __init__(self, app: FastAPI, db: Session, role: Role) -> None:
        self.db = db
        self.http = TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN})
        user = make_user(role=role, display_name=f"Test {role}")
        db.add(user)
        db.flush()
        self.id = user.id
        self.http.cookies.set(COOKIE, add_session(db, user, "test", datetime.now(UTC)))
        db.commit()

    def ask(self, method: str, path: str, body: Any = None, status: int = 200) -> Json:
        answer = self.http.request(method, f"/api/outline{path}", json=body)
        assert answer.status_code == status, answer.text
        found: Json = answer.json()
        return found

    def outline(self) -> Json:
        return self.ask("GET", "")

    def refused(self, code: str, method: str, path: str, body: Any = None) -> None:
        status = {
            "not_found": 404,
            "not_allowed": 403,
            "bad_title": 422,
            "invalid_request": 422,
        }.get(code, 409)
        assert self.ask(method, path, body, status) == {"error": code}

    def add(
        self, title: str = "One", kind: str = "chapter", place: str = "body", **more: Any
    ) -> int:
        before = everything(self.db)
        self.ask("POST", "/pieces", {"kind": kind, "place": place, "title": title, **more})
        (made,) = everything(self.db).keys() - before.keys()
        return made

    def write(self, piece_id: int, *blocks: Json) -> None:
        """As a save from the editor does."""
        self.db.rollback()
        piece = self.db.get_one(Piece, piece_id)
        piece.text = check(copy.deepcopy(doc(*blocks)))
        piece.words = count_words(piece.text)
        piece.revision += 1
        self.db.commit()

    def chapter(self, title: str, *blocks: Json, **more: Any) -> int:
        piece_id = self.add(title, **more)
        self.write(piece_id, *blocks)
        return piece_id

    def move(self, moved: int, heading_id: str | None = None, /, **to: Any) -> Json:
        return self.ask("POST", "/move", {"item": item(moved, heading_id), "to": to})

    def newest_step(self) -> int:
        """The id of the step that can be undone, whoever made it."""
        steps = live_steps(self.db)
        return max((step.id for step in steps), default=1)

    def undo(self) -> Json:
        return self.ask("POST", "/undo", {"step_id": self.newest_step()})

    def undo_refused(self, code: str) -> None:
        self.refused(code, "POST", "/undo", {"step_id": self.newest_step()})


def item(piece_id: int, heading_id: str | None = None) -> Json:
    return {"piece_id": piece_id} | ({"heading_id": heading_id} if heading_id else {})


def everything(db: Session) -> dict[int, Piece]:
    db.rollback()
    db.expire_all()
    return {piece.id: piece for piece in db.scalars(select(Piece))}


def written(db: Session, piece_id: int) -> Doc:
    found = everything(db)[piece_id].text
    assert found is not None
    return found


def order(outline: Json, place: str = "body") -> list[Any]:
    """The ids: a part as [id, [its chapters]]."""
    return [
        [e["id"], [c["id"] for c in e["chapters"]]] if e["kind"] == "part" else e["id"]
        for e in outline[place]
    ]


def timeless(outline: Json) -> Json:
    """The outline without what a change and its undo rightly leave changed."""
    kept = json.loads(json.dumps(outline))
    del kept["can_undo"], kept["put_back_in"], kept["tags_left"], kept["made"]

    def clean(entry: Json) -> None:
        for name in ("revision", "updated_at", "trashed_at", "removed_at"):
            entry.pop(name, None)
        for chapter in entry.get("chapters", []):
            clean(chapter)

    for place in PLACES:
        for entry in kept[place]:
            clean(entry)
    kept["trash"].sort(key=lambda e: e["id"])
    return kept  # type: ignore[no-any-return]


def texts(db: Session) -> dict[int, Any]:
    return {key: piece.text for key, piece in everything(db).items() if not hidden(piece)}


def hidden(piece: Piece) -> bool:
    return "joined" in (piece.came_from or {})


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Writer:
    return Writer(app, db, Role.ADMIN)


@pytest.fixture
def helper(app: FastAPI, db: Session) -> Writer:
    return Writer(app, db, Role.CONTRIBUTOR)


def book_text() -> list[Json]:
    return [
        p("intro"),
        h(1, A, "First", note="plan"),
        p("a a"),
        h(2, B, "Topic"),
        p("b"),
        h(1, C, "Second", marks=[section_mark("comeBack", "1" * 12)]),
        p("c ", stop("2" * 12)),
        h(2, D, "Last topic"),
        p("d"),
    ]


@pytest.fixture
def two(admin: Writer) -> tuple[int, int]:
    """Two chapters."""
    return admin.chapter("One", *book_text()), admin.chapter(
        "Two", p("x"), h(1, E, "Third"), p("e")
    )


# --- what was made


def test_the_answer_names_what_was_made(admin: Writer, two: tuple[int, int]) -> None:
    """By its new id. It is never for the page to guess, as others add things too."""
    one, second = two

    def made(answer: Json) -> tuple[int, str | None] | None:
        found = answer["made"]
        return found and (found["piece_id"], found["heading_id"])

    known = set(everything(admin.db))

    def is_new(answer: Json) -> None:
        """The one piece that was not there before."""
        (piece_id,) = everything(admin.db).keys() - known
        known.add(piece_id)
        assert piece_id in order(answer, "loose") + order(answer) + order(answer, "trash")
        assert made(answer) == (piece_id, None)

    piece = {"kind": "page", "place": "loose", "title": "New"}
    answer = admin.ask("POST", "/pieces", piece)
    is_new(answer)
    loose = answer["made"]["piece_id"]
    answer = admin.ask("POST", "/sections", {"piece_id": second, "title": "New", "level": 1})
    section = answer["body"][1]["sections"][-1]["id"]
    assert made(answer) == (second, section)
    # What becomes something else.
    is_new(admin.move(one, A, place="loose"))
    is_new(split(admin, one, C))
    answer = admin.move(loose, piece_id=second)
    assert made(answer) == (second, answer["body"][-1]["sections"][-1]["id"])
    answer = admin.move(second, E, piece_id=one)
    assert made(answer) == (one, E)
    # In the trash it is a piece of its own, and out of it a section again.
    answer = admin.ask("POST", "/trash", {"item": item(one, E)})
    is_new(answer)
    (in_trash,) = order(answer, "trash")
    assert made(admin.ask("POST", "/put-back", {"item": item(in_trash)})) == (one, E)
    # Nothing new.
    answer = admin.ask("PATCH", "/items", {"item": item(one), "title": "Other"})
    assert made(answer) is None
    assert made(admin.outline()) is None
    assert made(admin.undo()) is None


def split(admin: Writer, piece_id: int, heading_id: str) -> Json:
    return admin.ask("POST", "/reshape", {"item": item(piece_id), "split_before": heading_id})


# --- reading


def test_an_empty_outline(admin: Writer) -> None:
    assert admin.outline() == {
        **{place: [] for place in PLACES},
        "can_undo": None,
        "totals": {"words": 0, "chapters": 0, "come_back": 0},
        "put_back_in": None,
        "tags_left": None,
        "photos_left": None,
        "made": None,
    }


def test_who_may_read(app: FastAPI, db: Session, helper: Writer) -> None:
    helper.outline()
    reviewer = Writer(app, db, Role.REVIEWER)
    one = {"item": item(1)}
    for method, path, body in [
        ("GET", "", None),
        ("GET", "/marks", None),
        ("POST", "/pieces", {"kind": "chapter", "place": "body", "title": "x"}),
        ("POST", "/sections", {"piece_id": 1, "title": "x", "level": 1}),
        ("PATCH", "/items", one),
        ("POST", "/move", one | {"to": {"place": "body"}}),
        ("POST", "/reshape", one | {"into": "loose"}),
        ("POST", "/trash", one),
        ("POST", "/put-back", one),
        ("POST", "/undo", {"step_id": 1}),
        ("DELETE", "/trash/1", None),
    ]:
        reviewer.refused("not_allowed", method, path, body)
        assert (
            TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN})
            .request(method, f"/api/outline{path}", json=body)
            .status_code
            == 401
        )


def test_the_marks_of_the_book(admin: Writer, helper: Writer, two: tuple[int, int]) -> None:
    one, other = two
    part = admin.add("Part one", kind="part")
    note = "Ask her"
    marked = [
        h(1, F, "Fourth", marks=[section_mark("like", "3" * 12, note)]),
        p(words_of("tune", private("reEdit", "4" * 12)), stop("5" * 12, "Go on")),
    ]
    inside = admin.chapter("Three", *marked, part_id=part)
    preface = admin.add("Preface", kind="page", place="front")
    aside = admin.chapter("Aside", p("y", stop("6" * 12)), place="aside")
    gone = admin.chapter("Gone", p("z", stop("7" * 12)))
    admin.ask("POST", "/trash", {"item": item(gone)})
    joined = admin.chapter("Joined", p("w", stop("8" * 12)), place="aside")
    reshape(admin, item(joined), combine_with_previous=True)

    found = admin.ask("GET", "/marks")
    assert found == helper.ask("GET", "/marks")
    # In the order of the book, without what is in the trash or went into another piece.
    assert [entry["id"] for entry in found["pieces"]] == [preface, one, other, inside, aside]
    revisions = {piece_id: piece.revision for piece_id, piece in everything(admin.db).items()}
    assert all(entry["revision"] == revisions[entry["id"]] for entry in found["pieces"])
    of = {entry["id"]: entry["marks"] for entry in found["pieces"]}

    def mark(number: str, kind: str, on: str, excerpt: str, heading: str | None, note: str) -> Json:
        return {
            **{"id": number * 12, "kind": kind, "on": on, "note": note},
            **{"excerpt": excerpt, "heading_id": heading},
        }

    assert of[preface] == of[other] == []
    assert of[one] == [
        mark("1", "comeBack", "section", "Second", C, ""),
        mark("2", "comeBack", "place", "c ", C, ""),
    ]
    assert of[inside] == [
        mark("3", "like", "section", "Fourth", F, note),
        mark("4", "reEdit", "words", "tune", F, ""),
        mark("5", "comeBack", "place", "tune", F, "Go on"),
    ]
    assert [entry["id"] for entry in of[aside]] == ["6" * 12, "8" * 12]


def test_the_marks_tell_how_many_suggestions_there_are(admin: Writer) -> None:
    def teh(number: str, said: str = "teh") -> Json:
        return words_of(said, suggested("teh", "the", id_=number * 12))

    def counted() -> dict[int, int]:
        found = admin.ask("GET", "/marks")["pieces"]
        return {entry["id"]: entry["suggestions"] for entry in found}

    # The second is stale, as somebody has written in it since.
    one = admin.chapter(
        "One",
        p("a ", teh("1"), teh("2", "tehe")),
        h(1, A, "Section"),
        p("x", footnote(note_words("in ", teh("3")))),
    )
    other = admin.chapter("Two", p("b ", teh("1")))
    none = admin.chapter("Three", p("c"))
    assert counted() == {one: 2, other: 1, none: 0}
    entry = admin.ask("GET", "/marks")["pieces"][1]
    assert entry["marks"] == []

    admin.move(one, A, piece_id=other)
    assert counted() == {one: 1, other: 2, none: 0}
    reshape(admin, item(other), combine_with_previous=True)  # both have one with the same id
    assert counted() == {one: 3, none: 0}
    check(written(admin.db, one))


def test_the_marks_are_read_while_the_trash_is_too_old(admin: Writer) -> None:
    kept, old = admin.chapter("Kept", p("x")), admin.chapter("Old", p("y", stop("1" * 12)))
    admin.ask("POST", "/trash", {"item": item(old)})
    expire(admin, old)
    before = everything(admin.db).keys()
    assert [entry["id"] for entry in admin.ask("GET", "/marks")["pieces"]] == [kept]
    assert everything(admin.db).keys() == before  # reading them deletes nothing


def notes_of(who: Writer) -> list[Json]:
    answer = who.http.get("/api/notes")
    assert answer.status_code == 200, answer.text
    found: list[Json] = answer.json()["pieces"]
    return found


def test_who_may_read_the_notes(app: FastAPI, db: Session, admin: Writer, helper: Writer) -> None:
    assert notes_of(admin) == notes_of(helper) == []
    for role in set(Role) - {Role.ADMIN, Role.CONTRIBUTOR}:
        answer = Writer(app, db, role).http.get("/api/notes")
        assert (answer.status_code, answer.json()) == (403, {"error": "not_allowed"})
    signed_out = TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN})
    assert signed_out.get("/api/notes").status_code == 401


def test_the_notes_of_the_book(admin: Writer) -> None:
    def cites(number: int, *source_ids: int) -> Json:
        return footnote(*map(source, source_ids), note_id=f"{number:012d}")

    # Source 9 is not in the library, which is for others to notice.
    one = admin.chapter(
        "One",
        p("a", cites(1, 9)),
        h(1, A, "First"),
        p("It burned. In 1901", needs(note="Ask Ann"), cites(2, 4, 9), cites(3, 4)),
        h(2, B, "Topic"),
        p(cites(4, 4)),
    )
    preface = admin.chapter("Preface", p("b", needs()), kind="page", place="front")
    aside = admin.chapter("Aside", p(footnote("only words")), place="aside")
    gone = admin.chapter("Gone", p("z", needs(), cites(1, 4)))
    admin.ask("POST", "/trash", {"item": item(gone)})
    revisions = {piece_id: piece.revision for piece_id, piece in everything(admin.db).items()}
    assert notes_of(admin) == [
        {
            "id": preface,
            "revision": revisions[preface],
            "cited": [],
            "needed": [{"id": "e" * 12, "note": "", "excerpt": "b", "heading_id": None}],
        },
        {
            "id": one,
            "revision": revisions[one],
            "cited": [
                {"source_id": 9, "count": 1, "heading_id": None},
                {"source_id": 4, "count": 2, "heading_id": A},
                {"source_id": 9, "count": 1, "heading_id": A},
                {"source_id": 4, "count": 1, "heading_id": B},
            ],
            "needed": [{"id": "e" * 12, "note": "Ask Ann", "excerpt": "In 1901", "heading_id": A}],
        },
        {"id": aside, "revision": revisions[aside], "cited": [], "needed": []},
    ]


# --- the tags


def tags_of(who: Writer) -> dict[int, list[Json]]:
    answer = who.http.get("/api/tags")
    assert answer.status_code == 200, answer.text
    assert answer.json().keys() == {"pieces"}
    for piece in answer.json()["pieces"]:
        assert piece.keys() == {"piece_id", "tags"}
    return {piece["piece_id"]: piece["tags"] for piece in answer.json()["pieces"]}


def test_who_may_read_the_tags(app: FastAPI, db: Session, admin: Writer, helper: Writer) -> None:
    assert tags_of(admin) == tags_of(helper) == {}
    for role in set(Role) - {Role.ADMIN, Role.CONTRIBUTOR}:
        answer = Writer(app, db, role).http.get("/api/tags")
        assert (answer.status_code, answer.json()) == (403, {"error": "not_allowed"})
    signed_out = TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN})
    assert signed_out.get("/api/tags").status_code == 401


def test_the_tags_of_the_book(admin: Writer) -> None:
    fire = tag("1" * 12, 4, "the fire")
    letter = note_words("See ", words_of("Avery", tag("2" * 12, 7, listed=False)))
    # There is no record at all, which is for others to notice.
    one = admin.chapter(
        "One",
        p("a ", words_of("mill", fire)),
        h(1, A, "First"),
        p(words_of("It burned", fire), footnote(letter)),
    )
    preface = admin.chapter("Preface", p("b"), kind="page", place="front")
    aside = admin.chapter("Aside", p(words_of("Avery", tag())), place="aside")
    gone = admin.chapter("Gone", p(words_of("z", tag())))
    admin.ask("POST", "/trash", {"item": item(gone)})
    found = tags_of(admin)
    assert list(found) == [entry["id"] for entry in notes_of(admin)] == [preface, one, aside]
    assert found == {
        preface: [],
        one: [
            {
                "id": "1" * 12,
                "subject_id": 4,
                "sub": "the fire",
                "listed": True,
                "excerpt": "mill It burned",
                "section_id": None,
                "note_id": None,
                "blocks": 2,
            },
            {
                "id": "2" * 12,
                "subject_id": 7,
                "sub": "",
                "listed": False,
                "excerpt": "Avery",
                "section_id": A,
                "note_id": "f" * 12,
                "blocks": 1,
            },
        ],
        aside: [
            {
                "id": "t" * 12,
                "subject_id": 12,
                "sub": "",
                "listed": True,
                "excerpt": "Avery",
                "section_id": None,
                "note_id": None,
                "blocks": 1,
            }
        ],
    }


def every_tag(db: Session) -> list[tuple[int, str]]:
    """What the tags that can be seen say, each as often as there is one."""
    return sorted(
        (one.subject_id, one.sub)
        for piece in everything(db).values()
        if not hidden(piece)
        for one in tags(piece.text or EMPTY)
    )


def test_tags_go_through_every_change_of_the_outline(admin: Writer) -> None:
    def tagged(number: int) -> Json:
        """Two on the same words, and one in a note there."""
        first, second = (tag(f"{number + more:012d}", number + more, "sub") for more in (0, 20))
        inner = note_words(words_of("Avery", tag(f"{number + 40:012d}", number + 40)))
        return p(words_of("Avery", first, second), footnote(inner, note_id=f"{number:012d}"))

    def on(level: int, heading_id: str, number: int) -> Json:
        return titled(level, heading_id, *tagged(number)["content"], " mill")

    one = admin.chapter("One", on(1, A, 1), tagged(2), on(2, B, 3), tagged(4), on(1, C, 5), p("c"))
    two = admin.chapter("Two", tagged(6))
    kept, start = every_tag(admin.db), texts(admin.db)
    assert len(kept) == 18
    changes: list[Callable[[], Any]] = [
        lambda: admin.move(one, A, piece_id=two),
        lambda: admin.move(one, A, piece_id=one),
        lambda: admin.move(one, C, place="loose"),
        lambda: split(admin, one, C),
        lambda: reshape(admin, item(one, B), into="chapter"),
        lambda: reshape(admin, item(one, B), combine_with_previous=True),
        lambda: reshape(admin, item(two), combine_with_previous=True),
        lambda: admin.ask("PATCH", "/items", {"item": item(one, A), "title": "New"}),
        lambda: admin.ask("POST", "/trash", {"item": item(one, B)}),
    ]
    for change in changes:
        change()
        assert every_tag(admin.db) == kept
        check_all(admin.db)
        admin.undo()
        assert texts(admin.db) == start


def test_a_passage_across_sections_that_move(admin: Writer) -> None:
    fire = tag("1" * 12, 4, "the fire")
    line = p(words_of("It burned", fire))
    one = admin.chapter("One", line, h(1, A, "First"), line, h(1, B, "Second"), p("b"))
    two = admin.chapter("Two", p("x"))
    # Within its chapter it stays one.
    admin.move(one, A, piece_id=one)
    assert [found["blocks"] for found in tags_of(admin)[one]] == [2]
    # In another chapter it is a tag of its own, and again the same one when that is undone, also
    # after someone wrote there.
    admin.move(one, A, piece_id=two)
    assert [found["blocks"] for found in [*tags_of(admin)[one], *tags_of(admin)[two]]] == [1, 1]
    admin.write(two, *written(admin.db, two)["content"], p("more"))
    admin.undo()
    assert [found["blocks"] for found in tags_of(admin)[one]] == [2]
    assert tags_of(admin)[two] == []


def put_in_trash(admin: Writer, piece_id: int, heading_id: str) -> int:
    """The piece that the section is while it is in the trash."""
    before = everything(admin.db).keys()
    admin.ask("POST", "/trash", {"item": item(piece_id, heading_id)})
    (cut,) = everything(admin.db).keys() - before
    return cut


def test_tags_on_headings_go_to_the_trash_and_come_back(admin: Writer) -> None:
    heading = titled(1, A, words_of("Avery", tag(T, 1), tag(U, 2)), " mill")
    for rest in ([], [p()], [p("So Avery came")], [h(2, B, "Wheel")], [h(2, B, "")]):
        one = admin.chapter("One", p("x"), heading, *rest)
        kept, start = every_tag(admin.db), texts(admin.db)
        cut = put_in_trash(admin, one, A)
        assert every_tag(admin.db) == kept
        check_all(admin.db)
        admin.ask("POST", "/put-back", {"item": item(cut)})
        assert every_tag(admin.db) == kept
        check_all(admin.db)
        admin.undo(), admin.undo()
        assert texts(admin.db) == start


def test_a_passage_into_a_section_that_is_put_back_stays_one(admin: Writer) -> None:
    line = p(words_of("It burned", tag()))
    section = [h(1, A, "First"), line, h(2, B, "Topic"), line]
    one = admin.chapter("One", line, *section, h(1, C, "Second"), p("b"))
    start = written(admin.db, one)
    cut = put_in_trash(admin, one, A)
    admin.ask("POST", "/put-back", {"item": item(cut)})
    assert written(admin.db, one) == start
    assert [found["blocks"] for found in tags_of(admin)[one]] == [3]


@pytest.mark.parametrize("there", [A, B])
def test_a_section_that_is_put_back_beside_itself_shares_no_tag(admin: Writer, there: str) -> None:
    """An earlier version that was restored had brought it, or its topic, back meanwhile."""
    line = p(words_of("It burned", tag()))
    section = [h(1, A, "First"), line, h(2, B, "Topic"), line]
    one = admin.chapter("One", line, *section)
    cut = put_in_trash(admin, one, A)
    back = section if there == A else [h(1, C, "Other"), *section[2:]]
    admin.write(one, line, *back)
    admin.ask("POST", "/put-back", {"item": item(cut)})
    check_all(admin.db)
    assert [found["blocks"] for found in tags_of(admin)[one]] == [3 if there == A else 2, 2]


def test_two_mentions_of_joined_chapters_stay_two(admin: Writer) -> None:
    line = p(words_of("Avery", tag()), footnote(note_words(words_of("Mill", tag("2" * 12)))))
    one, two = admin.chapter("One", line), admin.chapter("Two", line)
    reshape(admin, item(two), combine_with_previous=True)
    check_all(admin.db)
    found = tags_of(admin)[one]
    assert [entry["excerpt"] for entry in found] == ["Avery", "Mill"] * 2
    assert len({entry["id"] for entry in found}) == 4


def test_the_tags_of_a_whole_book_are_read_fast(admin: Writer) -> None:
    now = datetime.now(UTC)
    line = "x" * 6 + " word" * 80
    for number in range(25):
        blocks = [p(line, words_of("Avery", tag(new_id(), n % 90 + 1)), line) for n in range(200)]
        admin.db.add(
            Piece(
                kind=PieceKind.CHAPTER,
                place=Place.BODY,
                position=number,
                title=str(number),
                text=doc(*blocks),
                words=1,
                updated_at=now,
            )
        )
    admin.db.commit()
    taken = []
    for _ in range(7):
        start = time.perf_counter()
        found = tags_of(admin)
        taken.append(time.perf_counter() - start)
    print(f"GET /tags, 25 x 32,000 words and 200 tags: best {min(taken) * 1000:.0f} ms")
    assert sum(len(entry) for entry in found.values()) == 5_000
    assert min(taken) < 0.5


def test_the_tree(admin: Writer) -> None:
    part = admin.add("Part one", kind="part")
    one = admin.chapter("One", *book_text(), part_id=part)
    two = admin.chapter("Two", p("x"))
    page = admin.add("Preface", kind="page", place="front")
    loose = admin.chapter("Loose", p("y y"), kind="page", place="loose")
    outline = admin.outline()
    assert order(outline) == [[part, [one]], two]
    assert order(outline, "front") == [page]
    assert outline["loose"][0]["number"] is None
    (entry, second) = outline["body"]
    first = entry["chapters"][0]
    assert (first["number"], second["number"]) == (1, 2)
    assert entry["words"] == first["words"] == 11
    assert outline["totals"] == {"words": 12, "chapters": 2, "come_back": 2}
    assert outline["loose"][0]["id"] == loose
    assert first["come_back"] == entry["come_back"] == 2
    a, c = first["sections"]
    assert a == {
        "id": A,
        "level": 1,
        "title": "First",
        "status": "drafting",
        "note": "plan",
        "words": 5,
        "come_back": 0,
        "photos": 0,
        "topics": [
            {
                "id": B,
                "level": 2,
                "title": "Topic",
                "status": "drafting",
                "note": "",
                "words": 2,
                "come_back": 0,
                "photos": 0,
                "topics": [],
            }
        ],
    }
    assert (c["come_back"], c["topics"][0]["come_back"]) == (2, 0)
    assert set(first) == {
        "id", "kind", "title", "number", "status", "note", "words", "come_back", "photos",
        "revision", "updated_at", "sections",
    }  # fmt: skip


def test_numbers_run_across_parts(admin: Writer) -> None:
    first, second = admin.add("P", kind="part"), admin.add("Q", kind="part")
    alone = admin.add("a")
    b, c = admin.add("b", part_id=second), admin.add("c", part_id=first)
    d = admin.add("d", part_id=first, before=c)
    outline = admin.move(alone, place="body", before=second)
    assert order(outline) == [[first, [d, c]], alone, [second, [b]]]
    numbers = [ch["number"] for e in outline["body"] for ch in e.get("chapters", [e])]
    assert numbers == [1, 2, 3, 4]


# --- adding


@pytest.mark.parametrize(
    ("kind", "place", "allowed"),
    [
        *[("chapter", place, place in ("body", "loose", "aside")) for place in PLACES[:-1]],
        *[("page", place, place != "body") for place in PLACES[:-1]],
        *[("part", place, place == "body") for place in PLACES[:-1]],
    ],
)
def test_where_a_piece_may_be_added(admin: Writer, kind: str, place: str, allowed: bool) -> None:
    body = {"kind": kind, "place": place, "title": "x"}
    if not allowed:
        admin.refused("not_possible", "POST", "/pieces", body)
        return
    outline = admin.ask("POST", "/pieces", body)
    assert [e["kind"] for e in outline[place]] == [kind]
    assert outline["can_undo"]["code"] == "add"
    assert all(admin.undo()[place] == [] for place in [place])
    assert everything(admin.db) == {}


def test_titles(admin: Writer) -> None:
    piece = {"kind": "chapter", "place": "body"}
    for title in ("", "  ", "x" * 301, "a\tb", "a\x85b"):
        admin.refused("bad_title", "POST", "/pieces", piece | {"title": title})
    one = admin.add("  " + "x" * 300)
    assert everything(admin.db)[one].title == "x" * 300
    assert everything(admin.db)[one].text == EMPTY
    admin.refused("bad_title", "PATCH", "/items", {"item": item(one), "title": " "})
    admin.refused("bad_title", "POST", "/sections", {"piece_id": one, "title": "\n", "level": 1})


def test_adding_a_section_and_a_topic(admin: Writer, two: tuple[int, int]) -> None:
    one, _ = two
    before = written(admin.db, one)
    outline = admin.ask(
        "POST", "/sections", {"piece_id": one, "title": "New", "level": 1, "before": C}
    )
    assert [s["title"] for s in outline["body"][0]["sections"]] == ["First", "New", "Second"]
    made = outline["body"][0]["sections"][1]
    assert (made["status"], made["words"]) == ("not_started", 1)
    outline = admin.ask(
        "POST", "/sections", {"piece_id": one, "title": "T", "level": 2, "before": C}
    )
    assert [t["title"] for t in outline["body"][0]["sections"][1]["topics"]] == ["T"]
    admin.undo()
    admin.undo()
    assert written(admin.db, one) == before


def test_a_section_where_it_would_take_topics_and_a_topic_with_no_section(admin: Writer) -> None:
    one = admin.chapter("One", p("x"))
    topic = {"piece_id": one, "title": "T", "level": 2}
    admin.refused("not_possible", "POST", "/sections", topic)
    admin.write(one, h(1, A), h(2, B))
    admin.refused("not_possible", "POST", "/sections", topic | {"before": A})
    admin.refused("not_possible", "POST", "/sections", topic | {"level": 1, "before": B})
    admin.refused("not_found", "POST", "/sections", topic | {"before": C})
    admin.ask("POST", "/sections", topic | {"before": B})


# --- names, status, notes


def test_renaming_and_marking_a_piece(admin: Writer) -> None:
    one = admin.add("One")
    for change, code in [
        ({"title": "Uno"}, "rename"),
        ({"status": "ready"}, "status"),
        ({"note": "line\nline"}, "note"),
    ]:
        before = admin.outline()
        outline = admin.ask("PATCH", "/items", {"item": item(one), **change})
        assert outline["can_undo"]["code"] == code
        for name, value in change.items():
            assert outline["body"][0][name] == value
        assert timeless(admin.undo()) == timeless(before)
    # Nothing changed, so there is no step for it.
    same = admin.ask("PATCH", "/items", {"item": item(one), "title": "One"})
    assert same["can_undo"]["code"] == "add"
    for bad in (
        {"status": "x"},
        {"note": "x" * 5001},
        {"note": "\0"},
        {"note": "\ud800"},
        {"x": 1},
    ):
        body = json.dumps({"item": item(one), **bad})
        answer = admin.http.patch("/api/outline/items", content=body)
        assert (answer.status_code, answer.json()) == (422, {"error": "invalid_request"})


def test_renaming_a_heading_keeps_its_marks_and_undo_its_looks(admin: Writer) -> None:
    fancy = h(1, A, "")
    fancy["content"] = [
        words_of("One", {"type": "bold"}, private("comeBack", "3" * 12, "why")),
        stop("4" * 12, "here"),
    ]
    one = admin.chapter("One", fancy, p("a"))
    before = written(admin.db, one)
    change = {"item": item(one, A), "title": "Uno", "status": "done", "note": "n"}
    section = admin.ask("PATCH", "/items", change)["body"][0]["sections"][0]
    assert (section["title"], section["status"], section["note"]) == ("Uno", "done", "n")
    assert section["come_back"] == 2
    admin.write(one, *written(admin.db, one)["content"], p("more"))
    admin.undo()
    assert written(admin.db, one) == doc(*before["content"], p("more"))


def every_note(db: Session) -> list[str]:
    """The notes that can be seen, each as it is stored."""
    return sorted(
        json.dumps(note, sort_keys=True)
        for piece in everything(db).values()
        if not hidden(piece)
        for note in notes((piece.text or EMPTY)["content"])
    )


def test_notes_go_through_every_change_of_the_outline_as_they_are(admin: Writer) -> None:
    page = {"type": "time", "value": " 1:02 "}
    long = source(2**53 - 1, locator=page, prefix="see ", suffix=", twice")
    bold = {"type": "bold"}

    def noted(number: int) -> list[Any]:
        note = footnote(long, note_words(words_of("so", bold)), note_id=f"{number:012d}")
        return [note | {"marks": [bold]}, needs(f"{number + 50:012d}", "Ask")]

    first, topic, second = h(1, A, "First"), h(2, B, "Topic"), h(1, C, "Second")
    for number, heading in enumerate((first, topic, second)):
        heading["content"] += noted(number)
    one = admin.chapter("One", first, p("a", *noted(3)), topic, p("b"), second, p("c", *noted(4)))
    two = admin.chapter("Two", p("x", *noted(5)))
    kept, start = every_note(admin.db), texts(admin.db)
    assert len(kept) == 12
    changes: list[Callable[[], Any]] = [
        lambda: admin.move(one, A, piece_id=two),
        lambda: admin.move(one, C, place="loose"),
        lambda: split(admin, one, C),
        lambda: reshape(admin, item(one, B), into="chapter"),
        lambda: reshape(admin, item(one, B), combine_with_previous=True),
        lambda: reshape(admin, item(two), combine_with_previous=True),
        lambda: admin.ask("PATCH", "/items", {"item": item(one, A), "title": "New"}),
        lambda: admin.ask("POST", "/trash", {"item": item(one, B)}),
    ]
    for change in changes:
        change()
        assert every_note(admin.db) == kept
        check_all(admin.db)
        admin.undo()
        assert texts(admin.db) == start
    for change in (changes[2], changes[5], changes[6]):  # and one after another
        change()
        assert every_note(admin.db) == kept
    for _ in range(3):
        admin.undo()
    assert texts(admin.db) == start


def test_the_notes_of_a_heading_stay_before_those_that_follow(admin: Writer) -> None:
    def noted(level: int, heading_id: str, title: str, number: int) -> Json:
        made = h(level, heading_id, title)
        made["content"].append(footnote(title, note_id=str(number) * 12))
        return made

    def order_of(*piece_ids: int) -> list[str]:
        now = everything(admin.db)
        return [n["id"][0] for key in piece_ids for n in footnotes(now[key].text or EMPTY)]

    church = [h(1, C, "Church"), p("The church.")]
    one = admin.chapter("One", p("a"), noted(1, A, "Mill", 1), *church)
    split(admin, one, A)
    (made,) = everything(admin.db).keys() - {one}
    assert written(admin.db, made) == doc(p(footnote("Mill", note_id="1" * 12)), *church)

    line = p("b", footnote("x", note_id="3" * 12))
    two = admin.chapter("Two", p("a"), noted(1, A, "Mill", 1), noted(2, B, "Wheel", 2), line)
    before = everything(admin.db).keys()
    admin.ask("POST", "/trash", {"item": item(two, A)})
    (cut,) = everything(admin.db).keys() - before
    assert order_of(cut) == ["1", "2", "3"]
    admin.ask("POST", "/put-back", {"item": item(cut)})
    assert order_of(two) == ["1", "2", "3"]
    reshape(admin, item(two, A), into="loose")
    (loose,) = [e["id"] for e in admin.outline()["loose"]]
    assert order_of(two, loose) == ["1", "2", "3"]


def test_joined_chapters_have_no_two_notes_with_one_id(admin: Writer) -> None:
    admin.chapter("One", p("a", footnote("x"), needs()))
    two = admin.chapter("Two", p("b", footnote("y"), needs()))
    reshape(admin, item(two), combine_with_previous=True)
    check_all(admin.db)
    (joined,) = [piece for piece in everything(admin.db).values() if not hidden(piece)]
    assert joined.text is not None
    said = [note["parts"] for note in footnotes(joined.text)]
    assert said == [[note_words("x")], [note_words("y")]]


def test_undo_of_a_rename_does_not_drop_a_newer_name(admin: Writer, two: tuple[int, int]) -> None:
    one, _ = two
    admin.ask("PATCH", "/items", {"item": item(one, A), "title": "Other"})
    newer = book_text()
    newer[1] = h(1, A, "Newest", note="plan")
    admin.write(one, *newer)
    admin.undo_refused("changed_since")
    assert written(admin.db, one) == doc(*newer)
    assert admin.outline()["can_undo"]["code"] == "rename"


def test_undo_names_its_step_and_never_takes_another(admin: Writer) -> None:
    one = admin.add("One")
    first = admin.outline()["can_undo"]
    assert first == {"id": admin.newest_step(), "code": "add"}
    second = admin.ask("PATCH", "/items", {"item": item(one), "title": "Uno"})["can_undo"]
    assert second["id"] > first["id"]
    # An old screen asks for a step that is not the newest any more.
    admin.refused("changed_since", "POST", "/undo", {"step_id": first["id"]})
    assert admin.outline()["body"][0]["title"] == "Uno"
    admin.undo()
    # The same request again, because its answer was lost.
    admin.refused("changed_since", "POST", "/undo", {"step_id": second["id"]})
    assert [entry["title"] for entry in admin.outline()["body"]] == ["One"]
    for bad in (None, {}, {"step_id": None}, {"step_id": "1"}):
        admin.refused("invalid_request", "POST", "/undo", bad)


def test_a_status_or_note_in_a_text_keeps_no_version(admin: Writer, two: tuple[int, int]) -> None:
    one, _ = two
    before = written(admin.db, one)
    found = select(func.count()).select_from(PieceVersion)
    for change in ({"status": "ready"}, {"note": "other"}, {"status": "done", "note": ""}):
        piece = everything(admin.db)[one]
        piece.editor_hash, piece.editor_saved = b"h" * 32, True
        admin.db.commit()
        revision = piece.revision
        admin.ask("PATCH", "/items", {"item": item(one, A), **change})
        piece = everything(admin.db)[one]
        assert (piece.revision, piece.editor_hash) == (revision + 1, None)
        assert not piece.editor_saved
        assert admin.db.scalar(found) == 0
        admin.undo()
        assert written(admin.db, one) == before
        assert everything(admin.db)[one].revision == revision + 2
        assert admin.db.scalar(found) == 0
    # A new name changes words, also together with a status.
    admin.ask("PATCH", "/items", {"item": item(one, A), "title": "Uno", "status": "done"})
    admin.db.rollback()
    assert admin.db.scalars(select(PieceVersion.text)).all() == [before]
    admin.undo()
    assert written(admin.db, one) == before


# --- moving


def test_moving_a_piece(admin: Writer) -> None:
    a, b, c = (admin.add(name) for name in "abc")
    assert order(admin.move(c, place="body", before=a)) == [c, a, b]
    assert order(admin.move(c, place="body")) == [a, b, c]
    assert order(admin.move(c, before=b)) == [a, c, b]
    outline = admin.move(a, place="front")
    assert (order(outline), outline["front"][0]["kind"]) == ([c, b], "page")
    outline = admin.move(a, place="body", before=c)
    assert (order(outline), outline["body"][0]["kind"]) == ([a, c, b], "chapter")
    admin.undo()
    outline = admin.undo()
    assert outline["body"][0]["kind"] == "chapter"
    admin.undo(), admin.undo()
    assert order(admin.undo()) == [a, b, c]
    for place in ("loose", "aside"):
        assert admin.move(a, place=place)[place][0]["kind"] == "chapter"


def test_moves_that_are_not_possible(admin: Writer, two: tuple[int, int]) -> None:
    one, other = two
    part = admin.add("P", kind="part")
    inside = admin.add("in", part_id=part)
    gone = admin.add("gone")
    admin.ask("POST", "/trash", {"item": item(gone)})
    steps = len(live_steps(admin.db))
    for code, what, to in [
        ("not_possible", item(part), {"place": "loose"}),
        ("not_possible", item(part), {"part_id": part}),
        ("not_possible", item(part), {"piece_id": one}),
        ("not_possible", item(one), {"part_id": other}),
        ("not_possible", item(one), {"place": "loose", "part_id": part}),
        ("not_possible", item(one), {"place": "body", "before": inside}),
        ("not_possible", item(one), {"piece_id": one}),
        ("not_possible", item(one), {"piece_id": part}),
        ("not_possible", item(one), {"piece_id": gone}),
        ("not_possible", item(gone), {"place": "body"}),
        ("not_possible", item(one), {}),
        ("not_found", item(999), {"place": "body"}),
        ("not_found", item(one), {"place": "body", "before": 999}),
        ("not_found", item(one), {"part_id": 999}),
        ("not_found", item(one, F), {"piece_id": other}),
        ("not_found", item(one, A), {"piece_id": other, "before": F}),
        ("not_possible", item(one, A), {"before": B}),
        ("not_possible", item(one, A), {"before": D}),
        ("not_possible", item(one, B), {"before": A}),
        ("not_possible", item(one, B), {"piece_id": gone}),
        ("not_possible", item(part, B), {"piece_id": one}),
        ("invalid_request", item(one), {"place": "trash"}),
        ("invalid_request", item(one), {"place": "body", "piece_id": other}),
        ("invalid_request", item(one, "x"), {"piece_id": other}),
    ]:
        admin.refused(code, "POST", "/move", {"item": what, "to": to})
    assert len(live_steps(admin.db)) == steps
    assert written(admin.db, one) == doc(*book_text())


def live_steps(db: Session) -> list[OutlineStep]:
    db.rollback()
    return list(db.scalars(select(OutlineStep).where(OutlineStep.undone_at.is_(None))))


def test_moving_a_section_within_and_between(admin: Writer, two: tuple[int, int]) -> None:
    one, other = two
    parts = book_text()
    admin.move(one, C, before=A)
    assert written(admin.db, one) == doc(parts[0], *parts[5:], *parts[1:5])
    admin.move(one, A, piece_id=other, before=E)
    assert written(admin.db, one) == doc(parts[0], *parts[5:])
    assert written(admin.db, other) == doc(p("x"), *parts[1:5], h(1, E, "Third"), p("e"))
    admin.move(other, B, piece_id=one, before=D)
    assert written(admin.db, one) == doc(parts[0], *parts[5:7], *parts[3:5], *parts[7:])
    for _ in range(3):
        admin.undo()
    assert written(admin.db, one) == doc(*parts)
    assert written(admin.db, other) == doc(p("x"), h(1, E, "Third"), p("e"))


def test_a_topic_needs_a_section(admin: Writer) -> None:
    one = admin.chapter("One", *book_text())
    plain = admin.chapter("Plain", p("x"))
    admin.refused(
        "not_possible", "POST", "/move", {"item": item(one, B), "to": {"piece_id": plain}}
    )


def test_undo_of_a_move_after_the_chapters_were_written_in(
    admin: Writer, two: tuple[int, int]
) -> None:
    one, other = two
    parts = book_text()
    admin.move(one, A, piece_id=other)
    admin.write(one, p("intro, longer"), *parts[5:])
    admin.write(other, p("x"), h(1, E, "Third"), p("e"), *parts[1:5], p("more"))
    admin.undo()
    assert written(admin.db, one) == doc(p("intro, longer"), *parts[1:5], p("more"), *parts[5:])
    assert written(admin.db, other) == doc(p("x"), h(1, E, "Third"), p("e"))


def test_undo_of_a_move_when_the_heading_is_gone(admin: Writer, two: tuple[int, int]) -> None:
    one, other = two
    admin.move(one, A, piece_id=other)
    admin.write(other, p("x"))
    admin.undo_refused("changed_since")
    assert written(admin.db, other) == doc(p("x"))


def test_undo_of_a_piece_move_after_writing(admin: Writer, two: tuple[int, int]) -> None:
    one, other = two
    admin.move(other, place="body", before=one)
    admin.write(other, p("new"))
    assert order(admin.undo()) == [one, other]
    assert written(admin.db, other) == doc(p("new"))


def test_a_section_that_becomes_a_piece_and_a_piece_that_becomes_a_section(
    admin: Writer, two: tuple[int, int]
) -> None:
    one, other = two
    before = admin.outline()
    kept = texts(admin.db)
    outline = admin.move(one, A, place="aside")
    (made,) = outline["aside"]
    assert (made["title"], made["status"], made["note"], made["kind"]) == (
        "First", "drafting", "plan", "page",
    )  # fmt: skip
    assert [s["title"] for s in made["sections"]] == ["Topic"]
    assert written(admin.db, made["id"]) == doc(p("a a"), h(1, B, "Topic"), p("b"))
    outline = admin.move(made["id"], piece_id=other, before=E)
    assert outline["aside"] == []
    section = outline["body"][1]["sections"][0]
    assert (section["title"], section["note"], section["words"]) == ("First", "plan", 5)
    assert [t["title"] for t in section["topics"]] == ["Topic"]
    admin.undo()
    assert timeless(admin.undo()) == timeless(before)
    assert texts(admin.db) == kept


# --- reshaping


def reshape(admin: Writer, what: Json, **how: Any) -> Json:
    return admin.ask("POST", "/reshape", {"item": what, **how})


def test_reshape_headings(admin: Writer, two: tuple[int, int]) -> None:
    one, _ = two
    outline = reshape(admin, item(one, B), into="section")
    assert [s["title"] for s in outline["body"][0]["sections"]] == ["First", "Topic", "Second"]
    outline = reshape(admin, item(one, C), into="topic")
    assert [t["title"] for t in outline["body"][0]["sections"][1]["topics"]] == [
        "Second", "Last topic",
    ]  # fmt: skip
    admin.refused("not_possible", "POST", "/reshape", {"item": item(one, A), "into": "topic"})
    admin.undo(), admin.undo()
    assert written(admin.db, one) == doc(*book_text())


def test_a_topic_into_a_chapter_and_a_section_into_a_loose_piece(
    admin: Writer, two: tuple[int, int]
) -> None:
    one, other = two
    before = admin.outline()
    outline = reshape(admin, item(one, B), into="chapter")
    assert [e["title"] for e in outline["body"]] == ["One", "Topic", "Two"]
    assert outline["body"][1]["kind"] == "chapter"
    outline = reshape(admin, item(one, C), into="loose")
    assert outline["loose"][0]["title"] == "Second"
    loose = outline["loose"][0]["id"]
    outline = reshape(admin, item(loose), into="chapter")
    assert outline["body"][3]["id"] == loose
    assert reshape(admin, item(other), into="loose")["loose"][0]["id"] == other
    for _ in range(4):
        outline = admin.undo()
    assert timeless(outline) == timeless(before)


def test_reshape_wants_one_thing(admin: Writer, two: tuple[int, int]) -> None:
    one, _ = two
    for how in ({}, {"into": "loose", "split_before": A}, {"combine_with_previous": False}):
        admin.refused("invalid_request", "POST", "/reshape", {"item": item(one), **how})
    admin.refused("not_possible", "POST", "/reshape", {"item": item(one), "into": "topic"})
    admin.refused("not_possible", "POST", "/reshape", {"item": item(one, A), "split_before": C})


def test_combining_chapters(admin: Writer) -> None:
    part = admin.add("P", kind="part")
    one = admin.chapter("One", *book_text(), part_id=part)
    other = admin.chapter("Two", p("x"), h(1, E, "Third"), h(2, F, "Deep"), p("e"))
    admin.ask("PATCH", "/items", {"item": item(other), "note": "why", "status": "ready"})
    before = admin.outline()
    words = before["totals"]["words"]
    outline = reshape(admin, item(other), combine_with_previous=True)
    assert order(outline) == [[part, [one]]]
    assert outline["totals"]["words"] == words + 1  # its title is in the text now
    last = outline["body"][0]["chapters"][0]["sections"][-1]
    assert (last["title"], last["note"], last["status"]) == ("Two", "why", "ready")
    assert [t["title"] for t in last["topics"]] == ["Third", "Deep"]
    assert outline["trash"] == []
    assert timeless(admin.undo()) == timeless(before)
    reshape(admin, item(other), combine_with_previous=True)
    admin.write(one, p("new"))
    admin.undo_refused("changed_since")
    assert admin.outline()["can_undo"]["code"] == "combine"
    assert written(admin.db, one) == doc(p("new"))
    admin.refused(
        "not_possible", "POST", "/reshape", {"item": item(one), "combine_with_previous": True}
    )


def test_combining_sections_and_topics(admin: Writer, two: tuple[int, int]) -> None:
    one, _ = two
    parts = book_text()
    outline = reshape(admin, item(one, C), combine_with_previous=True)
    assert [t["title"] for t in outline["body"][0]["sections"][0]["topics"]] == [
        "Topic", "Second", "Last topic",
    ]  # fmt: skip
    outline = reshape(admin, item(one, B), combine_with_previous=True)
    assert outline["body"][0]["words"] == count_words(doc(*parts))
    assert written(admin.db, one)["content"][3] == p("Topic")
    admin.refused(
        "not_possible", "POST", "/reshape", {"item": item(one, A), "combine_with_previous": True}
    )
    admin.undo(), admin.undo()
    assert written(admin.db, one) == doc(*parts)


def test_splitting_a_chapter(admin: Writer, two: tuple[int, int]) -> None:
    one, other = two
    parts = book_text()
    before = admin.outline()
    outline = reshape(admin, item(one), split_before=B)
    made = outline["body"][1]
    assert order(outline) == [one, made["id"], other]
    assert (made["title"], made["kind"]) == ("Topic", "chapter")
    assert written(admin.db, one) == doc(*parts[:3])
    assert written(admin.db, made["id"]) == doc(*parts[4:])
    assert timeless(admin.undo()) == timeless(before)


# --- the trash


def test_trash_and_put_back_a_piece(admin: Writer) -> None:
    part = admin.add("P", kind="part")
    a, b, c = (admin.add(name, part_id=part) for name in "abc")
    outline = admin.ask("POST", "/trash", {"item": item(b)})
    assert order(outline) == [[part, [a, c]]]
    (entry,) = outline["trash"]
    assert entry["came_from"] == {"piece_id": None, "place": "body", "part_id": part, "title": "P"}
    trashed, removed = (datetime.fromisoformat(entry[k]) for k in ("trashed_at", "removed_at"))
    assert removed - trashed == timedelta(days=30)
    admin.refused("not_possible", "POST", "/trash", {"item": item(b)})
    outline = admin.ask("POST", "/put-back", {"item": item(b)})
    assert (order(outline), outline["put_back_in"]) == ([[part, [a, b, c]]], None)
    admin.refused("not_possible", "POST", "/put-back", {"item": item(b)})
    admin.ask("POST", "/trash", {"item": item(b)})
    admin.ask("POST", "/trash", {"item": item(part)})
    outline = admin.ask("POST", "/put-back", {"item": item(b)})
    assert outline["put_back_in"] == "loose"
    assert (order(outline), order(outline, "loose")) == ([a, c], [b])


def test_deleting_a_part_leaves_its_chapters(admin: Writer) -> None:
    first = admin.add("first")
    part = admin.add("P", kind="part")
    last = admin.add("last")
    a, b = admin.add("a", part_id=part), admin.add("b", part_id=part)
    before = admin.outline()
    outline = admin.ask("POST", "/trash", {"item": item(part)})
    assert order(outline) == [first, a, b, last]
    assert order(admin.ask("POST", "/put-back", {"item": item(part)})) == [
        first, a, b, [part, []], last,
    ]  # fmt: skip
    admin.undo()
    assert timeless(admin.undo()) == timeless(before)


def test_trash_and_put_back_a_section(admin: Writer, two: tuple[int, int]) -> None:
    one, _other = two
    for heading, title in ((A, "First"), (B, "Topic"), (D, "Last topic")):
        outline = admin.ask("POST", "/trash", {"item": item(one, heading)})
        (entry,) = outline["trash"]
        assert entry["title"] == title
        assert entry["came_from"] == {
            "piece_id": one, "place": None, "part_id": None, "title": "One",
        }  # fmt: skip
        outline = admin.ask("POST", "/put-back", {"item": item(entry["id"])})
        assert (outline["trash"], outline["put_back_in"]) == ([], None)
        assert written(admin.db, one) == doc(*book_text())
    entry = admin.ask("POST", "/trash", {"item": item(one, A)})["trash"][0]
    admin.ask("POST", "/trash", {"item": item(one)})
    outline = admin.ask("POST", "/put-back", {"item": item(entry["id"])})
    assert outline["put_back_in"] == "loose"
    assert (outline["loose"][0]["title"], outline["loose"][0]["kind"]) == ("First", "page")


def test_deleting_for_good(admin: Writer, helper: Writer, two: tuple[int, int]) -> None:
    one, other = two
    admin.refused("not_possible", "DELETE", f"/trash/{one}")
    admin.refused("not_found", "DELETE", "/trash/999")
    admin.ask("POST", "/trash", {"item": item(one)})
    helper.refused("not_allowed", "DELETE", f"/trash/{one}")
    outline = admin.ask("DELETE", f"/trash/{one}")
    assert outline["trash"] == []
    assert outline["can_undo"]["code"] == "add"  # the steps that needed it went with it
    assert everything(admin.db).keys() == {other}
    entry = admin.db.scalars(select(AuditEntry).order_by(AuditEntry.id.desc())).first()
    assert entry is not None
    assert (entry.action, entry.user_id) == ("piece_deleted", admin.id)
    assert entry.detail == {"piece_id": str(one), "title_length": "3"}
    admin.undo()
    admin.undo_refused("changed_since")


@pytest.mark.parametrize("by", ["read", "change"])
def test_the_trash_empties_after_30_days(admin: Writer, by: str) -> None:
    old, new, stays = (admin.add(name) for name in ("old", "new", "stays"))
    for piece in (old, new):
        admin.ask("POST", "/trash", {"item": item(piece)})
    everything(admin.db)[old].trashed_at = datetime.now(UTC) - timedelta(days=30, seconds=1)
    admin.db.commit()
    everything(admin.db)[new].trashed_at = datetime.now(UTC) - timedelta(days=29)
    admin.db.commit()
    outline = admin.outline() if by == "read" else admin.move(stays, place="loose")
    assert order(outline, "trash") == [new]
    assert everything(admin.db).keys() == {new, stays}
    admin.outline()
    entries = list(admin.db.scalars(select(AuditEntry).where(AuditEntry.action == "piece_expired")))
    assert [(e.user_id, e.detail) for e in entries] == [
        (None, {"piece_id": str(old), "title_length": "3"})
    ]


def test_undoing_a_put_back_gives_it_30_new_days(admin: Writer) -> None:
    one = admin.add("one")
    admin.ask("POST", "/trash", {"item": item(one)})
    everything(admin.db)[one].trashed_at = datetime.now(UTC) - timedelta(days=29, hours=23)
    admin.db.commit()
    admin.ask("POST", "/put-back", {"item": item(one)})
    (entry,) = admin.undo()["trash"]
    age = datetime.now(UTC) - datetime.fromisoformat(entry["trashed_at"])
    assert age < timedelta(minutes=1)


# --- undo


def test_undo_of_an_add_never_deletes_what_was_written(admin: Writer) -> None:
    piece = admin.chapter("One", p("words"))
    outline = admin.undo()
    assert order(outline, "trash") == [piece]
    assert outline["can_undo"] is None
    assert written(admin.db, piece) == doc(p("words"))
    assert order(admin.ask("POST", "/put-back", {"item": item(piece)})) == [piece]


def test_undo_of_an_add_keeps_a_piece_that_was_emptied_again(admin: Writer) -> None:
    piece = admin.add("One")
    admin.db.add(
        PieceVersion(
            piece_id=piece,
            revision=1,
            title="One",
            text=doc(p("words")),
            words=1,
            created_at=datetime.now(UTC),
            created_by=None,
            reason=VersionReason.WRITING,
        )
    )
    admin.db.commit()
    assert order(admin.undo(), "trash") == [piece]


def test_undo_of_an_added_section_that_was_written_in(admin: Writer) -> None:
    one = admin.chapter("One", p("x"), h(1, A), p("a"))
    outline = admin.ask("POST", "/sections", {"piece_id": one, "title": "New", "level": 1})
    made = outline["body"][0]["sections"][1]["id"]
    now = written(admin.db, one)["content"]
    admin.write(one, p("changed"), *now[1:])
    admin.undo()
    assert written(admin.db, one) == doc(p("changed"), h(1, A), p("a"))
    admin.ask("POST", "/sections", {"piece_id": one, "title": "New", "level": 1})
    now = written(admin.db, one)["content"]
    assert now[-2]["attrs"]["id"] != made
    admin.write(one, *now[:-1], p("new words"))
    outline = admin.undo()
    assert written(admin.db, one) == doc(p("changed"), h(1, A), p("a"))
    (entry,) = outline["trash"]
    assert written(admin.db, entry["id"]) == doc(p("new words"))
    assert entry["came_from"]["piece_id"] == one


def test_undo_of_a_cut_when_the_new_piece_was_written_in(
    admin: Writer, two: tuple[int, int]
) -> None:
    one, _ = two
    made = admin.move(one, A, place="loose")["loose"][0]["id"]
    admin.write(made, p("a a and more"))
    admin.undo_refused("changed_since")
    assert written(admin.db, made) == doc(p("a a and more"))


def test_only_the_newest_steps_are_kept(admin: Writer) -> None:
    one = admin.add("0")
    for number in range(KEEP_STEPS + 3):
        admin.ask("PATCH", "/items", {"item": item(one), "title": str(number + 1)})
    assert len(live_steps(admin.db)) == KEEP_STEPS == 100
    outline = admin.undo()
    assert outline["body"][0]["title"] == str(KEEP_STEPS + 2)


def test_undo_reaches_past_a_piece_that_was_deleted_for_good(admin: Writer) -> None:
    b, c, x, y, z = (admin.add(name) for name in "bcxyz")
    admin.move(y, place="body", before=x)
    for piece in (b, c):
        admin.ask("POST", "/trash", {"item": item(piece)})
        admin.ask("DELETE", f"/trash/{piece}")
    assert order(admin.outline()) == [y, x, z]
    assert order(admin.undo()) == [x, y, z]
    check_all(admin.db)


def test_deleting_for_good_takes_what_went_into_it(admin: Writer, two: tuple[int, int]) -> None:
    one, other = two
    reshape(admin, item(other), combine_with_previous=True)
    admin.ask("POST", "/trash", {"item": item(one)})
    outline = admin.ask("DELETE", f"/trash/{one}")
    assert everything(admin.db) == {}
    assert outline["can_undo"] is None


def expire(admin: Writer, *piece_ids: int) -> None:
    """As if they had been in the trash for over 30 days."""
    pieces = everything(admin.db)
    for piece_id in piece_ids:
        pieces[piece_id].trashed_at = datetime.now(UTC) - timedelta(days=31)
    admin.db.commit()


def gone_for_good(admin: Writer, piece_id: int, how: str) -> Json:
    if how == "delete":
        return admin.ask("DELETE", f"/trash/{piece_id}")
    expire(admin, piece_id)
    return admin.outline()


def undo_all(admin: Writer) -> Json:
    """Undoes until there is nothing left to undo. None may be refused."""
    outline = admin.outline()
    while outline["can_undo"]:
        outline = admin.undo()
        check_all(admin.db)
    return outline


def place_of(db: Session, words: str) -> list[int]:
    """Which pieces that can be seen have these words."""
    return [
        key
        for key, piece in everything(db).items()
        if not hidden(piece) and words in json.dumps([piece.title, piece.text])
    ]


@pytest.mark.parametrize("how", ["delete", "expire"])
def test_no_undo_into_a_piece_in_the_trash_after_a_part_is_gone(admin: Writer, how: str) -> None:
    kept = admin.add("kept")
    admin.ask("PATCH", "/items", {"item": item(kept), "title": "still"})
    part = admin.add("P", kind="part")
    one = admin.chapter("One", *book_text(), part_id=part)
    other = admin.chapter("Two", p("x"))
    admin.move(one, A, piece_id=other)
    admin.ask("POST", "/trash", {"item": item(one)})
    admin.ask("POST", "/trash", {"item": item(part)})
    gone_for_good(admin, part, how)
    undo_all(admin)
    assert place_of(admin.db, "a a") == [other]
    # What had nothing to do with the part could still be undone.
    assert everything(admin.db).keys() == {one, other}


@pytest.mark.parametrize("how", ["delete", "expire"])
@pytest.mark.parametrize("first", ["move", "trash"])
def test_no_undo_into_a_part_in_the_trash(admin: Writer, first: str, how: str) -> None:
    part = admin.add("P", kind="part")
    c, c2 = admin.chapter("C", p("c"), part_id=part), admin.add("C2", part_id=part)
    if first == "move":
        admin.move(c, place="body")
    else:
        admin.ask("POST", "/trash", {"item": item(c)})
    admin.ask("POST", "/trash", {"item": item(part)})
    admin.ask("POST", "/trash", {"item": item(c2)})
    gone_for_good(admin, c2, how)
    outline = undo_all(admin)
    assert c in [entry["id"] for entry in outline["body"] + outline["trash"]]


@pytest.mark.parametrize("how", ["delete", "expire"])
def test_no_undo_that_doubles_a_section(admin: Writer, how: str) -> None:
    part = admin.add("P", kind="part")
    one, other = admin.chapter("One", *book_text()), admin.chapter("Two", p("x"))
    made = admin.move(one, A, part_id=part)["body"][0]["chapters"][0]["id"]
    admin.move(made, piece_id=other)
    admin.ask("POST", "/trash", {"item": item(part)})
    gone_for_good(admin, part, how)
    undo_all(admin)
    assert place_of(admin.db, "a a") == [other]


@pytest.mark.parametrize("how", ["delete", "expire"])
def test_no_undo_of_an_add_that_went_into_another(admin: Writer, how: str) -> None:
    part = admin.add("P", kind="part")
    before = admin.add("before", part_id=part)
    made = admin.chapter("M", p("written"), part_id=part)
    reshape(admin, item(made), combine_with_previous=True)
    admin.ask("POST", "/trash", {"item": item(part)})
    gone_for_good(admin, part, how)
    undo_all(admin)
    assert place_of(admin.db, "written") == [before]


def test_undo_checks_where_things_are_before_it_changes_any(admin: Writer) -> None:
    """Even if a step were left that no longer fits, nothing would be done."""
    one, other = admin.chapter("One", *book_text()), admin.chapter("Two", p("x"))
    admin.move(one, A, piece_id=other)
    piece = everything(admin.db)[one]
    piece.place, piece.trashed_at = Place.TRASH, datetime.now(UTC)
    admin.db.commit()
    kept = texts(admin.db)
    admin.undo_refused("changed_since")
    assert texts(admin.db) == kept


def test_steps_that_share_nothing_with_a_deleted_piece_stay(admin: Writer) -> None:
    part = admin.add("P", kind="part")
    one, other = admin.add("one", part_id=part), admin.add("other", part_id=part)
    admin.ask("PATCH", "/items", {"item": item(one), "title": "Uno"})
    admin.ask("POST", "/trash", {"item": item(other)})
    outline = admin.ask("DELETE", f"/trash/{other}")
    assert outline["can_undo"]["code"] == "rename"
    assert admin.undo()["body"][0]["chapters"][0]["title"] == "one"


def test_what_went_into_a_piece_follows_its_section(admin: Writer) -> None:
    one, two, three = (admin.chapter(name, p(name), h(1, new_id(), name)) for name in "abc")
    outline = reshape(admin, item(two), combine_with_previous=True)
    section = outline["body"][0]["sections"][-1]["id"]

    def joined() -> Any:
        return (everything(admin.db)[two].came_from or {}).get("joined")

    assert joined() == one
    admin.move(one, section, piece_id=three)
    assert joined() == three
    admin.write(three, *written(admin.db, three)["content"], p("more"))
    admin.undo()  # by ids, as it was written in
    assert joined() == one
    # By way of a piece of its own, which then goes into another.
    made = admin.move(one, section, place="loose")["loose"][0]["id"]
    assert joined() == made
    admin.move(made, piece_id=three)
    admin.ask("POST", "/trash", {"item": item(one)})
    admin.ask("DELETE", f"/trash/{one}")
    assert {two, made, three} == everything(admin.db).keys()
    admin.ask("POST", "/trash", {"item": item(three)})
    admin.ask("DELETE", f"/trash/{three}")
    assert everything(admin.db) == {}


# --- texts that are open, and versions


def test_a_changed_text_keeps_a_version_and_ends_the_editing(
    admin: Writer, two: tuple[int, int]
) -> None:
    one, other = two
    db = admin.db
    for piece in everything(db).values():
        piece.editor_hash, piece.editor_id = b"h" * 32, admin.id
        piece.editor_device, piece.editor_seen_at = "laptop", datetime.now(UTC)
    db.commit()
    revisions = {key: piece.revision for key, piece in everything(db).items()}
    admin.move(one, A, piece_id=other)
    pieces = everything(db)
    for key in (one, other):
        piece = pieces[key]
        assert piece.revision == revisions[key] + 1
        assert piece.words == count_words(piece.text or EMPTY)
        assert piece.updated_by == admin.id
        assert (piece.editor_hash, piece.editor_id, piece.editor_device) == (None, None, None)
        assert piece.editor_seen_at is not None  # a window may still have words of it
    versions = list(db.scalars(select(PieceVersion).order_by(PieceVersion.id)))
    assert [(v.reason, v.created_by) for v in versions] == [(VersionReason.OUTLINE, admin.id)] * 2
    kept = {v.piece_id: (v.text, v.revision, v.words) for v in versions}
    assert kept[one] == (doc(*book_text()), revisions[one], count_words(doc(*book_text())))
    admin.undo()
    db.rollback()
    assert db.scalar(select(func.count()).select_from(PieceVersion)) == 4


@pytest.mark.parametrize("how", ["trash", "combine"])
def test_a_piece_that_leaves_ends_its_editing(
    admin: Writer, two: tuple[int, int], how: str
) -> None:
    _, other = two
    everything(admin.db)[other].editor_hash = b"h" * 32
    admin.db.commit()
    if how == "trash":
        admin.ask("POST", "/trash", {"item": item(other)})
    else:
        reshape(admin, item(other), combine_with_previous=True)
    piece = everything(admin.db)[other]
    assert (piece.place, piece.editor_hash) == (Place.TRASH, None)


def test_earlier_versions_outlive_a_combine(admin: Writer, two: tuple[int, int]) -> None:
    _one, other = two
    admin.ask("PATCH", "/items", {"item": item(other, E), "title": "Other"})
    reshape(admin, item(other), combine_with_previous=True)
    admin.db.rollback()
    found = select(func.count()).where(PieceVersion.piece_id == other)
    assert admin.db.scalar(found) == 1
    # It is not shown, and nothing can be done with it.
    admin.refused("not_found", "POST", "/put-back", {"item": item(other)})
    admin.refused("not_found", "DELETE", f"/trash/{other}")
    admin.refused("not_found", "PATCH", "/items", {"item": item(other), "title": "x"})


# --- contributors


def test_what_a_contributor_may_do(admin: Writer, helper: Writer, two: tuple[int, int]) -> None:
    one, other = two
    loose = admin.add("L", kind="page", place="loose")
    part = admin.add("P", kind="part")
    gone = admin.add("gone")
    admin.ask("POST", "/trash", {"item": item(gone)})
    assert helper.outline()["can_undo"] is None
    for method, path, body in [
        ("POST", "/pieces", {"kind": "chapter", "place": "body", "title": "x"}),
        ("POST", "/move", {"item": item(one), "to": {"place": "body"}}),
        ("POST", "/move", {"item": item(loose), "to": {"piece_id": one}}),
        ("POST", "/move", {"item": item(one, A), "to": {"piece_id": other}}),
        ("POST", "/move", {"item": item(one, A), "to": {"place": "loose"}}),
        ("POST", "/move", {"item": item(one, A), "to": {"part_id": part}}),
        ("POST", "/reshape", {"item": item(one, A), "into": "chapter"}),
        ("POST", "/reshape", {"item": item(one, A), "into": "loose"}),
        ("POST", "/reshape", {"item": item(other), "combine_with_previous": True}),
        ("POST", "/reshape", {"item": item(one), "split_before": A}),
        ("POST", "/trash", {"item": item(one)}),
        ("POST", "/trash", {"item": item(one, A)}),
        ("POST", "/put-back", {"item": item(gone)}),
        ("PATCH", "/items", {"item": item(part), "title": "x"}),
        ("POST", "/undo", {"step_id": admin.newest_step()}),
        ("DELETE", f"/trash/{gone}", None),
    ]:
        helper.refused("not_allowed", method, path, body)
    helper.move(one, C, before=A)
    assert helper.move(one, C, piece_id=one)["can_undo"]["code"] == "move"
    helper.undo()
    helper.undo()
    reshape(helper, item(one, B), into="section")
    reshape(helper, item(one, B), combine_with_previous=True)
    helper.ask("POST", "/sections", {"piece_id": one, "title": "x", "level": 1})
    helper.ask("PATCH", "/items", {"item": item(one, A), "status": "ready"})
    helper.ask("PATCH", "/items", {"item": item(one), "status": "ready"})
    for _ in range(5):
        helper.undo()
    assert written(admin.db, one) == doc(*book_text())
    helper.ask("PATCH", "/items", {"item": item(one, A), "status": "ready"})
    admin.undo()  # an admin may undo anyone's


def test_a_contributor_does_not_trash_by_undoing(helper: Writer, admin: Writer) -> None:
    one = admin.chapter("One", p("x"))
    helper.ask("POST", "/sections", {"piece_id": one, "title": "New", "level": 1})
    now = written(admin.db, one)["content"]
    admin.write(one, *now[:-1], p("new words"))
    helper.undo_refused("changed_since")
    assert admin.undo()["trash"][0]["title"] == "New"


# --- at the same moment


def at_once(root_engine: Engine, engine: Engine, calls: list[Callable[[], Json]]) -> list[Json]:
    """Runs them together: each has started and waits before any goes on."""
    with ThreadPoolExecutor(len(calls)) as pool:
        with engine.connect() as holder:
            assert holder.execute(text("SELECT * FROM alembic_version FOR UPDATE")).all()
            futures = [pool.submit(call) for call in calls]
            wait_for_lock_waits(root_engine, len(calls))
            holder.rollback()
        return [future.result(timeout=30) for future in futures]


def test_two_at_once_both_land(
    admin: Writer, app: FastAPI, db: Session, engine: Engine, root_engine: Engine
) -> None:
    second = Writer(app, db, Role.ADMIN)

    def adding(who: Writer, title: str) -> Callable[[], Json]:
        body = {"kind": "chapter", "place": "body", "title": title}
        return lambda: who.ask("POST", "/pieces", body)

    # With no piece yet there is no row of one to wait for.
    at_once(root_engine, engine, [adding(admin, "a"), adding(second, "b")])
    pieces = everything(db)
    assert sorted(piece.position for piece in pieces.values()) == [0, 1]
    one, other = sorted(pieces)
    admin.write(one, *book_text())
    admin.write(other, p("x"))
    at_once(
        root_engine,
        engine,
        [
            lambda: admin.move(one, A, piece_id=other),
            lambda: second.move(one, C, piece_id=other),
        ],
    )
    assert written(db, one) == doc(p("intro"))
    parts = book_text()
    assert written(db, other) in (
        doc(p("x"), *parts[1:5], *parts[5:]),
        doc(p("x"), *parts[5:], *parts[1:5]),
    )


def test_a_save_that_is_under_way_is_not_lost(
    admin: Writer, two: tuple[int, int], engine: Engine, root_engine: Engine
) -> None:
    one, other = two
    parts = book_text()
    with ThreadPoolExecutor(1) as pool, Session(engine) as saving:
        piece = saving.scalars(select(Piece).where(Piece.id == one).with_for_update()).one()
        moving = pool.submit(lambda: admin.move(one, A, piece_id=other))
        wait_for_lock_waits(root_engine, 1)
        piece.text = doc(*parts[:4], p("b, just written"), *parts[5:])
        piece.revision += 1
        saving.commit()
        moving.result(timeout=30)
    assert p("b, just written") in written(admin.db, other)["content"]


def test_a_deadlock_is_answered_busy_and_changes_nothing(
    admin: Writer, two: tuple[int, int], engine: Engine, root_engine: Engine
) -> None:
    one, other = two
    first = admin.add("first", before=one)
    lowest, before = min(one, other, first), timeless(admin.outline())
    with ThreadPoolExecutor(1) as pool, engine.connect() as holder:
        # More changed rows than the other, so that MySQL ends the other.
        holder.execute(text("CREATE TEMPORARY TABLE filler (n INT)"))
        for number in range(200):
            holder.execute(
                text("INSERT INTO audit_log (at, action) VALUES (NOW(6), :n)"), {"n": number}
            )
        holder.execute(text("SELECT id FROM pieces WHERE id = :id FOR UPDATE"), {"id": other})
        asked = pool.submit(
            lambda: admin.http.post(
                "/api/outline/move", json={"item": item(one, A), "to": {"piece_id": other}}
            )
        )
        wait_for_lock_waits(root_engine, 1)
        holder.execute(text("SELECT id FROM pieces WHERE id = :id FOR UPDATE"), {"id": lowest})
        answer = asked.result(timeout=30)
        holder.rollback()
    assert (answer.status_code, answer.json()) == (503, {"error": "busy"})
    assert timeless(admin.outline()) == before
    assert admin.db.scalar(select(func.count()).select_from(PieceVersion)) == 0


# --- privacy, size, speed


def test_nothing_written_is_logged(admin: Writer, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    one = admin.chapter("Sesame title", h(1, A, "Sesame heading"), p("Sesame text"))
    admin.ask("PATCH", "/items", {"item": item(one, A), "note": "Sesame note"})
    admin.refused("bad_title", "PATCH", "/items", {"item": item(one), "title": "Sesame\nx"})
    admin.refused("invalid_request", "PATCH", "/items", {"item": item(one), "status": "Sesame"})
    admin.ask("POST", "/trash", {"item": item(one)})
    admin.ask("DELETE", f"/trash/{one}")
    assert "Sesame" not in caplog.text
    details = [entry.detail for entry in admin.db.scalars(select(AuditEntry))]
    assert "Sesame" not in json.dumps(details)


def long_text(rng: random.Random, sections: int, words: int) -> Doc:
    blocks = []
    for number in range(sections):
        blocks.append(h(1 if number % 3 == 0 else 2, new_id(), f"Heading {number}"))
        for _ in range(4):
            line = " ".join("x" * rng.randrange(1, 10) for _ in range(words // sections // 4))
            blocks.append(p(line, stop(new_id())))
    return doc(*blocks)


def test_a_whole_book_is_read_fast(admin: Writer) -> None:
    rng = random.Random(1)
    now = datetime.now(UTC)
    for number in range(25):
        written_text = long_text(rng, 12, 5000)
        admin.db.add(
            Piece(
                kind=PieceKind.CHAPTER,
                place=Place.BODY,
                position=number,
                title=str(number),
                text=written_text,
                words=count_words(written_text),
                updated_at=now,
            )
        )
    admin.db.commit()
    outline = admin.outline()
    assert outline["totals"]["words"] > 120_000
    taken = []
    for _ in range(5):
        start = time.perf_counter()
        admin.outline()
        taken.append(time.perf_counter() - start)
    print(f"GET /outline, 25 chapters of 5,000 words: {min(taken) * 1000:.0f} ms")
    assert min(taken) < 0.3
    first, second = outline["body"][0], outline["body"][1]
    start = time.perf_counter()
    admin.move(first["id"], first["sections"][0]["id"], piece_id=second["id"])
    print(f"a move between two of them: {(time.perf_counter() - start) * 1000:.0f} ms")


def test_the_marks_of_a_whole_book_are_read_fast(admin: Writer) -> None:
    rng = random.Random(3)
    now = datetime.now(UTC)
    for number in range(25):
        written_text = long_text(rng, 12, 8000)
        admin.db.add(
            Piece(
                kind=PieceKind.CHAPTER,
                place=Place.BODY,
                position=number,
                title=str(number),
                text=written_text,
                words=count_words(written_text),
                updated_at=now,
            )
        )
    admin.db.commit()
    for path in ("/marks", ""):
        taken = []
        for _ in range(7):
            start = time.perf_counter()
            found = admin.ask("GET", path)
            taken.append(time.perf_counter() - start)
        size = len(json.dumps(found)) // 1024
        middle, best = sorted(taken)[3] * 1000, min(taken) * 1000
        print(f"GET /outline{path}, 25 x 8,000 words: {middle:.0f} ms, best {best:.0f}, {size} KB")
        assert min(taken) < 0.5
        if path:
            assert sum(len(entry["marks"]) for entry in found["pieces"]) == 25 * 12 * 4


def test_a_very_long_chapter(admin: Writer) -> None:
    """MySQL cannot sort rows that carry a text of this size."""
    rng = random.Random(2)
    one, other = admin.chapter("One", *long_text(rng, 9, 90_000)["content"]), admin.add("Two")
    kept = written(admin.db, one)
    first = admin.outline()["body"][0]["sections"][0]["id"]
    admin.move(one, first, piece_id=other)
    reshape(admin, item(other), combine_with_previous=True)
    admin.undo(), admin.undo()
    assert written(admin.db, one) == kept


# --- at random


WORD = re.compile(r"w\d+w")


def all_words(db: Session, *only: int) -> Counter[str]:
    """Every made-up word in the titles, headings, texts, and notes that can be seen."""
    found: Counter[str] = Counter()
    for piece in everything(db).values():
        if hidden(piece) or (only and piece.id not in only):
            continue
        parts = [piece.title, piece.note]
        for block in (piece.text or {"content": []})["content"]:
            parts += [plain_text(b.get("content", []), " ") for b in textblocks(block)]
        found.update(f"tag {one.subject_id}" for one in tags(piece.text or EMPTY))
        if piece.text is not None:
            parts += [typed_in(n) for n in notes(piece.text["content"]) if n["type"] == "footnote"]
        found.update(WORD.findall(" ".join(parts)))
        found.update(f"note {n}" for n in notes_in(piece.text))
    return found


def notes_in(value: Any) -> list[str]:
    """The notes of headings, marks, stops, and sources needed. A mark in several places counts
    once."""
    seen: dict[str, str] = {}
    lone: list[str] = []

    def walk(node: Any) -> None:
        if isinstance(node, list):
            for child in node:
                walk(child)
        elif isinstance(node, dict):
            if "note" in node:
                if "level" in node:
                    lone.extend(WORD.findall(node["note"]))
                else:
                    seen[node["id"]] = node["note"]
            for child in node.values():
                walk(child)

    walk(value)
    return [*lone, *(n for note in seen.values() for n in WORD.findall(note))]


def merged(found: Counter[str]) -> Counter[str]:
    """Heading notes become piece notes, so the two count as one."""
    result: Counter[str] = Counter()
    for word, count in found.items():
        result[word.removeprefix("note ")] += count
    return result


def heading_ids(text: Doc) -> list[str]:
    return [b["attrs"]["id"] for b in text["content"] if b["type"] == "heading"]


def check_all(db: Session) -> None:
    groups: dict[Any, list[int]] = {}
    pieces = everything(db)
    for piece in pieces.values():
        if piece.text is not None:
            assert check(piece.text) == piece.text
            assert piece.words == count_words(piece.text)
        assert (piece.text is None) == (piece.kind is PieceKind.PART)
        if hidden(piece):
            origin = piece.came_from or {}
            holder = pieces[origin["joined"]]
            assert not hidden(holder) and holder.text is not None
            assert origin["heading"] in (None, *heading_ids(holder.text))
            continue
        if piece.part_id is not None:
            part = pieces[piece.part_id]
            assert (part.kind, part.place) == (PieceKind.PART, Place.BODY)
            assert piece.place is Place.BODY
        groups.setdefault((piece.place, piece.part_id), []).append(piece.position)
        assert (piece.trashed_at is None) == (piece.place is not Place.TRASH)
        if piece.place is Place.BODY:
            assert piece.kind is not PieceKind.PAGE
        elif piece.place in (Place.FRONT, Place.BACK):
            assert piece.kind is PieceKind.PAGE
        elif piece.kind is PieceKind.PART:
            assert piece.place is Place.TRASH
    for positions in groups.values():
        assert sorted(positions) == list(range(len(positions)))


class Words:
    """Made-up words, no two alike."""

    def __init__(self, rng: random.Random) -> None:
        self.rng = rng
        self.for_tags = random.Random(1)
        self.for_notes = random.Random(1)  # its own, so that the changes stay those of each seed
        self.count = 0

    def one(self) -> str:
        self.count += 1
        return f"w{self.count}w"

    def tagged(self, word: str) -> Json:
        """The word, with up to two tags. None is on a heading, where it may have to go."""
        own = [tag(new_id(), self.count * 10 + at) for at in (0, 1) if self.for_tags.random() < 0.3]
        return words_of(word, *own)

    def text(self) -> list[Json]:
        blocks = [p(self.one())] if self.rng.random() < 0.7 else [p()]
        for _ in range(self.rng.randrange(5)):
            inline: list[Any] = [words_of(self.one(), {"type": "bold"})]
            if self.rng.random() < 0.3:
                inline.append(words_of(self.one(), private("like", new_id(), self.one())))
            if self.rng.random() < 0.2:
                inline.append(stop(new_id(), self.one()))
            if self.for_notes.random() < 0.2:
                inline.append(needs(new_id(), self.one()))
            if self.for_notes.random() < 0.3:
                cites = source(self.for_notes.randint(1, 9), prefix=self.one())
                inline.append(footnote(cites, self.one(), note_id=new_id()))
            if self.rng.random() < 0.1:
                inline.append(" long" * 70)
            heading = h(self.rng.choice([1, 1, 2]), new_id(), "", note=self.one())
            if self.rng.random() < 0.3:
                kind = self.rng.choice(["comeBack", "reEdit"])
                heading["attrs"]["marks"] = [section_mark(kind, new_id(), self.one())]
            heading["content"] = [words_of(c) if isinstance(c, str) else c for c in inline]
            blocks.append(heading)
            if self.rng.random() < 0.8:
                blocks.append(p(self.tagged(self.one())))
        return blocks


def random_change(rng: random.Random, words: Words, outline: Json) -> tuple[str, str, Json]:
    pieces = [e for place in PLACES for e in outline[place]]
    pieces += [c for e in outline["body"] for c in e.get("chapters", [])]
    parts = [e["id"] for e in outline["body"] if e["kind"] == "part"]
    named = [
        (e["id"], s["id"], s["title"])
        for e in pieces
        for section in e.get("sections", [])
        for s in [section, *section["topics"]]
    ]
    headings = [(piece_id, heading_id) for piece_id, heading_id, _ in named]
    names = named + [(e["id"], None, e["title"]) for e in pieces]

    def any_item() -> Json:
        if headings and rng.random() < 0.6:
            return item(*rng.choice(headings))
        return item(rng.choice(pieces)["id"])

    def before() -> Json:
        if rng.random() < 0.4:
            return {}
        return {
            "before": rng.choice(
                rng.choice([headings, [(0, e["id"]) for e in pieces]]) or [(0, 1)]
            )[1]
        }

    choice = rng.random()
    if choice < 0.45:
        to: Json = rng.choice(
            [
                {"place": rng.choice(["front", "back", "loose", "aside"])},
                {"place": "body"},
                {"place": "body", "part_id": rng.choice(parts or [1])},
                {"piece_id": rng.choice(pieces)["id"]},
                {"piece_id": rng.choice(pieces)["id"]},
                {},
            ]
        )
        return "POST", "/move", {"item": any_item(), "to": to | before()}
    if choice < 0.65:
        how: Json = rng.choice(
            [
                {"into": rng.choice(["topic", "section", "chapter", "loose"])},
                {"combine_with_previous": True},
            ]
        )
        if headings and rng.random() < 0.3:
            piece_id, heading_id = rng.choice(headings)
            return "POST", "/reshape", {"item": item(piece_id), "split_before": heading_id}
        return "POST", "/reshape", {"item": any_item(), **how}
    if choice < 0.75:
        return "POST", "/trash", {"item": any_item()}
    if choice < 0.85:
        return "POST", "/put-back", {"item": item(rng.choice(outline["trash"] or pieces)["id"])}
    if choice < 0.95:
        change: Json = {"status": rng.choice(["ready", "done"])}
        if rng.random() < 0.6:  # a longer name, so that no word goes
            piece_id, heading_id, title = rng.choice(names)
            if len(title) < 280:
                change["title"] = f"{title} {words.one()}"
            return "PATCH", "/items", {"item": item(piece_id, heading_id), **change}
        return "PATCH", "/items", {"item": any_item(), **change}
    where: Json = {"piece_id": rng.choice(pieces)["id"], "level": rng.choice([1, 2])}
    if headings and rng.random() < 0.6:
        where["piece_id"], where["before"] = rng.choice(headings)
    return "POST", "/sections", {**where, "title": words.one()}


@pytest.mark.parametrize("seed", [101, 108])
def test_random_changes_lose_nothing_and_can_all_be_undone(admin: Writer, seed: int) -> None:
    rng = random.Random(seed)
    words = Words(rng)
    parts = [admin.add(words.one(), kind="part") for _ in range(2)]
    for number in range(7):
        more = {"part_id": rng.choice(parts)} if number < 3 else {}
        admin.chapter(words.one(), *words.text(), **more)
    admin.chapter(words.one(), *words.text(), kind="page", place="front")
    admin.chapter(words.one(), *words.text(), kind="page", place="loose")
    admin.db.execute(text("DELETE FROM outline_steps"))
    admin.db.commit()
    start, start_texts = admin.outline(), texts(admin.db)
    states = [(timeless(start), start_texts)]
    expected = merged(all_words(admin.db))
    assert max(expected.values()) == 1
    outline, done, refusals = start, Counter[str](), 0
    while len(states) <= 60:
        method, path, body = random_change(rng, words, outline)
        answer = admin.http.request(method, f"/api/outline{path}", json=body)
        if answer.status_code != 200:
            assert answer.status_code in (404, 409), answer.text
            refusals += 1
            assert timeless(admin.outline()) == states[-1][0]
            continue
        outline = answer.json()
        assert {**outline, "put_back_in": None, "made": None} == admin.outline()
        check_all(admin.db)
        if "title" in body:
            expected[WORD.findall(body["title"])[-1]] += 1
        # A heading of over 300 characters is a title and a paragraph, so in both.
        found = merged(all_words(admin.db))
        assert found.keys() == expected.keys()
        assert sum(found.values()) - sum(expected.values()) <= 2 * long_titles(admin.db)
        if timeless(outline) == states[-1][0] and texts(admin.db) == states[-1][1]:
            continue
        done[str((outline["can_undo"] or {}).get("code"))] += 1
        states.append((timeless(outline), texts(admin.db)))
    assert len(done) >= 7, done
    for state, kept in reversed(states[:-1]):
        outline = admin.undo()
        assert timeless(outline) == state
        assert texts(admin.db) == kept
        check_all(admin.db)
    assert outline["can_undo"] is None


def random_end(rng: random.Random, admin: Writer) -> set[str]:
    """Deletes something in the trash for good, or lets it expire. The words that go with it."""
    trash = [entry["id"] for entry in admin.outline()["trash"]]
    if not trash:
        return set()
    if rng.random() < 0.5:
        chosen = [rng.choice(trash)]
        lost = set(merged(all_words(admin.db, *chosen)))
        admin.ask("DELETE", f"/trash/{chosen[0]}")
    else:
        chosen = rng.sample(trash, rng.randint(1, min(2, len(trash))))
        lost = set(merged(all_words(admin.db, *chosen)))
        expire(admin, *chosen)
        admin.outline()
    assert not everything(admin.db).keys() & set(chosen)
    return lost


@pytest.mark.parametrize("seed", [201, 202])
def test_random_changes_and_deleting_for_good(admin: Writer, seed: int) -> None:
    """With no writing in between, no undo is ever refused, and every word stays in one place
    until the piece it is in is deleted for good."""
    rng = random.Random(seed)
    words = Words(rng)
    parts = [admin.add(words.one(), kind="part") for _ in range(2)]
    for number in range(8):
        more = {"part_id": rng.choice(parts)} if number < 5 else {}
        admin.chapter(words.one(), *words.text(), **more)
    admin.db.execute(text("DELETE FROM outline_steps"))
    admin.db.commit()
    expected = set(merged(all_words(admin.db)))
    undone = ended = 0
    for _ in range(130):
        roll = rng.random()
        outline = admin.outline()
        if roll < 0.2:
            lost = random_end(rng, admin)
            expected -= lost
            ended += bool(lost)
        elif roll < 0.45 and outline["can_undo"]:
            admin.undo()
            undone += 1
        elif any(outline[place] for place in PLACES):
            method, path, body = random_change(rng, words, outline)
            if path != "/sections" and "title" not in body:  # those add words
                answer = admin.http.request(method, f"/api/outline{path}", json=body)
                assert answer.status_code in (200, 404, 409), answer.text
        check_all(admin.db)
        found = merged(all_words(admin.db))
        assert set(found) == expected
        assert sum(found.values()) - len(expected) <= 2 * long_titles(admin.db)
    undo_all(admin)
    assert set(merged(all_words(admin.db))) == expected
    assert undone > 10
    assert ended > 1


def long_titles(db: Session) -> int:
    return sum(len(piece.title) > 290 for piece in everything(db).values())


@pytest.mark.parametrize("seed", [126, 127])
def test_random_changes_with_writing_between_them_lose_nothing(admin: Writer, seed: int) -> None:
    """Undo may refuse here, or do its part by ids. Either way no word may go."""
    rng = random.Random(seed)
    words = Words(rng)
    for _ in range(5):
        admin.chapter(words.one(), *words.text())
    # The adding is not to be undone: a chapter with nothing in it goes, and its title with it.
    admin.db.execute(text("DELETE FROM outline_steps"))
    admin.db.commit()
    expected = set(merged(all_words(admin.db)))
    undone = refused = 0
    for _ in range(150):
        if rng.random() < 0.05:
            expected -= random_end(rng, admin)
        roll = rng.random()
        pieces = [q for q in everything(admin.db).values() if q.text and q.place != Place.TRASH]
        if roll < 0.3 and pieces:
            piece = rng.choice(pieces)
            assert piece.text is not None
            word = words.one()
            blocks = piece.text["content"]
            at = rng.randrange(len(blocks) + 1)
            new = p(word) if rng.random() < 0.6 else h(rng.choice([1, 2]), new_id(), word)
            admin.write(piece.id, *blocks[:at], new, *blocks[at:])
            expected.add(word)
        elif roll < 0.6 or not everything(admin.db):
            step = {"step_id": admin.newest_step()}
            answer = admin.http.post("/api/outline/undo", json=step)
            assert answer.status_code in (200, 409)
            undone += answer.status_code == 200
            refused += answer.status_code == 409
        else:
            method, path, body = random_change(rng, words, admin.outline())
            answer = admin.http.request(method, f"/api/outline{path}", json=body)
            assert answer.status_code in (200, 404, 409), answer.text
        check_all(admin.db)
        found = set(merged(all_words(admin.db)))
        assert expected <= found
    assert undone > 5
    assert refused > 0


def test_threads_of_changes_at_once(app: FastAPI, admin: Writer, db: Session) -> None:
    """Two people at work for a while: nothing is lost and none is refused as busy."""
    rng = random.Random(6)
    words = Words(rng)
    for _ in range(4):
        admin.chapter(words.one(), *words.text())
    expected = set(merged(all_words(db)))
    second = Writer(app, db, Role.ADMIN)
    statuses: list[int] = []
    guard = threading.Lock()

    def work(who: Writer, seed: int) -> None:
        own = random.Random(seed)
        for _ in range(25):
            method, path, body = random_change(own, Words(own), who.outline())
            if path == "/sections":
                continue
            status = who.http.request(method, f"/api/outline{path}", json=body).status_code
            with guard:
                statuses.append(status)

    with ThreadPoolExecutor(2) as pool:
        for future in [pool.submit(work, admin, 7), pool.submit(work, second, 8)]:
            future.result(timeout=60)
    assert set(statuses) <= {200, 404, 409}
    check_all(db)
    assert expected <= set(merged(all_words(db)))
