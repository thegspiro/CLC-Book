"""Finished files: DATA_DIR/exports/<sha256>.pdf, .docx, or .zip, named by what is in them.

Two exports that came out the same share one file. A file is first copied into a folder that
backups leave out, so that whatever is under its own name is whole and safely on the drive.

Beside them is a note that stays when the last of them is deleted. ops/backup/backup.sh takes a
DATA_DIR without any file for a drive that is not mounted, if it has saved files from it before.
"""

import hashlib
import logging
import os
import tempfile
import time
import unicodedata
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date
from pathlib import Path

PARTIAL = ".clcbook-partial"  # the same name as in ops/backup/common.sh
# Copying a file takes seconds. One that has been there for longer was left by a worker that was
# cut off.
_LEFT_AFTER_SECONDS = 600
_CHUNK = 1024 * 1024
NOTE = "about-this-folder.txt"
# These words never change: a backup would report a note that is not the same as its copy.
_NOTE_WORDS = """\
This folder holds the PDFs that were made on the Export screen of the book.
To delete a PDF, delete it on that screen, not here.
Leave this file here. It stays when there are no PDFs, so that a backup can tell
an empty folder from a drive that is missing.
"""
_log = logging.getLogger("clcbook")

# In a file's name, on any system: 255 bytes, and Windows refuses these signs.
_NAME_BYTES = 255
_REFUSED = frozenset('<>:"/\\|?*')
UNTITLED = "Book"


def path_of(data_dir: Path, sha256: bytes, suffix: str) -> Path:
    """The suffix says what kind of file it is, and has its dot."""
    return data_dir / "exports" / f"{sha256.hex()}{suffix}"


def _partial(data_dir: Path) -> Path:
    return data_dir / "exports" / PARTIAL


def clear_left_behind(data_dir: Path) -> None:
    """Removes the copies that a worker which was cut off did not finish."""
    folder = _partial(data_dir)
    if not folder.is_dir():
        return
    for path in folder.iterdir():
        if time.time() - path.stat().st_mtime > _LEFT_AFTER_SECONDS:
            path.unlink(missing_ok=True)


class Incoming:
    """A file that is on the drive, but not yet under its own name."""

    def __init__(self, data_dir: Path, copy: Path, sha256: bytes, size: int, suffix: str) -> None:
        self._data_dir = data_dir
        self._copy = copy
        self.sha256 = sha256
        self.bytes = size
        self._suffix = suffix

    def put(self) -> None:
        """Gives it its name, also where there is an equal file already."""
        path = path_of(self._data_dir, self.sha256, self._suffix)
        self._copy.replace(path)
        _leave_note(self._data_dir)
        folder = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(folder)  # or the name could be lost with the power
        finally:
            os.close(folder)


def _leave_note(data_dir: Path) -> None:
    """Only with a finished file. At a start it would hide from the backup that a drive is not
    mounted.

    If it cannot be written, the file is there all the same, and the next one brings the note.
    """
    note = data_dir / "exports" / NOTE
    try:
        if note.exists():
            return
        handle, name = tempfile.mkstemp(dir=_partial(data_dir), suffix=".txt")
        copy = Path(name)
        try:
            with open(handle, "wb") as file:
                file.write(_NOTE_WORDS.encode())
                file.flush()
                os.fsync(file.fileno())
            copy.replace(note)
        finally:
            copy.unlink(missing_ok=True)
    except OSError as error:
        _log.warning("no note beside the exports: %s %s", type(error).__name__, error.errno)


@contextmanager
def incoming(data_dir: Path, source: Path) -> Iterator[Incoming]:
    """Copies the file in, which keeps its suffix. Unless it is put in its place meanwhile, the
    copy goes again."""
    folder = _partial(data_dir)
    folder.mkdir(parents=True, exist_ok=True)
    handle, name = tempfile.mkstemp(dir=folder, suffix=source.suffix)
    copy = Path(name)
    try:
        found, size = hashlib.sha256(), 0
        with source.open("rb") as given, open(handle, "wb") as taken:
            while chunk := given.read(_CHUNK):
                found.update(chunk)
                size += taken.write(chunk)
            taken.flush()
            os.fsync(taken.fileno())
        yield Incoming(data_dir, copy, found.digest(), size, source.suffix)
    finally:
        copy.unlink(missing_ok=True)


@contextmanager
def making(data_dir: Path, job_id: int, suffix: str) -> Iterator[Path]:
    """An empty file for what is too large to be made elsewhere and copied. It goes again, unless
    it is put in its place meanwhile. What an earlier try at the same job left goes first, because
    this one may need the room."""
    folder = _partial(data_dir)
    folder.mkdir(parents=True, exist_ok=True)
    for left in folder.glob(f"{job_id}-*"):
        left.unlink(missing_ok=True)
    handle, name = tempfile.mkstemp(dir=folder, prefix=f"{job_id}-", suffix=suffix)
    os.close(handle)
    path = Path(name)
    try:
        yield path
    finally:
        path.unlink(missing_ok=True)


def remove(data_dir: Path, sha256: bytes, suffix: str) -> None:
    """If it cannot be removed, it only takes up room, so that stops nothing."""
    try:
        path_of(data_dir, sha256, suffix).unlink(missing_ok=True)
    except OSError as error:
        _log.warning("a file of an export stays: %s %s", type(error).__name__, error.errno)


def plain_name(name: str, room: int) -> str:
    """What every system takes of a name, in at most so many bytes. It can be empty."""
    clean = "".join(
        " "
        if char in _REFUSED or unicodedata.category(char) == "Cc"
        # Marks of direction print nothing, and could show the name in another order.
        else ""
        if unicodedata.category(char) in ("Cf", "Cs")
        else char
        for char in name
    )
    clean = " ".join(clean.split()).lstrip(". ")
    return clean.encode()[:room].decode(errors="ignore").strip()


def download_name(title: str, kind: str, day: date, suffix: str) -> str:
    """`Title, editing draft, 2026-12-29.pdf`, with a title that every system takes."""
    end = f", {kind}, {day:%Y-%m-%d}{suffix}"
    return (plain_name(title, _NAME_BYTES - len(end.encode())) or UNTITLED) + end
