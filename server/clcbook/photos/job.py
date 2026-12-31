"""The worker's part: it has the smaller copies made of every photo that waits.

Each photo has a process of its own, so that one that ends its process, or never comes to an end,
is known, and stops nothing else. What is done is stored at once, so a job that is cut off loses
only the photo that it was at.
"""

import json
import logging
import signal
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from clcbook.exports import jobs
from clcbook.exports.worker import JobFailed, Running
from clcbook.photos import PHOTOS, files, store

# After so many the job ends and the next one goes on, behind all that wait. An export does not
# even wait for that: see make().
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
    for _ in range(MOST_AT_ONCE):
        with running.reading() as db:
            photo = None if jobs.others_wait(db, PHOTOS) else _next(db, running.data_dir)
        if photo is None:
            break
        said = _made(running, photo)
        now = datetime.now(UTC)
        with running.writing() as db:
            if "problem" in said:
                store.cannot_be_shown(db, photo.id, photo.sha256, said["problem"])
            else:
                size = (said["width"], said["height"])
                store.copies_made(db, photo.id, photo.sha256, *size, said, now)

    def go_on(db: Session) -> None:
        jobs.forget_ended(db, PHOTOS)
        if store.next_waiting(db) is not None:
            store.ask_for_copies(db, None, datetime.now(UTC))

    running.finish(go_on)


def _next(db: Session, data_dir: Path) -> _Photo | None:
    photo = store.next_waiting(db)
    if photo is None:
        return None
    small, large = (files.copy(data_dir, photo, size) for size in ("small", "large"))
    return _Photo(photo.id, photo.sha256, files.original(data_dir, photo), small, large)


def _made(running: Running, photo: _Photo) -> dict[str, Any]:
    """What the process says, or why the photo cannot be shown. If the process was ended, or the
    drive was in the way, it is tried once more: the machine may have been short of memory just
    then, or the folder have been emptied."""
    said = _try(running, photo)
    if said.get("again"):
        said = _try(running, photo)
    if said.get("problem") == "no_room":
        raise JobFailed("no_room")
    if "problem" in said:
        # Never more than this: the file's name and what it says are the book's.
        log = "Photo %d cannot be shown: %s, %s"
        _log.warning(log, photo.id, said["problem"], said.get("why"))
    return said


def _try(running: Running, photo: _Photo) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="clcbook-") as name:
        out = Path(name) / "said.json"
        process = _start(photo.original, photo.small, photo.large, out)
        try:
            code = running.wait(process, MOST_SECONDS)
        except JobFailed:
            return {"problem": "photo_too_large", "why": "it took too long", "again": True}
        try:
            said: dict[str, Any] = json.loads(out.read_text(encoding="utf-8"))
        except FileNotFoundError, ValueError:  # it is not there, or was cut off
            # Linux ends a process in this way if memory runs out.
            problem = "photo_too_large" if code == -signal.SIGKILL else "photo_damaged"
            return {"problem": problem, "why": f"ended with {code}", "again": True}
        return said | {"again": said.get("problem") == "photo_unreadable"}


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
