"""GET /api/backups/status, for the admin alone."""

import json
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.auth.guard import COOKIE
from clcbook.auth.sessions import add_session
from clcbook.config import Settings
from clcbook.models import Passkey, Role, User
from tests.factories import ORIGIN
from tests.integration.conftest import make_user

SignInAs = Callable[..., TestClient]


@pytest.fixture
def sign_in_as(db: Session, settings: Settings, tmp_path: Path) -> Iterator[SignInAs]:
    app = create_app(settings.model_copy(update={"backup_dir": tmp_path}))

    def sign_in(role: Role | None, created_at: datetime | None = None) -> TestClient:
        client = TestClient(app, base_url=ORIGIN)
        if role is not None:
            user = make_user(role=role, created_at=created_at or datetime.now(UTC))
            db.add(user)
            db.flush()
            client.cookies.set(COOKIE, add_session(db, user, "test", datetime.now(UTC)))
            db.commit()
        return client

    yield sign_in
    app.state.engine.dispose()


def test_only_the_admin_may_ask(sign_in_as: SignInAs) -> None:
    assert sign_in_as(None).get("/api/backups/status").status_code == 401
    for role in (Role.CONTRIBUTOR, Role.REVIEWER):
        assert sign_in_as(role).get("/api/backups/status").status_code == 403


def test_the_state_and_the_reason(sign_in_as: SignInAs, tmp_path: Path) -> None:
    (tmp_path / "status.json").write_text(
        json.dumps(
            {
                "finished_at": "2026-03-02T03:00:09Z",
                "ok": False,
                "message": "The drive is full.",
                "last_success": "2026-03-01T03:00:09Z",
                "database_file": None,
                "files_copied": 0,
            }
        )
    )
    answer = sign_in_as(Role.ADMIN).get("/api/backups/status")
    assert answer.status_code == 200
    assert answer.json() == {
        "state": "failed",
        "last_success": "2026-03-01T03:00:09Z",
        "message": "The drive is full.",
        "needs_attention": True,
    }


def test_no_backup_yet_is_a_warning_a_day_after_the_first_passkey(
    sign_in_as: SignInAs, db: Session
) -> None:
    now = datetime.now(UTC)
    # An account that is older than any passkey starts no clock: there was nothing to back up.
    client = sign_in_as(Role.ADMIN, now - timedelta(days=3))

    def add_passkey(age: timedelta, credential_id: bytes) -> None:
        db.add(
            Passkey(
                user_id=db.scalars(select(User.id)).first(),
                credential_id=credential_id,
                public_key=b"key",
                sign_count=0,
                label="Phone",
                transports=[],
                created_at=now - age,
            )
        )
        db.commit()

    def asked() -> tuple[str, bool]:
        answer = client.get("/api/backups/status").json()
        return answer["state"], answer["needs_attention"]

    assert asked() == ("never", False)
    add_passkey(timedelta(hours=23), b"new")
    assert asked() == ("never", False)
    add_passkey(timedelta(hours=25), b"old")  # the first one counts
    assert asked() == ("never", True)
