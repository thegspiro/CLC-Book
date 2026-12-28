import socket
import tempfile
from pathlib import Path

import pytest

from clcbook.db import make_engine
from clcbook.startup import StartupError, folder_problem, wait_for_database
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


def test_waiting_for_the_database_gives_up_with_a_plain_message(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with socket.socket() as closed:
        closed.bind(("127.0.0.1", 0))  # bound and not listening, so connections are refused
        engine = make_engine(
            make_settings(db_host="127.0.0.1", db_port=closed.getsockname()[1], db_password="pw-x1")
        )
        with pytest.raises(StartupError, match="did not answer"):
            wait_for_database(engine, limit=0.3, pause=0.05, report_every=0.1)
    said = capsys.readouterr().err
    lines = said.splitlines()
    assert 1 <= len(lines) <= 5
    assert all(line.startswith("Waiting for the database") for line in lines)
    assert "pw-x1" not in said
