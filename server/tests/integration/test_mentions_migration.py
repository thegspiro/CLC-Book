"""The migration that adds the places that were said no to, on a book in use."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from clcbook.models import Base, MentionRefusal, SubjectVersion, User
from tests.integration.conftest import NOW, Alembic
from tests.integration.test_exports_migration import write_a_book
from tests.integration.test_migrating_sources import stops_after
from tests.integration.test_migrations import (
    ATTACHED_TABLES,
    COMMENT_TABLES,
    EXPECTED_TABLES,
    LINK_TABLES,
    MENTION_TABLES,
    PASSAGE_TABLES,
    PHOTO_TABLES,
    SHARING_TABLES,
    UPLOAD_TABLES,
    schema_differences,
    tables,
    version_number,
)
from tests.integration.test_subjects_migration import CONTENT, subject

THIS, BEFORE = "0010", "0009"
EARLIER_TABLES = EXPECTED_TABLES - {
    *MENTION_TABLES,
    *LINK_TABLES,
    *UPLOAD_TABLES,
    *ATTACHED_TABLES,
    *PHOTO_TABLES,
    *PASSAGE_TABLES,
    *SHARING_TABLES,
    *COMMENT_TABLES,
}


@pytest.fixture
def book(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    """A book with texts and records, from before Find mentions."""
    alembic.upgrade(BEFORE)
    write_a_book(engine)
    with Session(engine) as db:
        kept = subject()
        db.add(kept)
        db.flush()
        db.add(subject("b" * 12, merged_into=kept.id))
        db.add(SubjectVersion(subject_id=kept.id, **CONTENT))
        db.commit()
        yield db


def everything(db: Session) -> Any:
    """Every row of the tables from before, and how they are made."""
    found = {}
    for table in sorted(EARLIER_TABLES):
        order = ", ".join(column.name for column in Base.metadata.tables[table].primary_key)
        rows = db.execute(text(f"SELECT * FROM {table} ORDER BY {order}"))
        found[table] = (
            [tuple(row) for row in rows],
            db.execute(text(f"SHOW CREATE TABLE {table}")).one()[1],
        )
    db.rollback()
    return found


def is_made(engine: Engine) -> bool:
    return "mention_refusals" in tables(engine)


def test_the_book_stays_as_it_was(book: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(book)
    for table in ("pieces", "piece_versions", "subjects", "subject_versions"):
        assert before[table][0], table
    for _ in range(2):
        assert not is_made(engine)
        alembic.upgrade(THIS)
        assert is_made(engine)
        assert everything(book) == before
        alembic.upgrade("head")
        assert schema_differences(engine) == []
        alembic.downgrade(BEFORE)  # nothing is in it, so nothing is lost
        assert everything(book) == before


@pytest.mark.parametrize("word", ["CREATE TABLE", "UPDATE alembic_version"])
def test_an_upgrade_that_stops_partway_can_be_run_again(
    book: Session, alembic: Alembic, engine: Engine, word: str
) -> None:
    before = everything(book)
    with stops_after(0, word), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert is_made(engine) == (word != "CREATE TABLE")
    assert version_number(engine) == BEFORE
    alembic.upgrade(THIS)
    assert version_number(engine) == THIS
    assert everything(book) == before
    alembic.upgrade("head")
    assert schema_differences(engine) == []


@pytest.mark.parametrize("word", ["DROP TABLE", "UPDATE alembic_version"])
def test_a_downgrade_that_stops_partway_can_be_run_again(
    book: Session, alembic: Alembic, engine: Engine, word: str
) -> None:
    before = everything(book)
    alembic.upgrade(THIS)
    with stops_after(0, word), pytest.raises(ConnectionError):
        alembic.downgrade(BEFORE)
    assert is_made(engine) == (word == "DROP TABLE")
    assert version_number(engine) == THIS
    alembic.downgrade(BEFORE)
    assert not is_made(engine)
    assert version_number(engine) == BEFORE
    assert everything(book) == before


def refuse(db: Session, by: User) -> None:
    kept = subject()
    db.add(kept)
    db.flush()
    values = {"subject_id": kept.id, "refused_at": NOW, "refused_by": by.id}
    db.add(MentionRefusal(key="a" * 64, **values))
    db.commit()


@pytest.mark.parametrize("value", [None, "", "no", "YES"])
def test_the_downgrade_refuses_to_forget_a_no(
    alembic: Alembic,
    db: Session,
    admin: User,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    value: str | None,
) -> None:
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    refuse(db, admin)
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    db.rollback()
    assert db.scalar(text("SELECT COUNT(*) FROM mention_refusals")) == 1
    assert version_number(engine) == THIS


def test_the_downgrade_forgets_it_when_told_to(
    alembic: Alembic, db: Session, admin: User, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    refuse(db, admin)
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade(BEFORE)
    assert tables(engine) == EARLIER_TABLES | {"alembic_version"}
    assert db.scalar(text("SELECT COUNT(*) FROM subjects")) == 1
