"""The migration that adds the sources, on a book that has writing in it, and cut off partway."""

import json
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import Engine, event, inspect, text
from sqlalchemy.orm import Session

from clcbook.models import CitationSettings, Source, SourceVersion
from tests.integration.book_0002 import STORED, dump, load
from tests.integration.conftest import Alembic, make_user
from tests.integration.test_migrations import (
    ACCOUNT_TABLES,
    SOURCE_TABLES,
    WRITING_TABLES,
    schema_differences,
    tables,
    version_number,
)

THIS, BEFORE = "0004", "0003"
EARLIER_TABLES = ACCOUNT_TABLES | set(WRITING_TABLES)
NOW = datetime(2026, 3, 1, 12, 0, 0, 123456, tzinfo=UTC)
CONTENT: dict[str, Any] = {
    "kind": "book",
    "fields": {"title": "A History of Rivers"},
    "note": "",
    "always_listed": False,
    "revision": 1,
    "created_at": NOW,
}


def source() -> Source:
    return Source(made_key="a" * 12, updated_at=NOW, **CONTENT)


@contextmanager
def stops_after(statements: int, word: str) -> Iterator[None]:
    """As if the connection was lost before the statement after so many that begin with this."""
    count = 0

    def look(_c: Any, _cursor: Any, statement: str, *_: Any) -> None:
        nonlocal count
        count += statement.strip().startswith(word)
        if count > statements:
            raise ConnectionError("lost")

    event.listen(Engine, "before_cursor_execute", look)
    try:
        yield
    finally:
        event.remove(Engine, "before_cursor_execute", look)


@pytest.fixture
def writing(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    """A book with people, chapters, versions, and steps, from before the sources."""
    alembic.upgrade("0002")
    with Session(engine) as db:
        load(db, json.loads(STORED.read_text())["chains"]["rows"])
        alembic.upgrade(BEFORE)
        yield db


def everything(db: Session) -> Any:
    """Every row of the writing, and how its tables are made."""
    rows = dump(db)
    made = {
        table: db.execute(text(f"SHOW CREATE TABLE {table}")).one()[1]
        for table in sorted(EARLIER_TABLES)
    }
    db.rollback()
    return rows, made


def test_the_writing_stays_as_it_was(writing: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(writing)
    assert len(before[0]["pieces"]) > 3 and before[0]["piece_versions"]
    assert not SOURCE_TABLES & tables(engine)
    alembic.upgrade(THIS)
    assert tables(engine) >= SOURCE_TABLES
    assert everything(writing) == before
    alembic.downgrade(BEFORE)  # nothing is in them, so nothing is lost
    assert not SOURCE_TABLES & tables(engine)
    assert everything(writing) == before


@pytest.mark.parametrize("made", [0, 1, 2, 3])
def test_an_upgrade_that_stops_partway_can_be_run_again(
    writing: Session, alembic: Alembic, engine: Engine, made: int
) -> None:
    before = everything(writing)
    # After the third table it stops before the version number is changed.
    word = "CREATE TABLE" if made < 3 else "UPDATE alembic_version"
    with stops_after(made if made < 3 else 0, word), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert len(SOURCE_TABLES & tables(engine)) == made
    assert version_number(engine) == BEFORE
    alembic.upgrade(THIS)
    assert version_number(engine) == THIS
    assert everything(writing) == before
    alembic.upgrade("head")
    assert schema_differences(engine) == []


@pytest.mark.parametrize("dropped", [0, 1, 2, 3])
def test_a_downgrade_that_stops_partway_can_be_run_again_or_taken_back(
    writing: Session, alembic: Alembic, engine: Engine, dropped: int
) -> None:
    before = everything(writing)
    alembic.upgrade(THIS)
    word = "DROP TABLE" if dropped < 3 else "UPDATE alembic_version"
    for _ in range(2):
        with stops_after(dropped if dropped < 3 else 0, word), pytest.raises(ConnectionError):
            alembic.downgrade(BEFORE)
        assert len(SOURCE_TABLES & tables(engine)) == 3 - dropped
        assert version_number(engine) == THIS
        # The way on: down again.
        alembic.downgrade(BEFORE)
        assert not SOURCE_TABLES & tables(engine)
        assert version_number(engine) == BEFORE
        # And up again, for the second time round.
        alembic.upgrade(THIS)
    assert everything(writing) == before
    alembic.upgrade("head")
    assert schema_differences(engine) == []


@pytest.mark.parametrize("table", ["sources", "source_versions"])
@pytest.mark.parametrize("value", [None, "", "no", "YES"])
def test_the_downgrade_refuses_to_discard_sources(
    alembic: Alembic,
    db: Session,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    table: str,
    value: str | None,
) -> None:
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    kept = source()
    db.add(kept)
    db.flush()
    if table == "source_versions":  # without its source, as after a change by hand
        db.add(SourceVersion(source_id=kept.id, **CONTENT))
        db.flush()
        db.execute(text("SET FOREIGN_KEY_CHECKS = 0"))
        db.execute(text("DELETE FROM sources"))
        db.execute(text("SET FOREIGN_KEY_CHECKS = 1"))
    db.commit()
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    db.rollback()
    assert db.scalar(text(f"SELECT COUNT(*) FROM {table}")) == 1
    assert tables(engine) >= SOURCE_TABLES
    assert version_number(engine) == THIS


def test_the_downgrade_discards_sources_when_told_to(
    alembic: Alembic, db: Session, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    db.add(make_user())
    kept = source()
    db.add(kept)
    db.flush()
    db.add(SourceVersion(source_id=kept.id, **CONTENT))
    db.commit()
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade(BEFORE)
    assert tables(engine) == EARLIER_TABLES | {"alembic_version"}
    assert db.scalar(text("SELECT COUNT(*) FROM users")) == 1


def test_the_edition_alone_does_not_stop_the_downgrade(
    alembic: Alembic, db: Session, engine: Engine
) -> None:
    db.add(CitationSettings(id=1, edition="17", updated_at=NOW))
    db.commit()
    alembic.downgrade(BEFORE)
    assert "citation_settings" not in inspect(engine).get_table_names()
