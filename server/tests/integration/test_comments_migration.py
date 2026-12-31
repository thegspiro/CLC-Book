"""The migration that adds the comments of guests, on a book in use."""

from collections.abc import Iterator
from typing import Any

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from clcbook.models import Base, Comment, CommentReply, Share, User
from tests.integration.conftest import ALEMBIC_INI, NOW, Alembic
from tests.integration.test_exports_migration import add_layout, write_a_book
from tests.integration.test_migrating_sources import stops_after
from tests.integration.test_migrations import (
    COMMENT_TABLES,
    EXPECTED_TABLES,
    PASSAGE_TABLES,
    PHOTO_TABLES,
    schema_differences,
    tables,
    version_number,
)
from tests.integration.test_sharing_migration import chapter, count, password, share
from tests.integration.test_subjects_migration import subject

# By its name, as its number can change until it is released.
(SCRIPT,) = (
    script
    for script in ScriptDirectory.from_config(Config(ALEMBIC_INI)).walk_revisions()
    if script.path.endswith("_comments.py")
)
THIS, BEFORE = SCRIPT.revision, str(SCRIPT.down_revision)
EARLIER_TABLES = EXPECTED_TABLES - {*COMMENT_TABLES, *PHOTO_TABLES, *PASSAGE_TABLES}


@pytest.fixture
def book(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    alembic.upgrade(BEFORE)
    write_a_book(engine)
    with Session(engine) as db:
        db.add_all([subject(), password(), share(chapter(db))])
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
    return tables(engine) & set(COMMENT_TABLES)


def comment(**overrides: Any) -> Comment:
    values: dict[str, Any] = {
        "part_title": "The Mill",
        "writer_hash": b"w" * 32,
        "key": "k" * 36,
        "name": "Ann",
        **dict.fromkeys(("words", "before", "after"), ""),
        "said": "Very good.",
        "written_at": NOW,
    }
    return Comment(**(values | overrides))


def reply(of: Comment, **overrides: Any) -> CommentReply:
    values: dict[str, Any] = {"key": "r" * 36, "said": "Thank you.", "written_at": NOW}
    return CommentReply(comment_id=of.id, **(values | overrides))


def test_the_book_stays_as_it_was(book: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(book)
    assert before["shares"][0] and before["guest_passwords"][0]
    for _ in range(2):
        assert not made(engine)
        alembic.upgrade(THIS)
        assert made(engine) == set(COMMENT_TABLES) and everything(book) == before
        alembic.upgrade("head")
        assert schema_differences(engine) == []
        alembic.downgrade(BEFORE)  # nothing is in them, so nothing is lost
        assert everything(book) == before


@pytest.mark.parametrize("done", [1, 2])
def test_one_that_stops_partway_can_be_run_again(
    book: Session, alembic: Alembic, engine: Engine, done: int
) -> None:
    before = everything(book)
    is_last = done == len(COMMENT_TABLES)
    word = "UPDATE alembic_version" if is_last else "CREATE TABLE"
    with stops_after(0 if is_last else done, word), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert (len(made(engine)), version_number(engine)) == (done, BEFORE)
    alembic.upgrade(THIS)
    assert (made(engine), version_number(engine)) == (set(COMMENT_TABLES), THIS)
    alembic.upgrade("head")
    assert schema_differences(engine) == []
    alembic.downgrade(THIS)
    word = "UPDATE alembic_version" if is_last else "DROP TABLE"
    with stops_after(0 if is_last else done, word), pytest.raises(ConnectionError):
        alembic.downgrade(BEFORE)
    assert (len(made(engine)), version_number(engine)) == (len(COMMENT_TABLES) - done, THIS)
    alembic.downgrade(BEFORE)
    assert (made(engine), version_number(engine)) == (set(), BEFORE)
    assert everything(book) == before
    alembic.upgrade("head")
    assert schema_differences(engine) == []


def test_one_that_stops_before_the_index_makes_it_later(
    book: Session, alembic: Alembic, engine: Engine
) -> None:
    with stops_after(0, "CREATE INDEX"), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert (made(engine), version_number(engine)) == (set(COMMENT_TABLES), BEFORE)
    alembic.upgrade("head")
    assert schema_differences(engine) == []


@pytest.mark.parametrize("value", [None, "", "no", "YES"])
def test_the_downgrade_refuses_to_discard_a_comment(
    alembic: Alembic,
    db: Session,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    value: str | None,
) -> None:
    monkeypatch.delenv("ALLOW_DATA_LOSS", raising=False)
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    db.add(comment())
    db.commit()
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert count(db, "comments") == 1
    assert (made(engine), version_number(engine)) == (set(COMMENT_TABLES), THIS)


def test_the_downgrade_discards_them_when_told_to(
    alembic: Alembic, db: Session, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    part = share(chapter(db))
    db.add(part)
    db.flush()
    one = comment(share_id=part.id)
    db.add(one)
    db.flush()
    db.add(reply(one))
    db.commit()
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade(BEFORE)
    assert tables(engine) == EARLIER_TABLES | {"alembic_version"}
    assert count(db, "shares") == 1


def test_a_key_is_there_once_for_a_device_and_for_a_comment(db: Session) -> None:
    one, other = comment(), comment(writer_hash=b"o" * 32)
    db.add_all([one, other])
    db.flush()
    db.add_all([reply(one), reply(other)])
    db.commit()
    for twice in (comment(), reply(one)):
        db.add(twice)
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()


def test_what_goes_with_a_part_a_comment_and_a_user(db: Session, admin: User) -> None:
    part, readers = share(chapter(db)), password()
    db.add_all([part, readers])
    db.flush()
    one = comment(share_id=part.id, password_id=readers.id)
    db.add(one)
    db.flush()
    db.add(reply(one, written_by=admin.id))
    db.commit()
    db.delete(admin)
    db.delete(readers)
    db.delete(db.get_one(Share, part.id))
    db.commit()
    kept = "SELECT share_id, password_id, part_title, dealt_with_at FROM comments"
    assert db.execute(text(kept)).all() == [(None, None, "The Mill", None)]
    assert db.execute(text("SELECT written_by, said FROM comment_replies")).all() == [
        (None, "Thank you.")
    ]
    db.delete(one)
    db.commit()
    assert count(db, "comment_replies") == 0
