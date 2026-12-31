"""Work for the worker, one row each. Every function works in the caller's transaction.

Whoever takes a job gets a claim, and everything written about the job names it. So one that was
away too long, and whose job another has taken since, changes nothing. They then answer False,
as they do for a job that was deleted.
"""

import os
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import CursorResult, and_, delete, or_, select, update
from sqlalchemy.orm import Session

from clcbook.models import Job, JobState, Layout
from clcbook.photos import PHOTO_LOOK
from clcbook.transfer import WORD_IMPORT

# A job can bring the worker down each time it is tried, and must not do so for ever.
MAX_TRIES = 3
# A running job that was not seen for this long is free again: its worker is gone.
UNSEEN = timedelta(minutes=2)
_FIRST = (*(layout.value for layout in Layout), WORD_IMPORT, PHOTO_LOOK)


def add(db: Session, kind: str, user_id: int | None, now: datetime) -> Job:
    job = Job(kind=kind, state=JobState.WAITING, created_at=now, created_by=user_id, tries=0)
    db.add(job)
    db.flush()
    return job


def add_unless_waiting(db: Session, kind: str, user_id: int | None, now: datetime) -> None:
    """For work that is found in the database and not in the job: one that waits does all of it.

    That job is held until the caller commits, so nobody begins it before what the caller wrote
    can be seen. One that is running does not count, as it may have looked already. Callers at the
    same moment do not see each other's, so more than one may wait: such work has to bear that."""
    waiting = (Job.kind == kind, Job.state == JobState.WAITING)
    # Found without a lock and then locked, for the reason given in take().
    for job_id in db.scalars(select(Job.id).where(*waiting).order_by(Job.id)).all():
        if db.scalar(select(Job.id).where(Job.id == job_id, *waiting).with_for_update()):
            return
    add(db, kind, user_id, now)


def exports_wait(db: Session) -> bool:
    """Whether somebody waits for a file, or for what is in one that they sent or chose. Work
    that takes hours lets these go first. All other kinds take turns, or none would ever end."""
    waiting = select(Job.id).where(Job.kind.in_(_FIRST), Job.state == JobState.WAITING)
    return db.scalar(waiting.limit(1)) is not None


def forget_ended(db: Session, kind: str) -> None:
    """Deletes those that are over, where nothing refers to them."""
    ended = (Job.kind == kind, Job.state.in_((JobState.DONE, JobState.FAILED)))
    ids = db.scalars(select(Job.id).where(*ended)).all()
    db.execute(delete(Job).where(Job.id.in_(ids)))


def take(db: Session, now: datetime) -> Job | None:
    """The oldest job that is free, now the caller's, or None. One that was tried too often is
    ended here."""
    free = or_(
        Job.state == JobState.WAITING,
        and_(Job.state == JobState.RUNNING, Job.seen_at < now - UNSEEN),
    )
    # Found without a lock, then locked one by one. A search that locks would lock every row and
    # gap it passes: another taker would find nothing, and two could each wait for the other.
    for job_id in db.scalars(select(Job.id).where(free).order_by(Job.id)).all():
        # This reads the row as it is now, and not as it was when the transaction began.
        job = db.scalar(
            select(Job)
            .where(Job.id == job_id, free)
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        )
        if job is None:
            continue
        if job.tries >= MAX_TRIES:
            job.state, job.claim = JobState.FAILED, None
            job.error, job.finished_at = "gave_up", now
            continue
        job.state, job.claim = JobState.RUNNING, os.urandom(16)
        job.seen_at, job.tries = now, job.tries + 1
        db.flush()
        return job
    db.flush()
    return None


def _change(db: Session, job_id: int, claim: bytes, /, **values: Any) -> bool:
    """Changes the job if it still is the caller's."""
    result = db.execute(
        update(Job)
        .where(Job.id == job_id, Job.claim == claim, Job.state == JobState.RUNNING)
        .values(**values)
    )
    assert isinstance(result, CursorResult)
    return result.rowcount == 1  # those that were found, also if nothing in them is new


def keep(db: Session, job_id: int, claim: bytes, now: datetime) -> bool:
    """Says that the job is still being done."""
    return _change(db, job_id, claim, seen_at=now)


def running(db: Session) -> set[int]:
    """The jobs that somebody has, also one that was not seen for long and is not free yet."""
    return set(db.scalars(select(Job.id).where(Job.state == JobState.RUNNING)))


def is_at_work(job: Job, now: datetime) -> bool:
    """Whether the worker that has it is alive, as far as anyone knows."""
    return job.state == JobState.RUNNING and job.seen_at is not None and job.seen_at >= now - UNSEEN


def finish(db: Session, job_id: int, claim: bytes, now: datetime) -> bool:
    return _change(db, job_id, claim, state=JobState.DONE, claim=None, finished_at=now)


def fail(db: Session, job_id: int, claim: bytes, code: str, now: datetime) -> bool:
    return _change(
        db, job_id, claim, state=JobState.FAILED, claim=None, error=code, finished_at=now
    )


def give_back(db: Session, job_id: int, claim: bytes) -> bool:
    """Lets another take the job, as if it had not been tried."""
    return _change(
        db, job_id, claim, state=JobState.WAITING, claim=None, seen_at=None, tries=Job.tries - 1
    )
