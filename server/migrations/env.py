"""Runs migrations against the database named by the server's own settings."""

from typing import Any

from alembic import context
from sqlalchemy import text

from clcbook.config import Settings
from clcbook.db import make_engine
from clcbook.locks import DATABASE_LOCK, LockBusy
from clcbook.models import Base
from clcbook.startup import StartupError, restore_problem

# The lock is held for the whole run, so that a second run waits and then finds nothing left
# to do, and no account is made while a downgrade checks that there is none to lose.
LOCK_WAIT_SECONDS = 300


def report(*, step: Any, **_: Any) -> None:
    """Alembic itself says nothing, so say which migration ran."""
    applied = context.config.attributes.get("applied")
    if applied is not None:  # only `clcbook migrate` asks
        applied.append(step.up_revision_id)
        summary = (step.up_revision.doc or "").partition(":")[0]
        print(f"Ran migration {step.up_revision_id}: {summary}", flush=True)


def run() -> None:
    engine = make_engine(Settings())
    try:
        with engine.connect() as connection:
            locked = connection.scalar(
                text("SELECT GET_LOCK(:name, :seconds)"),
                {"name": DATABASE_LOCK, "seconds": LOCK_WAIT_SECONDS},
            )
            if locked != 1:
                raise LockBusy("another migration, or something else, is still running")
            # A restore may have held the lock until now, and been cut off.
            unfinished = restore_problem(connection)
            if unfinished is not None:
                raise StartupError(unfinished)
            connection.commit()  # the lock belongs to the connection, not the transaction
            context.configure(
                connection=connection,
                target_metadata=Base.metadata,
                on_version_apply=report,
            )
            with context.begin_transaction():
                context.run_migrations()
    finally:
        engine.dispose()  # closing the connection releases the lock


run()
