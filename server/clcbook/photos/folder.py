"""Photos that somebody copied into DATA_DIR/incoming/, as whoever has thousands of them does.

The worker copies each into the storage of all large files, and from there on it is a photo like
one that was sent. The files in the folder are only read. Which were taken in is kept with the size
and the time of each, so that the next run need not read them again.

One run is done by several jobs, one after another, so that other work comes in between. What is
done is stored about every second. So nothing is lost if the worker is stopped.
"""

import builtins
import errno
import hashlib
import io
import logging
import os
import re
import secrets
import shutil
import stat
import string
import time
from collections.abc import Callable, Iterator
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import func, select, update
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from clcbook.exports import jobs
from clcbook.exports.worker import JobFailed, Running
from clcbook.models import (
    FolderFile,
    FolderResult,
    FolderRun,
    Job,
    JobState,
    Photo,
    PhotoFile,
    User,
)
from clcbook.photos import PHOTO_FOLDER, kinds, store
from clcbook.transfer.store import NAME_LENGTH, clean_name
from clcbook.uploads import files as uploads
from clcbook.uploads.store import LEFT_FREE, Kept

# A turn ends after so long, or so many. Then the copies of what is new are made, and the next goes
# on behind all that wait. An export waits for one file only.
TURN_SECONDS, TURN_FILES = 60.0, 200
# How often what is done is stored.
STORE_SECONDS = 1.0
# A file that was written less than this ago may still be written.
QUIET_SECONDS = 5.0
MOST_TROUBLES = 200  # that are listed. All of them are counted.
_COPIES = 600_000  # about what the two smaller copies of a photo take
_PIECE = 4 * 1024 * 1024
_NAME = 1000
_ENDINGS = re.compile(
    rb"\.(jpe?g|jpe|jfif|png|gif|tiff?|webp|hei[cf]|avif|bmp|dng|nef|cr2|arw|orf|pef)",
    re.IGNORECASE,
)
# What a server or a computer puts beside the files: small copies, and what was deleted.
_NOT_OURS = frozenset({b"@eadir", b"#recycle", b"$recycle.bin", b"system volume information"})
_KEY_LETTERS = string.ascii_lowercase + string.digits
_GOOD = (FolderResult.NEW, FolderResult.THERE)
_log = logging.getLogger("clcbook")


@dataclass(frozen=True)
class Found:
    """A file in the folder as it was when it was looked for."""

    path: bytes  # within the folder. On the drive a name is bytes, and not always text
    bytes: int
    changed_ns: int
    is_closed: bool = False  # a folder into which nobody may look

    @property
    def key(self) -> builtins.bytes:
        return hashlib.sha256(self.path).digest()


@dataclass(frozen=True)
class _Known:
    """What is stored of a file."""

    bytes: int
    changed_ns: int
    result: FolderResult
    run_id: int
    is_kept: bool  # its photo has it, or had it until it got a better one

    def is_same(self, found: Found) -> bool:
        return (self.bytes, self.changed_ns) == (found.bytes, found.changed_ns)


@dataclass
class _Sorted:
    taken: list[Found] = field(default_factory=list)  # before, and still the same
    others: list[Found] = field(default_factory=list)  # no photos
    new: list[Found] = field(default_factory=list)


@dataclass(frozen=True)
class _Copied:
    """What became of a file: kept, or a problem, or neither if it is no photo."""

    found: Found
    kept: Kept | None = None
    problem: str | None = None


@dataclass(frozen=True)
class Standing:
    """What stands in the folder, and what it would take to take it in."""

    folder: str  # on the server itself
    photos: int
    new: int
    bytes: int  # of those that are new
    needed: int
    free: int
    fits: bool


@dataclass(frozen=True)
class Trouble:
    name: str
    problem: str


@dataclass(frozen=True)
class Progress:
    state: str  # running, ended, stopped, or failed
    problem: str | None  # why it failed
    files: int | None  # None until they were counted
    done: int
    new: int
    there: int
    not_taken: int
    troubles: list[Trouble]
    started_at: datetime


# --- the folder


def _folder(data_dir: Path) -> Path:
    return data_dir / "incoming"


def make_folder(data_dir: Path) -> None:
    """If it is missing. Whoever copies into it may belong only to the same group."""
    path = _folder(data_dir)
    try:
        path.mkdir()
        path.chmod(0o770)
    except FileExistsError:
        pass
    except OSError as error:  # the book works without it
        _log.warning("The folder for photos could not be made: %s", type(error).__name__)


def _look(data_dir: Path) -> list[Found]:
    """Every file in it and in the folders inside it, in the order of their names. No link is
    followed: it could lead anywhere on the server."""
    make_folder(data_dir)
    root = os.fsencode(_folder(data_dir))
    found: list[Found] = []
    folders = [b""]
    while folders:
        within = folders.pop()
        inside = []
        try:
            with os.scandir(os.path.join(root, within) if within else root) as entries:
                for entry in entries:
                    if entry.name.startswith(b".") or entry.name.lower() in _NOT_OURS:
                        continue
                    path = os.path.join(within, entry.name)
                    if entry.is_dir(follow_symlinks=False):
                        inside.append(path)
                    elif entry.is_file(follow_symlinks=False):
                        with suppress(FileNotFoundError):  # it is gone since
                            its = entry.stat(follow_symlinks=False)
                            found.append(Found(path, its.st_size, its.st_mtime_ns))
        except FileNotFoundError, NotADirectoryError:
            continue
        except OSError:
            found.append(Found(within, 0, 0, is_closed=True))
        folders += sorted(inside, reverse=True)
    return sorted(found, key=lambda one: one.path)


def _open(data_dir: Path, found: Found) -> io.BufferedReader:
    path = os.path.join(os.fsencode(_folder(data_dir)), found.path)
    # Without waiting, as something else may have its name by now.
    handle = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    # Opened by its number, but called by its name.
    return open(path, "rb", opener=lambda *_: handle)


def _known(db: Session, data_dir: Path) -> dict[bytes, _Known]:
    # A photo can have been given another file since. The size tells which is that of the folder.
    files: dict[int, list[tuple[builtins.bytes, str, int]]] = {}
    now = select(Photo.id, Photo.sha256, Photo.extension, Photo.bytes)
    former = select(PhotoFile.photo_id, PhotoFile.sha256, PhotoFile.extension, PhotoFile.bytes)
    every = [*db.execute(now), *db.execute(former)]
    for photo_id, sha256, extension, size in every:
        files.setdefault(photo_id, []).append((sha256, extension, size))
    rows = db.execute(
        select(
            *(FolderFile.path_sha256, FolderFile.bytes, FolderFile.changed_ns, FolderFile.result),
            *(FolderFile.run_id, FolderFile.photo_id),
        )
    )

    def is_there(sha256: builtins.bytes, extension: str, size: int) -> bool:
        try:
            return uploads.path_of(data_dir, sha256, extension).stat().st_size == size
        except OSError:
            return False

    def is_kept(photo_id: int | None, size: int) -> bool:
        its = [] if photo_id is None else [one for one in files[photo_id] if one[2] == size]
        return bool(its) and all(is_there(*one) for one in its)

    return {
        row.path_sha256: _Known(
            row.bytes, row.changed_ns, row.result, row.run_id, is_kept(row.photo_id, row.bytes)
        )
        for row in rows
    }


def _sort(
    data_dir: Path,
    all_found: list[Found],
    known: dict[bytes, _Known],
    go_on: Callable[[], None] = lambda: None,
) -> _Sorted:
    """What has the ending of a photo is taken for one until it is opened. Of the others the first
    bytes are read, once."""
    of = _Sorted()
    for found in all_found:
        before = known.get(found.key)
        if before is not None and not before.is_same(found):
            before = None
        if before is not None and before.result in _GOOD and before.is_kept:
            of.taken.append(found)
        elif before is not None and before.result == FolderResult.OTHER:
            of.others.append(found)
        elif found.is_closed or _has_ending(found):
            of.new.append(found)
        else:
            go_on()
            (of.new if _begins_as_one(data_dir, found) else of.others).append(found)
    return of


def _has_ending(found: Found) -> bool:
    return _ENDINGS.fullmatch(os.path.splitext(found.path)[1]) is not None


def _begins_as_one(data_dir: Path, found: Found) -> bool:
    try:
        with _open(data_dir, found) as file:
            return kinds.extension_of(file.read(uploads.BEGINNING)) is not None
    except OSError:
        return False


def _shown(path: bytes, most: int) -> str:
    """Its name with those of its folders. If that is too long, the end of it."""
    try:
        words = path.decode()
    except UnicodeDecodeError:  # from an old computer
        words = path.decode("cp1252", errors="replace")
    name = "/".join(clean_name(part, "_") for part in (words or "incoming").split("/"))
    return name if len(name) <= most else "…" + name[1 - most :]


def standing(db: Session, data_dir: Path, folder: str) -> Standing:
    of = _sort(data_dir, _look(data_dir), _known(db, data_dir))
    new = [found for found in of.new if not found.is_closed]
    size = sum(found.bytes for found in new)
    needed = size + _COPIES * len(new)
    free = max(0, shutil.disk_usage(data_dir).free - LEFT_FREE)
    return Standing(
        folder=folder,
        photos=len(of.taken) + len(new),
        new=len(new),
        bytes=size,
        needed=needed,
        free=free,
        fits=needed <= free,
    )


# --- a run


def _last(db: Session) -> FolderRun | None:
    return db.scalars(select(FolderRun).order_by(FolderRun.id.desc()).limit(1)).one_or_none()


def _last_held(db: Session) -> FolderRun | None:
    """Nobody else begins one or stops it until this commits. There may be no run to hold, but
    there is always a first user."""
    db.execute(select(User.id).order_by(User.id).limit(1).with_for_update()).all()
    rows = select(FolderRun).order_by(FolderRun.id.desc()).limit(1).with_for_update()
    return db.scalars(rows.execution_options(populate_existing=True)).one_or_none()


def _state(db: Session, run: FolderRun) -> tuple[str, str | None]:
    if run.ended_at is not None:
        return ("stopped" if run.stopped else "ended"), None
    job = None if run.job_id is None else db.get(Job, run.job_id, populate_existing=True)
    if job is None:
        return "failed", "server_error"
    return ("failed", job.error) if job.state == JobState.FAILED else ("running", None)


def progress(db: Session) -> Progress | None:
    """Of the last run. None if there never was one."""
    run = _last(db)
    if run is None:
        return None
    rows = (
        select(FolderFile.result, func.count())
        .where(FolderFile.run_id == run.id)
        .group_by(FolderFile.result)
    )
    counts = {result: count for result, count in db.execute(rows)}
    new, there, not_taken = (
        counts.get(one, 0) for one in (FolderResult.NEW, FolderResult.THERE, FolderResult.TROUBLE)
    )
    troubles = (
        select(FolderFile.name, FolderFile.problem)
        .where(FolderFile.run_id == run.id, FolderFile.result == FolderResult.TROUBLE)
        .order_by(FolderFile.name)
        .limit(MOST_TROUBLES)
    )
    state, problem = _state(db, run)
    return Progress(
        state=state,
        problem=problem,
        files=run.files,
        done=new + there + not_taken,
        new=new,
        there=there,
        not_taken=not_taken,
        troubles=[Trouble(name, why or "server_error") for name, why in db.execute(troubles)],
        started_at=run.started_at,
    )


def start(db: Session, user_id: int, now: datetime) -> None:
    """Unless one is going on."""
    last = _last_held(db)
    if last is not None and _state(db, last)[0] == "running":
        return
    jobs.forget_ended(db, PHOTO_FOLDER)
    job = jobs.add(db, PHOTO_FOLDER, user_id, now)
    db.add(FolderRun(job_id=job.id, started_at=now, started_by=user_id, stopped=False))
    db.flush()


def stop(db: Session, now: datetime) -> None:
    """What was taken in by then stays."""
    last = _last_held(db)
    if last is not None and _state(db, last)[0] == "running":
        last.ended_at, last.stopped = now, True
        db.flush()


# --- the worker's part


def take_in(running: Running) -> None:
    """One turn."""
    data_dir = running.data_dir
    with running.reading() as db:
        run = db.scalars(select(FolderRun).where(FolderRun.job_id == running.job_id)).one_or_none()
        if run is None or run.ended_at is not None:
            return
        run_id, user_id = run.id, run.started_by
        known = _known(db, data_dir)
    uploads.clear_scratch(data_dir)
    of = _sort(data_dir, _look(data_dir), known, running.go_on)

    def is_done(found: Found) -> bool:
        before = known.get(found.key)
        return before is not None and before.run_id == run_id and before.is_same(found)

    left = [found for found in of.new if not is_done(found)]
    now_ns = time.time_ns()
    left.sort(key=lambda found: _quiet_in(found, now_ns) > 0)  # those that have to be waited for
    with running.writing() as db:
        ids = [found.key for found in of.taken if not is_done(found)]
        for at in range(0, len(ids), 500):
            those = FolderFile.path_sha256.in_(ids[at : at + 500])
            its = {"run_id": run_id, "result": FolderResult.THERE}
            db.execute(update(FolderFile).where(those).values(**its))
        for found in of.others:
            if found.key not in known or not known[found.key].is_same(found):
                _store(db, _Copied(found), run_id, user_id)
        files = len(of.taken) + len(of.new)
        db.execute(update(FolderRun).where(FolderRun.id == run_id).values(files=files))

    done: list[_Copied] = []
    began = stored = time.monotonic()
    count, may_go_on = 0, True
    for found in left:
        _wait_until_quiet(running, found)
        if not found.is_closed and not _has_room(data_dir, found):
            _store_all(running, done, run_id, user_id)
            raise JobFailed("no_room")
        done.append(_copied(running, found))
        count += 1
        now = time.monotonic()
        if now - stored >= STORE_SECONDS or count >= TURN_FILES:
            may_go_on = _store_all(running, done, run_id, user_id)
            done, stored = [], now
            if not may_go_on or now - began >= TURN_SECONDS or count >= TURN_FILES:
                break
    if done:
        _store_all(running, done, run_id, user_id)

    def end(db: Session) -> None:
        run = _last_held(db)
        now = datetime.now(UTC)
        if run is not None and run.id == run_id and run.ended_at is None:
            if count < len(left):
                run.job_id = jobs.add(db, PHOTO_FOLDER, user_id, now).id
            else:
                run.ended_at = now
            db.flush()
        jobs.forget_ended(db, PHOTO_FOLDER)

    running.finish(end)


def _store_all(running: Running, done: list[_Copied], run_id: int, user_id: int | None) -> bool:
    """Whether this turn may go on."""
    with running.writing() as db:
        for one in done:
            _store(db, one, run_id, user_id)
        ended_at = db.scalar(select(FolderRun.ended_at).where(FolderRun.id == run_id))
        return ended_at is None and not jobs.exports_wait(db)


def _store(db: Session, one: _Copied, run_id: int, user_id: int | None) -> None:
    found, photo_id = one.found, None
    result = FolderResult.OTHER if one.problem is None else FolderResult.TROUBLE
    if one.kept is not None:
        key = "".join(secrets.choice(_KEY_LETTERS) for _ in range(12))
        photo, was_there = store.add(db, key, one.kept, user_id, datetime.now(UTC))
        photo_id = photo.id
        result = FolderResult.THERE if was_there else FolderResult.NEW
    values = {
        "name": _shown(found.path, _NAME),
        "bytes": found.bytes,
        "changed_ns": found.changed_ns,
        "result": result,
        "problem": one.problem,
        "photo_id": photo_id,
        "run_id": run_id,
    }
    row = insert(FolderFile).values(path_sha256=found.key, **values)
    db.execute(row.on_duplicate_key_update(**values))


def _has_room(data_dir: Path, found: Found) -> bool:
    return shutil.disk_usage(data_dir).free >= found.bytes + LEFT_FREE


def _quiet_in(found: Found, now_ns: int) -> float:
    """For how many seconds it may still be written, as far as its time tells. That can also be in
    the future, if the clock of a camera was wrong."""
    age = (now_ns - found.changed_ns) / 1e9
    return QUIET_SECONDS - age if 0 <= age < QUIET_SECONDS else 0


def _wait_until_quiet(running: Running, found: Found) -> None:
    while (left := _quiet_in(found, time.time_ns())) > 0:
        running.go_on()
        time.sleep(min(left, 0.25))


def _pieces(file: io.BufferedReader) -> Iterator[bytes]:
    while piece := file.read(_PIECE):
        yield piece


def _copied(running: Running, found: Found) -> _Copied:
    """Copies it into the storage. Its content is not looked at but for its first bytes."""
    if found.is_closed:
        return _Copied(found, problem="not_allowed_to_read")
    running.go_on()
    try:
        file = _open(running.data_dir, found)
    except FileNotFoundError:
        return _Copied(found, problem="still_copied")  # or it was moved away meanwhile
    except PermissionError:
        return _Copied(found, problem="not_allowed_to_read")
    except OSError as error:
        is_link = error.errno in (errno.ELOOP, errno.ENXIO)
        return _Copied(found, problem=None if is_link else "photo_not_read")
    with file:
        return _copy(running, found, file)


def _copy(running: Running, found: Found, file: io.BufferedReader) -> _Copied:
    def is_as_found() -> bool:
        its = os.fstat(file.fileno())
        return (its.st_size, its.st_mtime_ns) == (found.bytes, found.changed_ns)

    if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
        return _Copied(found)
    if not is_as_found():
        return _Copied(found, problem="still_copied")
    if found.bytes == 0:
        return _Copied(found, problem="empty_file")
    try:
        extension = kinds.extension_of(file.read(uploads.BEGINNING))
        file.seek(0)
    except OSError:
        return _Copied(found, problem="photo_not_read")
    if extension is None:
        return _Copied(found, problem="wrong_kind" if _has_ending(found) else None)
    if found.bytes > kinds.LARGEST:
        return _Copied(found, problem="too_big")
    path = uploads.scratch(running.data_dir)
    sha256, size = hashlib.sha256(), 0
    pieces = _pieces(file)
    try:
        with path.open("wb") as copy:
            while True:
                try:
                    piece = next(pieces, b"")
                except OSError:
                    return _Copied(found, problem="photo_not_read")
                if not piece:
                    break
                sha256.update(piece)
                size += len(piece)
                copy.write(piece)
                running.go_on()
            copy.flush()
            os.fsync(copy.fileno())
        if size != found.bytes or not is_as_found():
            return _Copied(found, problem="still_copied")
        uploads.keep_copy(running.data_dir, path, sha256.digest(), size, extension)
    except OSError as error:
        if error.errno in (errno.ENOSPC, errno.EDQUOT):
            raise JobFailed("no_room") from None
        raise
    finally:
        path.unlink(missing_ok=True)
    name = _shown(found.path, NAME_LENGTH)
    return _Copied(found, Kept(sha256.digest(), extension, size, name))
