from datetime import datetime, timedelta

import pytest
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from clcbook.exports import jobs
from clcbook.models import Job, JobState, User
from tests.integration.conftest import NOW

SECOND = timedelta(seconds=1)
TWO_MINUTES = timedelta(minutes=2)


def add(db: Session, user: User, count: int = 1) -> list[int]:
    added = [jobs.add(db, "draft", user.id, NOW).id for _ in range(count)]
    db.commit()
    return added


def take(db: Session, now: datetime = NOW) -> tuple[int, bytes]:
    job = jobs.take(db, now)
    assert job is not None and job.claim is not None
    taken = job.id, job.claim
    db.commit()
    return taken


def stored(db: Session, job_id: int) -> Job:
    db.rollback()
    return db.scalars(
        select(Job).where(Job.id == job_id).execution_options(populate_existing=True)
    ).one()


def test_a_job_that_was_added_waits(db: Session, admin: User) -> None:
    [job_id] = add(db, admin)
    job = stored(db, job_id)
    assert (job.kind, job.state, job.created_at, job.created_by) == (
        "draft",
        JobState.WAITING,
        NOW,
        admin.id,
    )
    assert (job.claim, job.seen_at, job.tries, job.finished_at, job.error) == (
        None,
        None,
        0,
        None,
        None,
    )


def test_the_oldest_is_taken_first(db: Session, admin: User) -> None:
    first, second = add(db, admin, 2)
    assert take(db)[0] == first
    job = stored(db, first)
    assert (job.state, job.seen_at, job.tries) == (JobState.RUNNING, NOW, 1)
    assert job.claim is not None and len(job.claim) == 16
    assert take(db)[0] == second
    assert jobs.take(db, NOW) is None


def test_two_takers_at_the_same_moment_get_different_jobs(
    db: Session, admin: User, engine: Engine
) -> None:
    first, second = add(db, admin, 2)
    with Session(engine) as one, Session(engine) as other:
        mine, theirs = jobs.take(one, NOW), jobs.take(other, NOW)  # neither has committed
        assert mine is not None and theirs is not None
        assert (mine.id, theirs.id) == (first, second)
        assert mine.claim != theirs.claim
        with Session(engine) as third:
            assert jobs.take(third, NOW) is None
        # Nor is adding one held up.
        with Session(engine) as writer:
            writer.connection().exec_driver_sql("SET innodb_lock_wait_timeout = 1")
            jobs.add(writer, "draft", admin.id, NOW)
            writer.commit()
        one.commit()
        other.commit()
    assert stored(db, first).state == stored(db, second).state == JobState.RUNNING


def test_one_that_changed_since_the_transaction_began_is_not_taken(
    db: Session, admin: User, engine: Engine
) -> None:
    [job_id] = add(db, admin)
    assert db.get_one(Job, job_id).state == JobState.WAITING  # what this transaction sees
    with Session(engine) as other:
        take(other)
    assert jobs.take(db, NOW) is None


def test_one_not_seen_for_two_minutes_is_taken_again(db: Session, admin: User) -> None:
    [job_id] = add(db, admin)
    _, old = take(db)
    assert jobs.take(db, NOW + TWO_MINUTES - SECOND) is None
    later = NOW + TWO_MINUTES + SECOND
    again, new = take(db, later)
    assert again == job_id and new != old
    before = stored(db, job_id)
    assert (before.tries, before.seen_at) == (2, later)

    # Whoever had it first changes nothing now.
    assert not jobs.keep(db, job_id, old, later + SECOND)
    assert not jobs.finish(db, job_id, old, later + SECOND)
    assert not jobs.fail(db, job_id, old, "too_late", later + SECOND)
    assert not jobs.give_back(db, job_id, old)
    db.commit()
    after = stored(db, job_id)
    assert (after.state, after.claim, after.seen_at, after.tries, after.error) == (
        JobState.RUNNING,
        new,
        later,
        2,
        None,
    )
    assert jobs.finish(db, job_id, new, later + SECOND)


def test_one_that_is_kept_is_not_taken(db: Session, admin: User) -> None:
    [job_id] = add(db, admin)
    _, claim = take(db)
    assert jobs.keep(db, job_id, claim, NOW + TWO_MINUTES)
    assert jobs.keep(db, job_id, claim, NOW + TWO_MINUTES)  # also when that changes nothing
    db.commit()
    assert jobs.take(db, NOW + TWO_MINUTES + TWO_MINUTES - SECOND) is None


def test_the_fourth_try_fails_and_the_next_job_is_taken(db: Session, admin: User) -> None:
    first, second = add(db, admin, 2)
    now = NOW
    for _ in range(3):
        assert take(db, now)[0] == first
        now += TWO_MINUTES + SECOND
    assert take(db, now)[0] == second
    job = stored(db, first)
    assert (job.state, job.error, job.finished_at, job.tries, job.claim) == (
        JobState.FAILED,
        "gave_up",
        now,
        3,
        None,
    )


def test_giving_back_uses_no_try(db: Session, admin: User) -> None:
    [job_id] = add(db, admin)
    for _ in range(5):
        _, claim = take(db)
        assert jobs.give_back(db, job_id, claim)
        assert not jobs.give_back(db, job_id, claim)
        db.commit()
    job = stored(db, job_id)
    assert (job.state, job.claim, job.seen_at, job.tries) == (JobState.WAITING, None, None, 0)


@pytest.mark.parametrize("error", [None, "no_room"])
def test_one_that_has_ended_stays_so(db: Session, admin: User, error: str | None) -> None:
    [job_id] = add(db, admin)
    _, claim = take(db)
    if error is None:
        assert jobs.finish(db, job_id, claim, NOW + SECOND)
    else:
        assert jobs.fail(db, job_id, claim, error, NOW + SECOND)
    db.commit()
    assert not jobs.keep(db, job_id, claim, NOW)
    assert not jobs.finish(db, job_id, claim, NOW)
    assert not jobs.fail(db, job_id, claim, "other", NOW)
    assert not jobs.give_back(db, job_id, claim)
    assert jobs.take(db, NOW + TWO_MINUTES * 2) is None
    job = stored(db, job_id)
    assert (job.state, job.error, job.finished_at) == (
        JobState.DONE if error is None else JobState.FAILED,
        error,
        NOW + SECOND,
    )


def test_one_that_was_deleted_answers_no(db: Session, admin: User) -> None:
    [job_id] = add(db, admin)
    _, claim = take(db)
    db.delete(db.get_one(Job, job_id))
    db.commit()
    assert not jobs.keep(db, job_id, claim, NOW)
    assert not jobs.finish(db, job_id, claim, NOW)
    assert not jobs.fail(db, job_id, claim, "no_room", NOW)
    assert not jobs.give_back(db, job_id, claim)
