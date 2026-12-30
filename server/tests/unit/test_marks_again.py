"""What an older import did not keep of its index marks, read again from the file."""

import hashlib
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest

from clcbook.transfer import files, saved
from clcbook.transfer.marks_again import tell
from clcbook.word import reader
from clcbook.word.model import Book, IndexMark, Spot
from clcbook.word.package import Package
from tests.word_files import field, gone, index, note_ref, par, picture, run, word_file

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


def test_only_the_text_after_the_changes_is_looked_at(tmp_path: Path) -> None:
    """That is what an older import read. Moved text stands in the file twice."""
    moved = run("b") + PASSAGE
    body = par(run("a") + index("Mill") + f'<w:moveFrom w:id="1">{moved}</w:moveFrom>')
    body += par(gone(field(' XE "Mill" \\r "_b" ')) + run("c"))
    body += par(f'<w:moveTo w:id="2">{moved}</w:moveTo>' + run("d") + index("Mill"))
    book, sha256 = kept(tmp_path, body)
    [piece] = book.pieces
    piece.index_marks = [IndexMark(Spot(n), "Mill") for n in range(3)]
    assert tell(book, tmp_path, sha256)
    assert said(book) == [("Mill", False, False), ("Mill", False, True), ("Mill", False, False)]


def test_an_import_of_today_does_not_ask(tmp_path: Path) -> None:
    """It has also the marks that a change takes away, which are not looked at here."""
    body = par(run("a") + gone(PASSAGE) + f'<w:moveFrom w:id="1">{PASSAGE}</w:moveFrom>')
    book = reader.read(word_file(body + par(run("b") + index("Mill"))))
    assert saved.load(saved.dump(book, [], [], [])).knows_passages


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


def test_a_picture_and_its_caption_can_stand_in_another_order(tmp_path: Path) -> None:
    # A caption above its picture is held back until the picture is there.
    above = par(run("A mill") + PASSAGE, "Caption") + par(picture() + index("Mill"))
    book, sha256 = kept(tmp_path, par(run("a")) + above)
    assert said(book) == [("Mill", False, False)] * 2
    assert not tell(book, tmp_path, sha256)
    assert said(book) == [("Mill", False, False)] * 2
    # A footnote in a caption has the place of the picture too.
    noted = par(run("A mill") + note_ref(1), "Caption")
    body = par(run("a") + index("Mill")) + par(picture()) + noted + par(run("b") + note_ref(2))
    book, sha256 = kept(tmp_path, body, {1: par(run("c") + PASSAGE), 2: par(run("d") + PASSAGE)})
    assert not tell(book, tmp_path, sha256)
    # If all say the same, it does not matter where they stand.
    same = par(run("A mill") + PASSAGE, "Caption") + par(picture() + PASSAGE)
    book, sha256 = kept(tmp_path, par(run("a")) + same)
    assert tell(book, tmp_path, sha256)
    assert said(book) == [("Mill", False, True)] * 2


def test_a_file_is_read_once_also_if_it_is_damaged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    good, good_name = kept(tmp_path, par(run("a") + PASSAGE))
    bad, bad_name = kept(tmp_path, par(run("b") + PASSAGE))
    files.path_of(tmp_path, bad_name).write_bytes(b"no Word file")
    count, at_once, most = 0, 0, 0
    guard = threading.Lock()
    real = Package

    def slow(file: Any) -> Any:
        nonlocal count, at_once, most
        with guard:
            count, at_once = count + 1, at_once + 1
            most = max(most, at_once)
        time.sleep(0.05)
        with guard:
            at_once -= 1
        return real(file)

    monkeypatch.setattr("clcbook.transfer.marks_again.Package", slow)
    with ThreadPoolExecutor(6) as pool:
        asked = [(good, good_name), (bad, bad_name)] * 3
        told = list(pool.map(lambda one: tell(one[0], tmp_path, one[1]), asked))
    assert told == [True, False] * 3
    assert (count, most) == (2, 1)
