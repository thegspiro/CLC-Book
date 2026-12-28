"""How much of one text is missing from another."""

import time

import pytest

from clcbook.writing.compare import missing
from tests.unit.test_document import A, B, doc, h, marked, p, private, stop, text

CHINESE = "".join(chr(0x4E00 + (number * 37) % 5000) for number in range(3000))


@pytest.mark.parametrize(
    ("old", "new", "expected"),
    [
        (doc(p("one two")), doc(p("one two")), 0),
        (doc(p("one tw")), doc(p("one two three")), 0),  # typing on
        (doc(p("one three")), doc(p("one two three")), 0),  # typing in the middle
        (doc(p("a"), p("b b"), p("c")), doc(p("b b"), p("c"), p("a")), 0),  # a move
        (doc(p("one two")), doc(p("one"), p("two")), 0),
        (doc(p("one two")), doc(p(text("one", {"type": "bold"}), " two")), 0),
        (doc(p("one two three")), doc(p("one three")), 5),
        (doc(p("word " * 99)), doc(p()), 495),
        (doc(p("word " * 99)), doc(p("else " * 99)), 495),
        (doc(h(1, A, "Title"), p("x")), doc(p("x")), 6),
        (doc(h(1, A, "T", note="plan")), doc(h(1, A, "T")), 5),
        (doc(p("x", stop(B, "come back"))), doc(p("x")), 10),
        (doc(p(CHINESE)), doc(p(CHINESE + "\u4e00")), 0),
    ],
)
def test_missing(old: dict[str, object], new: dict[str, object], expected: int) -> None:
    assert missing(old, new) == expected


def test_a_text_without_spaces() -> None:
    full = doc(p(CHINESE))
    assert missing(full, doc(p())) >= 3000
    edited = CHINESE[:500] + "\u4e00" + CHINESE[500:2000] + CHINESE[2001:]
    assert missing(full, doc(p(edited))) < 5


def test_a_note_on_words_that_are_divided_counts_once() -> None:
    mark = private("comeBack", note="note")
    whole = doc(p(marked(text("one two"), mark)))
    divided = doc(p(text("one", mark), text(" ", mark, {"type": "bold"}), text("two", mark)))
    assert missing(divided, whole) == 0


@pytest.mark.parametrize(
    "large",
    [
        doc(*[p("some words of a line")] * 100_000),
        doc(p("word " * 1_400_000)),
        doc(p("x" * 7_000_000)),
        doc(*[p(f"{number}") for number in range(150_000)]),
    ],
)
def test_it_is_fast(large: dict[str, list[object]]) -> None:
    start = time.monotonic()
    missing(large, doc(p("other"), *large["content"][1:-1], p("another")))
    missing(large, doc(p("x")))
    assert time.monotonic() - start < 6
