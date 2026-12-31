"""The migration for imports, on a book that the server at 0006 wrote."""

from typing import Any

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from clcbook.exports import jobs
from clcbook.models import NAMES_NOTE, Import, ImportAnswer, User
from tests.integration.conftest import NOW, Alembic
from tests.integration.test_exports_migration import (
    BEFORE,
    add_export,
    add_layout,
    dump,
    write_a_book,
)
from tests.integration.test_migrating_hidden import stops_after
from tests.integration.test_migrations import (
    ATTACHED_TABLES,
    COMMENT_TABLES,
    EXPORT_TABLES,
    IMPORT_TABLES,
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

AT_0006 = BEFORE | set(EXPORT_TABLES)


def write(engine: Engine) -> dict[str, list[Any]]:
    """A book with a PDF. The answer is all that is in it."""
    write_a_book(engine)
    with Session(engine) as db:
        user = db.query(User).one()
        add_export(db, user)
        add_layout(db, user)
        db.commit()
    return everything(engine)


def everything(engine: Engine) -> dict[str, list[Any]]:
    with engine.connect() as connection:
        exports = {
            name: [tuple(row) for row in connection.execute(text(f"SELECT * FROM {name}"))]
            for name in EXPORT_TABLES
        }
    return dump(engine) | exports


def with_the_note(before: dict[str, list[Any]]) -> dict[str, list[Any]]:
    """The same at 0012, which gives the look of the book one more column, with words in it."""
    return before | {"book_layout": [(*row, NAMES_NOTE) for row in before["book_layout"]]}


def add_import(db: Session, user: User, **overrides: Any) -> Import:
    values: dict[str, Any] = {
        "file_name": "made-up.docx",
        "bytes": 12,
        "created_at": NOW,
        "created_by": user.id,
    }
    made = Import(**(values | overrides))
    db.add(made)
    db.flush()
    return made


def add_answer(db: Session, made: Import, user: User) -> None:
    db.add(
        ImportAnswer(
            import_id=made.id,
            kind="title",
            item="0",
            value={"title": "One"},
            updated_at=NOW,
            updated_by=user.id,
        )
    )


def test_the_book_is_the_same_after_the_upgrade_and_the_way_back(
    alembic: Alembic, engine: Engine
) -> None:
    alembic.upgrade("0006")
    before = write(engine)
    assert all(before.values())
    for _ in range(2):
        alembic.upgrade("head")
        assert everything(engine) == with_the_note(before)
        made = {*IMPORT_TABLES, *SUBJECT_TABLES, *MENTION_TABLES, *LINK_TABLES, *UPLOAD_TABLES}
        made |= {*ATTACHED_TABLES, *SHARING_TABLES, *COMMENT_TABLES, *PHOTO_TABLES, *PASSAGE_TABLES}
        assert tables(engine) == AT_0006 | made
        assert schema_differences(engine) == []
    alembic.downgrade("0006")  # nothing is in the new tables
    assert everything(engine) == before
    assert tables(engine) == AT_0006


@pytest.mark.parametrize("made", [0, 1])
def test_the_upgrade_finishes_after_stopping_between_tables(
    alembic: Alembic, engine: Engine, made: int
) -> None:
    alembic.upgrade("0006")
    before = write(engine)
    with stops_after(made, word="\nCREATE TABLE"), pytest.raises(ConnectionError):
        alembic.upgrade("head")
    assert tables(engine) == AT_0006 | set(IMPORT_TABLES[:made])
    assert version_number(engine) == "0006"
    alembic.upgrade("head")
    assert everything(engine) == with_the_note(before)
    assert schema_differences(engine) == []


def test_the_downgrade_refuses_to_discard_an_import(
    alembic: Alembic, db: Session, admin: User, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_import(db, admin)
    db.commit()
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade("0006")
    assert tables(engine) == AT_0006 | set(IMPORT_TABLES)
    assert version_number(engine) == "0007"  # those after it had nothing to lose
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade("0006")
    assert tables(engine) == AT_0006


@pytest.mark.parametrize("dropped", [1, 2])
def test_the_downgrade_finishes_after_stopping_partway(
    alembic: Alembic, engine: Engine, dropped: int
) -> None:
    alembic.upgrade("head")
    with engine.begin() as connection:
        for table in list(reversed(IMPORT_TABLES))[:dropped]:
            connection.execute(text(f"DROP TABLE {table}"))
    alembic.downgrade("0006")
    assert tables(engine) == AT_0006
    assert version_number(engine) == "0006"


def test_an_import_outlives_its_job_and_its_maker(db: Session, admin: User) -> None:
    job = jobs.add(db, "word_import", admin.id, NOW)
    made = add_import(db, admin, job_id=job.id)
    add_answer(db, made, admin)
    db.commit()
    db.execute(text("DELETE FROM jobs"))
    db.delete(admin)
    db.commit()
    row = db.execute(
        text(
            "SELECT job_id, created_by, updated_by, found, pieces "
            "FROM imports JOIN import_answers ON import_id = id"
        )
    ).one()
    assert tuple(row) == (None, None, None, None, None)  # NULL, not JSON null
    db.execute(text("DELETE FROM imports"))
    assert db.scalar(text("SELECT COUNT(*) FROM import_answers")) == 0
