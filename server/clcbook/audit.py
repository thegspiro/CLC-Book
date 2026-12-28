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

    A refusal ends in an exception, which rolls the transaction back, so commit whatever
    must survive it before raising:

    1. Consume the challenge or link, and commit.
    2. Verify.
    3. On refusal, record and commit, then raise.

    The commit in step 3 keeps every pending change. Roll back before recording only to drop
    changes that must not survive a refusal, and only once what has to stay consumed is
    committed: a rollback undoes an uncommitted consumption too. Writing the entry through a
    second session instead could wait on this one's locks.
    """
    db.add(AuditEntry(at=datetime.now(UTC), action=action, user_id=user_id, ip=ip, detail=detail))
