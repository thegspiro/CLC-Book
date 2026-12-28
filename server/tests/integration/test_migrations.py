import threading

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import Engine, inspect, text
from sqlalchemy.orm import Session

from clcbook.audit import record
from clcbook.locks import DATABASE_LOCK
from clcbook.models import Base
from tests.integration.conftest import Alembic, make_user

EXPECTED_TABLES = {
    "users",
    "passkeys",
    "challenges",
    "login_sessions",
    "recovery_codes",
    "setup_links",
    "audit_log",
}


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
    alembic.upgrade("head")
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
    assert precisions == [6] * 14


def test_downgrade_refuses_to_discard_accounts(
    alembic: Alembic, engine_with_one_user: Engine
) -> None:
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade("base")
    assert tables(engine_with_one_user) >= EXPECTED_TABLES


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
    alembic.upgrade("head")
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
    for table in EXPECTED_TABLES - {"users", "audit_log"}:
        assert db.scalar(text(f"SELECT COUNT(*) FROM {table}")) == 0, table
    assert db.execute(text("SELECT user_id, action FROM audit_log")).all() == [(None, "sign_in")]
