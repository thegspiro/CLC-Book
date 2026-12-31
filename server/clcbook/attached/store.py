"""The files of the sources, and their words, in the database.

Every change of a file or of its words holds the row of the file. What is asked for in a source
that was removed is answered as always: its footnotes are still there.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path, PurePath
from typing import NoReturn

from sqlalchemy import func, insert, select, update
from sqlalchemy.orm import Session

from clcbook.attached import READ_SCANS, READ_TEXT, kinds, transcripts
from clcbook.attached.folding import sought
from clcbook.attached.purposes import PURPOSES
from clcbook.attached.words import ReadingError, clean
from clcbook.audit import record
from clcbook.errors import ApiError
from clcbook.exports import jobs
from clcbook.models import Job, JobState, Source, SourceFile, SourcePart, User
from clcbook.uploads import files as kept_files
from clcbook.uploads import store as uploads

# In a page that somebody corrects. A page of a newspaper has 10,000.
MOST_LETTERS = 60_000
MOST_IN_FILE = 14_000_000  # bytes: one statement carries it, see reading.py
_AT_ONCE = 1_000


@dataclass(frozen=True)
class Part:
    words: str
    starts_ms: int | None = None
    ends_ms: int | None = None
    is_scan: bool = False


@dataclass(frozen=True)
class State:
    """How far it is with a file. `waiting` is how many scanned pages are still to be read, and
    `failed` how many could not be."""

    is_ready: bool
    error: str | None
    parts: int
    waiting: int
    failed: int


def _not_found() -> NoReturn:
    raise ApiError(404, "not_found")


def path_of(data_dir: Path, file: SourceFile) -> Path:
    return kept_files.path_of(data_dir, file.sha256, file.extension)


def get(db: Session, file_id: int) -> SourceFile:
    return db.get(SourceFile, file_id) or _not_found()


def hold(db: Session, file_id: int) -> SourceFile:
    row = select(SourceFile).where(SourceFile.id == file_id).with_for_update()
    found = db.scalars(row.execution_options(populate_existing=True)).one_or_none()
    return found or _not_found()


def every(db: Session) -> list[SourceFile]:
    return list(db.scalars(select(SourceFile).order_by(SourceFile.id)))


def states(db: Session, files: Iterable[SourceFile]) -> dict[int, State]:
    files = list(files)
    ids = [file.id for file in files]
    counts = {
        file_id: (parts, int(waiting), int(failed))
        for file_id, parts, waiting, failed in db.execute(
            select(
                SourcePart.file_id,
                func.count(),
                func.coalesce(func.sum(SourcePart.scan == "waiting"), 0),
                func.coalesce(func.sum(SourcePart.scan == "failed"), 0),
            )
            .where(SourcePart.file_id.in_(ids))
            .group_by(SourcePart.file_id)
        )
    }
    asked = [file.job_id for file in files if file.job_id is not None]
    ended = {
        # One that is done has put another in its place, or came to nothing.
        job.id: None
        if job.state in (JobState.WAITING, JobState.RUNNING)
        else job.error or "server_error"
        for job in db.scalars(select(Job).where(Job.id.in_(asked)))
    }
    result = {}
    for file in files:
        parts, waiting, failed = counts.get(file.id, (0, 0, 0))
        is_ready = file.read_at is not None or file.kind == "recording"
        error = None
        if not is_ready or waiting:
            # A job that is not there any more, as after a restore, does nothing either.
            gone = file.job_id is None or file.job_id not in ended
            error = "server_error" if gone else ended[file.job_id or 0]
        result[file.id] = State(is_ready, error, parts, waiting, failed)
    return result


# --- attaching


@dataclass(frozen=True)
class New:
    key: str
    source_id: int
    kind: kinds.Kind
    upload_id: int
    recording_id: int | None


def attach(db: Session, data_dir: Path, new: New, user: User, now: datetime) -> SourceFile:
    """Attaches it, or finds what was attached with this key."""
    # The row of the source is held, so that of two files one sees the other.
    source = db.scalars(
        select(Source).where(Source.id == new.source_id).with_for_update()
    ).one_or_none()
    if source is None:
        _not_found()
    made = select(SourceFile).where(SourceFile.made_key == new.key)
    found = db.scalars(made.with_for_update()).one_or_none()
    if found is not None:
        return found
    if source.removed_at is not None:
        raise ApiError(409, "source_removed")
    kept = uploads.take(db, new.upload_id, user, PURPOSES[new.kind].name)
    file = SourceFile(
        made_key=new.key,
        source_id=source.id,
        kind=new.kind,
        file_name=kept.file_name,
        extension=kept.extension,
        sha256=kept.sha256,
        bytes=kept.bytes,
        first_page=1,
        has_pages=False,
        created_at=now,
        created_by=user.id,
    )
    beside = list(
        db.scalars(
            select(SourceFile)
            .where(SourceFile.source_id == source.id, SourceFile.removed_at.is_(None))
            .order_by(SourceFile.id)
            # Or it would be as it was when the request began, before the other one was attached.
            .with_for_update()
        )
    )
    if new.kind == "transcript":
        file.recording_id = _recording_for(beside, file, new.recording_id)
    db.add(file)
    db.flush()
    if new.kind == "recording" and (transcript := _transcript_for(beside, file)):
        transcript.recording_id = file.id
    elif new.kind == "transcript":
        try:
            lines = transcripts.read(path_of(data_dir, file).read_bytes())
            fill(db, file, [Part(line.words, line.starts_ms, line.ends_ms) for line in lines], now)
        except ReadingError as error:
            raise ApiError(422, error.code) from None
    elif new.kind == "text":
        file.job_id = jobs.add(db, READ_TEXT, user.id, now).id
    db.flush()
    return file


def _stem(file: SourceFile) -> str:
    return PurePath(file.file_name).stem.casefold()


def _best(ones: list[SourceFile], file: SourceFile) -> SourceFile | None:
    """The one with the same name, or the only one that there is."""
    named = [one for one in ones if _stem(one) == _stem(file)]
    if len(named) == 1:
        return named[0]
    return ones[0] if len(ones) == 1 else None


def _has_transcript(beside: list[SourceFile], recording_id: int, but: int | None = None) -> bool:
    return any(one.recording_id == recording_id and one.id != but for one in beside)


def _recording_for(beside: list[SourceFile], file: SourceFile, wanted: int | None) -> int | None:
    recordings = [one for one in beside if one.kind == "recording"]
    if wanted is not None:
        if wanted not in [one.id for one in recordings]:
            raise ApiError(409, "recording_removed")
        if _has_transcript(beside, wanted):
            raise ApiError(409, "has_transcript")
        return wanted
    best = _best([one for one in recordings if not _has_transcript(beside, one.id)], file)
    return best.id if best else None


def _transcript_for(beside: list[SourceFile], file: SourceFile) -> SourceFile | None:
    there = {one.id for one in beside}
    alone = [one for one in beside if one.kind == "transcript" and one.recording_id not in there]
    return _best(alone, file)


# --- its words


def fill(db: Session, file: SourceFile, parts: list[Part], now: datetime) -> None:
    """Stores what was read in it, once."""
    rows = []
    folded = []
    begins = 0
    for n, part in enumerate(parts):
        found = sought(part.words)
        rows.append(
            {
                "file_id": file.id,
                "n": n,
                "begins": begins,
                "starts_ms": part.starts_ms,
                "ends_ms": part.ends_ms,
                "words": part.words,
                "scan": "waiting" if part.is_scan else None,
            }
        )
        folded.append(found)
        begins += len(found) + 1
    whole = " ".join(folded)
    if len(whole.encode()) > MOST_IN_FILE:
        raise ReadingError("too_long")
    for at in range(0, len(rows), _AT_ONCE):
        db.execute(insert(SourcePart), rows[at : at + _AT_ONCE])
    file.sought = whole
    file.read_at = now
    db.flush()


def put_words(db: Session, file: SourceFile, part: SourcePart, words: str) -> None:
    """Other words in this part. The row of the file is held."""
    before, after = sought(part.words), sought(words)
    part.words = words
    if before == after:
        return
    # Not MySQL's INSERT(): it leaves out what goes at the very end, which is where an empty last
    # page is. MySQL counts the characters of a text from 1.
    rest = func.substring(SourceFile.sought, part.begins + len(before) + 1)
    spliced = func.concat(func.left(SourceFile.sought, part.begins), after, rest)
    db.execute(
        update(SourceFile)
        .where(SourceFile.id == file.id)
        .values(sought=spliced)
        .execution_options(synchronize_session=False)
    )
    if len(after) != len(before):
        db.execute(
            update(SourcePart)
            .where(SourcePart.file_id == file.id, SourcePart.n > part.n)
            .values(begins=SourcePart.begins + len(after) - len(before))
            .execution_options(synchronize_session=False)
        )


def part_of(db: Session, file: SourceFile, n: int) -> SourcePart:
    row = select(SourcePart).where(SourcePart.file_id == file.id, SourcePart.n == n)
    found = db.scalars(row.with_for_update().execution_options(populate_existing=True))
    return found.one_or_none() or _not_found()


def correct(
    db: Session, file_id: int, n: int, before: str, words: str, user_id: int, now: datetime
) -> SourcePart:
    """Puts these words in the place of those that the person saw."""
    file = hold(db, file_id)
    if file.removed_at is not None:
        raise ApiError(409, "file_removed")
    part = part_of(db, file, n)
    words = clean(words)
    if file.kind == "transcript":
        words = " ".join(words.split())
    if len(words) > MOST_LETTERS:
        raise ApiError(413, "too_large")
    if part.words == words:
        return part  # also when the answer to the first try was lost
    if part.words != before:
        raise ApiError(409, "words_changed")
    if part.was is None:
        part.was = part.words
    put_words(db, file, part, words)
    if part.was == words:
        part.was = None
    if part.scan is not None:
        part.scan = "read"  # by a person, who does it better
    part.updated_at, part.updated_by = now, user_id
    db.flush()
    return part


def parts(db: Session, file_id: int, first: int, count: int) -> list[SourcePart]:
    get(db, file_id)
    rows = (
        select(SourcePart)
        .where(SourcePart.file_id == file_id, SourcePart.n >= first)
        .order_by(SourcePart.n)
        .limit(count)
    )
    return list(db.scalars(rows))


# --- what is known of a file


def change(db: Session, file_id: int, first_page: int, recording_id: int | None) -> SourceFile:
    file = hold(db, file_id)
    if file.removed_at is not None:
        raise ApiError(409, "file_removed")
    if file.kind == "transcript" and recording_id != file.recording_id:
        if recording_id is not None:
            _check_recording(db, file, recording_id)
        file.recording_id = recording_id
    file.first_page = first_page
    return file


def _check_recording(db: Session, file: SourceFile, recording_id: int) -> None:
    # The row of the source, as when something is attached.
    db.execute(select(Source.id).where(Source.id == file.source_id).with_for_update())
    beside = list(
        db.scalars(
            select(SourceFile)
            .where(SourceFile.source_id == file.source_id, SourceFile.removed_at.is_(None))
            .with_for_update()
        )
    )
    if recording_id not in [one.id for one in beside if one.kind == "recording"]:
        _not_found()
    if _has_transcript(beside, recording_id, but=file.id):
        raise ApiError(409, "has_transcript")


def set_removed(
    db: Session, file_id: int, removed: bool, user_id: int, ip: str | None, now: datetime
) -> SourceFile:
    file = hold(db, file_id)
    if (file.removed_at is not None) == removed:
        return file
    if not removed and file.recording_id is not None:
        try:
            _check_recording(db, file, file.recording_id)
        except ApiError:  # that one has another by now, or is gone itself
            file.recording_id = None
    file.removed_at = now if removed else None
    action = "source_file_removed" if removed else "source_file_put_back"
    record(db, action, user_id, ip, {"file_id": str(file.id), "source_id": str(file.source_id)})
    return file


def read_again(db: Session, file_id: int, user_id: int, now: datetime) -> SourceFile:
    """Only after it has failed, or some of its pages have."""
    file = hold(db, file_id)
    if file.removed_at is not None:
        raise ApiError(409, "file_removed")
    state = states(db, [file])[file.id]
    if state.error is not None or (state.failed and not state.waiting):
        db.execute(
            update(SourcePart)
            .where(SourcePart.file_id == file.id, SourcePart.scan == "failed")
            .values(scan="waiting")
            .execution_options(synchronize_session=False)
        )
        kind = READ_TEXT if file.read_at is None else READ_SCANS
        file.job_id = jobs.add(db, kind, user_id, now).id
        db.flush()
    return file
