"""What was found in a Word file, stored and read again."""

import gzip
import json
from dataclasses import replace
from typing import Any

from clcbook.transfer import saved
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
from clcbook.word.reader import read
from tests.unit.test_document import A, doc, footnote, p, stop
from tests.unit.test_document import text as words_of
from tests.word_files import index, note_ref, par, picture, run, word_file

HARD = 'Ἐν ἀρχῇ 😀 בְּרֵאשִׁית \u2028 " \\ \x7f'


def shot(data: bytes, **more: Any) -> Picture:
    return Picture(Spot(1), True, data, "image/png", 144.0, 72.5, **more)


def full_book() -> Book:
    """Everything that a book can hold, at least once."""
    first = Piece(
        "body",
        HARD,
        doc(p(words_of(HARD), footnote(A, words_of("Smith, 45.")), stop())),
        number=3,
        pictures=[
            shot(b"one", crop=(0.1, 0, 0.25, 1.0), caption=[words_of(HARD)], credit="By me"),
            shot(b"two", description=HARD, original="C:\\made-up\\two.png"),
        ],
        index_marks=[
            IndexMark(Spot(0, 4), "Doe, Jane", "youth", "Roe", also=True),
            IndexMark(Spot(-1), "x", is_passage=True),
        ],
        links=[
            Link(Spot(0, 2, A), "page 9", "page", piece=1, to=Spot(2, 7)),
            Link(Spot(0), "here", "web", "https://example.org/"),
        ],
        signs=[Sign(Spot(0, 5), A, "## Add Picture ##")],
    )
    return Book(
        pieces=[first, Piece("back", "", doc(p()), pictures=[shot(b"three")])],
        bibliography=[Entry("Books", [words_of("Smith, John. ")]), Entry("", [])],
        doubts=[Doubt("untitled", HARD), Doubt("table", "", 0, Spot(3))],
        left_out=[LeftOut("contents", "Contents", "One\t1")],
    )


def without_data(book: Book) -> Book:
    return replace(
        book,
        pieces=[
            replace(piece, pictures=[replace(each, data=b"") for each in piece.pictures])
            for piece in book.pieces
        ],
    )


def test_a_book_comes_back_as_it_was() -> None:
    book = full_book()
    works = [{"key": A, "fields": {"title": HARD}, "sure": True, "source_id": None}]
    proposals = [{"note": A, "locator": {"type": "page", "value": "45"}, "left_over": ""}]
    names = ["a.png", "b.png", "c.bin"]
    found = saved.load(saved.dump(book, works, proposals, names))
    assert found == saved.Saved(without_data(book), works, proposals, names)
    assert book == full_book()  # and the one that was given still has its pictures
    crop = found.book.pieces[0].pictures[0].crop
    assert isinstance(crop, tuple)


def test_an_empty_book() -> None:
    assert saved.load(saved.dump(Book(), [], [], [])) == saved.Saved(Book(), [], [], [])


def test_a_book_out_of_a_word_file() -> None:
    body = (
        par("One", "Heading1")
        + par(run("Words") + index("Doe:youth") + note_ref(1) + run(" ## more ##"))
        + par(picture(description="A house"))
        + par("A caption", "Caption")
        + par("Bibliography", "PlainTitle")
        + par("Smith, John. A Title. 1901.", "BibliographyText")
    )
    book = read(word_file(body, {1: par("Smith, 45.")}))
    assert book.pieces[0].pictures and book.pieces[0].index_marks and book.bibliography
    assert saved.load(saved.dump(book, [], [], ["x.png"])).book == without_data(book)


def test_the_pictures_are_not_in_it_and_the_same_book_is_the_same_bytes() -> None:
    blob = saved.dump(full_book(), [], [], ["a.png"])
    assert blob == saved.dump(full_book(), [], [], ["a.png"])
    whole = json.loads(gzip.decompress(blob))
    assert all(
        "data" not in each for piece in whole["book"]["pieces"] for each in piece["pictures"]
    )
    assert saved.picture_names(blob) == ["a.png"]


def test_a_book_from_before_all_was_kept_of_an_index_mark() -> None:
    whole = json.loads(gzip.decompress(saved.dump(full_book(), [], [], [])))
    for mark in whole["book"]["pieces"][0]["index_marks"]:
        del mark["also"], mark["is_passage"]
    found = saved.load(gzip.compress(json.dumps(whole).encode()))
    assert not found.knows_passages
    assert saved.load(saved.dump(full_book(), [], [], [])).knows_passages
    old = found.book.pieces[0].index_marks
    assert old == [IndexMark(Spot(0, 4), "Doe, Jane", "youth", "Roe"), IndexMark(Spot(-1), "x")]
