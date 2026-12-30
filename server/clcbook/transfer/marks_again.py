"""What an older import did not keep of its index marks: which are for a passage, and which say
"See also".

It is read from the Word file, which is kept, whenever it is asked for. Nothing is stored of it.
Only the marks are read and no picture, which takes a small part of a second for a long book, and
the last few files are remembered. The places are those that the import has: here the marks are
only told apart, by what they say and by their order.
"""

from collections.abc import Mapping, Sequence
from dataclasses import replace
from functools import lru_cache
from pathlib import Path

from clcbook.transfer import files
from clcbook.word.inline import IndexMarkIn, marks_in
from clcbook.word.model import Book, IndexMark, WordError
from clcbook.word.package import Package

type _Key = tuple[str, str, str]
type _Flags = tuple[bool, bool]  # also, and is_passage


@lru_cache(maxsize=4)
def _marks(path: Path) -> tuple[IndexMarkIn, ...]:
    # The name of a file is made from what is in it, so what was read of it stays true.
    with path.open("rb") as file:
        return tuple(marks_in(Package(file)))


def tell(book: Book, data_dir: Path, sha256: bytes | None) -> bool:
    """Gives the marks of the book what was not kept. False if that is not known of each of them,
    as the file is gone, or does not have the same marks."""
    every = [mark for piece in book.pieces for mark in piece.index_marks]
    if not every:
        return True
    if sha256 is None:
        return False
    try:
        there = _marks(files.path_of(data_dir, sha256))
    except OSError, WordError:
        return False
    in_file: dict[_Key, list[IndexMarkIn]] = {}
    for one in there:
        in_file.setdefault((one.mark.entry, one.mark.sub, one.mark.see), []).append(one)
    stored: dict[_Key, list[IndexMark]] = {}
    for mark in every:
        stored.setdefault((mark.entry, mark.sub, mark.see), []).append(mark)
    known: dict[int, _Flags] = {}
    for key, marks in stored.items():
        known |= _told(marks, in_file.get(key, []))
    for piece in book.pieces:
        piece.index_marks = [_with(mark, known) for mark in piece.index_marks]
    return len(known) == len(every)


def _with(mark: IndexMark, known: Mapping[int, _Flags]) -> IndexMark:
    if id(mark) not in known:
        return mark
    also, is_passage = known[id(mark)]
    return replace(mark, also=also, is_passage=is_passage)


def _told(marks: Sequence[IndexMark], there: Sequence[IndexMarkIn]) -> dict[int, _Flags]:
    """For marks that say the same, by their id()."""
    flags = {(one.mark.also, one.mark.is_passage) for one in there}
    if len(flags) == 1:
        [only] = flags
        return {id(mark): only for mark in marks}
    if not flags:
        return {}
    notes = [mark for mark in marks if mark.at.note is not None]
    in_notes = [one for one in there if one.where == "note"]
    if notes and in_notes and len(in_notes) < len(there):
        words = [mark for mark in marks if mark.at.note is None]
        return _told(notes, in_notes) | _told(words, [x for x in there if x.where != "note"])
    # In the text they have the same order. What stands in a text box or a footnote may not.
    if len(marks) != len(there) or any(one.where != "text" for one in there):
        return {}
    return {
        id(mark): (one.mark.also, one.mark.is_passage)
        for mark, one in zip(marks, there, strict=True)
    }
