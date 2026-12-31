"""The imports in the database. Every change holds the row of the import it changes."""

import re
import unicodedata
from datetime import datetime
from typing import Literal

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from clcbook.errors import ApiError
from clcbook.models import Import, Job, JobState
from clcbook.transfer import saved

State = Literal["sending", "reading", "ready", "failed", "brought_in"]

NAME_LENGTH = 255
UNNAMED = "Word file"


def clean_name(name: str, unnamed: str = UNNAMED) -> str:
    """The name of a file as it is shown, without its folders. No file here is ever named so."""
    last = re.split(r"[/\\]", name)[-1]
    # Marks of direction could show it in another order, and half a character cannot be stored.
    shown = "".join(char for char in last if unicodedata.category(char) not in ("Cc", "Cf", "Cs"))
    return shown.strip()[:NAME_LENGTH].strip() or unnamed


def current(db: Session) -> Import | None:
    """The newest that is not discarded."""
    newest = select(Import).where(Import.discarded_at.is_(None)).order_by(Import.id.desc())
    return db.scalars(newest.limit(1)).one_or_none()


def hold(db: Session, import_id: int) -> Import:
    """Holds its row, and reads it as it is now. It may be discarded."""
    row = select(Import).where(Import.id == import_id).with_for_update()
    found = db.scalars(row.execution_options(populate_existing=True)).one_or_none()
    if found is None:
        raise ApiError(404, "not_found")
    return found


def read(db: Session, found: Import) -> saved.Saved:
    """What was found in it."""
    if found.discarded_at is not None:
        raise ApiError(404, "not_found")
    blob = db.scalar(select(Import.found).where(Import.id == found.id))
    if blob is None:
        raise ApiError(409, "not_ready")
    return saved.load(blob)


def add(db: Session, file_name: str, size: int, user_id: int, now: datetime) -> Import:
    # One at a time from here on, or two could both be the only one. It is the row that a new
    # export holds too (exports/routes.py), for a moment only. What is read after it is new,
    # because the transaction before is ended first.
    db.commit()
    db.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
    before = current(db)
    if before is not None and before.brought_in_at is None:
        raise ApiError(409, "import_exists")
    made = Import(file_name=clean_name(file_name), bytes=size, created_at=now, created_by=user_id)
    db.add(made)
    db.flush()
    return made


def state_of(db: Session, found: Import) -> tuple[State, str | None]:
    """How far it is, and the code of what went wrong."""
    if found.brought_in_at is not None:
        return "brought_in", None
    if found.sha256 is None:
        return "sending", None
    if db.scalar(select(Import.found.is_not(None)).where(Import.id == found.id)):
        return "ready", None
    job = db.get(Job, found.job_id) if found.job_id is not None else None
    if job is None:
        return "failed", "server_error"
    if job.state == JobState.FAILED:
        return "failed", job.error
    return "reading", None
