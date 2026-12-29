"""Runs Typst in a process of its own, which turns a book into a PDF or into pictures.

The process, `python -m clcbook.exports.typesetting FOLDER KIND`, reads FOLDER/book.json and
writes into FOLDER only: book.pdf, or 1.png and 2.png, and last of all done.json. A crash ends
that process and not the server. The words of the book reach Typst as data, never as code.

No message of Typst's that stopped it is passed on, because it can quote the book. The log
has only the place in the templates.
"""

import json
import logging
import re
import subprocess
import sys
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, TypedDict, cast

import typst

from clcbook.exports.looks import LOOKS, PAGE_SIZES, typeset_dir

_log = logging.getLogger("clcbook")

Kind = Literal["draft", "pages"]

PICTURES = 2  # the most pages that are made into pictures
DOTS_PER_INCH = 110
_WARNING_LENGTH = 200


class Text(TypedDict):
    t: Literal["text"]
    s: str
    b: bool
    i: bool


class LineBreak(TypedDict):
    t: Literal["br"]


class Note(TypedDict):
    t: Literal["note"]
    runs: list[Run]


class Needed(TypedDict):
    """A place where a source is still needed."""

    t: Literal["needed"]


type Run = Text | LineBreak | Note | Needed


class Paragraph(TypedDict):
    t: Literal["p"]
    runs: list[Run]


class Heading(TypedDict):
    t: Literal["h"]
    level: Literal[1, 2]  # a section or a topic
    runs: list[Run]


class Quote(TypedDict):
    t: Literal["quote"]
    blocks: list[Block]


class List(TypedDict):
    t: Literal["list"]
    ordered: bool
    items: list[list[Block]]


class SceneBreak(TypedDict):
    t: Literal["break"]


type Block = Paragraph | Heading | Quote | List | SceneBreak


class Piece(TypedDict):
    kind: Literal["part", "chapter", "page"]
    number: int | None
    title: str
    blocks: list[Block]


class Book(TypedDict):
    look: str
    page_size: str
    date: str  # as printed: December 29, 2026
    title: str
    subtitle: str
    author: str
    title_page: bool
    contents: bool
    pieces: list[Piece]


class TypesettingError(Exception):
    def __init__(self, code: str = "typesetting_failed") -> None:
        super().__init__(code)
        self.code = code


@dataclass
class Typeset:
    pages: int  # of the PDF, or how many pictures there are
    notices: list[str]


def start(folder: Path, book: Book, kind: Kind) -> subprocess.Popen[bytes]:
    """Begins to typeset the book in this folder. When it has ended, call result()."""
    folder = folder.resolve()
    (folder / "book.json").write_text(json.dumps(book), encoding="utf-8")
    # Beside the package, so that the process finds it whatever the folder of this one is.
    root = Path(__file__).resolve().parents[2]
    return subprocess.Popen(
        [sys.executable, "-m", __spec__.name, str(folder), kind],
        cwd=root,
        # Nothing of this process's own environment, which holds the database's password.
        env={"PYTHONPATH": str(root), "PYTHONDONTWRITEBYTECODE": "1"},
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,  # a crash can quote the book
    )


def result(folder: Path, code: int) -> Typeset:
    """What the process made, given the code with which it ended."""
    try:
        done: dict[str, Any] = json.loads((folder / "done.json").read_text(encoding="utf-8"))
    except FileNotFoundError, ValueError:  # it is not there, or was cut off
        done = {}
    if code != 0 or "pages" not in done:
        _log.error("typesetting ended with code %s: %s", code, done.get("error", "no reason given"))
        raise TypesettingError
    warnings: list[str] = [warning[:_WARNING_LENGTH] for warning in done["warnings"]]
    for warning in warnings:
        _log.warning("typesetting: %s", warning)
    if any("font" in warning for warning in warnings):
        raise TypesettingError
    return Typeset(done["pages"], ["check_pages"] if warnings else [])


# --- in the process


def _compile(folder: Path, kind: Kind) -> dict[str, Any]:
    words = (folder / "book.json").read_text(encoding="utf-8")
    book: Book = json.loads(words)
    width, height = PAGE_SIZES[book["page_size"]]
    templates = typeset_dir() / "book"
    compiler = typst.Compiler(
        templates / f"{kind}.typ",
        root=templates,  # and so no file outside it can be read
        font_paths=typst.Fonts(
            include_system_fonts=False,
            include_embedded_fonts=False,
            font_paths=sorted({font.parent for font in LOOKS[book["look"]].fonts}),
        ),
        sys_inputs={"book": words, "width": str(width), "height": str(height)},
    )
    day = datetime.strptime(book["date"], "%B %d, %Y").replace(tzinfo=UTC)
    if kind == "draft":
        pdf, warnings = compiler.compile_with_warnings(format="pdf", timestamp=day)
        (folder / "book.pdf").write_bytes(cast(bytes, pdf))
        pages = int(json.loads(compiler.query("<pages>", field="value", one=True)))
    else:
        made, warnings = compiler.compile_with_warnings(
            format="png", ppi=DOTS_PER_INCH, timestamp=day
        )
        # One page comes by itself, and more than one in a list.
        pictures = cast(list[bytes], made if isinstance(made, list) else [made])[:PICTURES]
        for number, picture in enumerate(pictures, 1):
            (folder / f"{number}.png").write_bytes(picture)
        pages = len(pictures)
    return {"pages": pages, "warnings": [warning.message for warning in warnings]}


def _place(error: Exception) -> str:
    """The kind of an error and its place in the templates, without its message."""
    found = re.search(r"┌─ (\S+:\d+:\d+)", getattr(error, "diagnostic", ""))
    return type(error).__name__ + (f" at {found.group(1)}" if found else "")


def main(folder: Path, kind: Kind) -> int:
    try:
        done = _compile(folder, kind)
    except Exception as error:
        done = {"error": _place(error)}
    part = folder / "done.json.part"
    part.write_text(json.dumps(done), encoding="utf-8")
    part.replace(folder / "done.json")
    return 1 if "error" in done else 0


if __name__ == "__main__":
    raise SystemExit(main(Path(sys.argv[1]), cast(Kind, sys.argv[2])))
