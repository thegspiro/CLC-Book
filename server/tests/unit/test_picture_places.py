"""Where the pictures of a Word file are put: the same places whether the file comes in with its
photos, or gets them later. The files are made up at random."""

import hashlib
import io
import random
from dataclasses import dataclass, replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from clcbook.models import Piece, Place
from clcbook.transfer import breaks_again, files, photos, store
from clcbook.transfer.index_marks import TextsNow
from clcbook.transfer.saved import Saved, dump, load
from clcbook.word.model import Book
from clcbook.word.reader import read
from clcbook.writing.document import Doc, with_blocks
from tests.word_files import item, par, picture, png, run, word_file

WORDS = [
    *("hall", "summer", "hammer", "county", "lake", "sled", "piano", "winter", "river", "mill"),
    *("bridge", "spring", "ice", "children", "barn", "auction", "year", "road", "snow", "lamp"),
]
MOST = 12  # pictures in a file
CONTENTS = [png(n, 2) for n in range(1, MOST + 1)]
SUMS = [hashlib.sha256(content).digest() for content in CONTENTS]


@dataclass
class Made:
    """A book out of a Word file, as the import and the library have it."""

    found: Saved
    held: Any
    file: bytes

    def __post_init__(self) -> None:
        self.pieces = {
            at: Piece(id=at, place=Place.BODY, text=piece.text, came_from=None)
            for at, piece in enumerate(self.found.book.pieces, 1)
        }

    def new(self) -> dict[int, Doc]:
        """The texts as they come in with their photos."""
        texts, _ = photos.of_new(None, self.held, self.found, Path("/nowhere"))  # type: ignore
        return {at: texts.get(at - 1, piece.text or {}) for at, piece in self.pieces.items()}

    def later(self, *rounds: set[int], folder: Path = Path("/nowhere")) -> dict[int, Doc]:
        """The same once these were put in, one group after the other."""
        for numbers in rounds:
            every = photos.read(None, self.held, self.pieces, folder)  # type: ignore[arg-type]
            new: dict[int, list[Any]] = {}
            for one in every:
                if one.n in numbers and not one.is_there:
                    assert one.why is None and one.piece_id is not None, (one.n, one.why)
                    block = one.block(photos._block_id(self.held.id, one.n))
                    new.setdefault(one.piece_id, []).append((one.gap, block))
            for piece_id, blocks in new.items():
                piece = self.pieces[piece_id]
                piece.text = with_blocks(piece.text or {}, blocks)
        return {at: piece.text or {} for at, piece in self.pieces.items()}


@pytest.fixture
def made(monkeypatch: pytest.MonkeyPatch) -> Any:
    def made(body: str, *, is_old: bool = False) -> Made:
        links = {f"r{n}": ("image", f"media/p{n}.png") for n in range(MOST)}
        media = {f"word/media/p{n}.png": content for n, content in enumerate(CONTENTS)}
        file = word_file(body, None, media, links).getvalue()
        book = read(io.BytesIO(file))
        shown = [one for piece in book.pieces for one in piece.pictures]
        names = [f"{hashlib.sha256(one.data).hexdigest()}.png" for one in shown]
        if is_old:
            _forget(book)
        found = load(dump(book, [], [], names))
        pieces = {"pieces": [{"id": at} for at in range(1, len(book.pieces) + 1)]}
        held = SimpleNamespace(id=7, pieces=pieces, sha256=hashlib.sha256(file).digest())
        library = {
            sha256: SimpleNamespace(id=n, caption=[], removed_at=None)
            for n, sha256 in enumerate(SUMS)
        }
        monkeypatch.setattr(store, "read", lambda db, held: found)
        monkeypatch.setattr(photos, "_by_file", lambda db, sums: library)
        monkeypatch.setattr(TextsNow, "from_word", {})
        return Made(found, held, file)

    return made


def _forget(book: Book) -> None:
    """What an import from before these places were kept does not say."""
    for piece in book.pieces:
        piece.pictures = [replace(one, above=None) for one in piece.pictures]


def places(texts: dict[int, Doc]) -> list[list[Any]]:
    """Each photo by its picture, and of everything else what it is and its first word."""
    return [
        [
            block["attrs"]["photo_id"] if block["type"] == "photo" else _said(block)
            for block in text["content"]
        ]
        for text in texts.values()
    ]


def _said(block: Any) -> str:
    while block.get("content") and block["type"] != "text":
        block = block["content"][0]
    return str(block["text"].split()[0] if block["type"] == "text" else block["type"])


def some_body(chance: random.Random) -> str:
    count = iter(range(MOST))

    def words() -> str:
        return " ".join(chance.choices(WORDS, k=chance.randint(8, 20))) + f" {chance.random()}."

    def shown() -> str:
        n = next(count, None)
        return "" if n is None else picture(f"r{n}")

    def paragraph() -> str:
        if chance.random() < 0.2:
            return run(words() + " ") + shown() + run(words())
        return run(words())

    kinds = {
        "words": lambda: par(paragraph()),
        "picture": lambda: par(shown()),
        "break": lambda: par("***"),
        "empty": lambda: par(""),
        "quote": lambda: par(paragraph(), "Quote"),
        "item": lambda: item(paragraph()),
        "section": lambda: par(words(), "Heading2"),
    }
    weights = [4, 6, 4, 2, 2, 3, 1]
    chapters = chance.randint(1, 2)
    return "".join(
        par(f"Chapter {chance.random()}", "Heading1")
        + "".join(
            kinds[kind]() for kind in chance.choices(list(kinds), weights, k=chance.randint(1, 12))
        )
        for _ in range(chapters)
    )


@pytest.mark.parametrize("is_old", [False, True])
def test_later_they_get_the_places_that_they_have_in_a_new_import(made: Any, is_old: bool) -> None:
    for seed in range(400):
        chance = random.Random(seed)
        book: Made = made(some_body(chance), is_old=is_old)
        every = set(range(len(book.found.pictures)))
        some = {n for n in every if chance.random() < 0.5}
        # Also if some of them were put in before the others.
        assert places(book.later(some, every)) == places(book.new()), seed


BETWEEN = [
    par("One", "Heading1"),
    *(par("The hall was built in one summer."), par(picture("r0")), par("***")),
    *(par(picture("r1")), par("***"), par(picture("r2")), par("Nobody had asked the county.")),
    *(par("***"), par("***"), par(picture("r3")), par("***")),
]
BREAK = "sceneBreak"
IN_WORD = [["The", 0, BREAK, 1, BREAK, 2, "Nobody", BREAK, BREAK, 3, BREAK]]


def test_a_picture_between_two_breaks_is_put_between_them(made: Any) -> None:
    book: Made = made("".join(BETWEEN))
    assert places(book.new()) == IN_WORD
    assert places(book.later({2}, {0, 1}, {3})) == IN_WORD


def test_an_older_import_is_asked_again_where_the_breaks_were(made: Any, tmp_path: Path) -> None:
    book: Made = made("".join(BETWEEN), is_old=True)
    path = files.path_of(tmp_path, book.held.sha256)
    path.parent.mkdir(exist_ok=True)
    path.write_bytes(book.file)
    assert places(book.later({0, 1, 2, 3}, folder=tmp_path)) == IN_WORD
    # Without the file they come after the breaks.
    (without,) = places(made("".join(BETWEEN), is_old=True).later({0, 1, 2, 3}))
    assert without == ["The", *[BREAK] * 2, 0, 1, 2, "Nobody", *[BREAK] * 3, 3]


def test_a_file_that_is_not_the_same_tells_nothing(made: Any, tmp_path: Path) -> None:
    book: Made = made("".join(BETWEEN), is_old=True)
    path = files.path_of(tmp_path, book.held.sha256)
    path.parent.mkdir(exist_ok=True)
    for content in (b"no Word file", made("".join(BETWEEN[:5])).file):
        path.write_bytes(content)
        breaks_again.tell(book.found.book, tmp_path, book.held.sha256)
        assert all(one.above is None for piece in book.found.book.pieces for one in piece.pictures)
