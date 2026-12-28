"""The `clcbook` command, run on the server by whoever operates it."""

import argparse
import os
import sys
from collections.abc import Sequence
from contextlib import suppress
from datetime import UTC, datetime

from pydantic import ValidationError
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import OperationalError, ProgrammingError, SQLAlchemyError
from sqlalchemy.orm import Session

from clcbook.auth.passkeys import clean_label
from clcbook.auth.tokens import create_setup_link
from clcbook.auth.transactions import log
from clcbook.config import Settings
from clcbook.db import make_engine
from clcbook.models import Role, User

# Held while looking for the admin and creating one, so that two runs cannot both create.
LOCK_NAME = "clcbook_setup_link"
LOCK_WAIT_SECONDS = 30
MAX_NAME = 120  # the column's
_NO_SUCH_TABLE = 1146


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
    with engine.connect() as lock:
        taken = lock.scalar(
            text("SELECT GET_LOCK(:name, :seconds)"),
            {"name": LOCK_NAME, "seconds": LOCK_WAIT_SECONDS},
        )
        if taken != 1:
            raise CommandError("Another setup-link command is still running. Try again.")
        try:
            with Session(engine) as db:
                _setup_link(db, name, settings)
        finally:
            # A failure here must not undo the report of what was done, or hide an error.
            # The lock goes with its connection, which ends with this command.
            with suppress(SQLAlchemyError):
                lock.execute(text("SELECT RELEASE_LOCK(:name)"), {"name": LOCK_NAME})


def _run(name: str) -> None:
    try:
        settings = Settings()
    except ValidationError as error:
        # Names only: a value may be a password.
        names = sorted({str(part).upper() for e in error.errors() for part in e["loc"]})
        raise CommandError(f"Settings are missing or wrong: {', '.join(names)}") from None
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
    arguments = parser.parse_args(argv)
    try:
        _run(arguments.name)
    except CommandError as error:
        print(error, file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
