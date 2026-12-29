"""The worker's part of an import: it reads the file, and stores what it found."""

import errno
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.exports.worker import JobFailed, Running
from clcbook.models import Import, Source
from clcbook.transfer import answers, files, saved, store
from clcbook.word import reader
from clcbook.word.model import WordError

# One statement carries it to MySQL, and 16 MB is the most that PyMySQL sends. The worst case adds
# a sign before every byte that needs one, which in packed bytes are few.
MOST_FOUND = 12_000_000


def make(running: Running) -> None:
    # Imported here because only this needs it, and it is of no use to the server.
    from clcbook.transfer import matching  # comes with Task 2

    with _failures():
        files.clear_left_behind(running.data_dir)
        with running.reading() as db:
            sending = _of_job(db, running.job_id)
            import_id = sending.id
            sha256, discarded = sending.sha256, sending.discarded_at is not None
            in_library = select(Source).where(Source.removed_at.is_(None)).order_by(Source.id)
            known = [
                matching.Known(source.id, source.kind, source.fields)
                for source in db.scalars(in_library)
            ]
        if discarded:
            return
        assert sha256 is not None  # the job was made with it
        with files.path_of(running.data_dir, sha256).open("rb") as file:
            book = reader.read(file)
        pictures = [
            files.put_picture(running.data_dir, picture.data, picture.content_type)
            for piece in book.pieces
            for picture in piece.pictures
        ]
        works, proposals = matching.match(book, known)
        whole = saved.Saved(book, list(map(asdict, works)), list(map(asdict, proposals)), pictures)
        found = saved.dump(whole.book, whole.works, whole.proposals, whole.pictures)
        if len(found) > MOST_FOUND:
            raise JobFailed("too_big")

        def write(db: Session) -> None:
            held = store.hold(db, import_id)
            if held.discarded_at is None:
                held.found = found
                answers.carry_over(db, held, whole, datetime.now(UTC))

        running.finish(write)


def _of_job(db: Session, job_id: int) -> Import:
    return db.scalars(select(Import).where(Import.job_id == job_id)).one()


@contextmanager
def _failures() -> Iterator[None]:
    """What went wrong, as the codes that the screen has words for."""
    try:
        yield
    except WordError as error:
        raise JobFailed(error.code) from None
    except OSError as error:
        if error.errno in (errno.ENOSPC, errno.EDQUOT):
            raise JobFailed("no_room") from None
        raise
