"""The uploads in the database. Every change holds the row of the upload it changes."""

import builtins
import errno
import shutil
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import Select, func, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from clcbook import uploads
from clcbook.audit import record
from clcbook.errors import ApiError
from clcbook.models import Upload, User
from clcbook.transfer.store import clean_name
from clcbook.uploads import files

# Of one that is not finished, since its last piece; of one that nothing took, since it was whole.
WAITS_FOR = timedelta(days=7)
# What has to stay free on the drive. The database may be on it too.
LEFT_FREE = 100_000_000


@dataclass(frozen=True)
class Kept:
    """A whole file. It stands at files.path_of(data_dir, sha256, extension)."""

    sha256: builtins.bytes
    extension: str
    bytes: int
    file_name: str  # only to be shown


@contextmanager
def _room() -> Iterator[None]:
    try:
        yield
    except OSError as error:
        if error.errno in (errno.ENOSPC, errno.EDQUOT):
            raise ApiError(507, "no_room") from None
        raise


def _need_room(data_dir: Path, count: int) -> None:
    if shutil.disk_usage(data_dir).free < count + LEFT_FREE:
        raise ApiError(507, "no_room")


def _held(which: Select[Upload]) -> Select[Upload]:
    """Also read as it is now, and not as it was when the transaction began."""
    return which.with_for_update().execution_options(populate_existing=True)


def _of(user: User, upload_id: int) -> Select[Upload]:
    return select(Upload).where(
        Upload.id == upload_id, Upload.created_by == user.id, Upload.given_up_at.is_(None)
    )


def look(db: Session, upload_id: int, user: User) -> Upload:
    found = db.scalars(_of(user, upload_id)).one_or_none()
    if found is None:
        raise ApiError(404, "not_found")
    return found


def hold(db: Session, upload_id: int, user: User) -> Upload:
    found = db.scalars(_held(_of(user, upload_id))).one_or_none()
    if found is None:
        raise ApiError(404, "not_found")
    return found


def received(data_dir: Path, found: Upload) -> int:
    return found.bytes if found.done_at is not None else files.received(data_dir, found.id)


def add(
    db: Session,
    data_dir: Path,
    user: User,
    purpose: str,
    file_name: str,
    size: int,
    key: str,
    now: datetime,
) -> Upload:
    """Begins one, or finds the one that was begun with this key. If that was given up it begins
    anew, as whoever asks still has the file."""
    wanted = uploads.purposes.get(purpose)
    if wanted is None:
        raise ApiError(422, "invalid_request")
    if size == 0:
        raise ApiError(422, "empty_file")
    if size > wanted.largest:
        raise ApiError(413, "too_big")
    mine = select(Upload).where(Upload.created_by == user.id, Upload.key == key)
    if db.scalars(mine).one_or_none() is None:
        _need_room(data_dir, size)
        # Another request may be adding it at this moment. This waits for that one, and then
        # leaves its row as it is.
        db.execute(
            insert(Upload)
            .values(
                key=key,
                purpose=purpose,
                file_name=clean_name(file_name, "File"),
                bytes=size,
                created_at=now,
                created_by=user.id,
            )
            .on_duplicate_key_update(key=key)
        )
    found = db.scalars(_held(mine)).one()
    if (found.purpose, found.bytes) != (purpose, size):
        raise ApiError(409, "other_file")
    if found.created_at == now:
        # This request made it. Its number can have been given out before, if the table was made
        # anew or the database alone was put back, and the file of that time may still be there.
        files.drop(data_dir, found.id)
    if found.given_up_at is not None:
        found.given_up_at = None
        found.created_at = now
        found.done_at = found.done_at and now
    return found


def receive(
    db: Session,
    data_dir: Path,
    found: Upload,
    at: int,
    chunk: bytes,
    now: datetime,
    ip: str | None,
) -> None:
    """Takes a piece of one that is held. One that was sent before may be sent again.

    With the last one it is finished. If the server stopped just before that, everything is here
    and an empty piece at the end does it.
    """
    if found.done_at is not None:
        return
    purpose = uploads.purposes.get(found.purpose)
    if purpose is None:  # it was begun by another version of the server
        raise ApiError(404, "not_found")
    here, end = files.received(data_dir, found.id), at + len(chunk)
    if end > found.bytes:
        raise ApiError(409, "wrong_place", received=here)
    if at <= here < end:
        _need_room(data_dir, end - here)
    with _room():
        size = files.append(data_dir, found.id, at, chunk)
        is_whole = size == found.bytes
        # Asked as soon as it can be told, so that nobody sends all of a file for nothing.
        if not is_whole and not at < files.BEGINNING <= size:
            return
        extension = purpose.extension_of(files.beginning(data_dir, found.id))
        if extension is None:
            _give_up(db, data_dir, found, now, found.created_by, ip)
            db.commit()  # as the refusal would undo it
            raise ApiError(422, "wrong_kind")
        if not is_whole:
            return
        # If this is not stored, everything is still here, and the same piece does it again.
        found.sha256 = files.keep(data_dir, found.id, extension)
        found.extension, found.done_at = extension, now
        record(db, "upload_done", found.created_by, ip, {"upload_id": str(found.id)})
        db.commit()
        files.drop(data_dir, found.id)


def _give_up(
    db: Session, data_dir: Path, found: Upload, now: datetime, by: int | None, ip: str | None
) -> None:
    """What was sent of it goes. A file that is kept stays, as another upload may have an equal
    one."""
    found.given_up_at = now
    record(db, "upload_given_up", by, ip, {"upload_id": str(found.id)})
    files.drop(data_dir, found.id)


def give_up(
    db: Session, data_dir: Path, upload_id: int, user: User, now: datetime, ip: str | None
) -> None:
    """Twice is as good as once."""
    mine = select(Upload).where(Upload.id == upload_id, Upload.created_by == user.id)
    found = db.scalars(_held(mine)).one_or_none()
    if found is None:
        raise ApiError(404, "not_found")
    if found.taken_at is not None:
        raise ApiError(409, "in_use")
    if found.given_up_at is None:
        _give_up(db, data_dir, found, now, user.id, ip)


def take(db: Session, upload_id: int, user: User, purpose: str) -> Kept:
    """The file of a finished upload, for the row that the caller makes in this transaction. From
    then on the upload is never given up. Twice gives the same."""
    found = hold(db, upload_id, user)
    file = _kept(found, purpose)
    found.taken_at = found.taken_at or datetime.now(UTC)
    return file


def sent(db: Session, upload_id: int, user: User, purpose: str) -> Kept:
    """The same to only look at it. If nothing takes it, it goes again."""
    return _kept(look(db, upload_id, user), purpose)


def _kept(found: Upload, purpose: str) -> Kept:
    if found.purpose != purpose:
        raise ApiError(404, "not_found")
    if found.done_at is None or found.sha256 is None or found.extension is None:
        raise ApiError(409, "not_ready")
    return Kept(found.sha256, found.extension, found.bytes, found.file_name)


def clear(db: Session, data_dir: Path, now: datetime) -> None:
    """Gives up what nobody went on with, and removes what is left of uploads that are over or, as
    after a restore, not known at all. Commits after each, so that nobody waits for long."""
    since = now - WAITS_FOR
    is_open = (Upload.given_up_at.is_(None), Upload.taken_at.is_(None))
    old = func.coalesce(Upload.done_at, Upload.created_at) < since
    ids = db.scalars(select(Upload.id).where(*is_open, old).order_by(Upload.id)).all()
    db.commit()
    for upload_id in ids:
        # One that is held just now is being sent or taken.
        still = select(Upload).where(Upload.id == upload_id, *is_open, old)
        found = db.scalars(
            still.with_for_update(skip_locked=True).execution_options(populate_existing=True)
        ).one_or_none()
        if found is not None:
            last = files.last_piece_at(data_dir, upload_id) if found.done_at is None else None
            if last is None or last < since:
                _give_up(db, data_dir, found, now, None, None)
        db.commit()
    for upload_id in sorted(files.unfinished(data_dir)):
        being_sent = select(Upload.id).where(
            Upload.id == upload_id, Upload.given_up_at.is_(None), Upload.done_at.is_(None)
        )
        # Asked again with the row held, as it may be begun anew at this moment.
        if db.scalar(being_sent) is None and db.scalar(being_sent.with_for_update()) is None:
            files.drop(data_dir, upload_id)
        db.commit()
