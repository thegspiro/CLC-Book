"""How this package writes: locks, refusals, their log entries, conditional writes, and sweeps.

Lock order: the user's row first (lock_user), then anything else that belongs to them. Every
change to a user's own passkeys, sessions, recovery code or setup links holds that lock, so such
changes happen one at a time and cannot deadlock each other. One write is outside this order:
when a browser goes from one user to another, replace_session deletes the first user's session
while holding only the second user's lock. That can meet a change to the first user in a
deadlock. MySQL then ends one of the two, which is answered with 503 busy and rolled back whole.
"""

from datetime import datetime, timedelta
from typing import Any, NoReturn

from sqlalchemy import ColumnElement, delete, select
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import InstrumentedAttribute, Session
from sqlalchemy.sql.dml import Delete, Update

from clcbook.audit import record
from clcbook.models import AuditEntry, User

# Every action that refuse() is given. Anyone can cause most of them, so those that name no
# user are removed once they are this old.
REFUSAL_ACTIONS = (
    "passkey_refused",
    "sign_in_refused",
    "setup_link_refused",
    "recovery_refused",
    "session_refused",
    "guest_refused",
)
REFUSAL_LIFE = timedelta(days=90)
# Expired rows removed at a time, so that one request never has a large backlog to clear.
SWEEP_LIMIT = 100


class AuthError(Exception):
    """A refusal. The code says why, and is all it says."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def lock_user(db: Session, user_id: int) -> datetime | None:
    """Starts a transaction that holds the user's row until it ends; returns disabled_at.

    It commits first, so call it with nothing pending. What is read afterwards then includes
    everything done by whoever held the lock before.
    """
    db.commit()
    return db.scalars(select(User.disabled_at).where(User.id == user_id).with_for_update()).one()


def refuse(
    db: Session,
    action: str,
    code: str,
    user_id: int | None,
    ip: str | None,
    now: datetime,
    *,
    reason: str | None = None,
) -> NoReturn:
    """Logs a refusal and raises it. `reason` tells the log more than the caller is told.

    Whatever is still uncommitted is dropped first, so a refused attempt leaves nothing
    behind but its log entry. Anything that must stay used up was committed before this.
    """
    assert action in REFUSAL_ACTIONS, action
    db.rollback()
    log(db, action, user_id, ip, {"reason": reason or code})
    db.commit()
    if user_id is None:
        sweep(
            db,
            AuditEntry.id,
            AuditEntry.user_id.is_(None),
            AuditEntry.action.in_(REFUSAL_ACTIONS),
            AuditEntry.at <= now - REFUSAL_LIFE,
        )
    raise AuthError(code)


def log(
    db: Session,
    action: str,
    user_id: int | None,
    ip: str | None,
    detail: dict[str, str] | None = None,
) -> None:
    # The address comes from a header; cut it rather than fail on a long one.
    record(db, action, user_id, ip[:45] if ip else None, detail)


def changed_rows(db: Session, statement: Update | Delete) -> int:
    """Runs a conditional write and says how many rows met the condition."""
    result: CursorResult[Any] = db.execute(  # type: ignore[assignment]
        statement, execution_options={"synchronize_session": False}
    )
    return result.rowcount


def sweep(db: Session, key: InstrumentedAttribute[Any], *unwanted: ColumnElement[bool]) -> None:
    """Deletes some of the rows that meet every condition, and commits.

    One row at a time by primary key, found by a read that locks nothing. A range delete would
    also lock live neighbours, in the opposite order to a request using one, and MySQL then
    ends one of the two with a deadlock.
    """
    found = db.scalars(select(key).where(*unwanted).limit(SWEEP_LIMIT)).all()
    for value in sorted(found):
        changed_rows(db, delete(key.class_).where(key == value, *unwanted))
    db.commit()
