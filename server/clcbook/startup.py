"""What has to be right before the server starts: its folders and its database."""

import os
import shlex
import sys
import tempfile
import time
import traceback
from functools import cache
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, Engine, inspect, text
from sqlalchemy.exc import DBAPIError, SQLAlchemyError

from clcbook.config import Settings
from clcbook.db import make_engine
from clcbook.locks import LockBusy

# Beside the package, both in the source tree and in the image.
MIGRATIONS = Path(__file__).resolve().parents[1] / "migrations"
# How long to wait for the database, and how often to say so.
DATABASE_WAIT_SECONDS = 300
_PAUSE_SECONDS = 2
# How long one try may wait for each answer. A MySQL that is stuck can accept and say nothing.
_TRY_SECONDS = 15
_REPORT_SECONDS = 15
# MySQL's numbers for a wrong name or password, and for a database it does not let this user see.
_REFUSED = frozenset({1044, 1045, 1049})

# No book has so many people. After a restore the next ids are at least this, whatever the clock
# says: see LEAP in ops/backup/restore.sh.
_HIGH_ID = 1_000_000
# The tables that the first backups did not have, and whose ids a page can hold. Those of
# photo_folder_runs and photo_folder_files never leave the server.
_MADE_LATER = (
    *("pieces", "piece_versions", "outline_steps"),
    *("sources", "source_versions"),
    *("jobs", "exports"),
    "imports",
    *("subjects", "subject_versions", "subject_links"),
    "uploads",
    *("source_files", "source_passages"),
    *("shares", "guest_passwords"),
    *("photos", "photo_versions", "photo_files"),
    *("comments", "comment_replies"),
)

OTHER_VERSION = (
    "The database was last changed by another version of the server. Run the version that "
    "matches it, or restore a backup made with this one."
)
# Made by ops/backup/restore.sh before it empties the database, and dropped when it is done.
UNFINISHED_TABLE = "restore_unfinished"
NOT_UP_TO_DATE = (
    "The database is not up to date. Run the migrations first: docker compose run --rm migrate"
)


class StartupError(Exception):
    """Ends the command with this one line."""


def folder_problem(
    path: Path, host_path: str, setting: str, uid: int, gid: int, *, write: bool
) -> str | None:
    """Why the server cannot use this folder, in words for whoever runs it."""
    try:
        if write:
            with tempfile.TemporaryFile(dir=path):
                pass
        else:
            next(path.iterdir(), None)
    except OSError:
        use = "written" if write else "read"
        return (
            f"The folder {host_path} ({setting}) cannot be {use} by user {uid}:{gid}, which the "
            f"server runs as. Make the folder if it is not there, then on the server run: "
            f"sudo chown -R {uid}:{gid} {shlex.quote(host_path)}"
        )
    return None


def _answers(settings: Settings, timeout: float) -> None:
    """Raises unless the database answers. The connection is not kept, as it has a time limit."""
    engine = make_engine(settings, timeout=timeout)
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    finally:
        engine.dispose()


def wait_for_database(
    settings: Settings,
    limit: float = DATABASE_WAIT_SECONDS,
    pause: float = _PAUSE_SECONDS,
    report_every: float = _REPORT_SECONDS,
) -> None:
    """Returns once the database answers. After a reboot it can be minutes behind."""
    started = time.monotonic()
    report_at = started
    left = limit
    while True:
        try:
            _answers(settings, max(min(left, _TRY_SECONDS), 0.05))
            return
        except SQLAlchemyError as error:
            now = time.monotonic()
            cause = getattr(error, "orig", None)
            refused = bool(cause and cause.args and cause.args[0] in _REFUSED)
            hint = " It refuses DB_NAME, DB_USER or DB_PASSWORD." if refused else ""
            if now - started >= limit:
                raise StartupError(
                    f"The database did not answer within {limit:.0f} seconds.{hint} Check the db "
                    "service and the DB_ settings."
                ) from None
            if now >= report_at:
                report_at = now + report_every
                print(
                    f"Waiting for the database, {now - started:.0f} seconds so far.{hint}",
                    file=sys.stderr,
                    flush=True,
                )
            time.sleep(min(pause, started + limit - now))
            left = started + limit - time.monotonic()


def _config() -> Config:
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS).replace("%", "%%"))
    return config


def restore_problem(connection: Connection) -> str | None:
    """Why a database that a restore did not finish filling must not be used."""
    if not inspect(connection).has_table(UNFINISHED_TABLE):
        return None
    saved = connection.scalar(text(f"SELECT saved FROM {UNFINISHED_TABLE} LIMIT 1"))
    back = f" To go back to how it was before: docker compose run --rm restore {saved}"
    return (
        "A restore was not finished, so the database holds only part of the book. Restore the "
        f"backup again, as docs/restore.md says.{back if saved else ''}"
    )


@cache
def _revisions() -> tuple[frozenset[str], frozenset[str]]:
    """The newest migrations and all of them. Read once, as the worker asks every 2 seconds."""
    scripts = ScriptDirectory.from_config(_config())
    known = frozenset(script.revision for script in scripts.walk_revisions())
    return frozenset(scripts.get_heads()), known


def schema_problem(engine: Engine) -> str | None:
    """Why this code must not use the database as it stands."""
    with engine.connect() as connection:
        return schema_problem_on(connection)


def schema_problem_on(connection: Connection) -> str | None:
    """The same, on a connection that is already open, as one that holds a lock."""
    unfinished = restore_problem(connection)
    if unfinished is not None:
        return unfinished
    heads, known = _revisions()
    current = set(MigrationContext.configure(connection).get_current_heads())
    if current == heads:
        return None
    return NOT_UP_TO_DATE if current <= known else OTHER_VERSION


def _ids_after_restore(engine: Engine) -> None:
    """After a restore of an older backup, the tables made since do not count from 1.

    The book may have been worked in since that backup. A page that is still open there must not
    find another piece, source or record under the id of its own. ops/backup/restore.sh sees to
    that for the tables that the backup has: it gives each a high next id. So a high one of the
    users, and a table that has never given one out, are how such a book is known. It is not asked
    which migrations this run applied: the one that made the tables may have been cut off here.
    """
    with engine.connect() as connection:
        connection.execute(text("SET SESSION information_schema_stats_expiry = 0"))
        rows = connection.execute(
            text(
                "SELECT table_name, COALESCE(auto_increment, 1) FROM information_schema.tables "
                "WHERE table_schema = DATABASE()"
            )
        )
        next_ids: dict[str, int] = {name: next_id for name, next_id in rows.all()}
        if next_ids["users"] < _HIGH_ID:
            return
        seconds = connection.scalar(text("SELECT CAST(UNIX_TIMESTAMP() AS SIGNED) - 1735689600"))
        # The clock may be wrong now. The users' next id is above every id of before the restore,
        # which ops/backup/restore.sh made sure of while the tables were still there.
        fresh = max(seconds, next_ids["users"])
        for table in _MADE_LATER:
            if next_ids[table] == 1:
                connection.execute(text(f"ALTER TABLE {table} AUTO_INCREMENT = {fresh}"))


def upgrade(engine: Engine) -> None:
    """Brings the database up to date, saying what was done."""
    applied: list[Any] = []
    try:
        problem = schema_problem(engine)
        if problem not in (None, NOT_UP_TO_DATE):
            raise StartupError(problem)
        config = _config()
        config.attributes["applied"] = applied
        command.upgrade(config, "head")
        _ids_after_restore(engine)
    except StartupError:
        raise
    except Exception as error:
        if os.environ.get("CLCBOOK_DEBUG") == "1":
            traceback.print_exc()
        raise StartupError(_migration_failure(error)) from None
    if not applied:
        print("The database is up to date.")


def _migration_failure(error: Exception) -> str:
    """One line with the error's type and number. Its text is left out, as it can quote values."""
    number = None
    if isinstance(error, OSError):
        number = error.errno
    elif isinstance(error, DBAPIError) and error.orig is not None and error.orig.args:
        number = error.orig.args[0]
    named = type(error).__name__ + (f" {number}" if isinstance(number, int) else "")
    if isinstance(error, LockBusy):
        advice = (
            "Another migration, a setup-link command, a backup or a restore is still running. "
            "Wait for it to finish"
        )
    else:
        advice = (
            "Check the free space on the database's drive and read the db service's log "
            "(docker compose logs db)"
        )
    return (
        f"The migration failed: {named}. {advice}, then start again. For the full error: "
        "docker compose run --rm -e CLCBOOK_DEBUG=1 migrate"
    )
