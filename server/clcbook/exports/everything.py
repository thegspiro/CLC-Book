"""One zip file with everything in it: the book, what is beside it, its sources, its people and
places, the texts and recordings of its sources, its photos, and the Word files that were brought
in, with their pictures.

It can be larger than the memory. So it is made in the folder for unfinished files on the drive,
and what goes into it is read from the drive bit by bit. Only Word files without photos begin in
/tmp, as they do when they are asked for by themselves.

The originals of the photos can be left out, as they are most of it: thousands of photos are tens
of gigabytes. The table of what is written about them is small, and is always there.

The same content gives the same bytes. So there is no day in it, only in the name of the download.
"""

import hashlib
import os
import shutil
import unicodedata
import zipfile
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path, PurePath
from typing import BinaryIO

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from clcbook.attached import packing
from clcbook.attached.packing import Attached
from clcbook.exports import files, leftovers
from clcbook.exports.book import chosen, read_layout, read_photos, read_pieces, to_book
from clcbook.exports.draft import failures, finish, read_book, typeset, work_folder
from clcbook.exports.typesetting import PHOTOS as PREPARED
from clcbook.exports.typesetting import Book
from clcbook.exports.worker import JobFailed, Running
from clcbook.models import Export, Import, Photo, PieceKind, Place, Source, SourceFile
from clcbook.photos import packing as photos
from clcbook.photos import store as photo_store
from clcbook.photos.packing import Packed
from clcbook.sources import store, zotero
from clcbook.subjects import in_words, links
from clcbook.subjects import store as subjects
from clcbook.transfer import files as sent
from clcbook.transfer import saved
from clcbook.writing import document

LOOSE = "Loose and set aside.docx"
SOURCES = "Sources for Zotero.json"
PEOPLE = "People and places.txt"
READ_ME = "Read me.txt"
BROUGHT_IN = "Brought in"
ATTACHED = "Texts and recordings"
PASSAGES = "Passages of recordings.txt"
PHOTOS = "Photos"
PHOTO_TABLE = "Photos.csv"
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
    people: bytes | None = None  # None if there are no records
    attached: list[Attached] = field(default_factory=list)
    passages: bytes | None = None  # None if there are none
    photos: list[Packed] = field(default_factory=list)
    without_photos: bool = False  # only their originals

    @property
    def originals(self) -> list[Packed]:
        return [] if self.without_photos else self.photos


@dataclass(frozen=True)
class Faults:
    """The names, in the zip, of those files that were sent and are no longer as they were."""

    missing: list[str]
    damaged: list[str]

    def notices(self) -> list[str]:
        numbers = {"file_missing": len(self.missing), "file_damaged": len(self.damaged)}
        return [f"{code}:{number}" for code, number in numbers.items() if number]


class _Unreadable(Exception):
    """The reading of a file broke off."""


def make(running: Running) -> None:
    data_dir = running.data_dir
    with failures():
        files.clear_left_behind(data_dir)
        with running.reading() as db:
            book, loose = read_book(db, data_dir, running.job_id, "word"), _read_loose(db, data_dir)
            sources, brought, people = _read_sources(db), _read_brought(db), _read_people(db)
            attached = packing.every(db, data_dir, running.reading)
            passages = packing.passages(db)
            library = photos.every(db, data_dir)
            scope = db.scalars(select(Export.scope).where(Export.job_id == running.job_id)).one()
        with work_folder(running, book, *([loose] if loose else [])) as work:
            notices: list[str] = []

            def word_file(what: str, its_book: Book) -> Path:
                folder = work / what
                folder.mkdir()
                notices.extend(typeset(running, folder, its_book, "word").notices)
                shutil.rmtree(folder / PREPARED, ignore_errors=True)  # they are in it by now
                return folder / "book.docx"

            contents = Contents(
                book["title"],
                word_file("book", book),
                word_file("loose", loose) if loose else None,
                sources,
                brought,
                people,
                attached,
                passages,
                library,
                scope.get("without_photos", False),
            )
            _make_zip(running, contents, work, notices)


def _make_zip(running: Running, contents: Contents, work: Path, notices: list[str]) -> None:
    data_dir = running.data_dir
    with files.making(data_dir, running.job_id, ".zip", beside=work) as path:
        with running.reading() as db:
            leftovers.clear(db, data_dir)
        look_for_room(data_dir, contents)
        with path.open("wb") as file:
            faults = pack(file, data_dir, contents, running.go_on)
            _sync(file)
        # The zip goes back to write how large each file in it is, so this is known only now.
        sha256 = _sum(path, running.go_on)
        made = files.Incoming(data_dir, path, sha256, path.stat().st_size, path.suffix)
        finish(running, made, None, faults.notices() + _together(notices))


def _together(notices: list[str]) -> list[str]:
    """Those of both Word files, each kind once."""
    numbers: dict[str, int] = {}
    for notice in notices:
        code, _, number = notice.partition(":")
        numbers[code] = numbers.get(code, 0) + int(number or 0)
    return [f"{code}:{number}" if number else code for code, number in numbers.items()]


# --- how large it will be

# What a photo takes in a Word file, about.
_IN_WORD = 300_000


@dataclass(frozen=True)
class Size:
    """About how many bytes it has, and how many of these are the originals of so many photos.
    `room` is what the drive has for it."""

    bytes: int
    photos: int
    photo_bytes: int
    room: int


def size(db: Session, data_dir: Path) -> Size:
    """Without the words, which take little."""
    count, photo_bytes = db.execute(
        select(func.count(), func.coalesce(func.sum(Photo.bytes), 0)).where(
            Photo.removed_at.is_(None)
        )
    ).one()
    attached = db.scalar(
        select(func.coalesce(func.sum(SourceFile.bytes), 0))
        .join(Source, Source.id == SourceFile.source_id)
        .where(SourceFile.removed_at.is_(None), Source.removed_at.is_(None))
    )
    # All that are there are in it. What was found in each Word file would be long to read.
    brought = [*data_dir.glob("imports/*.docx"), *data_dir.glob("pictures/*")]
    shown = {
        one.photo_id
        for piece in read_pieces(db, with_texts=True)
        for one in document.photos(piece.text or document.EMPTY)
    }
    others = int(attached or 0) + sum(map(_size, brought)) + len(shown) * _IN_WORD
    room = max(0, shutil.disk_usage(data_dir).free - _LEFT_FREE)
    return Size(others + int(photo_bytes), count, int(photo_bytes), room)


# --- reading


def _read_loose(db: Session, data_dir: Path) -> Book | None:
    pieces = read_pieces(db, with_texts=True)
    beside = [
        piece.id
        for piece in pieces
        if piece.place in (Place.LOOSE, Place.ASIDE) and piece.kind != PieceKind.PART
    ]
    if not beside:
        return None
    library = store.for_formatter(db)
    return to_book(
        *(chosen(pieces, beside), read_layout(db), date.today(), library),
        whole=False,
        kind="word",
        library_of_photos=read_photos(db, data_dir),
    )


def _read_sources(db: Session) -> bytes:
    return zotero.written(store.every(db))


def _read_people(db: Session) -> bytes | None:
    showing = Counter(
        one
        for photo in photo_store.every(db)
        if not photo.removed
        for one in {*photo.people, photo.place_id}
        if one is not None
    )
    return in_words.written(subjects.every(db), store.every(db), links.every(db), showing)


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

    def give(self, wanted: str, unnamed: str, *endings: str) -> str:
        """Without the endings, which there will be with this name: two may differ by those."""
        plain = files.plain_name(unicodedata.normalize("NFC", wanted), _NAME_BYTES) or unnamed
        if plain.partition(".")[0].rstrip().upper() in _DEVICES:
            plain = f"_{plain}"
        name, number = plain, 1
        while any(f"{name}{ending}".casefold() in self._taken for ending in endings):
            number += 1
            name = f"{plain} ({number})"
        self._taken.update(f"{name}{ending}".casefold() for ending in endings)
        return name


def _without_ending(file_name: str) -> str:
    return file_name[:-5] if file_name.lower().endswith(".docx") else file_name


def _in_folders(attached: list[Attached]) -> Iterable[tuple[str, Attached]]:
    """Each with its name in the zip, but without its ending. Each source has a folder."""
    folders, names = _Names(), dict[int, tuple[str, _Names]]()
    for each in attached:
        if each.source_id not in names:
            names[each.source_id] = (folders.give(each.source, "Source", ""), _Names())
        folder, inside = names[each.source_id]
        endings = [f".{each.extension}", *([each.words_ending] if each.words else [])]
        name = inside.give(PurePath(each.file_name).stem, "File", *endings)
        yield f"{ATTACHED}/{folder}/{name}", each


# --- packing


def look_for_room(data_dir: Path, contents: Contents) -> None:
    """Fails before the drive is full, and not after: whatever else is on it needs room too."""
    needed = _LEFT_FREE + sum(_size(each.path) for each in contents.attached)
    needed += sum(_size(each.path) for each in contents.originals)
    # They may be large, if there are photos in them.
    needed += _size(contents.book) + (_size(contents.loose) if contents.loose else 0)
    for each in contents.brought:
        paths = [sent.path_of(data_dir, each.sha256)]
        paths += [sent.picture_path(data_dir, name) for name in each.pictures]
        needed += sum(map(_size, paths))
    if shutil.disk_usage(data_dir).free < needed:
        raise JobFailed("no_room")


def _size(path: Path) -> int:
    return path.stat().st_size if path.is_file() else 0


def pack(file: BinaryIO, data_dir: Path, contents: Contents, go_on: GoOn) -> Faults:
    """Writes the zip. Whatever go_on() raises ends it."""
    faults = Faults([], [])
    title = _Names([LOOSE]).give(contents.title, files.UNTITLED, ".docx")
    with zipfile.ZipFile(file, "w") as archive:
        into = _Zip(file, archive, go_on)
        into.copy(f"{title}.docx", contents.book)
        if contents.loose:
            into.copy(LOOSE, contents.loose)
        into.write(SOURCES, contents.sources)
        if contents.people is not None:
            into.write(PEOPLE, contents.people)
        for name, one in _in_folders(contents.attached):
            into.copy_sent(f"{name}.{one.extension}", one.path, one.sha256, faults)
            if one.words is not None:
                into.write(f"{name}{one.words_ending}", one.words())
        if contents.passages is not None:
            into.write(PASSAGES, contents.passages)
        if contents.photos:
            _add_photos(into, contents, faults)
        names = _Names()
        for each in contents.brought:
            name = f"{BROUGHT_IN}/{names.give(_without_ending(each.file_name), _UNNAMED, '.docx')}"
            into.copy_sent(f"{name}.docx", sent.path_of(data_dir, each.sha256), each.sha256, faults)
            digits = max(2, len(str(len(each.pictures))))
            for number, picture in enumerate(each.pictures, 1):
                its_name = f"{name}, pictures/{number:0{digits}}{Path(picture).suffix}"
                sha256 = bytes.fromhex(Path(picture).stem)  # it is named by it
                into.copy_sent(its_name, sent.picture_path(data_dir, picture), sha256, faults)
        into.write(READ_ME, _read_me(title, contents, faults).encode())
    return faults


def _add_photos(into: _Zip, contents: Contents, faults: Faults) -> None:
    """The originals, and then the table, which names only those that are there."""
    names, there = _Names(), []
    for each in contents.photos:
        name = ""
        if not contents.without_photos:
            stem = names.give(each.name, "Photo", f".{each.extension}")
            name = f"{PHOTOS}/{stem}.{each.extension}"
            into.copy_sent(name, each.path, each.sha256, faults)
        there.append("" if name in faults.missing else name)
    into.write(PHOTO_TABLE, photos.table(contents.photos, there))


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

    def copy_sent(self, name: str, path: Path, sha256: bytes, faults: Faults) -> None:
        """One that is damaged is copied as it is: it may still be of use."""
        start = self._archive.start_dir  # where the next one begins
        try:
            given = path.open("rb")
        except OSError:  # whatever the reason, nobody can read it
            faults.missing.append(name)
            return
        with given:
            try:
                found = self._copy(name, given)
            except _Unreadable:
                self._take_back(start)
                faults.missing.append(name)
            else:
                if found != sha256:
                    faults.damaged.append(name)

    def _take_back(self, start: int) -> None:
        """Removes the last one, which began there, as if it had never been written. zipfile has
        no way to do so, but keeps nothing about it anywhere else than here."""
        gone = self._archive.filelist.pop()
        del self._archive.NameToInfo[gone.filename]
        self._archive.start_dir = start
        self._file.seek(start)
        self._file.truncate()

    def copy(self, name: str, path: Path) -> None:
        """One that was made for this zip."""
        with path.open("rb") as given:
            self._copy(name, given)

    def _copy(self, name: str, given: BinaryIO) -> bytes:
        """As it is: pictures and Word files are packed already. Its sha256."""
        self._go_on()
        information = zipfile.ZipInfo(name)
        information.file_size = os.fstat(given.fileno()).st_size  # from 4 GB on it is told apart
        found = hashlib.sha256()
        with self._archive.open(information, "w") as taken:
            while chunk := _read(given):
                self._go_on()
                if shutil.disk_usage(self._file.fileno()).free < _LEFT_FREE + len(chunk):
                    raise JobFailed("no_room")  # something else has filled the drive meanwhile
                found.update(chunk)
                self._not_synced += taken.write(chunk)
                if self._not_synced >= _SYNC_AFTER:
                    _sync(self._file)
                    self._not_synced = 0
        return found.digest()


def _read(given: BinaryIO) -> bytes:
    try:
        return given.read(_CHUNK)
    except OSError:
        raise _Unreadable from None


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


def _read_me(title: str, contents: Contents, faults: Faults) -> str:
    parts = [
        "This file holds the book, what is beside it, its sources, its people and places, "
        + ("the texts and recordings of its sources, " if contents.attached else "")
        + ("what is known of its photos, " if contents.photos and contents.without_photos else "")
        + ("its photos, " if contents.originals else "")
        + "and the Word files that were sent to the site, as all of it was when the file was made.",
        f"{title}.docx\nThe book, with its footnotes, bibliography, and index, to open in Word. "
        "When Word asks whether to update the fields, choose Yes. Then the contents and the index "
        "get their page numbers.",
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
    if contents.people is not None:
        parts.append(
            f"{PEOPLE}\nThe people, places, and things in your list, with what is known of them, "
            "and with your private notes about them. Any program that shows text can open it. One "
            "that was merged into another is not in it by itself. Those that were removed are only "
            "named where they are the family of another."
        )
    if contents.attached:
        parts.append(
            f"{ATTACHED}\nWhat was attached to the sources, in a folder for each source, just as "
            "it was sent."
            + (
                " Where the site has other words than the file itself, because a scan was read or "
                "somebody corrected something, they are in a text beside it."
                if any(each.words is not None for each in contents.attached)
                else ""
            )
            + " Any program that plays recordings can open those. Files that were removed are not "
            "in it."
        )
    if contents.passages is not None:
        parts.append(
            f"{PASSAGES}\nThe passages of recordings that you kept, each with its times, what was "
            "said, and your private notes about it. Any program that shows text can open it."
        )
    if contents.originals:
        parts.append(
            f"{PHOTOS}\nThe photos of your library, just as they were sent, each named by its "
            "caption, or by the name that it came with if it has none. Photos that were removed "
            "are not in it."
        )
    if contents.photos:
        parts.append(
            f"{PHOTO_TABLE}\nWhat is written about each photo of your library, with your private "
            "notes, and where in the book it stands. Any program for spreadsheets can open it. "
            "Words that such a program would take for a formula have a ' before them. Photos that "
            "were removed are not in it."
        )
    if contents.brought:
        parts.append(
            f"{BROUGHT_IN}\nEvery Word file that was sent to the site, just as it was, also those "
            "that were not used."
            + (
                " If pictures were found in one, they are in a folder with its name."
                if any(each.pictures for each in contents.brought)
                else ""
            )
        )
    if faults.missing:
        parts.append(
            f"{_files_are(faults.missing)} missing\nThe server could not find or read what belongs "
            "here. It may still be in the backups:\n" + "\n".join(faults.missing)
        )
    if faults.damaged:
        parts.append(
            f"{_files_are(faults.damaged)} damaged\nWhat the server has here is no longer the same "
            "as what was sent. It is in this file as it is now, and may not open. It may still be "
            "whole in the backups:\n" + "\n".join(faults.damaged)
        )
    parts.append(
        "What is not in it\n"
        + (
            "The originals of the photos, because the file was asked for without them. A photo "
            "that stands in the text is in the Word file, but smaller. Also your notes"
            if contents.photos and contents.without_photos
            else "Your notes"
        )
        + " on chapters, sections, and topics in the outline, and their "
        "status; the private marks and the tags in the text, and the notes of the marks; suggested "
        "changes that are not accepted or rejected yet; comments; earlier versions of texts, "
        "sources, people, "
        + (
            "places, and photos, and the files that photos had before better ones"
            if contents.photos
            else "and places"
        )
        + "; and what is in the trash. All of "
        "these are only on the site and in its backups."
    )
    return "\n\n".join(parts) + "\n"


def _files_are(names: list[str]) -> str:
    return "1 file is" if len(names) == 1 else f"{len(names)} files are"
