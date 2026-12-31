"""More requests at once than there are threads and connections together."""

import asyncio
import threading
import time
from collections import Counter
from collections.abc import Awaitable, Callable, Iterator
from functools import partial

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.auth.guard import public
from clcbook.config import Settings
from clcbook.db import DbSession
from clcbook.models import Role
from tests.factories import ORIGIN
from tests.integration.test_sharing import Author as Sharer
from tests.integration.test_texts import Author, sent
from tests.unit.test_document import p

# A connection is waited for twice as long, and then the answer is 503.
SOON = 15


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


@pytest.fixture
def author(app: FastAPI, db: Session) -> Author:
    return Author(app, db, Role.ADMIN)


def ask[Told](
    app: FastAPI,
    author: Author,
    visit: Callable[[httpx.AsyncClient, httpx.AsyncClient], Awaitable[Told]],
) -> Told:
    """`visit` gets the browsers of the author and of a reader, both on one loop, as in the server.
    A TestClient has a loop for each request."""

    async def on_one_loop() -> Told:
        browser = partial(
            httpx.AsyncClient,
            transport=httpx.ASGITransport(app, raise_app_exceptions=False),
            base_url=ORIGIN,
            headers={"Origin": ORIGIN},
        )
        async with browser(cookies=author.http.cookies) as own, browser() as reader:
            return await visit(own, reader)

    return asyncio.run(on_one_loop())


def test_a_hundred_mixed_requests_all_get_an_answer(
    app: FastAPI, author: Author, db: Session
) -> None:
    piece = author.chapter("One", p("So it was."))
    slug = Sharer(app, db).publish(piece)["slug"]
    token = author.open(piece)
    save = sent(token, author.read(piece)["revision"], p("So it is."))
    read = ("/api/me", "/api/outline", f"/api/pieces/{piece}", "/api/photos", "/api/sources")

    async def visit(own: httpx.AsyncClient, reader: httpx.AsyncClient) -> list[httpx.Response]:
        asked = []
        for at in range(50):
            asked.append(own.get(read[at % len(read)]))
            asked.append(reader.get("/api/read" if at % 2 else f"/api/read/{slug}"))
        asked.append(own.put(f"/api/pieces/{piece}/text", json=save))
        return await asyncio.gather(*asked)

    began = time.monotonic()
    answers = ask(app, author, visit)
    took = time.monotonic() - began
    assert Counter(answer.status_code for answer in answers) == {200: 101}
    assert took < SOON


def test_readers_whose_pages_take_long_leave_room_for_a_save(app: FastAPI, author: Author) -> None:
    """With a route that is added later, so it holds for each that says who may use it."""
    piece = author.chapter("One", p("So it was."))
    token = author.open(piece)
    save = sent(token, author.read(piece)["revision"], p("So it is."))
    go_on = threading.Event()

    @app.get("/api/later", dependencies=[public()])
    def later(db: DbSession) -> None:
        db.execute(text("SELECT 1"))
        assert go_on.wait(2 * SOON)

    async def visit(
        own: httpx.AsyncClient, reader: httpx.AsyncClient
    ) -> tuple[int, float, list[int]]:
        readers = [asyncio.create_task(reader.get("/api/later")) for _ in range(100)]
        await asyncio.sleep(1)
        began = time.monotonic()
        try:
            saved = await asyncio.wait_for(own.put(f"/api/pieces/{piece}/text", json=save), SOON)
            took = time.monotonic() - began
        finally:
            go_on.set()
        return saved.status_code, took, [one.status_code for one in await asyncio.gather(*readers)]

    status, took, read = ask(app, author, visit)
    assert (status, read) == (200, [200] * 100)
    assert took < 5
