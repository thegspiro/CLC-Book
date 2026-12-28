"""Signed-in browsers. A session lasts 30 days from its last use."""

from datetime import datetime, timedelta

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from clcbook.auth.tokens import hash_token, new_token
from clcbook.auth.transactions import changed_rows, log, refuse, sweep
from clcbook.models import LoginSession, User

SESSION_LIFE = timedelta(days=30)
# Last use is noted no more often than this, to spare a write on every request.
TOUCH_AFTER = timedelta(minutes=1)


def start_session(
    db: Session, user: User, user_agent: str, now: datetime, *, ip: str | None = None
) -> str:
    """The token for the cookie. The caller has already established who the user is."""
    user_id = user.id
    if user.disabled_at is not None:
        refuse(db, "session_refused", "account_disabled", user_id, ip, now)
    sweep(db, LoginSession.token_hash, LoginSession.expires_at <= now)
    token, digest = new_token()
    db.add(
        LoginSession(
            token_hash=digest,
            user_id=user_id,
            created_at=now,
            last_seen_at=now,
            expires_at=now + SESSION_LIFE,
            user_agent=user_agent.encode("utf-8", "replace").decode()[:255],
        )
    )
    log(db, "session_started", user_id, ip)
    db.commit()
    return token


def find_session(db: Session, token: str, now: datetime) -> User | None:
    """The user this token signs in, or None. Using a session extends it."""
    digest = hash_token(token)
    row = db.execute(
        select(User, LoginSession.last_seen_at)
        .join(LoginSession, LoginSession.user_id == User.id)
        .where(LoginSession.token_hash == digest, LoginSession.expires_at > now)
    ).one_or_none()
    if row is None:
        return None
    user, last_seen_at = row
    if user.disabled_at is not None:
        return None
    if now - last_seen_at >= TOUCH_AFTER:
        changed_rows(
            db,
            update(LoginSession)
            # Checked again here: a later request may have noted its use since the read.
            .where(
                LoginSession.token_hash == digest,
                LoginSession.last_seen_at <= now - TOUCH_AFTER,
            )
            .values(last_seen_at=now, expires_at=now + SESSION_LIFE),
        )
        db.commit()
    return user


def end_session(db: Session, token: str, *, ip: str | None = None) -> None:
    digest = hash_token(token)
    user_id = db.scalar(select(LoginSession.user_id).where(LoginSession.token_hash == digest))
    if changed_rows(db, delete(LoginSession).where(LoginSession.token_hash == digest)):
        log(db, "session_ended", user_id, ip)
    db.commit()
