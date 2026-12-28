"""Opening a piece, saving it, and its earlier versions.

Whoever opens a piece for writing gets a token, and only the newest token of a piece can save.
A save also names the revision it was made from. The two together answer every case:

    the piece has another token         moved_elsewhere: it is open somewhere else now
    it has this one, or none, but      changed_since: the outline changed it, or someone else
    the revision is not the present    came, wrote, and went
    the same, at the present revision  saved, and the token holds the piece (again)

The outline ends the token of every text it changes, and raises the revision. So an editor that
was open meanwhile is always refused, and can never put an old text back over a move.

A refused save changes nothing. The browser still has the words, and keep_unsent() puts them
among the earlier versions, whoever has the piece open.

Each function that writes holds the row of its piece from before it decides until the end of the
transaction: see pieces.py.

A piece that went into another (see hidden.py) can be neither opened nor saved. Only unsent
words are still taken for it, and are listed with the piece that it is in.
"""

import secrets
import unicodedata
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal

from pydantic import BaseModel
from sqlalchemy import ColumnElement, delete, select
from sqlalchemy.orm import Session, defer

from clcbook.auth.tokens import hash_token
from clcbook.errors import ApiError
from clcbook.models import Piece, PieceKind, PieceStatus, PieceVersion, Place, User, VersionReason
from clcbook.writing.compare import missing
from clcbook.writing.document import DocumentError
from clcbook.writing.headings import levels
from clcbook.writing.hidden import holder_of, is_hidden, settled
from clcbook.writing.outline import chapters, is_expired, not_found, not_possible
from clcbook.writing.pieces import (
    Checked,
    change_text,
    checked,
    end_editing,
    keep_version,
    lock_outline,
)

# Not heard of for this long, an editor does not count as open: a device that was switched off
# must not stand in the way.
OPEN_FOR = timedelta(minutes=2)
# Except to a contributor when it is someone else's, who may only be thinking.
OPEN_FOR_OTHERS = timedelta(minutes=15)

VERSION_EVERY = timedelta(minutes=10)
# Sooner than that, a text is kept before a save takes something out of it, if much of it is in no
# version: (characters that go, characters that are in none). The less goes, the more it takes, so
# that corrections do not fill the list. Someone who replaces a sentence every 20 seconds makes
# about one version in two minutes.
KEEP_BEFORE_A_CUT = ((200, 200), (50, 500), (1, 1_000))
# How many versions of a person's own unsent words are looked through for the same.
SAME_UNSENT_AMONG = 20
KEEP_ALL_FOR = timedelta(days=30)
DEVICE_LENGTH = 80


@dataclass(frozen=True)
class Person:
    """Who asks. Read before the row is held, which begins a new transaction."""

    id: int
    is_admin: bool


class EditingOut(BaseModel):
    device: str | None
    name: str | None
    mine: bool
    idle_seconds: int


class PieceTextOut(BaseModel):
    id: int
    kind: Literal[PieceKind.CHAPTER, PieceKind.PAGE]
    place: Place
    number: int | None
    title: str
    status: PieceStatus
    note: str
    text: dict[str, Any]
    words: int
    revision: int
    updated_at: datetime
    # Null exactly when this person may open it without taking it over.
    editing: EditingOut | None


class OpenedOut(BaseModel):
    token: str
    piece: PieceTextOut


class SavedOut(BaseModel):
    revision: int
    words: int
    saved_at: datetime


class VersionOut(BaseModel):
    id: int
    created_at: datetime
    by: str | None
    words: int
    reason: VersionReason
    name: str | None
    device: str | None  # where it was written, if that is known
    from_title: str | None  # of the piece it is a version of, if that went into this one


class KeptOut(VersionOut):
    """`piece_id` is the piece in whose list it is, which need not be the one it was sent for."""

    piece_id: int


class RestoredOut(PieceTextOut):
    """`kept` is the text that was there before, or null if it was the same."""

    kept: VersionOut | None


class VersionTextOut(KeptOut):
    title: str
    text: dict[str, Any]


# --- finding


def _is_there(piece: Piece | None, now: datetime) -> bool:
    """Whether there is a text to open. One whose time in the trash is over is as good as gone:
    the next look at the outline removes it, with whatever is added to it."""
    return (
        piece is not None
        and piece.kind != PieceKind.PART
        and not is_hidden(piece)
        and not is_expired(piece, now)
    )


def _find(db: Session, piece_id: int, now: datetime, *, with_text: bool = False) -> Piece:
    piece = db.get(Piece, piece_id, options=[] if with_text else [defer(Piece.text)])
    if piece is None or not _is_there(piece, now):
        not_found()
    return piece


def _hold(
    db: Session, piece_id: int, now: datetime, *, in_trash: bool = False, whole: bool = False
) -> Piece:
    """Starts a transaction that holds this piece, as whoever had it before left it.

    It commits first, so call it with nothing pending: what is read after it is then new too.
    With `whole` it holds the whole outline.
    """
    if whole:
        lock_outline(db)
    else:
        db.commit()
    piece = _locked(db, piece_id)
    if piece is None or not _is_there(piece, now):
        not_found()
    if piece.place == Place.TRASH and not in_trash:
        raise ApiError(409, "in_trash")
    return piece


def _locked(db: Session, piece_id: int) -> Piece | None:
    row = select(Piece).where(Piece.id == piece_id).with_for_update()
    return db.scalars(row.execution_options(populate_existing=True)).one_or_none()


def _hold_for_unsent(db: Session, piece_id: int, now: datetime) -> Piece:
    """The same, for words that are only kept beside the piece. So it may be in the trash, or have
    gone into another piece, if that one is there. Holding the one row is enough: no change to
    the outline can begin or end meanwhile."""
    db.commit()
    piece = _locked(db, piece_id)
    if piece is None:
        not_found()
    if is_hidden(piece):
        _find(db, _Hidden(db).holder(piece_id), now)
    elif not _is_there(piece, now):
        not_found()
    return piece


def _hold_to_write(
    db: Session, piece_id: int, new: dict[str, Any], now: datetime
) -> tuple[Piece, dict[int, dict[str, Any]]]:
    """Holds a piece whose text may be replaced by this one, and with it the hidden pieces that
    are under a heading which would go. For those, what their came_from is to be then."""
    piece = _hold(db, piece_id, now)
    if not _losing(db, piece, new):
        return piece, {}
    piece = _hold(db, piece_id, now, whole=True)
    return piece, _losing(db, piece, new)


def _losing(db: Session, piece: Piece, new: dict[str, Any]) -> dict[int, dict[str, Any]]:
    assert piece.text is not None
    # Most texts lose no heading, and then the pieces need not be asked for.
    if {found for found, _ in levels(piece.text)} <= {found for found, _ in levels(new)}:
        return {}
    hidden = _Hidden(db)
    within = {hidden_id: hidden.origins[hidden_id] for hidden_id in hidden.within(piece.id)}
    return settled(within, {piece.id: piece.text}, {piece.id: new})


def _write(
    db: Session,
    piece: Piece,
    new: Checked,
    person: Person,
    losing: dict[int, dict[str, Any]],
    now: datetime,
) -> None:
    change_text(piece, new, person.id, now)
    for hidden_id, came_from in losing.items():
        db.get_one(Piece, hidden_id).came_from = came_from


def _checked(text: object) -> Checked:
    try:
        return checked(text)
    except DocumentError:
        raise ApiError(422, "bad_text") from None


# --- who has it open


def _new_token(person: Person) -> str:
    """The id is in front so that a token can be told to be this person's after the piece has
    let go of it. It proves nothing, and need not: without the rest it opens nothing that its
    sender could not open anyway."""
    return f"{person.id}.{secrets.token_urlsafe(32)}"


def _holds(piece: Piece, person: Person, token: str | None) -> bool:
    return (
        token is not None
        and piece.editor_id == person.id
        and piece.editor_hash == hash_token(token)
    )


def _idle(piece: Piece, person: Person, now: datetime) -> timedelta | None:
    """How long since the editor was heard of, or None if it does not count as open to them."""
    if piece.editor_hash is None or piece.editor_id is None or piece.editor_seen_at is None:
        return None
    idle = max(now - piece.editor_seen_at, timedelta(0))
    may_take = person.is_admin or piece.editor_id == person.id
    return idle if idle < (OPEN_FOR if may_take else OPEN_FOR_OTHERS) else None


def _make_way(piece: Piece, person: Person, take: bool, now: datetime) -> None:
    """Refuses if it is open and this person may not take it over, or has not said they want to."""
    if _idle(piece, person, now) is None:
        return
    if not take:
        raise ApiError(409, "open_elsewhere")
    if not person.is_admin and piece.editor_id != person.id:
        raise ApiError(409, "still_writing")


def _clean_device(device: str) -> str | None:
    """A label made by the browser, so it is put right and not refused."""
    kept = "".join(
        " " if char.isspace() else char
        for char in device
        if char.isspace() or unicodedata.category(char) not in ("Cc", "Cs")
    )
    return kept.strip()[:DEVICE_LENGTH].strip() or None


def _view(db: Session, piece: Piece, person: Person, now: datetime) -> PieceTextOut:
    assert piece.text is not None
    number = None
    if piece.place == Place.BODY:
        every = db.scalars(select(Piece).options(defer(Piece.text), defer(Piece.note)))
        numbers = {chapter.id: n for n, chapter in enumerate(chapters(every), start=1)}
        number = numbers.get(piece.id)
    idle = _idle(piece, person, now)
    editing = None
    if idle is not None:
        editing = EditingOut(
            device=piece.editor_device,
            name=db.scalar(select(User.display_name).where(User.id == piece.editor_id)),
            mine=piece.editor_id == person.id,
            idle_seconds=int(idle.total_seconds()),
        )
    return PieceTextOut.model_validate(
        {
            "id": piece.id,
            "kind": piece.kind,
            "place": piece.place,
            "number": number,
            "title": piece.title,
            "status": piece.status,
            "note": piece.note,
            "text": piece.text,
            "words": piece.words,
            "revision": piece.revision,
            "updated_at": piece.updated_at,
            "editing": editing,
        }
    )


def read_piece(db: Session, person: Person, piece_id: int, now: datetime) -> PieceTextOut:
    return _view(db, _find(db, piece_id, now, with_text=True), person, now)


def open_piece(
    db: Session, person: Person, piece_id: int, device: str, take: bool, now: datetime
) -> OpenedOut:
    piece = _hold(db, piece_id, now)
    _make_way(piece, person, take, now)
    token = _new_token(person)
    piece.editor_hash = hash_token(token)
    piece.editor_id = person.id
    piece.editor_device = _clean_device(device)
    piece.editor_seen_at = now
    piece.editor_saved = False
    db.flush()
    return OpenedOut(token=token, piece=_view(db, piece, person, now))


def leave(db: Session, person: Person, piece_id: int, token: str, now: datetime) -> None:
    """Lets go of the piece, if this token has it."""
    piece = _hold(db, piece_id, now, in_trash=True)
    if _holds(piece, person, token):
        # The rest stays for when the same window comes back, as one does that was only hidden.
        piece.editor_hash = None


# --- saving


def save(
    db: Session,
    person: Person,
    piece_id: int,
    token: str,
    revision: int,
    text: object,
    now: datetime,
) -> SavedOut:
    new = _checked(text)
    piece, losing = _hold_to_write(db, piece_id, new.text, now)
    if piece.editor_hash is None:
        is_theirs = token.startswith(f"{person.id}.")
    else:
        is_theirs = _holds(piece, person, token)
    if not is_theirs:
        raise ApiError(409, "moved_elsewhere")
    same = new.text == piece.text
    # The last save once more, because its answer was lost. The token may have been ended and
    # taken up again since, so what counts is who wrote what is there.
    again = same and piece.updated_by == person.id and revision == piece.revision - 1
    if revision != piece.revision and not again:
        raise ApiError(409, "changed_since")
    if piece.editor_hash is None:
        if piece.editor_id != person.id:  # someone else came and went
            piece.editor_id, piece.editor_device, piece.editor_saved = person.id, None, False
        piece.editor_hash = hash_token(token)
    piece.editor_seen_at = now
    if not same:
        _keep_replaced(db, piece, new.text, now)
        _write(db, piece, new, person, losing, now)
        piece.editor_saved = True
    return SavedOut(revision=piece.revision, words=piece.words, saved_at=piece.updated_at)


def _newest(db: Session, piece_id: int, which: ColumnElement[bool]) -> PieceVersion | None:
    """Without its text, which is loaded if it is asked for."""
    found = select(PieceVersion).options(defer(PieceVersion.text))
    found = found.where(PieceVersion.piece_id == piece_id, which)
    newest_first = found.order_by(PieceVersion.created_at.desc(), PieceVersion.id.desc())
    return db.scalars(newest_first.limit(1)).one_or_none()


def _would_lose(present: dict[str, Any], new: dict[str, Any], kept: PieceVersion) -> bool:
    """Whether much of the present text is not in that version, and this save takes from it.

    Much can arrive at once, such as an hour written offline, and then go in one save or in
    many. So what counts is how much is kept nowhere, not how much goes now.
    """
    cut = missing(present, new)
    if cut == 0:  # it was only written on
        return False
    unkept = missing(present, kept.text)
    return any(cut >= goes and unkept >= many for goes, many in KEEP_BEFORE_A_CUT)


def _keep_replaced(db: Session, piece: Piece, new: dict[str, Any], now: datetime) -> None:
    """Keeps the text that a save replaces, if it is time to, or if it would be lost."""
    assert piece.text is not None
    # Unsent words are not what the piece said, so they do not count as a version of it.
    newest = _newest(db, piece.id, PieceVersion.reason != VersionReason.UNSENT)
    if (
        piece.editor_saved
        and newest is not None
        # Not if the newest is in the future either, as after the clock was put right.
        and timedelta(0) <= now - newest.created_at <= VERSION_EVERY
        and not _would_lose(piece.text, new, newest)
    ):
        return
    writing = _newest(db, piece.id, PieceVersion.reason == VersionReason.WRITING)
    first_today = writing is None or writing.created_at.date() < now.date()
    # By whoever wrote it, which need not be who writes now.
    # The device is known if they wrote it with the token that has the piece.
    device = piece.editor_device if piece.editor_saved else None
    keep_version(db, piece, VersionReason.WRITING, piece.updated_by, now, device=device)
    if first_today:
        _thin(db, piece.id, now)


def _thin(db: Session, piece_id: int, now: datetime) -> None:
    """Of the versions from writing that are over 30 days old, leaves the last of each day.

    A day here is a UTC day, so for most people the last of a day is not quite the last before
    midnight. Only whole days are thinned. A version with a name stays.
    """
    first_kept = datetime.combine((now - KEEP_ALL_FOR).date(), time(), UTC)
    plain = (
        PieceVersion.piece_id == piece_id,
        PieceVersion.reason == VersionReason.WRITING,
        PieceVersion.name.is_(None),
        PieceVersion.created_at < first_kept,
    )
    old = select(PieceVersion.id, PieceVersion.created_at).where(*plain)
    rows = db.execute(old.order_by(PieceVersion.created_at, PieceVersion.id)).all()
    last: dict[date, int] = {created_at.date(): version_id for version_id, created_at in rows}
    drop = [version_id for version_id, _ in rows if version_id not in last.values()]
    if drop:
        db.execute(
            delete(PieceVersion).where(PieceVersion.id.in_(drop)),
            execution_options={"synchronize_session": False},
        )


# --- earlier versions

_LISTED = (
    PieceVersion.id,
    PieceVersion.piece_id,
    PieceVersion.created_at,
    User.display_name.label("by"),
    PieceVersion.words,
    PieceVersion.reason,
    PieceVersion.name,
    PieceVersion.device,
)


class _Hidden:
    """The pieces that went into others. Their versions are those of the piece they are in."""

    def __init__(self, db: Session) -> None:
        columns = (Piece.id, Piece.title, Piece.came_from)
        rows = db.execute(select(*columns).where(Piece.place == Place.TRASH)).all()
        self.origins = {row.id: row.came_from for row in rows}
        self.titles = {row.id: row.title for row in rows if "joined" in (row.came_from or {})}

    def holder(self, piece_id: int) -> int:
        return holder_of(self.origins, piece_id)

    def within(self, piece_id: int) -> list[int]:
        return [hidden_id for hidden_id in self.titles if self.holder(hidden_id) == piece_id]


def _version_rows(db: Session, hidden: _Hidden, *which: Any) -> list[VersionOut]:
    """Newest first, without their texts."""
    rows = select(*_LISTED).outerjoin(User, User.id == PieceVersion.created_by).where(*which)
    newest_first = rows.order_by(PieceVersion.created_at.desc(), PieceVersion.id.desc())
    return [
        VersionOut.model_validate(
            row._asdict() | {"from_title": hidden.titles.get(row.piece_id)},
        )
        for row in db.execute(newest_first)
    ]


def _listed(db: Session, version_id: int) -> VersionOut:
    (found,) = _version_rows(db, _Hidden(db), PieceVersion.id == version_id)
    return found


def _kept(db: Session, version_id: int) -> KeptOut:
    hidden = _Hidden(db)
    (found,) = _version_rows(db, hidden, PieceVersion.id == version_id)
    piece_id = hidden.holder(_find_version(db, version_id).piece_id)
    return KeptOut(**found.model_dump(), piece_id=piece_id)


def list_versions(db: Session, piece_id: int, now: datetime) -> list[VersionOut]:
    """Those of this piece, and of the pieces that went into it and are there still."""
    _find(db, piece_id, now)
    hidden = _Hidden(db)
    among = [piece_id, *hidden.within(piece_id)]
    return _version_rows(db, hidden, PieceVersion.piece_id.in_(among))


def _find_version(db: Session, version_id: int, *, with_text: bool = False) -> PieceVersion:
    version = db.get(
        PieceVersion, version_id, options=[] if with_text else [defer(PieceVersion.text)]
    )
    if version is None:
        not_found()
    return version


def read_version(db: Session, version_id: int, now: datetime) -> VersionTextOut:
    version = _find_version(db, version_id, with_text=True)
    holder_id = _Hidden(db).holder(version.piece_id)
    _find(db, holder_id, now)
    return VersionTextOut(
        **_listed(db, version_id).model_dump(),
        piece_id=holder_id,
        title=version.title,
        text=version.text,
    )


def name_version(db: Session, version_id: int, name: str | None, now: datetime) -> VersionOut:
    held = None
    # The piece it belongs to may change until that is held, and not after.
    while held != (holder := _Hidden(db).holder(_find_version(db, version_id).piece_id)):
        _hold(db, holder, now)
        held = holder
    version = _find_version(db, version_id)  # again: it may have been thinned meanwhile
    version.name = name
    db.flush()
    return _listed(db, version_id)


def name_present(
    db: Session, person: Person, piece_id: int, name: str, device: str | None, now: datetime
) -> KeptOut:
    piece = _hold(db, piece_id, now)
    named = select(PieceVersion.id, PieceVersion.name, PieceVersion.title).where(
        PieceVersion.piece_id == piece_id,
        PieceVersion.reason == VersionReason.NAMED,
        PieceVersion.revision == piece.revision,
    )
    for version_id, *what in db.execute(named):
        # Compared here, because to MySQL "Draft" and "draft" are the same.
        if what == [name, piece.title]:
            return _kept(db, version_id)  # sent again, because the answer was lost
    device = _clean_device(device or "")
    version = keep_version(db, piece, VersionReason.NAMED, person.id, now, name=name, device=device)
    db.flush()
    return _kept(db, version.id)


def keep_unsent(
    db: Session, person: Person, piece_id: int, text: object, device: str | None, now: datetime
) -> KeptOut:
    """Keeps words that could not be saved. The piece itself stays as it is, so it does not
    matter who has it open, whether it is in the trash, or whether it went into another."""
    new = _checked(text)
    piece = _hold_for_unsent(db, piece_id, now)
    theirs = select(PieceVersion.id).where(
        PieceVersion.piece_id == piece_id,
        PieceVersion.reason == VersionReason.UNSENT,
        PieceVersion.created_by == person.id,
        PieceVersion.words == new.words,
    )
    newest_first = theirs.order_by(PieceVersion.created_at.desc(), PieceVersion.id.desc())
    for version_id in db.scalars(newest_first.limit(SAME_UNSENT_AMONG)).all():
        text_there = select(PieceVersion.text).where(PieceVersion.id == version_id)
        if db.scalar(text_there) == new.text:
            return _kept(db, version_id)  # sent again, because the answer was lost
    device = _clean_device(device or "")
    version = keep_version(
        db, piece, VersionReason.UNSENT, person.id, now, other=new, device=device
    )
    db.flush()
    return _kept(db, version.id)


def restore(
    db: Session,
    person: Person,
    piece_id: int,
    version_id: int,
    now: datetime,
    *,
    token: str | None,
    take: bool,
    with_title: bool,
) -> RestoredOut:
    """Puts an earlier text back, and keeps the present one as a version.

    The window that asks names its token, and may go on with it from the new revision. Everyone
    else's is ended.
    """
    version = _find_version(db, version_id, with_text=True)
    if version.piece_id != piece_id:
        if _Hidden(db).holder(version.piece_id) == piece_id:
            _hold(db, piece_id, now)
            # It is only a section of this one, and would replace all of it.
            not_possible()
        not_found()
    # It was checked before it was kept.
    old, title = Checked(version.text, version.words), version.title
    piece, losing = _hold_to_write(db, piece_id, old.text, now)
    is_own = _holds(piece, person, token)
    if not is_own:
        _make_way(piece, person, take, now)
    new_title = title if with_title else piece.title
    kept = None
    if (old.text, new_title) != (piece.text, piece.title):
        kept = keep_version(db, piece, VersionReason.RESTORE, person.id, now)
        piece.title = new_title
        if old.text != piece.text:
            _write(db, piece, old, person, losing, now)
    if is_own:
        piece.editor_seen_at = now
    else:
        end_editing(piece)
    db.flush()
    return RestoredOut(
        **_view(db, piece, person, now).model_dump(),
        kept=None if kept is None else _listed(db, kept.id),
    )
