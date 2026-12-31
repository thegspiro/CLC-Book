"""What the whole app answers to people without an account: nobody, and a guest with a password.

test_guard.py looks at what each route says of itself. This asks each one, so it also finds a route
whose guard lets in too many.
"""

import re
from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from fastapi import FastAPI
from fastapi.routing import iter_route_contexts
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.config import Settings
from clcbook.models import Audience, Piece, PieceKind, Place, Share
from clcbook.sharing import passwords
from clcbook.sharing.reading import GUEST_COOKIE
from tests.factories import ORIGIN
from tests.integration.conftest import NOW, make_user
from tests.unit.test_document import doc, p

# All that may be asked for without an account. Add to it only what is meant for the internet.
OPEN = {
    ("GET", "/api/health"),
    ("HEAD", "/api/health"),
    ("GET", "/api/site"),
    ("POST", "/api/setup/options"),
    ("POST", "/api/setup/verify"),
    ("POST", "/api/auth/options"),
    ("POST", "/api/auth/verify"),
    ("POST", "/api/auth/recover"),
    ("POST", "/api/auth/sign-out"),
    ("GET", "/api/read"),
    ("GET", "/api/read/{slug}"),
    ("GET", "/api/read/{slug}/comments"),
    ("POST", "/api/read/{slug}/comments"),
    ("POST", "/api/read/enter"),
    ("POST", "/api/read/leave"),
}
SLUG = "a" * 22
# For the parameters that are no number.
WORDS = {"slug": SLUG, "look": "open", "page_size": "6x9", "size": "small"}
REFUSED = (401, {"error": "not_signed_in"})


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


@pytest.fixture
def guest_token(db: Session) -> str:
    """Of a device that a password let in, in a book with a chapter that is for guests."""
    author = make_user()
    text = doc(p("So it was."))
    chapter = Piece(
        kind=PieceKind.CHAPTER,
        place=Place.BODY,
        position=1,
        title="The Mill",
        text=text,
        words=3,
        updated_at=NOW,
    )
    db.add_all([author, chapter])
    db.flush()
    about = {"piece_id": chapter.id, "title": "The Mill", "body": {"blocks": []}, "fine": []}
    db.add(Share(slug=SLUG, audience=Audience.GUESTS, **about))
    author_id = author.id
    db.commit()
    now = datetime.now(UTC)
    passwords.add(db, "Family", "stone river maple lamp", author_id, now)
    db.commit()
    return passwords.enter(db, "stone river maple lamp", None, None, now)


def visitor(app: FastAPI, guest_token: str | None) -> TestClient:
    client = TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN})
    if guest_token is not None:
        client.cookies.set(GUEST_COOKIE, guest_token)
    return client


def routes(app: FastAPI) -> set[tuple[str, str]]:
    """Every method of every route, those of included routers too."""
    found = set()
    for route in iter_route_contexts(app.routes):
        methods = getattr(route.original_route, "methods", None)
        assert methods and route.path, f"{route.path} is no route that this test can ask"
        found |= {(method, route.path) for method in methods}
    return found


def filled(path: str) -> str:
    return re.sub(r"\{(\w+)(?::int)?\}", lambda name: WORDS.get(name[1], "1"), path)


def answering(client: TestClient, asked: set[tuple[str, str]]) -> list[str]:
    """Those that do anything but say that nobody is signed in."""
    found = []
    for method, path in sorted(asked):
        answer = client.request(method, filled(path), json={})
        is_json = answer.headers.get("content-type") == "application/json"
        if (answer.status_code, answer.json() if is_json else None) != REFUSED:
            found.append(f"{method} {path} answers {answer.status_code}")
    return found


@pytest.mark.parametrize("who", ["nobody", "a guest"])
def test_only_these_answer_who_has_no_account(app: FastAPI, guest_token: str, who: str) -> None:
    every = routes(app)
    assert every >= OPEN, f"no longer there, so take it out of OPEN: {sorted(OPEN - every)}"
    assert len(every - OPEN) > 90  # the sweep sees the included routes
    client = visitor(app, guest_token if who == "a guest" else None)

    def reads() -> int:
        status: int = client.get(f"/api/read/{SLUG}").status_code
        return status

    allowed = 200 if who == "a guest" else 401
    assert reads() == allowed
    found = answering(client, every - OPEN)
    assert not found, f"open to {who}, and not in OPEN: {found}"
    assert reads() == allowed  # so it was a guest all the way through
    # None of these is refused as if it needed an account, or it does not belong in OPEN.
    for method, path in sorted(OPEN):
        answer = visitor(app, None).request(method, filled(path), json={})
        assert not answer.content or answer.json() != REFUSED[1], f"{method} {path} is not open"


def test_a_route_without_a_guard_is_found(app: FastAPI, guest_token: str) -> None:
    @app.get("/api/test/{piece_id}")
    def forgotten(piece_id: int) -> int:
        return piece_id

    added = routes(app) - routes(create_app(app.state.settings))
    assert added == {("GET", "/api/test/{piece_id}")}
    for token in (None, guest_token):
        found = answering(visitor(app, token), added)
        assert found == ["GET /api/test/{piece_id} answers 200"]
