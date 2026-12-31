"""The migration that adds the large files, on a book in use."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from clcbook.models import Base, Upload, User
from tests.integration.conftest import NOW, Alembic
from tests.integration.test_exports_migration import add_layout, write_a_book
from tests.integration.test_migrating_sources import stops_after
from tests.integration.test_migrations import (
    ATTACHED_TABLES,
    COMMENT_TABLES,
    EXPECTED_TABLES,
    PASSAGE_TABLES,
    PHOTO_TABLES,
    SHARING_TABLES,
    UPLOAD_TABLES,
    schema_differences,
    tables,
    version_number,
)
from tests.integration.test_subjects_migration import subject

THIS, BEFORE = "0013", "0012"
EARLIER_TABLES = EXPECTED_TABLES - {
    *UPLOAD_TABLES,
    *ATTACHED_TABLES,
    *SHARING_TABLES,
    *COMMENT_TABLES,
    *PHOTO_TABLES,
    *PASSAGE_TABLES,
}


@pytest.fixture
def book(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    alembic.upgrade(BEFORE)
    write_a_book(engine)
    with Session(engine) as db:
        db.add(subject())
        add_layout(db, db.query(User).one())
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
    return "uploads" in tables(engine)


def upload(user: User, **overrides: Any) -> Upload:
    values: dict[str, Any] = {
        "key": "a" * 12,
        "purpose": "scan",
        "file_name": "made-up.png",
        "bytes": 4,
        "created_at": NOW,
        "created_by": user.id,
    }
    return Upload(**(values | overrides))


def test_the_book_stays_as_it_was(book: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(book)
    assert before["pieces"][0] and before["subjects"][0]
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


@pytest.mark.parametrize("value", [None, "", "no", "YES"])
def test_the_downgrade_refuses_to_forget_a_file_that_is_used(
    alembic: Alembic,
    db: Session,
    admin: User,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    value: str | None,
) -> None:
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    db.add(upload(admin, taken_at=NOW))
    db.commit()
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert db.scalar(text("SELECT COUNT(*) FROM uploads")) == 1
    assert version_number(engine) == THIS


@pytest.mark.parametrize("is_taken", [False, True])
def test_the_downgrade_discards_what_nothing_uses_and_the_rest_when_told_to(
    alembic: Alembic,
    db: Session,
    admin: User,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    is_taken: bool,
) -> None:
    db.add(upload(admin, taken_at=NOW if is_taken else None))
    db.commit()
    if is_taken:
        monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade(BEFORE)
    assert tables(engine) == EARLIER_TABLES | {"alembic_version"}
    assert db.scalar(text("SELECT COUNT(*) FROM users")) == 1


def test_a_key_counts_for_one_person_and_the_row_outlives_them(db: Session, admin: User) -> None:
    db.add(upload(admin))
    db.commit()
    db.add(upload(admin))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
    db.delete(admin)
    db.commit()
    db.add(upload(admin, created_by=None))
    db.commit()
    assert db.scalar(text("SELECT COUNT(*) FROM uploads WHERE created_by IS NULL")) == 2
