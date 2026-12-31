"""The migration that adds the files that a photo had before, on a library in use."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from clcbook.models import Base, PhotoFile, User
from tests.integration.conftest import NOW, Alembic
from tests.integration.test_exports_migration import write_a_book
from tests.integration.test_migrating_sources import stops_after
from tests.integration.test_migrations import (
    EXPECTED_TABLES,
    PASSAGE_TABLES,
    schema_differences,
    tables,
    version_number,
)
from tests.integration.test_photos_migration import photo

THIS, BEFORE = "0019", "0018"
MADE = {"photo_files", "photo_looks"}
EARLIER_TABLES = EXPECTED_TABLES - MADE - set(PASSAGE_TABLES)


@pytest.fixture
def book(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    alembic.upgrade(BEFORE)
    write_a_book(engine)
    with Session(engine) as db:
        db.add(photo())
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
    there = MADE & tables(engine)
    assert there in (set(), MADE)
    return bool(there)


def former(photo_id: int, sha256: bytes = b"f" * 32, **more: Any) -> PhotoFile:
    values = {"extension": "jpg", "bytes": 4, "file_name": "small.jpg", "replaced_at": NOW}
    return PhotoFile(photo_id=photo_id, sha256=sha256, **(values | more))


def test_the_library_stays_as_it_was(book: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(book)
    assert before["pieces"][0] and before["photos"][0]
    for _ in range(2):
        assert not made(engine)
        alembic.upgrade("head")
        assert made(engine) and everything(book) == before
        assert schema_differences(engine) == []
        alembic.downgrade(BEFORE)  # nothing is in it, so nothing is lost
        assert everything(book) == before


def test_one_that_stops_partway_can_be_run_again(
    book: Session, alembic: Alembic, engine: Engine
) -> None:
    before = everything(book)
    with stops_after(1, "CREATE TABLE"), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert MADE & tables(engine) == {"photo_files"}
    with stops_after(0, "UPDATE alembic_version"), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert (made(engine), version_number(engine)) == (True, BEFORE)
    alembic.upgrade(THIS)
    with stops_after(0, "UPDATE alembic_version"), pytest.raises(ConnectionError):
        alembic.downgrade(BEFORE)
    assert (made(engine), version_number(engine)) == (False, THIS)
    alembic.downgrade(BEFORE)
    assert version_number(engine) == BEFORE and everything(book) == before


@pytest.mark.parametrize("value", [None, "no", "yes"])
def test_the_downgrade_forgets_files_only_when_told_to(
    alembic: Alembic,
    db: Session,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    value: str | None,
) -> None:
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    one = photo()
    db.add(one)
    db.flush()
    db.add(former(one.id))
    db.commit()
    if value == "yes":
        alembic.downgrade(BEFORE)
        assert tables(engine) == EARLIER_TABLES | {"alembic_version"}
        return
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert db.scalar(text("SELECT COUNT(*) FROM photo_files")) == 1
    assert version_number(engine) == THIS


def test_what_the_table_holds_together(db: Session) -> None:
    user = User(handle=b"h" * 64, display_name="Ann", role="admin", created_at=NOW)
    one, two = photo(), photo("b" * 12, b"b" * 32)
    db.add_all([user, one, two])
    db.flush()
    db.add(former(one.id, hidden_photo_id=two.id, replaced_by=user.id))
    db.add(former(two.id))  # the same file, of another photo
    db.commit()
    first = one.id
    db.add(former(first))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
    db.execute(text("DELETE FROM users"))
    db.execute(text("DELETE FROM photos WHERE id <> :id"), {"id": first})
    left = db.execute(text("SELECT hidden_photo_id, replaced_by FROM photo_files")).one()
    assert tuple(left) == (None, None)
    db.execute(text("DELETE FROM photos"))
    assert db.scalar(text("SELECT COUNT(*) FROM photo_files")) == 0
