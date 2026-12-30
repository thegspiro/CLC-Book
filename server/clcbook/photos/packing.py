"""The photos of the library, for the file of everything: the original of each, just as it was sent,
and a table with all that is written about them. Those that were removed are in neither."""

import csv
import io
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path, PurePath

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.models import Photo, PhotoPerson, Piece, Subject
from clcbook.photos import files, store
from clcbook.subjects.in_words import date_words
from clcbook.subjects.store import follow
from clcbook.writing.view import used_view

_NAME_LENGTH = 80  # characters of a caption in the name of a file
_FILE = "File"
# The names of the columns are those of the page of a photo.
_COLUMNS = (
    *("Number", _FILE, "Caption", "Credit", "Date", "Place", "People in this photo", "Permission"),
    *("Notes to yourself", "In the book", "Width", "Height", "Name of the file when it was sent"),
)
_RECKONED = ("=", "+", "-", "@", "\t", "\r")


@dataclass(frozen=True)
class Packed:
    name: str  # what its file is called, without the ending
    extension: str
    path: Path
    sha256: bytes
    said: dict[str, str]  # by the columns of the table, but for the name in the zip


def every(db: Session, data_dir: Path) -> list[Packed]:
    subjects = {one.id: one for one in db.scalars(select(Subject))}
    ends = follow({one.id: one.merged_into for one in subjects.values() if one.merged_into})
    people: dict[int, list[int]] = {}
    in_order = select(PhotoPerson.photo_id, PhotoPerson.subject_id).order_by(PhotoPerson.position)
    for photo_id, subject_id in db.execute(in_order):
        people.setdefault(photo_id, []).append(ends.get(subject_id, subject_id))
    titles = {row.id: row.title for row in db.execute(select(Piece.id, Piece.title))}
    used = used_view(db)

    def name_of(subject_id: int | None) -> str:
        subject = None if subject_id is None else subjects.get(ends.get(subject_id, subject_id))
        if subject is None:
            return ""
        return subject.name + (" (removed)" if subject.removed_at is not None else "")

    def packed(photo: Photo) -> Packed:
        caption = store.words_of(photo.caption)
        pieces = dict.fromkeys(place.piece_id for place in used.get(photo.id, ()))
        said = {
            "Number": str(photo.id),
            "Caption": caption,
            "Credit": photo.credit,
            "Date": date_words(photo.taken) if photo.taken else "",
            "Place": name_of(photo.place_id),
            "People in this photo": "; ".join(
                map(name_of, dict.fromkeys(people.get(photo.id, ())))
            ),
            "Permission": photo.permission,
            "Notes to yourself": photo.note,
            "In the book": "; ".join(titles[one] or "Untitled" for one in pieces),
            "Width": str(photo.width or ""),
            "Height": str(photo.height or ""),
            "Name of the file when it was sent": photo.file_name,
        }
        name = called(caption, store.year_of(photo.taken), photo.file_name)
        return Packed(name, photo.extension, files.original(data_dir, photo), photo.sha256, said)

    kept = select(Photo).where(Photo.removed_at.is_(None)).order_by(Photo.id)
    return [packed(photo) for photo in db.scalars(kept)]


def called(caption: str, year: int | None, file_name: str) -> str:
    """By what it shows and when, or else by the name that it came with."""
    words = " ".join(caption.split())
    if len(words) > _NAME_LENGTH:
        words = words[:_NAME_LENGTH].rsplit(" ", 1)[0].rstrip(" ,;:.") + "…"
    name = words or PurePath(file_name).stem
    return name if year is None or str(year) in name else f"{name}, {year}"


def table(photos: Iterable[Packed], names: Iterable[str]) -> bytes:
    """As a CSV file, with the name that each has in the zip, which is empty if it is not there."""
    written = io.StringIO(newline="")
    rows = csv.writer(written)
    rows.writerow(_COLUMNS)
    for photo, name in zip(photos, names, strict=True):
        said = photo.said | {_FILE: name}
        rows.writerow([_plain(said.get(column, "")) for column in _COLUMNS])
    # Without the sign at its beginning, Excel shows letters with accents as something else.
    return written.getvalue().encode("utf-8-sig")


def _plain(words: str) -> str:
    """What begins like this a spreadsheet takes for a formula, and would show an error, or do what
    it says."""
    return f"'{words}" if words.startswith(_RECKONED) else words
