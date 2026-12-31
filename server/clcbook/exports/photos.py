"""The photos of a book: what is printed of each, and how its file gets into the PDF.

The original is only read, by a process of its own: `python -m clcbook.exports.photos FOLDER` makes
FOLDER/photos from FOLDER/originals.json, which has the original of each file and how many pixels
its longer side may have. If a photo brings that process down, or takes too long, the next one goes
on after it.
"""

import errno
import json
import math
import resource
import signal
import sys
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal, cast

from clcbook.exports.typesetting import PHOTOS, Photo, Run

if TYPE_CHECKING:  # these need this one, or have the database, which its process does without
    from clcbook.exports.index import OfPhoto
    from clcbook.models import Piece

type Json = dict[str, Any]
type Size = Literal["text", "half", "page"]

LISTED_LENGTH = 140  # characters of a caption in the list of photos
_COLORS = {"RGB": "DeviceRGB", "L": "DeviceGray"}
MOST_SECONDS_FOR_ONE = 120  # to read it and make it smaller. The largest take a few.
_NO_ROOM = 3  # the code with which the process ends if the drive is full


# --- what is printed of them


@dataclass(frozen=True)
class Paper:
    """What is between the margins of a page, in inches, and what is made for it."""

    width: float
    height: float
    per_inch: int
    suffix: str

    def inches(self, size: Size, shape: float) -> tuple[float, float]:
        """How large a photo is printed at most, given how much wider than high it is. A long
        caption can leave it less room."""
        # One in the text takes two thirds of the height at most.
        highest = self.height if size == "page" else self.height * 2 / 3
        width = min(self.width / (2 if size == "half" else 1), highest * shape)
        return width, width / shape


# A letter page: see typeset/book/reading.typ.
READING = Paper(5.5, 9.0, per_inch=300, suffix=".pdf")


def in_word(width: float, height: float) -> Paper:
    """Sharp on a screen and on most printers, and small enough for a file that is sent."""
    return Paper(width, height, per_inch=220, suffix=".jpg")


@dataclass(frozen=True)
class Record:
    """What a book needs of a photo in the library. `width` and `height` are 0 if nobody could read
    it. `is_faulty`: it cannot be read, or its file is gone."""

    caption: list[Json]
    credit: str
    width: int = 0
    height: int = 0
    people: tuple[int, ...] = ()
    original: Path | None = None
    is_removed: bool = False
    is_faulty: bool = False


type Library = Mapping[int, Record]


@dataclass(frozen=True)
class Placed:
    """A photo in one of the pieces, counted from 0."""

    piece: int
    section_id: str | None
    id: str  # of the block
    photo_id: int
    size: Size
    own_caption: list[Json] | None  # null for that of the library
    record: Record | None  # null if there is no such photo

    @property
    def prints(self) -> bool:
        return self.record is not None and not self.record.is_removed

    @property
    def caption(self) -> list[Json]:
        if self.own_caption is not None:
            return self.own_caption
        return self.record.caption if self.record else []

    @property
    def words(self) -> str:
        return "".join(node["text"] for node in self.caption).strip()

    @property
    def credit(self) -> str:
        return self.record.credit if self.record else ""

    @property
    def is_small(self) -> bool:
        """Whether it has too few pixels to be sharp in this place."""
        its = self.record
        if its is None or not its.width or not its.height:
            return False
        width, _ = READING.inches(self.size, its.width / its.height)
        return its.width < math.floor(width * READING.per_inch)


def placed(pieces: Iterable[Piece], library: Library) -> list[Placed]:
    """Every photo in these pieces, in the order of the book, also those that do not print."""
    from clcbook.writing import document

    return [
        Placed(
            piece=number,
            section_id=one.section_id,
            id=one.id,
            photo_id=one.photo_id,
            size=cast(Size, one.size),
            own_caption=one.caption,
            record=library.get(one.photo_id),
        )
        for number, piece in enumerate(pieces)
        for one in document.photos(piece.text or {"content": []})
    ]


def in_index(printed: Sequence[Placed]) -> list[OfPhoto]:
    """Who is in each of them. Their marks are the first numbers, and those of tags follow."""
    from clcbook.exports.index import OfPhoto

    return [
        OfPhoto(one.piece, mark, one.record.people)
        for mark, one in enumerate(printed, 1)
        if one.record is not None
    ]


def path_in_book(photo_id: int, paper: Paper) -> str:
    return f"/{PHOTOS}/{photo_id}{paper.suffix}"


def to_block(one: Placed, mark: int, paper: Paper | None) -> Photo:
    """As the box that the editing draft has, if there is no paper to print it on."""
    record = one.record
    assert record is not None
    runs = _runs(one.caption)
    has_picture = paper is not None and record.original is not None and not record.is_faulty
    return {
        "t": "photo",
        "id": one.id,
        "path": path_in_book(one.photo_id, paper) if paper and has_picture else None,
        "size": one.size,
        "width": record.width or 1,
        "height": record.height or 1,
        "caption": runs,
        "credit": one.credit,
        "listed": shortened(runs),
        "mark": mark,
    }


def _runs(caption: list[Json]) -> list[Run]:
    runs: list[Run] = []
    for node in caption:
        styles = {mark["type"] for mark in node.get("marks", [])}
        bold, italic = "bold" in styles, "italic" in styles
        runs.append({"t": "text", "s": node["text"], "b": bold, "i": italic})
    return runs


def originals(printed: Iterable[Placed], paper: Paper) -> dict[str, Json]:
    """By the path in the book: the file, and how many pixels the largest place of it takes."""
    found: dict[str, Json] = {}
    for one in printed:
        record = one.record
        if record is None or record.original is None or record.is_faulty:
            continue
        # As long as nobody knows its shape, as many as any could take.
        longest = paper.height
        if record.width and record.height:
            longest = max(paper.inches(one.size, record.width / record.height))
        path = path_in_book(one.photo_id, paper)
        pixels = max(math.ceil(longest * paper.per_inch), found.get(path, {}).get("longest", 0))
        found[path] = {"file": str(record.original), "longest": pixels}
    return found


def as_pdf(picture: Path, target: Path) -> tuple[int, int]:
    """The JPEG as it is, on a page of its own. Typst takes that over without looking into it. A
    JPEG it would unpack and keep, and 300 photos would take gigabytes of memory."""
    from PIL import Image  # as everything that opens a picture: never in the server

    with Image.open(picture) as opened:  # reads only what stands before the picture
        (width, height), colors = opened.size, _COLORS[opened.mode]
        if opened.format != "JPEG":
            raise ValueError("this is no JPEG")
    data = picture.read_bytes()
    drawn = f"q {width} 0 0 {height} 0 0 cm /P Do Q".encode()
    objects = [
        b"<</Type/Catalog/Pages 2 0 R>>",
        b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
        f"<</Type/Page/Parent 2 0 R/MediaBox[0 0 {width} {height}]"
        "/Resources<</XObject<</P 5 0 R>>>>/Contents 4 0 R>>".encode(),
        b"<</Length %d>>stream\n%b\nendstream" % (len(drawn), drawn),
        f"<</Type/XObject/Subtype/Image/Width {width}/Height {height}/ColorSpace/{colors}"
        f"/BitsPerComponent 8/Filter/DCTDecode/Length {len(data)}>>stream\n".encode()
        + data
        + b"\nendstream",
    ]
    with target.open("wb") as file:
        file.write(b"%PDF-1.7\n")
        begins = []
        for number, each in enumerate(objects, 1):
            begins.append(file.tell())
            file.write(b"%d 0 obj\n%b\nendobj\n" % (number, each))
        table = file.tell()
        file.write(b"xref\n0 6\n0000000000 65535 f \n")
        file.write(b"".join(b"%010d 00000 n \n" % at for at in begins))
        file.write(b"trailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n" % table)
    return width, height


def shortened(caption: list[Run]) -> list[Run]:
    """What the list of photos says: the caption in one line of words, and of a long one its
    beginning."""
    kept: list[Run] = []
    left = LISTED_LENGTH
    for run in caption:
        words = run["s"] if run["t"] == "text" else " "
        if len(words) > left:
            cut = words[:left]
            cut = (cut.rsplit(None, 1)[0] if " " in cut.strip() else cut).rstrip(" ,;:.")
            kept.append(_text(run, cut + "…"))
            break
        kept.append(_text(run, words))
        left -= len(words)
    return kept if any(run["t"] == "text" and run["s"].strip() for run in kept) else [_NO_CAPTION]


_NO_CAPTION: Run = {"t": "text", "s": "Photo without a caption", "b": False, "i": False}


def _text(like: Run, words: str) -> Run:
    is_text = like["t"] == "text"
    bold, italic = (like["b"], like["i"]) if like["t"] == "text" else (False, False)
    return {"t": "text", "s": words, "b": is_text and bold, "i": is_text and italic}


# --- the files


class NoRoom(Exception):
    """The drive is full."""


def prepare(folder: Path, wanted: Mapping[str, Json], run: Callable[[Path], int]) -> set[str]:
    """Writes the pictures of a book into its folder, and tells which of them could not be read.
    `run` starts this module with a folder and gives the code with which that ended."""
    (folder / PHOTOS).mkdir(exist_ok=True)
    asked = folder / "originals.json"
    faulty: set[str] = set()
    while left := {
        path: its
        for path, its in wanted.items()
        if path not in faulty and not _in(folder, path).exists()
    }:
        asked.write_text(json.dumps(left), encoding="utf-8")
        code = run(folder)
        asked.unlink()
        if code == _NO_ROOM:
            raise NoRoom
        unread = {path for path in left if _sign(folder, path).exists()}
        if code != 0:
            # It ended with the first one that is neither made nor known to be faulty.
            ended = (p for p in left if p not in unread and not _in(folder, p).exists())
            unread |= set(list(ended)[:1])
        elif not unread:
            unread = {path for path in left if not _in(folder, path).exists()}
        faulty |= unread
    return faulty


def _in(folder: Path, path: str) -> Path:
    return folder / path.lstrip("/")


def _sign(folder: Path, path: str) -> Path:
    """An empty file beside those that are made: this one could not be read."""
    return _in(folder, path).with_suffix(".faulty")


def shape_of(folder: Path, path: str) -> tuple[int, int]:
    """In pixels, as it was made."""
    width, height = _sign(folder, path).with_suffix(".size").read_text().split()
    return int(width), int(height)


def main(folder: Path) -> int:
    from clcbook.photos import making
    from clcbook.photos.reading import PhotoError

    # What a photo needs beyond that ends this process alone, and not another on the machine.
    resource.setrlimit(resource.RLIMIT_DATA, (making.MOST_MEMORY, making.MOST_MEMORY))
    for path, its in json.loads((folder / "originals.json").read_text(encoding="utf-8")).items():
        target = _in(folder, path)
        # Ends this process, also inside a decoder that never returns. prepare() goes on after it.
        signal.alarm(MOST_SECONDS_FOR_ONE)
        try:
            part = target.with_suffix(".part")
            if target.suffix == ".pdf":
                made = making.printable(
                    Path(its["file"]), target.with_suffix(".jpg"), its["longest"]
                )
                size = as_pdf(made, part)
                made.unlink()
            else:
                size = making.make(Path(its["file"]), part, its["longest"])
            target.with_suffix(".size").write_text(f"{size[0]} {size[1]}")
            part.replace(target)  # last, as this says that it is done
        except PhotoError:
            _sign(folder, path).touch()
        except OSError as error:
            if error.errno in (errno.ENOSPC, errno.EDQUOT):
                return _NO_ROOM
            _sign(folder, path).touch()  # its file is gone, or may not be read
    return 0


if __name__ == "__main__":
    raise SystemExit(main(Path(sys.argv[1])))
