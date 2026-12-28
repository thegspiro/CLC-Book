"""Secrets that are handed out once and stored only as hashes: setup links and recovery codes.

Every function here and in the other modules of this package that writes, commits before it
returns, except where its description says that the caller must. What has to happen together
with signing in (use_recovery_code, finish_registration, finish_sign_in) takes `commit=False`,
so that nothing is used up unless the new session is saved with it. Times come from the caller
and must carry a time zone.
"""

import hashlib
import secrets
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import delete, select, update
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from clcbook.auth.transactions import AuthError as AuthError  # part of this module's interface
from clcbook.auth.transactions import changed_rows, lock_user, log, refuse, sweep
from clcbook.models import LoginSession, RecoveryCode, SetupLink, User

SETUP_LINK_LIFE = timedelta(hours=1)
# Crockford base32: no I, L, O, or U.
_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_LOOK_ALIKES = str.maketrans("OIL", "011")
_CODE_LENGTH = 26  # 130 bits
_GROUPS = (slice(0, 5), slice(5, 10), slice(10, 15), slice(15, 20), slice(20, _CODE_LENGTH))


def hash_token(text: str) -> bytes:
    # "surrogatepass": text from JSON may hold half a character, and must simply not match.
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).digest()


def new_token() -> tuple[str, bytes]:
    token = secrets.token_urlsafe(32)
    return token, hash_token(token)


def create_setup_link(db: Session, user: User, now: datetime, *, ip: str | None = None) -> str:
    """A new link for this user. Their earlier unused links stop working."""
    user_id = user.id
    sweep(db, SetupLink.token_hash, SetupLink.expires_at <= now)
    if lock_user(db, user_id) is not None:
        refuse(db, "setup_link_refused", "account_disabled", user_id, ip, now)
    unused = (SetupLink.user_id == user_id, SetupLink.used_at.is_(None))
    # By primary key, for the reason given in sweep().
    for old in sorted(db.scalars(select(SetupLink.token_hash).where(*unused)).all()):
        changed_rows(db, delete(SetupLink).where(SetupLink.token_hash == old, *unused))
    token, digest = new_token()
    db.add(
        SetupLink(
            token_hash=digest, user_id=user_id, created_at=now, expires_at=now + SETUP_LINK_LIFE
        )
    )
    log(db, "setup_link_created", user_id, ip)
    db.commit()
    return token


def _usable(digest: bytes, now: datetime) -> tuple[Any, ...]:
    return (SetupLink.token_hash == digest, SetupLink.used_at.is_(None), SetupLink.expires_at > now)


def find_setup_link(db: Session, token: str, now: datetime, *, ip: str | None = None) -> User:
    """Whose link this is, without using it up."""
    user = db.scalar(
        select(User)
        .join(SetupLink, SetupLink.user_id == User.id)
        .where(*_usable(hash_token(token), now))
    )
    if user is None:
        refuse(db, "setup_link_refused", "bad_setup_link", None, ip, now)
    if user.disabled_at is not None:
        refuse(db, "setup_link_refused", "account_disabled", user.id, ip, now)
    return user


def take_setup_link(db: Session, token: str, now: datetime, *, ip: str | None = None) -> User:
    """Marks the link used in the caller's transaction, which must commit; hold lock_user first.

    The update holds the row until then, so a second attempt waits and then finds it used.
    A rollback gives the link back.
    """
    digest = hash_token(token)
    used = changed_rows(db, update(SetupLink).where(*_usable(digest, now)).values(used_at=now))
    if used != 1:
        refuse(db, "setup_link_refused", "bad_setup_link", None, ip, now)
    user = db.scalars(
        select(User)
        .join(SetupLink, SetupLink.user_id == User.id)
        .where(SetupLink.token_hash == digest)
    ).one()
    if user.disabled_at is not None:
        refuse(db, "setup_link_refused", "account_disabled", user.id, ip, now)
    return user


def use_setup_link(db: Session, token: str, now: datetime, *, ip: str | None = None) -> User:
    """Uses the link up. To add a passkey with it, pass it to finish_registration instead."""
    lock_user(db, find_setup_link(db, token, now, ip=ip).id)
    user = take_setup_link(db, token, now, ip=ip)
    log(db, "setup_link_used", user.id, ip)
    db.commit()
    return user


def _typed_code(text: str) -> str | None:
    """The code as stored, or None if this cannot be one."""
    code = "".join(text.split()).replace("-", "").upper().translate(_LOOK_ALIKES)
    return code if len(code) == _CODE_LENGTH and set(code) <= set(_ALPHABET) else None


def end_all_sessions(db: Session, user_id: int, *, keep: str | None = None) -> None:
    """Ends the user's sessions, except the one with the token `keep`.

    In the caller's transaction, which must commit.
    """
    conditions = [LoginSession.user_id == user_id]
    if keep is not None:
        conditions.append(LoginSession.token_hash != hash_token(keep))
    # One statement, so that it also reaches a session committed since this transaction began.
    changed_rows(db, delete(LoginSession).where(*conditions))


def check_session(
    db: Session,
    action: str,
    user_id: int,
    token: str,
    disabled_at: datetime | None,
    now: datetime,
    ip: str | None,
) -> None:
    """Refuses unless the session asking is still there. Call it holding the user's lock.

    The request was let in before it got the lock, and may have been signed out while waiting.
    """
    live = db.scalar(
        select(LoginSession.token_hash).where(
            LoginSession.token_hash == hash_token(token),
            LoginSession.user_id == user_id,
            LoginSession.expires_at > now,
        )
    )
    if live is None or disabled_at is not None:
        refuse(db, action, "not_signed_in", user_id, ip, now)


def issue_recovery_code(
    db: Session,
    user: User,
    now: datetime,
    *,
    session_token: str | None = None,
    ip: str | None = None,
) -> str:
    """A new code, replacing any earlier one. It works at once; see needs_recovery_code.

    With `session_token`, only if that session is still there.
    """
    user_id = user.id
    disabled_at = lock_user(db, user_id)
    if session_token is not None:
        check_session(db, "recovery_refused", user_id, session_token, disabled_at, now, ip)
    if disabled_at is not None:
        refuse(db, "recovery_refused", "account_disabled", user_id, ip, now)
    code = "".join(secrets.choice(_ALPHABET) for _ in range(_CODE_LENGTH))
    values = {"code_hash": hash_token(code), "created_at": now, "confirmed_at": None}
    db.execute(
        insert(RecoveryCode).values(user_id=user_id, **values).on_duplicate_key_update(**values)
    )
    log(db, "recovery_code_issued", user_id, ip)
    db.commit()
    return "-".join(code[group] for group in _GROUPS)


def confirm_recovery_code(
    db: Session,
    user: User,
    code: str,
    now: datetime,
    *,
    session_token: str | None = None,
    ip: str | None = None,
) -> None:
    """The user says they have saved this code. Only the current one can be confirmed."""
    user_id = user.id
    typed = _typed_code(code)
    # The user's lock keeps another tab from replacing the code between check and update.
    disabled_at = lock_user(db, user_id)
    if session_token is not None:
        check_session(db, "recovery_refused", user_id, session_token, disabled_at, now, ip)
    current = db.execute(
        select(RecoveryCode.code_hash, RecoveryCode.confirmed_at)
        .where(RecoveryCode.user_id == user_id)
        .with_for_update()
    ).one_or_none()
    if typed is None or current is None or current.code_hash != hash_token(typed):
        refuse(db, "recovery_refused", "bad_recovery_code", user_id, ip, now)
    if current.confirmed_at is None:
        changed_rows(
            db,
            update(RecoveryCode).where(RecoveryCode.user_id == user_id).values(confirmed_at=now),
        )
        log(db, "recovery_code_confirmed", user_id, ip)
    db.commit()


def use_recovery_code(
    db: Session, code: str, now: datetime, *, ip: str | None = None, commit: bool = True
) -> User:
    """Uses the code up and ends the user's sessions, for they may have lost a device.

    With `commit=False` the caller must commit, and holds the user's lock until then.
    """
    typed = _typed_code(code)
    if typed is None:
        refuse(db, "recovery_refused", "bad_recovery_code", None, ip, now)
    digest = hash_token(typed)
    user = db.scalar(
        select(User)
        .join(RecoveryCode, RecoveryCode.user_id == User.id)
        .where(RecoveryCode.code_hash == digest)
    )
    if user is None:
        refuse(db, "recovery_refused", "bad_recovery_code", None, ip, now)
    user_id = user.id
    if lock_user(db, user_id) is not None:
        refuse(db, "recovery_refused", "account_disabled", user_id, ip, now)
    # Of two attempts that both got this far, only one deletes the row.
    if changed_rows(db, delete(RecoveryCode).where(RecoveryCode.code_hash == digest)) != 1:
        refuse(db, "recovery_refused", "bad_recovery_code", None, ip, now)
    end_all_sessions(db, user_id)
    log(db, "recovery_code_used", user_id, ip)
    if commit:
        db.commit()
    return user


def needs_recovery_code(db: Session, user: User) -> bool:
    """True until the user has confirmed saving a code that still works."""
    confirmed = db.scalar(
        select(RecoveryCode.user_id).where(
            RecoveryCode.user_id == user.id, RecoveryCode.confirmed_at.is_not(None)
        )
    )
    return confirmed is None
