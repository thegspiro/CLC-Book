"""The worker's part: it reads the texts, and then those of their pages that are only scans.

Scans take seconds each, and there is one worker for everything. So a job reads only some of them,
and then puts the next one at the end of the line: whoever asks for a PDF meanwhile gets it soon.
"""

import errno
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.attached import READ_SCANS, outside, store
from clcbook.attached.words import ReadingError
from clcbook.exports import jobs
from clcbook.exports.worker import JobFailed, Running
from clcbook.models import SourceFile, SourcePart

SCANS_AT_ONCE = 10


def read_text(running: Running) -> None:
    with _failures():
        with running.reading() as db:
            file = _of_job(db, running.job_id)
            if file is None or file.read_at is not None:
                return
            file_id, extension = file.id, file.extension
            path = store.path_of(running.data_dir, file)
        pages, has_pages = outside.read(path, extension, running.wait)
        parts = [store.Part(words, is_scan=is_scan) for words, is_scan in pages]

        def write(db: Session) -> None:
            file = store.hold(db, file_id)
            now = datetime.now(UTC)
            file.has_pages = has_pages
            store.fill(db, file, parts, now)
            if any(part.is_scan for part in parts):
                _go_on(db, file, now)

        running.finish(write)


def read_scans(running: Running) -> None:
    with _failures():
        with running.reading() as db:
            file = _of_job(db, running.job_id)
            if file is None:
                return
            file_id = file.id
            path = store.path_of(running.data_dir, file)
            waiting = _waiting(db, file_id)
        found: dict[int, str | None] = {}
        for n in waiting:
            running.go_on()
            try:
                found[n] = outside.scanned(path, n, running.wait)
            except ReadingError as error:
                if error.code == "scan_failed":  # so would all the others
                    raise
                found[n] = None
            except JobFailed as failed:
                if failed.code != "took_too_long":
                    raise
                found[n] = None  # or none of those after it would ever be read

        def write(db: Session) -> None:
            file = store.hold(db, file_id)
            for n, words in found.items():
                part = store.part_of(db, file, n)
                if part.scan != "waiting":  # somebody typed what is on it meanwhile
                    continue
                part.scan = "failed" if words is None else "read"
                if words:
                    store.put_words(db, file, part, words[: store.MOST_LETTERS])
            db.flush()
            if _waiting(db, file_id):
                _go_on(db, file, datetime.now(UTC))

        running.finish(write)


def _go_on(db: Session, file: SourceFile, now: datetime) -> None:
    file.job_id = jobs.add(db, READ_SCANS, file.created_by, now).id


def _waiting(db: Session, file_id: int) -> list[int]:
    rows = select(SourcePart.n).where(SourcePart.file_id == file_id, SourcePart.scan == "waiting")
    return list(db.scalars(rows.order_by(SourcePart.n).limit(SCANS_AT_ONCE)))


def _of_job(db: Session, job_id: int) -> SourceFile | None:
    """None if it was given another job meanwhile, or was removed. Once it is put back, it can be
    read again."""
    file = db.scalars(select(SourceFile).where(SourceFile.job_id == job_id)).one_or_none()
    return None if file is None or file.removed_at is not None else file


@contextmanager
def _failures() -> Iterator[None]:
    """What went wrong, as the codes that the screen has words for."""
    try:
        yield
    except ReadingError as error:
        raise JobFailed(error.code) from None
    except FileNotFoundError:
        raise JobFailed("file_gone") from None
    except OSError as error:
        if error.errno in (errno.ENOSPC, errno.EDQUOT):
            raise JobFailed("no_room") from None
        raise
