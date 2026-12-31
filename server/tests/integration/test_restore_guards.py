"""What keeps the server and a restore (ops/backup/restore.sh) out of each other's way."""

import signal
import socket
import subprocess
import time
from collections.abc import Callable, Iterator

import pytest
from sqlalchemy import Engine, text

from clcbook.config import Settings
from clcbook.locks import SERVER_LOCK
from tests.integration.test_cli import finish, start

HOLDER = text(f"SELECT IS_USED_LOCK('{SERVER_LOCK}')")
TAKE = text(f"SELECT GET_LOCK('{SERVER_LOCK}', 0)")


@pytest.fixture(autouse=True)
def folders(settings: Settings, tmp_path: object, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path))


def free_port() -> str:
    with socket.create_server(("127.0.0.1", 0)) as probe:
        return str(probe.getsockname()[1])


def wait_until(ready: Callable[[], bool], seconds: float = 40) -> None:
    deadline = time.monotonic() + seconds
    while not ready():
        assert time.monotonic() < deadline, "it never happened"
        time.sleep(0.05)


@pytest.fixture
def server(engine: Engine) -> Iterator[subprocess.Popen[str]]:
    assert finish(start("migrate")).returncode == 0
    port = free_port()
    process = start("serve", "--host", "127.0.0.1", "--port", port)

    def answers() -> bool:
        with socket.socket() as probe:
            return probe.connect_ex(("127.0.0.1", int(port))) == 0

    try:
        wait_until(answers)
        yield process
    finally:
        process.kill()
        process.communicate()


def holder(engine: Engine) -> int | None:
    with engine.connect() as connection:
        found: int | None = connection.scalar(HOLDER)
        return found


def test_a_running_server_holds_the_lock_and_a_stopped_one_does_not(
    engine: Engine, server: subprocess.Popen[str]
) -> None:
    assert holder(engine) is not None
    server.send_signal(signal.SIGTERM)
    server.wait(timeout=30)
    wait_until(lambda: holder(engine) is None)


def test_a_server_that_loses_the_connection_takes_the_lock_again(
    engine: Engine, root_engine: Engine, server: subprocess.Popen[str]
) -> None:
    before = holder(engine)
    with root_engine.connect() as root:
        root.execute(text(f"KILL {before}"))
    wait_until(lambda: holder(engine) not in (None, before))
    assert server.poll() is None


def test_a_server_that_loses_the_lock_to_a_restore_stops(
    engine: Engine, root_engine: Engine, server: subprocess.Popen[str]
) -> None:
    with engine.connect() as restore:
        with root_engine.connect() as root:
            root.execute(text(f"KILL {holder(engine)}"))
        wait_until(lambda: restore.scalar(TAKE) == 1)
        _, said = server.communicate(timeout=60)
    assert "restore" in said


def test_a_server_does_not_start_during_a_restore(engine: Engine) -> None:
    assert finish(start("migrate")).returncode == 0
    with engine.connect() as restore:
        assert restore.scalar(TAKE) == 1
        result = finish(start("serve", "--host", "127.0.0.1", "--port", "0"))
    assert result.returncode == 1
    assert "restore" in result.stderr
    assert "Traceback" not in result.stderr


@pytest.mark.parametrize("saved", ["before-restore/before-restore-2026-03-01.sql.gz", ""])
def test_nothing_uses_a_database_whose_restore_was_not_finished(engine: Engine, saved: str) -> None:
    assert finish(start("migrate")).returncode == 0
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE restore_unfinished (saved VARCHAR(255))"))
        connection.execute(text("INSERT INTO restore_unfinished VALUES (:s)"), {"s": saved})
    for command in (["migrate"], ["serve", "--host", "127.0.0.1", "--port", "0"]):
        result = finish(start(*command))
        assert result.returncode == 1
        assert "A restore was not finished" in result.stderr
        assert ("restore before-restore/" in result.stderr) is bool(saved)
        assert "Traceback" not in result.stderr
