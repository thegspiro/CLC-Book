"""The worker's part: it has the smaller copies made of every photo that waits.

Each photo has a process of its own, so that one that ends its process, or never comes to an end,
is known, and stops nothing else. What is done is stored at once, so a job that is cut off loses
only the photo that it was at.
"""

import json
import logging
import shutil
import signal
import subprocess
import sys
import tempfile
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from clcbook.exports import jobs
from clcbook.exports.worker import JobFailed, Running
from clcbook.models import Photo, PhotoLook
from clcbook.photos import PHOTOS, files, store
from clcbook.uploads.store import LEFT_FREE

# After so many the job ends and the next one goes on, behind all that wait. An export waits for
# one of them only: see make().
MOST_AT_ONCE = 20
MOST_SECONDS = 120.0  # for one photo. The largest take a few.
# Beside the package, so that the process finds it whatever the folder of this one is.
_ROOT = Path(__file__).resolve().parents[2]
_log = logging.getLogger("clcbook")


@dataclass(frozen=True)
class _Photo:
    id: int
    sha256: bytes
    original: Path
    small: Path
    large: Path


def make(running: Running) -> None:
    for n in range(MOST_AT_ONCE):
        with running.reading() as db:
            # At least one each time, however many exports follow each other.
            photo = None if n and jobs.exports_wait(db) else _next(db, running.data_dir)
        if photo is None:
            break
        said: dict[str, Any] = {"problem": "no_room"}
        if has_room(running.data_dir):
            said = _made(running, photo)
        now = datetime.now(UTC)
        with running.writing() as db:
            if said.get("later") or said.get("problem") == "no_room":
                store.put_off(db, photo.id, photo.sha256, said["problem"], now)
            elif "problem" in said:
                store.cannot_be_shown(db, photo.id, photo.sha256, said["problem"])
            else:
                size = (said["width"], said["height"])
                store.copies_made(db, photo.id, photo.sha256, *size, said, now)
        if said.get("problem") == "no_room":
            raise JobFailed("no_room")

    def go_on(db: Session) -> None:
        jobs.forget_ended(db, PHOTOS)
        now = datetime.now(UTC)
        if store.next_waiting(db, now) is not None:
            store.ask_for_copies(db, None, now)

    running.finish(go_on)


def has_room(data_dir: Path) -> bool:
    """The database may be on the same drive, and has to be able to go on."""
    return shutil.disk_usage(data_dir).free >= LEFT_FREE + store.COPIES


def _next(db: Session, data_dir: Path) -> _Photo | None:
    photo = store.next_waiting(db, datetime.now(UTC))
    return None if photo is None else file_of(data_dir, photo)


def file_of(data_dir: Path, photo: Photo | PhotoLook) -> _Photo:
    small, large = (files.copy(data_dir, photo, size) for size in ("small", "large"))
    return _Photo(photo.id, photo.sha256, files.original(data_dir, photo), small, large)


def _made(running: Running, photo: _Photo) -> dict[str, Any]:
    """What the process says, or why the photo cannot be shown. With `later` that is no fault of
    the photo, but of the drive or the machine, and may pass."""
    said = said_of(running, photo)
    if "problem" in said and said["problem"] != "no_room":
        # Never more than this: the file's name and what it says are the book's.
        log = "Photo %d cannot be shown: %s, %s"
        _log.warning(log, photo.id, said["problem"], said.get("why"))
    return said


def said_of(running: Running, photo: _Photo) -> dict[str, Any]:
    said = _try(running, photo)
    if said.get("again"):
        said = _try(running, photo)
    if said.get("again") and not files.is_as_sent(photo.original):
        said = {"problem": "photo_unreadable", "why": "not what was sent", "later": True}
    return said


def _try(running: Running, photo: _Photo) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="clcbook-") as name:
        out = Path(name) / "said.json"
        process = _start(photo.original, photo.small, photo.large, out)
        try:
            code = running.wait(process, MOST_SECONDS)
        except JobFailed:
            return {"problem": "photo_too_large", "why": "it took too long", "later": True}
        finally:
            for copy in (photo.small, photo.large):  # if it was ended in the middle of one
                with suppress(OSError):
                    files.part_of(copy, process.pid).unlink(missing_ok=True)
        try:
            said: dict[str, Any] = json.loads(out.read_text(encoding="utf-8"))
        except FileNotFoundError, ValueError:  # it is not there, or was cut off
            if code == -signal.SIGKILL:  # Linux ends a process in this way if memory runs out
                return {"problem": "photo_too_large", "why": "it was killed", "later": True}
            return {"problem": "photo_damaged", "why": f"ended with {code}", "again": True}
        return said | {"later": said.get("problem") == "photo_unreadable"}


def _start(*places: Path) -> subprocess.Popen[bytes]:
    """The process of photos/making.py. It gets nothing of this one's surroundings, which have the
    password of the database."""
    return subprocess.Popen(
        [sys.executable, "-m", "clcbook.photos.making", *map(str, places)],
        cwd=_ROOT,
        env={"PYTHONPATH": str(_ROOT), "PYTHONDONTWRITEBYTECODE": "1"},
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,  # what it says when it crashes can quote the photo's words
        start_new_session=True,  # and so a group of its own, for end_group()
    )
