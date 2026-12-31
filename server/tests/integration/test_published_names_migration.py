"""The migration that adds the published names, on a book in use."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, inspect, text
from sqlalchemy.orm import Session

from clcbook.models import NAMES_NOTE, Base, Subject, SubjectVersion, User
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
    version_number,
)
from tests.integration.test_subjects_migration import CONTENT, subject

THIS, BEFORE = "0012", "0011"
EARLIER_TABLES = EXPECTED_TABLES - {
    *UPLOAD_TABLES,
    *ATTACHED_TABLES,
    *SHARING_TABLES,
    *COMMENT_TABLES,
    *PHOTO_TABLES,
    *PASSAGE_TABLES,
}
COLUMNS = (
    ("subjects", "published"),
    ("subject_versions", "published"),
    ("book_layout", "names_note"),
)


@pytest.fixture
def book(alembic: Alembic, engine: Engine) -> Iterator[Session]:
    alembic.upgrade(BEFORE)
    write_a_book(engine)
    with Session(engine) as db:
        kept = subject()
        db.add(kept)
        db.flush()
        db.add(SubjectVersion(subject_id=kept.id, **CONTENT))
        add_layout(db, db.query(User).one())
        db.commit()
        yield db


def everything(db: Session) -> Any:
    """Every row of every table and how they are made, without the new columns."""
    found = {}
    for table in sorted(EARLIER_TABLES):
        order = ", ".join(f"`{column.name}`" for column in Base.metadata.tables[table].primary_key)
        rows = db.execute(text(f"SELECT * FROM {table} ORDER BY {order}")).mappings()
        new = {column for of, column in COLUMNS if of == table}
        made = db.execute(text(f"SHOW CREATE TABLE {table}")).one()[1]
        found[table] = (
            [{name: value for name, value in row.items() if name not in new} for row in rows],
            [line for line in made.splitlines() if not any(f"`{one}`" in line for one in new)],
        )
    db.rollback()
    return found


def there(engine: Engine) -> int:
    return sum(
        column in {one["name"] for one in inspect(engine).get_columns(table)}
        for table, column in COLUMNS
    )


def test_the_book_stays_as_it_was(book: Session, alembic: Alembic, engine: Engine) -> None:
    before = everything(book)
    for table in ("pieces", "subjects", "subject_versions", "book_layout"):
        assert before[table][0], table
    for _ in range(2):
        assert there(engine) == 0
        alembic.upgrade(THIS)
        assert there(engine) == 3 and everything(book) == before
        alembic.upgrade("head")
        assert schema_differences(engine) == []
        said = [book.scalar(text(f"SELECT {column} FROM {table}")) for table, column in COLUMNS]
        assert said == ["", "", NAMES_NOTE]
        book.rollback()
        alembic.downgrade(BEFORE)  # nobody has a published name, so nothing is lost
        assert everything(book) == before


@pytest.mark.parametrize("done", [0, 1, 2, 3])
def test_one_that_stops_partway_can_be_run_again(
    book: Session, alembic: Alembic, engine: Engine, done: int
) -> None:
    before = everything(book)

    def stops(word: str) -> Any:
        return stops_after(done, word) if done < 3 else stops_after(0, "UPDATE alembic_version")

    with stops("ALTER TABLE"), pytest.raises(ConnectionError):
        alembic.upgrade(THIS)
    assert (there(engine), version_number(engine)) == (done, BEFORE)
    alembic.upgrade(THIS)
    assert (there(engine), version_number(engine)) == (3, THIS)
    with stops("ALTER TABLE"), pytest.raises(ConnectionError):
        alembic.downgrade(BEFORE)
    assert (there(engine), version_number(engine)) == (3 - done, THIS)
    alembic.downgrade(BEFORE)
    assert (there(engine), version_number(engine)) == (0, BEFORE)
    assert everything(book) == before


@pytest.mark.parametrize(
    "used",
    [
        "UPDATE subjects SET published = 'Hale, Bertram'",
        "UPDATE subject_versions SET published = 'Hale, Bertram'",
        "UPDATE book_layout SET names_note = ''",
        """UPDATE subjects SET others = '[{"name": "T", "points": true, "published": "B"}]'""",
    ],
)
@pytest.mark.parametrize("value", [None, "YES", "yes"])
def test_the_downgrade_forgets_them_only_when_told_to(
    book: Session,
    alembic: Alembic,
    engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    used: str,
    value: str | None,
) -> None:
    alembic.upgrade(THIS)
    book.execute(text(used))
    book.commit()
    if value is not None:
        monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    if value == "yes":
        alembic.downgrade(BEFORE)
        assert (there(engine), version_number(engine)) == (0, BEFORE)
        return
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade(BEFORE)
    assert (there(engine), version_number(engine)) == (3, THIS)


def test_the_release_before_can_still_write(db: Session) -> None:
    """It names none of the new columns."""
    db.execute(
        text(
            "INSERT INTO subjects (made_key, kind, name, others, note, facts, revision, "
            "created_at, updated_at) VALUES ('cccccccccccc', 'person', 'Lee, Ann', '[]', '', '{}', "
            "1, :now, :now)"
        ),
        {"now": NOW.replace(tzinfo=None)},
    )
    assert db.query(Subject).one().published == ""
