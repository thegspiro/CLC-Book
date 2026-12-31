"""What anyone on the internet is answered, and guest passwords, through HTTP. Nobody is real."""

import hashlib
import json
import logging
import threading
from collections import Counter
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import UTC, datetime, timedelta
from itertools import islice
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select, text, update
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.auth.guard import COOKIE
from clcbook.auth.tokens import hash_token
from clcbook.config import Settings
from clcbook.models import AuditEntry, BookLayout, GuestDevice, GuestPassword, LoginSession, Role
from clcbook.sharing.passwords import WORDS
from clcbook.sharing.reading import GUEST_COOKIE
from tests.factories import ORIGIN
from tests.integration.conftest import wait_for_lock_waits
from tests.integration.test_outline import Json, item
from tests.integration.test_sharing import Author, two_sections
from tests.unit.test_document import A, B, footnote, h, p, private, source, tag
from tests.unit.test_document import text as words_of
from tests.unit.test_index import ids

PASSWORD = "stone river maple lamp"
OTHER = "copper lantern quiet meadow"
UNKNOWN = "x" * 22


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


class Owner(Author):
    def add_password(self, password: str = PASSWORD, label: str = "Family") -> int:
        return int(self.call("POST", "/passwords", {"label": label, "password": password})["id"])

    def cancel(self, password_id: int) -> None:
        self.call("POST", f"/passwords/{password_id}/cancel", status=204)

    def passwords(self) -> dict[int, Json]:
        return {one["id"]: one for one in self.call("GET")["passwords"]}

    def slug(self, piece_id: int, heading_id: str | None = None, audience: str = "public") -> str:
        return str(self.publish(piece_id, heading_id, audience)["slug"])

    def run(self, statement: Any) -> None:
        self.db.rollback()
        self.db.execute(statement)
        self.db.commit()

    def title_page(self, **values: str) -> None:
        self.run(update(BookLayout).values(**values))

    def devices(self) -> list[GuestDevice]:
        self.db.rollback()
        self.db.expire_all()
        return list(self.db.scalars(select(GuestDevice).order_by(GuestDevice.created_at)))


@pytest.fixture
def author(app: FastAPI, db: Session) -> Owner:
    return Owner(app, db)


class Reader:
    """A browser of somebody without an account."""

    def __init__(self, app: FastAPI) -> None:
        self.http = TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN})

    def get(self, slug: str = "") -> httpx.Response:
        answer: httpx.Response = self.http.get("/api/read" + (f"/{slug}" if slug else ""))
        return answer

    def shelf(self) -> Json:
        answer = self.get()
        assert answer.status_code == 200, answer.text
        found: Json = answer.json()
        return found

    def titles(self) -> list[str]:
        return [part["title"] for part in self.shelf()["parts"]]

    def reads(self, slug: str) -> bool:
        """Whether it gets a part for guests, and is asked for a password otherwise."""
        answer = self.get(slug)
        if answer.status_code == 200:
            return True
        assert (answer.status_code, answer.json()) == (401, {"error": "guest_password"})
        return False

    def enter(self, password: str = PASSWORD) -> httpx.Response:
        answer: httpx.Response = self.http.post("/api/read/enter", json={"password": password})
        return answer

    def enters(self, password: str = PASSWORD) -> None:
        answer = self.enter(password)
        assert (answer.status_code, answer.content) == (204, b"")

    def refused(self, password: str) -> None:
        answer = self.enter(password)
        assert (answer.status_code, answer.json()) == (400, {"error": "bad_guest_password"})
        assert "set-cookie" not in answer.headers

    @property
    def token(self) -> str | None:
        found: str | None = self.http.cookies.get(GUEST_COOKIE)
        return found


@pytest.fixture
def reader(app: FastAPI) -> Reader:
    return Reader(app)


# --- what readers get


def test_the_front_page(author: Owner, reader: Reader) -> None:
    assert reader.shelf() == {
        "title": "",
        "author": "",
        "parts": [],
        "is_guest": False,
        "asks": False,
    }
    author.desk.book(title="By the River", author="An Author")
    second = author.chapter("Second", p("Two."))
    first = author.chapter(
        "First", p("One."), h(1, A, "Rain"), p("Fell."), h(1, B, "Sun"), p("So.")
    )
    loose = author.chapter("Loose", p("Three."), kind="page", place="loose")
    author.move(first, before=second)
    for about in ((loose,), (second,), (first, B), (first, A, "guests"), (first,)):
        author.publish(*about)
    author.add_password()
    shelf = reader.shelf()
    assert (shelf["title"], shelf["author"]) == ("By the River", "An Author")
    assert [one["title"] for one in shelf["parts"]] == ["First", "Sun", "Second", "Loose"]
    assert (shelf["is_guest"], shelf["asks"]) == (False, True)
    reader.enters()
    shelf = reader.shelf()
    assert [one["title"] for one in shelf["parts"]] == ["First", "Rain", "Sun", "Second", "Loose"]
    assert [one["audience"] for one in shelf["parts"]].count("guests") == 1
    assert (shelf["is_guest"], shelf["asks"]) == (True, True)


def test_the_title_of_the_book_is_as_it_was_published(author: Owner, reader: Reader) -> None:
    def book() -> tuple[str, str]:
        shelf = reader.shelf()
        return shelf["title"], shelf["author"]

    author.desk.book(title="By the River", author="An Author")
    first, second = (author.chapter(name, p(name)) for name in ("First", "Second"))
    assert book() == ("", "")  # nothing is published yet
    author.publish(first)
    assert book() == ("By the River", "An Author")
    author.title_page(title="The Averys", author="Somebody")
    assert book() == ("By the River", "An Author")
    # It was ticked for guests alone.
    author.add_password()
    author.publish(second, audience="guests")
    assert book() == ("By the River", "An Author")
    reader.enters()
    assert book() == ("The Averys", "Somebody")
    author.title_page(title="Rivers", author="An Author")
    author.publish(first)
    assert book() == ("Rivers", "An Author")
    for part in author.parts():
        author.call("POST", f"/{part['id']}/take-down")
    assert book() == ("", "")


def test_a_part(author: Owner, reader: Reader) -> None:
    piece_id = two_sections(author)
    made = author.publish(piece_id, A)
    answer = reader.get(made["slug"])
    assert answer.json() == {
        "title": "Rain",
        "blocks": [{"t": "p", "runs": [{"t": "text", "s": "It fell."}]}],
        "published_at": made["published_at"],
        "audience": "public",
    }
    assert "set-cookie" not in answer.headers
    assert answer.headers["cache-control"] == "no-store"
    assert "noindex" in answer.headers["x-robots-tag"]
    # The copy, and not the text as it is now.
    author.write(piece_id, h(1, A, "Rain"), p("It poured."))
    assert reader.get(made["slug"]).content == answer.content


def keys(value: Any) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {key for one in value.values() for key in keys(one)}
    return {key for one in value for key in keys(one)} if isinstance(value, list) else set()


def test_no_more_than_this_is_in_any_answer(author: Owner, reader: Reader) -> None:
    tom = author.desk.person("Avery, Thomas", "Hale, Bertram")
    book = author.desk.source("Rivers", publisher="Example Press")
    piece_id = author.chapter(
        "The Mill",
        p(
            words_of("Thomas", tag(ids("1"), tom, "SECRET")),
            words_of(" came", private("comeBack", ids("2"), "SECRET")),
            footnote(source(book), note_id=ids("3")),
        ),
        h(1, A, "Rain"),
        p("It fell."),
    )
    slugs = [author.slug(piece_id), author.slug(piece_id, A, "guests")]
    author.slug(author.chapter("SECRET", p("SECRET")))
    author.call("POST", f"/{author.parts()[-1]['id']}/take-down")
    author.add_password()
    reader.enters()
    part = {"title", "blocks", "published_at", "audience", "t", "s", "runs", "level", "i"}
    said = ""
    for path, allowed in (
        ("", {"title", "author", "parts", "slug", "audience", "is_guest", "asks"}),
        (slugs[0], part),
        (slugs[1], part - {"level", "i"}),
    ):
        answer = reader.get(path)
        found = keys(answer.json())
        assert found <= allowed, found - allowed
        if path:
            assert set(answer.json()) == {"title", "blocks", "published_at", "audience"}
        said += answer.text
    for secret in ("SECRET", "Avery", "Thomas", "subject", A, ids("1"), ids("2"), ids("3")):
        assert secret not in said
    assert "Bertram" in said


def test_what_is_not_to_be_read_is_answered_alike(author: Owner, reader: Reader) -> None:
    down = author.publish(author.chapter("Down", p("One.")))
    author.call("POST", f"/{down['id']}/take-down")
    trashed = author.publish(author.chapter("Trashed", p("Two.")))
    author.ask("POST", "/trash", {"item": item(trashed["piece_id"])})
    guests = author.publish(author.chapter("Guests", p("Three.")), audience="guests")
    author.ask("POST", "/trash", {"item": item(guests["piece_id"])})
    piece_id = two_sections(author)
    alone, folded = author.publish(piece_id, A), author.publish(piece_id, B, "guests")
    author.ask("POST", "/trash", {"item": item(piece_id, A)})
    author.write(piece_id, p("It shone."))
    deleted = author.publish(two_sections(author, "Deleted"), audience="guests")
    author.ask("POST", "/trash", {"item": item(deleted["piece_id"])})
    author.ask("DELETE", f"/trash/{deleted['piece_id']}")
    author.add_password()
    slugs = [
        *(UNKNOWN, down["slug"], trashed["slug"], guests["slug"]),
        *(alone["slug"], folded["slug"], deleted["slug"]),
        *("x", "x" * 300, "\u00e9" * 22, "%00", down["slug"].swapcase(), "enter", "leave"),
    ]
    for _ in range(2):
        answers = {(a.status_code, a.content) for a in map(reader.get, slugs)}
        assert answers == {(404, b'{"error":"not_found"}')}
        headers = [dict(reader.get(slug).headers) for slug in slugs]
        assert all(one == headers[0] for one in headers)
        assert reader.shelf()["parts"] == []
        reader.enters()


# --- the password


@pytest.mark.parametrize(
    "typed",
    [
        "Stone River Maple Lamp",
        "  stone   river maple lamp ",
        "STONE-river-Maple-lamp",
        "stone\u2013river\u2014maple \u2014 lamp",
    ],
)
def test_it_opens_however_it_is_typed(author: Owner, reader: Reader, typed: str) -> None:
    slug = author.slug(two_sections(author), audience="guests")
    author.add_password()
    assert not reader.reads(slug)
    reader.enters(typed)
    assert reader.reads(slug)


def test_the_cookie(author: Owner, reader: Reader) -> None:
    author.add_password()
    header = reader.enter().headers["set-cookie"]
    name, *flags = header.split("; ")
    assert name == f"{GUEST_COOKIE}={reader.token}"
    assert GUEST_COOKIE == "__Host-clc_guest"
    assert {flag for flag in flags if not flag.startswith("expires")} == {
        "HttpOnly",
        "Max-Age=34560000",
        "Path=/",
        "SameSite=lax",
        "Secure",
    }
    (device,) = author.devices()
    assert device.token_hash == hash_token(reader.token or "")


def test_a_wrong_one(author: Owner, reader: Reader, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    slug = author.slug(two_sections(author), audience="guests")
    reader.refused(PASSWORD)  # there is none at all
    author.add_password()
    reader.refused("stone river maple lamb")
    reader.refused("")
    assert not reader.reads(slug)
    assert reader.http.post("/api/read/enter", json={}).status_code == 422
    assert reader.enter("x" * 10_000).status_code == 422
    reader.enters()
    author.cancel(1)
    author.db.rollback()
    entries = author.db.scalars(select(AuditEntry)).all()
    refused = [(one.user_id, one.detail) for one in entries if one.action == "guest_refused"]
    assert refused == [(None, {"reason": "bad_guest_password"})] * 3
    logged = json.dumps([[one.action, one.detail] for one in entries]) + caplog.text
    for word in ("stone", "maple", "lamb"):
        assert word not in logged
    assert author.passwords()[1]["entered"] == 1


def test_a_canceled_one_is_closed_at_once(app: FastAPI, author: Owner) -> None:
    slug = author.slug(two_sections(author), audience="guests")
    open_slug = author.slug(author.chapter("Open", p("One.")))
    first, second = author.add_password(), author.add_password(OTHER, "Work")
    one, other = Reader(app), Reader(app)
    one.enters()
    other.enters(OTHER)
    assert one.reads(slug) and other.reads(slug)
    author.cancel(first)
    assert not one.reads(slug)
    assert (one.shelf()["is_guest"], one.titles()) == (False, ["Open"])
    one.refused(PASSWORD)
    assert one.get(open_slug).status_code == 200
    assert other.reads(slug)
    # It lets in with the other password, on the same device.
    one.enters(OTHER)
    assert one.reads(slug)
    canceled_at = author.passwords()[first]["canceled_at"]
    author.cancel(first)  # again
    assert author.passwords()[first]["canceled_at"] == canceled_at
    author.cancel(second)
    assert not one.reads(slug) and not other.reads(slug)
    assert not one.shelf()["asks"]


def test_leaving(author: Owner, reader: Reader) -> None:
    slug = author.slug(two_sections(author), audience="guests")
    author.add_password()
    for _ in range(2):
        assert reader.http.post("/api/read/leave").status_code == 204  # also when not in
        reader.enters()
        token = reader.token
        assert reader.reads(slug)
        assert reader.http.post("/api/read/leave").status_code == 204
        assert reader.token is None
        assert not reader.reads(slug)
        reader.http.cookies.set(GUEST_COOKIE, token or "")
        assert not reader.reads(slug)  # not only the cookie is gone
        reader.http.cookies.clear()


def test_a_device_is_out_after_30_days(author: Owner, reader: Reader) -> None:
    slug = author.slug(two_sections(author), audience="guests")
    author.add_password()
    reader.enters()
    now = datetime.now(UTC)
    (device,) = author.devices()
    assert device.expires_at - device.last_seen_at == timedelta(days=30)

    # Not a write for every page.
    reader.reads(slug)
    assert author.devices()[0].last_seen_at == device.last_seen_at

    day_29 = {"last_seen_at": now - timedelta(days=29), "expires_at": now + timedelta(days=1)}
    author.run(update(GuestDevice).values(**day_29))
    author.run(update(GuestPassword).values(last_used_at=now - timedelta(days=29)))
    answer = reader.get(slug)
    assert answer.status_code == 200
    assert "Max-Age=34560000" in answer.headers["set-cookie"]
    (device,) = author.devices()
    assert device.expires_at > now + timedelta(days=29)
    used = author.passwords()[1]["last_used_at"]
    assert datetime.fromisoformat(used) >= now

    over = {"last_seen_at": now - timedelta(days=30), "expires_at": now - timedelta(seconds=1)}
    author.run(update(GuestDevice).values(**over))
    assert not reader.reads(slug)
    assert not reader.shelf()["is_guest"]
    # It is known all the same when it enters again.
    reader.enters()
    assert reader.reads(slug)
    counts = author.passwords()[1]
    assert (counts["entered"], counts["devices"], len(author.devices())) == (2, 1, 1)


def test_more_than_a_few_guesses_at_once(
    app: FastAPI, author: Owner, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two are looked at and four wait. The others are told so at once, and hold up nobody."""
    author.add_password()
    go_on, scrypt = threading.Event(), hashlib.scrypt

    def slow(*args: Any, **more: Any) -> bytes:
        assert go_on.wait(30)
        return scrypt(*args, **more)

    monkeypatch.setattr(hashlib, "scrypt", slow)
    with ThreadPoolExecutor(60) as pool:
        asked = [pool.submit(Reader(app).enter, OTHER) for _ in range(60)]
        try:
            busy = [each.result(timeout=30) for each in islice(as_completed(asked), 54)]
            assert {(one.status_code, one.text) for one in busy} == {(503, '{"error":"busy"}')}
            assert Reader(app).http.get("/api/health").status_code == 200
        finally:
            go_on.set()
        assert Counter(each.result(timeout=30).status_code for each in asked) == {503: 54, 400: 6}
    Reader(app).enters()


def test_what_is_counted(app: FastAPI, author: Owner) -> None:
    first, second = author.add_password(), author.add_password(OTHER)
    fresh = author.passwords()[first]
    assert (fresh["entered"], fresh["devices"], fresh["last_used_at"]) == (0, 0, None)
    one, other = Reader(app), Reader(app)
    one.enters()
    token = one.token
    one.enters("STONE RIVER MAPLE LAMP")
    assert one.token == token
    other.enters()
    found = author.passwords()
    assert (found[first]["entered"], found[first]["devices"]) == (3, 2)
    assert found[first]["last_used_at"] is not None
    # Another password makes it another device, for that one.
    one.enters(OTHER)
    assert one.token != token
    found = author.passwords()
    assert (found[first]["entered"], found[first]["devices"]) == (3, 2)
    assert (found[second]["entered"], found[second]["devices"]) == (1, 1)
    # A cookie that nobody gave out is not taken over.
    stranger = Reader(app)
    stranger.http.cookies.set(GUEST_COOKIE, "made-up")
    assert "made-up" not in stranger.enter().headers["set-cookie"]
    assert all(one.token_hash != hash_token("made-up") for one in author.devices())


def test_devices_whose_cookie_is_gone_are_removed(app: FastAPI, author: Owner) -> None:
    author.add_password()
    Reader(app).enters()
    now = datetime.now(UTC)
    past = {"last_seen_at": now - timedelta(days=401), "expires_at": now - timedelta(days=371)}
    author.run(update(GuestDevice).values(**past))
    Reader(app).enters()
    assert len(author.devices()) == 1


def test_a_cancel_while_somebody_enters(
    author: Owner, reader: Reader, engine: Engine, root_engine: Engine
) -> None:
    author.add_password()
    with ThreadPoolExecutor(1) as pool, Session(engine) as canceling:
        canceling.execute(update(GuestPassword).values(canceled_at=datetime.now(UTC)))
        entering = pool.submit(reader.enter)
        wait_for_lock_waits(root_engine, 1)
        canceling.commit()
        assert entering.result(timeout=30).status_code == 400
    assert author.devices() == []


# --- whoever is signed in


@pytest.mark.parametrize("role", [Role.ADMIN, Role.CONTRIBUTOR, Role.REVIEWER])
def test_who_is_signed_in_needs_no_password(
    app: FastAPI, db: Session, author: Owner, role: Role
) -> None:
    slug = author.slug(two_sections(author), audience="guests")
    person = Author(app, db, role)
    answer = person.http.get(f"/api/read/{slug}")
    assert answer.status_code == 200
    assert "set-cookie" not in answer.headers
    shelf = person.http.get("/api/read").json()
    assert (shelf["is_guest"], shelf["asks"], len(shelf["parts"])) == (True, False, 1)


def test_a_session_is_looked_at_only_where_it_matters(author: Owner) -> None:
    open_slug = author.slug(author.chapter("Open", p("One.")))
    slug = author.slug(author.chapter("Guests", p("Two.")), audience="guests")
    past = datetime.now(UTC) - timedelta(hours=1)
    seen = select(func.max(LoginSession.last_seen_at)).where(LoginSession.user_id == author.id)

    def is_extended(path: str) -> bool:
        author.run(update(LoginSession).values(last_seen_at=past))
        answer = author.http.get(f"/api/read{path}")
        assert answer.status_code == 200
        assert COOKIE not in answer.headers.get("set-cookie", "")
        author.db.rollback()
        return bool(author.db.scalar(seen) != past)

    assert not is_extended(f"/{open_slug}")
    assert is_extended(f"/{slug}")
    assert is_extended("")


# --- for the author


def test_adding_a_password(author: Owner) -> None:
    suggested = author.call("GET", "/passwords/suggestion")["password"]
    assert set(suggested.split(" ")) <= set(WORDS)
    first = author.add_password(suggested, "  Family ")
    found = author.passwords()[first]
    assert set(found) == {
        *("id", "label", "created_at", "canceled_at"),
        *("entered", "devices", "last_used_at"),
    }
    assert (found["label"], found["canceled_at"]) == ("Family", None)
    typed = suggested.upper().replace(" ", "\u2014")
    author.refuse("password_taken", "POST", "/passwords", {"label": "Two", "password": typed})
    author.cancel(first)
    assert author.add_password(typed) != first
    author.db.rollback()
    rows = author.db.scalars(select(GuestPassword)).all()
    assert len({row.salt for row in rows}) == 1


def test_what_is_no_password(author: Owner) -> None:
    def refuse(code: str, **body: Any) -> None:
        answer = author.call(
            "POST", "/passwords", {"label": "A", "password": PASSWORD} | body, status=422
        )
        assert answer == {"error": code}

    refuse("password_too_short", password="stone river")
    refuse("password_too_short", password="  stone  --  river  ")
    refuse("password_too_short", password="-" * 20)
    refuse("invalid_label", label=" ")
    refuse("invalid_label", label="x" * 81)
    refuse("invalid_request", password="x" * 201)
    refuse("invalid_request", more=1)
    author.add_password("stone  river1")  # 12, as it counts
    author.refuse("not_found", "POST", "/passwords/99/cancel")


def test_there_are_at_most_20(author: Owner) -> None:
    now = datetime.now(UTC)
    first = author.add_password()
    author.db.rollback()
    salt = author.db.get_one(GuestPassword, first).salt
    author.db.add_all(
        GuestPassword(label="A", salt=salt, hash=bytes([n]) * 32, created_at=now) for n in range(19)
    )
    author.db.commit()
    author.refuse("too_many_passwords", "POST", "/passwords", {"label": "A", "password": OTHER})
    author.cancel(first)
    author.add_password(OTHER)


def test_two_add_the_first_at_once(author: Owner, engine: Engine, root_engine: Engine) -> None:
    """Both would bring a salt, and one try is to be one scramble."""
    with ThreadPoolExecutor(2) as pool:
        with engine.connect() as holder:
            holder.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
            both = [pool.submit(author.add_password, each) for each in (PASSWORD, OTHER)]
            wait_for_lock_waits(root_engine, 2)
            holder.rollback()
        assert len({each.result(timeout=30) for each in both}) == 2
    author.db.rollback()
    assert len({row.salt for row in author.db.scalars(select(GuestPassword))}) == 1


@pytest.mark.parametrize("role", [Role.CONTRIBUTOR, Role.REVIEWER])
def test_only_admins_have_to_do_with_passwords(app: FastAPI, db: Session, role: Role) -> None:
    other = Author(app, db, role)
    other.refuse("not_allowed", "GET", "/passwords/suggestion")
    other.refuse("not_allowed", "POST", "/passwords", {"label": "A", "password": PASSWORD})
    other.refuse("not_allowed", "POST", "/passwords/1/cancel")
