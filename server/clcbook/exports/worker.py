"""The worker: a process beside the server that does the jobs, one at a time.

A restore may begin at any moment, and only the server is stopped for it. So whenever the worker
touches the database, it opens a connection, takes WORKER_LOCK without waiting, looks whether this
code may use the database, does its work in seconds, and disconnects. A restore holds that lock
throughout. The worker then stands aside, and goes on by itself afterward.
"""

import logging
import subprocess
import threading
import time
import traceback
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager, suppress
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError, SQLAlchemyError
from sqlalchemy.orm import Session

from clcbook.attached import READ_SCANS, READ_TEXT
from clcbook.config import Settings
from clcbook.db import make_engine
from clcbook.exports import jobs, leftovers
from clcbook.exports.typesetting import end_group
from clcbook.locks import WORKER_LOCK
from clcbook.models import Layout
from clcbook.photos import PHOTO_FOLDER, PHOTO_LOOK, PHOTOS
from clcbook.photos import store as photos
from clcbook.startup import schema_problem_on
from clcbook.transfer import WORD_IMPORT
from clcbook.uploads import store as uploads

# Touched for as long as the worker goes round, also while it stands aside. In memory.
ALIVE = Path("/tmp/alive")
# How often it looks for a job, or whether it may touch the database again.
LOOK_SECONDS = 2.0
# How often it says that it still has its job. After jobs.UNSEEN the job is free again.
KEEP_SECONDS = 15.0
# How long MySQL may take for each answer. One that is stuck must not hold up the worker.
ANSWER_SECONDS = 10.0
# How often it gives up the large files that nobody went on with.
CLEAR_UPLOADS_SECONDS = 3600.0
# How often it looks for photos that were put off, and may be tried again.
LOOK_FOR_PHOTOS_SECONDS = 20.0
# How soon it notices that a process has ended, or that it was told to stop.
_POLL_SECONDS = 0.5
# MySQL's numbers for what may go well the next time: it is shutting down, a lock was not had in
# time, or two transactions waited for each other.
_PASSING = frozenset({1053, 1205, 1213})
_log = logging.getLogger("clcbook")


class JobFailed(Exception):
    """Ends the job with this code, which the screen has words for."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class Stopped(Exception):
    """The work on this job ends here, and is no failure."""


class _Lost(Stopped):
    """The job is gone, or is another's by now."""


class _NotNow(Exception):
    """The database may not be touched at the moment, or cannot be."""


class _Database:
    """Lets the worker in only while it may."""

    def __init__(self, settings: Settings, stop: threading.Event, alive: Path) -> None:
        self._engine = make_engine(settings, timeout=ANSWER_SECONDS, pooled=False)
        self._stop = stop
        self._alive = alive
        self._reason: str | None = None  # why it could not be used the last time

    def touch(self) -> None:
        self._alive.touch()

    @contextmanager
    def session(self) -> Iterator[Session]:
        """Raises _NotNow at once if it may not be used. Whatever is not committed is dropped."""
        with self._using(self._open()) as db:
            yield db

    @contextmanager
    def session_when_free(self) -> Iterator[Session]:
        """Waits until it may be used. Raises Stopped if told to stop before that."""
        while True:
            self.touch()
            try:
                connection = self._open()
                break
            except _NotNow:
                if self._stop.wait(LOOK_SECONDS):
                    raise Stopped from None
        with self._using(connection) as db:
            yield db

    @contextmanager
    def _using(self, connection: Connection) -> Iterator[Session]:
        try:
            with Session(connection) as db:
                yield db
        finally:
            self._close(connection)

    def _open(self) -> Connection:
        connection = None
        try:
            connection = self._engine.connect()
            # The lock belongs to the connection, so the session has to work on this same one.
            taken = connection.scalar(text("SELECT GET_LOCK(:name, 0)"), {"name": WORKER_LOCK})
            reason = (
                schema_problem_on(connection)
                if taken == 1
                else "A restore is running, or another worker is using the database."
            )
            # The session must begin its own transaction, or its commit would not end one. And what
            # it reads is then of a moment after the lock was taken.
            connection.rollback()
        except SQLAlchemyError as error:
            reason = f"The database cannot be used: {_named(error)}."
        if reason is None and connection is not None:
            self._reason = None
            return connection
        if connection is not None:
            self._close(connection)
        if reason != self._reason:
            _log.warning("The worker waits. %s", reason)
        self._reason = reason
        raise _NotNow

    def _close(self, connection: Connection) -> None:
        # One that was lost has lost the lock too, and would be opened again only to say so.
        if not connection.invalidated:
            with suppress(SQLAlchemyError):
                connection.rollback()
                # MySQL would free it too, but only once it notices that the connection is gone.
                connection.execute(text("SELECT RELEASE_LOCK(:name)"), {"name": WORKER_LOCK})
        with suppress(SQLAlchemyError):
            connection.close()


class Running:
    """A job that is being done, and what its handler may do meanwhile."""

    def __init__(
        self,
        database: _Database,
        stop: threading.Event,
        job_id: int,
        claim: bytes,
        data_dir: Path,
    ) -> None:
        self.job_id = job_id
        self.data_dir = data_dir  # where finished files go
        self._claim = claim
        self._database = database
        self._stop = stop
        self._keep_at = time.monotonic() + KEEP_SECONDS
        self._finished = False

    @contextmanager
    def reading(self) -> Iterator[Session]:
        """Everything read in it is as it was at one moment. Nothing written in it is kept.

        Waits while the database may not be touched. Raises Stopped if the job is no longer its
        own, as after a restore, when the book may be another one.
        """
        with self._database.session_when_free() as db:
            self._keep(db)
            yield db

    @contextmanager
    def writing(self) -> Iterator[Session]:
        """What is written in it is stored at its end, before the job is done. For work that can go
        on where it was, if it is cut off. Otherwise as reading()."""
        with self.reading() as db:
            yield db
            db.commit()

    def wait(self, process: subprocess.Popen[bytes], seconds: float) -> int:
        """The process's exit code. It is killed if it takes longer than this, if the worker is
        told to stop, or if the job is no longer its own. Nothing that it started is left."""
        started = time.monotonic()
        try:
            while True:
                self._database.touch()
                with suppress(subprocess.TimeoutExpired):
                    return process.wait(timeout=_POLL_SECONDS)
                self.go_on()
                if time.monotonic() - started >= seconds:
                    raise JobFailed("took_too_long")
        finally:
            end_group(process)

    def go_on(self) -> None:
        """For work that no process does: to be called again and again, at least every second or
        so. Keeps the job. Raises Stopped if the worker is told to stop, or if the job is no longer
        its own."""
        self._database.touch()
        if self._stop.is_set():
            raise Stopped
        now = time.monotonic()
        if now >= self._keep_at:
            self._keep_at = now + (KEEP_SECONDS if self._kept() else LOOK_SECONDS)

    def finish(self, store: Callable[[Session], None]) -> None:
        """Marks the job done, together with what store() writes.

        If the job is no longer its own, store() is not called and nothing is raised.
        """
        with self._database.session_when_free() as db:
            if jobs.finish(db, self.job_id, self._claim, datetime.now(UTC)):
                store(db)
                db.commit()
        self._finished = True

    def _keep(self, db: Session) -> None:
        kept = jobs.keep(db, self.job_id, self._claim, datetime.now(UTC))
        db.commit()
        if not kept:
            raise _Lost

    def _kept(self) -> bool:
        """False if the database could not be asked just now."""
        try:
            with self._database.session() as db:
                self._keep(db)
        except _NotNow, SQLAlchemyError:
            return False
        return True

    def _do(self, handler: Callable[[Running], None] | None) -> None:
        """Whatever the handler does, the job is dealt with and the worker goes on."""
        try:
            if handler is None:
                raise LookupError("there is no handler for this kind of job")
            handler(self)
            if not self._finished:  # it had nothing to store
                self.finish(lambda _: None)
        except _Lost:
            pass
        except Stopped:
            self._give_back()
        except JobFailed as error:
            self._fail(error.code)
        except Exception as error:
            if _database_failed(error):
                # That is not the job's fault. It is left as it is: after jobs.UNSEEN it is free
                # again, with one try less.
                _log.warning("Job %d lost the database: %s", self.job_id, _named(error))
                return
            _log.error("Job %d failed: %s at %s", self.job_id, _named(error), _place(error))
            self._fail("server_error")

    def _fail(self, code: str) -> None:
        # If this does not succeed, the job is tried again later.
        with suppress(Stopped, SQLAlchemyError), self._database.session_when_free() as db:
            jobs.fail(db, self.job_id, self._claim, code, datetime.now(UTC))
            db.commit()

    def _give_back(self) -> None:
        # Only one attempt: whoever told it to stop does not wait for long.
        with suppress(_NotNow, SQLAlchemyError), self._database.session() as db:
            jobs.give_back(db, self.job_id, self._claim)
            db.commit()


def _draft(running: Running) -> None:
    # Imported here because that module needs the names of this one.
    from clcbook.exports.draft import make

    make(running)


def _reading(running: Running) -> None:
    from clcbook.exports.draft import make_reading

    make_reading(running)


def _word(running: Running) -> None:
    from clcbook.exports.draft import make_word

    make_word(running)


def _everything(running: Running) -> None:
    from clcbook.exports.everything import make

    make(running)


def _word_import(running: Running) -> None:
    from clcbook.transfer.reading_job import make

    make(running)


def _photos(running: Running) -> None:
    from clcbook.photos.job import make

    make(running)


def _photo_look(running: Running) -> None:
    from clcbook.photos.look import make

    make(running)


def _photo_folder(running: Running) -> None:
    from clcbook.photos.folder import take_in

    take_in(running)


def _source_text(running: Running) -> None:
    from clcbook.attached.reading_job import read_text

    read_text(running)


def _source_scans(running: Running) -> None:
    from clcbook.attached.reading_job import read_scans

    read_scans(running)


Handlers = Mapping[str, Callable[[Running], None]]
# What is done for each kind of job.
HANDLERS: Handlers = {
    Layout.DRAFT.value: _draft,
    Layout.READING.value: _reading,
    Layout.WORD.value: _word,
    Layout.EVERYTHING.value: _everything,
    WORD_IMPORT: _word_import,
    PHOTOS: _photos,
    PHOTO_LOOK: _photo_look,
    PHOTO_FOLDER: _photo_folder,
    READ_TEXT: _source_text,
    READ_SCANS: _source_scans,
}


def _number(error: BaseException) -> int | None:
    """MySQL's number for the error, if it is one of its."""
    cause = error.orig if isinstance(error, DBAPIError) else None
    number = cause.args[0] if cause is not None and cause.args else None
    return number if isinstance(number, int) else None


def _database_failed(error: Exception) -> bool:
    """Whether MySQL went away or was busy. A wrong query is a fault of ours, and not that."""
    return isinstance(error, DBAPIError) and (
        error.connection_invalidated or _number(error) in _PASSING
    )


def _named(error: BaseException) -> str:
    """The error's type, with MySQL's number for it. Its text can quote what is in the book."""
    number = _number(error)
    return type(error).__name__ + ("" if number is None else f" {number}")


def _place(error: BaseException) -> str:
    """Where it was raised and through what, innermost first."""
    frames = reversed(traceback.extract_tb(error.__traceback__))
    return " < ".join(f"{Path(frame.filename).name}:{frame.lineno}" for frame in frames)


def _take(database: _Database, stop: threading.Event, data_dir: Path) -> tuple[Running, str] | None:
    """The next job and its kind. None if there is none, or the database may not be touched."""
    try:
        with database.session() as db:
            job = jobs.take(db, datetime.now(UTC))
            found = None if job is None else (job.id, job.claim, job.kind)
            db.commit()
    except _NotNow:
        return None
    except SQLAlchemyError as error:
        _log.warning("The worker could not look for a job: %s", _named(error))
        return None
    if found is None:
        return None
    job_id, claim, kind = found
    assert claim is not None  # take() has just set it
    return Running(database, stop, job_id, claim, data_dir), kind


def _clear_leftovers(database: _Database, data_dir: Path) -> bool:
    """Whether to look again soon: something is left of a job that may still be done, or the
    database could not be asked."""
    try:
        with database.session() as db:
            return leftovers.clear(db, data_dir)
    except _NotNow, SQLAlchemyError:
        return True
    except OSError as error:
        _log.warning("The worker could not clear the exports: %s", _named(error))
        return False


def _clear_uploads(database: _Database, data_dir: Path) -> bool:
    """Done here and not by the server, because this also happens when nobody sends anything, keeps
    nobody waiting, and stands aside for a restore. Whether it is done."""
    try:
        with database.session() as db:
            uploads.clear(db, data_dir, datetime.now(UTC))
    except _NotNow, SQLAlchemyError:
        return False
    except OSError as error:
        _log.warning("The worker could not clear the uploads: %s", _named(error))
    return True


def _look_for_photos(database: _Database) -> None:
    with suppress(_NotNow, SQLAlchemyError), database.session() as db:
        photos.ask_for_those_put_off(db, datetime.now(UTC))
        db.commit()


def work(settings: Settings, handlers: Handlers, stop: threading.Event, alive: Path) -> None:
    """Does the jobs until told to stop."""
    database = _Database(settings, stop, alive)
    # Whether a job may have left something: one of the worker before this, or the last one here.
    # As long as something of a running job is there, it is looked at again, so that it also goes
    # when that job is given up or deleted.
    may_be_left = True
    clear_uploads_at = look_for_photos_at = time.monotonic()
    while not stop.is_set():
        database.touch()
        # Also while there is other work: that may go on for days.
        if time.monotonic() >= look_for_photos_at:
            _look_for_photos(database)
            look_for_photos_at = time.monotonic() + LOOK_FOR_PHOTOS_SECONDS
            database.touch()
        taken = _take(database, stop, settings.data_dir)
        if taken is None:
            may_be_left = may_be_left and _clear_leftovers(database, settings.data_dir)
            if time.monotonic() >= clear_uploads_at and _clear_uploads(database, settings.data_dir):
                clear_uploads_at = time.monotonic() + CLEAR_UPLOADS_SECONDS
            stop.wait(LOOK_SECONDS)
            continue
        running, kind = taken
        running._do(handlers.get(kind))
        may_be_left = True
