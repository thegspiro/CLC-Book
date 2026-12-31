"""Runs Typst in a process of its own, which turns a book into a PDF or into pictures.

A Word file is made in such a process too, by word_file.py and without Typst. So it has the words
of the PDF, the formatter of citations included, and can be ended in the same way.

The process, `python -m clcbook.exports.typesetting FOLDER KIND`, reads FOLDER/book.json and
writes into FOLDER only: book.pdf, book.docx, or 1.png and 2.png, and last of all done.json. The
photos of a reading copy or a Word file are made in FOLDER/photos first: see photos.py. A crash ends
that process and not the server. The words of the book reach Typst as data, never as code.

If the book cites sources, the process first has the formatter of citations put them into words.
That is Node, in one more process, so whoever ends this one has to use end_group().

A book with an index may have to be laid out more than once, and the index or the bibliography alone
needs the pages of the whole book. A layout takes far more memory than all else here, and Typst
keeps it. So each of these has a process of its own too, one after another: `FOLDER layout`.

No message of Typst's that stopped it is passed on, because it can quote the book. The log
has only the place in the templates.
"""

import json
import logging
import os
import re
import shutil
import signal
import subprocess
import sys
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, NotRequired, TypedDict, cast

import typst

from clcbook.exports import word_file
from clcbook.exports.looks import LOOKS, PAGE_SIZES, typeset_dir
from clcbook.sources import formatter

_log = logging.getLogger("clcbook")

Kind = Literal["draft", "reading", "word", "pages"]
# A part of the book that can be made as a PDF of its own.
type Only = Literal["bibliography", "index", "photos"]

PHOTOS = "photos"  # the folder of the pictures, in that of the book

MOST_TIMES_SET_AGAIN = 3  # to put marks for the index on the page of their word
PICTURES = 2  # the most pages that are made into pictures
DOTS_PER_INCH = 110
_WARNING_LENGTH = 200
# Beside the package, so that the process finds it whatever the folder of this one is.
_ROOT = Path(__file__).resolve().parents[2]
# Pictures have 20 seconds in all (pictures.py). If the formatter hangs, it has to be over before
# that, or nothing would say what it was. A PDF has ten minutes, and the formatter its own limit.
PICTURES_FORMATTER_SECONDS = 10.0

type Json = dict[str, Any]


class Text(TypedDict):
    t: Literal["text"]
    s: str
    b: bool
    i: bool
    # Only what the formatter of citations writes has these.
    sc: NotRequired[bool]  # small capitals
    sup: NotRequired[bool]
    sub: NotRequired[bool]
    # The marks for the index in it: after how many of its characters, the number of the mark, and
    # whether a passage ends there. A line break counts as one, and U+200B as none.
    marks: NotRequired[list[tuple[int, int, bool]]]


class LineBreak(TypedDict):
    t: Literal["br"]


class Note(TypedDict):
    t: Literal["note"]
    runs: list[Run]
    mark: NotRequired[int]  # for the index, if anything in it is tagged
    spots: NotRequired[list[NoteSpot]]  # in place of that, for a Word file


class NoteSpot(TypedDict):
    """A mark for the index in a note: the parts that were typed, up to the one that it is in, and
    after how many characters of that. The formatter of citations may put others between them."""

    mark: int
    parts: list[str]
    at: int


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


class Photo(TypedDict):
    """It stands in no quote and no list. `path` begins at the folder of the book, as in
    "/photos/1.pdf", and is null if there is no picture to print, but a box in its place."""

    t: Literal["photo"]
    id: str  # of the block in its text
    path: str | None
    size: Literal["text", "half", "page"]
    width: int  # in pixels, upright. Its shape comes from these.
    height: int
    caption: list[Run]
    credit: str
    listed: list[Run]  # what the list of photos says
    mark: int  # its number, for that list and for the index


type Block = Paragraph | Heading | Quote | List | SceneBreak | Photo


class Piece(TypedDict):
    kind: Literal["part", "chapter", "page"]
    number: int | None
    title: str
    blocks: list[Block]
    marks: NotRequired[list[int]]  # for the index, if no line of it prints that could have them


class Citations(TypedDict):
    """What format_book() takes, with a chapter for each of the pieces."""

    edition: str
    sources: list[Json]
    chapters: list[list[Json]]
    bibliography: bool  # whether it is printed


class IndexPlace(TypedDict):
    """The template looks up on which page the mark is."""

    mark: int
    end: int | None  # the mark at the end of a passage
    note: int | None  # the number of the footnote that it is in
    photo: NotRequired[bool]  # they are in a photo there, and its page is in italics


class IndexSub(TypedDict):
    words: str
    places: list[IndexPlace]


class IndexEntry(TypedDict):
    name: str
    letter: str
    places: list[IndexPlace]
    subs: list[IndexSub]
    points_to: list[str]  # "see", or "see also" if it has anything else


class Book(TypedDict):
    look: str
    page_size: str
    date: str  # as printed: December 29, 2026
    title: str
    subtitle: str
    author: str
    title_page: bool
    names_note: NotRequired[str]  # on a page after the title page, if names were changed
    contents: bool
    pieces: list[Piece]
    # The process takes these out, and puts what they become into the notes and the bibliography.
    citations: NotRequired[Citations]
    bibliography: list[list[Run]]  # its entries
    # Without all that is before it, and from the page that it has in the whole book. The process
    # finds out which that is.
    bibliography_only: bool
    index: list[IndexEntry]  # sorted
    index_only: bool  # as bibliography_only
    first_page: int
    # The files of the photos, by the path of each: see originals() in photos.py. The process takes
    # these out and makes the pictures.
    originals: NotRequired[dict[str, Json]]
    pictures_left_out: NotRequired[bool]  # only their room is kept, to find out the pages
    # Whether the book has a list of its photos, and whether that is made alone.
    photo_list: NotRequired[bool]
    photos_only: NotRequired[bool]
    # The page of each mark, by its number. Only for the index alone, which has no text before it
    # to find them in. The process finds these out too.
    index_pages: NotRequired[dict[str, int]]
    # As index_pages, for the list of photos alone: the mark and the page of each, in their order.
    photo_places: NotRequired[list[tuple[int, int]]]
    # Marks that would be on the page after that of their word. The process finds them.
    early_marks: NotRequired[list[int]]


class TypesettingError(Exception):
    def __init__(self, code: str = "typesetting_failed") -> None:
        super().__init__(code)
        self.code = code


@dataclass
class Typeset:
    pages: int  # of the PDF, or how many pictures there are. 0 if only Word can count them.
    notices: list[str]


def start(folder: Path, book: Book, kind: Kind) -> subprocess.Popen[bytes]:
    """Begins to typeset the book in this folder. When it has ended, call result()."""
    folder = folder.resolve()
    (folder / "book.json").write_text(json.dumps(book), encoding="utf-8")
    return subprocess.Popen(
        [sys.executable, "-m", __spec__.name, str(folder), kind],
        cwd=_ROOT,
        env=_environment(),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,  # a crash can quote the book
        start_new_session=True,  # and so a group of its own, for end_group()
    )


def _environment() -> dict[str, str]:
    """Nothing of this process's own, which holds the database's password. The formatter needs to
    find Node."""
    return {
        "PYTHONPATH": str(_ROOT),
        "PYTHONDONTWRITEBYTECODE": "1",
        "PATH": os.environ.get("PATH", os.defpath),
    }


def end_group(process: subprocess.Popen[bytes]) -> None:
    """Ends it with all that it started, also if it has ended by itself and left something."""
    # A process that was started in another way leads no group, and then there is none.
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)
    process.kill()  # does nothing to one that has ended
    process.wait()


def result(folder: Path, code: int) -> Typeset:
    """What the process made, given the code with which it ended."""
    try:
        done: dict[str, Any] = json.loads((folder / "done.json").read_text(encoding="utf-8"))
    except FileNotFoundError, ValueError:  # it is not there, or was cut off
        done = {}
    if code != 0 or "pages" not in done:
        _log.error("typesetting ended with code %s: %s", code, done.get("error", "no reason given"))
        raise TypesettingError(done.get("code", "typesetting_failed"))
    warnings: list[str] = [warning[:_WARNING_LENGTH] for warning in done["warnings"]]
    for warning in warnings:
        _log.warning("typesetting: %s", warning)
    if any("font" in warning for warning in warnings):
        raise TypesettingError
    notices = ["check_pages"] if warnings else []
    if done.get("late"):
        _log.warning("typesetting: marks for the index are still late: %d", len(done["late"]))
        notices.append("check_index")
    if unread := done.get("unread"):
        _log.warning("typesetting: photos that could not be read: %d", unread)
        notices.append(f"photo_unread:{unread}")
    return Typeset(done["pages"], notices)


# --- in the process


class _Failed(TypesettingError):
    """Has a reason that may be logged."""

    def __init__(self, code: str, reason: str) -> None:
        super().__init__(code)
        self.reason = reason


def notes_in(blocks: list[Block]) -> Iterator[Note]:
    """The footnotes, in the order of the text."""
    for block in blocks:
        match block["t"]:
            case "p" | "h":
                yield from (run for run in block["runs"] if run["t"] == "note")
            case "quote":
                yield from notes_in(block["blocks"])
            case "list":
                for item in block["items"]:
                    yield from notes_in(item)
            case "break" | "photo":
                pass


def _runs(formatted: Json) -> list[Run]:
    """The runs of a note or an entry, which has other names for the same things."""
    runs: list[Run] = []
    for given in formatted["runs"]:
        run: Text = {
            "t": "text",
            "s": given["text"],
            "b": given.get("bold", False),
            "i": given.get("italic", False),
        }
        if given.get("small_caps"):
            run["sc"] = True
        if given.get("superscript"):
            run["sup"] = True
        if given.get("subscript"):
            run["sub"] = True
        runs.append(run)
    return runs


def put_into_words(book: Book) -> None:
    """Fills in the footnotes and the bibliography, if the book cites anything.

    Notes that are only words come back from the formatter as they were typed.
    """
    citations = book.pop("citations", None)
    if citations is None:
        return
    try:
        made = formatter.format_book(
            citations["edition"], citations["sources"], citations["chapters"]
        )
    except formatter.FormatterError as error:
        raise _Failed("citations_failed", str(error)) from None
    for piece, formatted in zip(book["pieces"], made.chapters, strict=True):
        for note, its in zip(notes_in(piece["blocks"]), formatted, strict=True):
            note["runs"] = _runs(its)
    if citations["bibliography"]:
        book["bibliography"] = [_runs(entry) for entry in made.bibliography]


@contextmanager
def _compiler(folder: Path, book: Book, kind: Kind) -> Iterator[typst.Compiler]:
    """No file outside its root can be read. If the book has photos, that is their folder, where the
    templates are lent to it."""
    width, height = PAGE_SIZES[book["page_size"]]
    root = templates = typeset_dir() / "book"
    lent = folder / "templates"
    if (folder / PHOTOS).is_dir():
        shutil.copytree(templates, lent, dirs_exist_ok=True)
        root, templates = folder, lent
    try:
        yield _of(templates / f"{kind}.typ", root, book, str(width), str(height))
    finally:
        shutil.rmtree(lent, ignore_errors=True)


def _of(main: Path, root: Path, book: Book, width: str, height: str) -> typst.Compiler:
    return typst.Compiler(
        main,
        root=root,
        font_paths=typst.Fonts(
            include_system_fonts=False,
            include_embedded_fonts=False,
            font_paths=sorted({font.parent for font in LOOKS[book["look"]].fonts}),
        ),
        sys_inputs={"book": json.dumps(book), "width": width, "height": height},
    )


def _asked(compiler: typst.Compiler, label: str) -> Any:
    """What the template tells."""
    try:
        return json.loads(compiler.query(label, field="value", one=True))
    except RuntimeError:
        compiler.compile()  # its error has the place in the templates, and that of asking has not
        raise


def _make_pictures(folder: Path, book: Book) -> int:
    """Puts the photos into the folder. One that cannot be read has no path from here on, and is a
    box, as is one of which that was known before. How many boxes there are."""
    from clcbook.exports import photos  # which needs this module

    if "originals" not in book:  # this book shows no photos
        return 0
    wanted = book.pop("originals")

    def run(folder: Path) -> int:
        # In the group of this process, as a layout is.
        return _run_beside(photos.__name__, str(folder))

    try:
        faulty = photos.prepare(folder, wanted, run) if wanted else set()
    except photos.NoRoom:
        raise _Failed("no_room", "no room for the photos") from None
    boxes = 0
    for piece in book["pieces"]:
        for block in piece["blocks"]:
            if block["t"] != "photo":
                continue
            if block["path"] is None or block["path"] in faulty:
                block["path"] = None
                boxes += 1
            elif 1 == block["width"] == block["height"]:  # nobody knew its shape
                block["width"], block["height"] = photos.shape_of(folder, block["path"])
    return boxes


def _run_beside(module: str, *given: str) -> int:
    """Another process like this one, in its group, so that end_group() ends it too."""
    return subprocess.run(
        [sys.executable, "-m", module, *given],
        cwd=_ROOT,
        env=_environment(),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    ).returncode


def _alone(book: Book) -> Only | None:
    """Which part of the book is made alone, if one is."""
    if book["bibliography_only"]:
        return "bibliography"
    if book["index_only"]:
        return "index"
    return "photos" if book.get("photos_only") else None


def _lay_out(folder: Path) -> Json:
    """In a process of its own: one layout of a book with its text, as folder/layout.json has it.

    Tells the marks for the index that are a page late. If there are none, or this is the last
    layout, it also writes the PDF, or for a part of the book alone tells the pages."""
    given = json.loads((folder / "layout.json").read_text(encoding="utf-8"))
    book: Book = given["book"]
    kind: Kind = given["kind"]
    only = _alone(book)
    whole: Book = {**book, "bibliography_only": False, "index_only": False, "photos_only": False}
    if only is not None:
        whole["pictures_left_out"] = True
    if only == "photos":
        whole["photo_list"] = True
    with _compiler(folder, whole, kind) as compiler:
        late: list[int] = []
        if book["index"]:
            early = set(book.get("early_marks", []))
            late = [mark for mark in _asked(compiler, "<late-marks>") if mark not in early]
        if late and not given["is_last"]:
            return {"late": late}
        # Only the index prints pages that a late mark could make wrong.
        match only:
            case None:
                return {**_write(folder, book, kind, compiler), "late": late}
            case "bibliography":
                return {"late": [], "first_page": _asked(compiler, "<bibliography-page>")}
            case "photos":
                first, places = _asked(compiler, "<photo-list-page>"), "<photo-places>"
                told = {"first_page": first, "photo_places": _asked(compiler, places)}
                return {**told, "late": []}
            case "index":
                first, places = _asked(compiler, "<index-page>"), "<index-pages>"
                told = {"first_page": first, "index_pages": _asked(compiler, places)}
                return {**told, "late": late}


def _laid_out(folder: Path, book: Book, kind: Kind) -> Json:
    """What the last layout tells. A mark for the index stands where it moves no letter. In a few
    words that is only after them, and if such a word is divided over the end of a page, that is a
    page late. So those that could be are set again, in their words.

    That moves a letter by a hair, and very rarely another word to such a place."""
    asked, told = folder / "layout.json", folder / "laid_out.json"
    for again in range(MOST_TIMES_SET_AGAIN + 1):
        is_last = again == MOST_TIMES_SET_AGAIN
        asked.write_text(
            json.dumps({"book": book, "kind": kind, "is_last": is_last}), encoding="utf-8"
        )
        code = _run_beside(__spec__.name, str(folder), "layout")
        asked.unlink()
        done: Json = json.loads(told.read_text(encoding="utf-8")) if told.exists() else {}
        told.unlink(missing_ok=True)
        if code != 0:
            reason = done.get("error", f"a layout ended with code {code}")
            raise _Failed("typesetting_failed", reason)
        if is_last or not done["late"]:
            break
        book["early_marks"] = [*book.get("early_marks", []), *done["late"]]
    return done


def _write(folder: Path, book: Book, kind: Kind, compiler: typst.Compiler) -> Json:
    """The PDF or the pictures."""
    day = datetime.strptime(book["date"], "%B %d, %Y").replace(tzinfo=UTC)
    if kind != "pages":
        pdf, warnings = compiler.compile_with_warnings(format="pdf", timestamp=day)
        (folder / "book.pdf").write_bytes(cast(bytes, pdf))
        pages = int(_asked(compiler, "<pages>"))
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


def _compile(folder: Path, kind: Kind) -> Json:
    book: Book = json.loads((folder / "book.json").read_text(encoding="utf-8"))
    put_into_words(book)
    if book["bibliography_only"] and not book["bibliography"]:
        raise _Failed("no_bibliography", "nothing is in the bibliography")
    if book["index_only"] and not book["index"]:
        raise _Failed("no_index", "nothing is in the index")
    only = _alone(book)
    if only == "photos" and not any(
        block["t"] == "photo" for piece in book["pieces"] for block in piece["blocks"]
    ):
        raise _Failed("no_photos", "no photo is in the book")
    boxes = _make_pictures(folder, book)
    unread = boxes if only is None else 0  # in a part alone there is no box
    if kind == "word":
        with (folder / "book.docx").open("wb") as file:
            word_file.write_into(file, book, folder)
        return {"pages": 0, "warnings": [], "unread": unread}
    late: list[int] = []
    if only is not None:
        told = _laid_out(folder, book, kind)
        book["first_page"], late = told["first_page"], told["late"]
        if only == "index":
            book["index_pages"] = told["index_pages"]
        elif only == "photos":
            book["photo_places"] = told["photo_places"]
    elif book["index"] and kind != "pages":
        return {**_laid_out(folder, book, kind), "unread": unread}
    with _compiler(folder, book, kind) as compiler:
        return {**_write(folder, book, kind, compiler), "late": late, "unread": unread}


def _place(error: Exception) -> str:
    """The kind of an error and its place in the templates, without its message."""
    found = re.search(r"┌─ (\S+:\d+:\d+)", getattr(error, "diagnostic", ""))
    return type(error).__name__ + (f" at {found.group(1)}" if found else "")


def main(folder: Path, kind: Kind | Literal["layout"]) -> int:
    if kind == "pages":
        formatter.TIME_LIMIT_SECONDS = PICTURES_FORMATTER_SECONDS
    try:
        done = _lay_out(folder) if kind == "layout" else _compile(folder, kind)
    except _Failed as error:
        done = {"error": error.reason, "code": error.code}
    except Exception as error:
        done = {"error": _place(error)}
    name = "laid_out.json" if kind == "layout" else "done.json"
    part = folder / f"{name}.part"
    part.write_text(json.dumps(done), encoding="utf-8")
    part.replace(folder / name)
    return 1 if "error" in done else 0


if __name__ == "__main__":
    raise SystemExit(main(Path(sys.argv[1]), cast(Kind, sys.argv[2])))
