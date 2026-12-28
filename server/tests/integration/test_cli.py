"""`clcbook setup-link`, run as its own process, as an operator runs it."""

import os
import re
import subprocess
import sys
import threading
import tomllib
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import Engine, event, func, select, text
from sqlalchemy.orm import Session

from clcbook import cli
from clcbook.auth.tokens import AuthError, use_setup_link
from clcbook.cli import main
from clcbook.config import Settings
from clcbook.locks import DATABASE_LOCK
from clcbook.models import Role, User
from tests.integration.conftest import PASSWORD, Alembic

SERVER = Path(__file__).parents[2]


def start(*arguments: str) -> subprocess.Popen[str]:
    return subprocess.Popen(
        [sys.executable, "-m", "clcbook.cli", *arguments],
        cwd=SERVER,
        env=os.environ.copy(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def finish(process: subprocess.Popen[str]) -> subprocess.CompletedProcess[str]:
    out, err = process.communicate(timeout=60)
    return subprocess.CompletedProcess(process.args, process.returncode, out, err)


Run = Callable[..., "subprocess.CompletedProcess[str]"]


@pytest.fixture
def run_cli(settings: Settings) -> Run:
    return lambda *arguments: finish(start(*arguments))


def count_admins(db: Session) -> int:
    db.rollback()
    return db.scalar(select(func.count()).select_from(User).where(User.role == Role.ADMIN)) or 0


def token_in(output: str) -> str:
    link, note = output.splitlines()
    match = re.fullmatch(r"https://book\.example\.org/setup#([A-Za-z0-9_-]{43})", link)
    assert match, link
    assert "once" in note and "one hour" in note
    return match[1]


def test_setup_link_command_never_makes_a_second_admin(run_cli: Run, db: Session) -> None:
    first = run_cli("setup-link", "--name", "  Test Admin ")
    second = run_cli("setup-link", "--name", "Other")
    assert (first.returncode, second.returncode) == (0, 0), first.stderr + second.stderr
    assert count_admins(db) == 1
    assert db.scalars(select(User.display_name)).one() == "Test Admin"
    assert first.stderr == ""
    assert "ignored" in second.stderr
    now = datetime.now(UTC)
    with pytest.raises(AuthError):  # the second link voided the first
        use_setup_link(db, token_in(first.stdout), now)
    assert use_setup_link(db, token_in(second.stdout), now).display_name == "Test Admin"


def test_two_runs_at_once_make_one_admin(db: Session, engine: Engine) -> None:
    with engine.connect() as holder:
        assert holder.scalar(text(f"SELECT GET_LOCK('{DATABASE_LOCK}', 0)")) == 1
        runs = [start("setup-link", "--name", name) for name in ("One", "Two")]
        for run in runs:
            with pytest.raises(subprocess.TimeoutExpired):
                run.wait(timeout=2)  # it waits for the lock
        assert count_admins(db) == 0
        holder.execute(text(f"SELECT RELEASE_LOCK('{DATABASE_LOCK}')"))
    results = [finish(run) for run in runs]
    assert [r.returncode for r in results] == [0, 0], [r.stderr for r in results]
    assert count_admins(db) == 1


@pytest.mark.parametrize("name", ["", "  ", "x" * 121, "a\nb"])
def test_bad_name(run_cli: Run, db: Session, name: str) -> None:
    result = run_cli("setup-link", "--name", name)
    assert_one_line_failure(result, "name")
    assert count_admins(db) == 0


def assert_one_line_failure(result: subprocess.CompletedProcess[str], word: str) -> None:
    assert result.returncode == 1, result.stderr
    assert result.stdout == ""
    assert len(result.stderr.splitlines()) == 1 and word in result.stderr, result.stderr
    assert "Traceback" not in result.stderr and PASSWORD not in result.stderr


def test_without_migrations(run_cli: Run) -> None:
    assert_one_line_failure(run_cli("setup-link", "--name", "A"), "migrations")


@pytest.mark.parametrize(
    ("variable", "value", "word"),
    [
        ("DB_PORT", "1", "database"),
        ("DB_HOST", "no-such-host.invalid", "database"),
        ("DB_PASSWORD", "wrong-password", "database"),
        ("PUBLIC_ORIGIN", "", "PUBLIC_ORIGIN"),
    ],
)
def test_bad_environment(
    run_cli: Run, monkeypatch: pytest.MonkeyPatch, variable: str, value: str, word: str
) -> None:
    monkeypatch.setenv(variable, value)
    result = run_cli("setup-link", "--name", "A")
    assert_one_line_failure(result, word)
    assert "wrong-password" not in result.stderr


def test_disabled_admin_gets_no_link(run_cli: Run, db: Session) -> None:
    assert run_cli("setup-link", "--name", "A").returncode == 0
    db.execute(text("UPDATE users SET disabled_at = UTC_TIMESTAMP(6)"))
    db.commit()
    assert_one_line_failure(run_cli("setup-link", "--name", "B"), "disabled")
    assert count_admins(db) == 1


def test_command_is_installed_under_its_name() -> None:
    project = tomllib.loads((SERVER / "pyproject.toml").read_text())["project"]
    assert project["scripts"] == {"clcbook": "clcbook.cli:main"}


def test_longest_name_is_accepted(run_cli: Run, db: Session) -> None:
    assert run_cli("setup-link", "--name", f" {'é' * 120} ").returncode == 0
    assert db.scalars(select(User.display_name)).one() == "é" * 120


def test_failure_to_release_the_lock_after_the_link_is_printed(
    db: Session, root_engine: Engine, capsys: pytest.CaptureFixture[str]
) -> None:
    killed = []

    def kill(connection: Any, cursor: Any, statement: str, *rest: Any) -> None:
        if "RELEASE_LOCK" in statement:
            thread = connection.connection.dbapi_connection.thread_id()
            with root_engine.connect() as root:
                root.execute(text(f"KILL {int(thread)}"))
            killed.append(thread)

    event.listen(Engine, "before_cursor_execute", kill)
    try:
        main(["setup-link", "--name", "A"])  # would raise SystemExit on failure
    finally:
        event.remove(Engine, "before_cursor_execute", kill)
    assert killed
    out, err = capsys.readouterr()
    assert err == ""
    assert use_setup_link(db, token_in(out), datetime.now(UTC)).display_name == "A"


def test_the_lock_is_held_through_every_commit_of_setup(
    db: Session, engine: Engine, capsys: pytest.CaptureFixture[str]
) -> None:
    held: list[bool] = []

    def look(session: Session) -> None:
        with engine.connect() as other:
            holder = other.scalar(text(f"SELECT IS_USED_LOCK('{DATABASE_LOCK}')"))
        held.append(holder is not None)

    event.listen(Session, "after_commit", look)
    try:
        main(["setup-link", "--name", "A"])
    finally:
        event.remove(Session, "after_commit", look)
    assert len(held) >= 2 and all(held), held


def test_a_downgrade_waits_for_a_setup_in_progress(
    db: Session,
    alembic: Alembic,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    errors: list[BaseException] = []
    waited: list[bool] = []

    def downgrade() -> None:
        try:
            alembic.downgrade("base")
        except BaseException as error:
            errors.append(error)

    other = threading.Thread(target=downgrade)
    setup = cli._setup_link

    def meanwhile(*arguments: Any) -> None:
        other.start()  # no account exists yet, so it would find nothing to lose
        other.join(timeout=2)
        waited.append(other.is_alive())
        setup(*arguments)

    db.rollback()
    monkeypatch.setattr(cli, "_setup_link", meanwhile)
    main(["setup-link", "--name", "A"])
    other.join(timeout=60)
    assert waited == [True]
    assert [str(error).startswith("this would delete") for error in errors] == [True]
    assert count_admins(db) == 1
