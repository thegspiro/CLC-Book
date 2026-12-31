"""The migration that adds the photos, on a book in use."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from clcbook.models import Base, Photo, PhotoPerson, PhotoState, PhotoVersion, User
from tests.integration.conftest import NOW, Alembic
from tests.integration.test_exports_migration import add_layout, write_a_book
from tests.integration.test_migrating_sources import stops_after
from tests.integration.test_migrations import (
    EXPECTED_TABLES,
    PASSAGE_TABLES,
    PHOTO_TABLES,
    schema_differences,
    tables,
    version_number,
)
from tests.integration.test_subjects_migration import subject
from tests.integration.test_uploads_migration import upload

THIS, BEFORE = "0017", "0016"
EARLIER_TABLES = EXPECTED_TABLES - {*PHOTO_TABLES, *PASSAGE_TABLES}
MADE = set(PHOTO_TABLES) - {"photo_files", "photo_looks"}  # which are from 0019
CONTENT: dict[str, Any] = {
    "revision": 1,
    "caption": [{"type": "text", "text": "The boat 😀"}],
    "credit": "Ann Doe",
    "permission": "",
    "note": "",
    "created_at": NOW,
}


@pytest.fixture
def book(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    alembic.upgrade(BEFORE)
    write_a_book(engine)
    with Session(engine) as db:
        user = db.query(User).one()
        db.add_all([subject(), upload(user, taken_at=NOW)])
        add_layout(db, user)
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


def made(engine: Engine) -> int:
    """How many of the tables there are."""
    return len(tables(engine) & MADE)


def photo(key: str = "a" * 12, sha256: bytes = b"a" * 32, **overrides: Any) -> Photo:
    values: dict[str, Any] = {
        **{"extension": "jpg", "bytes": 4, "file_name": "made-up.jpg", "updated_at": NOW},
        "state": PhotoState.WAITS,
    }
    return Photo(made_key=key, sha256=sha256, **(CONTENT | values | overrides))


def test_the_book_stays_as_it_was(book: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(book)
    assert before["pieces"][0] and before["subjects"][0] and before["uploads"][0]
    for _ in range(2):
        assert made(engine) == 0
        alembic.upgrade(THIS)
        assert made(engine) == 5 and everything(book) == before
        alembic.upgrade("head")
        assert schema_differences(engine) == []
        alembic.downgrade(BEFORE)  # nothing is in it, so nothing is lost
        assert everything(book) == before


@pytest.mark.parametrize("done", [0, 1, 2, 3, 4, 5])
def test_one_that_stops_partway_can_be_run_again(
    book: Session, alembic: Alembic, engine: Engine, done: int
) -> None:
    before = everything(book)
    where = (0, "UPDATE alembic_version") if done == 5 else (done, "CREATE TABLE")
    with stops_after(*where), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert (made(engine), version_number(engine)) == (done, BEFORE)
    alembic.upgrade(THIS)
    assert (made(engine), version_number(engine)) == (5, THIS)
    where = (0, "UPDATE alembic_version") if done == 5 else (done, "DROP TABLE")
    with stops_after(*where), pytest.raises(ConnectionError):
        alembic.downgrade(BEFORE)
    assert (made(engine), version_number(engine)) == (5 - done, THIS)
    alembic.downgrade(BEFORE)
    assert (made(engine), version_number(engine)) == (0, BEFORE)
    assert everything(book) == before
    alembic.upgrade("head")
    assert schema_differences(engine) == []


@pytest.mark.parametrize("value", [None, "", "no", "YES", "yes"])
def test_the_downgrade_discards_photos_only_when_told_to(
    alembic: Alembic,
    db: Session,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    value: str | None,
) -> None:
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    db.add(photo())
    db.commit()
    if value == "yes":
        alembic.downgrade(BEFORE)
        assert tables(engine) == EARLIER_TABLES | {"alembic_version"}
        return
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert db.scalar(text("SELECT COUNT(*) FROM photos")) == 1
    assert version_number(engine) == THIS


def test_what_the_tables_hold_together(db: Session) -> None:
    ann, pier = subject(), subject("b" * 12, kind="place")
    db.add_all([ann, pier])
    db.flush()
    one = photo(place_id=pier.id)
    db.add(one)
    db.flush()
    db.add(PhotoPerson(photo_id=one.id, subject_id=ann.id, position=0))
    db.add(PhotoVersion(photo_id=one.id, people=[ann.id], place_id=pier.id, **CONTENT))
    db.commit()
    db.refresh(one)
    assert one.caption == CONTENT["caption"] and one.taken is None
    for wrong in (photo(sha256=b"b" * 32), photo("b" * 12)):  # one key, or one file, twice
        db.add(wrong)
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
    for name in ("subjects WHERE kind = 'person'", "subjects WHERE kind = 'place'"):
        with pytest.raises(IntegrityError):
            db.execute(text(f"DELETE FROM {name}"))
        db.rollback()
    db.execute(text("DELETE FROM photos"))
    assert db.scalar(text("SELECT COUNT(*) FROM photo_people")) == 0
    assert db.scalar(text("SELECT COUNT(*) FROM photo_versions")) == 0
