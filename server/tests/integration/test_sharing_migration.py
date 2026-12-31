"""The migration that adds what is shared and the guest passwords, on a book in use."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from clcbook.models import Audience, Base, GuestDevice, GuestPassword, Piece, Share, User
from tests.integration.conftest import NOW, Alembic
from tests.integration.test_exports_migration import add_layout, write_a_book
from tests.integration.test_migrating_sources import stops_after
from tests.integration.test_migrations import (
    COMMENT_TABLES,
    EXPECTED_TABLES,
    PASSAGE_TABLES,
    PHOTO_TABLES,
    SHARING_TABLES,
    piece,
    schema_differences,
    tables,
    version_number,
)
from tests.integration.test_subjects_migration import subject

THIS, BEFORE = "0015", "0014"
EARLIER_TABLES = EXPECTED_TABLES - {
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


def made(engine: Engine) -> set[str]:
    return tables(engine) & set(SHARING_TABLES)


def share(of: Piece, **overrides: Any) -> Share:
    values: dict[str, Any] = {
        "slug": "a" * 22,
        "piece_id": of.id,
        "heading_id": "",
        "audience": Audience.PRIVATE,
    }
    return Share(**(values | overrides))


def password(**overrides: Any) -> GuestPassword:
    values: dict[str, Any] = {
        "label": "Readers",
        "salt": b"s" * 16,
        "hash": b"h" * 32,
        "created_at": NOW,
    }
    return GuestPassword(**(values | overrides))


def device(of: GuestPassword) -> GuestDevice:
    return GuestDevice(
        token_hash=b"t" * 32,
        password_id=of.id,
        created_at=NOW,
        last_seen_at=NOW,
        expires_at=NOW,
    )


def chapter(db: Session) -> Piece:
    one = piece()
    db.add(one)
    db.flush()
    return one


def count(db: Session, table: str) -> int:
    return db.scalar(text(f"SELECT COUNT(*) FROM {table}")) or 0


def test_the_book_stays_as_it_was(book: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(book)
    assert before["pieces"][0] and before["subjects"][0]
    for _ in range(2):
        assert not made(engine)
        alembic.upgrade(THIS)
        assert made(engine) == set(SHARING_TABLES) and everything(book) == before
        alembic.upgrade("head")
        assert schema_differences(engine) == []
        alembic.downgrade(BEFORE)  # nothing is in them, so nothing is lost
        assert everything(book) == before


@pytest.mark.parametrize("done", [1, 2, 3])
def test_one_that_stops_partway_can_be_run_again(
    book: Session, alembic: Alembic, engine: Engine, done: int
) -> None:
    before = everything(book)
    word = "UPDATE alembic_version" if done == 3 else "CREATE TABLE"
    with stops_after(0 if done == 3 else done, word), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert (len(made(engine)), version_number(engine)) == (done, BEFORE)
    alembic.upgrade(THIS)
    assert (made(engine), version_number(engine)) == (set(SHARING_TABLES), THIS)
    alembic.upgrade("head")
    assert schema_differences(engine) == []
    alembic.downgrade(THIS)
    word = "UPDATE alembic_version" if done == 3 else "DROP TABLE"
    with stops_after(0 if done == 3 else done, word), pytest.raises(ConnectionError):
        alembic.downgrade(BEFORE)
    assert (len(made(engine)), version_number(engine)) == (3 - done, THIS)
    alembic.downgrade(BEFORE)
    assert (made(engine), version_number(engine)) == (set(), BEFORE)
    assert everything(book) == before
    alembic.upgrade("head")
    assert schema_differences(engine) == []


@pytest.mark.parametrize("made_before", [0, 1])
def test_one_that_stops_before_an_index_makes_it_later(
    book: Session, alembic: Alembic, engine: Engine, made_before: int
) -> None:
    with stops_after(made_before, "CREATE INDEX"), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert (made(engine), version_number(engine)) == (set(SHARING_TABLES), BEFORE)
    alembic.upgrade("head")
    assert schema_differences(engine) == []


@pytest.mark.parametrize("table", ["shares", "guest_passwords"])
@pytest.mark.parametrize("value", [None, "", "no", "YES"])
def test_the_downgrade_refuses_to_discard_what_is_shared(
    alembic: Alembic,
    db: Session,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    table: str,
    value: str | None,
) -> None:
    monkeypatch.delenv("ALLOW_DATA_LOSS", raising=False)
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    db.add(share(chapter(db)) if table == "shares" else password())
    db.commit()
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert count(db, table) == 1
    assert (made(engine), version_number(engine)) == (set(SHARING_TABLES), THIS)


def test_the_downgrade_discards_it_when_told_to(
    alembic: Alembic, db: Session, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    one = chapter(db)
    readers = password()
    db.add_all([share(one), readers])
    db.flush()
    db.add(device(readers))
    db.commit()
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade(BEFORE)
    assert tables(engine) == EARLIER_TABLES | {"alembic_version"}
    assert count(db, "pieces") == 1


def test_a_part_has_one_row_and_a_link_of_its_own(db: Session) -> None:
    one, other = chapter(db), chapter(db)
    db.add(share(one))
    db.commit()
    for twice in (share(one, slug="b" * 22), share(other)):
        db.add(twice)
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
    db.add(share(one, slug="b" * 22, heading_id="h" * 12))
    db.commit()
    assert count(db, "shares") == 2
    # Those whose chapters are gone do not stand in each other's way.
    db.add(share(other, slug="c" * 22))
    db.commit()
    for gone in (one, other):
        db.delete(gone)
    db.commit()
    assert db.scalar(text("SELECT COUNT(*) FROM shares WHERE piece_id IS NULL")) == 3


def test_a_link_counts_its_capitals(db: Session) -> None:
    db.add(share(chapter(db), slug="a" * 22))
    db.commit()
    assert db.scalar(select(Share).where(Share.slug == "a" * 22)) is not None
    assert db.scalar(select(Share).where(Share.slug == "A" * 22)) is None


def test_what_goes_with_a_piece_a_password_and_a_user(db: Session, admin: User) -> None:
    one = chapter(db)
    readers = password(created_by=admin.id)
    db.add_all([share(one, published_by=admin.id), readers])
    db.flush()
    db.add(device(readers))
    db.commit()
    db.delete(admin)
    db.commit()
    assert db.execute(text("SELECT published_by FROM shares")).all() == [(None,)]
    assert db.execute(text("SELECT created_by, entered, devices FROM guest_passwords")).all() == [
        (None, 0, 0)
    ]
    # A private part has no text at all, not the word null.
    assert db.execute(text("SELECT title, body IS NULL, fine FROM shares")).all() == [("", 1, "[]")]
    db.delete(one)
    db.delete(readers)
    db.commit()
    assert count(db, "guest_devices") == 0
    # A section can be in another chapter by now, so its link stays.
    assert db.execute(text("SELECT piece_id FROM shares")).all() == [(None,)]
