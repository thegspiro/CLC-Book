import threading
from datetime import UTC, datetime
from typing import Any

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import Engine, inspect, select, text
from sqlalchemy.orm import Session

from clcbook.audit import record
from clcbook.locks import DATABASE_LOCK
from clcbook.models import (
    Base,
    OutlineStep,
    Piece,
    PieceKind,
    PieceStatus,
    PieceVersion,
    Place,
    User,
    VersionReason,
)
from clcbook.writing.document import check
from tests.integration.conftest import Alembic, make_user

# Each comes after the tables it refers to.
WRITING_TABLES = ("pieces", "piece_versions", "outline_steps")
ACCOUNT_TABLES = {
    "users",
    "passkeys",
    "challenges",
    "login_sessions",
    "recovery_codes",
    "setup_links",
    "audit_log",
}
SOURCE_TABLES = {"sources", "source_versions", "citation_settings"}
EXPORT_TABLES = ("jobs", "exports", "book_layout")
IMPORT_TABLES = ("imports", "import_answers")
SUBJECT_TABLES = ("subjects", "subject_versions")
MENTION_TABLES = ("mention_refusals",)
LINK_TABLES = ("subject_links",)
UPLOAD_TABLES = ("uploads",)
ATTACHED_TABLES = ("source_files", "source_parts")
SHARING_TABLES = ("shares", "guest_passwords", "guest_devices")
COMMENT_TABLES = ("comments", "comment_replies")
PHOTO_TABLES = (
    *("photos", "photo_people", "photo_versions", "photo_files", "photo_looks"),
    *("photo_folder_runs", "photo_folder_files"),
)
PASSAGE_TABLES = ("source_passages",)
EXPECTED_TABLES = (
    ACCOUNT_TABLES
    | set(WRITING_TABLES)
    | SOURCE_TABLES
    | set(EXPORT_TABLES)
    | set(IMPORT_TABLES)
    | set(SUBJECT_TABLES)
    | set(MENTION_TABLES)
    | set(LINK_TABLES)
    | set(UPLOAD_TABLES)
    | set(ATTACHED_TABLES)
    | set(PHOTO_TABLES)
    | set(PASSAGE_TABLES)
    | set(SHARING_TABLES)
    | set(COMMENT_TABLES)
)


def tables(engine: Engine) -> set[str]:
    return set(inspect(engine).get_table_names())


def index_names(engine: Engine, table: str) -> set[str | None]:
    return {index["name"] for index in inspect(engine).get_indexes(table)}


def create_only_users_table(engine: Engine) -> None:
    Base.metadata.tables["users"].create(engine)


def schema_differences(engine: Engine) -> list[object]:
    with engine.connect() as connection:
        context = MigrationContext.configure(
            connection, opts={"compare_type": True, "compare_server_default": True}
        )
        return list(compare_metadata(context, Base.metadata))


def test_upgrade_downgrade_upgrade(alembic: Alembic, engine: Engine) -> None:
    alembic.upgrade("head")
    assert "users" in tables(engine)
    alembic.downgrade("base")
    assert tables(engine) <= {"alembic_version"}
    alembic.upgrade("head")
    assert "users" in tables(engine)


def test_upgrade_finishes_after_stopping_halfway(alembic: Alembic, engine: Engine) -> None:
    create_only_users_table(engine)  # MySQL cannot undo a half-applied change
    alembic.upgrade("head")
    assert tables(engine) >= EXPECTED_TABLES
    assert schema_differences(engine) == []


def test_upgrade_adds_indexes_that_are_missing(alembic: Alembic, engine: Engine) -> None:
    alembic.upgrade("0001")
    with engine.begin() as connection:
        # As if the run had stopped between a table and its indexes.
        connection.execute(text("DROP INDEX ix_login_sessions_expires_at ON login_sessions"))
        connection.execute(text("DROP INDEX ix_setup_links_expires_at ON setup_links"))
        connection.execute(text("DELETE FROM alembic_version"))
    alembic.upgrade("head")
    assert "ix_login_sessions_expires_at" in index_names(engine, "login_sessions")
    assert "ix_setup_links_expires_at" in index_names(engine, "setup_links")
    assert schema_differences(engine) == []


def test_models_match_the_migration(alembic: Alembic, engine: Engine) -> None:
    alembic.upgrade("head")
    assert schema_differences(engine) == []


def test_a_difference_is_noticed(alembic: Alembic, engine: Engine) -> None:
    alembic.upgrade("head")
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE users MODIFY display_name varchar(10) NOT NULL"))
    assert schema_differences(engine) != []


def test_tables_have_the_agreed_engine_and_collation(alembic: Alembic, engine: Engine) -> None:
    alembic.upgrade("head")
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT table_name, engine, table_collation FROM information_schema.tables "
                "WHERE table_schema = DATABASE() AND table_name != 'alembic_version'"
            )
        ).all()
    assert {tuple(row) for row in rows} == {
        (name, "InnoDB", "utf8mb4_0900_ai_ci") for name in EXPECTED_TABLES
    }


def test_every_time_keeps_microseconds(alembic: Alembic, engine: Engine) -> None:
    # compare_metadata does not look at the precision.
    alembic.upgrade("head")
    with engine.connect() as connection:
        precisions = connection.scalars(
            text(
                "SELECT datetime_precision FROM information_schema.columns "
                "WHERE table_schema = DATABASE() AND data_type = 'datetime'"
            )
        ).all()
    assert precisions == [6] * 70


def test_downgrade_refuses_to_discard_accounts(
    alembic: Alembic, engine_with_one_user: Engine
) -> None:
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade("base")
    assert tables(engine_with_one_user) >= ACCOUNT_TABLES


@pytest.mark.parametrize("value", ["", "no", "YES"])
def test_only_yes_allows_data_loss(
    alembic: Alembic,
    engine_with_one_user: Engine,
    monkeypatch: pytest.MonkeyPatch,
    value: str,
) -> None:
    monkeypatch.setenv("ALLOW_DATA_LOSS", value)
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade("base")


@pytest.mark.parametrize("users_table", ["empty", "missing"])
def test_downgrade_refuses_to_discard_the_audit_log(
    alembic: Alembic, db: Session, engine: Engine, users_table: str
) -> None:
    record(db, "sign_in_refused", None, "203.0.113.9")  # before any account exists
    db.commit()
    alembic.downgrade("0001")
    if users_table == "missing":  # as if an earlier downgrade had stopped partway
        with engine.begin() as connection:
            connection.execute(text("SET FOREIGN_KEY_CHECKS = 0"))
            connection.execute(text("DROP TABLE users"))
            connection.execute(text("SET FOREIGN_KEY_CHECKS = 1"))
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade("base")
    assert db.scalar(text("SELECT COUNT(*) FROM audit_log")) == 1


def test_downgrade_discards_accounts_when_told_to(
    alembic: Alembic, engine_with_one_user: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade("base")
    assert tables(engine_with_one_user) <= {"alembic_version"}


def test_downgrade_finishes_after_stopping_halfway(alembic: Alembic, engine: Engine) -> None:
    alembic.upgrade("0001")
    with engine.begin() as connection:
        connection.execute(
            text(
                "DROP TABLE audit_log, setup_links, users, passkeys, challenges, "
                "login_sessions, recovery_codes"
            )
        )
    create_only_users_table(engine)
    alembic.downgrade("base")
    assert tables(engine) <= {"alembic_version"}


def test_a_second_migration_waits_for_the_first(alembic: Alembic, engine: Engine) -> None:
    errors: list[BaseException] = []

    def migrate() -> None:
        try:
            alembic.upgrade("head")
        except BaseException as error:
            errors.append(error)

    other = threading.Thread(target=migrate)
    with engine.connect() as first:
        assert first.scalar(text(f"SELECT GET_LOCK('{DATABASE_LOCK}', 0)")) == 1
        other.start()
        other.join(timeout=2)
        assert other.is_alive()
        assert tables(engine) == set()
        first.scalar(text(f"SELECT RELEASE_LOCK('{DATABASE_LOCK}')"))
    other.join(timeout=60)
    assert not other.is_alive()
    assert errors == []
    assert tables(engine) >= EXPECTED_TABLES
    with engine.connect() as connection:  # and it gave the lock back
        assert connection.scalar(text(f"SELECT IS_FREE_LOCK('{DATABASE_LOCK}')")) == 1


def test_deleting_a_user_removes_their_rows_but_keeps_the_log(db: Session) -> None:
    user = make_user()
    db.add(user)
    db.flush()
    values = {"user": user.id, "key": b"k" * 32}
    for statement in (
        "INSERT INTO passkeys (user_id, credential_id, public_key, sign_count, label, "
        "transports, created_at) VALUES (:user, :key, :key, 0, 'x', '[]', NOW(6))",
        "INSERT INTO challenges VALUES (:key, :user, 'register', :key, NOW(6))",
        "INSERT INTO login_sessions VALUES (:key, :user, NOW(6), NOW(6), NOW(6), 'x')",
        "INSERT INTO recovery_codes VALUES (:user, :key, NOW(6), NULL)",
        "INSERT INTO setup_links VALUES (:key, :user, NOW(6), NOW(6), NULL)",
        "INSERT INTO audit_log (at, user_id, action) VALUES (NOW(6), :user, 'sign_in')",
    ):
        db.execute(text(statement), values)
    db.delete(user)
    db.flush()
    for table in ACCOUNT_TABLES - {"users", "audit_log"}:
        assert db.scalar(text(f"SELECT COUNT(*) FROM {table}")) == 0, table
    assert db.execute(text("SELECT user_id, action FROM audit_log")).all() == [(None, "sign_in")]


# The writing tables, from migration 0002.

NOW = datetime(2026, 3, 1, 12, 0, 0, 123456, tzinfo=UTC)
# Precomposed and decomposed Greek, pointed Hebrew, emoji of several code points, the two
# separators that are not line ends to JSON, and what JSON has to escape.
HARD_WORDS = (
    "\u1f18\u03bd \u1f00\u03c1\u03c7\u1fc7 \u0395\u0313\u03bd "
    "\u05d1\u05bc\u05b0\u05e8\u05b5\u05d0\u05e9\u05c1\u05b4\u05d9\u05ea "
    "\U0001f600 \U0001f469\u200d\U0001f4bb \U00010348 "
    "a\u2028b\u2029c \t\r\n \\ \\u0041 \"q\" 'r' \x7f \ufeff e\u0301  "
)


def paragraph(words: str) -> dict[str, Any]:
    return {"type": "paragraph", "content": [{"type": "text", "text": words}]}


def hard_text() -> dict[str, Any]:
    """An accepted text with those words, ordered lists, and lists as deep as they go."""
    nested: dict[str, Any] = {
        "type": "bulletList",
        "content": [{"type": "listItem", "content": [paragraph(HARD_WORDS)]}],
    }
    for _ in range(5):
        nested = {
            "type": "orderedList",
            "content": [{"type": "listItem", "content": [paragraph("in"), nested]}],
        }
    heading = {
        "type": "heading",
        "attrs": {
            "level": 1,
            "id": "abcdefghijkl",
            "status": "done",
            "note": HARD_WORDS,
            "marks": [],
        },
        "content": [{"type": "text", "text": HARD_WORDS}],
    }
    numbered = [paragraph(f"{number} {HARD_WORDS}") for number in range(40, 0, -1)]
    return check({"type": "doc", "content": [heading, nested, *numbered]})


def large_text(size: int) -> dict[str, Any]:
    """A text with at least `size` bytes of words, in many short paragraphs and one long one."""
    words = "\u03bb\u03cc\u03b3\u03bf\u03c2 \U0001f600 \u05e9\u05dc\u05d5\u05dd word "
    short = words * 4
    half = size // 2
    content = [paragraph(short) for _ in range(half // len(short.encode()) + 1)]
    content.append(paragraph(words * (half // len(words.encode()) + 1)))
    return {"type": "doc", "content": content}


def piece(**overrides: Any) -> Piece:
    values: dict[str, Any] = {
        "kind": PieceKind.CHAPTER,
        "place": Place.BODY,
        "position": 0,
        "title": "A made-up chapter",
        "text": {"type": "doc", "content": [{"type": "paragraph"}]},
        "updated_at": NOW,
    }
    return Piece(**(values | overrides))


def version(of: Piece, **overrides: Any) -> PieceVersion:
    values: dict[str, Any] = {
        "piece_id": of.id,
        "revision": of.revision,
        "title": of.title,
        "text": of.text,
        "words": of.words,
        "created_at": NOW,
        "reason": VersionReason.WRITING,
    }
    return PieceVersion(**(values | overrides))


def step(**overrides: Any) -> OutlineStep:
    values: dict[str, Any] = {"at": NOW, "label": "Moved a chapter", "undo": {"moves": []}}
    return OutlineStep(**(values | overrides))


def version_number(engine: Engine) -> str:
    with engine.connect() as connection:
        return str(connection.scalar(text("SELECT version_num FROM alembic_version")))


def test_upgrade_from_accounts_keeps_the_users(alembic: Alembic, engine: Engine) -> None:
    alembic.upgrade("0001")
    with Session(engine) as session:
        session.add(make_user(display_name="Kept"))
        session.commit()
    alembic.upgrade("head")
    assert tables(engine) >= EXPECTED_TABLES
    with Session(engine) as session:
        assert session.scalars(text("SELECT display_name FROM users")).all() == ["Kept"]


@pytest.mark.parametrize("made", [1, 2, 3])
def test_the_writing_upgrade_finishes_after_stopping_between_tables(
    alembic: Alembic, engine: Engine, made: int
) -> None:
    alembic.upgrade("0001")
    for table in WRITING_TABLES[:made]:
        Base.metadata.tables[table].create(engine)
    alembic.upgrade("head")
    assert tables(engine) >= EXPECTED_TABLES
    assert schema_differences(engine) == []


def test_the_writing_upgrade_adds_indexes_that_are_missing(
    alembic: Alembic, engine: Engine
) -> None:
    alembic.upgrade("0002")
    with engine.begin() as connection:
        # As if the run had stopped between each table and its index. The second table then
        # has the index that MySQL makes by itself for the foreign key.
        connection.execute(text("DROP INDEX ix_pieces_place_part_id_position ON pieces"))
        connection.execute(
            text(
                "ALTER TABLE piece_versions "
                "ADD INDEX fk_piece_versions_piece_id_pieces (piece_id), "
                "DROP INDEX ix_piece_versions_piece_id_created_at"
            )
        )
        connection.execute(text("UPDATE alembic_version SET version_num = '0001'"))
    alembic.upgrade("head")
    assert "ix_pieces_place_part_id_position" in index_names(engine, "pieces")
    assert "ix_piece_versions_piece_id_created_at" in index_names(engine, "piece_versions")
    assert schema_differences(engine) == []


@pytest.mark.parametrize("table", WRITING_TABLES)
def test_downgrade_refuses_to_discard_writing(alembic: Alembic, db: Session, table: str) -> None:
    if table == "outline_steps":
        db.add(step())
    else:
        chapter = piece()
        db.add(chapter)
        db.flush()
        if table == "piece_versions":  # without its piece, as after a change by hand
            db.add(version(chapter))
            db.flush()
            db.execute(text("SET FOREIGN_KEY_CHECKS = 0"))
            db.execute(text("DELETE FROM pieces"))
            db.execute(text("SET FOREIGN_KEY_CHECKS = 1"))
    db.commit()
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade("0001")
    db.rollback()
    assert db.scalar(text(f"SELECT COUNT(*) FROM {table}")) == 1
    db.rollback()
    # The tables made since were empty and went first. The way up makes them again.
    assert set(inspect(db.get_bind()).get_table_names()) >= ACCOUNT_TABLES | set(WRITING_TABLES)
    alembic.upgrade("head")
    assert set(inspect(db.get_bind()).get_table_names()) >= EXPECTED_TABLES


def test_downgrade_discards_writing_when_told_to(
    alembic: Alembic, db: Session, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    db.add(make_user())
    chapter = piece()
    db.add(chapter)
    db.flush()
    db.add_all([version(chapter), step()])
    db.commit()
    monkeypatch.setenv("ALLOW_DATA_LOSS", "yes")
    alembic.downgrade("0001")
    assert tables(engine) == ACCOUNT_TABLES | {"alembic_version"}
    assert version_number(engine) == "0001"
    assert db.scalar(text("SELECT COUNT(*) FROM users")) == 1


@pytest.mark.parametrize("left", [0, 1, 2])
def test_the_writing_downgrade_finishes_after_stopping_partway(
    alembic: Alembic, engine: Engine, left: int
) -> None:
    alembic.upgrade("head")
    with engine.begin() as connection:
        # What refers to the pieces is gone by then: its downgrade comes first.
        connection.execute(text("DROP TABLE comment_replies, comments, shares"))
        for table in reversed(WRITING_TABLES[left:]):
            connection.execute(text(f"DROP TABLE {table}"))
    alembic.downgrade("0001")
    assert tables(engine) == ACCOUNT_TABLES | {"alembic_version"}
    assert version_number(engine) == "0001"


def test_a_downgrade_that_the_accounts_refuse_can_be_upgraded_again(
    alembic: Alembic, engine_with_one_user: Engine
) -> None:
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade("base")
    assert version_number(engine_with_one_user) == "0001"
    alembic.upgrade("head")
    assert tables(engine_with_one_user) >= EXPECTED_TABLES


def test_a_piece_starts_not_started_with_nothing_in_it(db: Session) -> None:
    part = piece(kind=PieceKind.PART, text=None)
    db.add(part)
    db.commit()
    db.refresh(part)
    assert (part.status, part.note, part.words, part.revision) == (
        PieceStatus.NOT_STARTED,
        "",
        0,
        0,
    )
    row = db.execute(text("SELECT kind, place, status, text, came_from FROM pieces")).one()
    assert tuple(row) == ("part", "body", "not_started", None, None)  # NULL, not JSON null


def test_a_text_and_its_order_come_back_as_they_were(db: Session) -> None:
    written = hard_text()
    chapter = piece(text=written, title=HARD_WORDS, note=HARD_WORDS, came_from=written)
    db.add(chapter)
    db.flush()
    db.add_all([version(chapter), step(undo=written)])
    chapter_id = chapter.id
    db.commit()
    db.expunge_all()
    stored = db.get_one(Piece, chapter_id)
    assert stored.text == written
    assert stored.came_from == written
    assert stored.title == HARD_WORDS
    assert stored.note == HARD_WORDS
    assert stored.updated_at == NOW
    assert db.scalars(select(PieceVersion.text)).one() == written
    assert db.scalars(select(OutlineStep.undo)).one() == written


@pytest.mark.parametrize("megabytes", [5, 7])
def test_a_large_text_is_stored_and_replaced(db: Session, megabytes: int) -> None:
    # With the server's own limits: max_allowed_packet, and the room for one change in its log.
    written = large_text(megabytes * 1024 * 1024)
    chapter = piece(text=written)
    db.add(chapter)
    db.flush()
    db.add(version(chapter))
    chapter_id = chapter.id
    db.commit()
    changed = {"type": "doc", "content": [paragraph("first"), *written["content"]]}
    chapter.text = changed
    db.commit()
    db.expunge_all()
    assert db.get_one(Piece, chapter_id).text == changed
    assert db.scalars(select(PieceVersion.text)).one() == written


def test_deleting_a_part_leaves_its_chapters(db: Session) -> None:
    part = piece(kind=PieceKind.PART, text=None)
    db.add(part)
    db.flush()
    chapter = piece(part_id=part.id)
    db.add(chapter)
    db.commit()
    db.delete(part)
    db.commit()
    db.refresh(chapter)
    assert chapter.part_id is None


def test_deleting_a_piece_removes_its_versions(db: Session) -> None:
    chapter = piece()
    db.add(chapter)
    db.flush()
    db.add(version(chapter))
    db.commit()
    db.delete(chapter)
    db.commit()
    assert db.scalar(text("SELECT COUNT(*) FROM piece_versions")) == 0


def test_deleting_a_user_keeps_the_writing(db: Session, admin: User) -> None:
    chapter = piece(
        updated_by=admin.id,
        editor_hash=b"h" * 32,
        editor_id=admin.id,
        editor_device="Laptop",
        editor_seen_at=NOW,
    )
    db.add(chapter)
    db.flush()
    db.add_all([version(chapter, created_by=admin.id), step(user_id=admin.id)])
    db.commit()
    db.delete(admin)
    db.commit()
    db.expire_all()
    assert (chapter.updated_by, chapter.editor_id) == (None, None)
    assert db.scalars(select(PieceVersion.created_by)).all() == [None]
    assert db.scalars(select(OutlineStep.user_id)).all() == [None]
