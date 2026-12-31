"""The migration that adds the passages of recordings, on a book in use."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from clcbook.models import Base, SourceFile, SourcePart, SourcePassage, User
from tests.integration.conftest import NOW, Alembic
from tests.integration.test_exports_migration import write_a_book
from tests.integration.test_migrating_sources import source, stops_after
from tests.integration.test_migrations import (
    EXPECTED_TABLES,
    PASSAGE_TABLES,
    schema_differences,
    tables,
    version_number,
)

THIS, BEFORE = "0020", "0019"
TABLE = "source_passages"
EARLIER_TABLES = EXPECTED_TABLES - set(PASSAGE_TABLES)


def transcript(source_id: int) -> SourceFile:
    return SourceFile(
        made_key="t" * 12,
        source_id=source_id,
        kind="transcript",
        file_name="Talk.srt",
        extension="srt",
        sha256=b"s" * 32,
        bytes=5,
        first_page=1,
        has_pages=False,
        created_at=NOW,
    )


def passage(file_id: int, **more: Any) -> SourcePassage:
    values = {"made_key": "p" * 12, "starts": 60, "ends": 75, "words": "What was said 😀"}
    values |= {"words_at": NOW, "note": "A note", "created_at": NOW, "updated_at": NOW}
    return SourcePassage(file_id=file_id, **(values | more))


@pytest.fixture
def book(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    """A book with a source that has a transcript, from before there were passages."""
    alembic.upgrade(BEFORE)
    write_a_book(engine)
    with Session(engine) as db:
        its_source = source()
        db.add(its_source)
        db.flush()
        file = transcript(its_source.id)
        db.add(file)
        db.flush()
        db.add(SourcePart(file_id=file.id, n=0, begins=0, words="A line", starts_ms=1, ends_ms=2))
        db.commit()
        yield db


def everything(db: Session) -> Any:
    """Every row of the tables from before, and how they are made."""
    found = {}
    for table in sorted(EARLIER_TABLES):
        order = ", ".join(f"`{column.name}`" for column in Base.metadata.tables[table].primary_key)
        rows = db.execute(text(f"SELECT * FROM {table} ORDER BY {order}"))
        made = db.execute(text(f"SHOW CREATE TABLE {table}")).one()[1]
        found[table] = ([tuple(row) for row in rows], made)
    db.rollback()
    return found


def test_the_book_stays_as_it_was(book: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(book)
    assert before["pieces"][0] and before["source_files"][0] and before["source_parts"][0]
    for _ in range(2):
        assert TABLE not in tables(engine)
        alembic.upgrade(THIS)
        assert TABLE in tables(engine) and everything(book) == before
        alembic.upgrade("head")
        assert schema_differences(engine) == []
        alembic.downgrade(BEFORE)  # nothing is in it, so nothing is lost
        assert everything(book) == before


def test_one_that_stops_partway_can_be_run_again(
    book: Session, alembic: Alembic, engine: Engine
) -> None:
    before = everything(book)
    with stops_after(0, "UPDATE alembic_version"), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert (TABLE in tables(engine), version_number(engine)) == (True, BEFORE)
    alembic.upgrade(THIS)
    with stops_after(0, "UPDATE alembic_version"), pytest.raises(ConnectionError):
        alembic.downgrade(BEFORE)
    assert (TABLE in tables(engine), version_number(engine)) == (False, THIS)
    alembic.downgrade(BEFORE)
    assert version_number(engine) == BEFORE and everything(book) == before


@pytest.mark.parametrize("value", [None, "no", "yes"])
def test_the_downgrade_forgets_notes_only_when_told_to(
    book: Session,
    alembic: Alembic,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    value: str | None,
) -> None:
    alembic.upgrade(THIS)
    book.add(passage(book.scalar(text("SELECT id FROM source_files")) or 0))
    book.commit()
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    if value == "yes":
        alembic.downgrade(BEFORE)
        assert tables(engine) == EARLIER_TABLES | {"alembic_version"}
        return
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert book.scalar(text(f"SELECT COUNT(*) FROM {TABLE}")) == 1
    assert version_number(engine) == THIS


def test_what_the_table_holds_together(db: Session) -> None:
    user = User(handle=b"h" * 64, display_name="Ann", role="admin", created_at=NOW)
    its_source = source()
    db.add_all([user, its_source])
    db.flush()
    file = transcript(its_source.id)
    db.add(file)
    db.flush()
    db.add(passage(file.id, created_by=user.id, updated_by=user.id))
    db.commit()
    for refused in (passage(file.id), passage(file.id + 1, made_key="q" * 12)):
        db.add(refused)
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
    with pytest.raises(IntegrityError):
        db.execute(text("DELETE FROM source_files"))
    db.rollback()
    db.execute(text("DELETE FROM users"))
    left = db.execute(text(f"SELECT created_by, updated_by FROM {TABLE}")).one()
    assert tuple(left) == (None, None)
