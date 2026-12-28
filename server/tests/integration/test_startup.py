"""`clcbook migrate`, `serve` and `health`, run as their own processes."""

import pytest
from sqlalchemy import Engine, text

from clcbook.config import Settings
from tests.integration.test_cli import finish, start


@pytest.fixture(autouse=True)
def folders(settings: Settings, tmp_path: object, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path))


def set_version(engine: Engine, version: str) -> None:
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num = :v"), {"v": version})


def test_migrate_says_what_ran_and_then_that_nothing_needed_to() -> None:
    first = finish(start("migrate"))
    assert first.returncode == 0, first.stderr
    assert "Ran migration 0001" in first.stdout
    second = finish(start("migrate"))
    assert second.returncode == 0, second.stderr
    assert second.stdout.strip() == "The database is up to date."


def test_migrate_refuses_a_database_from_another_version(engine: Engine) -> None:
    assert finish(start("migrate")).returncode == 0
    set_version(engine, "9999")
    result = finish(start("migrate"))
    assert result.returncode == 1
    assert "another version of the server" in result.stderr
    assert "Traceback" not in result.stderr


def test_a_statement_that_fails_is_one_plain_line(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE users (id int)"))  # in the migration's way
    monkeypatch.delenv("CLCBOOK_DEBUG", raising=False)
    result = finish(start("migrate"))
    assert result.returncode == 1
    lines = result.stderr.splitlines()
    assert len(lines) == 1, result.stderr
    # 3780: a later table's key does not fit the table in its way.
    assert "OperationalError 3780" in lines[0]

    monkeypatch.setenv("CLCBOOK_DEBUG", "1")
    result = finish(start("migrate"))
    assert result.returncode == 1
    assert "Traceback" in result.stderr


def test_serve_refuses_a_database_that_is_not_migrated() -> None:
    result = finish(start("serve", "--host", "127.0.0.1", "--port", "0"))
    assert result.returncode == 1
    assert "not up to date" in result.stderr
    assert "Traceback" not in result.stderr


def test_serve_refuses_a_database_from_another_version(engine: Engine) -> None:
    assert finish(start("migrate")).returncode == 0
    set_version(engine, "9999")
    result = finish(start("serve", "--host", "127.0.0.1", "--port", "0"))
    assert result.returncode == 1
    assert "another version of the server" in result.stderr


def test_health_fails_when_no_server_answers() -> None:
    result = finish(start("health", "--port", "1"))
    assert result.returncode == 1
    assert "Traceback" not in result.stderr
