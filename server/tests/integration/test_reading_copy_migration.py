"""The migration for reading copies, on a list that has every other kind of file in it."""

from typing import Any

import pytest
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from clcbook.models import Layout, User
from tests.integration.conftest import Alembic, make_user
from tests.integration.test_migrating_hidden import stops_after
from tests.integration.test_migrations import schema_differences, version_number
from tests.integration.test_word_exports_migration import add, rows, values

BEFORE, THIS = "0014", "0015"
OLD = "enum('draft','word','everything')"
NEW = "enum('draft','word','everything','reading')"


@pytest.fixture
def listed(alembic: Alembic, engine: Engine) -> list[Any]:
    alembic.upgrade(BEFORE)
    with Session(engine) as db:
        user = make_user()
        db.add(user)
        db.flush()
        for layout in (Layout.WORD, Layout.EVERYTHING, Layout.DRAFT):
            add(db, user, layout)
        db.commit()
    return rows(engine)


def test_the_list_is_the_same_after_it_and_after_the_way_back(
    alembic: Alembic, engine: Engine, listed: list[Any]
) -> None:
    alembic.upgrade(THIS)
    assert rows(engine) == listed and values(engine) == NEW
    alembic.upgrade("head")
    assert schema_differences(engine) == []
    alembic.downgrade(BEFORE)
    assert rows(engine) == listed and values(engine) == OLD


def test_it_can_stop_before_and_after_its_one_statement(
    alembic: Alembic, engine: Engine, listed: list[Any]
) -> None:
    with stops_after(0, word="ALTER TABLE exports"), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert version_number(engine) == BEFORE and values(engine) == OLD
    with stops_after(0, word="UPDATE alembic_version"), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert version_number(engine) == BEFORE and values(engine) == NEW
    alembic.upgrade(THIS)
    assert version_number(engine) == THIS and rows(engine) == listed


def test_the_way_back_refuses_to_discard_a_reading_copy(
    alembic: Alembic, db: Session, admin: User, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    alembic.downgrade(THIS)
    add(db, admin, Layout.EVERYTHING)
    db.commit()
    kept = rows(engine)
    add(db, admin, Layout.READING)
    db.commit()
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert version_number(engine) == THIS and rows(engine) != kept
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade(BEFORE)
    assert rows(engine) == kept and values(engine) == OLD
