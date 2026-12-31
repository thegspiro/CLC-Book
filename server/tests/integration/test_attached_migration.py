"""The migration that adds the files of the sources and their words, on a book in use."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from clcbook.models import Base, SourceFile, SourcePart
from tests.integration.conftest import NOW, Alembic
from tests.integration.test_exports_migration import write_a_book
from tests.integration.test_migrating_sources import source, stops_after
from tests.integration.test_migrations import (
    ATTACHED_TABLES,
    COMMENT_TABLES,
    EXPECTED_TABLES,
    PASSAGE_TABLES,
    PHOTO_TABLES,
    SHARING_TABLES,
    schema_differences,
    tables,
    version_number,
)

THIS, BEFORE = "0014", "0013"
EARLIER_TABLES = EXPECTED_TABLES - {
    *ATTACHED_TABLES,
    *SHARING_TABLES,
    *COMMENT_TABLES,
    *PHOTO_TABLES,
    *PASSAGE_TABLES,
}


@pytest.fixture
def book(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    """A book with texts and a source, from before anything was attached."""
    alembic.upgrade(BEFORE)
    write_a_book(engine)
    with Session(engine) as db:
        if db.scalar(text("SELECT COUNT(*) FROM sources")) == 0:
            db.add(source())
            db.commit()
        yield db


def everything(db: Session) -> Any:
    """Every row of the tables from before, and how they are made."""
    found = {}
    for table in sorted(EARLIER_TABLES):
        order = ", ".join(f"`{column.name}`" for column in Base.metadata.tables[table].primary_key)
        rows = db.execute(text(f"SELECT * FROM {table} ORDER BY {order}"))
        found[table] = (
            [tuple(row) for row in rows],
            db.execute(text(f"SHOW CREATE TABLE {table}")).one()[1],
        )
    db.rollback()
    return found


def made(engine: Engine) -> list[str]:
    there = tables(engine)
    return [table for table in ATTACHED_TABLES if table in there]


def test_the_book_stays_as_it_was(book: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(book)
    for table in ("pieces", "piece_versions", "sources"):
        assert before[table][0], table
    for _ in range(2):
        assert made(engine) == []
        alembic.upgrade(THIS)
        assert made(engine) == list(ATTACHED_TABLES)
        assert everything(book) == before
        alembic.upgrade("head")
        assert schema_differences(engine) == []
        alembic.downgrade(BEFORE)  # nothing is in them, so nothing is lost
        assert everything(book) == before


@pytest.mark.parametrize("done", [0, 1, 2])
def test_one_that_stops_partway_can_be_run_again(
    book: Session, alembic: Alembic, engine: Engine, done: int
) -> None:
    before = everything(book)

    def stops(word: str) -> Any:
        return stops_after(done, word) if done < 2 else stops_after(0, "UPDATE alembic_version")

    with stops("CREATE TABLE"), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert (made(engine), version_number(engine)) == (list(ATTACHED_TABLES[:done]), BEFORE)
    alembic.upgrade(THIS)
    assert (made(engine), version_number(engine)) == (list(ATTACHED_TABLES), THIS)
    assert everything(book) == before
    with stops("DROP TABLE"), pytest.raises(ConnectionError):
        alembic.downgrade(BEFORE)
    assert (made(engine), version_number(engine)) == (list(ATTACHED_TABLES[: 2 - done]), THIS)
    alembic.downgrade(BEFORE)
    assert (made(engine), version_number(engine)) == ([], BEFORE)
    assert everything(book) == before


@pytest.mark.parametrize("value", [None, "", "no", "YES", "yes"])
def test_the_downgrade_forgets_a_text_only_when_told_to(
    book: Session,
    alembic: Alembic,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    value: str | None,
) -> None:
    alembic.upgrade(THIS)
    its_source = book.scalar(text("SELECT MIN(id) FROM sources"))
    file = SourceFile(
        made_key="a" * 12,
        source_id=its_source,
        kind="text",
        file_name="News.txt",
        extension="txt",
        sha256=b"s" * 32,
        bytes=5,
        first_page=1,
        has_pages=False,
        created_at=NOW,
    )
    book.add(file)
    book.flush()
    book.add(SourcePart(file_id=file.id, n=0, begins=0, words="Words"))
    book.commit()
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    if value == "yes":
        alembic.downgrade(BEFORE)
        assert tables(engine) == EARLIER_TABLES | {"alembic_version"}
        return
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert (made(engine), version_number(engine)) == (list(ATTACHED_TABLES), THIS)
    assert book.scalar(text("SELECT COUNT(*) FROM source_parts")) == 1
