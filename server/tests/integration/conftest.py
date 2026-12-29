"""A real MySQL for the whole run, and an empty database for every test."""

import os
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, create_engine, select, text
from sqlalchemy.engine import URL
from sqlalchemy.orm import Session
from testcontainers.community.mysql import MySqlContainer

from clcbook.auth.passkeys import (
    begin_registration,
    begin_sign_in,
    finish_registration,
    finish_sign_in,
)
from clcbook.auth.tokens import AuthError
from clcbook.config import Settings
from clcbook.db import make_engine
from clcbook.models import AuditEntry, Passkey, Role, User
from tests.factories import make_settings
from tests.soft_passkey import SoftPasskey

ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"
# The newest migration. Its number can change until it is released.
HEAD = ScriptDirectory.from_config(Config(ALEMBIC_INI)).get_current_head()
DATABASE = "clcbook"
PASSWORD = "not-a-real-password"


class Alembic:
    """The same commands an operator runs, reading the same environment."""

    def upgrade(self, revision: str) -> None:
        command.upgrade(Config(ALEMBIC_INI), revision)

    def downgrade(self, revision: str) -> None:
        command.downgrade(Config(ALEMBIC_INI), revision)


@pytest.fixture(scope="session")
def mysql() -> Iterator[MySqlContainer]:
    with MySqlContainer(
        "mysql:9.7",
        username="clcbook",
        password=PASSWORD,
        root_password=PASSWORD,
        dbname=DATABASE,
    ) as container:
        yield container


@pytest.fixture(scope="session")
def root_engine(mysql: MySqlContainer) -> Iterator[Engine]:
    url = URL.create(
        "mysql+pymysql",
        username="root",
        password=PASSWORD,
        host=mysql.get_container_host_ip(),
        port=mysql.get_exposed_port(3306),
    )
    engine = create_engine(url)
    yield engine
    engine.dispose()


@pytest.fixture
def settings(
    mysql: MySqlContainer, root_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> Settings:
    """Settings for an empty database, also put in the environment for Alembic."""
    with root_engine.connect() as connection:
        connection.execute(text(f"DROP DATABASE IF EXISTS {DATABASE}"))
        connection.execute(text(f"CREATE DATABASE {DATABASE}"))
    settings = make_settings(
        db_host=mysql.get_container_host_ip(),
        db_port=mysql.get_exposed_port(3306),
        db_password=PASSWORD,
    )
    for name, value in settings.model_dump(mode="json").items():
        monkeypatch.setenv(name.upper(), str(value))
    monkeypatch.setenv("DB_PASSWORD", PASSWORD)
    monkeypatch.delenv("ALLOW_DATA_LOSS", raising=False)
    assert os.environ["DB_NAME"] == DATABASE
    return settings


@pytest.fixture
def engine(settings: Settings) -> Iterator[Engine]:
    engine = make_engine(settings)
    yield engine
    engine.dispose()


@pytest.fixture
def alembic(settings: Settings) -> Alembic:
    return Alembic()


@pytest.fixture
def db(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    alembic.upgrade("head")
    with Session(engine) as session:
        yield session


def make_user(**overrides: object) -> User:
    values: dict[str, object] = {
        "handle": os.urandom(64),
        "display_name": "Test Admin",
        "role": Role.ADMIN,
        "created_at": datetime.now(UTC),
    }
    return User(**(values | overrides))


@pytest.fixture
def admin(db: Session) -> User:
    user = make_user()
    db.add(user)
    db.commit()
    return user


@pytest.fixture
def engine_with_one_user(admin: User, engine: Engine) -> Engine:
    return engine


NOW = datetime(2026, 3, 1, 12, 0, tzinfo=UTC)


@pytest.fixture
def soft_passkey(settings: Settings) -> SoftPasskey:
    return SoftPasskey(settings.rp_id, settings.public_origin)


def register(
    db: Session, user: User, settings: Settings, passkey: SoftPasskey, label: str = "Laptop"
) -> Passkey:
    c = begin_registration(db, user, settings, NOW)
    return finish_registration(
        db, user, c.challenge_id, passkey.create(c.options), label, settings, NOW
    )


@pytest.fixture
def signed_up_admin(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey
) -> User:
    register(db, admin, settings, soft_passkey)
    return admin


@dataclass
class SignedUp:
    db: Session
    user: User
    settings: Settings
    passkey: SoftPasskey

    def sign_in(self, passkey: SoftPasskey | None = None, now: datetime = NOW) -> User:
        s = begin_sign_in(self.db, self.settings, NOW)
        answer = (passkey or self.passkey).get(s.options)
        return finish_sign_in(self.db, s.challenge_id, answer, self.settings, now)


@pytest.fixture
def signed_up(
    db: Session, signed_up_admin: User, settings: Settings, soft_passkey: SoftPasskey
) -> SignedUp:
    return SignedUp(db, signed_up_admin, settings, soft_passkey)


def actions(db: Session) -> list[tuple[str, str | None]]:
    """The audit log as (action, reason), oldest first."""
    db.rollback()  # start a new snapshot
    entries = db.scalars(select(AuditEntry).order_by(AuditEntry.id))
    return [(e.action, (e.detail or {}).get("reason")) for e in entries]


def wait_for_lock_waits(root_engine: Engine, count: int) -> None:
    """Returns once this many transactions are waiting for a lock."""
    deadline = time.monotonic() + 20
    waiting = 0
    while waiting < count and time.monotonic() < deadline:
        time.sleep(0.05)
        with root_engine.connect() as watcher:
            waiting = watcher.scalar(
                text(
                    "SELECT COUNT(DISTINCT REQUESTING_ENGINE_TRANSACTION_ID) "
                    "FROM performance_schema.data_lock_waits"
                )
            )
    assert waiting >= count, "the attempts never met"


def race(
    engine: Engine, root_engine: Engine, lock: str, attempts: list[Callable[[Session], object]]
) -> list[str]:
    """Runs the attempts at once, each on its own connection, and returns how each ended.

    `lock` selects the row they compete for. It is held until every attempt waits for it, so
    that all have read it before any can change it.
    """

    def run(attempt: Callable[[Session], object]) -> str:
        with Session(engine) as session:
            try:
                attempt(session)
            except AuthError as error:
                return error.code
            session.commit()
            return "ok"

    with ThreadPoolExecutor(len(attempts)) as pool:
        with engine.connect() as holder:
            assert holder.execute(text(lock)).all()
            futures = [pool.submit(run, attempt) for attempt in attempts]
            wait_for_lock_waits(root_engine, len(attempts))
            holder.rollback()
        return sorted(f.result(timeout=30) for f in futures)
