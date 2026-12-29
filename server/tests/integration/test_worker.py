"""The worker's loop, with made-up work in place of the typesetting."""

import logging
import os
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import Engine, event, select, text, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from testcontainers.community.mysql import MySqlContainer

from clcbook import cli
from clcbook.config import Settings
from clcbook.exports import jobs, worker
from clcbook.exports.worker import Handlers, JobFailed, Running, Stopped, work
from clcbook.locks import WORKER_LOCK
from clcbook.models import Job, JobState, Piece, User
from tests.integration.conftest import HEAD, Alembic
from tests.integration.test_cli import finish, start
from tests.integration.test_migrations import piece
from tests.integration.test_restore_guards import wait_until

LONG = [sys.executable, "-c", "import time; time.sleep(120)"]
SHORT = [sys.executable, "-c", "import time; time.sleep(1.5)"]


class Worker:
    """work() in a thread of its own."""

    def __init__(self, settings: Settings, handlers: Handlers, alive: Path) -> None:
        self.stop = threading.Event()
        self.alive = alive
        self._thread = threading.Thread(target=work, args=(settings, handlers, self.stop, alive))
        self._thread.start()

    def end(self, seconds: float = 20) -> None:
        self.stop.set()
        self._thread.join(timeout=seconds)
        assert not self._thread.is_alive()


Begin = Callable[..., Worker]


@pytest.fixture
def begin(settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Begin]:
    monkeypatch.setattr(worker, "LOOK_SECONDS", 0.2)
    begun: list[Worker] = []

    def begin(**handlers: Callable[[Running], None]) -> Worker:
        begun.append(Worker(settings, handlers, tmp_path / "alive"))
        return begun[-1]

    yield begin
    for one in begun:
        one.end()


def add(db: Session, user: User, kind: str = "draft") -> int:
    job_id = jobs.add(db, kind, user.id, datetime.now(UTC)).id
    db.commit()
    return job_id


def look(db: Session, job_id: int) -> tuple[JobState, str | None]:
    db.rollback()
    state, error = db.execute(select(Job.state, Job.error).where(Job.id == job_id)).one()
    return state, error


def has_ended(db: Session, *job_ids: int) -> None:
    ended = (JobState.DONE, JobState.FAILED)
    wait_until(lambda: all(look(db, job_id)[0] in ended for job_id in job_ids))


def connections(root_engine: Engine, but: Engine) -> set[int]:
    """The connections of the server's database user, without those of this engine."""
    but.dispose()
    with root_engine.connect() as root:
        return set(
            root.scalars(
                text("SELECT id FROM performance_schema.processlist WHERE user = 'clcbook'")
            )
        )


def store_title(running: Running) -> None:
    def store(db: Session) -> None:
        db.add(piece(title=f"Made by {running.job_id}"))

    running.finish(store)


def titles(db: Session) -> list[str]:
    db.rollback()
    return list(db.scalars(select(Piece.title).order_by(Piece.id)))


def test_a_job_is_done_and_what_it_made_is_stored(db: Session, admin: User, begin: Begin) -> None:
    begin(draft=store_title)
    first, second = add(db, admin), add(db, admin)
    has_ended(db, first, second)
    assert look(db, first) == look(db, second) == (JobState.DONE, None)
    assert titles(db) == [f"Made by {first}", f"Made by {second}"]


def test_a_failure_is_recorded_and_the_next_is_still_done(
    db: Session, admin: User, begin: Begin, caplog: pytest.LogCaptureFixture
) -> None:
    def refuse(running: Running) -> None:
        raise JobFailed("citations_failed")

    def broken(running: Running) -> None:
        raise ValueError("words of the book")

    def not_stored(running: Running) -> None:
        def store(db: Session) -> None:
            db.add(piece(title="Half"))
            db.flush()
            raise JobFailed("no_room")

        running.finish(store)

    kinds = ("refuse", "broken", "not_stored", "unknown", "draft")
    added = [add(db, admin, kind) for kind in kinds]
    begin(refuse=refuse, broken=broken, not_stored=not_stored, draft=store_title)
    has_ended(db, *added)
    assert [look(db, job_id) for job_id in added] == [
        (JobState.FAILED, "citations_failed"),
        (JobState.FAILED, "server_error"),
        (JobState.FAILED, "no_room"),
        (JobState.FAILED, "server_error"),
        (JobState.DONE, None),
    ]
    assert titles(db) == [f"Made by {added[-1]}"]
    assert "ValueError" in caplog.text and "test_worker.py:" in caplog.text
    assert "words of the book" not in caplog.text


# --- When the database may not be touched ---


def stands_aside(db: Session, root_engine: Engine, job_id: int) -> None:
    """It takes nothing, and no connection of its lasts."""
    engine = db.get_bind()
    assert isinstance(engine, Engine)
    db.rollback()
    time.sleep(1)
    before = connections(root_engine, engine)
    time.sleep(1)
    assert before & connections(root_engine, engine) == set()
    wait_until(lambda: connections(root_engine, engine) == set())
    assert look(db, job_id) == (JobState.WAITING, None)


def test_it_stands_aside_while_a_restore_has_the_lock(
    db: Session, admin: User, begin: Begin, root_engine: Engine, caplog: pytest.LogCaptureFixture
) -> None:
    job_id = add(db, admin)
    with root_engine.connect() as restore:
        assert restore.scalar(text(f"SELECT GET_LOCK('{WORKER_LOCK}', 0)")) == 1
        begun = begin(draft=store_title)
        stands_aside(db, root_engine, job_id)
        assert time.time() - begun.alive.stat().st_mtime < 5
        assert len(caplog.records) == 1  # it says why, once
        restore.scalar(text(f"SELECT RELEASE_LOCK('{WORKER_LOCK}')"))
    has_ended(db, job_id)
    assert look(db, job_id) == (JobState.DONE, None)


@pytest.mark.parametrize(
    ("spoil", "mend"),
    [
        (
            "UPDATE alembic_version SET version_num = '9999'",
            f"UPDATE alembic_version SET version_num = '{HEAD}'",
        ),
        (
            "UPDATE alembic_version SET version_num = '0001'",
            f"UPDATE alembic_version SET version_num = '{HEAD}'",
        ),
        ("CREATE TABLE restore_unfinished (saved VARCHAR(255))", "DROP TABLE restore_unfinished"),
    ],
)
def test_it_stands_aside_while_the_database_is_not_as_it_should_be(
    db: Session, admin: User, begin: Begin, root_engine: Engine, spoil: str, mend: str
) -> None:
    job_id = add(db, admin)
    db.execute(text(spoil))
    db.commit()
    begin(draft=store_title)
    stands_aside(db, root_engine, job_id)
    db.execute(text(mend))
    db.commit()
    has_ended(db, job_id)
    assert look(db, job_id) == (JobState.DONE, None)


def test_it_waits_while_the_database_lets_nobody_in(
    db: Session, admin: User, begin: Begin, root_engine: Engine
) -> None:
    job_id = add(db, admin)
    with root_engine.connect() as root:
        root.execute(text("ALTER USER clcbook ACCOUNT LOCK"))
        try:
            begun = begin(draft=store_title)
            time.sleep(1)
            assert root.scalar(text("SELECT state FROM clcbook.jobs")) == "waiting"
            assert time.time() - begun.alive.stat().st_mtime < 5
        finally:
            root.execute(text("ALTER USER clcbook ACCOUNT UNLOCK"))
    has_ended(db, job_id)
    assert look(db, job_id) == (JobState.DONE, None)


def test_it_goes_on_after_a_database_that_was_stuck(
    db: Session,
    admin: User,
    begin: Begin,
    mysql: MySqlContainer,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(worker, "ANSWER_SECONDS", 1)
    begun = begin(draft=store_title)
    container = mysql.get_wrapped_container()
    container.pause()  # it can still be connected to, but says nothing
    try:
        time.sleep(4)
        assert time.time() - begun.alive.stat().st_mtime < 4
    finally:
        container.unpause()
    job_id = add(db, admin)
    has_ended(db, job_id)
    assert look(db, job_id) == (JobState.DONE, None)


def test_a_job_that_loses_the_database_is_tried_again(
    db: Session, admin: User, begin: Begin, root_engine: Engine
) -> None:
    tries: list[int] = []

    def read(running: Running) -> None:
        tries.append(running.job_id)
        with running.reading() as session:
            if len(tries) == 1:
                own = session.scalar(text("SELECT CONNECTION_ID()"))
                with root_engine.connect() as root:
                    root.execute(text(f"KILL {own}"))
            session.scalar(select(Piece.id))
        store_title(running)

    job_id = add(db, admin)
    begin(draft=read)
    wait_until(lambda: len(tries) == 1)
    time.sleep(0.5)
    assert look(db, job_id) == (JobState.RUNNING, None)
    db.execute(update(Job).values(seen_at=datetime.now(UTC) - timedelta(minutes=3)))
    db.commit()
    has_ended(db, job_id)
    assert look(db, job_id) == (JobState.DONE, None)
    assert len(tries) == 2


def test_a_wrong_query_is_a_failure_and_not_a_lost_database(
    db: Session, admin: User, begin: Begin, caplog: pytest.LogCaptureFixture
) -> None:
    def wrong(running: Running) -> None:
        with running.reading() as session:
            session.execute(text("SELECT no_such_column FROM pieces"))

    job_id = add(db, admin)
    begin(draft=wrong)
    wait_until(lambda: "Job" in caplog.text)
    has_ended(db, job_id)
    assert look(db, job_id) == (JobState.FAILED, "server_error")
    assert db.scalar(select(Job.tries)) == 1
    assert "OperationalError 1054 at" in caplog.text and "test_worker.py:" in caplog.text
    assert "no_such_column" not in caplog.text


@pytest.mark.parametrize("number", [1053, 1205, 1213])
def test_a_job_that_met_a_busy_database_is_left_for_later(
    db: Session, admin: User, begin: Begin, caplog: pytest.LogCaptureFixture, number: int
) -> None:
    def busy(running: Running) -> None:
        with running.reading() as session:
            signal_it = f"SIGNAL SQLSTATE 'HY000' SET MYSQL_ERRNO = {number}"
            session.execute(text(signal_it))

    job_id = add(db, admin)
    begin(draft=busy)
    wait_until(lambda: f"lost the database: OperationalError {number}" in caplog.text)
    time.sleep(0.5)
    assert look(db, job_id) == (JobState.RUNNING, None)


def test_a_lost_connection_is_not_opened_again_to_free_the_lock(
    db: Session, settings: Settings, root_engine: Engine, tmp_path: Path
) -> None:
    said: list[str] = []

    def hear(_c: Any, _cursor: Any, statement: str, *_: Any) -> None:
        said.append(statement)

    database = worker._Database(settings, threading.Event(), tmp_path / "alive")
    event.listen(database._engine, "before_cursor_execute", hear)
    with pytest.raises(OperationalError), database.session() as session:
        own = session.scalar(text("SELECT CONNECTION_ID()"))
        with root_engine.connect() as root:
            root.execute(text(f"KILL {own}"))
        session.execute(text("SELECT 'the last'"))
    assert said[-1] == "SELECT 'the last'"


# --- What a handler gets ---


def test_what_is_read_is_all_of_one_moment_with_the_lock_held(
    db: Session, admin: User, begin: Begin, engine: Engine
) -> None:
    db.add_all([piece(title="one"), piece(title="two")])
    db.commit()
    seen: list[object] = []

    def read(running: Running) -> None:
        with running.reading() as session:
            seen.extend(session.scalars(select(Piece.title).order_by(Piece.id).limit(1)))
            seen.append(
                session.scalar(text(f"SELECT IS_USED_LOCK('{WORKER_LOCK}') = CONNECTION_ID()"))
            )
            with Session(engine) as writer:
                writer.execute(text("UPDATE pieces SET title = 'changed'"))
                writer.commit()
            seen.extend(session.scalars(select(Piece.title).order_by(Piece.id)))
        with running.reading() as session:
            seen.extend(session.scalars(select(Piece.title).order_by(Piece.id)))

    job_id = add(db, admin)
    begin(draft=read)
    has_ended(db, job_id)
    assert seen == ["one", 1, "one", "two", "changed", "changed"]
    assert look(db, job_id) == (JobState.DONE, None)  # it had nothing to store


def test_reading_waits_while_it_may_not(
    db: Session, admin: User, begin: Begin, root_engine: Engine
) -> None:
    here, go_on = threading.Event(), threading.Event()
    read: list[object] = []

    def handler(running: Running) -> None:
        here.set()
        assert go_on.wait(20)
        with running.reading() as session:
            read.append(session.scalar(text("SELECT 1")))

    job_id = add(db, admin)
    begin(draft=handler)
    assert here.wait(20)
    with root_engine.connect() as restore:
        assert restore.scalar(text(f"SELECT GET_LOCK('{WORKER_LOCK}', 5)")) == 1
        go_on.set()
        time.sleep(1)
        assert read == []
        restore.scalar(text(f"SELECT RELEASE_LOCK('{WORKER_LOCK}')"))
    has_ended(db, job_id)
    assert read == [1]


def test_nothing_is_open_while_a_process_runs(
    db: Session, admin: User, begin: Begin, root_engine: Engine, engine: Engine
) -> None:
    codes: list[int] = []

    def run(running: Running) -> None:
        with running.reading() as session:
            session.scalar(select(Piece.id))
        process = subprocess.Popen(SHORT)
        wait_until(lambda: connections(root_engine, engine) == set())
        codes.append(running.wait(process, 60))
        process = subprocess.Popen([sys.executable, "-c", "raise SystemExit(3)"])
        codes.append(running.wait(process, 60))

    job_id = add(db, admin)
    db.rollback()
    begun = begin(draft=run)
    wait_until(lambda: begun.alive.exists())
    time.sleep(0.7)
    for _ in range(5):
        assert connections(root_engine, engine) == set()
        time.sleep(0.1)
    has_ended(db, job_id)
    assert codes == [0, 3]


def test_a_long_process_keeps_its_job_and_the_health_file(
    db: Session, admin: User, begin: Begin, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(worker, "KEEP_SECONDS", 0.3)

    def run(running: Running) -> None:
        running.wait(subprocess.Popen(LONG), 60)

    job_id = add(db, admin)
    begun = begin(draft=run)
    wait_until(lambda: look(db, job_id)[0] == JobState.RUNNING)
    long_ago = datetime.now(UTC) - timedelta(minutes=1)
    db.execute(update(Job).values(seen_at=long_ago))
    db.commit()
    os.utime(begun.alive, (0, 0))

    def seen() -> bool:
        db.rollback()
        found = db.scalar(select(Job.seen_at).where(Job.id == job_id))
        return found is not None and found > long_ago

    wait_until(seen)
    wait_until(lambda: time.time() - begun.alive.stat().st_mtime < 5)


def test_a_process_that_takes_too_long_is_ended(db: Session, admin: User, begin: Begin) -> None:
    processes: list[subprocess.Popen[bytes]] = []

    def run(running: Running) -> None:
        processes.append(subprocess.Popen(LONG))
        running.wait(processes[0], 0.5)

    job_id = add(db, admin)
    begin(draft=run)
    has_ended(db, job_id)
    assert look(db, job_id) == (JobState.FAILED, "took_too_long")
    assert processes[0].returncode == -signal.SIGKILL


def test_stopping_ends_the_process_and_gives_the_job_back(
    db: Session, admin: User, begin: Begin
) -> None:
    processes: list[subprocess.Popen[bytes]] = []

    def run(running: Running) -> None:
        processes.append(subprocess.Popen(LONG))
        running.wait(processes[0], 60)

    job_id = add(db, admin)
    begun = begin(draft=run)
    wait_until(lambda: len(processes) == 1)
    begun.end(seconds=5)
    assert processes[0].returncode == -signal.SIGKILL
    assert look(db, job_id) == (JobState.WAITING, None)
    assert db.scalar(select(Job.tries)) == 0


def test_a_job_deleted_meanwhile_ends_its_process_and_stores_nothing(
    db: Session, admin: User, begin: Begin, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(worker, "KEEP_SECONDS", 0.3)
    processes: list[subprocess.Popen[bytes]] = []
    raised: list[type[BaseException]] = []

    def run(running: Running) -> None:
        processes.append(subprocess.Popen(LONG))
        try:
            running.wait(processes[0], 60)
        except Stopped as error:
            raised.append(type(error))
            raise

    job_id = add(db, admin)
    begin(draft=run, other=store_title)
    wait_until(lambda: len(processes) == 1)
    db.execute(text("DELETE FROM jobs"))
    db.commit()
    wait_until(lambda: len(raised) == 1)
    assert processes[0].returncode == -signal.SIGKILL
    after = add(db, admin, "other")
    has_ended(db, after)
    assert after != job_id
    assert titles(db) == [f"Made by {after}"]


def test_what_was_made_for_a_job_that_is_gone_is_not_stored(
    db: Session, admin: User, begin: Begin, engine: Engine
) -> None:
    ended: list[bool] = []

    def run(running: Running) -> None:
        with Session(engine) as other:
            other.execute(text("DELETE FROM jobs WHERE id = :id"), {"id": running.job_id})
            other.commit()
        store_title(running)
        ended.append(True)

    add(db, admin)
    begin(draft=run)
    wait_until(lambda: ended == [True])
    assert titles(db) == []


# --- The command ---


@pytest.fixture
def folder(
    settings: Settings, alembic: Alembic, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Path:
    alembic.upgrade("head")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "not-there"))  # it does not need that one
    return tmp_path


@pytest.mark.parametrize("told", [signal.SIGTERM, signal.SIGINT])
def test_the_command_runs_until_it_is_told_to_stop(folder: Path, told: signal.Signals) -> None:
    with suppress(FileNotFoundError):
        worker.ALIVE.unlink()
    process = start("work")
    try:
        wait_until(worker.ALIVE.exists)
        assert finish(start("work", "--health")).returncode == 0
        process.send_signal(told)
        out, err = process.communicate(timeout=10)
    finally:
        process.kill()
        process.communicate()
    assert (process.returncode, out, err) == (0, "", "")
    os.utime(worker.ALIVE, (time.time() - 61,) * 2)
    for _ in range(2):  # too old, then not there at all
        result = finish(start("work", "--health"))
        assert (result.returncode, result.stdout) == (1, "")
        assert len(result.stderr.splitlines()) == 1
        worker.ALIVE.unlink(missing_ok=True)


def test_the_command_checks_the_data_folder_and_no_other(
    folder: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    worked: list[Handlers] = []
    monkeypatch.setattr(cli, "work", lambda _settings, handlers, *_: worked.append(handlers))
    monkeypatch.setattr(signal, "signal", lambda *_: None)
    monkeypatch.setattr(os, "getuid", lambda: 1000)  # root is refused, and the tests may be root
    cli.main(["work", "--check-folders"])
    assert worked == [worker.HANDLERS]
    monkeypatch.setenv("DATA_DIR", str(folder / "not-there"))
    with pytest.raises(SystemExit):
        cli.main(["work", "--check-folders"])
    assert len(worked) == 1
    assert "(DATA_PATH) cannot be written" in capsys.readouterr().err


def test_nothing_is_logged_by_a_worker_with_nothing_to_do(
    db: Session, begin: Begin, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    begin()
    time.sleep(1)
    assert [record for record in caplog.records if record.name == "clcbook"] == []
