"""The log of sign-ins and other important actions."""

from datetime import UTC, datetime

from sqlalchemy.orm import Session

from clcbook.models import AuditEntry


def record(
    db: Session,
    action: str,
    user_id: int | None,
    ip: str | None,
    detail: dict[str, str] | None = None,
) -> None:
    """Adds an entry to the caller's transaction. Never pass a secret, a token, or its hash.

    A refusal usually ends in an exception, which rolls the transaction back and the entry
    with it. To keep the entry, undo the request's work first, then write and commit:

        db.rollback()
        record(db, "sign_in_refused", user_id, ip)
        db.commit()
        raise ...

    Read any ids you need before the rollback. Writing through a second session while this
    one is open could instead wait on this one's locks.
    """
    db.add(AuditEntry(at=datetime.now(UTC), action=action, user_id=user_id, ip=ip, detail=detail))
