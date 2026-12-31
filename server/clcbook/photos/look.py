"""Looking at a file before a photo gets it.

Whoever has a better scan sees it beside the one that is there, with its size, before anything
changes. So the worker reads the file first and makes its copies, as it does for a photo. One that
cannot be shown takes no photo's place. The copies are named by what is in the file, so those of a
photo that gets it are there at once.
"""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import exists, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from clcbook.exports import jobs
from clcbook.exports.worker import Running
from clcbook.models import Job, JobState, Photo, PhotoFile, PhotoLook, PhotoState
from clcbook.photos import PHOTO_LOOK, files, job

# After that it is looked at again, and what nobody used is cleared away.
_LASTS = timedelta(days=1)
# So soon it is not tried again after it could not be shown: whoever waits asks every second or so.
_PAUSE = timedelta(seconds=20)
_SIZES: tuple[files.Size, ...] = ("small", "large")


def of(db: Session, sha256: bytes) -> PhotoLook | None:
    """As it is now, and not as it was when the transaction began."""
    row = select(PhotoLook).where(PhotoLook.sha256 == sha256)
    fresh = row.with_for_update(read=True).execution_options(populate_existing=True)
    return db.scalars(fresh).one_or_none()


def ask(
    db: Session, data_dir: Path, sha256: bytes, extension: str, user_id: int, now: datetime
) -> PhotoLook:
    """What is known of this file. Asked for the first time, it is to be looked at by the worker,
    and then the same question has the answer."""
    new = insert(PhotoLook).values(
        sha256=sha256, extension=extension, asked_at=now, state=PhotoState.WAITS
    )
    # Two may ask at once. The second waits here, and finds the row of the first.
    db.execute(new.on_duplicate_key_update(sha256=PhotoLook.sha256))
    row = select(PhotoLook).where(PhotoLook.sha256 == sha256).with_for_update()
    look = db.scalars(row.execution_options(populate_existing=True)).one()
    is_lost = look.state == PhotoState.READY and not _has_copies(data_dir, look)
    is_over = look.state == PhotoState.FAULTY and look.asked_at < now - _PAUSE
    if is_lost or is_over:
        look.state, look.problem, look.asked_at = PhotoState.WAITS, None, now
    if look.state == PhotoState.WAITS:
        its = (Job.kind == PHOTO_LOOK, Job.state.in_((JobState.WAITING, JobState.RUNNING)))
        if look.asked_at == now or db.scalar(select(Job.id).where(*its).limit(1)) is None:
            jobs.add_unless_waiting(db, PHOTO_LOOK, user_id, now)
    db.flush()
    return look


def _has_copies(data_dir: Path, look: PhotoLook) -> bool:
    return all(files.copy(data_dir, look, size).is_file() for size in _SIZES)


# --- the worker's part


def make(running: Running) -> None:
    for _ in range(job.MOST_AT_ONCE):
        with running.reading() as db:
            waiting = select(PhotoLook).where(PhotoLook.state == PhotoState.WAITS)
            look = db.scalars(waiting.order_by(PhotoLook.asked_at).limit(1)).one_or_none()
            file = None if look is None else job.file_of(running.data_dir, look)
        if file is None:
            break
        # Somebody waits, and has to hear of it at once.
        said: dict[str, Any] = {"problem": "no_room"}
        if job.has_room(running.data_dir):
            said = job.said_of(running, file)
        with running.writing() as db:
            _store(db, file.id, said)
    with running.writing() as db:
        _clear(db, running.data_dir, datetime.now(UTC))

    def go_on(db: Session) -> None:
        jobs.forget_ended(db, PHOTO_LOOK)
        waits = select(PhotoLook.id).where(PhotoLook.state == PhotoState.WAITS)
        if db.scalar(waits.limit(1)) is not None:
            jobs.add_unless_waiting(db, PHOTO_LOOK, None, datetime.now(UTC))

    running.finish(go_on)


def _store(db: Session, look_id: int, said: dict[str, Any]) -> None:
    look = db.get(PhotoLook, look_id, with_for_update=True)
    if look is None:
        return
    look.problem = said.get("problem")
    look.state = PhotoState.READY if look.problem is None else PhotoState.FAULTY
    look.width, look.height = said.get("width"), said.get("height")
    if look.problem is None:
        look.said = {name: said[name] for name in ("caption", "credit", "taken")}


def _clear(db: Session, data_dir: Path, now: datetime) -> None:
    """Forgets those of yesterday, with the copies of files that no photo has."""
    old = select(PhotoLook).where(PhotoLook.asked_at < now - _LASTS).with_for_update()
    for look in db.scalars(old).all():
        has_it, had_it = (exists().where(one.sha256 == look.sha256) for one in (Photo, PhotoFile))
        if not db.scalar(select(has_it | had_it)):
            for size in _SIZES:
                files.copy(data_dir, look, size).unlink(missing_ok=True)
        db.delete(look)
