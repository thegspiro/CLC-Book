"""The Word files that were sent, and the pictures out of them.

DATA_DIR/imports/<sha256>.docx and DATA_DIR/pictures/<sha256>.<ext>, named by what is in them.
Nothing deletes one. Until a file is whole it stands in a folder that backups leave out. There a
Word file that is being sent has the number of its import, and never the name that it came with.
"""

import hashlib
import os
import struct
import tempfile
import time
from contextlib import suppress
from pathlib import Path
from typing import BinaryIO

from clcbook.errors import ApiError
from clcbook.exports.files import PARTIAL

# A picture takes seconds. One that has been there for longer was left by a worker that was cut off.
_LEFT_AFTER_SECONDS = 600
# How the pictures begin that every browser shows.
_BEGINNINGS = {
    b"\x89PNG\r\n\x1a\n": "png",
    b"\xff\xd8\xff": "jpg",
    b"GIF87a": "gif",
    b"GIF89a": "gif",
}
_SHOWN = {".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif"}
# The others are kept too, for whoever wants to open them.
_KEPT = {
    "image/tiff": "tiff",
    "image/bmp": "bmp",
    "image/x-emf": "emf",
    "image/x-wmf": "wmf",
    "image/svg+xml": "svg",
    "image/webp": "webp",
}


def path_of(data_dir: Path, sha256: bytes) -> Path:
    return data_dir / "imports" / f"{sha256.hex()}.docx"


def picture_path(data_dir: Path, name: str) -> Path:
    return data_dir / "pictures" / name


def shown_type(name: str) -> str | None:
    """What the picture is served as. None if not every browser can show it."""
    return _SHOWN.get(Path(name).suffix)


def _sending(data_dir: Path, import_id: int) -> Path:
    return data_dir / "imports" / PARTIAL / f"{import_id}.docx"


def _sync(folder: Path) -> None:
    """Without this, a new name in it could be lost with the power."""
    handle = os.open(folder, os.O_RDONLY)
    try:
        os.fsync(handle)
    finally:
        os.close(handle)


# --- the file while it is sent. Whoever calls these holds the row of the import.


def received(data_dir: Path, import_id: int) -> int:
    try:
        return _sending(data_dir, import_id).stat().st_size
    except FileNotFoundError:
        return 0


def _sum_of_start(path: Path, size: int) -> str:
    found = hashlib.sha256()
    with path.open("rb") as file:
        while size > 0 and (some := file.read(min(size, 1_000_000))):
            found.update(some)
            size -= len(some)
    return found.hexdigest()


def append(data_dir: Path, import_id: int, at: int, chunk: bytes, before: str | None = None) -> int:
    """Adds what is not there yet of a piece that begins at `at`. How many bytes are there now.

    What is there already has to be the same, or two files would be mixed into one: after a break
    somebody may have chosen another. `before` is the sha256 of all that stands before the piece in
    the file that was chosen. Without it only the piece itself is compared.
    """
    size = received(data_dir, import_id)
    if at > size:
        raise ApiError(409, "wrong_place")
    path = _sending(data_dir, import_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    if before is not None and at > 0 and _sum_of_start(path, at) != before:
        raise ApiError(409, "other_file")
    with path.open("ab+", buffering=0) as file:
        file.seek(at)
        there = file.read(len(chunk))
        if there != chunk[: len(there)]:
            raise ApiError(409, "other_file")
        rest = memoryview(chunk)[len(there) :]
        try:
            while rest:
                rest = rest[file.write(rest) :]
            os.fsync(file.fileno())
        except OSError:
            with suppress(OSError):
                file.truncate(size)
            raise
        return file.seek(0, os.SEEK_END)


def keep(data_dir: Path, import_id: int) -> bytes:
    """Gives the whole file its name, also where there is an equal one already. Its sha256.

    What was sent stays under its number as well, as a second name of the same file, until drop()
    is called. So nothing has to be sent again if the database does not take the sha256.
    """
    path = _sending(data_dir, import_id)
    with path.open("rb") as file:
        sha256 = hashlib.file_digest(file, "sha256").digest()
        os.fsync(file.fileno())
    kept = path_of(data_dir, sha256)
    second = path.with_suffix(".whole")
    second.unlink(missing_ok=True)
    try:
        os.link(path, second)
    except OSError:  # not every drive can do this, and then the file has only the new name
        second = path
    second.replace(kept)
    second.unlink(missing_ok=True)  # it stays if `kept` was the same file already
    _sync(kept.parent)
    return sha256


def drop(data_dir: Path, import_id: int) -> None:
    """Removes what was sent so far."""
    _sending(data_dir, import_id).unlink(missing_ok=True)


def clear_unfinished(data_dir: Path) -> None:
    """Removes whatever was sent and not finished. Only for when no import is being sent."""
    folder = data_dir / "imports" / PARTIAL
    if folder.is_dir():
        for path in folder.iterdir():
            path.unlink(missing_ok=True)


# --- pictures


def pixels(data_dir: Path, name: str) -> tuple[int, int] | None:
    """How wide and high it is. None if it is gone, damaged, or of a kind that is not shown.

    Only the first bytes are read, and of a JPEG those that say how long each of its parts is.
    """
    try:
        with picture_path(data_dir, name).open("rb") as file:
            kind = shown_type(name)
            if kind == "image/png":
                width, height = struct.unpack(">16xII", file.read(24))
            elif kind == "image/gif":
                width, height = struct.unpack("<6xHH", file.read(10))
            elif kind == "image/jpeg":
                height, width = _in_jpeg(file)
            else:
                return None
    except OSError, struct.error:
        return None
    return (width, height) if width and height else None


# The parts of a JPEG that begin with its size. The three left out are tables.
_JPEG_SIZES = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}


def _in_jpeg(file: BinaryIO) -> tuple[int, int]:
    file.seek(2)
    while True:
        sign, kind, length = struct.unpack(">BBH", file.read(4))
        if sign != 0xFF or length < 2:
            return 0, 0
        if kind == 0xFF:  # one sign more than is needed may stand before a part
            file.seek(-3, os.SEEK_CUR)
        elif kind in _JPEG_SIZES:
            height, width = struct.unpack(">xHH", file.read(5))
            return height, width
        else:
            file.seek(length - 2, os.SEEK_CUR)


def clear_left_behind(data_dir: Path) -> None:
    """Removes the pictures that a worker which was cut off did not finish."""
    folder = data_dir / "pictures" / PARTIAL
    if not folder.is_dir():
        return
    for path in folder.iterdir():
        if time.time() - path.stat().st_mtime > _LEFT_AFTER_SECONDS:
            path.unlink(missing_ok=True)


def _extension(data: bytes, content_type: str) -> str:
    """By how it begins, because a file can say of anything that it is a PNG."""
    for beginning, extension in _BEGINNINGS.items():
        if data.startswith(beginning):
            return extension
    return _KEPT.get(content_type.lower(), "bin")


def put_picture(data_dir: Path, data: bytes, content_type: str) -> str:
    """Keeps the picture. The name of its file."""
    name = f"{hashlib.sha256(data).hexdigest()}.{_extension(data, content_type)}"
    path = picture_path(data_dir, name)
    if path.is_file() and path.stat().st_size == len(data):
        return name
    folder = path.parent / PARTIAL
    folder.mkdir(parents=True, exist_ok=True)
    handle, copied = tempfile.mkstemp(dir=folder)
    copy = Path(copied)
    try:
        with open(handle, "wb") as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        copy.replace(path)
        _sync(path.parent)
    finally:
        copy.unlink(missing_ok=True)
    return name
