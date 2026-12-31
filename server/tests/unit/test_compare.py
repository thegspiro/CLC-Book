"""How much of one text is missing from another."""

import random
import time
from string import ascii_letters, digits

import pytest

from clcbook.writing.compare import missing
from tests.unit.test_document import (
    A,
    B,
    doc,
    footnote,
    h,
    marked,
    needs,
    p,
    photo,
    private,
    source,
    stop,
    suggested,
    tag,
    text,
    words,
)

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
        (doc(p("x", footnote("so it was"))), doc(p("x")), 10),
        (doc(p("x", footnote("so it was"))), doc(p("x", footnote("so it was", "too"))), 0),
        (doc(p("x", needs(note="ask Ann"))), doc(p("x")), 22),
        (doc(p("x", footnote(source(prefix="see also")))), doc(p("x", footnote(source()))), 9),
        (doc(p("x", footnote("why"), "y")), doc(p("x"), p("y", footnote("why"))), 0),
        (doc(p("a ", text("teh", suggested("teh", "the")), " b")), doc(p("a teh b")), 0),
        (doc(p("a teh b")), doc(p("a ", text("teh", suggested("teh", "the")), " b")), 0),
        (doc(p(text("teh", suggested("teh", "the")))), doc(p(text("teh", suggested("teh")))), 0),
        (
            doc(p("x", footnote(words("a t", text("eh", suggested("eh")))))),
            doc(p("x", footnote("a teh"))),
            0,
        ),
        (
            doc(p(text("t", tag()), text("eh", suggested("eh"), tag()))),
            doc(p(text("teh", suggested("teh", "the")))),
            0,
        ),
    ],
)
def test_missing(old: dict[str, object], new: dict[str, object], expected: int) -> None:
    assert missing(old, new) == expected


def test_a_note_that_only_cites_counts_for_something() -> None:
    """Nothing is typed in it, but a source was looked up, so many of them are much to lose."""
    many = [footnote(source(number + 1), note_id=f"{number:012d}") for number in range(40)]
    assert missing(doc(p("x", *many)), doc(p("x"))) > 200
    assert missing(doc(p("x", *many)), doc(p("x", *reversed(many)))) == 0
    one, other = doc(p("x", footnote(source(3)))), doc(p("x", footnote(source(4))))
    assert 0 < missing(one, other) < 20


def test_a_photo_and_its_own_caption_count_for_something() -> None:
    """To choose a photo is work too, and a caption was typed."""
    chosen, own = doc(p("x"), photo(3)), doc(p("x"), photo(3, caption=[text("The old hall")]))
    assert 0 < missing(chosen, doc(p("x"))) < 20
    assert 0 < missing(chosen, doc(p("x"), photo(4))) < 20
    assert missing(own, chosen) == len(" The old hall")
    assert missing(chosen, own) == 0
    # Only moved, or in another size.
    assert missing(own, doc(own["content"][1], p("x"))) == 0
    assert missing(chosen, doc(p("x"), photo(3, size="half"))) == 0


def test_what_is_chosen_in_a_note_counts_for_something() -> None:
    def at(kind: str) -> dict[str, object]:
        return doc(p("x", footnote(source(3, locator={"type": kind, "value": "12"}))))

    assert 0 < missing(at("page"), at("time")) < 20
    assert missing(at("page"), at("page")) == 0
    unsure, sure = doc(p("x", footnote("y", unsure=True))), doc(p("x", footnote("y")))
    assert 0 < missing(unsure, sure) < 20
    assert missing(sure, unsure) == 0
    many = [needs(f"{number:012d}") for number in range(40)]
    assert missing(doc(p("x", *many)), doc(p("x"))) > 200
    assert 0 < missing(doc(p("x", *many)), doc(p("x", *many[1:]))) < 20


def test_a_text_without_spaces() -> None:
    full = doc(p(CHINESE))
    assert missing(full, doc(p())) >= 3000
    edited = CHINESE[:500] + "\u4e00" + CHINESE[500:2000] + CHINESE[2001:]
    assert missing(full, doc(p(edited))) < 5


def a_text(seed: int, characters: int, *, chinese: bool = False, vocabulary: int = 230) -> str:
    """Made-up writing on one subject: a few words are used often, and most of them rarely."""
    rng, fixed = random.Random(seed), random.Random(1)
    letters = "etaoinshrdlucm"
    pool = [
        chr(0x4E00 + fixed.randrange(5000))
        if chinese
        else "".join(fixed.choices(letters, k=min(2 + rank // 12, fixed.randint(3, 8))))
        for rank in range(vocabulary)
    ]
    weights = [1 / (rank + 3) for rank in range(vocabulary)]
    found = ""
    while len(found) < characters:
        words = rng.choices(pool, weights, k=rng.randint(6, 18))
        found += ("" if chinese else " ").join(words) + ("\u3002" if chinese else ". ")
    return found


@pytest.mark.parametrize("chinese", [False, True])
def test_new_writing_on_the_same_subject_is_missing(chinese: bool) -> None:
    """The words of an earlier text must not stand in for those of another one."""
    earlier = doc(p(a_text(2, 28_000, chinese=chinese, vocabulary=2_000)))
    for size in (500, 2_500, 6_000):
        new = doc(p(a_text(3, size, chinese=chinese, vocabulary=2_000)))
        assert missing(new, earlier) > size * 0.6
    small = doc(p(a_text(4, 15_000, chinese=chinese)))
    assert missing(small, doc(p(a_text(5, 28_000, chinese=chinese)))) > 3_000


def test_one_word() -> None:
    assert missing(doc(p("word")), doc(p("other"))) == 5
    assert missing(doc(p("word")), doc(p("some other word here"))) == 0
    assert missing(doc(p("\u4e00")), doc(p("x"))) == 1
    assert missing(doc(p("\U0001f600")), doc(p())) == 2


def test_a_few_corrections_are_few_characters() -> None:
    for chinese in (False, True):
        old = a_text(6, 3_000, chinese=chinese)
        new = old[:500] + "x" + old[501:1500] + old[1502:2500] + "y" + old[2500:]
        assert missing(doc(p(old)), doc(p(new))) < 50


def test_a_note_on_words_that_are_divided_counts_once() -> None:
    mark = private("comeBack", note="note")
    whole = doc(p(marked(text("one two"), mark)))
    divided = doc(p(text("one", mark), text(" ", mark, {"type": "bold"}), text("two", mark)))
    assert missing(divided, whole) == 0


def test_tags_are_nothing_that_can_be_missing() -> None:
    plain = doc(p("one two"), p("three", footnote("See Avery")))
    note = footnote(words("See ", text("Avery", tag("1" * 12))))
    with_tags = doc(p(text("one", tag(sub="mill")), " two"), p(text("three", tag()), note))
    other = doc(p(text("one two", tag(subject_id=3))), p("three", footnote("See Avery")))
    for old, new in ((plain, with_tags), (with_tags, plain), (with_tags, other)):
        assert missing(old, new) == 0


@pytest.mark.parametrize(
    "large",
    [
        doc(*[p("some words of a line")] * 100_000),
        doc(p("word " * 1_400_000)),
        doc(p("x" * 7_000_000)),
        doc(p("".join(chr(0x4E00 + n * n % 19_997) for n in range(2_500_000)))),
        doc(*[p(f"{number}") for number in range(150_000)]),
    ],
)
def test_it_is_fast(large: dict[str, list[object]]) -> None:
    start = time.monotonic()
    missing(large, doc(p("other"), *large["content"][1:-1], p("another")))
    missing(large, doc(p("x")))
    assert time.monotonic() - start < 6


def without_a_space(seed: int, characters: int) -> str:
    return "".join(random.Random(seed).choices(ascii_letters + digits, k=characters))


@pytest.mark.parametrize("words", [1, 750])
def test_long_words_that_repeat_nothing_are_fast_too(words: int) -> None:
    """Such as a picture that was pasted as letters: 7.5 MB, in one word or in many."""
    each = 7_500_000 // words
    first, second = (
        doc(p(" ".join(without_a_space(1000 * seed + n, each) for n in range(words))))
        for seed in (1, 2)
    )
    start = time.monotonic()
    assert missing(first, second) > 7_000_000
    assert time.monotonic() - start < 3


def test_a_long_word_that_stays_is_not_missing_from_a_long_text() -> None:
    stays, goes = without_a_space(1, 400_000), without_a_space(2, 400_000)
    old = doc(p(f"one {stays} two {goes} three"))
    assert 399_000 < missing(old, doc(p(f"three {stays} one two"))) < 401_000
