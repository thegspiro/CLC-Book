"""From the job to the finished file: the editing draft or the reading copy as a PDF, or the book as
a Word file."""

import errno
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.exports import files, stand_ins, typesetting
from clcbook.exports.book import (
    PieceNotFound,
    chosen,
    printed_photos,
    read_layout,
    read_photos,
    read_pieces,
    to_book,
)
from clcbook.exports.typesetting import Book, Kind, Typeset, TypesettingError
from clcbook.exports.worker import JobFailed, Running
from clcbook.models import Export
from clcbook.sources import store
from clcbook.subjects import store as subject_store
from clcbook.writing.mentions import refusals

MOST_SECONDS = 600.0
# Every photo is read and made smaller first. A large one takes a second or two.
MOST_SECONDS_WITH_PHOTOS = 3600.0


def make(running: Running) -> None:
    _make(running, "draft", "book.pdf")


def make_reading(running: Running) -> None:
    _make(running, "reading", "book.pdf")


def make_word(running: Running) -> None:
    _make(running, "word", "book.docx")


def _make(running: Running, kind: Kind, name_of_file: str) -> None:
    with failures():
        files.clear_left_behind(running.data_dir)
        with running.reading() as db:
            book = read_book(db, running.data_dir, running.job_id, kind)
        with work_folder(running, book) as folder:
            _make_in(running, folder, book, kind, name_of_file)


@contextmanager
def work_folder(running: Running, *books: Book) -> Iterator[Path]:
    """In memory, or on the drive if a book has photos, which take up to a megabyte each."""
    if any(book.get("originals") for book in books):
        with files.making_in_folder(running.data_dir, running.job_id) as folder:
            yield folder
    else:
        with tempfile.TemporaryDirectory(prefix="clcbook-") as name:
            yield Path(name)


def _make_in(running: Running, folder: Path, book: Book, kind: Kind, name_of_file: str) -> None:
    made = typeset(running, folder, book, kind)
    with files.incoming(running.data_dir, folder / name_of_file) as file:
        finish(running, file, made.pages or None, made.notices)


def typeset(running: Running, folder: Path, book: Book, kind: Kind) -> Typeset:
    process = typesetting.start(folder, book, kind)
    seconds = MOST_SECONDS_WITH_PHOTOS if book.get("originals") else MOST_SECONDS
    return typesetting.result(folder, running.wait(process, seconds))


def finish(running: Running, file: files.Incoming, pages: int | None, notices: list[str]) -> None:
    """Gives the file its name, and marks the export done.

    If the job is no longer this one's, as when somebody deleted the export, neither is done, and
    the file goes at the end of the block that made it.
    """

    def store(db: Session) -> None:
        export = db.scalars(select(Export).where(Export.job_id == running.job_id)).one()
        export.sha256, export.bytes = file.sha256, file.bytes
        export.pages, export.notices = pages, notices
        # From here on this holds the row, and whoever deletes an export with an equal file waits
        # for it, or was done before. So the file is there when this is stored.
        db.flush()
        file.put()

    running.finish(store)


def read_book(db: Session, data_dir: Path, job_id: int, kind: Kind) -> Book:
    scope = db.scalars(select(Export.scope).where(Export.job_id == job_id)).one()
    whole, only = scope["pieces"] is None, scope.get("only")
    piece_ids = None if whole else [piece["id"] for piece in scope["pieces"]]
    try:
        entries = chosen(read_pieces(db, with_texts=True), piece_ids)
    except PieceNotFound:  # it went into the trash, or into another, after it was chosen
        raise JobFailed("pieces_gone") from None
    # The day in the time zone of TZ, as for every date that is printed.
    today, library = date.today(), store.for_formatter(db)
    layout, subjects, names_note = read_layout(db), subject_store.every(db), ""
    photos = read_photos(db, data_dir)
    if scope.get("names") == "published":  # older ones do not say, and have the real names
        seen = printed_photos(entries, photos)
        changed = stand_ins.change(entries, subjects, refusals(db, subject_store.ends(db)), seen)
        entries, subjects = changed.entries, changed.subjects
        names_note = layout.names_note if whole and changed.is_changed else ""
    return to_book(
        *(entries, layout, today, library),
        subjects=subjects,
        names_note=names_note,
        whole=whole,
        only=only,
        kind=kind,
        library_of_photos=photos,
        photo_list=scope.get("photo_list", False),
    )


@contextmanager
def failures() -> Iterator[None]:
    """What went wrong, as the codes that the screen has words for."""
    try:
        yield
    except TypesettingError as error:
        raise JobFailed(error.code) from None
    except OSError as error:
        if error.errno in (errno.ENOSPC, errno.EDQUOT):
            raise JobFailed("no_room") from None
        raise
