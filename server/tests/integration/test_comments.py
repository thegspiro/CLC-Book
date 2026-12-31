"""What guests write about the parts they read, and what the author answers, through HTTP. Nobody
is real."""

import json
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid1, uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import Engine, delete, func, insert, select, text, update
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.auth.tokens import hash_token
from clcbook.config import Settings
from clcbook.models import Audience, Comment, CommentReply, GuestDevice, Role, Share
from clcbook.sharing import comments
from clcbook.sharing.comments import MOST_A_DAY, MOST_WAITING
from clcbook.sharing.places import plain, to_units
from clcbook.sharing.reading import GUEST_COOKIE, WRITER_COOKIE
from tests.integration.conftest import wait_for_lock_waits
from tests.integration.test_after_restore import back_up, restore
from tests.integration.test_outline import Json, item
from tests.integration.test_reading import OTHER, PASSWORD, Owner, Reader, keys
from tests.integration.test_sharing import two_sections
from tests.unit.test_document import A, B, p

RAIN = "\U0001f327"
GUEST_KEYS = {
    *("id", "place", "is_gone", "words", "name", "said", "written_at", "replies"),
}
NO_COMMENTS = {"name": "", "comments": [], "can_write": False}


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


class Commented(Owner):
    """The author, with what they do about comments."""

    def comments(self, piece_id: int | None = None) -> list[Json]:
        asked = "" if piece_id is None else f"?piece_id={piece_id}"
        found: list[Json] = self.call("GET", f"/comments{asked}")["comments"]
        return found

    def comment(self) -> Json:
        (found,) = self.comments()
        return found

    def answer(self, comment_id: int, said: str = "Thank you.", key: str | None = None) -> Json:
        body = {"key": key or str(uuid4()), "said": said}
        return dict(self.call("POST", f"/comments/{comment_id}/replies", body))

    def deal_with(self, comment_id: int, dealt_with: bool = True) -> Json:
        body = {"dealt_with": dealt_with}
        return dict(self.call("POST", f"/comments/{comment_id}/dealt-with", body))

    def take_down(self, slug: str) -> None:
        (part,) = [one for one in self.parts() if one["slug"] == slug]
        self.call("POST", f"/{part['id']}/take-down")

    def number(self, key: str) -> int:
        """What the author's page calls the comment that a guest knows by its key."""
        self.db.rollback()
        return self.db.scalars(select(Comment.id).where(Comment.key == key)).one()

    def count(self) -> int:
        self.db.rollback()
        return self.db.scalar(select(func.count()).select_from(Comment)) or 0


class Guest(Reader):
    """A browser that is in with a guest password."""

    def __init__(self, app: FastAPI, password: str | None = PASSWORD) -> None:
        super().__init__(app)
        if password is not None:
            self.enters(password)

    def about(self, slug: str, words: str, nth: int = 0) -> Json:
        """What the page sends for the words, where they stand for the nth time."""
        whole = plain(self.get(slug).json()["blocks"])
        at = -1
        for _ in range(nth + 1):
            at = whole.index(words, at + 1)
        end = at + len(words)
        return {
            "words": words,
            "before": whole[max(at - 60, 0) : at],
            "after": whole[end : end + 60],
            "place": to_units(whole, at),
        }

    def send(self, slug: str, about: Json | None = None, **more: Any) -> httpx.Response:
        nothing = {"words": "", "before": "", "after": "", "place": None}
        body = {"key": str(uuid4()), "name": "Ann", "said": "Good."} | (about or nothing) | more
        answer: httpx.Response = self.http.post(f"/api/read/{slug}/comments", json=body)
        return answer

    def writes(self, slug: str, about: Json | None = None, **more: Any) -> Json:
        answer = self.send(slug, about, **more)
        assert answer.status_code == 200, answer.text
        found: Json = answer.json()
        return found

    def refuses(
        self, status: int, code: str, slug: str, about: Json | None = None, **m: Any
    ) -> None:
        answer = self.send(slug, about, **m)
        assert (answer.status_code, answer.json()) == (status, {"error": code})
        assert WRITER_COOKIE not in answer.headers.get("set-cookie", "")

    def answered(self, slug: str) -> httpx.Response:
        answer: httpx.Response = self.http.get(f"/api/read/{slug}/comments")
        return answer

    def own(self, slug: str) -> list[Json]:
        answer = self.answered(slug)
        assert answer.status_code == 200, answer.text
        found: list[Json] = answer.json()["comments"]
        return found

    @property
    def writer(self) -> str | None:
        found: str | None = self.http.cookies.get(WRITER_COOKIE)
        return found


@pytest.fixture
def author(app: FastAPI, db: Session) -> Commented:
    author = Commented(app, db)
    author.add_password()
    return author


@pytest.fixture
def mill(author: Commented) -> tuple[int, str]:
    """A chapter for guests, and its link."""
    text = p("The river rose. The river fell. The river froze.")
    piece_id = author.chapter("The Mill", text)
    return piece_id, author.slug(piece_id, audience="guests")


@pytest.fixture
def guest(app: FastAPI, author: Commented) -> Guest:
    return Guest(app)


# --- a guest writes


def test_a_comment_on_words(author: Commented, guest: Guest, mill: tuple[int, str]) -> None:
    piece_id, slug = mill
    assert guest.answered(slug).json() == NO_COMMENTS | {"can_write": True}
    about, key = guest.about(slug, "river", 1), str(uuid4())
    before = datetime.now(UTC)
    made = guest.writes(
        slug, about, key=key, name="  Ann Lee ", said=" It did.\r\n\r\nTwice.\tYes. "
    )
    assert before <= datetime.fromisoformat(made["written_at"]) <= datetime.now(UTC)
    assert made | {"written_at": ""} == {
        "id": key,
        "place": 20,
        "is_gone": False,
        "words": "river",
        "name": "Ann Lee",
        "said": "It did.\n\nTwice. Yes.",
        "written_at": "",
        "replies": [],
    }
    assert guest.answered(slug).json() == {
        "name": "Ann Lee",
        "comments": [made],
        "can_write": True,
    }
    listed = author.comment()
    assert listed == {
        **made,
        "id": author.number(key),
        "is_whole": False,
        "part": {
            "id": author.part()["id"],
            "piece_id": piece_id,
            "heading_id": None,
            "title": "The Mill",
        },
        "part_title": "The Mill",
        "before": "The river rose. The ",
        "after": " fell. The river froze.",
        "dealt_with_at": None,
    }


def test_a_comment_on_the_whole_part(guest: Guest, mill: tuple[int, str]) -> None:
    made = guest.writes(mill[1])
    assert (made["words"], made["place"], made["is_gone"]) == ("", None, False)


def test_markup_is_only_text(author: Commented, guest: Guest, mill: tuple[int, str]) -> None:
    said: Json = {"name": "<b>Ann</b>", "said": "<script>alert('&amp;')</script>"}
    made = guest.writes(mill[1], **said)
    assert {name: made[name] for name in said} == said
    assert {name: author.comment()[name] for name in said} == said


def test_what_is_no_comment(author: Commented, guest: Guest, mill: tuple[int, str]) -> None:
    slug = mill[1]
    about = guest.about(slug, "river")
    for empty in ("", " \n\t "):
        guest.refuses(422, "name_missing", slug, name=empty)
        guest.refuses(422, "comment_missing", slug, said=empty)
    wrong: list[Json] = [
        {"name": "x" * 81},
        {"name": "Ann\nLee"},
        {"said": "x" * 4001},
        {"said": "a\0b"},
        {"key": "x" * 36},
        {"key": str(uuid4()).upper()},
        {"key": str(uuid1())},
        {"key": "00000000-0000-0000-0000-000000000000"},
        {"more": 1},
        {"words": "river"},
        {"before": "The "},
        about | {"words": " \n"},
        about | {"words": "x" * 1001},
        about | {"before": "x" * 61},
        about | {"after": "x" * 61},
        about | {"place": -1},
        about | {"place": 2**31},
        about | {"place": "4"},
    ]
    for more in wrong:
        guest.refuses(422, "invalid_request", slug, **more)
    assert author.count() == 0
    assert guest.writer is None
    guest.writes(slug, about, name=" " + "x" * 80, said="\n" + "x" * 4000)


def test_half_an_emoji_beside_the_words(author: Commented, guest: Guest) -> None:
    """The browser cuts what stands around them without looking."""
    slug = author.slug(author.chapter("One", p(f"{RAIN} It rained. {RAIN}")), audience="guests")
    about = {"words": "It rained.", "before": "\udf27 ", "after": " \ud83c", "place": 3}
    body = {"key": str(uuid4()), "name": "Ann", "said": "Good."} | about
    # As a browser writes it.
    answer = guest.http.post(
        f"/api/read/{slug}/comments",
        content=json.dumps(body),
        headers={"Content-Type": "application/json"},
    )
    assert (answer.status_code, answer.json()["place"]) == (200, 3)
    assert (author.comment()["before"], author.comment()["after"]) == (f"{RAIN} ", f" {RAIN}")


def test_places_are_in_the_units_of_a_browser(author: Commented, guest: Guest) -> None:
    piece_id = author.chapter("One", p(f"{RAIN}{RAIN} It rained. It rained."))
    slug = author.slug(piece_id, audience="guests")
    about = guest.about(slug, "It rained.", 1)
    assert about["place"] == 16
    assert guest.writes(slug, about)["place"] == 16
    author.write(piece_id, p(f"{RAIN}{RAIN}{RAIN} Look. It rained. It rained."))
    author.publish(piece_id, audience="guests")
    assert guest.own(slug)[0]["place"] == author.comment()["place"] == 24


# --- the device


def test_the_cookie(author: Commented, guest: Guest, mill: tuple[int, str]) -> None:
    slug = mill[1]
    assert "set-cookie" not in guest.answered(slug).headers
    header = guest.send(slug).headers["set-cookie"]
    name, *flags = header.split("; ")
    assert name == f"{WRITER_COOKIE}={guest.writer}"
    assert WRITER_COOKIE == "__Host-clc_writer"
    assert {flag for flag in flags if not flag.startswith("expires")} == {
        *("HttpOnly", "Max-Age=34560000", "Path=/", "SameSite=lax", "Secure"),
    }
    token = guest.writer
    assert f"{WRITER_COOKIE}={token}" in guest.send(slug).headers["set-cookie"]
    author.db.rollback()
    hashes = set(author.db.scalars(select(Comment.writer_hash)))
    assert hashes == {hash_token(token or "")}


def test_a_cookie_that_nobody_gave_out_is_not_taken_over(
    guest: Guest, mill: tuple[int, str]
) -> None:
    guest.http.cookies.set(WRITER_COOKIE, "made-up")
    assert guest.own(mill[1]) == []
    assert "made-up" not in guest.send(mill[1]).headers["set-cookie"]


def test_the_cookie_opens_nothing(app: FastAPI, guest: Guest, mill: tuple[int, str]) -> None:
    slug = mill[1]
    guest.writes(slug)
    other = Guest(app, None)
    other.http.cookies.set(WRITER_COOKIE, guest.writer or "")
    assert not other.reads(slug)
    assert (other.answered(slug).status_code, other.send(slug).status_code) == (401, 401)


def test_two_devices_never_see_each_others_comments(
    app: FastAPI, author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    """Also with the same password and the same name."""
    slug, other = mill[1], Guest(app)
    about = guest.about(slug, "river")
    mine = guest.writes(slug, about, said="Mine.")
    theirs = other.writes(slug, about, said="Theirs.")
    author.answer(author.number(mine["id"]), "To you.")
    assert [one["said"] for one in guest.own(slug)] == ["Mine."]
    assert other.own(slug) == [theirs]
    assert "To you." not in other.answered(slug).text
    assert guest.writer != other.writer


def test_the_name_this_device_gave_last(author: Commented, guest: Guest) -> None:
    slugs = [
        author.slug(author.chapter(title, p("One.")), audience="guests") for title in ("A", "B")
    ]
    guest.writes(slugs[0], name="Ann", said="First.")
    guest.writes(slugs[1], name="Ann Lee", said="Second.")
    for slug, said in zip(slugs, ("First.", "Second."), strict=True):
        found = guest.answered(slug).json()
        assert (found["name"], [one["said"] for one in found["comments"]]) == ("Ann Lee", [said])


def test_no_more_than_this_is_in_any_answer(
    author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    slug, key = mill[1], str(uuid4())
    sent, reply_key = guest.send(slug, guest.about(slug, "river"), key=key), str(uuid4())
    author.answer(author.number(key), key=reply_key)
    found = guest.answered(slug)
    assert keys(sent.json()) == GUEST_KEYS
    assert set(found.json()) == {"name", "comments", "can_write"}
    assert keys(found.json()["comments"]) == GUEST_KEYS
    assert set(found.json()["comments"][0]["replies"][0]) == {"id", "said", "written_at"}
    # A number would tell how many others there are.
    assert sent.json()["id"] == found.json()["comments"][0]["id"] == key
    assert found.json()["comments"][0]["replies"][0]["id"] == reply_key
    for secret in ("Test admin", guest.writer or "-", "before", "part_title"):
        assert secret not in sent.text + found.text
    for own in (key, reply_key, guest.writer or "-"):
        assert own not in json.dumps(author.comments())


def test_who_comes_next_on_a_shared_computer(
    author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    slug = mill[1]
    guest.writes(slug, name="Ann")
    assert guest.http.post("/api/read/leave").status_code == 204
    assert (guest.token, guest.writer) == (None, None)
    guest.enters()
    assert guest.answered(slug).json() == {"name": "", "comments": [], "can_write": True}
    assert author.comment()["name"] == "Ann"


# --- what may be read, and by whom


def test_only_a_part_for_guests_takes_comments(
    author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    piece_id, slug = mill
    guest.writes(slug)
    author.publish(piece_id)  # for anyone
    guest.refuses(403, "guests_only", slug)
    assert guest.answered(slug).json() == NO_COMMENTS
    author.take_down(slug)
    guest.refuses(404, "not_found", slug)
    assert guest.answered(slug).json() == {"error": "not_found"}
    author.publish(piece_id, audience="guests")
    assert len(guest.own(slug)) == 1
    author.ask("POST", "/trash", {"item": item(piece_id)})
    guest.refuses(404, "not_found", slug)
    assert guest.answered(slug).status_code == 404
    assert author.count() == 1


@pytest.mark.parametrize("password", [None, PASSWORD])
def test_what_is_not_to_be_read_is_answered_alike(
    app: FastAPI, author: Commented, mill: tuple[int, str], password: str | None
) -> None:
    author.take_down(mill[1])
    guest = Guest(app, password)
    slugs = [mill[1], "x" * 22, "x", "\u00e9" * 22, "enter", "leave"]
    answers = [answer for slug in slugs for answer in (guest.answered(slug), guest.send(slug))]
    assert {(a.status_code, a.content) for a in answers} == {(404, b'{"error":"not_found"}')}
    assert all(dict(one.headers) == dict(answers[0].headers) for one in answers)


def test_a_canceled_password_closes_them(app: FastAPI, author: Commented, guest: Guest) -> None:
    slug = author.slug(author.chapter("One", p("One.")), audience="guests")
    guest.writes(slug)
    author.cancel(1)
    guest.refuses(401, "guest_password", slug)
    answer = guest.answered(slug)
    assert (answer.status_code, answer.json()) == (401, {"error": "guest_password"})
    # They are there again with the next password.
    author.add_password(OTHER)
    guest.enters(OTHER)
    assert len(guest.own(slug)) == 1


@pytest.mark.parametrize("role", [Role.ADMIN, Role.CONTRIBUTOR, Role.REVIEWER])
def test_who_is_signed_in_writes_none(
    app: FastAPI, db: Session, author: Commented, guest: Guest, mill: tuple[int, str], role: Role
) -> None:
    slug = mill[1]
    guest.writes(slug)
    person = Guest(app, None)
    person.http.cookies = Owner(app, db, role).http.cookies
    person.http.cookies.set(WRITER_COOKIE, guest.writer or "")
    assert person.answered(slug).json() == NO_COMMENTS
    person.refuses(403, "guests_only", slug)
    # On a device that is in with a password too, they are a guest.
    person.enters()
    assert person.http.cookies.get(GUEST_COOKIE)
    assert len(person.own(slug)) == 1
    person.writes(slug)


# --- published again


def test_a_comment_stays_with_the_words_that_were_selected(
    author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    piece_id, slug = mill
    second, third = (guest.writes(slug, guest.about(slug, "river", nth)) for nth in (1, 2))
    author.write(
        piece_id, p("The river was low."), p("The river rose. The river fell. The river froze.")
    )
    assert [one["place"] for one in guest.own(slug)] == [20, 36]  # not yet published
    author.publish(piece_id, audience="guests")
    assert [one["place"] for one in guest.own(slug)] == [20 + 19, 36 + 19]
    author.write(piece_id, p("The river froze."))
    author.publish(piece_id, audience="guests")
    author.write(piece_id, p("It froze."))
    author.publish(piece_id, audience="guests")
    for one, was in zip(guest.own(slug), (second, third), strict=True):
        assert one == was | {"place": None, "is_gone": True}
    assert [(one["place"], one["is_gone"]) for one in author.comments()] == [(None, True)] * 2


def test_published_again_while_a_guest_writes(
    author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    piece_id, slug = mill
    rose, froze = guest.about(slug, "rose"), guest.about(slug, "froze")
    author.write(piece_id, p(f"{RAIN} Then the river froze."))
    author.publish(piece_id, audience="guests")
    guest.refuses(409, "words_gone", slug, rose)
    assert author.count() == 0
    # This place is beyond the end of the text now.
    assert guest.writes(slug, froze)["place"] == 18
    guest.writes(slug)  # about the whole part, which is always there


def test_what_stands_beside_the_words_is_from_the_copy(author: Commented, guest: Guest) -> None:
    """Also where the words were sent with other spaces."""
    slug = author.slug(author.chapter("One", p("a  b."), p("It  rained  hard.")), audience="guests")
    guest.writes(slug, {"words": "It rained", "before": "?", "after": " hard", "place": 90})
    found = author.comment()
    assert (found["before"], found["after"], found["place"]) == ("a  b.\n", "  hard.", 6)
    assert found["words"] == "It rained"


# --- sent twice


def test_the_same_key_again_is_the_same_comment(
    author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    piece_id, slug = mill
    about, key = guest.about(slug, "rose"), str(uuid4())
    made = guest.writes(slug, about, key=key)
    assert guest.writes(slug, about, key=key, name=" Ann ", said="Good.\n") == made
    # Also if the words are gone by then.
    author.write(piece_id, p("It fell."))
    author.publish(piece_id, audience="guests")
    assert guest.writes(slug, about, key=key) == made | {"place": None, "is_gone": True}
    assert author.count() == 1
    other = author.slug(author.chapter("Other", p("Two.")), audience="guests")
    guest.refuses(409, "key_used", other, key=key)


def test_the_same_key_with_other_words(
    app: FastAPI, author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    """What was typed since must not be taken for kept."""
    slug, key = mill[1], str(uuid4())
    about = guest.about(slug, "rose")
    guest.writes(slug, about, key=key)
    before, own = author.comments(), guest.own(slug)
    changed: list[Json] = [
        about | {"said": "Better."},
        about | {"name": "Lee"},
        guest.about(slug, "fell"),
        {},
    ]
    stranger = Guest(app)
    for more in changed:
        guest.refuses(409, "key_used", slug, more, key=key)
        stranger.refuses(409, "key_used", slug, more, key=key)
    assert (author.comments(), guest.own(slug), stranger.own(slug)) == (before, own, [])


def test_a_lost_answer_to_the_first_comment(
    author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    """The cookie that came with it is lost too."""
    slug, key = mill[1], str(uuid4())
    made, token = guest.writes(slug, key=key), guest.writer
    guest.http.cookies.delete(WRITER_COOKIE)
    assert guest.own(slug) == []
    assert guest.writes(slug, key=key) == made
    assert guest.writer == token
    assert guest.own(slug) == [made]
    # Or another was sent before it was tried again.
    guest.http.cookies.delete(WRITER_COOKIE)
    other = guest.writes(slug)
    assert guest.writer != token
    assert guest.own(slug) == [other]
    assert guest.writes(slug, key=key) == made
    assert guest.own(slug) == [made, other]
    assert author.count() == 2


@pytest.mark.parametrize("is_known", [False, True])
def test_two_presses_at_once(
    author: Commented,
    guest: Guest,
    mill: tuple[int, str],
    engine: Engine,
    root_engine: Engine,
    is_known: bool,
) -> None:
    slug, key = mill[1], str(uuid4())
    if is_known:
        guest.writes(slug)
    with ThreadPoolExecutor(2) as pool:
        with engine.connect() as holder:
            holder.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
            both = [pool.submit(guest.send, slug, key=key) for _ in range(2)]
            wait_for_lock_waits(root_engine, 2)
            holder.rollback()
        answers = [each.result(timeout=30) for each in both]
    assert [one.status_code for one in answers] == [200, 200]
    assert answers[0].json() == answers[1].json()
    # Whichever comes last, the device is the one that wrote it.
    assert len({one.cookies[WRITER_COOKIE] for one in answers}) == 1
    assert guest.own(slug)[-1:] == [answers[0].json()]
    assert author.count() == 1 + is_known


def test_taken_down_while_a_comment_is_sent(
    author: Commented, guest: Guest, mill: tuple[int, str], engine: Engine, root_engine: Engine
) -> None:
    slug = mill[1]
    with ThreadPoolExecutor(1) as pool, Session(engine) as other:
        other.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
        sending = pool.submit(guest.send, slug)
        wait_for_lock_waits(root_engine, 1)
        other.execute(update(Share).values(audience=Audience.PRIVATE, body=None))
        other.commit()
        assert sending.result(timeout=30).status_code == 404
    assert author.count() == 0


@pytest.mark.parametrize("what", ["canceled", "left"])
def test_a_password_that_ends_while_a_comment_is_sent(
    author: Commented,
    guest: Guest,
    mill: tuple[int, str],
    engine: Engine,
    root_engine: Engine,
    what: str,
) -> None:
    slug = mill[1]
    with ThreadPoolExecutor(1) as pool, Session(engine) as other:
        other.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
        sending = pool.submit(guest.send, slug)
        wait_for_lock_waits(root_engine, 1)
        if what == "canceled":
            author.cancel(1)
        else:
            author.run(delete(GuestDevice))
        other.commit()
        answer = sending.result(timeout=30)
    assert (answer.status_code, answer.json()) == (401, {"error": "guest_password"})
    assert author.count() == 0


# --- how many


def fill(author: Commented, count: int, **values: Any) -> None:
    now = datetime.now(UTC)
    row = {
        "part_title": "The Mill",
        "writer_hash": b"o" * 32,
        "name": "Ann",
        **dict.fromkeys(("words", "before", "after"), ""),
        "said": "Good.",
        "written_at": now,
    } | values
    author.run(insert(Comment).values([row | {"key": str(uuid4())} for _ in range(count)]))


def test_the_most_from_one_device_in_a_day(
    app: FastAPI, author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    slug, key = mill[1], str(uuid4())
    guest.writes(slug, key=key)
    own = hash_token(guest.writer or "")
    fill(author, MOST_A_DAY - 1, writer_hash=own)
    guest.refuses(429, "too_many_comments", slug)
    guest.writes(slug, key=key)  # nothing new
    Guest(app).writes(slug)
    a_day_ago = datetime.now(UTC) - timedelta(days=1)
    author.run(update(Comment).where(Comment.key == key).values(written_at=a_day_ago))
    guest.writes(slug)


def test_the_most_that_wait(
    app: FastAPI, author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    """From one password: whoever has it cannot stop those who have another."""
    slug, password_id = mill[1], 1
    fill(author, MOST_WAITING, password_id=password_id)
    author.add_password(OTHER)
    Guest(app, OTHER).writes(slug)
    guest.refuses(429, "too_many_comments", slug)
    author.deal_with(author.comments()[-1]["id"])  # not the one of the other password
    guest.writes(slug)
    guest.refuses(429, "too_many_comments", slug)
    # The author ends it with a new password, on the same device too.
    author.cancel(password_id)
    author.add_password("willow bridge candle hill")
    guest.enters("willow bridge candle hill")
    guest.writes(slug)


def test_many_comments_whose_sides_are_made_up(author: Commented, guest: Guest) -> None:
    """What a guest says stood beside the words is not what each later search goes by."""
    lines = [f"The river rose on day {n}, and then the old mill stood still." for n in range(1700)]
    assert len(" ".join(lines).split()) > 20_000
    slug = author.slug(author.chapter("Long", *map(p, lines)), audience="guests")
    whole = "\n".join(lines)
    at = whole.index("e", 60_000)
    made_up = {"words": "e", "before": "x" * 59 + "h", "after": "y" * 60, "place": at}
    guest.refuses(409, "words_gone", slug, made_up)  # nothing beside them is as it is there
    made_up["before"] = "x" * 50 + ", and then th"[-10:]
    place = guest.writes(slug, made_up)["place"]
    assert whole[:place].endswith("and then th")
    author.db.rollback()
    kept = author.db.scalars(select(Comment)).one()
    assert (kept.place, kept.before) == (place, whole[place - 60 : place])
    assert kept.after == whole[place + 1 : place + 61]
    names = ("share_id", "words", "before", "after", "place")
    fill(author, MOST_WAITING - 1, **{name: getattr(kept, name) for name in names})
    author.db.rollback()
    started = time.process_time()
    assert {one.placed.place for one in comments.every(author.db)} == {place}
    assert time.process_time() - started < 2


# --- the author


def test_the_order_of_the_list(app: FastAPI, author: Commented, guest: Guest) -> None:
    second = two_sections(author, "Second")
    first = author.chapter("First", p("One. Two."))
    author.move(first, before=second)
    slugs = {
        "first": author.slug(first, audience="guests"),
        "second": author.slug(second, audience="guests"),
        "sun": author.slug(second, B, "guests"),
        "rain": author.slug(second, A, "guests"),
        "down": author.slug(author.chapter("Down", p("Down.")), audience="guests"),
    }
    gone = author.chapter("Gone", p("Gone."))
    slugs["gone"] = author.slug(gone, audience="guests")
    for said, slug, words in (
        ("9", "gone", ""),
        ("8", "down", "Down."),
        ("7", "sun", "It shone."),
        ("6", "rain", ""),
        ("5", "second", "It shone."),
        ("4", "second", "First."),
        ("2", "first", "Two."),
        ("3", "first", "Two."),
        ("1", "first", "One."),
        ("0", "first", ""),
    ):
        about = guest.about(slugs[slug], words) if words else None
        guest.writes(slugs[slug], about, said=said)
    author.take_down(slugs["down"])
    author.ask("POST", "/trash", {"item": item(gone)})
    author.ask("DELETE", f"/trash/{gone}")
    author.take_down(slugs["gone"])
    found = author.comments()
    assert "".join(one["said"] for one in found) == "0123456789"
    assert [one["part"] and one["part"]["title"] for one in found][4:] == [
        *("Second", "Second", "Rain", "Sun", "Down", None),
    ]
    assert found[6]["part"]["heading_id"] == A
    # What is private has no copy to look in, which is not the same as gone.
    ways = {
        (one["place"] is not None, one["is_whole"], one["is_gone"]): one["said"] for one in found
    }
    assert ways == {
        (False, True, False): "9",  # about the whole part, also if that is not there
        (True, False, False): "7",
        (False, False, False): "8",
    }
    assert "".join(one["said"] for one in author.comments(second)) == "4567"
    assert author.comments(9_999) == []
    assert {part["slug"]: part["open_comments"] for part in author.parts()} == {
        slugs["first"]: 4,
        slugs["second"]: 2,
        slugs["rain"]: 1,
        slugs["sun"]: 1,
    }


@pytest.mark.parametrize("what", ["taken down", "moved", "deleted", "deleted and taken down"])
def test_the_author_keeps_every_comment(author: Commented, guest: Guest, what: str) -> None:
    piece_id = two_sections(author)
    other = author.chapter("Other", p("Two."))
    slug = author.slug(piece_id, A, "guests")
    made = guest.writes(slug, guest.about(slug, "It fell."))
    where: int | None = piece_id
    if what == "taken down":
        author.take_down(slug)
    elif what == "moved":
        author.move(piece_id, A, piece_id=other)
        where = other
    else:
        author.ask("POST", "/trash", {"item": item(piece_id)})
        author.ask("DELETE", f"/trash/{piece_id}")
        where = None
    if what == "deleted and taken down":
        author.take_down(slug)
        assert author.db.scalar(select(func.count()).select_from(Share)) == 0
    found = author.comment()
    assert (found["part_title"], found["words"]) == ("Rain", "It fell.")
    if what == "deleted and taken down":
        assert found["part"] is None
    else:
        assert (found["part"]["piece_id"], found["part"]["heading_id"]) == (where, A)
    # What was taken down has no copy, and all others still have theirs.
    has_copy = what in ("moved", "deleted")
    assert (found["place"], found["is_gone"]) == (made["place"] if has_copy else None, False)
    if what == "moved":
        assert guest.own(slug) == [made]
        assert [one["said"] for one in author.comments(other)] == [made["said"]]
        assert author.comments(piece_id) == []


def test_a_private_part_whose_chapter_is_deleted_goes_without_its_comments(
    author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    piece_id, slug = mill
    guest.writes(slug)
    author.take_down(slug)
    author.ask("POST", "/trash", {"item": item(piece_id)})
    author.ask("DELETE", f"/trash/{piece_id}")
    assert author.parts() == []  # which tidies up
    assert author.db.scalar(select(func.count()).select_from(Share)) == 0
    assert (author.comment()["part"], author.comment()["part_title"]) == (None, "The Mill")


def without_ids(replies: list[Json]) -> list[Json]:
    return [{name: reply[name] for name in ("said", "written_at")} for reply in replies]


def test_replies(app: FastAPI, author: Commented, guest: Guest, mill: tuple[int, str]) -> None:
    slug, key = mill[1], str(uuid4())
    made = guest.writes(slug)
    number = author.number(made["id"])
    path = f"/comments/{number}/replies"
    changed = author.answer(number, " Thank\r\nyou. ", key)
    assert author.answer(number, "Thank\nyou.", key) == changed == author.comment()
    author.refuse("key_used", "POST", path, {"key": key, "said": "Another."})
    assert author.comment() == changed
    (first,) = changed["replies"]
    assert (set(first), first["said"]) == ({"id", "said", "written_at"}, "Thank\nyou.")
    both = author.answer(number, "And more.")["replies"]
    assert [one["said"] for one in both] == ["Thank\nyou.", "And more."]
    assert without_ids(guest.own(slug)[0]["replies"]) == without_ids(both)
    other = author.number(Guest(app).writes(slug)["id"])
    for wrong in (f"/comments/{other}/replies/{first['id']}", f"{path}/999"):
        author.refuse("not_found", "DELETE", wrong)
    assert author.call("DELETE", f"{path}/{first['id']}")["replies"] == both[1:]
    assert without_ids(guest.own(slug)[0]["replies"]) == without_ids(both[1:])
    good = {"key": str(uuid4()), "said": "Good."}
    assert author.call("POST", path, good | {"said": " \n"}, 422) == {"error": "comment_missing"}
    for bad in (
        {"said": "x" * 4001},
        {"said": "a\0"},
        {"key": "x"},
        {"key": str(uuid1())},
        {"more": 1},
    ):
        author.refuse("invalid_request", "POST", path, good | bad)
    author.refuse("not_found", "POST", "/comments/999/replies", good)
    author.db.rollback()
    assert set(author.db.scalars(select(CommentReply.written_by))) == {author.id}


def test_how_many_wait(author: Commented, guest: Guest, mill: tuple[int, str]) -> None:
    def counts() -> tuple[int, bool]:
        found = author.call("GET")
        return found["comments_waiting"], found["has_comments"]

    piece_id, slug = mill
    assert counts() == (0, False)
    keys = [guest.writes(slug)["id"] for _ in range(2)]
    first, second = map(author.number, keys)
    assert counts() == (2, True)
    author.deal_with(first)
    # Also when its part is gone for good.
    author.ask("POST", "/trash", {"item": item(piece_id)})
    author.ask("DELETE", f"/trash/{piece_id}")
    author.take_down(slug)
    assert counts() == (1, True)
    author.deal_with(second)
    assert counts() == (0, True)
    for one in (first, second):
        author.call("DELETE", f"/comments/{one}", status=204)
    assert counts() == (0, False)


def test_dealt_with(author: Commented, guest: Guest, mill: tuple[int, str]) -> None:
    made = guest.writes(mill[1])
    number = author.number(made["id"])
    assert author.part()["open_comments"] == 1
    at = author.deal_with(number)["dealt_with_at"]
    assert at is not None
    assert author.deal_with(number)["dealt_with_at"] == at
    assert author.part()["open_comments"] == 0
    assert guest.own(mill[1]) == [made]  # the guest is not told
    assert author.deal_with(number, False)["dealt_with_at"] is None
    assert author.part()["open_comments"] == 1
    author.refuse("not_found", "POST", "/comments/999/dealt-with", {"dealt_with": True})
    path = f"/comments/{number}/dealt-with"
    author.refuse("invalid_request", "POST", path, {"dealt_with": None})


def test_deleting(author: Commented, guest: Guest, mill: tuple[int, str]) -> None:
    slug, key = mill[1], str(uuid4())
    guest.writes(slug, key=key)
    other = guest.writes(slug)
    number = author.number(key)
    author.answer(number)
    author.call("DELETE", f"/comments/{number}", status=204)
    author.refuse("not_found", "DELETE", f"/comments/{number}")
    assert guest.own(slug) == [other]
    author.db.rollback()
    assert author.db.scalar(select(func.count()).select_from(CommentReply)) == 0


def test_what_the_list_can_be_asked_for(author: Commented) -> None:
    assert author.comments() == []
    for wrong in ("0", "x", str(2**63)):
        author.refuse("invalid_request", "GET", f"/comments?piece_id={wrong}")


@pytest.mark.parametrize("role", [Role.CONTRIBUTOR, Role.REVIEWER])
def test_only_admins_have_to_do_with_comments(
    app: FastAPI, db: Session, guest: Guest, mill: tuple[int, str], role: Role
) -> None:
    key, other = guest.writes(mill[1])["id"], Commented(app, db, role)
    made = other.number(key)
    for method, path, body in (
        ("GET", "", None),
        ("POST", f"/{made}/replies", {"key": str(uuid4()), "said": "Good."}),
        ("DELETE", f"/{made}/replies/1", None),
        ("POST", f"/{made}/dealt-with", {"dealt_with": True}),
        ("DELETE", f"/{made}", None),
    ):
        other.refuse("not_allowed", method, f"/comments{path}", body)
        answer = guest.http.request(method, f"/api/sharing/comments{path}", json=body)
        assert (answer.status_code, answer.json()) == (401, {"error": "not_signed_in"})
    assert other.count() == 1


# --- a backup


def test_a_restored_backup_has_the_comments(
    author: Commented, guest: Guest, mill: tuple[int, str]
) -> None:
    piece_id, slug = mill
    guest.writes(slug, guest.about(slug, "rose"))
    author.answer(author.comment()["id"])
    before, own = author.comment(), guest.own(slug)
    backup = back_up(author.db)
    author.run(delete(Comment))
    restore(author.db, backup)
    assert author.comment() == before | {"place": None}
    assert author.parts() == []  # private, as all are
    assert guest.answered(slug).status_code == 404
    author.add_password(OTHER)
    author.publish(piece_id, audience="guests")
    guest.enters(OTHER)
    assert author.comment() == before
    assert guest.own(slug) == own
    # Nothing new gets the number of a comment that a page may still show.
    assert author.number(guest.writes(slug)["id"]) > before["id"] + 1000
