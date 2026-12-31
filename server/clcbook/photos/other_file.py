"""Another file for a photo, as when a better scan of it was found. It takes the place of the first
one wherever the photo stands. The first is kept, and can be used again.

No two photos have the same file. So if the better one is in the library as a photo of its own,
the two trade their files: this photo gets the better one, and the other is hidden, with the file
that is not wanted now, until that one is used again.
"""

import secrets
from collections.abc import Callable
from dataclasses import astuple, dataclass, fields, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from clcbook.audit import record
from clcbook.errors import ApiError
from clcbook.models import Photo, PhotoFile, PhotoLook, PhotoState, Piece, Place, User
from clcbook.photos import look, store
from clcbook.subjects import store as subjects
from clcbook.writing.document import photos
from clcbook.writing.hidden import is_hidden
from clcbook.writing.view import used_view


@dataclass(frozen=True)
class File:
    sha256: bytes
    extension: str
    bytes: int
    file_name: str
    width: int | None = None  # not known until it was read
    height: int | None = None


def _of(row: Photo | PhotoFile) -> File:
    return File(*(getattr(row, each.name) for each in fields(File)))


def _hold(db: Session, what: Any) -> Photo | None:
    row = select(Photo).where(what).with_for_update()
    return db.scalars(row.execution_options(populate_existing=True)).one_or_none()


def _hold_formers(db: Session, photo_id: int) -> list[PhotoFile]:
    rows = select(PhotoFile).where(PhotoFile.photo_id == photo_id).order_by(PhotoFile.id.desc())
    return list(db.scalars(rows.with_for_update().execution_options(populate_existing=True)))


def formers(db: Session, photo_id: int) -> list[tuple[PhotoFile, str | None]]:
    """Those that it had before, the last one first, each with the name of who replaced it."""
    store.find(db, photo_id)
    rows = select(PhotoFile, User.display_name).outerjoin(User, User.id == PhotoFile.replaced_by)
    of_it = rows.where(PhotoFile.photo_id == photo_id).order_by(PhotoFile.id.desc())
    return [(former, by) for former, by in db.execute(of_it)]


def one_of(former_id: int) -> Callable[[list[PhotoFile]], File]:
    def find(formers: list[PhotoFile]) -> File:
        for former in formers:
            if former.id == former_id:
                return _of(former)
        raise ApiError(404, "not_found")

    return find


def that_of(db: Session, photo_id: int) -> File:
    return _of(store.find(db, photo_id))


def use(
    db: Session,
    photo_id: int,
    wanted: Callable[[list[PhotoFile]], File],
    user_id: int,
    ip: str | None,
    now: datetime,
    *,
    agreed: bool,
) -> Photo:
    """Gives the photo one of its former files, or a new one. What is written about it stays.

    `agreed`: also if that hides the photo that has this file. The file must have been looked at,
    so nobody's photo gets one that cannot be shown, or that nobody has seen beside the other.
    """
    photo = _hold(db, Photo.id == photo_id)
    if photo is None:
        raise ApiError(404, "not_found")
    if photo.removed_at is not None:
        raise ApiError(409, "photo_removed")
    its = _hold_formers(db, photo_id)
    file, before = wanted(its), _of(photo)
    if file.sha256 == before.sha256:
        return photo
    former = next((one for one in its if one.sha256 == file.sha256), None)
    other, hides, goes_there = _hold(db, Photo.sha256 == file.sha256), None, before
    if other is not None and former is not None and former.hidden_photo_id == other.id:
        goes_there = _own_file(db, photo, other)
        other.removed_at = None
    elif other is not None:
        _may_go(db, other)
        if other.removed_at is None:
            if not agreed:
                raise ApiError(409, "file_is_photo", photo_id=other.id)
            hides, other.removed_at = other.id, now
            _fill(db, photo, other, user_id, now)
        _keep(db, other, user_id, now)
    seen = look.of(db, file.sha256)
    if seen is None or seen.state == PhotoState.WAITS:
        raise ApiError(409, "file_not_seen")
    if seen.state == PhotoState.FAULTY:
        raise ApiError(409, seen.problem or "photo_damaged")
    is_new = file.width is None
    _keep(db, photo, user_id, now, hides)
    if other is not None:
        file = _of(other)  # which may have been read since
        # No two may have the same at any moment, not even within this change.
        other.sha256 = secrets.token_bytes(32)
        db.flush()
    _give(db, photo, file)
    if other is not None:
        _give(db, other, goes_there)
    if is_new and seen.width and seen.height:
        said = seen.said or {"caption": [], "credit": "", "taken": None}
        store.copies_made(db, photo.id, file.sha256, seen.width, seen.height, said, now)
    store.ask_for_copies(db, user_id, now)
    record(db, "photo_file_changed", user_id, ip, {"photo_id": str(photo_id)})
    return photo


def about(
    db: Session, data_dir: Path, photo_id: int, file: File, user_id: int
) -> tuple[PhotoLook, int | None]:
    """What is known of the file before the photo gets it, and the photo that would be hidden for
    it. An ApiError if it cannot have it at all."""
    photo = store.find(db, photo_id)
    if photo.removed_at is not None:
        raise ApiError(409, "photo_removed")
    if photo.sha256 == file.sha256:
        raise ApiError(409, "file_there")
    hides = None
    other = db.scalars(select(Photo).where(Photo.sha256 == file.sha256)).one_or_none()
    trade = (PhotoFile.photo_id == photo_id, PhotoFile.sha256 == file.sha256)
    given_back = db.scalar(select(PhotoFile.hidden_photo_id).where(*trade))
    if other is not None and given_back != other.id:
        _may_go(db, other)
        hides = other.id if other.removed_at is None else None
    now = datetime.now(UTC)
    return look.ask(db, data_dir, file.sha256, file.extension, user_id, now), hides


def _may_go(db: Session, other: Photo) -> None:
    """Not where a text shows it, or will once its chapter comes back."""
    if other.id in used_view(db):
        raise ApiError(409, "file_in_book", photo_id=other.id)
    trash = db.scalars(select(Piece).where(Piece.place == Place.TRASH))
    # What went into another piece is in the text of that one, if it still is.
    texts = [piece.text for piece in trash if piece.text and not is_hidden(piece)]
    if any(one.photo_id == other.id for text in texts for one in photos(text)):
        raise ApiError(409, "file_in_trash", photo_id=other.id)


def _own_file(db: Session, photo: Photo, other: Photo) -> File:
    """What the other had before the two traded, for it to have again."""
    row = next(iter(_hold_formers(db, other.id)), None)
    if row is None:
        return _of(photo)
    has_it = _hold(db, Photo.sha256 == row.sha256)
    if has_it is not None and has_it.id != photo.id:
        raise ApiError(409, "file_elsewhere", photo_id=has_it.id)
    db.delete(row)
    return _of(photo) if has_it is not None else _of(row)


def _keep(db: Session, photo: Photo, user_id: int, now: datetime, hides: int | None = None) -> None:
    """Its file goes to those that it had before."""
    db.add(
        PhotoFile(
            **{each.name: getattr(photo, each.name) for each in fields(File)},
            **{"photo_id": photo.id, "hidden_photo_id": hides},
            **{"replaced_at": now, "replaced_by": user_id},
        )
    )


def _give(db: Session, photo: Photo, file: File) -> None:
    for name, value in zip((each.name for each in fields(File)), astuple(file), strict=True):
        setattr(photo, name, value)
    db.flush()
    # It is not a former one any more, also if it comes back by way of another photo.
    its = PhotoFile.photo_id == photo.id
    db.execute(delete(PhotoFile).where(its, PhotoFile.sha256 == file.sha256))
    # If it was read before, its copies are there, or are made again when somebody misses them.
    store.begin_anew(photo)
    if file.width is not None:
        photo.state = PhotoState.READY
    db.flush()


def _fill(db: Session, photo: Photo, other: Photo, user_id: int, now: datetime) -> None:
    """What is written about the one that is hidden goes where nothing is."""
    ends = subjects.ends(db)
    chosen = store.chosen_people(db, photo.id)
    has = store.content_of(photo, chosen, {})
    more = store.content_of(other, store.chosen_people(db, other.id), {})
    there = store.followed(chosen, ends)
    people = [*chosen, *(one for one in more.people if ends.get(one, one) not in there)]
    content = replace(
        more, **{name: value for name, value in vars(has).items() if value or name == "people"}
    )
    content = replace(content, people=people[: store.MOST_PEOPLE])
    if content != has:
        store.change(db, photo, chosen, content, user_id, now)
