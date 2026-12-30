"""What an older import did not keep of its index marks, read again from the file."""

import hashlib
from pathlib import Path
from typing import Any

from clcbook.transfer.marks_again import tell

from clcbook.transfer import files
from clcbook.word import reader
from clcbook.word.model import Book, IndexMark
from tests.word_files import field, index, note_ref, par, run, word_file

PASSAGE = field(' XE "Mill" \\r "_a" ')
SEE = field(' XE "Tom" \\t "See also Avery" ')


def kept(folder: Path, body: str, notes: Any = None) -> tuple[Book, bytes]:
    """The book as an older import has it, and the name of its file."""
    file = word_file(body, notes)
    sha256 = hashlib.sha256(file.getvalue()).digest()
    path = files.path_of(folder, sha256)
    path.parent.mkdir(exist_ok=True)
    path.write_bytes(file.getvalue())
    book = reader.read(file)
    for piece in book.pieces:
        piece.index_marks = [
            IndexMark(one.at, one.entry, one.sub, one.see) for one in piece.index_marks
        ]
    return book, sha256


def said(book: Book) -> list[tuple[str, bool, bool]]:
    return [(m.entry, m.also, m.is_passage) for piece in book.pieces for m in piece.index_marks]


def test_what_was_not_kept_is_told_and_nothing_else_changes(tmp_path: Path) -> None:
    body = par("One", "Heading1") + par(run("a") + index("Mill") + run(" b") + PASSAGE + SEE)
    body += par("Two", "Heading1") + par(run("c") + index("Mill") + note_ref(1))
    book, sha256 = kept(tmp_path, body, {1: par(run("d") + PASSAGE)})
    places = [one.at for piece in book.pieces for one in piece.index_marks]
    assert tell(book, tmp_path, sha256)
    assert said(book) == [
        *(("Mill", False, False), ("Mill", False, True), ("Tom", True, False)),
        *(("Mill", False, False), ("Mill", False, True)),
    ]
    assert [one.at for piece in book.pieces for one in piece.index_marks] == places


def test_it_says_so_if_it_cannot_tell(tmp_path: Path) -> None:
    body = par(run("a") + index("Mill") + run(" b") + PASSAGE + index("Hall"))
    book, sha256 = kept(tmp_path, body)
    before = said(book)
    path = files.path_of(tmp_path, sha256)
    whole = path.read_bytes()
    for other in (None, b"no Word file", whole[: len(whole) // 2]):
        path.unlink() if other is None else path.write_bytes(other)
        assert not tell(book, tmp_path, sha256)
        assert said(book) == before
    assert not tell(book, tmp_path, None)
    # One is missing that was not read then: which of the others it is cannot be told.
    path.write_bytes(whole)
    del book.pieces[0].index_marks[0]
    assert not tell(book, tmp_path, sha256)
    assert said(book) == before[1:]


def test_marks_that_are_all_the_same_need_no_count(tmp_path: Path) -> None:
    book, sha256 = kept(tmp_path, par(run("a") + PASSAGE + run(" b") + PASSAGE))
    del book.pieces[0].index_marks[0]
    assert tell(book, tmp_path, sha256)
    assert said(book) == [("Mill", False, True)]


def test_a_text_box_can_stand_elsewhere_in_the_order(tmp_path: Path) -> None:
    box = f"<w:r><w:pict><w:txbxContent>{par(run('x') + PASSAGE)}</w:txbxContent></w:pict></w:r>"
    book, sha256 = kept(tmp_path, par(box + run("a") + index("Mill")))
    assert len(said(book)) == 2
    assert not tell(book, tmp_path, sha256)
