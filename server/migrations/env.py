"""Runs migrations against the database named by the server's own settings."""

from alembic import context
from sqlalchemy import text

from clcbook.config import Settings
from clcbook.db import make_engine
from clcbook.models import Base

# Held for the whole run, so that a second run waits and then finds nothing left to do.
LOCK_NAME = "clcbook_migrate"
LOCK_WAIT_SECONDS = 300


def run() -> None:
    engine = make_engine(Settings())
    try:
        with engine.connect() as connection:
            locked = connection.scalar(
                text("SELECT GET_LOCK(:name, :seconds)"),
                {"name": LOCK_NAME, "seconds": LOCK_WAIT_SECONDS},
            )
            if locked != 1:
                raise RuntimeError("another migration is still running")
            connection.commit()  # the lock belongs to the connection, not the transaction
            context.configure(connection=connection, target_metadata=Base.metadata)
            with context.begin_transaction():
                context.run_migrations()
    finally:
        engine.dispose()  # closing the connection releases the lock


run()
