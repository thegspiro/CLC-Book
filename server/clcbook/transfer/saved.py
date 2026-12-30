"""What was found in a Word file, as it is stored beside the import: JSON, packed with gzip.

The pictures themselves are not in it, only the names of their files.
"""

import gzip
import json
from dataclasses import asdict, dataclass
from typing import Any

from clcbook.word.model import (
    Book,
    Doubt,
    Entry,
    IndexMark,
    LeftOut,
    Link,
    Picture,
    Piece,
    Sign,
    Spot,
)

Json = dict[str, Any]


@dataclass(frozen=True)
class Saved:
    """The names of the pictures are in the order of the pieces, and of the pictures in each."""

    book: Book  # the data of its pictures is empty
    works: list[Json]
    proposals: list[Json]
    pictures: list[str]
    # Imports from before that was kept do not say which index marks are for a passage, nor which
    # say "See also": transfer/marks_again.py reads it from the file.
    knows_passages: bool = True


def dump(book: Book, works: list[Json], proposals: list[Json], pictures: list[str]) -> bytes:
    found = asdict(book)
    for piece in found["pieces"]:
        for picture in piece["pictures"]:
            del picture["data"]
    whole = {"book": found, "works": works, "proposals": proposals, "pictures": pictures}
    # Without the time, so that the same book is always the same bytes.
    return gzip.compress(json.dumps(whole, separators=(",", ":")).encode(), mtime=0)


def load(blob: bytes) -> Saved:
    whole = json.loads(gzip.decompress(blob))
    marks = [mark for piece in whole["book"]["pieces"] for mark in piece["index_marks"]]
    return Saved(
        _book(whole["book"]),
        whole["works"],
        whole["proposals"],
        whole["pictures"],
        knows_passages=all("is_passage" in mark for mark in marks),
    )


def picture_names(blob: bytes) -> list[str]:
    """Those of load(), without making the whole book for them."""
    names: list[str] = json.loads(gzip.decompress(blob))["pictures"]
    return names


def _book(found: Json) -> Book:
    return Book(
        pieces=[_piece(piece) for piece in found["pieces"]],
        bibliography=[Entry(**entry) for entry in found["bibliography"]],
        doubts=[Doubt(**_placed(doubt)) for doubt in found["doubts"]],
        left_out=[LeftOut(**left_out) for left_out in found["left_out"]],
    )


def _piece(found: Json) -> Piece:
    beside: Json = {
        "pictures": [_picture(each) for each in found["pictures"]],
        "index_marks": [IndexMark(**_placed(each)) for each in found["index_marks"]],
        "links": [Link(**_placed(each)) for each in found["links"]],
        "signs": [Sign(**_placed(each)) for each in found["signs"]],
    }
    return Piece(**found | beside)


def _picture(found: Json) -> Picture:
    beside: Json = {"data": b"", "crop": tuple(found["crop"])}
    return Picture(**_placed(found) | beside)


def _placed(found: Json) -> Json:
    """With its places as Spots."""
    spots = {name: Spot(**found[name]) for name in ("at", "to") if found.get(name) is not None}
    return found | spots
