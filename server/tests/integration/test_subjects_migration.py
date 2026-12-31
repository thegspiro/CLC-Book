"""The migration that adds the records of people, places, and things, on a book in use."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from clcbook.models import Base, Source, SourceVersion, Subject, SubjectVersion, User
from tests.integration.conftest import NOW, Alembic
from tests.integration.test_exports_migration import add_export, add_layout, write_a_book
from tests.integration.test_imports_migration import add_answer, add_import
from tests.integration.test_migrating_sources import CONTENT as SOURCE
from tests.integration.test_migrating_sources import source, stops_after
from tests.integration.test_migrations import (
    ATTACHED_TABLES,
    COMMENT_TABLES,
    EXPECTED_TABLES,
    LINK_TABLES,
    MENTION_TABLES,
    PASSAGE_TABLES,
    PHOTO_TABLES,
    SHARING_TABLES,
    SUBJECT_TABLES,
    UPLOAD_TABLES,
    schema_differences,
    tables,
    version_number,
)

THIS, BEFORE = "0009", "0008"
EARLIER_TABLES = EXPECTED_TABLES - {
    *SUBJECT_TABLES,
    *MENTION_TABLES,
    *LINK_TABLES,
    *UPLOAD_TABLES,
    *ATTACHED_TABLES,
    *PHOTO_TABLES,
    *PASSAGE_TABLES,
    *SHARING_TABLES,
    *COMMENT_TABLES,
}
CONTENT: dict[str, Any] = {
    "kind": "person",
    "thing": None,
    "name": "Avery, Thomas",
    "others": [{"name": "Tom", "points": True}],
    "note": "",
    "facts": {},
    "revision": 1,
    "created_at": NOW,
}


def subject(key: str = "a" * 12, **overrides: Any) -> Subject:
    return Subject(made_key=key, updated_at=NOW, **(CONTENT | overrides))


@pytest.fixture
def book(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    """A book with a row in every table that such a book fills, from before the records."""
    alembic.upgrade(BEFORE)
    write_a_book(engine)
    with Session(engine) as db:
        user = db.query(User).one()
        cited: Source = source()
        db.add(cited)
        db.flush()
        db.add(SourceVersion(source_id=cited.id, **SOURCE))
        add_export(db, user)
        add_layout(db, user)
        add_answer(db, add_import(db, user), user)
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


def made(engine: Engine) -> set[str]:
    return tables(engine) & set(SUBJECT_TABLES)


def test_the_book_stays_as_it_was(book: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(book)
    for table in ("pieces", "piece_versions", "source_versions", "exports", "import_answers"):
        assert before[table][0], table
    for _ in range(2):
        assert not made(engine)
        alembic.upgrade(THIS)
        assert made(engine) == set(SUBJECT_TABLES)
        assert everything(book) == before
        alembic.upgrade("head")
        assert schema_differences(engine) == []
        alembic.downgrade(BEFORE)  # nothing is in them, so nothing is lost
        assert everything(book) == before


@pytest.mark.parametrize("done", [0, 1, 2])
def test_an_upgrade_that_stops_partway_can_be_run_again(
    book: Session, alembic: Alembic, engine: Engine, done: int
) -> None:
    before = everything(book)
    # After the second table it stops before the version number is changed.
    word = "CREATE TABLE" if done < 2 else "UPDATE alembic_version"
    with stops_after(done if done < 2 else 0, word), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert made(engine) == set(SUBJECT_TABLES[:done])
    assert version_number(engine) == BEFORE
    alembic.upgrade(THIS)
    assert version_number(engine) == THIS
    assert everything(book) == before
    alembic.upgrade("head")
    assert schema_differences(engine) == []


@pytest.mark.parametrize("dropped", [0, 1, 2])
def test_a_downgrade_that_stops_partway_can_be_run_again_or_taken_back(
    book: Session, alembic: Alembic, engine: Engine, dropped: int
) -> None:
    before = everything(book)
    alembic.upgrade(THIS)
    word = "DROP TABLE" if dropped < 2 else "UPDATE alembic_version"
    for _ in range(2):
        with stops_after(dropped if dropped < 2 else 0, word), pytest.raises(ConnectionError):
            alembic.downgrade(BEFORE)
        assert made(engine) == set(SUBJECT_TABLES[: 2 - dropped])
        assert version_number(engine) == THIS
        # The way on: down again.
        alembic.downgrade(BEFORE)
        assert not made(engine)
        assert version_number(engine) == BEFORE
        # And up again, for the second time round.
        alembic.upgrade(THIS)
    assert everything(book) == before
    alembic.upgrade("head")
    assert schema_differences(engine) == []


@pytest.mark.parametrize("table", SUBJECT_TABLES)
@pytest.mark.parametrize("value", [None, "", "no", "YES"])
def test_the_downgrade_refuses_to_discard_records(
    alembic: Alembic,
    db: Session,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    table: str,
    value: str | None,
) -> None:
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    kept = subject()
    db.add(kept)
    db.flush()
    if table == "subject_versions":  # without its record, as after a change by hand
        db.add(SubjectVersion(subject_id=kept.id, **CONTENT))
        db.flush()
        db.execute(text("SET FOREIGN_KEY_CHECKS = 0"))
        db.execute(text("DELETE FROM subjects"))
        db.execute(text("SET FOREIGN_KEY_CHECKS = 1"))
    db.commit()
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    db.rollback()
    assert db.scalar(text(f"SELECT COUNT(*) FROM {table}")) == 1
    assert made(engine) == set(SUBJECT_TABLES)
    assert version_number(engine) == THIS


def test_the_downgrade_discards_records_when_told_to(
    alembic: Alembic, db: Session, admin: User, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    kept = subject()
    db.add(kept)
    db.flush()
    db.add(subject("b" * 12, merged_into=kept.id))
    db.add(SubjectVersion(subject_id=kept.id, **CONTENT))
    db.commit()
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade(BEFORE)
    assert tables(engine) == EARLIER_TABLES | {"alembic_version"}
    assert db.scalar(text("SELECT COUNT(*) FROM users")) == 1


def test_a_record_that_took_up_another_cannot_go(db: Session) -> None:
    kept = subject()
    db.add(kept)
    db.flush()
    db.add(subject("b" * 12, merged_into=kept.id))
    db.commit()
    with pytest.raises(IntegrityError):
        db.execute(text("DELETE FROM subjects WHERE merged_into IS NULL"))
