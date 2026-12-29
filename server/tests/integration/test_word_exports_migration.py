"""The migration that lets the list of PDFs hold Word files, on one that has PDFs in it."""

from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from clcbook.exports import jobs
from clcbook.models import Layout, User
from tests.integration.conftest import HEAD, NOW, Alembic, make_user
from tests.integration.test_exports_migration import export
from tests.integration.test_migrating_hidden import stops_after
from tests.integration.test_migrations import schema_differences, version_number

BEFORE, THIS = "0005", "0007"


def add(db: Session, user: User, layout: Layout) -> None:
    job = jobs.add(db, layout.value, user.id, NOW)
    db.add(export(job, layout=layout, created_by=user.id))
    db.flush()


def rows(engine: Engine) -> list[Any]:
    with engine.connect() as connection:
        return [
            tuple(row)
            for table in ("jobs", "exports")
            for row in connection.execute(text(f"SELECT * FROM {table} ORDER BY id"))
        ]


def values(engine: Engine) -> str:
    with engine.connect() as connection:
        found = connection.scalar(
            text(
                "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_NAME = 'exports' "
                "AND COLUMN_NAME = 'layout' AND TABLE_SCHEMA = DATABASE()"
            )
        )
        return str(found)


@pytest.fixture
def drafts(alembic: Alembic, engine: Engine) -> list[Any]:
    """Two PDFs in the list, before the migration."""
    alembic.upgrade(BEFORE)
    with Session(engine) as db:
        user = make_user()
        db.add(user)
        db.flush()
        for _ in range(2):
            add(db, user, Layout.DRAFT)
        db.commit()
    return rows(engine)


def test_the_pdfs_are_the_same_after_it_and_after_the_way_back(
    alembic: Alembic, engine: Engine, drafts: list[Any]
) -> None:
    alembic.upgrade(THIS)
    assert rows(engine) == drafts and values(engine) == "enum('draft','word')"
    alembic.upgrade("head")
    assert schema_differences(engine) == []
    alembic.downgrade(BEFORE)
    assert rows(engine) == drafts and values(engine) == "enum('draft')"


def test_it_can_stop_before_and_after_its_one_statement(
    alembic: Alembic, engine: Engine, drafts: list[Any]
) -> None:
    with stops_after(0, word="ALTER TABLE exports"), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert version_number(engine) == BEFORE and values(engine) == "enum('draft')"
    with stops_after(0, word="UPDATE alembic_version"), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert version_number(engine) == BEFORE and values(engine) == "enum('draft','word')"
    alembic.upgrade(THIS)
    assert version_number(engine) == THIS and rows(engine) == drafts


def test_the_way_back_refuses_to_discard_a_word_file(
    alembic: Alembic, db: Session, admin: User, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    add(db, admin, Layout.DRAFT)
    db.commit()
    kept = rows(engine)
    add(db, admin, Layout.WORD)
    db.commit()
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert version_number(engine) == HEAD and len(rows(engine)) == 4
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    with stops_after(0, word="ALTER TABLE exports"), pytest.raises(ConnectionError):
        alembic.downgrade(BEFORE)
    alembic.downgrade(BEFORE)
    assert rows(engine) == kept and values(engine) == "enum('draft')"
