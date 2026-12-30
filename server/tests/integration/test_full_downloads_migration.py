"""The migration for exports of everything, on a list that has PDFs and Word files in it."""

from typing import Any

import pytest
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from clcbook.models import Layout, User
from tests.integration.conftest import Alembic, make_user
from tests.integration.test_migrating_hidden import stops_after
from tests.integration.test_migrations import schema_differences, version_number
from tests.integration.test_word_exports_migration import add, rows, values

BEFORE, THIS = "0007", "0008"
OLD, NEW = "enum('draft','word')", "enum('draft','word','everything')"


@pytest.fixture
def listed(alembic: Alembic, engine: Engine) -> list[Any]:
    """A PDF and two Word files in the list, before the migration."""
    alembic.upgrade(BEFORE)
    with Session(engine) as db:
        user = make_user()
        db.add(user)
        db.flush()
        for layout in (Layout.WORD, Layout.DRAFT, Layout.WORD):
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


def test_the_way_back_refuses_to_discard_a_full_download(
    alembic: Alembic, db: Session, admin: User, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    add(db, admin, Layout.DRAFT)
    add(db, admin, Layout.WORD)
    db.commit()
    kept = rows(engine)
    add(db, admin, Layout.EVERYTHING)
    db.commit()
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert version_number(engine) == THIS and len(rows(engine)) == 6
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    with stops_after(0, word="ALTER TABLE exports"), pytest.raises(ConnectionError):
        alembic.downgrade(BEFORE)
    alembic.downgrade(BEFORE)
    assert rows(engine) == kept and values(engine) == OLD
