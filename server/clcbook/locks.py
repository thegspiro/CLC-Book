"""The named locks on the database. ops/backup/common.sh has the same names.

MySQL frees a named lock when the connection that holds it ends, however it ends.
"""

import logging
import os
import signal
import threading
from contextlib import suppress

from sqlalchemy import Connection, Engine, text
from sqlalchemy.exc import SQLAlchemyError

# Shared by everything that must not run at the same time. A migration holds it for its whole
# run, `clcbook setup-link` through all of its commits, a backup while it copies the database,
# and a restore throughout. So a downgrade cannot find the tables empty while the first account
# is being made.
DATABASE_LOCK = "clcbook_database"
# Held by the server for as long as it runs, and by a restore, so that never both do.
SERVER_LOCK = "clcbook_server"
# Held by the worker for the seconds in which it touches the database, and by a restore
# throughout. So the worker need not be stopped for one: see clcbook/exports/worker.py.
WORKER_LOCK = "clcbook_worker"

# How often the server looks whether it still has its lock.
_LOOK_SECONDS = 5.0
_RETRY_SECONDS = 1.0
_log = logging.getLogger("clcbook")


class LockBusy(RuntimeError):
    """The lock was not had in time."""


class ServerLock:
    """Holds SERVER_LOCK from take() until the process ends.

    The connection that holds it can be lost, as when MySQL restarts. It is then taken again. If
    a restore has it by then, this process must not touch the database any more, so it stops
    itself as if told to, and waits for the restore when it is started again.
    """

    def __init__(self, engine: Engine) -> None:
        self._engine = engine
        self._connection: Connection | None = None

    def take(self, wait_seconds: int) -> bool:
        """False if something else holds the lock for that long. Raises if MySQL is away."""
        connection = self._engine.connect().execution_options(isolation_level="AUTOCOMMIT")
        taken = False
        try:
            answer = connection.scalar(
                text("SELECT GET_LOCK(:name, :seconds)"),
                {"name": SERVER_LOCK, "seconds": wait_seconds},
            )
            taken = bool(answer == 1)
        finally:
            if taken:
                self._connection = connection
            else:
                self._drop(connection)
        return taken

    def keep(self) -> None:
        """Watches over the lock from a thread of its own, which ends with the process."""
        threading.Thread(target=self._watch, name="server-lock", daemon=True).start()

    def _drop(self, connection: Connection) -> None:
        # Really closed, not handed back to a pool, where it would go on holding the lock.
        with suppress(SQLAlchemyError):
            connection.invalidate()
            connection.close()

    def _held(self) -> bool:
        if self._connection is None:
            return False
        try:
            held = self._connection.scalar(
                text("SELECT IS_USED_LOCK(:name) = CONNECTION_ID()"), {"name": SERVER_LOCK}
            )
        except SQLAlchemyError:
            held = None
        if held == 1:
            return True
        self._drop(self._connection)
        self._connection = None
        return False

    def _watch(self) -> None:
        pause = threading.Event()
        while True:
            if self._held():
                pause.wait(_LOOK_SECONDS)
                continue
            try:
                if not self.take(0):
                    _log.error("A restore is running, so the server stops until it has finished.")
                    os.kill(os.getpid(), signal.SIGTERM)
                    return
            except SQLAlchemyError:
                pause.wait(_RETRY_SECONDS)  # the database is away
