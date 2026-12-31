"""The engine, where no database is needed."""

import asyncio
import traceback

import anyio.to_thread
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError
from sqlalchemy.pool import QueuePool

from clcbook import db
from clcbook.app import create_app
from clcbook.attached.routes import Drawing
from clcbook.db import make_engine
from clcbook.exports import pictures
from tests.factories import ORIGIN, make_settings

PASSWORD = "p@ss:/w?rd#%hunter2"


def test_url_carries_the_settings_as_they_are() -> None:
    url = make_engine(make_settings(db_password=PASSWORD)).url
    assert (url.host, url.port, url.database, url.username) == ("db", 3306, "clcbook", "clcbook")
    assert url.password == PASSWORD
    assert url.query["charset"] == "utf8mb4"


def test_pool_checks_and_recycles_connections() -> None:
    engine = make_engine(make_settings())
    assert engine.pool._pre_ping
    assert engine.pool._recycle == 3600
    assert not engine.echo


def test_password_is_not_shown() -> None:
    engine = make_engine(make_settings(db_password=PASSWORD))
    assert "hunter2" not in f"{engine!r} {engine.url!r} {engine.url}"


def test_password_is_not_in_a_connection_error() -> None:
    engine = make_engine(make_settings(db_host="127.0.0.1", db_port=1, db_password="hunter2 é✓"))
    with pytest.raises(OperationalError) as error:
        engine.connect()
    assert "hunter2" not in "".join(traceback.format_exception(error.value)) + repr(error.value)


def test_creating_the_app_does_not_connect() -> None:
    app = create_app(make_settings(db_host="127.0.0.1", db_port=1))
    assert app.state.engine.pool.checkedin() == 0
    assert app.state.engine.pool.checkedout() == 0


def test_whoever_has_a_connection_finds_a_thread() -> None:
    async def threads() -> float:
        return anyio.to_thread.current_default_thread_limiter().total_tokens

    assert asyncio.run(threads()) > db.AT_ONCE
    # Those that keep a turn for long, all of them together with all readers, leave some for a save.
    assert db.AT_ONCE > Drawing.MOST_ASKING + pictures.MOST_ASKING + db.OPEN_AT_ONCE
    pool = make_engine(make_settings()).pool
    assert isinstance(pool, QueuePool)
    assert (pool.size() + pool._max_overflow) * 2 / 3 > db.OPEN_AT_ONCE


@pytest.mark.parametrize(
    ("full", "method", "path", "status"),
    [
        ("AT_ONCE", "GET", "/api/me", 503),
        ("AT_ONCE", "GET", "/api/read", 503),
        ("AT_ONCE", "GET", "/api/health", 200),
        ("OPEN_AT_ONCE", "GET", "/api/read", 503),
        ("OPEN_AT_ONCE", "POST", "/api/auth/options", 503),
        ("OPEN_AT_ONCE", "GET", "/api/health", 200),
        ("OPEN_AT_ONCE", "GET", "/api/me", 401),
    ],
)
def test_too_long_a_wait_for_a_turn_is_503(
    monkeypatch: pytest.MonkeyPatch, full: str, method: str, path: str, status: int
) -> None:
    monkeypatch.setattr(db, full, 0)
    monkeypatch.setattr(db, "TURN_SECONDS", 0.05)
    with TestClient(create_app(make_settings()), base_url=ORIGIN) as client:
        answer = client.request(method, path, headers={"Origin": ORIGIN})
    assert answer.status_code == status
    if status == 503:
        assert answer.json() == {"error": "unavailable"}


def test_a_turn_is_given_back_however_it_ends() -> None:
    async def take() -> None:
        turns = db.Turns()
        for is_open in (True, False):
            with pytest.raises(RuntimeError, match="boom"):
                async with turns.one(is_open=is_open):
                    raise RuntimeError("boom")
            # Whoever goes while waiting takes nothing along.
            for _ in range(db.AT_ONCE):
                await turns._all.acquire()
            waiting = asyncio.create_task(turns.one(is_open=is_open).__aenter__())
            await asyncio.sleep(0)
            await asyncio.sleep(0)
            waiting.cancel()
            await asyncio.wait([waiting])
            assert waiting.cancelled()
            for _ in range(db.AT_ONCE):
                turns._all.release()
            assert (turns._all._value, turns._open._value) == (db.AT_ONCE, db.OPEN_AT_ONCE)

    asyncio.run(take())
