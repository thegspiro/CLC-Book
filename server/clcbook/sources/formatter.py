"""Footnotes and the bibliography of a book, made by the same code as in the browser.

That code is citations/, in TypeScript, so Node runs it.
"""

import json
import os
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TypeGuard

Json = dict[str, Any]

_SERVER = Path(__file__).resolve().parents[2]
# Beside the package in the image, and beside server/ in the source tree.
CITATIONS_DIR = next(
    (path for path in (_SERVER / "citations", _SERVER.parent / "citations") if path.is_dir()),
    _SERVER / "citations",
)
TIME_LIMIT_SECONDS: float = 120


class FormatterError(Exception):
    """Says what went wrong, and nothing of what was in the book."""


@dataclass(frozen=True)
class FormattedBook:
    chapters: list[list[Json]]
    """For each chapter its notes, as {"id", "runs", "missing"}."""
    bibliography: list[Json]
    """The entries in order, as {"id", "runs"}."""


def format_book(edition: str, sources: list[Json], chapters: list[list[Json]]) -> FormattedBook:
    """Formats every footnote and the bibliography.

    A source is {"id", "kind", "fields", "always_listed"}. A chapter is the attributes of its
    footnotes, in the order of the text.
    """
    book = json.dumps({"edition": edition, "sources": sources, "chapters": chapters})
    status, answer, errors = _run(book)
    if status != 0:
        # The last line is that of cli.ts, which gives only the kind of error. What Node itself
        # says can quote the book.
        lines = errors.decode(errors="replace").splitlines()
        reason = lines[-1] if lines and lines[-1].startswith("The formatter failed: ") else ""
        raise FormatterError(reason or f"The formatter ended with status {status}")
    formatted = _read(answer, len(chapters))
    if formatted is None:
        raise FormatterError("The formatter gave an answer that makes no sense")
    return formatted


# The errors of subprocess and json carry what was read. So they end here, and FormatterError is
# raised where no other error is being handled, or it would bring them along.
def _run(book: str) -> tuple[int, bytes, bytes]:
    problem: str
    try:
        done = subprocess.run(
            ["node", str(CITATIONS_DIR / "src" / "cli.ts")],
            input=book.encode(),
            capture_output=True,
            timeout=TIME_LIMIT_SECONDS,
            env={"PATH": os.environ.get("PATH", os.defpath)},
            check=False,
        )
        return done.returncode, done.stdout, done.stderr
    except subprocess.TimeoutExpired:
        problem = "The formatter took too long"
    except OSError as error:
        problem = f"Node could not be started: {error.strerror}"
    raise FormatterError(problem)


def _read(answer: bytes, chapter_count: int) -> FormattedBook | None:
    try:
        result = json.loads(answer)
    except ValueError:
        return None
    if not isinstance(result, dict):
        return None
    chapters, bibliography = result.get("chapters"), result.get("bibliography")
    if (
        not isinstance(chapters, list)
        or len(chapters) != chapter_count
        or not all(_is_list_of_objects(chapter) for chapter in chapters)
        or not _is_list_of_objects(bibliography)
    ):
        return None
    return FormattedBook(chapters=chapters, bibliography=bibliography)


def _is_list_of_objects(value: object) -> TypeGuard[list[Json]]:
    return isinstance(value, list) and all(isinstance(each, dict) for each in value)
