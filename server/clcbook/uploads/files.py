"""The large files on the drive: DATA_DIR/kept/<sha256>.<extension>, named by what is in them.

Nothing changes or deletes one, but one that the drive has damaged is mended when the same file is
sent again. Until a file is whole it stands in a folder that backups leave out, under the number of
its upload, and never under the name that it came with.

What can be made again from a kept file, such as a smaller copy of a photo, belongs in
DATA_DIR/made/. Backups and restores leave that folder out: ops/backup/common.sh.
"""

import hashlib
import os
import re
import secrets
import tempfile
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path

from clcbook.errors import ApiError
from clcbook.exports.files import PARTIAL

# So much at most is read to tell what kind of file it is.
BEGINNING = 4096
_COPY = "copy-"  # and never a number, which would be an upload
_EXTENSION = re.compile(r"[a-z0-9]{1,10}")


def path_of(data_dir: Path, sha256: bytes, extension: str) -> Path:
    if not _EXTENSION.fullmatch(extension):
        raise ValueError("an extension has 1 to 10 small letters and digits, and no dot")
    return data_dir / "kept" / f"{sha256.hex()}.{extension}"


def _partial(data_dir: Path) -> Path:
    return data_dir / "kept" / PARTIAL


def _sending(data_dir: Path, upload_id: int) -> Path:
    return _partial(data_dir) / str(upload_id)


def _second(data_dir: Path, upload_id: int) -> Path:
    return _partial(data_dir) / f"{upload_id}.whole"


def _sync(folder: Path) -> None:
    """Without this, a new name in it could be lost with the power."""
    handle = os.open(folder, os.O_RDONLY)
    try:
        os.fsync(handle)
    finally:
        os.close(handle)


# --- the file while it is sent. Whoever calls these holds the row of the upload.


def received(data_dir: Path, upload_id: int) -> int:
    try:
        return _sending(data_dir, upload_id).stat().st_size
    except FileNotFoundError:
        return 0


def last_piece_at(data_dir: Path, upload_id: int) -> datetime | None:
    """None if nothing of it is here."""
    try:
        return datetime.fromtimestamp(_sending(data_dir, upload_id).stat().st_mtime, UTC)
    except FileNotFoundError:
        return None


def append(data_dir: Path, upload_id: int, at: int, chunk: bytes) -> int:
    """Adds what is not there yet of a piece that begins at `at`. How many bytes are there now.

    What is there already has to be the same, or two files would be mixed into one. If the drive
    is full, everything is as it was before.
    """
    size = received(data_dir, upload_id)
    if at > size:
        raise ApiError(409, "wrong_place", received=size)
    path = _sending(data_dir, upload_id)
    path.parent.mkdir(parents=True, exist_ok=True)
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


def beginning(data_dir: Path, upload_id: int, count: int = BEGINNING) -> bytes:
    with _sending(data_dir, upload_id).open("rb") as file:
        return file.read(count)


def _is_whole(kept: Path, size: int, sha256: bytes) -> bool:
    """False too for one that the drive has damaged. The good one then takes its place."""
    try:
        if kept.stat().st_size != size:
            return False
        with kept.open("rb") as file:
            return hashlib.file_digest(file, "sha256").digest() == sha256
    except OSError:  # not there, or it cannot be read
        return False


def keep(data_dir: Path, upload_id: int, extension: str) -> bytes:
    """Gives the whole file its name, unless there is an equal one. That one is read, to
    be sure. The sha256 of both.

    What was sent stays under its number as well, as a second name of the same file, until drop()
    is called. So nothing has to be sent again if the database does not take the sha256.
    """
    path = _sending(data_dir, upload_id)
    with path.open("rb") as file:
        sha256 = hashlib.file_digest(file, "sha256").digest()
        os.fsync(file.fileno())
        size = file.seek(0, os.SEEK_END)
    kept = path_of(data_dir, sha256, extension)
    if _is_whole(kept, size, sha256):
        return sha256
    second = _second(data_dir, upload_id)
    second.unlink(missing_ok=True)
    try:
        os.link(path, second)
    except OSError:  # not every drive can do this, and then the file has only the new name
        second = path
    second.replace(kept)
    _sync(kept.parent)
    _sync(data_dir)  # for the very first, whose folder is new
    return sha256


def scratch(data_dir: Path, job_id: int) -> Path:
    """For a copy of a file that is on the server already, for keep_copy(). Another worker may be
    at the same job, if one was away for long, so each has a name of its own."""
    folder = _partial(data_dir)
    folder.mkdir(parents=True, exist_ok=True)
    return folder / f"{_COPY}{job_id}-{secrets.token_hex(4)}"


def clear_scratch(data_dir: Path, others: set[int]) -> None:
    """Removes what a worker that was ended left, but nothing of these jobs, which go on."""
    for path in _partial(data_dir).glob(f"{_COPY}*"):
        if path.name.split("-")[1] not in {str(job_id) for job_id in others}:
            path.unlink(missing_ok=True)


def keep_copy(data_dir: Path, path: Path, sha256: bytes, size: int, extension: str) -> None:
    """The same as keep(), of a whole file of whose content this is the sum."""
    kept = path_of(data_dir, sha256, extension)
    if _is_whole(kept, size, sha256):
        return
    path.replace(kept)
    _sync(kept.parent)
    _sync(data_dir)


def keep_content(data_dir: Path, content: bytes, sha256: bytes, extension: str) -> None:
    """The same of what was read already. Several can do this at once, and beside the worker."""
    folder = _partial(data_dir)
    folder.mkdir(parents=True, exist_ok=True)
    handle, name = tempfile.mkstemp(prefix="content-", dir=folder)
    copy = Path(name)
    try:
        with open(handle, "wb") as file:
            file.write(content)
            file.flush()
            os.fsync(file.fileno())
        keep_copy(data_dir, copy, sha256, len(content), extension)
    finally:
        copy.unlink(missing_ok=True)


def drop(data_dir: Path, upload_id: int) -> None:
    """Removes what was sent so far. A kept file stays."""
    _sending(data_dir, upload_id).unlink(missing_ok=True)
    _second(data_dir, upload_id).unlink(missing_ok=True)


def unfinished(data_dir: Path) -> set[int]:
    """The uploads of which something is here."""
    folder = _partial(data_dir)
    if not folder.is_dir():
        return set()
    names = (path.name.removesuffix(".whole") for path in folder.iterdir())
    return {int(name) for name in names if name.isascii() and name.isdigit()}
