import socket
import tempfile
import time
from pathlib import Path

import pytest
from alembic import command
from sqlalchemy.exc import OperationalError

from clcbook import startup
from clcbook.db import make_engine
from clcbook.locks import LockBusy
from clcbook.startup import StartupError, folder_problem, upgrade, wait_for_database
from tests.factories import make_settings


def problem(path: Path, *, write: bool = True) -> str | None:
    return folder_problem(path, "/srv/book/data", "DATA_PATH", 99, 100, write=write)


def test_a_usable_folder_has_no_problem(tmp_path: Path) -> None:
    assert problem(tmp_path) is None
    assert problem(tmp_path, write=False) is None
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("write", [True, False])
def test_a_folder_that_is_not_there(tmp_path: Path, write: bool) -> None:
    said = problem(tmp_path / "nowhere", write=write)
    assert said is not None
    assert "/srv/book/data" in said and "DATA_PATH" in said and "99:100" in said
    assert "chown -R 99:100 /srv/book/data" in said


def test_a_folder_that_refuses_writing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(**_: object) -> None:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(tempfile, "TemporaryFile", refuse)
    said = problem(tmp_path)
    assert said is not None and "cannot be written by user 99:100" in said


def test_the_suggested_command_quotes_the_folder(tmp_path: Path) -> None:
    said = folder_problem(
        tmp_path / "nowhere", "/srv/our book; data", "DATA_PATH", 99, 100, write=True
    )
    assert said is not None
    assert "chown -R 99:100 '/srv/our book; data'" in said


def migration_that_raises(monkeypatch: pytest.MonkeyPatch, error: Exception) -> None:
    def fail(*_: object) -> None:
        raise error

    monkeypatch.delenv("CLCBOOK_DEBUG", raising=False)
    monkeypatch.setattr(startup, "schema_problem", lambda _: None)
    monkeypatch.setattr(command, "upgrade", fail)


def failed_migration() -> str:
    with pytest.raises(StartupError) as caught:
        upgrade(make_engine(make_settings()))
    return str(caught.value)


def disk_full() -> OperationalError:
    cause = Exception(1021, "Disk full (/var/lib/mysql/secret-value)")
    return OperationalError("INSERT secret-value", {}, cause)


@pytest.mark.parametrize(
    ("error", "named"),
    [
        (disk_full(), "OperationalError 1021"),
        (OSError(28, "No space left: secret-value"), "OSError 28"),
        (KeyError("secret-value"), "KeyError"),
    ],
)
def test_a_failed_migration_is_named_in_one_line_without_values(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    error: Exception,
    named: str,
) -> None:
    migration_that_raises(monkeypatch, error)
    said = failed_migration()
    assert named in said and "start again" in said and "CLCBOOK_DEBUG=1" in said
    assert "\n" not in said and "secret-value" not in said
    assert capsys.readouterr().err == ""


def test_a_migration_that_waited_too_long_for_the_lock_says_so(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    migration_that_raises(monkeypatch, LockBusy())
    said = failed_migration()
    assert "LockBusy" in said and "still running" in said and "start again" in said


@pytest.mark.parametrize(("debug", "shown"), [("1", True), ("0", False), ("", False)])
def test_the_traceback_shows_only_when_asked_for(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    debug: str,
    shown: bool,
) -> None:
    migration_that_raises(monkeypatch, disk_full())
    monkeypatch.setenv("CLCBOOK_DEBUG", debug)
    failed_migration()
    assert ("Traceback" in capsys.readouterr().err) is shown


def waited_in_vain(
    listener: socket.socket, capsys: pytest.CaptureFixture[str], limit: float
) -> tuple[list[str], float]:
    """What was said while waiting for the database there, and for how long it was waited for."""
    host, port = listener.getsockname()
    settings = make_settings(db_host=host, db_port=port, db_password="pw-x1")
    started = time.monotonic()
    with pytest.raises(StartupError, match="did not answer"):
        wait_for_database(settings, limit=limit, pause=0.05, report_every=0.1)
    waited = time.monotonic() - started
    said = capsys.readouterr().err
    assert "pw-x1" not in said
    lines = said.splitlines()
    assert all(line.startswith("Waiting for the database") for line in lines)
    return lines, waited


def test_waiting_for_the_database_gives_up_with_a_plain_message(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with socket.socket() as closed:
        closed.bind(("127.0.0.1", 0))  # bound and not listening, so connections are refused
        lines, _ = waited_in_vain(closed, capsys, limit=0.3)
    assert 1 <= len(lines) <= 5


def test_a_database_that_accepts_and_says_nothing_is_given_up_on_in_time(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(startup, "_TRY_SECONDS", 0.4)
    # The system accepts for it, and nothing is ever sent.
    with socket.create_server(("127.0.0.1", 0)) as silent:
        lines, waited = waited_in_vain(silent, capsys, limit=1)
    assert len(lines) >= 2  # each silence was one failed try, and another was made
    assert 1 <= waited < 2


def test_one_try_never_outlasts_the_whole_wait(capsys: pytest.CaptureFixture[str]) -> None:
    with socket.create_server(("127.0.0.1", 0)) as silent:
        _, waited = waited_in_vain(silent, capsys, limit=0.3)
    assert waited < 1.5
