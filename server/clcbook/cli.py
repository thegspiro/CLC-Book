"""The `clcbook` command, run on the server by whoever operates it."""

import argparse
import os
import signal
import sys
import threading
import time
from collections.abc import Sequence
from contextlib import suppress
from datetime import UTC, datetime
from types import FrameType
from urllib.request import ProxyHandler, build_opener

import uvicorn
from pydantic import ValidationError
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import OperationalError, ProgrammingError, SQLAlchemyError
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.auth.passkeys import clean_label
from clcbook.auth.tokens import create_setup_link
from clcbook.auth.transactions import log
from clcbook.config import Settings
from clcbook.db import make_engine
from clcbook.exports.worker import ALIVE, HANDLERS, work
from clcbook.locks import DATABASE_LOCK, ServerLock
from clcbook.models import Role, User
from clcbook.photos.folder import make_folder
from clcbook.startup import (
    StartupError,
    folder_problem,
    schema_problem,
    upgrade,
    wait_for_database,
)

LOCK_WAIT_SECONDS = 30
MAX_NAME = 120  # the column's
_NO_SUCH_TABLE = 1146
# How long to wait for a server that is just stopping, or was cut off, to be gone.
SERVER_WAIT_SECONDS = 10
# How long requests under way may take to finish when the server is told to stop.
STOP_SECONDS = 20
# How old the file that the worker touches may be before it counts as stuck.
ALIVE_SECONDS = 60


class CommandError(Exception):
    """Ends the command with this one line."""


def _name(value: str) -> str:
    try:
        return clean_label(value, MAX_NAME)
    except ValueError:
        raise CommandError(
            f"The name needs 1 to {MAX_NAME} characters and no control characters."
        ) from None


def _setup_link(db: Session, name: str, settings: Settings) -> None:
    now = datetime.now(UTC)
    admin = db.scalar(
        select(User)
        .where(User.role == Role.ADMIN)
        .order_by(User.disabled_at.is_not(None), User.id)  # one that can sign in, if any
        .limit(1)
    )
    if admin is None:
        admin = User(
            handle=os.urandom(64), display_name=_name(name), role=Role.ADMIN, created_at=now
        )
        db.add(admin)
        db.flush()
        log(db, "admin_created", admin.id, None)
        db.commit()
    elif admin.disabled_at is not None:
        raise CommandError("The admin account is disabled, so a setup link would not work.")
    else:
        print("An admin already exists; --name is ignored.", file=sys.stderr)
    token = create_setup_link(db, admin, now)
    print(f"{settings.public_origin}/setup#{token}")
    print("This link works once, and for one hour.")


def _locked(engine: Engine, name: str, settings: Settings) -> None:
    """Creates the link holding the lock, so that no migration runs while it does.

    The lock is on its own connection, so it is held through every commit made meanwhile.
    """
    with engine.connect() as lock:
        taken = lock.scalar(
            text("SELECT GET_LOCK(:name, :seconds)"),
            {"name": DATABASE_LOCK, "seconds": LOCK_WAIT_SECONDS},
        )
        if taken != 1:
            raise CommandError(
                "Another setup-link command, a migration, a backup or a restore is still running. "
                "Try again in a minute."
            )
        try:
            with Session(engine) as db:
                _setup_link(db, name, settings)
        finally:
            # A failure here must not undo the report of what was done, or hide an error.
            # The lock goes with its connection, which ends with this command.
            with suppress(SQLAlchemyError):
                lock.execute(text("SELECT RELEASE_LOCK(:name)"), {"name": DATABASE_LOCK})


def _settings() -> Settings:
    try:
        return Settings()
    except ValidationError as error:
        # Names only: a value may be a password.
        names = sorted({str(part).upper() for e in error.errors() for part in e["loc"]})
        raise CommandError(f"Settings are missing or wrong: {', '.join(names)}") from None


def _check_folders(settings: Settings, *, write_backups: bool | None) -> None:
    """`write_backups` is None for what does not use the backup folder at all."""
    uid, gid = os.getuid(), os.getgid()
    if uid == 0:
        raise CommandError("The server does not run as root. Set APP_UID and APP_GID.")
    folders = [(settings.data_dir, "DATA_PATH", True)]
    if write_backups is not None:
        folders.append((settings.backup_dir, "BACKUP_PATH", write_backups))
    for path, setting, write in folders:
        # Compose passes the folder's name on the host, which is the one to repair.
        host_path = os.environ.get(setting) or str(path)
        problem = folder_problem(path, host_path, setting, uid, gid, write=write)
        if problem is not None:
            raise CommandError(problem)


def _migrate(check_folders: bool) -> None:
    settings = _settings()
    # Checked here because this runs first, and may write where the server itself only reads.
    if check_folders:
        _check_folders(settings, write_backups=True)
    wait_for_database(settings)
    engine = make_engine(settings)
    try:
        upgrade(engine)
    finally:
        engine.dispose()


def _serve(host: str, port: int, check_folders: bool) -> None:
    settings = _settings()
    if check_folders:
        _check_folders(settings, write_backups=False)
        make_folder(settings.data_dir)
    wait_for_database(settings)
    engine = make_engine(settings)
    lock = ServerLock(engine)
    # Before the database is looked at, so that no restore can change it after that.
    if not lock.take(SERVER_WAIT_SECONDS):
        raise CommandError(
            "A restore is running, or another copy of the server. This one starts when that has "
            "ended."
        )
    problem = schema_problem(engine)
    if problem is not None:
        raise CommandError(problem)
    lock.keep()
    uvicorn.run(
        create_app(settings),
        host=host,
        port=port,
        # One process. nginx is the only caller, and nothing it forwards is trusted.
        proxy_headers=False,
        server_header=False,
        access_log=False,  # nginx logs requests
        timeout_graceful_shutdown=STOP_SECONDS,
    )


def _health(port: int) -> None:
    """For Compose: the server answers, and its database is there and as expected."""
    settings = _settings()
    direct = build_opener(ProxyHandler({}))  # a proxy from the environment has no business here
    try:
        with direct.open(f"http://127.0.0.1:{port}/api/health", timeout=5):
            pass
    except OSError:
        raise CommandError("The server does not answer.") from None
    engine = make_engine(settings)
    try:
        problem = schema_problem(engine)
    except SQLAlchemyError:
        raise CommandError("The database does not answer.") from None
    finally:
        engine.dispose()
    if problem is not None:
        raise CommandError(problem)


def _work(check_folders: bool) -> None:
    settings = _settings()
    if check_folders:
        _check_folders(settings, write_backups=None)
        make_folder(settings.data_dir)
    wait_for_database(settings)
    stop = threading.Event()

    def told_to_stop(_signal: int, _frame: FrameType | None) -> None:
        # From another thread: this one may be just inside stop.wait(), with the lock that
        # stop.set() needs, and would then wait for itself for ever.
        threading.Thread(target=stop.set).start()

    signal.signal(signal.SIGTERM, told_to_stop)
    signal.signal(signal.SIGINT, told_to_stop)
    work(settings, HANDLERS, stop, ALIVE)


def _work_health() -> None:
    """For Compose: the worker goes round. Why it does no work, if so, is in its log."""
    try:
        age = time.time() - ALIVE.stat().st_mtime
    except OSError:
        raise CommandError("The worker is not running.") from None
    if age > ALIVE_SECONDS:
        raise CommandError("The worker is stuck, or has stopped.")


def _run(name: str) -> None:
    settings = _settings()
    engine = make_engine(settings)
    try:
        _locked(engine, name, settings)
    except ProgrammingError as error:
        if error.orig is not None and error.orig.args[0] == _NO_SUCH_TABLE:
            raise CommandError(
                "The database is not set up yet. Run the migrations first."
            ) from None
        raise CommandError("The database refused the command.") from None
    except OperationalError:
        raise CommandError(
            "Cannot use the database. Check that it is running and the DB_ settings."
        ) from None
    except SQLAlchemyError:
        raise CommandError("The database refused the command.") from None
    finally:
        engine.dispose()


def main(argv: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="clcbook")
    commands = parser.add_subparsers(dest="command", required=True)
    setup = commands.add_parser("setup-link", help="print a link for adding a passkey")
    setup.add_argument("--name", required=True, help="the admin's name, used on first run only")
    migrate = commands.add_parser("migrate", help="bring the database up to date")
    serve = commands.add_parser("serve", help="run the web server")
    for command in (migrate, serve):
        command.add_argument(
            "--check-folders",
            action="store_true",
            help="first check that the data and backup folders can be used",
        )
    serve.add_argument("--host", required=True)
    serve.add_argument("--port", required=True, type=int)
    health = commands.add_parser("health", help="check a running server and its database")
    health.add_argument("--port", required=True, type=int)
    worker = commands.add_parser("work", help="make the PDFs that are asked for")
    worker.add_argument(
        "--check-folders",
        action="store_true",
        help="first check that the data folder can be used",
    )
    worker.add_argument("--health", action="store_true", help="check a running worker instead")
    arguments = parser.parse_args(argv)
    try:
        if arguments.command == "setup-link":
            _run(arguments.name)
        elif arguments.command == "migrate":
            _migrate(arguments.check_folders)
        elif arguments.command == "serve":
            _serve(arguments.host, arguments.port, arguments.check_folders)
        elif arguments.command == "work":
            if arguments.health:
                _work_health()
            else:
                _work(arguments.check_folders)
        else:
            _health(arguments.port)
    except (CommandError, StartupError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
