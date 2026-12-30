"""What may be answered, what an answer makes of the texts, and which go to the next file."""

import struct
import time
from pathlib import Path
from typing import Any

import pytest

from clcbook.errors import ApiError
from clcbook.transfer import files
from clcbook.transfer.answers import Answers, Checker, carried, chain, footnotes_of
from clcbook.transfer.bring_in import incoming
from clcbook.transfer.saved import Json, Saved
from clcbook.transfer.view import found_view
from clcbook.word.model import Book, Doubt, IndexMark, LeftOut, Link, Picture, Piece, Sign, Spot
from clcbook.word.reader import read
from clcbook.writing.document import FOOTNOTE_LENGTH, Doc, check
from tests.unit.test_document import A, B, C, D, M, N, doc, footnote, h, p, private, stop
from tests.unit.test_document import text as words_of
from tests.unit.test_document import words as note_words
from tests.word_files import note_ref, par, picture, png, run, word_file

W, X, Y, Z = "w" * 12, "x" * 12, "y" * 12, "z" * 12
PAGE = {"type": "page", "value": "45"}


def work(key: str, words: str = "", source_id: int | None = None, **more: Any) -> Json:
    made: Json = {"key": key, "source_id": source_id, "kind": "book", "fields": {"title": key}}
    return made | {"origin": "footnote", "words": words or key, "sure": True} | more


def proposal(note: str, work: str | None = None, locator: Json | None = None) -> Json:
    made: Json = {"note": note, "piece": 0, "group": "probable", "work": work, "locator": locator}
    return made | {"left_over": ""}


def typed(note_id: str, *words: Any) -> Json:
    return footnote(*words, unsure=True, note_id=note_id)


def found(*texts: Doc, works: Any = (), proposals: Any = (), signs: Any = ()) -> Saved:
    pieces = [Piece("body", f"Chapter {number}", text) for number, text in enumerate(texts)]
    if signs:
        pieces[0].signs = [Sign(Spot(0), sign, "##") for sign in signs]
    return Saved(Book(pieces=pieces), list(works), list(proposals), [])


def as_source(work: str, **more: Any) -> Json:
    return {"as": "source", "work": work, "locator": None, "suffix": ""} | more


BOOK = found(
    doc(p("One", typed(A, "Smith, 45."), stop())),
    works=[work(key) for key in (W, X, Y, Z)],
    signs=[M],
)


def ask(kind: str, item: str, value: object, answers: Answers | None = None) -> Any:
    try:
        return Checker(BOOK, lambda source_id: source_id == 7).check(
            answers or {}, kind, item, value
        )
    except ApiError as error:
        assert error.status == 422
        return error.code


# --- checking


@pytest.mark.parametrize(
    ("kind", "item", "value"),
    [
        ("title", "0", {"title": "Another"}),
        ("work", W, {"kind": "letter", "fields": {"title": "To Ann"}}),
        ("work", W, {"same_as": X}),
        ("work", W, {"source_id": 7}),
        ("work", W, {"skip": True}),
        ("note", A, {"as": "words"}),
        ("note", A, as_source(W)),
        ("note", A, as_source(W, locator=PAGE, suffix="for more")),
        ("sign", M, {"keep": False}),
        ("sign", M, {"keep": True}),
    ],
)
def test_what_may_be_answered(kind: str, item: str, value: Json) -> None:
    assert ask(kind, item, value) == value
    assert ask(kind, item, None) is None


@pytest.mark.parametrize(
    ("kind", "item", "value"),
    [
        ("title", "1", {"title": "a"}),
        ("title", "00", {"title": "a"}),
        ("title", "0", {"title": " "}),
        ("title", "0", {"title": "a" * 301}),
        ("title", "0", {"title": "a\0"}),
        ("title", "0", {"title": 4}),
        ("title", "0", "a"),
        ("title", "0", {}),
        ("work", A, {"skip": True}),
        ("work", W, {"skip": 1}),
        ("work", W, {"skip": True, "same_as": X}),
        ("work", W, {"same_as": W}),
        ("work", W, {"same_as": A}),
        ("work", W, {"same_as": [X]}),
        ("work", W, {"source_id": 8}),
        ("work", W, {"source_id": True}),
        ("work", W, {"source_id": 0}),
        ("work", W, {"kind": "book", "fields": {}}),
        ("work", W, {"kind": "poem", "fields": {"title": "a"}}),
        ("work", W, {"kind": ["book"], "fields": {"title": "a"}}),
        ("work", W, {"kind": "book", "fields": {"title": "a", "more": "b"}}),
        ("note", B, {"as": "words"}),
        ("note", A, {"as": "words", "work": W}),
        ("note", A, {"as": "other"}),
        ("note", A, {"as": "source", "work": W}),
        ("note", A, as_source(B)),
        ("note", A, as_source(W, locator={"type": "page", "value": " "})),
        ("note", A, as_source(W, locator={"type": "leaf", "value": "4"})),
        ("note", A, as_source(W, suffix="a" * 501)),
        ("note", A, as_source(W, suffix=None)),
        ("sign", A, {"keep": False}),
        ("sign", M, {"keep": 0}),
        ("sign", M, {"keep": False, "more": 1}),
        ("other", M, {"keep": False}),
        ("other", M, None),
        ("note", B, None),
    ],
)
def test_what_is_refused(kind: str, item: str, value: object) -> None:
    assert ask(kind, item, value) == "bad_answer"


def test_fields_are_cleaned() -> None:
    given = {"kind": "book", "fields": {"title": " Barns ", "volume": ""}}
    assert ask("work", W, given) == {"kind": "book", "fields": {"title": "Barns"}}


def test_the_same_as_in_a_chain_and_never_in_a_circle() -> None:
    answers: Answers = {("work", W): {"same_as": X}, ("work", X): {"same_as": Y}}
    assert chain(answers, W) == [W, X, Y]
    assert ask("work", Y, {"same_as": W}, answers) == "bad_answer"
    assert ask("work", X, {"same_as": W}, answers) == "bad_answer"
    assert ask("work", Y, {"same_as": Z}, answers) == {"same_as": Z}
    circle: Answers = {("work", W): {"same_as": X}, ("work", X): {"same_as": W}}
    assert chain(circle, W) == [W, X]


def test_no_footnote_is_confirmed_as_a_skipped_work() -> None:
    answers: Answers = {("work", W): {"same_as": X}, ("work", X): {"skip": True}}
    assert ask("note", A, as_source(W), answers) == "bad_answer"
    assert ask("note", A, as_source(Y), answers) == as_source(Y)


def test_no_work_is_skipped_that_a_footnote_is_confirmed_for() -> None:
    answers: Answers = {("note", A): as_source(W), ("work", W): {"same_as": X}}
    skip = {"skip": True}
    assert ask("work", X, skip, answers) == "bad_answer"
    assert ask("work", Y, skip, answers) == skip
    answers["work", Y] = skip
    assert ask("work", X, {"same_as": Y}, answers) == "bad_answer"
    assert ask("work", X, {"same_as": Z}, answers) == {"same_as": Z}
    assert ask("work", X, skip, answers | {("note", A): {"as": "words"}}) == skip


# --- the texts


def test_footnotes_come_in_as_they_were_answered() -> None:
    said = note_words("Smith, ", words_of("Barns", {"type": "italic"}))
    notes = [typed(each, said) for each in (A, B, C)]
    book = found(doc(p("One", *notes)), works=[work(W), work(X)])
    answers: Answers = {
        ("note", B): {"as": "words"},
        ("note", C): as_source(W, locator=PAGE, suffix="for more"),
        ("work", W): {"same_as": X},
    }
    [piece] = incoming(book, answers, {X: 12})
    _, first, second, third = check(piece.text)["content"][0]["content"]
    assert first == notes[0]
    assert second["attrs"] == notes[1]["attrs"] | {"unsure": False}
    source = {
        "type": "source",
        "source_id": 12,
        "locator": PAGE,
        "prefix": "",
        "suffix": "for more",
    }
    assert third["attrs"] == {"id": C, "unsure": False, "parts": [source]}


def test_a_sign_that_is_not_kept_takes_no_words_along() -> None:
    def text(*first: Json) -> Doc:
        bold = {"type": "bold"}
        return doc(
            h(1, D, "Head"),
            p(*first),
            p(stop(N)),
            {"type": "blockquote", "content": [p(words_of("bold", bold, private("comeBack")))]},
        )

    marked = text(
        words_of("a "), words_of("b", private("comeBack")), words_of(" c"), stop(N), words_of("d")
    )
    book = found(marked, signs=[M, N])
    gone: Answers = {("sign", M): {"keep": False}, ("sign", N): {"keep": True}}
    [piece] = incoming(book, gone, {})
    assert check(piece.text) == doc(
        h(1, D, "Head"),
        p(words_of("a b c"), stop(N), words_of("d")),
        p(stop(N)),
        {"type": "blockquote", "content": [p(words_of("bold", {"type": "bold"}))]},
    )
    [piece] = incoming(book, gone | {("sign", N): {"keep": False}}, {})
    assert check(piece.text)["content"][1:3] == [p("a b cd"), {"type": "paragraph"}]
    [piece] = incoming(book, {}, {})
    assert piece.text == marked


def test_titles() -> None:
    book = found(doc(p("a")), doc(p("b")))
    book.book.pieces[1].title = ""
    assert [piece.title for piece in incoming(book, {}, {})] == ["Chapter 0", "Untitled"]
    answers: Answers = {("title", "1"): {"title": "Two"}}
    assert [piece.title for piece in incoming(book, answers, {})] == ["Chapter 0", "Two"]


# --- the next file


def test_answers_go_along_with_the_same_words() -> None:
    old = found(
        doc(p("a", typed(A, "Smith, 45."), typed(B, "Roe, 9."), typed(C, "Gone."))),
        works=[work(W, "Smith, Barns"), work(X, "Roe, Mills"), work(Y, "Gone")],
    )
    new = found(
        doc(p("Other words", typed(M, "Roe, 9."), typed(N, "Smith, 45."))),
        works=[work(Z, "Roe, Mills"), work(W, "Smith, Barns")],
    )
    given: Answers = {
        ("note", A): as_source(W, locator=PAGE),
        ("note", B): as_source(X),
        ("note", C): {"as": "words"},
        ("work", W): {"kind": "book", "fields": {"title": "Barns"}},
        ("work", X): {"same_as": W},
        ("work", Y): {"skip": True},
        ("title", "0"): {"title": "Not taken"},
    }
    assert carried(old, given, new, {}) == {
        ("note", N): as_source(W, locator=PAGE),
        ("note", M): as_source(Z),
        ("work", W): given["work", W],
        ("work", Z): {"same_as": W},
    }


def test_the_same_words_twice_are_taken_in_order() -> None:
    old = found(doc(p(typed(A, "Ibid."), typed(B, "Ibid."))), works=[work(W), work(X)])
    given: Answers = {("note", A): as_source(W), ("note", B): as_source(X)}
    new = found(doc(p(typed(M, "Ibid."), typed(N, "Ibid."))), works=[work(W), work(X)])
    assert carried(old, given, new, {}) == {("note", M): as_source(W), ("note", N): as_source(X)}


def test_with_one_more_of_the_same_words_no_footnote_gets_the_source_of_another() -> None:
    old = found(doc(p(typed(A, "Ibid."), typed(B, "Ibid."))), works=[work(W), work(X)])
    given: Answers = {("note", A): as_source(W), ("note", B): as_source(X)}
    new = found(
        doc(p(typed(C, "Ibid."), typed(M, "Ibid."), typed(N, "Ibid."))),
        works=[work(W), work(X)],
        proposals=[proposal(C, W), proposal(M, W), proposal(N, X)],
    )
    assert carried(old, given, new, {}) == {("note", C): as_source(W)}


def test_a_short_footnote_that_means_something_else_now_is_not_confirmed() -> None:
    """The words are the same, as often as before, but what stands before them is not."""
    other_page = PAGE | {"value": "47"}
    works = [work(W), work(X)]
    given: Answers = {("note", A): as_source(W, locator=PAGE)}
    old = found(doc(p(typed(A, "Ibid."))), works=works, proposals=[proposal(A, W, PAGE)])

    def next_file(work: str | None, locator: Json | None) -> Answers:
        proposals = [proposal(M, work, locator)]
        new = found(doc(p(typed(M, "Ibid."))), works=works, proposals=proposals)
        return carried(old, given, new, {})

    assert next_file(X, PAGE) == {}
    assert next_file(W, other_page) == {}
    assert next_file(None, None) == {}
    assert next_file(W, PAGE) == {("note", M): as_source(W, locator=PAGE)}


def test_what_was_chosen_against_the_proposal_goes_along_if_that_is_as_it_was() -> None:
    works = [work(W), work(X)]
    given: Answers = {("note", A): as_source(X, locator=PAGE)}
    old = found(doc(p(typed(A, "Smith, 45."))), works=works, proposals=[proposal(A, W)])
    new = found(doc(p(typed(M, "Smith, 45."))), works=works, proposals=[proposal(M, W)])
    assert carried(old, given, new, {}) == {("note", M): as_source(X, locator=PAGE)}


def test_a_work_that_is_in_the_library_by_now_is_found_there() -> None:
    old = found(doc(p(typed(A, "Smith, 45."))), works=[work(W, "Smith, Barn")])
    given: Answers = {
        ("note", A): as_source(W),
        ("work", W): {"kind": "book", "fields": {"title": "Barns"}},
    }
    new = found(doc(p(typed(M, "Smith, 45."))), works=[work(Z, "Smith, Barns", source_id=7)])
    assert carried(old, given, new, {W: 7}) == {("note", M): as_source(Z)}


def test_two_works_that_have_become_one_make_no_circle() -> None:
    old = found(works=[work(W), work(X), work(Y)])
    given: Answers = {("work", W): {"same_as": X}, ("work", X): {"same_as": Y}}
    new = found(works=[work(Z, source_id=7), work(X)])
    assert carried(old, given, new, {W: 7, Y: 7}) == {("work", Z): {"same_as": X}}


# --- what the screen gets


def test_a_footnote_in_a_caption_is_reported(tmp_path: Path) -> None:
    body = (
        par("One", "Heading1")
        + par(run("Words. More") + note_ref(1))
        + par(picture())
        + par(run("A barn") + note_ref(2), "Caption")
    )
    book = read(word_file(body, {1: par("Smith, 45."), 2: par("From Ann Roe.")}))
    name = files.put_picture(tmp_path, png(), "image/png")
    seen = found_view(Saved(book, [], [], [name]), {}, tmp_path)
    assert [(doubt.kind, doubt.words, doubt.piece) for doubt in seen.doubts] == [
        ("note_in_caption", "From Ann Roe.", 0)
    ]
    assert [(note.number, note.before) for note in seen.notes] == [(1, "More")]
    assert [(shown.caption, shown.is_sharp) for shown in seen.pictures] == [("A barn", False)]


def test_what_is_before_a_footnote_or_a_sign(tmp_path: Path) -> None:
    text = doc(
        p("First. The end", typed(A, "a"), " and more", stop(N), typed(B, "b")),
        p(typed(C, "c"), "After it"),
        p(
            "Over there. It was",
            words_of("marked", private("comeBack")),
            words_of("on", private("comeBack")),
        ),
    )
    seen = found_view(found(text, signs=[M, N]), {}, tmp_path)
    assert [note.before for note in seen.notes] == ["The end", "The end and more", "After it"]
    assert [sign.before for sign in seen.signs] == ["It was", "The end and more"]


def test_what_is_before_is_cut_at_a_word_and_says_so(tmp_path: Path) -> None:
    def before(*line: Any) -> str:
        [note] = found_view(found(doc(p(*line))), {}, tmp_path).notes
        return note.before

    long = "elephant " * 30
    said = before(f"Short. The {long}ends", typed(A, "a"))
    assert said.startswith("\u2026 elephant ") and said.endswith(" elephant ends")
    assert 70 < len(said) <= 82
    # Exactly as long as it may be, and where a word begins just at the cut.
    assert before(f"First. {'W' * 80}", typed(A, "a")) == "W" * 80
    assert before(f"Aa {'w' * 80}", typed(A, "a")) == f"\u2026 {'w' * 80}"
    # One that has no space in it, as an address, is cut all the same.
    assert before("w" * 200, typed(A, "a")) == f"\u2026 {'w' * 80}"
    # The words after it are cut at their end.
    said = before(typed(A, "a"), long)
    assert said.startswith("elephant ") and said.endswith(" elephant \u2026")


def test_a_footnote_that_is_too_long_is_reported(tmp_path: Path) -> None:
    text = doc(p("a", typed(A, "x" * (FOOTNOTE_LENGTH + 1)), typed(B, "x" * FOOTNOTE_LENGTH)))
    [doubt] = found_view(found(text), {}, tmp_path).doubts
    assert (doubt.kind, doubt.words) == ("long_note", "x" * 80)


def jpeg(width: int, height: int) -> bytes:
    size = struct.pack(">BBHBHHB", 0xFF, 0xC2, 8, 8, height, width, 1)
    return b"\xff\xd8\xff\xe1\x00\x06abcd\xff\xff\xdb\x00\x04ab" + size


def test_the_size_of_a_picture(tmp_path: Path) -> None:
    gif = b"GIF89a" + struct.pack("<HH", 30, 20) + b"rest"
    for data, size in (
        (png(30, 20), (30, 20)),
        (jpeg(300, 200), (300, 200)),
        (gif, (30, 20)),
        (b"\xff\xd8\xff\xe0 made up", None),
        (b"\xff\xd8\xff\xe1\x00\x00", None),
        (b"\x89PNG\r\n\x1a\n", None),
        (b"<svg/>", None),
    ):
        assert files.pixels(tmp_path, files.put_picture(tmp_path, data, "image/x")) == size
    assert files.pixels(tmp_path, "gone.png") is None


def test_which_pictures_are_sharp(tmp_path: Path) -> None:
    def shot(width: float, height: float, crop: Any = (0, 0, 0, 0)) -> Picture:
        return Picture(Spot(0), True, b"", "image/png", width, height, crop=crop)

    shots = [
        shot(144, 72),
        shot(144.1, 72),
        shot(145, 72),
        shot(144, 73),
        shot(72, 72, (0.5, 0, 0, 0)),
        shot(144, 72, (0.5, 0, 0, 0)),
        shot(0, 0),
    ]
    name = files.put_picture(tmp_path, png(600, 300), "image/png")
    book = Book(pieces=[Piece("body", "One", doc(p("a")), pictures=shots)])
    seen = found_view(Saved(book, [], [], [name] * len(shots)), {}, tmp_path)
    assert [shown.is_sharp for shown in seen.pictures] == [
        True,
        True,
        False,
        False,
        True,
        False,
        None,
    ]


def test_a_large_file_is_shown_in_well_under_a_second(tmp_path: Path) -> None:
    ids = (f"{number:012d}" for number in range(10_000))
    names = [files.put_picture(tmp_path, png(100, 100 + n), "image/png") for n in range(70)]
    pieces = []
    proposals = []
    for _ in range(30):
        blocks: list[Json] = []
        for _ in range(100):
            note = (
                typed(next(ids), "Smith, Barns, 45.") if len(blocks) % 10 == 0 else stop(next(ids))
            )
            blocks.append(p("A sentence of words. " * 8, note, "And the last of it."))
            if note["type"] == "footnote":
                proposals.append(proposal(note["attrs"]["id"], W))
        shots = [Picture(Spot(0), True, b"", "image/png", 144, 72) for _ in range(70 // 30 + 1)]
        pieces.append(Piece("body", "Title", doc(*blocks), pictures=shots))
    count = sum(len(piece.pictures) for piece in pieces)
    book = Saved(Book(pieces=pieces), [work(W)], proposals, (names * 2)[:count])
    begun = time.perf_counter()
    seen = found_view(book, {}, tmp_path)
    taken = time.perf_counter() - begun
    assert (len(seen.notes), len(seen.pictures)) == (300, 90)
    assert taken < 1, taken


def test_everything_else_that_was_found(tmp_path: Path) -> None:
    piece = Piece("front", "", doc(p(), p("First words")), number=3)
    piece.index_marks = [IndexMark(Spot(0), "Roe, Ann")] * 2
    piece.links = [Link(Spot(0), "page 9", "page")]
    book = Book(
        [piece], [], [Doubt("table", "a | b", 0, Spot(0))], [LeftOut("index", "Index", "R")]
    )
    answers: Answers = {("title", "0"): {"title": "One"}}
    seen = found_view(Saved(book, [work(W)], [], []), answers, tmp_path).model_dump()
    assert seen == {
        "pieces": [
            {
                "index": 0,
                "place": "front",
                "number": 3,
                "title": "",
                "words": 2,
                "counts": {
                    "footnotes": 0,
                    "sources_needed": 0,
                    "signs": 0,
                    "pictures": 0,
                    "suggestions": 0,
                },
                "first_words": "First words",
            }
        ],
        "works": [work(W)],
        "notes": [],
        "signs": [],
        "pictures": [],
        "doubts": [{"kind": "table", "words": "a | b", "piece": 0}],
        "left_out": [{"kind": "index", "title": "Index", "words": "R"}],
        "kept": {"index_marks": 2, "links": 1},
        "answers": [{"kind": "title", "item": "0", "value": {"title": "One"}}],
    }


def test_the_footnotes_and_their_words() -> None:
    assert footnotes_of(BOOK) == [(A, "Smith, 45.")]
