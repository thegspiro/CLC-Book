"""Signed-in browsers. A session lasts 30 days from its last use."""

import logging
from collections.abc import Callable
from datetime import datetime, timedelta

from sqlalchemy import delete, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from clcbook.auth.tokens import hash_token, new_token
from clcbook.auth.transactions import changed_rows, lock_user, log, refuse, sweep
from clcbook.models import LoginSession, User

SESSION_LIFE = timedelta(days=30)
# Last use is noted no more often than this, to spare a write on every request.
TOUCH_AFTER = timedelta(minutes=1)
_log = logging.getLogger("clcbook")


def sweep_sessions(db: Session, now: datetime) -> None:
    """Removes expired sessions, and commits. Not to be done while holding a user's lock."""
    sweep(db, LoginSession.token_hash, LoginSession.expires_at <= now)


def add_session(
    db: Session, user: User, user_agent: str, now: datetime, *, ip: str | None = None
) -> str:
    """The token for the cookie, in the caller's transaction, which must commit.

    The caller holds the user's lock and has established who the user is.
    """
    user_id = user.id
    if user.disabled_at is not None:
        refuse(db, "session_refused", "account_disabled", user_id, ip, now)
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
    return token


def start_session(
    db: Session, user: User, user_agent: str, now: datetime, *, ip: str | None = None
) -> str:
    """A new session on its own, committed. The routes use replace_session."""
    user_id = user.id
    sweep_sessions(db, now)
    lock_user(db, user_id)
    token = add_session(db, user, user_agent, now, ip=ip)
    db.commit()
    return token


def replace_session(
    db: Session,
    user: User,
    old_token: str | None,
    user_agent: str,
    now: datetime,
    *,
    ip: str | None = None,
) -> tuple[str, int | None]:
    """Ends the session a browser carried and starts one for this user.

    In the caller's transaction, which holds the user's lock and must commit. If the old session
    was someone else's, their id is returned, to be logged with log_session_ended() after the
    commit: an entry naming them locks their row, which is not to be done while holding this one.
    """
    user_id = user.id
    other = None
    if old_token:
        digest = hash_token(old_token)
        owner = db.scalar(select(LoginSession.user_id).where(LoginSession.token_hash == digest))
        if changed_rows(db, delete(LoginSession).where(LoginSession.token_hash == digest)):
            if owner == user_id:
                log(db, "session_ended", user_id, ip)
            else:
                other = owner
    return add_session(db, user, user_agent, now, ip=ip), other


def log_session_ended(db: Session, user_id: int, ip: str | None) -> None:
    """For replace_session. A failure is only reported: the sign-in is already committed."""
    try:
        log(db, "session_ended", user_id, ip)
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        _log.error("could not record the end of a session: %s", type(error).__name__)


def find_session(
    db: Session,
    token: str,
    now: datetime,
    *,
    on_found: Callable[[datetime], None] | None = None,
) -> User | None:
    """The user this token signs in, or None. Using a session extends it.

    `on_found` is given the end of the session as it is stored, so that the cookie can follow.
    """
    digest = hash_token(token)
    row = db.execute(
        select(User, LoginSession.last_seen_at, LoginSession.expires_at)
        .join(LoginSession, LoginSession.user_id == User.id)
        .where(LoginSession.token_hash == digest, LoginSession.expires_at > now)
    ).one_or_none()
    if row is None:
        return None
    user, last_seen_at, expires_at = row
    if user.disabled_at is not None:
        return None
    if now - last_seen_at >= TOUCH_AFTER:
        renewed = changed_rows(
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
        if renewed:
            expires_at = now + SESSION_LIFE
        else:
            ends = select(LoginSession.expires_at).where(LoginSession.token_hash == digest)
            stored = db.scalar(ends)
            if stored is None:  # ended meanwhile
                return None
            expires_at = stored
    if on_found is not None:
        on_found(expires_at)
    return user


def end_session(db: Session, token: str, *, ip: str | None = None) -> None:
    digest = hash_token(token)
    user_id = db.scalar(select(LoginSession.user_id).where(LoginSession.token_hash == digest))
    if user_id is not None:
        lock_user(db, user_id)
        if changed_rows(db, delete(LoginSession).where(LoginSession.token_hash == digest)):
            log(db, "session_ended", user_id, ip)
    db.commit()
