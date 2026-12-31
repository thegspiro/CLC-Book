"""The migration that adds the family links, on a book in use."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from clcbook.models import Base, SubjectLink, SubjectVersion
from tests.integration.conftest import Alembic
from tests.integration.test_migrating_sources import stops_after
from tests.integration.test_migrations import (
    ATTACHED_TABLES,
    COMMENT_TABLES,
    EXPECTED_TABLES,
    LINK_TABLES,
    PASSAGE_TABLES,
    PHOTO_TABLES,
    SHARING_TABLES,
    UPLOAD_TABLES,
    schema_differences,
    tables,
    version_number,
)
from tests.integration.test_subjects_migration import CONTENT, subject

THIS, BEFORE = "0011", "0010"
EARLIER_TABLES = EXPECTED_TABLES - {
    *LINK_TABLES,
    *UPLOAD_TABLES,
    *ATTACHED_TABLES,
    *SHARING_TABLES,
    *COMMENT_TABLES,
    *PHOTO_TABLES,
    *PASSAGE_TABLES,
}


@pytest.fixture
def book(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    """Records from before the links, one merged into another."""
    alembic.upgrade(BEFORE)
    with Session(engine) as db:
        kept = subject(facts={"story": "Born here.", "rows": []})
        db.add(kept)
        db.flush()
        db.add(subject("b" * 12, merged_into=kept.id))
        db.add(SubjectVersion(subject_id=kept.id, **CONTENT))
        db.commit()
        yield db


def everything(db: Session) -> Any:
    found = {}
    for table in sorted(EARLIER_TABLES):
        order = ", ".join(f"`{column.name}`" for column in Base.metadata.tables[table].primary_key)
        rows = db.execute(text(f"SELECT * FROM {table} ORDER BY {order}"))
        made = db.execute(text(f"SHOW CREATE TABLE {table}")).one()[1]
        found[table] = ([tuple(row) for row in rows], made)
    db.rollback()
    return found


def made(engine: Engine) -> bool:
    return "subject_links" in tables(engine)


def test_the_book_stays_as_it_was(book: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(book)
    assert len(before["subjects"][0]) == 2
    for _ in range(2):
        assert not made(engine)
        alembic.upgrade(THIS)
        assert made(engine) and everything(book) == before
        alembic.upgrade("head")
        assert schema_differences(engine) == []
        alembic.downgrade(BEFORE)  # nothing is in it, so nothing is lost
        assert everything(book) == before


@pytest.mark.parametrize("done", [False, True])
def test_one_that_stops_partway_can_be_run_again(
    book: Session, alembic: Alembic, engine: Engine, done: bool
) -> None:
    before = everything(book)
    word = "UPDATE alembic_version" if done else "CREATE TABLE"
    with stops_after(0, word), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert (made(engine), version_number(engine)) == (done, BEFORE)
    alembic.upgrade(THIS)
    assert (made(engine), version_number(engine)) == (True, THIS)
    with (
        stops_after(0, "UPDATE alembic_version" if done else "DROP TABLE"),
        pytest.raises(ConnectionError),
    ):
        alembic.downgrade(BEFORE)
    assert (made(engine), version_number(engine)) == (not done, THIS)
    alembic.downgrade(BEFORE)
    assert (made(engine), version_number(engine)) == (False, BEFORE)
    assert everything(book) == before
    alembic.upgrade("head")
    assert schema_differences(engine) == []


def two_who_are_linked(db: Session) -> None:
    one, other = subject(), subject("b" * 12)
    db.add_all([one, other])
    db.flush()
    db.add(SubjectLink(from_id=one.id, to_id=other.id, kind="parent", words=""))
    db.commit()


@pytest.mark.parametrize("value", [None, "", "no", "YES"])
def test_the_downgrade_refuses_to_discard_links(
    alembic: Alembic,
    db: Session,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    value: str | None,
) -> None:
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    two_who_are_linked(db)
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert db.scalar(text("SELECT COUNT(*) FROM subject_links")) == 1
    assert version_number(engine) == THIS


def test_the_downgrade_discards_links_when_told_to(
    alembic: Alembic, db: Session, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    two_who_are_linked(db)
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade(BEFORE)
    assert tables(engine) == EARLIER_TABLES | {"alembic_version"}
    assert db.scalar(text("SELECT COUNT(*) FROM subjects")) == 2


def test_nobody_who_is_linked_can_go_and_no_link_comes_twice(db: Session) -> None:
    two_who_are_linked(db)
    with pytest.raises(IntegrityError):
        db.execute(text("DELETE FROM subjects"))
    db.rollback()
    with pytest.raises(IntegrityError):
        db.execute(
            text(
                "INSERT INTO subject_links (from_id, to_id, kind, words) "
                "SELECT from_id, to_id, kind, 'x' FROM subject_links"
            )
        )
