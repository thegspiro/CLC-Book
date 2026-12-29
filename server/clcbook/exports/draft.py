"""From the job to the finished file: the editing draft as a PDF, or the book as a Word file."""

import errno
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.exports import files, typesetting
from clcbook.exports.book import PieceNotFound, chosen, read_layout, read_pieces, to_book
from clcbook.exports.typesetting import Book, Kind, TypesettingError
from clcbook.exports.worker import JobFailed, Running
from clcbook.models import Export
from clcbook.sources import store

MOST_SECONDS = 600.0


def make(running: Running) -> None:
    _make(running, "draft", "book.pdf")


def make_word(running: Running) -> None:
    _make(running, "word", "book.docx")


def _make(running: Running, kind: Kind, name_of_file: str) -> None:
    with _failures(), tempfile.TemporaryDirectory(prefix="clcbook-") as name:
        files.clear_left_behind(running.data_dir)
        with running.reading() as db:
            book = _read(db, running.job_id)
        folder = Path(name)
        process = typesetting.start(folder, book, kind)
        made = typesetting.result(folder, running.wait(process, MOST_SECONDS))
        # If the job is no longer this one's, as when somebody deleted the export, store() is not
        # called, and the copy goes at the end of this block.
        with files.incoming(running.data_dir, folder / name_of_file) as file:

            def store(db: Session) -> None:
                export = db.scalars(select(Export).where(Export.job_id == running.job_id)).one()
                export.sha256, export.bytes = file.sha256, file.bytes
                export.pages, export.notices = made.pages or None, made.notices
                # From here on this holds the row, and whoever deletes an export with an equal
                # file waits for it, or was done before. So the file is there when this is stored.
                db.flush()
                file.put()

            running.finish(store)


def _read(db: Session, job_id: int) -> Book:
    scope = db.scalars(select(Export.scope).where(Export.job_id == job_id)).one()
    whole, only = scope["pieces"] is None, scope.get("only")
    piece_ids = None if whole else [piece["id"] for piece in scope["pieces"]]
    try:
        entries = chosen(read_pieces(db, with_texts=True), piece_ids)
    except PieceNotFound:  # it went into the trash, or into another, after it was chosen
        raise JobFailed("pieces_gone") from None
    # The day in the time zone of TZ, as for every date that is printed.
    today, library = date.today(), store.for_formatter(db)
    return to_book(entries, read_layout(db), today, library, whole=whole, only=only)


@contextmanager
def _failures() -> Iterator[None]:
    """What went wrong, as the codes that the screen has words for."""
    try:
        yield
    except TypesettingError as error:
        raise JobFailed(error.code) from None
    except OSError as error:
        if error.errno in (errno.ENOSPC, errno.EDQUOT):
            raise JobFailed("no_room") from None
        raise
