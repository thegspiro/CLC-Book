"""The engine and the request transaction, against a real server."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta, timezone
from typing import Annotated

import pytest
from fastapi import Depends
from fastapi.exceptions import FastAPIError
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import DataError, StatementError
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.audit import record
from clcbook.config import Settings
from clcbook.db import DbSession, get_db, make_engine
from clcbook.errors import ApiError
from clcbook.models import AuditEntry, User
from tests.factories import ORIGIN, make_settings
from tests.integration.conftest import make_user


def test_connections_are_utc_and_strict(engine: Engine) -> None:
    with engine.connect() as connection:
        zone, mode = connection.execute(text("SELECT @@time_zone, @@sql_mode")).one()
        assert zone == "+00:00"
        assert "STRICT_ALL_TABLES" in mode.split(",")


def test_too_long_a_value_is_refused_not_cut(db: Session) -> None:
    db.add(make_user(display_name="x" * 121))
    with pytest.raises(DataError):
        db.flush()


def test_password_with_any_characters_signs_in(settings: Settings, root_engine: Engine) -> None:
    password = "p@ss:/w?rd#% é€✓"
    with root_engine.connect() as connection:
        connection.execute(text("DROP USER IF EXISTS odd"))
        connection.execute(text("CREATE USER odd IDENTIFIED BY :password"), {"password": password})
        connection.execute(text(f"GRANT ALL ON {settings.db_name}.* TO odd"))
    values = settings.model_dump() | {"db_user": "odd", "db_password": password}
    odd = make_engine(make_settings(**values))
    try:
        with odd.connect() as connection:
            assert connection.scalar(text("SELECT CURRENT_USER()")).startswith("odd@")
    finally:
        odd.dispose()


def test_times_come_back_as_utc_with_microseconds(db: Session) -> None:
    east = timezone(timedelta(hours=5))
    db.add(make_user(created_at=datetime(2026, 3, 1, 17, 0, 0, 123456, tzinfo=east)))
    db.commit()
    user = db.scalars(select(User)).one()
    assert user.created_at == datetime(2026, 3, 1, 12, 0, 0, 123456, tzinfo=UTC)
    assert user.created_at.tzinfo is UTC
    assert user.disabled_at is None
    stored = db.scalar(text("SELECT CAST(created_at AS CHAR) FROM users"))
    assert stored == "2026-03-01 12:00:00.123456"


def test_time_without_a_zone_is_refused(db: Session) -> None:
    db.add(make_user(created_at=datetime(2026, 3, 1, 12, 0)))
    with pytest.raises(StatementError, match="time zone"):
        db.flush()


@pytest.fixture
def client(db: Session, settings: Settings) -> Iterator[TestClient]:
    app = create_app(settings)

    @app.post("/test/{outcome}")
    def add_user(outcome: str, request_db: DbSession) -> dict[str, str]:
        request_db.add(make_user(handle=b"h" * 64))
        if outcome == "refused":
            request_db.flush()
            raise ApiError(403, "no")
        if outcome == "crash":
            request_db.flush()
            raise RuntimeError("boom")
        if outcome == "logged-refusal":
            request_db.commit()  # stands for consuming a challenge
            record(request_db, "refused", None, None)
            request_db.commit()
            raise ApiError(403, "no")
        return {"status": "ok"}

    with TestClient(app, raise_server_exceptions=False, headers={"Origin": ORIGIN}) as client:
        yield client
    app.state.engine.dispose()


def count_users(db: Session) -> int:
    db.rollback()  # start a new snapshot
    return len(db.scalars(select(User)).all())


def test_request_is_committed_when_it_succeeds(client: TestClient, db: Session) -> None:
    assert client.post("/test/ok").status_code == 200
    assert count_users(db) == 1


@pytest.mark.parametrize(("outcome", "status"), [("refused", 403), ("crash", 500)])
def test_request_is_rolled_back_when_it_raises(
    client: TestClient, db: Session, outcome: str, status: int
) -> None:
    assert client.post(f"/test/{outcome}").status_code == status
    assert count_users(db) == 0


def test_failed_commit_is_not_answered_as_success(client: TestClient, db: Session) -> None:
    db.add(make_user(handle=b"h" * 64))
    db.commit()
    # The route adds the same handle and returns without flushing, so only the commit fails.
    response = client.post("/test/ok")
    assert response.status_code == 500
    assert response.json() == {"error": "server_error"}


def test_refusal_is_logged_and_what_was_consumed_stays_consumed(
    client: TestClient, db: Session
) -> None:
    assert client.post("/test/logged-refusal").status_code == 403
    assert count_users(db) == 1
    assert [entry.action for entry in db.scalars(select(AuditEntry))] == ["refused"]


def test_get_db_cannot_be_used_so_as_to_commit_after_the_response(settings: Settings) -> None:
    app = create_app(settings)

    def late(db: Annotated[Session, Depends(get_db)]) -> None:
        pass

    with pytest.raises(FastAPIError, match="scope"):
        app.get("/test/late")(late)
