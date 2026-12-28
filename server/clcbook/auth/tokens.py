"""Secrets that are handed out once and stored only as hashes: setup links and recovery codes.

Every function here and in the other modules of this package that writes, commits before it
returns (take_setup_link alone leaves that to its caller). A request's own commit then has
nothing left to do, and what was used up stays used up whatever the request does next.
Times come from the caller and must carry a time zone.
"""

import hashlib
import secrets
from datetime import datetime, timedelta
from typing import Any, NoReturn

from sqlalchemy import delete, select, update
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import InstrumentedAttribute, Session
from sqlalchemy.sql.dml import Delete, Update

from clcbook.audit import record
from clcbook.models import RecoveryCode, SetupLink, User

SETUP_LINK_LIFE = timedelta(hours=1)
# Expired rows removed at a time, so that one request never has a large backlog to clear.
SWEEP_LIMIT = 100
# Crockford base32: no I, L, O, or U.
_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_LOOK_ALIKES = str.maketrans("OIL", "011")
_CODE_LENGTH = 26  # 130 bits
_GROUPS = (slice(0, 5), slice(5, 10), slice(10, 15), slice(15, 20), slice(20, _CODE_LENGTH))


class AuthError(Exception):
    """A refusal. The code says why, and is all it says."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def refuse(
    db: Session,
    action: str,
    code: str,
    user_id: int | None,
    ip: str | None,
    *,
    reason: str | None = None,
) -> NoReturn:
    """Logs a refusal and raises it. `reason` tells the log more than the caller is told.

    Whatever is still uncommitted is dropped first, so a refused attempt leaves nothing
    behind but its log entry. Anything that must stay used up was committed before this.
    """
    db.rollback()
    log(db, action, user_id, ip, {"reason": reason or code})
    db.commit()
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


def sweep(
    db: Session,
    key: InstrumentedAttribute[bytes],
    expires_at: InstrumentedAttribute[datetime],
    now: datetime,
) -> None:
    """Deletes some expired rows and commits.

    One row at a time by primary key, found by a read that locks nothing. A range delete would
    also lock live neighbours, in the opposite order to a request using one, and MySQL then
    ends one of the two with a deadlock.
    """
    expired = db.scalars(select(key).where(expires_at <= now).limit(SWEEP_LIMIT)).all()
    for value in sorted(expired):
        changed_rows(db, delete(key.class_).where(key == value, expires_at <= now))
    db.commit()


def hash_token(text: str) -> bytes:
    # "surrogatepass": text from JSON may hold half a character, and must simply not match.
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).digest()


def new_token() -> tuple[str, bytes]:
    token = secrets.token_urlsafe(32)
    return token, hash_token(token)


def create_setup_link(db: Session, user: User, now: datetime, *, ip: str | None = None) -> str:
    user_id = user.id
    sweep(db, SetupLink.token_hash, SetupLink.expires_at, now)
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
        refuse(db, "setup_link_refused", "bad_setup_link", None, ip)
    if user.disabled_at is not None:
        refuse(db, "setup_link_refused", "account_disabled", user.id, ip)
    return user


def take_setup_link(db: Session, token: str, now: datetime, *, ip: str | None = None) -> User:
    """Marks the link used in the caller's transaction, which must commit.

    The update holds the row until then, so a second attempt waits and then finds it used.
    A rollback gives the link back.
    """
    digest = hash_token(token)
    used = changed_rows(db, update(SetupLink).where(*_usable(digest, now)).values(used_at=now))
    if used != 1:
        refuse(db, "setup_link_refused", "bad_setup_link", None, ip)
    user = db.scalars(
        select(User)
        .join(SetupLink, SetupLink.user_id == User.id)
        .where(SetupLink.token_hash == digest)
    ).one()
    if user.disabled_at is not None:
        refuse(db, "setup_link_refused", "account_disabled", user.id, ip)
    return user


def use_setup_link(db: Session, token: str, now: datetime, *, ip: str | None = None) -> User:
    """Uses the link up. To add a passkey with it, pass it to finish_registration instead."""
    user = take_setup_link(db, token, now, ip=ip)
    log(db, "setup_link_used", user.id, ip)
    db.commit()
    return user


def _typed_code(text: str) -> str | None:
    """The code as stored, or None if this cannot be one."""
    code = "".join(text.split()).replace("-", "").upper().translate(_LOOK_ALIKES)
    return code if len(code) == _CODE_LENGTH and set(code) <= set(_ALPHABET) else None


def issue_recovery_code(db: Session, user: User, now: datetime, *, ip: str | None = None) -> str:
    """A new code, replacing any earlier one. It works at once; see needs_recovery_code."""
    user_id = user.id
    code = "".join(secrets.choice(_ALPHABET) for _ in range(_CODE_LENGTH))
    values = {"code_hash": hash_token(code), "created_at": now, "confirmed_at": None}
    db.execute(
        insert(RecoveryCode).values(user_id=user_id, **values).on_duplicate_key_update(**values)
    )
    log(db, "recovery_code_issued", user_id, ip)
    db.commit()
    return "-".join(code[group] for group in _GROUPS)


def confirm_recovery_code(db: Session, user: User, now: datetime, *, ip: str | None = None) -> None:
    """The user says they have saved the code."""
    user_id = user.id
    confirmed = changed_rows(
        db,
        update(RecoveryCode)
        .where(RecoveryCode.user_id == user_id, RecoveryCode.confirmed_at.is_(None))
        .values(confirmed_at=now),
    )
    if confirmed:
        log(db, "recovery_code_confirmed", user_id, ip)
    db.commit()


def use_recovery_code(db: Session, code: str, now: datetime, *, ip: str | None = None) -> User:
    typed = _typed_code(code)
    if typed is None:
        refuse(db, "recovery_refused", "bad_recovery_code", None, ip)
    digest = hash_token(typed)
    user = db.scalar(
        select(User)
        .join(RecoveryCode, RecoveryCode.user_id == User.id)
        .where(RecoveryCode.code_hash == digest)
    )
    if user is None:
        refuse(db, "recovery_refused", "bad_recovery_code", None, ip)
    if user.disabled_at is not None:
        refuse(db, "recovery_refused", "account_disabled", user.id, ip)
    # Of two attempts that both got this far, only one deletes the row.
    if changed_rows(db, delete(RecoveryCode).where(RecoveryCode.code_hash == digest)) != 1:
        refuse(db, "recovery_refused", "bad_recovery_code", None, ip)
    log(db, "recovery_code_used", user.id, ip)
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
