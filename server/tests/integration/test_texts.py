"""Opening, saving, taking over, and earlier versions, through HTTP, against a real database."""

import hashlib
import inspect
import json
import logging
import random
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute, iter_route_contexts
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, select, text, update
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.config import Settings
from clcbook.models import Piece, PieceVersion, Role, VersionReason
from clcbook.writing import pieces
from clcbook.writing.document import EMPTY, photos
from tests.factories import ORIGIN
from tests.integration.conftest import wait_for_lock_waits
from tests.integration.test_outline import Json, Writer, book_text, everything, item, written
from tests.unit.test_compare import a_text
from tests.unit.test_document import (
    CASES,
    A,
    B,
    C,
    D,
    doc,
    footnote,
    h,
    needs,
    p,
    photo,
    source,
    stop,
    tag,
    words,
)
from tests.unit.test_document import text as words_of

STATUS = {
    "not_found": 404,
    "not_allowed": 403,
    "bad_text": 422,
    "bad_name": 422,
    "invalid_request": 422,
    "too_large": 413,
}


class Author(Writer):
    """Someone signed in, who writes."""

    def call(self, method: str, path: str, body: Any = None, status: int = 200) -> Any:
        answer = self.http.request(method, f"/api{path}", json=body)
        assert answer.status_code == status, (answer.status_code, answer.text[:200])
        return answer.json() if answer.content else None

    def refuse(self, code: str, method: str, path: str, body: Any = None) -> None:
        assert self.call(method, path, body, STATUS.get(code, 409)) == {"error": code}

    def chapter(self, title: str, *blocks: Json, **more: Any) -> int:
        """With its revisions counted from 1, whatever making it took."""
        piece_id = super().chapter(title, *blocks, **more)
        self.db.execute(update(Piece).where(Piece.id == piece_id).values(revision=1))
        self.db.commit()
        return piece_id

    def read(self, piece_id: int) -> Json:
        found: Json = self.call("GET", f"/pieces/{piece_id}")
        return found

    def open(self, piece_id: int, take: bool = False, device: str = "Laptop") -> str:
        body = {"device": device, "take": take}
        return str(self.call("POST", f"/pieces/{piece_id}/editing", body)["token"])

    def no_open(self, code: str, piece_id: int, take: bool = False) -> None:
        body = {"device": "Laptop", "take": take}
        self.refuse(code, "POST", f"/pieces/{piece_id}/editing", body)

    def save(self, piece_id: int, token: str, revision: int, *blocks: Json) -> Json:
        saved: Json = self.call("PUT", f"/pieces/{piece_id}/text", sent(token, revision, *blocks))
        return saved

    def no_save(self, code: str, piece_id: int, token: str, revision: int, *blocks: Json) -> None:
        self.refuse(code, "PUT", f"/pieces/{piece_id}/text", sent(token, revision, *blocks))

    def leave(self, piece_id: int, token: str) -> None:
        self.call("POST", f"/pieces/{piece_id}/editing/leave", {"token": token}, 204)

    def versions(self, piece_id: int) -> list[Json]:
        found: list[Json] = self.call("GET", f"/pieces/{piece_id}/versions")
        return found

    def unsent(self, piece_id: int, *blocks: Json) -> Json:
        body = {"text": doc(*blocks), "reason": "unsent"}
        kept: Json = self.call("POST", f"/pieces/{piece_id}/versions", body)
        assert self.call("GET", f"/versions/{kept['id']}")["piece_id"] == kept.pop("piece_id")
        return kept

    def restore(self, piece_id: int, version_id: int, **more: Any) -> Json:
        body = {"version_id": version_id, **more}
        found: Json = self.call("POST", f"/pieces/{piece_id}/restore", body)
        return found


def sent(token: str, revision: int, *blocks: Json) -> Json:
    return {"token": token, "revision": revision, "text": doc(*blocks)}


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Author:
    return Author(app, db, Role.ADMIN)


@pytest.fixture
def helper(app: FastAPI, db: Session) -> Author:
    return Author(app, db, Role.CONTRIBUTOR)


@pytest.fixture
def one(admin: Author) -> int:
    return admin.chapter("One", *book_text())


def idle(db: Session, piece_id: int, **past: float) -> None:
    """As if whoever has it open had last been heard of so long ago."""
    db.rollback()
    seen = datetime.now(UTC) - timedelta(**past)
    db.execute(update(Piece).where(Piece.id == piece_id).values(editor_seen_at=seen))
    db.commit()


def age_versions(db: Session, piece_id: int, **past: float) -> None:
    db.rollback()
    for version in db.scalars(select(PieceVersion).where(PieceVersion.piece_id == piece_id)):
        version.created_at -= timedelta(**past)
    db.commit()


def stored(db: Session, piece_id: int) -> Piece:
    return everything(db)[piece_id]


def reasons(author: Author, piece_id: int) -> list[str]:
    return [version["reason"] for version in author.versions(piece_id)]


# --- reading


def test_a_piece(admin: Author, one: int) -> None:
    found = admin.read(one)
    assert found == {
        "id": one,
        "kind": "chapter",
        "place": "body",
        "number": 1,
        "title": "One",
        "status": "not_started",
        "note": "",
        "text": doc(*book_text()),
        "words": 11,
        "revision": 1,
        "updated_at": found["updated_at"],
        "editing": None,
    }
    assert found["updated_at"].endswith("Z")


def test_numbers_are_those_of_the_outline(admin: Author) -> None:
    part = admin.add("P", kind="part")
    inside, after = admin.add("a", part_id=part), admin.add("b")
    page = admin.add("c", kind="page", place="loose")
    assert [admin.read(i)["number"] for i in (inside, after, page)] == [1, 2, None]
    assert (admin.read(page)["kind"], admin.read(page)["place"]) == ("page", "loose")
    # A part has no text to open.
    for method, path, body in routes(part):
        admin.refuse("not_found", method, path, body)


def routes(piece_id: int, version_id: int = 1) -> list[tuple[str, str, Any]]:
    at = f"/pieces/{piece_id}"
    return [
        ("GET", at, None),
        ("POST", f"{at}/editing", {"device": "x", "take": False}),
        ("PUT", f"{at}/text", sent("1.x", 0, p("x"))),
        ("POST", f"{at}/editing/leave", {"token": "x"}),
        ("GET", f"{at}/versions", None),
        ("POST", f"{at}/versions", {"text": doc(p("x")), "reason": "unsent"}),
        ("POST", f"{at}/versions", {"name": "x"}),
        ("POST", f"{at}/restore", {"version_id": version_id}),
        ("GET", f"/versions/{version_id}", None),
        ("PATCH", f"/versions/{version_id}", {"name": "x"}),
        ("POST", f"/versions/{version_id}/as-loose-piece", None),
    ]


def test_who_may_use_it(app: FastAPI, db: Session, one: int) -> None:
    reviewer = Author(app, db, Role.REVIEWER)
    nobody = TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN})
    for method, path, body in routes(one):
        reviewer.refuse("not_allowed", method, path, body)
        assert nobody.request(method, f"/api{path}", json=body).status_code == 401


def test_what_is_not_there(admin: Author) -> None:
    for method, path, body in routes(999, 999):
        admin.refuse("not_found", method, path, body)


def test_a_piece_that_went_into_another_is_not_found(admin: Author, one: int) -> None:
    other = admin.chapter("Two", p("x"))
    admin.save(other, admin.open(other), 1, p("y"))
    (version,) = admin.versions(other)
    admin.ask("POST", "/reshape", {"item": item(other), "combine_with_previous": True})
    for method, path, body in routes(other):
        if path.startswith("/pieces") and "reason" not in (body or {}):
            admin.refuse("not_found", method, path, body)
    assert version["id"] in [found["id"] for found in admin.versions(one)]
    assert stored(admin.db, other).text == doc(p("y"))


def test_a_piece_in_the_trash_can_be_read_and_not_written(admin: Author, one: int) -> None:
    token = admin.open(one)
    admin.save(one, token, 1, p("x"))
    (version,) = admin.versions(one)
    admin.ask("POST", "/trash", {"item": item(one)})
    found = admin.read(one)
    assert (found["place"], found["number"], found["text"]) == ("trash", None, doc(p("x")))
    admin.no_save("in_trash", one, token, 2, p("late"))
    admin.no_open("in_trash", one)
    admin.no_open("in_trash", one, take=True)
    for method, path, body in [
        ("POST", f"/pieces/{one}/versions", {"name": "x"}),
        ("POST", f"/pieces/{one}/restore", {"version_id": version["id"]}),
        ("PATCH", f"/versions/{version['id']}", {"name": "x"}),
    ]:
        admin.refuse("in_trash", method, path, body)
    admin.leave(one, token)
    assert admin.call("GET", f"/versions/{version['id']}")["text"] == doc(*book_text())
    # But words that could not be saved are still kept.
    kept = admin.unsent(one, p("late"))
    assert admin.versions(one)[0] == kept
    assert stored(admin.db, one).text == doc(p("x"))


def test_a_piece_whose_time_in_the_trash_is_over_takes_nothing(admin: Author, one: int) -> None:
    # The next look at the outline removes it, and would take the words along.
    admin.ask("POST", "/trash", {"item": item(one)})
    stored(admin.db, one).trashed_at = datetime.now(UTC) - timedelta(days=31)
    admin.db.commit()
    for method, path, body in routes(one, 999):
        admin.refuse("not_found", method, path, body)


# --- opening


def test_opening_and_leaving(admin: Author, one: int) -> None:
    answer = admin.call(
        "POST", f"/pieces/{one}/editing", {"device": " Chrome\ton\nWindows ", "take": False}
    )
    token, piece = answer["token"], answer["piece"]
    assert set(answer) == {"token", "piece"}
    assert piece == admin.read(one) | {"editing": piece["editing"]}
    editing = {"device": "Chrome on Windows", "name": "Test admin", "mine": True}
    assert piece["editing"] == editing | {"idle_seconds": 0}
    assert admin.read(one)["editing"] == editing | {"idle_seconds": 0}
    row = stored(admin.db, one)
    assert row.editor_hash == hashlib.sha256(token.encode()).digest()
    assert len(token) > 43  # 32 random bytes
    admin.leave(one, "1.other")
    assert admin.read(one)["editing"] is not None
    admin.leave(one, token)
    admin.leave(one, token)
    assert admin.read(one)["editing"] is None


@pytest.mark.parametrize(
    ("device", "kept"),
    [
        ("", None),
        (" \0 ", None),
        ("x" * 90, "x" * 80),
        ("a\ud800b", "ab"),
        ("D\u00e9 \U0001f600",) * 2,
    ],
)
def test_device_names_are_cleaned(admin: Author, one: int, device: str, kept: str | None) -> None:
    body = json.dumps({"device": device, "take": False})
    answer = admin.http.post(f"/api/pieces/{one}/editing", content=body, headers=JSON)
    assert answer.status_code == 200
    assert answer.json()["piece"]["editing"]["device"] == kept


JSON = {"Content-Type": "application/json"}


def test_the_same_person_takes_over_at_any_time(admin: Author, one: int) -> None:
    first = admin.open(one, device="Laptop")
    admin.no_open("open_elsewhere", one)
    second = admin.open(one, take=True, device="Tablet")
    assert admin.read(one)["editing"]["device"] == "Tablet"
    admin.no_save("moved_elsewhere", one, first, 1, p("late"))
    admin.leave(one, first)  # nor can it end the other's
    admin.save(one, second, 1, p("new"))
    assert written(admin.db, one) == doc(p("new"))


def test_an_editor_not_seen_for_two_minutes_is_not_open(admin: Author, one: int) -> None:
    first = admin.open(one)
    idle(admin.db, one, seconds=110)
    assert admin.read(one)["editing"]["idle_seconds"] in (110, 111, 112)
    admin.no_open("open_elsewhere", one)
    idle(admin.db, one, seconds=121)
    assert admin.read(one)["editing"] is None
    admin.save(one, first, 1, p("still its own"))  # nobody else came
    idle(admin.db, one, seconds=121)
    admin.open(one)
    admin.no_save("moved_elsewhere", one, first, 2, p("late"))


def test_an_admin_takes_over_from_anyone(admin: Author, helper: Author, one: int) -> None:
    theirs = helper.open(one)
    assert admin.read(one)["editing"]["mine"] is False
    assert admin.read(one)["editing"]["name"] == "Test contributor"
    admin.no_open("open_elsewhere", one)
    admin.open(one, take=True)
    helper.no_save("moved_elsewhere", one, theirs, 1, p("late"))


def test_a_page_of_someone_else_takes_nothing_over(admin: Author, helper: Author, one: int) -> None:
    """The browser sends the helper's session, from a page that is still the admin's."""
    token = admin.open(one)
    before = everything(admin.db)[one]
    seen, words = before.editor_hash, before.revision
    page = {"X-User-Key": admin.call("GET", "/me")["user_key"]}
    asked: list[tuple[str, str, Json]] = [
        ("POST", f"/pieces/{one}/editing", {"device": "Laptop", "take": True}),
        ("PUT", f"/pieces/{one}/text", sent(token, words, p("new"))),
        ("PATCH", "/outline/items", {"item": item(one), "note": "Ask"}),
        ("POST", f"/pieces/{one}/versions", {"text": doc(p("new")), "reason": "unsent"}),
    ]
    for method, path, body in asked:
        answer = helper.http.request(method, f"/api{path}", json=body, headers=page)
        assert (answer.status_code, answer.json()) == (401, {"error": "other_person"})
    after = everything(admin.db)[one]
    assert (after.editor_hash, after.revision, after.note) == (seen, words, "")
    assert admin.versions(one) == []


def test_a_contributor_waits_for_another_person(admin: Author, helper: Author, one: int) -> None:
    theirs = admin.open(one)
    for minutes in (0, 5, 14.9):
        idle(admin.db, one, minutes=minutes)
        # What it says is what opening will answer.
        assert helper.read(one)["editing"]["idle_seconds"] >= minutes * 60 - 1
        helper.no_open("open_elsewhere", one)
        helper.no_open("still_writing", one, take=True)
    assert admin.read(one)["editing"] is None
    idle(admin.db, one, minutes=15.1)
    assert helper.read(one)["editing"] is None
    helper.open(one)
    admin.no_save("moved_elsewhere", one, theirs, 1, p("late"))
    # Their own, at any time.
    helper.open(one, take=True)


# --- saving


def test_a_save(admin: Author, one: int) -> None:
    token = admin.open(one)
    idle(admin.db, one, seconds=60)
    saved = admin.save(one, token, 1, p("four words are here"))
    found = admin.read(one)
    assert saved == {"revision": 2, "words": 4, "saved_at": found["updated_at"]}
    assert (found["revision"], found["words"]) == (2, 4)
    assert found["text"] == doc(p("four words are here"))
    assert found["editing"]["idle_seconds"] == 0
    assert stored(admin.db, one).updated_by == admin.id
    assert admin.save(one, token, 2, p("x"))["revision"] == 3


def test_words_are_those_of_the_shared_cases(admin: Author, one: int) -> None:
    token, revision = admin.open(one), 1
    for case in CASES:
        body = {"token": token, "revision": revision, "text": case["text"]}
        saved = admin.call("PUT", f"/pieces/{one}/text", body)
        assert saved["words"] == case["words"], case["name"]
        found = admin.read(one)
        assert (found["words"], found["text"]) == (case["words"], case["text"])
        revision = saved["revision"]


def test_an_old_revision_is_refused(admin: Author, one: int) -> None:
    token = admin.open(one)
    admin.save(one, token, 1, p("a"))
    admin.save(one, token, 2, p("b"))
    for revision in (0, 1, 2, 4):
        admin.no_save("changed_since", one, token, revision, p("c"))
    admin.no_save("changed_since", one, token, 1, p("b"))  # not the last request again
    assert written(admin.db, one) == doc(p("b"))
    assert stored(admin.db, one).revision == 3


def test_a_retry_is_answered_as_it_was(admin: Author, one: int) -> None:
    token = admin.open(one)
    saved = admin.save(one, token, 1, p("a"))
    assert admin.save(one, token, 1, p("a")) == saved
    # Also when the window was left in between, and its answer never read.
    admin.leave(one, token)
    assert admin.save(one, token, 1, p("a")) == saved
    assert stored(admin.db, one).revision == 2
    assert reasons(admin, one) == ["writing"]
    assert admin.save(one, token, 2, p("b"))["revision"] == 3


def test_a_retry_after_the_token_was_ended_without_a_change(
    admin: Author, helper: Author, one: int
) -> None:
    token = admin.open(one)
    saved = admin.save(one, token, 1, p("a"))
    admin.ask("POST", "/trash", {"item": item(one)})
    admin.ask("POST", "/put-back", {"item": item(one)})
    assert admin.save(one, token, 1, p("a")) == saved
    admin.leave(one, admin.open(one, take=True))  # another window of the same person
    assert admin.save(one, token, 1, p("a")) == saved
    admin.leave(one, token)
    helper.leave(one, helper.open(one))
    assert admin.save(one, token, 1, p("a")) == saved
    admin.leave(one, token)
    helper.save(one, helper.open(one), 2, p("b"))
    helper.leave(one, helper.open(one, take=True))
    admin.no_save("changed_since", one, token, 2, p("b"))  # not theirs


def test_a_retry_after_someone_else_is_refused(admin: Author, helper: Author, one: int) -> None:
    token = admin.open(one)
    admin.save(one, token, 1, p("a"))
    idle(admin.db, one, minutes=20)
    helper_token = helper.open(one)
    admin.no_save("moved_elsewhere", one, token, 1, p("a"))
    helper.save(one, helper_token, 2, p("b"))
    helper.leave(one, helper_token)
    admin.no_save("changed_since", one, token, 1, p("a"))
    admin.no_save("changed_since", one, token, 2, p("a"))


def test_a_save_of_the_same_text_changes_nothing(admin: Author, one: int) -> None:
    token = admin.open(one)
    before = admin.read(one)
    saved = admin.save(one, token, 1, *book_text())
    assert saved == {"revision": 1, "words": 11, "saved_at": before["updated_at"]}
    assert admin.versions(one) == []
    admin.save(one, token, 1, p("x"))  # and this is still its first
    assert reasons(admin, one) == ["writing"]


def test_a_token_comes_back_after_leaving(admin: Author, helper: Author, one: int) -> None:
    token = admin.open(one)
    admin.leave(one, token)
    admin.save(one, token, 1, p("a"))
    editing = admin.read(one)["editing"]
    assert (editing["device"], editing["mine"]) == ("Laptop", True)
    helper.no_open("open_elsewhere", one)
    # Someone else came and went without a change.
    admin.leave(one, token)
    helper.leave(one, helper.open(one, device="Phone"))
    admin.save(one, token, 2, p("b"))
    editing = helper.read(one)["editing"]
    assert (editing["device"], editing["name"]) == (None, "Test admin")
    # Someone else came, wrote, and went.
    admin.leave(one, token)
    other = helper.open(one)
    helper.save(one, other, 3, p("c"))
    helper.leave(one, other)
    admin.no_save("changed_since", one, token, 3, p("d"))
    assert written(admin.db, one) == doc(p("c"))


def test_going_back_and_forth_does_not_fill_the_list(admin: Author, one: int) -> None:
    token = admin.open(one)
    for number in range(4):
        admin.save(one, token, number + 1, p(f"text {number}"))
        admin.leave(one, token)
    assert reasons(admin, one) == ["writing"]


def test_nobody_saves_with_the_token_of_another(admin: Author, helper: Author, one: int) -> None:
    token = admin.open(one)
    helper.no_save("moved_elsewhere", one, token, 1, p("x"))
    helper.leave(one, token)
    assert admin.read(one)["editing"] is not None
    admin.leave(one, token)
    for bad in (token, "", "x", token.partition(".")[2]):
        helper.no_save("moved_elsewhere", one, bad, 1, p("x"))
    assert written(admin.db, one) == doc(*book_text())
    admin.save(one, token, 1, p("x"))


@pytest.mark.parametrize(
    "bad",
    [
        None,
        "x",
        [],
        {},
        doc(),
        doc({"type": "table"}),
        doc(p("a\0")),
        doc(h(1, A), h(1, A)),
        doc(p("x") | {"style": "x"}),
    ],
)
def test_a_bad_text_changes_nothing(admin: Author, one: int, bad: Any) -> None:
    token = admin.open(one)
    before = admin.read(one)
    body = {"token": token, "revision": 1, "text": bad}
    admin.refuse("bad_text", "PUT", f"/pieces/{one}/text", body)
    unsent = {"text": bad, "reason": "unsent"}
    admin.refuse("bad_text", "POST", f"/pieces/{one}/versions", unsent)
    after = admin.read(one)
    before["editing"] = after["editing"] = None
    assert after == before
    assert admin.versions(one) == []
    admin.save(one, token, 1, p("the token still works"))


def test_requests_have_an_exact_shape(admin: Author, one: int) -> None:
    good = sent(admin.open(one), 1, p("x"))
    at = f"/pieces/{one}"
    for method, path, body in [
        ("PUT", f"{at}/text", None),
        *[("PUT", f"{at}/text", {k: v for k, v in good.items() if k != name}) for name in good],
        ("PUT", f"{at}/text", good | {"revision": "1"}),
        ("PUT", f"{at}/text", good | {"more": 1}),
        ("PUT", f"{at}/text", good | {"token": "x" * 300}),
        ("PUT", "/pieces/0/text", good),
        ("POST", f"{at}/editing", {"device": "x"}),
        ("POST", f"{at}/editing", {"take": True}),
        ("POST", f"{at}/versions", {}),
        ("POST", f"{at}/versions", {"name": None}),
        ("POST", f"{at}/versions", {"text": good["text"]}),
        ("POST", f"{at}/versions", {"reason": "unsent"}),
        ("POST", f"{at}/versions", {"text": good["text"], "reason": "writing"}),
        ("POST", f"{at}/versions", {"text": good["text"], "reason": "unsent", "name": "x"}),
        ("POST", f"{at}/restore", {}),
        ("PATCH", "/versions/1", {}),
    ]:
        admin.refuse("invalid_request", method, path, body)


@pytest.mark.parametrize("depth", [900, 1_100, 20_000, 100_000, 1_000_000])
@pytest.mark.parametrize(("opening", "closing"), [("[", "]"), ('{"content":', "}")])
def test_deep_nesting_is_refused(
    admin: Author, one: int, depth: int, opening: str, closing: str
) -> None:
    if depth * len(opening) > 7_000_000:
        depth = 500_000
    deep = opening * depth + "1" + closing * depth
    token = admin.open(one)
    for method, path, body in [
        ("PUT", f"/api/pieces/{one}/text", f'{{"token":"{token}","revision":1,"text":{deep}}}'),
        ("PUT", f"/api/pieces/{one}/text", f'{{"token":{deep},"revision":1,"text":1}}'),
        ("POST", f"/api/pieces/{one}/versions", f'{{"reason":"unsent","text":{deep}}}'),
    ]:
        answer = admin.http.request(method, path, content=body, headers=JSON)
        assert answer.status_code == 422
        assert answer.json()["error"] in ("bad_text", "invalid_request")
    assert written(admin.db, one) == doc(*book_text())


# --- saving and the outline


@pytest.mark.parametrize("change", ["move", "status", "undo"])
def test_a_change_in_the_outline_is_not_saved_over(admin: Author, one: int, change: str) -> None:
    if change == "undo":
        admin.move(one, C, before=A)
    revision = admin.read(one)["revision"]
    token = admin.open(one)
    admin.save(one, token, revision, *written(admin.db, one)["content"], p("more"))
    if change == "move":
        admin.move(one, B, before=None)
    elif change == "status":
        admin.ask("PATCH", "/items", {"item": item(one, A), "status": "done"})
    else:
        admin.undo()
    now = written(admin.db, one)
    for old in (revision, revision + 1):
        admin.no_save("changed_since", one, token, old, p("old"))
    assert written(admin.db, one) == now
    assert admin.read(one)["editing"] is None
    # What was refused can be kept, and the present text opened.
    admin.unsent(one, p("old"))
    new = admin.open(one)
    admin.save(one, new, revision + 2, p("after"))


def test_a_token_works_after_the_trash_and_back(admin: Author, one: int) -> None:
    token = admin.open(one)
    admin.ask("POST", "/trash", {"item": item(one)})
    admin.ask("POST", "/put-back", {"item": item(one)})
    admin.save(one, token, 1, p("on"))


def test_undo_of_an_add_after_a_save_keeps_what_was_written(admin: Author) -> None:
    piece = admin.add("New")
    token = admin.open(piece)
    revision = admin.read(piece)["revision"]
    admin.save(piece, token, revision, p("words"))
    admin.save(piece, token, revision + 1, p())
    admin.undo()
    assert admin.read(piece)["place"] == "trash"


@pytest.mark.parametrize("left", [False, True])
def test_undo_of_an_add_keeps_a_piece_that_someone_has_open(admin: Author, left: bool) -> None:
    piece = admin.add("New")
    token = admin.open(piece)
    if left:  # as a window does that is only hidden
        admin.leave(piece, token)
    revision = admin.read(piece)["revision"]
    admin.undo()
    assert admin.read(piece)["place"] == "trash"
    admin.no_save("in_trash", piece, token, revision, p("words"))
    admin.unsent(piece, p("words"))


def in_turn(
    root_engine: Engine, engine: Engine, piece_id: int, calls: list[Callable[[], Any]]
) -> list[Any]:
    """Starts them one after the other while the row is held, so that they get it in this order."""
    with ThreadPoolExecutor(len(calls)) as pool:
        with engine.connect() as holder:
            lock = text("SELECT id FROM pieces WHERE id = :id FOR UPDATE")
            assert holder.execute(lock, {"id": piece_id}).all()
            futures = []
            for number, call in enumerate(calls, start=1):
                futures.append(pool.submit(call))
                wait_for_lock_waits(root_engine, number)
            holder.rollback()
        return [future.result(timeout=30) for future in futures]


def put(author: Author, piece_id: int, body: Json) -> Callable[[], tuple[int, Any]]:
    def call() -> tuple[int, Any]:
        answer = author.http.put(f"/api/pieces/{piece_id}/text", json=body)
        return answer.status_code, answer.json()

    return call


CHANGED = (409, {"error": "changed_since"})


def test_two_saves_at_the_same_revision_at_once(
    admin: Author, one: int, engine: Engine, root_engine: Engine
) -> None:
    token = admin.open(one)
    calls = [put(admin, one, sent(token, 1, p(words))) for words in ("a", "b")]
    answers = in_turn(root_engine, engine, one, calls)
    assert sorted(status for status, _ in answers) == [200, 409]
    assert CHANGED in answers
    winner = "ab"[[status for status, _ in answers].index(200)]
    assert (written(admin.db, one), stored(admin.db, one).revision) == (doc(p(winner)), 2)
    assert len(admin.versions(one)) == 1


def test_the_same_save_twice_at_once(
    admin: Author, one: int, engine: Engine, root_engine: Engine
) -> None:
    body = sent(admin.open(one), 1, p("a"))
    first, second = in_turn(root_engine, engine, one, [put(admin, one, body)] * 2)
    assert first == second
    assert first[1]["revision"] == 2


@pytest.mark.parametrize("save_first", [True, False])
def test_a_save_racing_a_move_never_undoes_it(
    admin: Author, app: FastAPI, one: int, engine: Engine, root_engine: Engine, save_first: bool
) -> None:
    other = admin.chapter("Two", p("x"))
    token = admin.open(one)
    parts = book_text()
    edited = [p("intro, longer"), *parts[1:]]
    save = put(admin, one, sent(token, 1, *edited))
    mover = Author(app, admin.db, Role.ADMIN)
    calls: list[Callable[[], Any]] = [save, lambda: mover.move(one, A, piece_id=other)]
    answers = in_turn(root_engine, engine, one, calls if save_first else calls[::-1])
    answer = answers[0 if save_first else 1]
    assert written(admin.db, other) == doc(p("x"), *parts[1:5])  # moved, and only once
    if answer[0] == 200:
        assert written(admin.db, one) == doc(edited[0], *parts[5:])
    else:
        assert answer == CHANGED
        assert written(admin.db, one) == doc(parts[0], *parts[5:])
    assert (answer[0] == 200) is save_first


def test_a_save_racing_a_take_over(
    admin: Author, app: FastAPI, one: int, engine: Engine, root_engine: Engine
) -> None:
    token = admin.open(one)
    other = Author(app, admin.db, Role.ADMIN)

    def take() -> Json:
        body = {"device": "Tablet", "take": True}
        found: Json = other.call("POST", f"/pieces/{one}/editing", body)
        return found

    save = put(admin, one, sent(token, 1, p("a")))
    taken, saved = in_turn(root_engine, engine, one, [take, save])
    assert saved == (409, {"error": "moved_elsewhere"})
    assert taken["piece"]["text"] == doc(*book_text())
    # The other way round, whoever takes over gets what was saved.
    mine = admin.open(one, take=True)
    save = put(admin, one, sent(mine, 1, p("a")))
    saved, taken = in_turn(root_engine, engine, one, [save, take])
    assert saved[0] == 200
    assert (taken["piece"]["text"], taken["piece"]["revision"]) == (doc(p("a")), 2)


def test_two_who_open_at_once(
    admin: Author, app: FastAPI, one: int, engine: Engine, root_engine: Engine
) -> None:
    other = Author(app, admin.db, Role.ADMIN)

    def opening(who: Author) -> Callable[[], int]:
        body = {"device": "x", "take": False}
        return lambda: who.http.post(f"/api/pieces/{one}/editing", json=body).status_code

    answers = in_turn(root_engine, engine, one, [opening(admin), opening(other)])
    assert sorted(answers) == [200, 409]


def test_many_saves_at_once_lose_nothing(admin: Author, app: FastAPI, one: int) -> None:
    """Each reads, adds a line, and saves, again and again. No line may go missing."""
    others = [Author(app, admin.db, Role.ADMIN) for _ in range(3)]

    def work(number: int, who: Author) -> int:
        done = 0
        for turn in range(100):
            if done == 5:
                break
            body = {"device": "x", "take": True}
            opened = who.http.post(f"/api/pieces/{one}/editing", json=body)
            if opened.status_code != 200:  # MySQL may answer busy
                continue
            found = opened.json()
            blocks = [*found["piece"]["text"]["content"], p(f"line {number} {done}")]
            time.sleep(0.002 * (turn % 4 + number))
            revision = found["piece"]["revision"]
            done += put(who, one, sent(found["token"], revision, *blocks))()[0] == 200
        return done

    with ThreadPoolExecutor(3) as pool:
        landed = list(pool.map(work, range(3), others))
    lines = json.dumps(written(admin.db, one)).count('"line ')
    assert lines == sum(landed) >= 3


# --- versions


def test_when_a_save_keeps_the_text_before(admin: Author, one: int) -> None:
    token = admin.open(one)
    admin.save(one, token, 1, p("a"))  # the first of this token
    admin.save(one, token, 2, p("b"))
    (first,) = admin.versions(one)
    assert first == {
        "id": first["id"],
        "created_at": first["created_at"],
        "by": "Test admin",
        "words": 11,
        "reason": "writing",
        "name": None,
        "device": None,
        "from_title": None,
    }
    age_versions(admin.db, one, minutes=9)
    admin.save(one, token, 3, p("c"))
    assert len(admin.versions(one)) == 1
    age_versions(admin.db, one, minutes=1, seconds=1)
    admin.save(one, token, 4, p("d"))
    newest = admin.versions(one)[0]
    # Who wrote what is kept, not who wrote after it.
    assert (newest["words"], newest["by"]) == (1, "Test admin")
    found = admin.call("GET", f"/versions/{newest['id']}")
    assert found == newest | {"piece_id": one, "title": "One", "text": doc(p("c"))}
    again = admin.open(one, take=True)
    admin.save(one, again, 5, p("e"))
    assert reasons(admin, one) == ["writing"] * 3


CHINESE = "".join(chr(0x4E00 + (number * 37) % 5000) for number in range(3000))
HOUR = [p("word " * 250) for _ in range(4)]


def kept_texts(author: Author, piece_id: int) -> list[Any]:
    """The texts of all versions, newest first."""
    ids = [version["id"] for version in author.versions(piece_id)]
    return [author.call("GET", f"/versions/{version_id}")["text"] for version_id in ids]


@pytest.mark.parametrize(
    ("large", "after"),
    [
        (HOUR, [[p()]]),
        (HOUR, [[p("other " * 1000)]]),  # as many other words, pasted over it
        ([p("word " * 99)], [[p()]]),
        ([p("word " * 45)], [[p()]]),
        ([p(CHINESE)], [[p()]]),
        ([p(CHINESE)], [[p(CHINESE[::-1])]]),
        ([p("word " * 1000)], [[p("word " * left)] for left in range(960, 0, -40)] + [[p()]]),
        ([p("word " * 1000)], [[p("word " * left)] for left in range(995, 900, -5)]),
        ([p(CHINESE)], [[p(CHINESE[:left])] for left in range(2990, 2900, -10)]),
    ],
)
def test_what_arrived_at_once_is_in_a_version_before_it_goes(
    admin: Author, one: int, large: list[Json], after: list[list[Json]]
) -> None:
    """An hour written offline is one save, and the last version may be a minute old. However
    it goes after that, it must not be gone."""
    token = admin.open(one)
    admin.save(one, token, 1, p("a"))
    admin.save(one, token, 2, *large)
    for revision, blocks in enumerate(after, start=3):
        admin.save(one, token, revision, *blocks)
    assert kept_texts(admin, one) == [doc(*large), doc(*book_text())]


@pytest.mark.parametrize("chinese", [False, True])
@pytest.mark.parametrize(
    ("vocabulary", "size", "bit"),
    [(2_000, 6_000, 45), (2_000, 2_500, 45), (2_000, 6_000, 6_000), (230, 15_000, 15_000)],
)
def test_an_earlier_text_does_not_stand_in_for_a_new_one(
    admin: Author, one: int, vocabulary: int, size: int, bit: int, chinese: bool
) -> None:
    """A chapter is cleared, which keeps it, and begun again on the same subject."""
    earlier, new = (
        a_text(seed, length, chinese=chinese, vocabulary=vocabulary)
        for seed, length in ((2, 28_000 if vocabulary > 230 else 90_000), (3, size))
    )
    token = admin.open(one)
    admin.save(one, token, 1, p(earlier))
    admin.save(one, token, 2, p())
    admin.save(one, token, 3, p(new))
    for revision, end in enumerate(range(len(new) - bit, len(new) - 5 * bit, -bit), start=4):
        admin.save(one, token, revision, p(new[:end]) if end > 0 else p())
        if end <= 0:
            break
    assert doc(p(new)) in kept_texts(admin, one)


def test_what_is_pasted_over_what_was_pasted_is_kept_too(admin: Author, one: int) -> None:
    token = admin.open(one)
    texts = [[p(f"{word} " * 500)] for word in ("one", "two", "six", "ten")]
    for revision, blocks in enumerate(texts, start=1):
        admin.save(one, token, revision, *blocks)
    assert kept_texts(admin, one) == [doc(*blocks) for blocks in texts[2::-1]] + [doc(*book_text())]


@pytest.mark.parametrize("chinese", [False, True])
def test_writing_with_small_corrections_does_not_fill_the_list(
    admin: Author, one: int, chinese: bool
) -> None:
    token, revision, words = admin.open(one), 1, ""
    for turn in range(60):
        new = CHINESE[turn * 20 : turn * 20 + 20] if chinese else f"line {turn} has some words. "
        words = words[:-4] + new if turn % 2 else words + new
        if turn % 7 == 6:  # and one further up
            words = words[:30] + words[33:]
        revision = admin.save(one, token, revision, p("before"), p(words), p("after"))["revision"]
    assert len(admin.versions(one)) <= 2


def test_replacing_sentences_makes_a_version_only_now_and_then(admin: Author, one: int) -> None:
    """Ten minutes of it, a sentence every 20 seconds."""
    rng = random.Random(7)
    lines = [a_text(seed, 600, vocabulary=2_000) for seed in range(20)]
    token = admin.open(one)
    admin.save(one, token, 1, *map(p, lines))
    for revision in range(2, 32):
        line = rng.randrange(len(lines))
        sentences = lines[line].split(". ")
        sentences[rng.randrange(len(sentences))] = a_text(revision + 50, 40, vocabulary=2_000)[:-2]
        lines[line] = ". ".join(sentences)
        admin.save(one, token, revision, *map(p, lines))
    # Two are the first of the token, and the large text before its first change.
    assert len(admin.versions(one)) <= 2 + 6


def test_unsent_words_do_not_put_off_the_next_version(admin: Author, one: int) -> None:
    token = admin.open(one)
    admin.save(one, token, 1, p("a"))
    age_versions(admin.db, one, minutes=11)
    admin.unsent(one, p("other"))
    admin.save(one, token, 2, p("b"))
    assert reasons(admin, one) == ["writing", "unsent", "writing"]


def test_a_clock_that_went_back_does_not_stop_versions(admin: Author, one: int) -> None:
    token = admin.open(one)
    admin.save(one, token, 1, p("a"))
    age_versions(admin.db, one, hours=-5)
    admin.save(one, token, 2, p("b"))
    assert len(admin.versions(one)) == 2


def test_unsent_words_are_kept_wherever_the_piece_is_open(
    admin: Author, helper: Author, one: int
) -> None:
    admin.open(one)
    before = admin.read(one)
    kept = helper.unsent(one, p("lost and found"))
    assert (kept["reason"], kept["by"], kept["words"]) == ("unsent", "Test contributor", 3)
    assert helper.unsent(one, p("lost and found")) == kept  # sent again
    after = admin.read(one)
    before["editing"] = after["editing"] = None
    assert after == before
    # The same words from someone else are kept. One's own are not kept again, also when two
    # windows send theirs in turn.
    admin.unsent(one, p("lost and found"))
    other = helper.unsent(one, p("not the same"))
    for _ in range(2):
        assert helper.unsent(one, p("lost and found")) == kept
        assert helper.unsent(one, p("not the same")) == other
    assert reasons(admin, one) == ["unsent"] * 3
    assert admin.call("GET", f"/versions/{kept['id']}")["text"] == doc(p("lost and found"))


@pytest.mark.parametrize("how", ["combine", "undo"])
def test_versions_of_a_piece_that_went_into_another(admin: Author, one: int, how: str) -> None:
    """They are listed with the one that has its words now, unsent words among them."""
    if how == "combine":
        other = admin.chapter("Two", p("x"))
    else:
        body = {"item": item(one), "split_before": C}
        other = admin.ask("POST", "/reshape", body)["body"][1]["id"]
    kept = admin.unsent(other, p("an hour of words"))
    assert kept["from_title"] is None
    if how == "combine":
        admin.ask("POST", "/reshape", {"item": item(other), "combine_with_previous": True})
        title = "Two"
    else:
        admin.undo()
        title = "Second"
    admin.refuse("not_found", "GET", f"/pieces/{other}/versions")
    assert kept | {"from_title": title} in admin.versions(one)
    own = [version for version in admin.versions(one) if version["reason"] == "outline"]
    assert own and all(version["from_title"] is None for version in own)
    path = f"/versions/{kept['id']}"
    found = admin.call("GET", path)
    assert (found["piece_id"], found["text"]) == (one, doc(p("an hour of words")))
    assert (found["title"], found["from_title"]) == (title, title)
    assert admin.call("PATCH", path, {"name": "Mine"})["name"] == "Mine"
    now = stored(admin.db, one).text
    admin.refuse("not_possible", "POST", f"/pieces/{one}/restore", {"version_id": kept["id"]})
    assert stored(admin.db, one).text == now
    admin.ask("POST", "/trash", {"item": item(one)})
    assert admin.call("GET", path)["piece_id"] == one
    admin.refuse("in_trash", "PATCH", path, {"name": "x"})


def test_versions_go_where_their_section_goes(admin: Author, one: int) -> None:
    two, three = admin.chapter("Two", p("x")), admin.chapter("Three", p("z"))
    kept = admin.unsent(two, p("an hour of words"))
    outline = admin.ask("POST", "/reshape", {"item": item(two), "combine_with_previous": True})
    section = outline["body"][0]["sections"][-1]["id"]
    admin.move(one, section, piece_id=three)
    listed = kept | {"from_title": "Two"}
    assert listed not in admin.versions(one)
    assert listed in admin.versions(three)
    admin.ask("POST", "/trash", {"item": item(one)})
    admin.ask("DELETE", f"/trash/{one}")
    assert listed in admin.versions(three)


def combined(admin: Author, one: int, *blocks: Json) -> tuple[int, str, Json]:
    """A piece that went into another, the heading it is under there, and a version of it."""
    two = admin.chapter("Two", *blocks)
    kept = admin.unsent(two, p("an hour of words"))
    outline = admin.ask("POST", "/reshape", {"item": item(two), "combine_with_previous": True})
    entry = next(entry for entry in outline["body"] if entry["id"] == one)
    return two, entry["sections"][-1]["id"], kept | {"from_title": "Two"}


@pytest.mark.parametrize("who", ["admin", "helper"])
def test_unsent_words_for_a_piece_that_was_combined_meanwhile(
    admin: Author, helper: Author, one: int, who: str
) -> None:
    author = admin if who == "admin" else helper
    two = admin.chapter("Two", p("x"))
    token = author.open(two)
    admin.ask("POST", "/reshape", {"item": item(two), "combine_with_previous": True})
    author.no_save("not_found", two, token, 1, p("x, and an hour"))
    author.no_open("not_found", two)
    kept = author.unsent(two, p("x, and an hour"))
    assert kept["from_title"] == "Two"
    body = {"text": doc(p("x, and an hour")), "reason": "unsent"}
    assert author.call("POST", f"/pieces/{two}/versions", body) == kept | {"piece_id": one}
    assert author.unsent(two, p("x, and an hour")) == kept  # sent again
    assert kept in author.versions(one)
    found = author.call("GET", f"/versions/{kept['id']}")
    assert (found["piece_id"], found["text"]) == (one, doc(p("x, and an hour")))
    assert stored(admin.db, two).text == doc(p("x"))
    admin.undo()
    assert author.versions(two) == [kept | {"from_title": None}]
    assert kept["id"] not in [version["id"] for version in author.versions(one)]


def test_unsent_words_for_a_combined_piece_go_by_the_piece_that_has_it(
    admin: Author, app: FastAPI, one: int
) -> None:
    two, _, _ = combined(admin, one, p("x"))
    reviewer = Author(app, admin.db, Role.REVIEWER)
    body = {"text": doc(p("late")), "reason": "unsent"}
    reviewer.refuse("not_allowed", "POST", f"/pieces/{two}/versions", body)
    admin.ask("POST", "/trash", {"item": item(one)})
    kept = admin.unsent(two, p("late"))  # as for any piece in the trash
    assert kept in admin.versions(one)
    stored(admin.db, one).trashed_at = datetime.now(UTC) - timedelta(days=31)
    admin.db.commit()
    admin.refuse("not_found", "POST", f"/pieces/{two}/versions", body)


def test_unsent_words_racing_a_combine(
    admin: Author, app: FastAPI, one: int, engine: Engine, root_engine: Engine
) -> None:
    two = admin.chapter("Two", p("x"))
    other = Author(app, admin.db, Role.ADMIN)
    combine = lambda: other.ask(  # noqa: E731
        "POST", "/reshape", {"item": item(two), "combine_with_previous": True}
    )
    in_turn(root_engine, engine, two, [combine, lambda: admin.unsent(two, p("late"))])
    assert [version["from_title"] for version in admin.versions(one)].count("Two") == 1


def follows(admin: Author, one: int, two: int, kept: Json, moved: str) -> None:
    """The section that has the words of `two` goes to a third chapter, and `one` for good."""
    three = admin.chapter("Three", h(1, "t" * 12), p("z"))
    admin.move(one, moved, piece_id=three)
    assert kept in admin.versions(three)
    admin.ask("POST", "/trash", {"item": item(one)})
    admin.ask("DELETE", f"/trash/{one}")
    assert kept in admin.versions(three)
    assert two in everything(admin.db)


def anchor(admin: Author, piece_id: int) -> Any:
    return (stored(admin.db, piece_id).came_from or {}).get("heading")


@pytest.mark.parametrize("undone", [False, True])
def test_versions_stay_with_a_topic_that_becomes_text(
    admin: Author, helper: Author, one: int, undone: bool
) -> None:
    two, section, kept = combined(admin, one, p("x"))
    reshape = {"item": item(one, section), "combine_with_previous": True}
    helper.ask("POST", "/reshape", reshape)  # a topic of Second, after Last topic
    assert anchor(admin, two) == section
    folded = helper.ask("POST", "/reshape", reshape)
    assert section not in json.dumps(folded["body"])
    assert anchor(admin, two) == "d" * 12
    if undone:
        helper.undo()
        assert anchor(admin, two) == section
        follows(admin, one, two, kept, section)
    else:
        follows(admin, one, two, kept, C)


def test_versions_go_back_with_the_piece_they_are_within(admin: Author, one: int) -> None:
    """Undoing takes the headings out of the text again, but not from those that leave with it."""
    first = admin.chapter("First", p("f"), before=one)
    two, section, kept = combined(admin, one, p("x"))
    admin.ask("POST", "/reshape", {"item": item(one), "combine_with_previous": True})
    assert kept in admin.versions(first)
    admin.undo()
    assert anchor(admin, two) == section
    assert kept in admin.versions(one)
    assert kept not in admin.versions(first)


@pytest.mark.parametrize("how", ["save", "restore"])
def test_versions_stay_when_a_heading_goes_from_the_text(admin: Author, one: int, how: str) -> None:
    two, section, kept = combined(admin, one, p("x"))
    now = (stored(admin.db, one).text or {})["content"]
    without = [b for b in now if b.get("attrs", {}).get("id") != section]
    if how == "save":
        admin.save(one, admin.open(one), 2, *without)
    else:
        first = next(v for v in admin.versions(one) if v["reason"] == "outline")
        admin.restore(one, first["id"])
    assert anchor(admin, two) == D
    follows(admin, one, two, kept, C)


def test_versions_stay_with_the_piece_when_no_heading_is_left(admin: Author, one: int) -> None:
    two, _, kept = combined(admin, one, p("x"))
    admin.save(one, admin.open(one), 2, p("all in one"))
    assert anchor(admin, two) is None
    assert kept in admin.versions(one)
    before = admin.versions(one)
    admin.undo_refused("changed_since")
    assert admin.versions(one) == before


def test_undo_of_a_move_after_a_save_took_the_heading(admin: Author, one: int) -> None:
    """The move is undone by ids. The versions go back with the words, not to a heading that
    is gone."""
    two, section, kept = combined(admin, one, p("x"))
    admin.ask("POST", "/reshape", {"item": item(one, section), "into": "topic"})
    three = admin.chapter("Three", h(1, "t" * 12), p("z"))
    admin.move(one, C, piece_id=three)
    now = (stored(admin.db, three).text or {})["content"]
    without = [b for b in now if b.get("attrs", {}).get("id") != section]
    admin.save(three, admin.open(three), 2, *without)
    assert anchor(admin, two) == D
    admin.undo()
    assert anchor(admin, two) == D
    assert kept in admin.versions(one)
    assert kept not in admin.versions(three)


@pytest.mark.parametrize("beside", ["new id", "same id"])
def test_no_undo_of_a_move_that_doubles_what_a_restore_brought_back(
    admin: Author, one: int, beside: str
) -> None:
    """The section is in its old chapter again already, and undoing would put it there twice."""
    own = [h(1, C, "Mine"), p("mine")] if beside == "new id" else []
    three = admin.chapter("Three", p("z"), *own)
    admin.move(one, C, piece_id=three)
    before = next(kept for kept in admin.versions(one) if kept["reason"] == "outline")
    admin.restore(one, before["id"])
    now = [stored(admin.db, piece).text for piece in (one, three)]
    admin.undo_refused("changed_since")
    assert [stored(admin.db, piece).text for piece in (one, three)] == now


def test_undo_of_a_move_after_the_heading_went_and_came_back(admin: Author, one: int) -> None:
    """A save took it, so the versions stayed where they were, and another brought it again."""
    two, section, kept = combined(admin, one, p("x"))
    three = admin.chapter("Three", p("z"))
    admin.move(one, section, piece_id=three)
    now = (stored(admin.db, three).text or {})["content"]
    token = admin.open(three)
    revision = admin.save(three, token, 2, p("z"))["revision"]
    assert anchor(admin, two) is None
    admin.save(three, token, revision, *now, p("more"))
    admin.undo()
    assert anchor(admin, two) == section
    assert kept in admin.versions(one)
    assert kept not in admin.versions(three)


@pytest.mark.parametrize("how", ["head came back", "taken out"])
def test_undo_of_a_move_when_the_heading_is_not_in_the_section(
    admin: Author, one: int, how: str
) -> None:
    """The versions go back with the section that they came with. But if their own heading was only
    put elsewhere in the text, they stay with that."""
    two, section, kept = combined(admin, one, p("x"))
    admin.ask("POST", "/reshape", {"item": item(one, section), "into": "topic"})
    three = admin.chapter("Three", p("z"), h(1, "t" * 12, "T"))
    admin.move(one, C, piece_id=three)
    now = (stored(admin.db, three).text or {})["content"]
    own = [b for b in now if b.get("attrs", {}).get("id") == section]
    rest = [b for b in now if b not in own]
    token = admin.open(three)
    if how == "taken out":  # to be a topic of T, above the section
        at = rest.index(next(b for b in rest if b.get("attrs", {}).get("id") == C))
        admin.save(three, token, 2, *rest[:at], *own, *rest[at:])
        spot, holder = section, three
    else:
        revision = admin.save(three, token, 2, p("z"))["revision"]
        head = [b for b in rest if b.get("attrs", {}).get("id") == C]
        admin.save(three, token, revision, p("z"), *head)
        assert anchor(admin, two) is None
        spot, holder = C, one
    admin.undo()
    assert C in json.dumps(stored(admin.db, one).text)
    assert anchor(admin, two) == spot
    assert kept in admin.versions(holder)


def test_a_save_that_takes_a_heading_racing_a_move(
    admin: Author, app: FastAPI, one: int, engine: Engine, root_engine: Engine
) -> None:
    """It has more than one piece to change then, and must not meet the outline halfway."""
    two, section, kept = combined(admin, one, p("x"))
    three = admin.chapter("Three", p("z"))
    token = admin.open(one)
    revision = stored(admin.db, one).revision
    now = (stored(admin.db, one).text or {})["content"]
    without = [b for b in now if b.get("attrs", {}).get("id") != section]
    other = Author(app, admin.db, Role.ADMIN)
    save = put(admin, one, sent(token, revision, *without))
    move = lambda: other.move(one, C, piece_id=three)  # noqa: E731
    saved, _ = in_turn(root_engine, engine, one, [save, move])
    if saved[0] == 200:  # its words, if any are left, are at the end of the section that moved
        assert (anchor(admin, two), kept in admin.versions(three)) == (D, True)
    else:
        assert (anchor(admin, two), kept in admin.versions(one)) == (section, True)


@pytest.mark.parametrize("how", ["open", "left", "ended", "trashed"])
@pytest.mark.parametrize("cut", ["split", "loose"])
def test_undo_of_a_split_keeps_a_place_for_unsent_words(
    admin: Author, helper: Author, one: int, how: str, cut: str
) -> None:
    before = written(admin.db, one)
    body = {"split_before": C} if cut == "split" else {"into": "loose"}
    what = item(one) if cut == "split" else item(one, C)
    known = everything(admin.db).keys()
    admin.ask("POST", "/reshape", {"item": what, **body})
    (made,) = everything(admin.db).keys() - known
    token = helper.open(made)
    if how == "left":
        helper.leave(made, token)
    elif how == "ended":  # by a change to its text, which is then undone too
        admin.ask("PATCH", "/items", {"item": item(made, D), "title": "Other"})
        admin.undo()
    elif how == "trashed":
        admin.ask("POST", "/trash", {"item": item(made)})
        admin.undo()
    admin.undo()
    assert written(admin.db, one) == before
    helper.no_save("not_found", made, token, 1, p("an hour of words"))
    kept = helper.unsent(made, p("an hour of words"))
    assert kept["from_title"] == "Second"
    assert kept in admin.versions(one)
    assert anchor(admin, made) == C


def test_undo_of_a_split_that_nobody_opened_leaves_nothing(admin: Author, one: int) -> None:
    admin.ask("POST", "/reshape", {"item": item(one), "split_before": C})
    admin.undo()
    assert everything(admin.db).keys() == {one}


def made_by(admin: Author, path: str, body: Json) -> int:
    known = everything(admin.db).keys()
    admin.ask("POST", path, body)
    (made,) = everything(admin.db).keys() - known
    return made


def test_undo_of_a_split_of_a_split_keeps_the_unsent_words(admin: Author, one: int) -> None:
    before = written(admin.db, one)
    second = made_by(admin, "/reshape", {"item": item(one), "split_before": A})
    third = made_by(admin, "/reshape", {"item": item(second), "split_before": C})
    admin.open(third)
    admin.undo()
    kept = admin.unsent(third, p("an hour of words"))
    assert kept in admin.versions(second)
    admin.undo()
    assert written(admin.db, one) == before
    assert everything(admin.db).keys() == {one, third}
    assert kept in admin.versions(one)
    assert admin.call("GET", f"/versions/{kept['id']}")["piece_id"] == one
    assert anchor(admin, third) == C
    assert admin.unsent(third, p("and more"))["from_title"] == "Second"


@pytest.mark.parametrize("same_id", [False, True])
def test_undo_of_a_move_takes_back_what_was_hidden_since(
    admin: Author, one: int, same_id: bool
) -> None:
    """Also when the heading had another id there, because its own was taken."""
    two = admin.chapter("Two", p("x"), *([h(1, C, "Copy")] if same_id else []))
    entry = next(e for e in admin.move(one, C, piece_id=two)["body"] if e["id"] == two)
    section = entry["sections"][-1]["id"]
    assert (section == C) != same_id
    loose = made_by(admin, "/reshape", {"item": item(two, section), "into": "loose"})
    admin.open(loose)
    admin.undo()
    kept = admin.unsent(loose, p("an hour of words"))
    assert kept in admin.versions(two)
    admin.undo()
    assert kept in admin.versions(one)
    assert kept not in admin.versions(two)
    assert anchor(admin, loose) == C


def test_a_version_as_a_loose_piece(admin: Author, helper: Author, one: int) -> None:
    kept = admin.unsent(one, h(1, A, "Lost"), p("and found"))
    path = f"/versions/{kept['id']}/as-loose-piece"
    helper.refuse("not_allowed", "POST", path)
    admin.refuse("not_found", "POST", "/versions/999/as-loose-piece")
    before = admin.outline()
    answer = admin.call("POST", path)
    (made,) = answer["outline"]["loose"]
    assert answer["piece_id"] == made["id"]
    assert (made["title"], made["kind"], made["words"]) == ("One", "page", 3)
    assert answer["outline"]["made"] == {"piece_id": made["id"], "heading_id": None}
    assert {**answer["outline"], "made": None} == admin.outline()
    assert answer["outline"]["can_undo"]["code"] == "add"
    lost, found = (stored(admin.db, made["id"]).text or {})["content"]
    assert (lost["content"], found) == (h(1, A, "Lost")["content"], p("and found"))
    undone = admin.undo()
    assert undone["loose"] == before["loose"] == []
    assert [entry["id"] for entry in undone["trash"]] == [made["id"]]
    # From one whose piece went into another, or is in the trash.
    first = admin.chapter("First", p("f"), before=one)
    admin.ask("POST", "/reshape", {"item": item(one), "combine_with_previous": True})
    admin.call("POST", path)
    admin.ask("POST", "/trash", {"item": item(first)})
    assert len(admin.call("POST", path)["outline"]["loose"]) == 2


@pytest.mark.parametrize("how", ["delete", "expire"])
def test_undoing_a_loose_piece_never_loses_its_words(admin: Author, one: int, how: str) -> None:
    """The version it was made from may be gone by then."""
    kept = admin.unsent(one, p("an hour of words"))
    admin.ask("POST", "/trash", {"item": item(one)})
    made = admin.call("POST", f"/versions/{kept['id']}/as-loose-piece")["piece_id"]
    if how == "delete":
        admin.ask("DELETE", f"/trash/{one}")
    else:
        stored(admin.db, one).trashed_at = datetime.now(UTC) - timedelta(days=31)
        admin.db.commit()
        admin.outline()
    outline = admin.undo()
    assert [entry["id"] for entry in outline["trash"]] == [made]
    assert stored(admin.db, made).text == doc(p("an hour of words"))
    outline = admin.ask("POST", "/put-back", {"item": item(made)})
    assert [entry["id"] for entry in outline["loose"]] == [made]


def test_a_loose_piece_shares_no_marks_with_its_source(admin: Author) -> None:
    source = admin.chapter("One", h(1, A), p("a", stop("1" * 12, "why")))
    kept = admin.call("POST", f"/pieces/{source}/versions", {"name": "x"})
    made = admin.call("POST", f"/versions/{kept['id']}/as-loose-piece")["piece_id"]
    text_there = stored(admin.db, made).text or {}
    assert text_there["content"][0]["attrs"]["id"] != A
    outline = admin.move(made, piece_id=source)
    assert outline["body"][0]["come_back"] == 2


def test_versions_know_their_device(admin: Author, one: int) -> None:
    token = admin.open(one, device="Tablet")
    admin.save(one, token, 1, p("1"))
    age_versions(admin.db, one, minutes=11)
    admin.save(one, token, 2, p("2"))
    # The first holds what was there before the tablet came, so it is not the tablet's.
    assert [version["device"] for version in admin.versions(one)] == ["Tablet", None]
    body = {"text": doc(p("3")), "reason": "unsent"}
    path = f"/pieces/{one}/versions"
    assert admin.call("POST", path, body | {"device": " Pho\tne\x07 "})["device"] == "Pho ne"
    assert admin.call("POST", path, {"name": "x", "device": "y" * 90})["device"] == "y" * 80
    assert admin.call("POST", path, {"name": "y"})["device"] is None
    admin.refuse("invalid_request", "POST", path, {"device": "Phone"})
    assert admin.versions(one)[2]["device"] == "Pho ne"
    assert admin.call("GET", f"/versions/{admin.versions(one)[2]['id']}")["device"] == "Pho ne"


def test_undoing_a_split_that_was_written_in_and_restored_keeps_the_writing(
    admin: Author, one: int
) -> None:
    body = {"item": item(one), "split_before": C}
    made = admin.ask("POST", "/reshape", body)["body"][1]["id"]
    revision, token = admin.read(made)["revision"], admin.open(made)
    first = stored(admin.db, made).text
    admin.save(made, token, revision, p("an hour of words"))
    start = admin.versions(made)[-1]
    admin.restore(made, start["id"], token=token)
    assert stored(admin.db, made).text == first
    admin.undo()
    assert stored(admin.db, one).text == doc(*book_text())
    listed = {version["id"] for version in admin.versions(one)}
    found = [admin.call("GET", f"/versions/{version_id}") for version_id in listed]
    (hour,) = [version for version in found if version["text"] == doc(p("an hour of words"))]
    assert (hour["reason"], hour["piece_id"], hour["from_title"]) == ("restore", one, "Second")


def test_naming_the_present_text_again_is_the_same_version(admin: Author, one: int) -> None:
    path = f"/pieces/{one}/versions"
    named = admin.call("POST", path, {"name": "Draft"})
    assert admin.call("POST", path, {"name": "Draft"}) == named
    others = [admin.call("POST", path, {"name": name})["id"] for name in ("draft", "Dr\u00e4ft")]
    admin.save(one, admin.open(one), 1, p("x"))
    others.append(admin.call("POST", path, {"name": "Draft"})["id"])
    assert len({named["id"], *others}) == 4
    admin.ask("PATCH", "/items", {"item": item(one), "title": "Uno"})
    assert admin.call("POST", path, {"name": "Draft"})["id"] not in others


def test_names(admin: Author, helper: Author, one: int) -> None:
    named = admin.call("POST", f"/pieces/{one}/versions", {"name": " Before the cut "})
    assert named.pop("piece_id") == one
    assert (named["reason"], named["name"]) == ("named", "Before the cut")
    found = admin.call("GET", f"/versions/{named['id']}")
    assert (found["text"], found["words"]) == (doc(*book_text()), 11)
    path = f"/versions/{named['id']}"
    renamed = helper.call("PATCH", path, {"name": "\u05d1 " + "x" * 118})
    assert renamed == named | {"name": "\u05d1 " + "x" * 118}
    assert helper.call("PATCH", path, {"name": None})["name"] is None
    assert reasons(admin, one) == ["named"]
    for bad in ("", " ", "x" * 121, "a\nb"):
        admin.refuse("bad_name", "PATCH", path, {"name": bad})
        admin.refuse("bad_name", "POST", f"/pieces/{one}/versions", {"name": bad})


def test_lists_do_not_load_texts(admin: Author, app: FastAPI, one: int) -> None:
    admin.unsent(one, p("x"))
    asked: list[str] = []

    @event.listens_for(app.state.engine, "before_cursor_execute")
    def note(_c: Any, _u: Any, statement: str, *_: Any) -> None:
        asked.append(statement)

    admin.versions(one)
    assert any("piece_versions" in statement for statement in asked)
    assert not any(".text" in statement for statement in asked)


# --- thinning


def add_versions(
    db: Session, piece_id: int, times: list[datetime], reason: VersionReason, name: str | None
) -> None:
    db.rollback()
    for at in times:
        db.add(
            PieceVersion(
                piece_id=piece_id, revision=1, title="One", text=EMPTY, words=0,
                created_at=at, created_by=None, reason=reason, name=name,
            )
        )  # fmt: skip
    db.commit()


def times_of(db: Session, piece_id: int, reason: VersionReason) -> list[datetime]:
    db.rollback()
    found = select(PieceVersion.created_at).where(
        PieceVersion.piece_id == piece_id, PieceVersion.reason == reason
    )
    return sorted(db.scalars(found))


def at(day: date, hour: int, minute: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=UTC)


def test_old_versions_thin_to_the_last_of_each_day(admin: Author, one: int) -> None:
    db = admin.db
    today = datetime.now(UTC).date()
    old, older, recent = (today - timedelta(days=days) for days in (31, 40, 29))
    writing = [
        *[at(older, hour) for hour in (0, 9, 23)],
        *[at(old, 8), at(old, 23, 59)],
        *[at(recent, 0), at(recent, 1)],
    ]
    add_versions(db, one, writing, VersionReason.WRITING, None)
    named = [at(older, 7)]
    add_versions(db, one, named, VersionReason.WRITING, "Kept")
    for reason in set(VersionReason) - {VersionReason.WRITING}:
        add_versions(db, one, [at(older, 1), at(older, 2)], reason, None)
    other = admin.chapter("Two", p("x"))
    add_versions(db, other, writing, VersionReason.WRITING, None)

    token = admin.open(one)
    admin.save(one, token, 1, p("a"))
    left = times_of(db, one, VersionReason.WRITING)
    expected = [at(older, 7), at(older, 23), at(old, 23, 59), at(recent, 0), at(recent, 1)]
    assert left[:-1] == expected
    for reason in set(VersionReason) - {VersionReason.WRITING}:
        assert times_of(db, one, reason) == [at(older, 1), at(older, 2)]
    assert times_of(db, other, VersionReason.WRITING) == writing

    # Once a day is enough.
    more = [at(older, 11), at(older, 12)]
    add_versions(db, one, more, VersionReason.WRITING, None)
    admin.save(one, admin.open(one, take=True), 2, p("b"))
    assert set(more) <= set(times_of(db, one, VersionReason.WRITING))
    # The next day, as if today's had been made yesterday.
    db.execute(
        update(PieceVersion)
        .where(PieceVersion.piece_id == one, PieceVersion.created_at >= at(today, 0))
        .values(created_at=at(today - timedelta(days=1), 12))
    )
    db.commit()
    admin.save(one, admin.open(one, take=True), 3, p("c"))
    assert not set(more) & set(times_of(db, one, VersionReason.WRITING))


# --- restoring


def test_restoring(admin: Author, one: int) -> None:
    token = admin.open(one)
    admin.save(one, token, 1, p("now"))
    (old,) = admin.versions(one)
    admin.ask("PATCH", "/items", {"item": item(one), "title": "Uno"})
    # From the window that has it open, which goes on with its token.
    found = admin.restore(one, old["id"], token=token)
    assert (found["text"], found["words"]) == (doc(*book_text()), 11)
    assert (found["revision"], found["title"]) == (3, "Uno")
    assert found["editing"]["mine"] is True
    kept = admin.versions(one)[0]
    assert (kept["reason"], kept["by"], kept["words"]) == ("restore", "Test admin", 1)
    assert found["kept"] == kept  # so that the way back can be named
    now = admin.call("GET", f"/versions/{kept['id']}")
    assert (now["text"], now["title"]) == (doc(p("now")), "Uno")
    admin.no_save("changed_since", one, token, 2, p("old window"))
    # Again, as after a lost answer: nothing more happens.
    again = admin.restore(one, old["id"], token=token)
    assert (again["revision"], again["kept"]) == (3, None)
    assert len(admin.versions(one)) == 2
    # The title too, if asked.
    assert admin.restore(one, old["id"], token=token, title=True)["title"] == "One"
    assert admin.read(one)["revision"] == 3
    admin.save(one, token, 3, p("on"))
    # And the way back is in the list.
    assert admin.restore(one, kept["id"], token=token)["text"] == doc(p("now"))


def test_restoring_a_version_with_notes(admin: Author, one: int) -> None:
    page = {"type": "page", "value": "12"}
    line = p("a", footnote(source(7, locator=page), " and so"), "b", needs(note="Ask Ann"))
    token = admin.open(one)
    admin.save(one, token, 1, line)
    kept = admin.call("POST", f"/pieces/{one}/versions", {"name": "x"})
    admin.save(one, token, 2, p("nothing"))
    assert admin.restore(one, kept["id"], token=token)["text"] == doc(line)
    # Beside the chapter it is a copy, whose notes are its own.
    made = admin.call("POST", f"/versions/{kept['id']}/as-loose-piece")["piece_id"]
    first, second = ((stored(admin.db, key).text or {})["content"][0] for key in (one, made))
    for old, new in ((1, 1), (3, 3)):
        before, after = first["content"][old]["attrs"], second["content"][new]["attrs"]
        assert before["id"] != after["id"]
        assert before | {"id": ""} == after | {"id": ""}


def test_two_notes_with_one_id_are_not_saved(admin: Author, one: int) -> None:
    token = admin.open(one)
    body = sent(token, 1, p(footnote("a"), footnote("a")))
    admin.refuse("bad_text", "PUT", f"/pieces/{one}/text", body)
    assert stored(admin.db, one).revision == 1


def test_tags_are_saved_kept_and_restored(admin: Author, one: int) -> None:
    note = footnote(words("See ", words_of("Avery", tag("2" * 12, listed=False))))
    line = p(words_of("Avery", tag(), tag("1" * 12, 2**53 - 1, "the mill")), " came.", note)
    plain = p("Avery came.", footnote("See Avery"))
    token = admin.open(one)
    admin.save(one, token, 1, plain)
    # That there is no such record is no reason to refuse it.
    assert admin.save(one, token, 2, line)["words"] == 2
    assert admin.read(one)["text"] == doc(line)
    kept = admin.call("POST", f"/pieces/{one}/versions", {"name": "x"})
    admin.save(one, token, 3, plain)
    assert admin.restore(one, kept["id"], token=token)["text"] == doc(line)
    # Beside the chapter it is a copy, whose tags are its own.
    made = admin.call("POST", f"/versions/{kept['id']}/as-loose-piece")["piece_id"]
    found = {each["piece_id"]: each["tags"] for each in admin.call("GET", "/tags")["pieces"]}
    first, second = found[one], found[made]
    assert len(first) == len(second) == 3
    assert {each["id"] for each in first}.isdisjoint(each["id"] for each in second)
    for tags in (first, second):
        for each in tags:
            each["id"] = each["note_id"] = ""
    assert first == second


def test_a_tag_that_says_two_things_is_not_saved(admin: Author, one: int) -> None:
    token = admin.open(one)
    for other in (tag(subject_id=13), tag(sub="x"), tag(listed=False)):
        body = sent(token, 1, p(words_of("a", tag())), p(words_of("b", other)))
        admin.refuse("bad_text", "PUT", f"/pieces/{one}/text", body)
    assert stored(admin.db, one).revision == 1


def test_only_taking_tags_off_fills_no_list(admin: Author, one: int) -> None:
    lines = [p(words_of(f"The mill {n}", tag(f"{n:012d}"))) for n in range(200)]
    token = admin.open(one)
    admin.save(one, token, 1, p("a"))
    admin.save(one, token, 2, *lines)
    before = len(admin.versions(one))
    admin.save(one, token, 3, *(p(f"The mill {n}") for n in range(200)))
    assert len(admin.versions(one)) == before


def test_restoring_what_is_open_elsewhere(admin: Author, helper: Author, one: int) -> None:
    token = admin.open(one)
    admin.save(one, token, 1, p("now"))
    (old,) = admin.versions(one)
    body = {"version_id": old["id"]}
    path = f"/pieces/{one}/restore"
    admin.refuse("open_elsewhere", "POST", path, body)
    admin.refuse("open_elsewhere", "POST", path, body | {"token": "1.x"})
    assert written(admin.db, one) == doc(p("now"))
    assert admin.restore(one, old["id"], take=True)["editing"] is None
    admin.no_save("changed_since", one, token, 2, p("late"))
    other = admin.chapter("Two", p("x"))
    admin.refuse("not_found", "POST", f"/pieces/{other}/restore", body)
    assert admin.outline()["can_undo"]["code"] == "add"  # it is no step of the outline


def test_photos_that_are_not_there_stand_in_the_way_of_nothing(admin: Author, one: int) -> None:
    """There is no photo at all here. Whether there is one is never asked."""

    def shown(piece_id: int) -> list[int]:
        return [placed.photo_id for placed in photos(written(admin.db, piece_id))]

    token = admin.open(one)
    before = [photo(1), h(1, A, "First"), photo(2, "k" * 12), h(1, B, "Second"), photo(3, "l" * 12)]
    saved = admin.save(one, token, 1, *before)
    assert (saved["revision"], saved["words"]) == (2, 2)
    # A chapter with only a photo is a text like any other.
    other = admin.chapter("Two", photo(9))
    assert admin.read(other)["text"] == doc(photo(9))
    # The place in the other chapter has the same id, and gets another where they meet.
    admin.move(one, A, piece_id=other)
    assert (shown(one), shown(other)) == ([1, 3], [9, 2])
    admin.ask("POST", "/reshape", {"item": item(other), "combine_with_previous": True})
    assert shown(one) == [1, 3, 9, 2]
    assert len({placed.id for placed in photos(written(admin.db, one))}) == 4
    admin.undo()
    admin.undo()
    assert (shown(one), shown(other)) == ([1, 2, 3], [9])
    admin.ask("POST", "/reshape", {"item": item(one), "split_before": B})
    assert shown(one) == [1, 2]
    admin.undo()
    assert admin.read(one)["text"] == doc(*before)

    token = admin.open(one, take=True)
    now = admin.read(one)["revision"]
    admin.save(one, token, now, p("Words alone"))
    kept = next(v for v in admin.versions(one) if v["reason"] == "outline")
    assert admin.restore(one, kept["id"], token=token)["text"]["content"][0] == photo(1)
    assert admin.call("GET", f"/versions/{kept['id']}")["words"] == kept["words"]
    assert admin.unsent(one, photo(5))["words"] == 0
    loose = admin.call("POST", f"/versions/{kept['id']}/as-loose-piece")["piece_id"]
    assert shown(loose) == shown(one)


def test_only_an_admin_restores(admin: Author, helper: Author, one: int) -> None:
    token = helper.open(one)
    helper.save(one, token, 1, p("now"))
    (old,) = helper.versions(one)
    path = f"/pieces/{one}/restore"
    for body in ({"version_id": old["id"], "token": token}, {"version_id": 999}):
        helper.refuse("not_allowed", "POST", path, body)
    assert written(admin.db, one) == doc(p("now"))
    # The rest of what versions are for stays theirs.
    assert helper.call("GET", f"/versions/{old['id']}")["text"] == doc(*book_text())
    assert helper.call("PATCH", f"/versions/{old['id']}", {"name": "x"})["name"] == "x"
    assert helper.save(one, token, 2, p("more"))["revision"] == 3


def test_taking_over_to_restore_what_is_there_already(admin: Author, one: int) -> None:
    named = admin.call("POST", f"/pieces/{one}/versions", {"name": "x"})
    admin.open(one)
    assert admin.restore(one, named["id"], take=True)["editing"] is None
    assert admin.read(one)["revision"] == 1
    assert stored(admin.db, one).editor_hash is None


def test_a_restore_racing_a_save(
    admin: Author, app: FastAPI, one: int, engine: Engine, root_engine: Engine
) -> None:
    token = admin.open(one)
    admin.save(one, token, 1, p("now"))
    (old,) = admin.versions(one)
    other = Author(app, admin.db, Role.ADMIN)
    save = put(admin, one, sent(token, 2, p("newest")))
    restore = lambda: other.restore(one, old["id"], take=True)  # noqa: E731
    _, found = in_turn(root_engine, engine, one, [save, restore])
    assert found["text"] == doc(*book_text())
    # What had just been saved is what was kept.
    kept = admin.versions(one)[0]
    assert admin.call("GET", f"/versions/{kept['id']}")["text"] == doc(p("newest"))


# --- size, speed, privacy


def big_text(megabytes: float) -> list[Json]:
    line = p("\u05d0\u05d1\u05d2 \u03bb\u03cc\u03b3\u03bf\u03c2 some words in a line")
    size = len(json.dumps(line, ensure_ascii=False).encode()) + 2
    return [line] * int(megabytes * 1024 * 1024 / size)


def raw(body: Any) -> dict[str, Any]:
    """As a browser sends it, with letters as they are."""
    return {"content": json.dumps(body, ensure_ascii=False).encode(), "headers": JSON}


def test_a_very_large_text(admin: Author, one: int) -> None:
    token = admin.open(one)
    path = f"/api/pieces/{one}"
    large = big_text(7)
    answer = admin.http.put(f"{path}/text", **raw(sent(token, 1, *large)))
    assert answer.status_code == 200, answer.text
    assert answer.json()["words"] == 7 * len(large)
    assert written(admin.db, one) == doc(*large)
    unsent = {"text": doc(*large, p("x")), "reason": "unsent"}
    assert admin.http.post(f"{path}/versions", **raw(unsent)).status_code == 200
    for method, end, body in [
        ("PUT", "text", sent(token, 2, *big_text(9))),
        ("POST", "versions", {"text": doc(*big_text(9)), "reason": "unsent"}),
        ("POST", "editing", {"device": "x" * 1_500_000, "take": True}),
        ("POST", "restore", {"version_id": 1, "token": "x" * 1_500_000}),
        ("PATCH", "text", sent(token, 2, *big_text(1.5))),
    ]:
        refused = admin.http.request(method, f"{path}/{end}", **raw(body))
        assert (refused.status_code, refused.json()) == (413, {"error": "too_large"})


def test_the_routes_run_beside_other_requests(app: FastAPI) -> None:
    """An async route would hold up everyone while it checks a text. A plain one has a thread."""
    found = [
        route.original_route
        for route in iter_route_contexts(app.routes)
        if str(route.path).startswith(("/api/pieces", "/api/versions"))
    ]
    assert len(found) == 10
    for route in found:
        assert isinstance(route, APIRoute)
        assert not inspect.iscoroutinefunction(route.endpoint)


def test_a_text_is_checked_and_counted_once(
    admin: Author, one: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []

    def counted(name: str) -> Callable[[Any], Any]:
        real = getattr(pieces, name)

        def call(value: Any) -> Any:
            calls.append(name)
            return real(value)

        return call

    for name in ("check", "count_words"):
        monkeypatch.setattr(pieces, name, counted(name))
    admin.save(one, admin.open(one), 1, p("x"))
    assert calls == ["check", "count_words"]


def test_nothing_written_shows_in_logs_or_refusals(
    admin: Author, one: int, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    token = admin.open(one, device="Sesame device")
    admin.save(one, token, 1, h(1, A, "Sesame", note="Sesame"), p("Sesame"))
    admin.unsent(one, p("Sesame"))
    admin.no_save("changed_since", one, token, 1, p("Sesame"))
    admin.call("POST", f"/pieces/{one}/versions", {"name": "Sesame"})
    bad = doc({"type": "Sesame"})
    admin.refuse("bad_text", "POST", f"/pieces/{one}/versions", {"text": bad, "reason": "unsent"})
    odd = {"text": bad, "reason": "Sesame"}
    admin.refuse("invalid_request", "POST", f"/pieces/{one}/versions", odd)
    assert "Sesame" not in caplog.text
    assert token not in caplog.text
