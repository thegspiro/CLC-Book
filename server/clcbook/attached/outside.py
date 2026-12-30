"""Has files read and drawn by a process of its own, which can crash without harm: reading.py."""

import json
import os
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path

from clcbook.attached.words import ReadingError
from clcbook.exports.typesetting import end_group

_ROOT = Path(__file__).resolve().parents[2]
READ_SECONDS = 600
DRAW_SECONDS = 30

# How a process is waited for: with it, and for so many seconds at most.
type Wait = Callable[[subprocess.Popen[bytes], float], int]


def read(path: Path, extension: str, wait: Wait) -> tuple[list[tuple[str, bool]], bool]:
    """The words of each page, and whether that is only a scan; and whether these are pages."""
    found = json.loads(_run("read", path, extension, wait, READ_SECONDS))
    return [(page["words"], page["is_scan"]) for page in found["pages"]], found["has_pages"]


def scanned(path: Path, n: int, wait: Wait) -> str:
    # Tesseract has a limit of its own, which ends first.
    words: str = json.loads(_run("scan", path, str(n), wait, 180))
    return words


def draw(path: Path, n: int, width: int) -> bytes:
    def wait(process: subprocess.Popen[bytes], seconds: float) -> int:
        try:
            return process.wait(timeout=seconds)
        except subprocess.TimeoutExpired:
            raise ReadingError("took_too_long") from None

    return _run("draw", path, f"{n},{width}", wait, DRAW_SECONDS)


def _run(what: str, path: Path, about: str, wait: Wait, seconds: float) -> bytes:
    with tempfile.TemporaryDirectory(prefix="clcbook-") as name:
        process = subprocess.Popen(
            [sys.executable, "-m", "clcbook.attached.reading", what, str(path), about, name],
            cwd=_ROOT,
            # Nothing of this process's own, which holds the database's password.
            env={
                "PYTHONPATH": str(_ROOT),
                "PYTHONDONTWRITEBYTECODE": "1",
                "PATH": os.environ.get("PATH", os.defpath),
            },
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,  # it could quote the text
            start_new_session=True,  # and so a group of its own, for end_group()
        )
        try:
            code = wait(process, seconds)
        finally:
            end_group(process)
        folder = Path(name)
        if code == 0:
            return (folder / "made").read_bytes()
        why = folder / "why"
        raise ReadingError(why.read_text() if why.is_file() else "reading_failed")
