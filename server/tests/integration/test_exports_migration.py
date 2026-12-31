"""The migration for exports, on a book that the server at 0004 wrote."""

from collections.abc import Callable
from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from clcbook.exports import jobs
from clcbook.models import (
    Base,
    BookLayout,
    Export,
    Job,
    JobState,
    Layout,
    User,
)
from tests.integration.conftest import NOW, Alembic, make_user
from tests.integration.test_migrating_hidden import stops_after
from tests.integration.test_migrations import (
    ACCOUNT_TABLES,
    ATTACHED_TABLES,
    COMMENT_TABLES,
    EXPORT_TABLES,
    IMPORT_TABLES,
    LINK_TABLES,
    MENTION_TABLES,
    PASSAGE_TABLES,
    PHOTO_TABLES,
    SHARING_TABLES,
    SOURCE_TABLES,
    SUBJECT_TABLES,
    UPLOAD_TABLES,
    WRITING_TABLES,
    hard_text,
    index_names,
    piece,
    schema_differences,
    step,
    tables,
    version,
    version_number,
)

BEFORE = ACCOUNT_TABLES | set(WRITING_TABLES) | SOURCE_TABLES | {"alembic_version"}


def write_a_book(engine: Engine) -> None:
    with Session(engine) as db:
        user = make_user()
        db.add(user)
        db.flush()
        chapter = piece(text=hard_text(), updated_by=user.id)
        db.add(chapter)
        db.flush()
        db.add_all([version(chapter, created_by=user.id), step(user_id=user.id, undo=hard_text())])
        db.commit()


def dump(engine: Engine) -> dict[str, list[Any]]:
    names = ("users", *WRITING_TABLES)
    with engine.connect() as connection:
        return {
            name: [tuple(row) for row in connection.execute(text(f"SELECT * FROM {name}"))]
            for name in names
        }


def export(job: Job, **overrides: Any) -> Export:
    values: dict[str, Any] = {
        "job_id": job.id,
        "layout": Layout.DRAFT,
        "scope": {"piece_ids": None},
        "title": "A made-up book",
        "created_at": NOW,
    }
    return Export(**(values | overrides))


def layout(**overrides: Any) -> BookLayout:
    values: dict[str, Any] = {
        "id": 1,
        "look": "open",
        "page_size": "6x9",
        "title": "A made-up book",
        "subtitle": "",
        "author": "",
        "updated_at": NOW,
    }
    return BookLayout(**(values | overrides))


def add_export(db: Session, user: User) -> None:
    job = jobs.add(db, "draft", user.id, NOW)
    db.add(export(job, created_by=user.id))


def add_layout(db: Session, user: User) -> None:
    db.add(layout(updated_by=user.id))


def test_the_book_is_the_same_after_the_upgrade_and_the_way_back(
    alembic: Alembic, engine: Engine
) -> None:
    alembic.upgrade("0004")
    write_a_book(engine)
    before = dump(engine)
    assert all(before.values())
    alembic.upgrade("head")
    assert dump(engine) == before
    made = {*EXPORT_TABLES, *IMPORT_TABLES, *SUBJECT_TABLES, *MENTION_TABLES, *LINK_TABLES}
    made |= {
        *UPLOAD_TABLES,
        *ATTACHED_TABLES,
        *SHARING_TABLES,
        *COMMENT_TABLES,
        *PHOTO_TABLES,
        *PASSAGE_TABLES,
    }
    assert tables(engine) == BEFORE | made
    assert schema_differences(engine) == []
    alembic.downgrade("0004")  # nothing is in the new tables
    assert dump(engine) == before
    assert tables(engine) == BEFORE


@pytest.mark.parametrize("made", [0, 1, 2])
def test_the_upgrade_finishes_after_stopping_between_tables(
    alembic: Alembic, engine: Engine, made: int
) -> None:
    alembic.upgrade("0004")
    write_a_book(engine)
    before = dump(engine)
    with stops_after(made, word="\nCREATE TABLE"), pytest.raises(ConnectionError):
        alembic.upgrade("head")
    assert tables(engine) == BEFORE | set(EXPORT_TABLES[:made])
    assert version_number(engine) == "0004"
    alembic.upgrade("head")
    assert dump(engine) == before
    assert schema_differences(engine) == []


def test_the_upgrade_makes_an_index_that_is_missing(alembic: Alembic, engine: Engine) -> None:
    alembic.upgrade("0004")
    with stops_after(0, word="CREATE INDEX"), pytest.raises(ConnectionError):
        alembic.upgrade("head")
    assert "ix_jobs_state_id" not in index_names(engine, "jobs")
    alembic.upgrade("head")
    assert "ix_jobs_state_id" in index_names(engine, "jobs")
    assert schema_differences(engine) == []


@pytest.mark.parametrize("add", [add_export, add_layout])
def test_the_downgrade_refuses_to_discard_what_was_made(
    alembic: Alembic,
    db: Session,
    admin: User,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    add: Callable[[Session, User], None],
) -> None:
    add(db, admin)
    db.commit()
    alembic.downgrade("0005")
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade("0004")
    assert tables(engine) == BEFORE | set(EXPORT_TABLES)
    assert version_number(engine) == "0005"  # those after it had nothing to lose
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade("0004")
    assert tables(engine) == BEFORE


@pytest.mark.parametrize("dropped", [1, 2, 3, 4, 5])
def test_the_downgrade_finishes_after_stopping_partway(
    alembic: Alembic, engine: Engine, dropped: int
) -> None:
    alembic.upgrade("0005")
    with engine.begin() as connection:
        for table in list(reversed(EXPORT_TABLES))[:dropped]:
            connection.execute(text(f"DROP TABLE {table}"))
    alembic.downgrade("0004")
    assert tables(engine) == BEFORE
    assert version_number(engine) == "0004"


def test_an_export_goes_with_its_job_and_outlives_its_maker(db: Session, admin: User) -> None:
    add_export(db, admin)
    add_layout(db, admin)
    db.commit()
    db.delete(admin)
    db.commit()
    made = db.execute(
        text(
            "SELECT state, tries, jobs.created_by, exports.created_by, notices "
            "FROM jobs JOIN exports ON job_id = jobs.id"
        )
    ).one()
    assert tuple(made) == (JobState.WAITING, 0, None, None, None)  # NULL, not JSON null
    assert db.scalar(text("SELECT updated_by FROM book_layout WHERE id = 1")) is None
    db.execute(text("DELETE FROM jobs"))
    assert db.scalar(text("SELECT COUNT(*) FROM exports")) == 0


def test_the_layout_keeps_the_number_it_is_given() -> None:
    assert Base.metadata.tables["book_layout"].c.id.autoincrement is False
