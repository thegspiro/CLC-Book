"""What the index of the book prints and in which order, without its page numbers."""

import copy
import time
from datetime import UTC, datetime
from typing import Any

import pytest

from clcbook.exports.book import Entry, to_blocks
from clcbook.exports.index import Index, Place, build, order, tagged, with_marks
from clcbook.exports.typesetting import NoteSpot
from clcbook.models import Subject
from clcbook.writing.document import Doc
from tests.unit.test_book import piece, runs_in
from tests.unit.test_document import (
    A,
    doc,
    footnote,
    h,
    marked,
    node,
    p,
    private,
    stop,
    suggested,
    tag,
    text,
    titled,
    words,
)

NOW = datetime(2026, 1, 9, tzinfo=UTC)


def subject(subject_id: int, name: str = "Avery, Thomas", *points: str, **more: Any) -> Subject:
    """A record whose other names each have a pointer in the index."""
    values: dict[str, Any] = {
        **{"id": subject_id, "kind": "person", "name": name, "note": "SECRET"},
        "others": [{"name": other, "points": True} for other in points],
        **{"removed_at": None, "merged_into": None},
    }
    return Subject(**(values | more))


def ids(letter: str) -> str:
    return letter * 12


def noted(said: str, *with_marks: dict[str, Any]) -> dict[str, Any]:
    return footnote(words(text(said, *with_marks)))


def built(*subjects: Subject, texts: list[Doc] | None = None, for_word: bool = False) -> Index:
    """Without texts, each record is tagged once, in one chapter."""
    if texts is None:
        tags = [tag(f"{one.id:012}", one.id) for one in subjects]
        texts = [doc(p(*(text(f"w{n}", each) for n, each in enumerate(tags))))]
    entries = [Entry(piece(n, text=one), n) for n, one in enumerate(texts, 1)]
    return build(entries, subjects, for_word=for_word)


def names(index: Index) -> list[str]:
    return [entry.name for entry in index.entries]


# --- the order


@pytest.mark.parametrize(
    "ordered",
    [
        ["Avery", "avery hall", "Berg"],
        ["Newark", "Newton", "New York", "Newyorkers"],  # letter by letter
        ["Åberg", "Abner", "Ábrams"],
        ["Avery, Thomas", "Avery Hall"],  # up to the comma first
        ["Avery, Ann", "Avery, Thomas", "Avery, Thomas, Jr."],
        # At each comma and parenthesis the alphabet begins again.
        ["Avery, Thomas", "Avery, Thomas, Jr.", "Avery, Thomasina", "Avery, Thomas Jacob"],
        ["Cedar Hollow", "Cedar Hollow (town)", "Cedar Hollow, Ann", "Cedar Hollow Fellowship"],
        ["Hall, John", "Hall, John (blacksmith)", "Hall, John A."],
        ["Oden", "(Old) Barn", "Olsen"],
        ["2 John", "10 John", "1901 fire", "Adams"],  # numbers first, by their size
        ["O'Brien", "Obst", "“Old Barn, The”", "Olsen"],
        ["Oden", "Østby", "Otis"],
        ["Cjelle", "C.J. Hall"],
        ["Zimmer", "Ωmega"],
    ],
    ids=lambda names: names[0],
)
def test_the_order_of_the_names(ordered: list[str]) -> None:
    assert sorted(reversed(ordered), key=order) == ordered
    subjects = [subject(n, name) for n, name in enumerate(reversed(ordered), 1)]
    assert names(built(*subjects)) == ordered


def test_the_letter_that_a_name_stands_under() -> None:
    found = built(*(subject(n, name) for n, name in enumerate(["1901 fire", "Åberg", "abbey"], 1)))
    assert [(entry.name, entry.letter) for entry in found.entries] == [
        ("1901 fire", ""),
        ("abbey", "A"),
        ("Åberg", "A"),
    ]


def test_two_records_of_one_name_are_two_entries() -> None:
    found = built(subject(1, "Smith, John"), subject(2, "Smith, John"))
    assert names(found) == ["Smith, John", "Smith, John"]
    assert [len(entry.places) for entry in found.entries] == [1, 1]


# --- what is in it


def test_places_come_in_the_order_of_the_book_and_have_marks_of_their_own() -> None:
    first = doc(
        p(text("Tom", tag(ids("a"), 1)), " and ", text("Ann", tag(ids("b"), 2))),
        p("x", footnote("no tag", note_id=ids("m"))),
        node(
            "bulletList", node("listItem", p("y", footnote(words(text("Tom", tag(ids("c"), 1))))))
        ),
    )
    second = doc(p(text("Tom", tag(ids("a"), 1))), p(text("came", tag(ids("a"), 1))))
    found = built(subject(1), subject(2, "Berg, Ann"), texts=[first, second])
    [avery, berg] = found.entries
    assert avery.places == [
        Place(0, ids("a"), 1, None, None),
        Place(0, ids("c"), 3, None, 2),
        Place(1, ids("a"), 4, 5, None),
    ]
    assert berg.places == [Place(0, ids("b"), 2, None, None)]


def test_tags_that_overlap_each_count() -> None:
    one, two = tag(ids("a"), 1), tag(ids("b"), 2)
    inside = doc(p("of ", text("the ", one), text("Hall", one, two)), p(text("stood", one)))
    found = built(subject(1), subject(2, "Hall"), texts=[inside])
    assert [entry.places for entry in found.entries] == [
        [Place(0, ids("a"), 1, 2, None)],
        [Place(0, ids("b"), 3, None, None)],
    ]
    twice = doc(p(text("Tom", tag(ids("a"), 1), tag(ids("b"), 1, "youth"))))
    [entry] = built(subject(1), texts=[twice]).entries
    assert (len(entry.places), len(entry.subs)) == (1, 1)


def test_all_tags_of_a_note_share_its_mark() -> None:
    both = footnote(words(text("Tom", tag(ids("a"), 1)), text("Ann", tag(ids("b"), 2))))
    found = built(subject(1), subject(2, "Berg"), texts=[doc(p("x", both))])
    assert [entry.places[0].mark for entry in found.entries] == [1, 1]


def test_subheadings_stand_by_the_alphabet() -> None:
    subs = ["youth", "Early  ministry", "", "1901", "early ministry ", "émigré"]
    tags = [tag(f"{n:012}", 1, sub) for n, sub in enumerate(subs)]
    [entry] = built(
        subject(1), texts=[doc(p(*(text(f"w{n}", each) for n, each in enumerate(tags))))]
    ).entries
    # Two that differ in capitals and spaces only are one, as the first is written.
    assert [(sub.words, len(sub.places)) for sub in entry.subs] == [
        ("1901", 1),
        ("Early ministry", 2),
        ("émigré", 1),
        ("youth", 1),
    ]
    assert len(entry.places) == 1


def test_a_small_word_before_a_subheading_is_not_looked_at() -> None:
    ordered = [
        "A. Berg's letters to him",
        "and the barn",
        "in the choir",
        "death of",
        "despite the flood",
        "throughout the hall",
        "because of illness",
        "than Jane",
        "“The Lantern” and",
        "on",
        "Theater, in the",
        "with youth",
    ]
    tags = [tag(f"{n:012}", 1, sub) for n, sub in enumerate(reversed(ordered))]
    text_ = doc(p(*(text(f"w{n}", each) for n, each in enumerate(tags))))
    [entry] = built(subject(1), texts=[text_]).entries
    assert [sub.words for sub in entry.subs] == ordered
    # A name is sorted by all of its words.
    assert names(built(subject(1, "The Lantern"), subject(2, "Mill"))) == ["Mill", "The Lantern"]


def test_a_long_tag_in_one_paragraph_is_a_passage() -> None:
    def ends_of(*nodes: Any) -> list[tuple[int, int | None]]:
        [entry] = built(subject(1), texts=[doc(p("x ", *nodes))]).entries
        return [(place.mark, place.end) for place in entry.places]

    one = tag(ids("a"), 1)
    assert ends_of(text("word " * 25, one)) == [(1, None)]
    assert ends_of(text("word " * 25 + "more", one)) == [(1, 2)]
    # A word whose letters differ in style is one, and what stands between counts for nothing.
    halves = [text("word " * 24 + "wo", one), text("rd", {"type": "italic"}, one)]
    assert ends_of(*halves, marked(stop(), one)) == [(1, None)]
    assert ends_of(*halves, marked({"type": "hardBreak"}, one), text("two", one)) == [(1, 2)]
    # In a footnote it is that note, whatever its length.
    assert ends_of(footnote(words(text("word " * 30, one)))) == [(1, None)]


def test_a_long_tag_in_one_paragraph_has_a_mark_at_its_end() -> None:
    long = "Tom came " * 13
    assert marks_in(p("Then ", text(long, tag()), "z")) == [
        (f"Then {long}z", 5, False),
        (f"Then {long}z", 5 + len(long), True),
    ]
    assert after_words(p("Then ", text(long, tag()), "z")) == [
        (f"Then {long}z", 8, False),
        (f"Then {long}z", 5 + len(long), True),
    ]


def test_in_a_note_a_mark_for_word_stands_after_the_tagged_words() -> None:
    def spots(*parts: Any) -> list[NoteSpot]:
        given = doc(p("x", footnote(*parts)))
        [entry] = built(subject(12), texts=[given], for_word=True).entries
        [block] = to_blocks(with_marks(given, entry.places, after_words=True))
        assert block["t"] == "p"
        found = block["runs"][1]
        assert found["t"] == "note" and "mark" not in found
        return found["spots"]

    a, b = tag(ids("a"), 12), tag(ids("b"), 12)
    slanted = text("Avery ", {"type": "italic"}, a)
    assert spots(words(text("So "), text("Tom ", a), slanted, text("and "), text("T.", b))) == [
        {"mark": 1, "parts": ["So Tom Avery and T."], "at": 12},
        {"mark": 2, "parts": ["So Tom Avery and T."], "at": 19},
    ]
    source = {
        **{"type": "source", "source_id": 1, "prefix": "", "suffix": ""},
        "locator": {"type": "page", "value": ""},
    }
    assert spots(words(text("See")), source, words(text(" with ")), words(text("Tom", a))) == [
        {"mark": 1, "parts": ["See", " with ", "Tom"], "at": 3}
    ]
    # A long passage has it after its first word.
    long = "Tom came to the hall in the rain, and nobody there knew him. "
    assert spots(words(text("So "), text(long, a))) == [
        {"mark": 1, "parts": [f"So {long}"], "at": 6}
    ]


def test_a_mark_goes_with_words_of_another_style() -> None:
    """If it stayed behind the words before, these could end the page before."""
    slanted, bold = text("Tom", {"type": "italic"}, tag()), text("Tom", {"type": "bold"}, tag())
    assert marks_in(p("Then ", slanted, " came")) == [("Tom", 0, False)]
    assert marks_in(p("Then ", bold)) == [("Tom", 0, False)]
    assert marks_in(p("Then ", slanted), p(text("left", tag()), text("x", {"type": "bold"}))) == [
        ("Tom", 0, False),
        ("left", 4, True),
    ]
    # One that stands before a note goes nowhere.
    assert marks_in(p("x", marked(footnote("n"), tag()), slanted)) == [("x", 1, False)]


def test_passing_mentions_count_for_nothing() -> None:
    passing = doc(p(text("Tom", tag(ids("a"), 1, listed=False))))
    assert built(subject(1, "Avery", "Tom"), texts=[passing]) == Index([])
    assert built(subject(1), texts=[doc(p("Tom"))]) == Index([])
    assert built(texts=[]) == Index([])


def test_a_merged_record_counts_as_the_one_at_the_end() -> None:
    subjects = [
        subject(1, "Tommy", merged_into=2),
        subject(2, "Tom", "T.", merged_into=3),
        subject(3, "Avery, Thomas"),
    ]
    assert [(entry.name, len(entry.places)) for entry in built(*subjects).entries] == [
        ("Avery, Thomas", 3)
    ]


def test_a_removed_record_and_one_that_is_not_there_are_left_out() -> None:
    removed = subject(2, "Berg", "Bee", removed_at=NOW)
    subjects = [subject(1, merged_into=2), removed, subject(3, "Crane")]
    texts = [doc(p(*(text("w", tag(f"{n:012}", n)) for n in (1, 2, 3, 99))))]
    assert names(built(*subjects, texts=texts)) == ["Crane"]
    entries = [Entry(piece(1, text=texts[0]), 1)]
    assert [
        (one.tag.subject_id, one.subject and one.subject.id) for one in tagged(entries, subjects)
    ] == [
        (1, 2),
        (2, 2),
        (3, 3),
        (99, None),
    ]


# --- pointers


def test_another_name_points_to_the_entry() -> None:
    found = built(subject(1, "Avery, Thomas", "Tom"), subject(2, "Berg", "Bee"))
    assert [(entry.name, entry.points_to) for entry in found.entries] == [
        ("Avery, Thomas", []),
        ("Bee", ["Berg"]),
        ("Berg", []),
        ("Tom", ["Avery, Thomas"]),
    ]
    assert found.entries[1].places == [] and found.entries[1].letter == "B"


def test_only_a_pointer_that_is_switched_on_and_leads_somewhere_prints() -> None:
    quiet = subject(1, others=[{"name": "Tom", "points": False}])
    untagged = subject(2, "Berg", "Bee")
    texts = [doc(p(text("Tom", tag(ids("a"), 1))))]
    assert names(built(quiet, untagged, texts=texts)) == ["Avery, Thomas"]


def test_a_pointer_from_a_name_that_is_an_entry_stands_there() -> None:
    found = built(subject(1, "Avery, Thomas", "HALL", "avery, thomas"), subject(2, "Hall"))
    assert [(entry.name, entry.points_to, len(entry.places)) for entry in found.entries] == [
        ("Avery, Thomas", [], 1),
        ("Hall", ["Avery, Thomas"], 1),
    ]


def test_one_name_can_point_to_several() -> None:
    found = built(subject(1, "Berg, Tom", "Tom"), subject(2, "Avery, Thomas", "Tom"))
    assert found.entries[-1].name == "Tom"
    assert found.entries[-1].points_to == ["Avery, Thomas", "Berg, Tom"]


# --- the marks in a text


def test_marks_stand_in_the_text_without_dividing_it() -> None:
    given = doc(
        titled(1, A, "The ", text("Hall", tag(ids("a"), 1))),
        p(
            "“",
            text("Tom", tag(ids("b"), 1)),
            " came.",
            footnote(words(text("T", tag(ids("c"), 1)))),
        ),
        p(text("Tom ", tag(ids("d"), 1)), text("Avery", {"type": "italic"}, tag(ids("d"), 1)), "."),
        p(text("Later", tag(ids("d"), 1)), " on"),
    )
    before = copy.deepcopy(given)
    [entry] = built(subject(1), texts=[given]).entries
    made = to_blocks(with_marks(given, entry.places))
    assert given == before
    plain: dict[str, Any] = {"t": "text", "b": False, "i": False}
    assert made == [
        # That of a heading stands before it: no page ends between its words.
        {"t": "h", "level": 1, "runs": [plain | {"s": "The Hall", "marks": [(0, 1, False)]}]},
        {
            "t": "p",
            "runs": [
                plain | {"s": "“Tom came.", "marks": [(1, 2, False)]},
                {"t": "note", "runs": [plain | {"s": "T"}], "mark": 3},
            ],
        },
        {
            "t": "p",
            "runs": [
                plain | {"s": "Tom ", "marks": [(0, 4, False)]},
                {"t": "text", "s": "Avery", "b": False, "i": True},
                plain | {"s": "."},
            ],
        },
        {"t": "p", "runs": [plain | {"s": "Later on", "marks": [(5, 5, True)]}]},
    ]


def marks_in(*blocks: Any, after_words: bool = False) -> list[tuple[str, int, bool]]:
    """The words of the run at each mark, how far into it, and whether it is an end."""
    given = doc(*blocks)
    [entry] = built(subject(12), texts=[given]).entries
    made = to_blocks(with_marks(given, entry.places, after_words=after_words))
    assert to_blocks(given) == without_marks(copy.deepcopy(made))
    return [
        (run["s"], at, is_end)
        for runs in runs_in(made)
        for run in runs
        if run["t"] == "text"
        for at, _, is_end in run.get("marks", [])
    ]


def without_marks(blocks: Any) -> Any:
    for block in blocks:
        if "runs" in block:
            for run in block["runs"]:
                run.pop("marks", None)
            block["runs"] = [run for run in block["runs"] if run.get("s") != ""]
    return blocks


def test_a_tag_on_a_stop_or_on_nothing_that_prints_stands_beside_it() -> None:
    lone = marked(stop(), tag())
    assert marks_in(p("before ", lone, "after")) == [("before after", 7, False)]
    assert marks_in(p(lone, "words")) == [("words", 0, False)]
    # In a paragraph that does not print it goes to the next, or to the one before.
    assert marks_in(p("one"), p(lone), p(" "), p("two")) == [("two", 0, False)]
    assert marks_in(p("one"), p(lone), p()) == [("one", 3, True)]
    assert marks_in(p("x", marked(footnote("n"), tag()))) == [("x", 1, False)]
    assert marks_in(p(marked(footnote("n"), tag()))) == [("", 0, False)]
    long = [marked(stop(), tag()), text("a", tag()), marked(stop(ids("s")), tag())]
    assert marks_in(p(long[0]), p(long[1]), p(long[2]), p("z")) == [("a", 0, False), ("a", 1, True)]


def test_a_break_or_a_needed_source_that_is_tagged() -> None:
    made = marks_in(p("one", marked({"type": "hardBreak"}, tag()), text("two", tag())))
    assert made == [("one", 3, False)]


def after_words(*blocks: Any) -> list[tuple[str, int, bool]]:
    return marks_in(*blocks, after_words=True)


def test_a_mark_for_word_stands_after_the_words_it_is_about() -> None:
    assert after_words(p("“", text("Tom", tag()), " came")) == [("“Tom came", 4, True)]
    slanted = text("Avery", {"type": "italic"}, tag())
    assert after_words(p(text("Tom ", tag()), slanted, ".")) == [("Avery", 5, True)]
    assert after_words(titled(1, A, "The ", text("Hall", tag()), " burns")) == [
        ("The Hall burns", 14, True)
    ]
    assert after_words(p("before ", marked(stop(), tag()), "after")) == [("before after", 7, True)]
    assert after_words(p("x", marked(footnote("n"), tag()))) == [("", 0, True)]


def test_a_mark_for_word_on_a_long_passage_stands_after_its_first_word() -> None:
    long = "Tom came to the hall in the rain, and nobody there knew him. "
    assert after_words(p("Then ", text(long, tag()), "z")) == [(f"Then {long}z", 8, False)]
    assert after_words(p("Then ", text("Tom came", tag())), p(text("and left", tag()), ".")) == [
        ("Then Tom came", 8, False),
        ("and left.", 8, True),
    ]
    assert after_words(p(text("Tom", tag())), p(text("left", tag()))) == [
        ("Tom", 3, False),
        ("left", 4, True),
    ]


@pytest.mark.parametrize("look", [suggested("om", "im"), {"type": "bold"}])
def test_the_first_word_of_a_long_passage_can_be_divided(look: dict[str, Any]) -> None:
    rest = " came to the hall in the rain, and nobody there knew him at all."

    def before(*content: Any) -> str:
        """The words of the line up to the mark."""
        given = doc(p("Then ", *content, "z"))
        [entry] = built(subject(12), texts=[given]).entries
        [line] = with_marks(given, entry.places, after_words=True)["content"]
        assert all(one.get("text") != "" for one in line["content"])
        kinds = [(one["type"], one.get("end")) for one in line["content"]]
        found = line["content"][: kinds.index(("indexMark", False))]
        return "".join(one.get("text", "") for one in found)

    divided = text("om", look, tag())
    assert before(text("T", tag()), divided, text(rest, tag())) == "Then Tom"
    assert before(text("T", tag()), divided, text(f"my{rest}", tag())) == "Then Tommy"
    assert before(text(" ", tag()), divided, text(rest, tag())) == "Then  om"
    # A stop divides no word, but the end of a line does.
    stopped = marked(stop(), tag())
    assert before(stopped, text("T", tag()), stop(), divided, text(rest, tag())) == "Then Tom"
    broken = marked(node("hardBreak"), tag())
    assert before(text("T", tag()), broken, divided, text(rest, tag())) == "Then T"


def test_two_long_passages_can_begin_in_one_word() -> None:
    a, b = tag(ids("a")), tag(ids("b"), 13)
    rest = "my came to the hall in the rain, and nobody there knew him at all."
    given = doc(p(text("T", a), text("om", {"type": "bold"}, a, b), text(rest, a, b)))
    entries = built(subject(12), subject(13, "Roe"), texts=[given]).entries
    places = [place for entry in entries for place in entry.places]
    [line] = with_marks(given, places, after_words=True)["content"]
    kinds = [one.get("text", one["type"]) for one in line["content"]]
    assert kinds == ["T", "om", "my", "indexMark", "indexMark", rest[2:]]


def test_nothing_private_goes_with_the_marks() -> None:
    given = doc(
        h(1, A, "Section", note="SECRET"),
        p(
            text("Tom", private("reEdit", note="SECRET"), tag(ids("a"), 1)),
            stop("s" * 12, "SECRET"),
        ),
    )
    [entry] = built(subject(1), texts=[given]).entries
    assert "SECRET" not in repr(to_blocks(with_marks(given, entry.places)))


def test_2000_tags_take_a_moment() -> None:
    tags = [tag(f"{n:012}", n % 300 + 1, f"sub {n % 7}") for n in range(2000)]
    texts = [
        doc(*(p("word " * 9, text("Tom", one), " and more.") for one in tags[at : at + 200]))
        for at in range(0, 2000, 200)
    ]
    subjects = [subject(n, f"Name {n}", f"Other {n}") for n in range(1, 301)]
    began = time.monotonic()
    found = built(*subjects, texts=texts)
    for number, text_ in enumerate(texts):
        with_marks(text_, [place for place in places_of(found) if place.piece == number])
    assert time.monotonic() - began < 3
    assert len(places_of(found)) == 2000


def places_of(index: Index) -> list[Place]:
    return index.places()
