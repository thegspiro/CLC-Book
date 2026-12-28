"""A real MySQL for the whole run, and an empty database for every test."""

import os
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.engine import URL
from sqlalchemy.orm import Session
from testcontainers.community.mysql import MySqlContainer

from clcbook.config import Settings
from clcbook.db import make_engine
from clcbook.models import Role, User
from tests.factories import make_settings

ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"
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
