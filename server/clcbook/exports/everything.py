"""One zip file with everything in it: the book, what is beside it, its sources, and the Word files
that were brought in, with their pictures.

It can be larger than the memory. So it is made in the folder for unfinished files on the drive,
and what goes into it is read from the drive bit by bit. Only the Word files that are made for it
begin in /tmp, as they do when they are asked for by themselves: they hold no pictures.

The same content gives the same bytes. So there is no day in it, only in the name of the download.
"""

import hashlib
import os
import shutil
import tempfile
import unicodedata
import zipfile
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import BinaryIO

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.exports import files
from clcbook.exports.book import chosen, read_layout, read_pieces, to_book
from clcbook.exports.draft import failures, finish, read_book, typeset
from clcbook.exports.typesetting import Book
from clcbook.exports.worker import JobFailed, Running
from clcbook.models import Import, PieceKind, Place
from clcbook.sources import store
from clcbook.transfer import files as sent
from clcbook.transfer import saved

LOOSE = "Loose and set aside.docx"
SOURCES = "Sources for Zotero.json"
READ_ME = "Read me.txt"
BROUGHT_IN = "Brought in"
_UNNAMED = "Word file"

_CHUNK = 1024 * 1024
# So much at most is on its way to the drive. The end would otherwise wait for all of it at once,
# which can take minutes, and meanwhile nobody could say that the job is still being done.
_SYNC_AFTER = 64 * 1024 * 1024
# What has to stay free on the drive. The database may be on it too.
_LEFT_FREE = 100 * 1024 * 1024
# Of a name, without its ending. Windows takes 260 signs for a whole path, folders included.
_NAME_BYTES = 120
# Windows keeps these names for itself, whatever follows after a dot.
_DEVICES = {"CON", "PRN", "AUX", "NUL"} | {
    f"{name}{number}" for name in ("COM", "LPT") for number in "123456789¹²³"
}

type GoOn = Callable[[], None]


@dataclass(frozen=True)
class Brought:
    """A Word file that was sent, and the names of its pictures on the drive."""

    file_name: str
    sha256: bytes
    pictures: list[str]


@dataclass(frozen=True)
class Contents:
    title: str
    book: Path
    loose: Path | None
    sources: bytes
    brought: list[Brought]


def make(running: Running) -> None:
    data_dir = running.data_dir
    with failures(), tempfile.TemporaryDirectory(prefix="clcbook-") as name:
        files.clear_left_behind(data_dir)
        with running.reading() as db:
            book, loose = read_book(db, running.job_id), _read_loose(db)
            sources, brought = _read_sources(db), _read_brought(db)

        def word_file(what: str, its_book: Book) -> Path:
            folder = Path(name) / what
            folder.mkdir()
            typeset(running, folder, its_book, "word")
            return folder / "book.docx"

        contents = Contents(
            book["title"],
            word_file("book", book),
            word_file("loose", loose) if loose else None,
            sources,
            brought,
        )
        with files.making(data_dir, running.job_id, ".zip") as path:
            look_for_room(data_dir, contents)
            with path.open("wb") as file:
                missing = pack(file, data_dir, contents, running.go_on)
                _sync(file)
            # The zip goes back to write how large each file in it is, so this is known only now.
            sha256 = _sum(path, running.go_on)
            made = files.Incoming(data_dir, path, sha256, path.stat().st_size, path.suffix)
            finish(running, made, None, [f"file_missing:{missing}"] if missing else [])


# --- reading


def _read_loose(db: Session) -> Book | None:
    pieces = read_pieces(db, with_texts=True)
    beside = [
        piece.id
        for piece in pieces
        if piece.place in (Place.LOOSE, Place.ASIDE) and piece.kind != PieceKind.PART
    ]
    if not beside:
        return None
    library = store.for_formatter(db)
    return to_book(chosen(pieces, beside), read_layout(db), date.today(), library, whole=False)


def _read_sources(db: Session) -> bytes:
    from clcbook.sources import zotero

    written: bytes = zotero.written(store.every(db))
    return written


def _read_brought(db: Session) -> list[Brought]:
    """Every Word file that is here, also one that was discarded. One that was sent again is the
    same if it has the same name too, and then has the pictures that were found the last time."""
    rows = db.execute(
        select(Import.id, Import.file_name, Import.sha256)
        .where(Import.sha256.is_not(None))
        .order_by(Import.id)
    ).all()
    found: dict[tuple[str, bytes], list[str]] = {}
    for import_id, file_name, sha256 in rows:
        assert sha256 is not None  # those were not asked for
        # One at a time, because each can be large.
        blob = db.scalar(select(Import.found).where(Import.id == import_id))
        earlier = found.get((file_name, sha256), [])
        # One that is in the file many times is in it as many times here.
        names = [] if blob is None else list(dict.fromkeys(saved.picture_names(blob)))
        found[file_name, sha256] = names or earlier
    return [Brought(name, sha256, pictures) for (name, sha256), pictures in found.items()]


# --- names


class _Names:
    """Gives each a name that no other has, also where large and small letters are one."""

    def __init__(self, taken: Iterable[str] = ()) -> None:
        self._taken = {name.casefold() for name in taken}

    def give(self, wanted: str, unnamed: str) -> str:
        """For a Word file, but without the .docx."""
        plain = files.plain_name(unicodedata.normalize("NFC", wanted), _NAME_BYTES) or unnamed
        if plain.partition(".")[0].rstrip().upper() in _DEVICES:
            plain = f"_{plain}"
        name, number = plain, 1
        while f"{name}.docx".casefold() in self._taken:
            number += 1
            name = f"{plain} ({number})"
        self._taken.add(f"{name}.docx".casefold())
        return name


def _without_ending(file_name: str) -> str:
    return file_name[:-5] if file_name.lower().endswith(".docx") else file_name


# --- packing


def look_for_room(data_dir: Path, contents: Contents) -> None:
    """Fails before the drive is full, and not after: whatever else is on it needs room too."""
    needed = _LEFT_FREE
    for each in contents.brought:
        paths = [sent.path_of(data_dir, each.sha256)]
        paths += [sent.picture_path(data_dir, name) for name in each.pictures]
        needed += sum(path.stat().st_size for path in paths if path.is_file())
    if shutil.disk_usage(data_dir).free < needed:
        raise JobFailed("no_room")


def pack(file: BinaryIO, data_dir: Path, contents: Contents, go_on: GoOn) -> int:
    """Writes the zip. How many files were not on the drive. Whatever go_on() raises ends it."""
    missing: list[str] = []
    title = _Names([LOOSE]).give(contents.title, files.UNTITLED)
    with zipfile.ZipFile(file, "w") as archive:
        into = _Zip(file, archive, go_on)
        into.copy(f"{title}.docx", contents.book)
        if contents.loose:
            into.copy(LOOSE, contents.loose)
        into.write(SOURCES, contents.sources)
        names = _Names()
        for each in contents.brought:
            name = f"{BROUGHT_IN}/{names.give(_without_ending(each.file_name), _UNNAMED)}"
            paths = {f"{name}.docx": sent.path_of(data_dir, each.sha256)}
            digits = max(2, len(str(len(each.pictures))))
            for number, picture in enumerate(each.pictures, 1):
                its_name = f"{name}, pictures/{number:0{digits}}{Path(picture).suffix}"
                paths[its_name] = sent.picture_path(data_dir, picture)
            missing += [its for its, path in paths.items() if not into.copy_if_there(its, path)]
        read_me = _read_me(title, contents, missing)
        into.write(READ_ME, read_me.encode())
    return len(missing)


class _Zip:
    def __init__(self, file: BinaryIO, archive: zipfile.ZipFile, go_on: GoOn) -> None:
        self._file = file
        self._archive = archive
        self._go_on = go_on
        self._not_synced = 0

    def write(self, name: str, content: bytes) -> None:
        self._go_on()
        # ZipInfo has the same day for all, unless it is given one.
        self._archive.writestr(zipfile.ZipInfo(name), content, zipfile.ZIP_DEFLATED)

    def copy_if_there(self, name: str, path: Path) -> bool:
        try:
            given = path.open("rb")
        except OSError:  # whatever the reason, nobody can read it
            return False
        with given:
            self._copy(name, given)
        return True

    def copy(self, name: str, path: Path) -> None:
        with path.open("rb") as given:
            self._copy(name, given)

    def _copy(self, name: str, given: BinaryIO) -> None:
        """As it is: pictures and Word files are packed already."""
        self._go_on()
        information = zipfile.ZipInfo(name)
        information.file_size = os.fstat(given.fileno()).st_size  # from 4 GB on it is told apart
        with self._archive.open(information, "w") as taken:
            while chunk := given.read(_CHUNK):
                self._go_on()
                self._not_synced += taken.write(chunk)
                if self._not_synced >= _SYNC_AFTER:
                    _sync(self._file)
                    self._not_synced = 0


def _sync(file: BinaryIO) -> None:
    file.flush()
    os.fsync(file.fileno())


def _sum(path: Path, go_on: GoOn) -> bytes:
    found = hashlib.sha256()
    with path.open("rb") as file:
        while chunk := file.read(_CHUNK):
            go_on()
            found.update(chunk)
    return found.digest()


# --- the text beside it


def _read_me(title: str, contents: Contents, missing: list[str]) -> str:
    parts = [
        "This file holds everything of the book, as it was when the file was made.",
        f"{title}.docx\nThe book, with its footnotes and bibliography, to open in Word.",
    ]
    if contents.loose:
        parts.append(
            f"{LOOSE}\nWhat is written but not in the book: first the loose pieces, then those "
            "that were set aside."
        )
    parts.append(
        f"{SOURCES}\nThe sources, with your private notes about them. In Zotero, choose File, "
        "then Import, and choose this file. Sources that were removed are not in it."
    )
    if contents.brought:
        parts.append(
            f"{BROUGHT_IN}\nEvery Word file that was sent to the site, just as it was, also those "
            "that were not used. The pictures of each are in a folder with its name."
        )
    if missing:
        many = "1 file is" if len(missing) == 1 else f"{len(missing)} files are"
        parts.append(
            f"{many} missing\nThe server could not find or read what belongs here. It may still "
            "be in the backups:\n" + "\n".join(missing)
        )
    parts.append(
        "What is not in it\nPrivate notes and marks in the text, comments, earlier versions, and "
        "what is in the trash. All of these are in the backups of the server only."
    )
    return "\n\n".join(parts) + "\n"
