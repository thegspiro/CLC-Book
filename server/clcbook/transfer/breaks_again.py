"""What an older import did not keep of its pictures: between which breaks each stood.

As the index marks in marks_again.py it is read from the Word file, which is kept, whenever it is
asked for, and nothing is stored of it. The whole text is read, but no picture is loaded: about two
seconds for a long book. So the last two files are remembered.
"""

from dataclasses import replace
from functools import lru_cache
from pathlib import Path
from threading import Lock

from clcbook.transfer import files
from clcbook.word.model import Book, Picture, WordError
from clcbook.word.package import Package
from clcbook.word.reader import book_in

# Of each piece its pictures: the place that an older import has too, and what it lacks.
type _Places = tuple[tuple[tuple[tuple[int, int, bool, bool], int | None], ...], ...]

_one_at_a_time = Lock()


class _NoPictures(Package):
    def picture(self, name: str) -> bytes:
        return b""


def _place(one: Picture) -> tuple[int, int, bool, bool]:
    # The id of a footnote is another one at each reading.
    return one.at.block, one.at.offset, one.at.note is not None, one.alone


@lru_cache(maxsize=2)
def _read(path: Path, _changed: int, _size: int) -> _Places | None:
    try:
        with path.open("rb") as file:
            book = book_in(_NoPictures(file))
    except WordError:
        return None
    return tuple(tuple((_place(one), one.above) for one in piece.pictures) for piece in book.pieces)


def tell(book: Book, data_dir: Path, sha256: bytes | None) -> None:
    """Gives the pictures of the book what was not kept, if the file still tells it."""
    every = [one for piece in book.pieces for one in piece.pictures]
    if sha256 is None or not any(one.alone and one.above is None for one in every):
        return
    try:
        path = files.path_of(data_dir, sha256)
        with _one_at_a_time:
            found = path.stat()
            there = _read(path, found.st_mtime_ns, found.st_size)
    except OSError:
        return
    stored = [[_place(one) for one in piece.pictures] for piece in book.pieces]
    if there is None or stored != [[place for place, _ in piece] for piece in there]:
        return
    for piece, its in zip(book.pieces, there, strict=True):
        piece.pictures = [
            replace(one, above=above) for one, (_, above) in zip(piece.pictures, its, strict=True)
        ]
