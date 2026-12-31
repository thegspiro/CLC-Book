"""Guest passwords, and the devices that they let in.

A password opens all that is for guests until it is canceled. Only a scrambled form of it is kept.
All have the salt of the first, so that one try costs one scramble, however many there are.

Lock order: the password first, then its devices.
"""

import hashlib
import os
import re
import secrets
import threading
import unicodedata
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path

from sqlalchemy import Row, delete, func, select, update
from sqlalchemy.orm import Session

from clcbook.auth.tokens import hash_token, new_token
from clcbook.auth.transactions import changed_rows, refuse, sweep
from clcbook.errors import ApiError
from clcbook.models import GuestDevice, GuestPassword
from clcbook.sharing.store import lock

WORDS = tuple(Path(__file__).with_name("words.txt").read_text("ascii").split())
SHORTEST = 12  # characters, when normal
MOST_PASSWORDS = 20  # that are not canceled
DEVICE_LIFE = timedelta(days=30)  # from its last visit
# As long as a browser keeps one. A device that enters again after its 30 days is still known.
COOKIE_LIFE = timedelta(days=400)
# A visit is noted no more often than this, to spare a write on every request.
TOUCH_AFTER = timedelta(minutes=1)

# Each takes 16 MB and a while, and anybody on the internet can ask for one.
_scrambling = threading.BoundedSemaphore(2)
# Whoever waits for that holds one of the 40 threads that answer everybody. So besides the two only
# four may, and the next guess is refused before it gets a thread.
_guesses = threading.BoundedSemaphore(2 + 4)


# --- the words


def _is_apart(char: str) -> bool:
    """A space, a hyphen, or a dash. The minus sign looks like one."""
    return char.isspace() or unicodedata.category(char) == "Pd" or char == "\u2212"


def normal(text: str) -> str:
    """The same for all ways of typing it: capitals, more spaces, and dashes do not matter."""
    folded = unicodedata.normalize("NFKC", unicodedata.normalize("NFKC", text).casefold())
    # Cf is what nobody sees, such as a soft hyphen that was copied along.
    seen = (char for char in folded if unicodedata.category(char) != "Cf")
    return re.sub(" +", " ", "".join(" " if _is_apart(char) else char for char in seen)).strip()


def scramble(password: str, salt: bytes) -> bytes:
    """Not to be called while holding a lock or a connection, as it can wait for its turn."""
    # "surrogatepass": text from JSON may hold half a character, and must simply not match.
    said = normal(password).encode("utf-8", "surrogatepass")
    with _scrambling:
        return hashlib.scrypt(said, salt=salt, n=2**14, r=8, p=1, dklen=32)


def suggest() -> str:
    """Four words, which are one of 2**40 passwords."""
    return " ".join(secrets.choice(WORDS) for _ in range(4))


# --- for the author


def every(db: Session) -> list[GuestPassword]:
    """The canceled ones too."""
    return list(db.scalars(select(GuestPassword).order_by(GuestPassword.id)))


def _salt(db: Session) -> bytes | None:
    return db.scalar(select(GuestPassword.salt).order_by(GuestPassword.id).limit(1))


def add(db: Session, label: str, password: str, user_id: int, now: datetime) -> int:
    """In the caller's transaction, which must commit. Its id."""
    if len(normal(password)) < SHORTEST:
        raise ApiError(422, "password_too_short")
    salt = _salt(db) or os.urandom(16)
    while True:
        db.commit()  # gives the connection back
        scrambled = scramble(password, salt)
        lock(db)
        first = _salt(db)
        if first in (None, salt):
            break
        salt = first  # somebody added the first one meanwhile
    in_use = db.scalars(select(GuestPassword.hash).where(GuestPassword.canceled_at.is_(None))).all()
    if scrambled in in_use:
        raise ApiError(409, "password_taken")
    if len(in_use) >= MOST_PASSWORDS:
        raise ApiError(409, "too_many_passwords")
    made = GuestPassword(label=label, salt=salt, hash=scrambled, created_at=now, created_by=user_id)
    db.add(made)
    db.flush()
    return made.id


def cancel(db: Session, password_id: int, now: datetime) -> None:
    """In the caller's transaction, which must commit. Its devices are out with it: is_in() asks
    for the password each time."""
    if db.scalar(select(GuestPassword.id).where(GuestPassword.id == password_id)) is None:
        raise ApiError(404, "not_found")
    changed_rows(
        db,
        update(GuestPassword)
        .where(GuestPassword.id == password_id, GuestPassword.canceled_at.is_(None))
        .values(canceled_at=now),
    )


# --- for guests


@contextmanager
def turn() -> Iterator[None]:
    """Of one guess. It never waits: ApiError if there are too many."""
    if not _guesses.acquire(blocking=False):
        raise ApiError(503, "busy")
    try:
        yield
    finally:
        _guesses.release()


def works(db: Session) -> bool:
    """Whether there is any password that opens something."""
    asked = select(func.count()).where(GuestPassword.canceled_at.is_(None))
    return bool(db.scalar(asked.select_from(GuestPassword)))


def _use(db: Session, password_id: int, now: datetime, *, entered: int) -> bool:
    """Notes that it was used, and holds its row. False if it was canceled meanwhile."""
    noted = changed_rows(
        db,
        update(GuestPassword)
        .where(GuestPassword.id == password_id, GuestPassword.canceled_at.is_(None))
        .values(last_used_at=now, entered=GuestPassword.entered + entered),
    )
    return noted == 1


def enter(db: Session, password: str, token: str | None, ip: str | None, now: datetime) -> str:
    """Lets the device in, and commits. The token for its cookie, which is the one it has if that
    is known for this password. AuthError if there is no such password. To be called in a turn()."""
    # Before any lock is held. While its cookie may be there, a device is not forgotten.
    sweep(db, GuestDevice.token_hash, GuestDevice.last_seen_at <= now - COOKIE_LIFE)
    salt = _salt(db)
    db.commit()  # gives the connection back, which others need meanwhile
    found = None
    if salt is not None:
        found = db.scalar(
            select(GuestPassword.id).where(
                GuestPassword.hash == scramble(password, salt), GuestPassword.canceled_at.is_(None)
            )
        )
    if found is None or not _use(db, found, now, entered=1):
        refuse(db, "guest_refused", "bad_guest_password", None, ip, now)
    times = {"last_seen_at": now, "expires_at": now + DEVICE_LIFE}
    if token:
        known = (GuestDevice.token_hash == hash_token(token), GuestDevice.password_id == found)
        if changed_rows(db, update(GuestDevice).where(*known).values(**times)):
            db.commit()
            return token
    token, digest = new_token()
    db.add(GuestDevice(token_hash=digest, password_id=found, created_at=now, **times))
    more = update(GuestPassword).where(GuestPassword.id == found)
    changed_rows(db, more.values(devices=GuestPassword.devices + 1))
    db.commit()
    return token


def _visitor(db: Session, token: str, now: datetime) -> Row[int, datetime] | None:
    """The password that lets this device in, if it still does, and when it was last seen."""
    return db.execute(
        select(GuestDevice.password_id, GuestDevice.last_seen_at)
        .join(GuestPassword, GuestDevice.password_id == GuestPassword.id)
        .where(
            GuestDevice.token_hash == hash_token(token),
            GuestDevice.expires_at > now,
            GuestPassword.canceled_at.is_(None),
        )
    ).one_or_none()


def in_with(db: Session, token: str, now: datetime) -> int | None:
    """The id of the password that lets this device in. It only reads, so it can be asked while a
    lock is held."""
    row = _visitor(db, token, now)
    return None if row is None else row.password_id


def is_in(db: Session, token: str, now: datetime) -> tuple[bool, bool]:
    """Whether this device may read what is for guests, and whether this visit was noted, which
    commits. Then its cookie is to be sent anew, so that it lasts as long."""
    row = _visitor(db, token, now)
    if row is None:
        return False, False
    if now - row.last_seen_at < TOUCH_AFTER:
        return True, False
    if not _use(db, row.password_id, now, entered=0):
        db.rollback()
        return False, False
    stays = changed_rows(
        db,
        update(GuestDevice)
        # Checked again here: it may have left since the read.
        .where(GuestDevice.token_hash == hash_token(token), GuestDevice.expires_at > now)
        .values(last_seen_at=now, expires_at=now + DEVICE_LIFE),
    )
    db.commit()
    return bool(stays), bool(stays)


def leave(db: Session, token: str) -> None:
    changed_rows(db, delete(GuestDevice).where(GuestDevice.token_hash == hash_token(token)))
    db.commit()
