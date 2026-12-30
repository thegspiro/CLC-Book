"""The rows of the pieces: how they are locked, and the one way a text is changed.

Locks. Every change to the outline first locks the single row of alembic_version, and so has its
turn: the next one waits there and then reads what this one left. That row is used because it is
always there and nothing else writes to it while the server runs. The pieces alone would not do:
when there are none yet, two people adding the first would each wait for the other. Then all
pieces are locked at once, in the order of their ids, before anything is read to decide on.
There are at most a few hundred, and any of them may get a new position.

Everything in texts.py changes one piece and locks only that row, so it waits for an outline
change, or an outline change for it, and neither can wait in a circle. Whoever locks more than
one piece must come through lock_outline(), as a save does in the rare case that it takes out a
heading that a hidden piece is under. Should MySQL still find a deadlock, it ends one of
the two, which is rolled back whole and answered with 503 busy.
"""

import json
from dataclasses import dataclass
from datetime import datetime, timedelta
from hashlib import blake2b
from typing import Any, NamedTuple

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from clcbook.models import Piece, PieceVersion, VersionReason
from clcbook.writing.document import Doc, check, count_words

# Not heard of for this long, an editor does not count as open: a device that was switched off
# must not stand in the way.
OPEN_FOR = timedelta(minutes=2)
# Except to a contributor when it is someone else's, who may only be thinking.
OPEN_FOR_OTHERS = timedelta(minutes=15)


def lock_outline(db: Session) -> list[Piece]:
    """Starts a transaction that holds the whole outline until it ends, and reads all of it.

    It commits first, so call it with nothing pending: what is read then includes everything
    done by whoever had the lock before.
    """
    db.commit()
    db.execute(text("SELECT version_num FROM alembic_version FOR UPDATE")).all()
    # The index is named because MySQL may otherwise read, and lock, by another one. No text
    # is selected here: MySQL cannot sort rows that carry a large one (error 1038).
    ids = select(Piece.id).order_by(Piece.id).with_for_update()
    db.execute(ids.with_hint(Piece, "FORCE INDEX (PRIMARY)", "mysql")).all()
    every = select(Piece).with_for_update().execution_options(populate_existing=True)
    return list(db.scalars(every))


class Checked(NamedTuple):
    """A text that may be stored, and its words."""

    text: Doc
    words: int


def checked(new: object) -> Checked:
    """DocumentError if the text is not allowed. It takes up to a second for the longest, so a
    save calls it before it holds the row."""
    text = check(new)
    return Checked(text, count_words(text))


def fingerprint(value: Any) -> str:
    """The same for two texts exactly when they are equal, whatever the order of their keys."""
    return blake2b(json.dumps(value, sort_keys=True).encode(), digest_size=16).hexdigest()


@dataclass(frozen=True)
class Person:
    """Who asks. Read before the row is held, which begins a new transaction."""

    id: int
    is_admin: bool


def idle_since(piece: Piece, person: Person, now: datetime) -> timedelta | None:
    """How long since the editor was heard of, or None if it does not count as open to them."""
    if piece.editor_hash is None or piece.editor_id is None or piece.editor_seen_at is None:
        return None
    idle = max(now - piece.editor_seen_at, timedelta(0))
    may_take = person.is_admin or piece.editor_id == person.id
    return idle if idle < (OPEN_FOR if may_take else OPEN_FOR_OTHERS) else None


def is_with_other(piece: Piece, person: Person, now: datetime) -> bool:
    """Whether somebody else is writing in it."""
    return piece.editor_id != person.id and idle_since(piece, person, now) is not None


def end_editing(piece: Piece) -> None:
    """Whoever has it open can no longer save with the token they hold. When they were last heard
    of stays: it tells that a window may still have words of this piece."""
    piece.editor_hash = None
    piece.editor_id = None
    piece.editor_device = None
    piece.editor_saved = False


def keep_version(
    db: Session,
    piece: Piece,
    reason: VersionReason,
    by: int | None,
    now: datetime,
    *,
    other: Checked | None = None,
    name: str | None = None,
    device: str | None = None,
) -> PieceVersion:
    """Keeps the text as it is now, or the other one, among the earlier versions."""
    assert piece.text is not None
    kept = other or Checked(piece.text, piece.words)
    version = PieceVersion(
        piece_id=piece.id,
        revision=piece.revision,
        title=piece.title,
        text=kept.text,
        words=kept.words,
        created_at=now,
        created_by=by,
        reason=reason,
        name=name,
        device=device,
    )
    db.add(version)
    return version


def change_text(piece: Piece, new: Checked, by: int | None, now: datetime) -> None:
    """The only place where the text of a piece is replaced. The caller holds its row.

    It keeps no version and leaves the editing token alone, because a save does not always do
    the one and never the other; the outline does both, in Outline.write().
    """
    piece.text, piece.words = new
    piece.revision += 1
    piece.updated_at = now
    piece.updated_by = by
