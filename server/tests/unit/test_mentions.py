"""Finding the names of people, places, and things in a text, and tagging them."""

import copy
import random
import re
import time
from typing import Any

import pytest

from clcbook.writing.document import EXCERPT_LENGTH, Doc, check, tags, without_private
from clcbook.writing.find import lines
from clcbook.writing.mentions import (
    Mention,
    Names,
    Tagging,
    coming_back,
    look,
    put_tags,
    put_tags_over,
    to_offer,
    without_tags,
)
from tests.unit.test_document import (
    A,
    T,
    U,
    doc,
    footnote,
    h,
    needs,
    node,
    p,
    photo,
    random_text,
    source,
    stop,
    tag,
    text,
    titled,
    words,
)

BOLD = {"type": "bold"}
BREAK = node("hardBreak")


def found(names: dict[int, list[str]], *blocks: Any, ends: dict[int, int] | None = None) -> Any:
    """Each place with its words and whom they can be."""
    made = check(doc(*blocks))
    return [(one.words, *one.subject_ids) for one in look(Names(names, ends or {}), "", made)]


def test_nobody_is_found_in_the_caption_of_a_photo() -> None:
    blocks = [photo(caption=[text("Ann in the hall")]), p("Ann came.")]
    assert found({1: ["Ann"]}, *blocks) == [("Ann", 1)]


@pytest.mark.parametrize(
    ("name", "line", "places"),
    [
        ("Ann", "Ann, ann, Anniversary, Joann, ANN and Ann\u2019s.", ["Ann", "ANN", "Ann"]),
        ("Smith", "Smith's and Smith\u2019s, the Smiths, Smithson", ["Smith", "Smith"]),
        ("C.J.", "It was C.J. He and C.J.\u2019s aunt met C.J.", ["C.J.", "C.J.", "C.J."]),
        ("C.J.", "C.J.Smith, ABC.J.", ["C.J."]),
        ("Avery, Thomas", "Thomas Avery (Avery, Thomas)", ["Thomas Avery", "Avery, Thomas"]),
        ("Avery, Thomas, Jr.", "Thomas Avery Jr. came.", ["Thomas Avery Jr."]),
        ("Thomas Avery", "Avery, Thomas", []),
        ("Šimek, Zoë", "Zoe Simek; ZOË ŠIMEK", ["Zoe Simek", "ZOË ŠIMEK"]),
        ("Zoe", "Zoe\u0301Ann, Zoe\u0301 and Zoë", ["Zoe\u0301", "Zoë"]),
        ("O'Neal", "O\u2019Neal and O'Neal", ["O\u2019Neal", "O'Neal"]),
        ('Bill "Red" Lee', "Bill \u201cRed\u201d Lee", ["Bill \u201cRed\u201d Lee"]),
        ('"Red" Lee', "Bill \u201cRed\u201d Lee", ["\u201cRed\u201d Lee"]),
        ("the old mill", "The old mill, the Old  Mill", ["The old mill", "the Old  Mill"]),
        ("The Hall", "The Hall, the Hall", ["The Hall"]),
        ("Thomas Avery", "Thomas\u00a0Avery", ["Thomas\u00a0Avery"]),
        ("Avery", "\U0001f3b9Avery\U0001f3b9", ["Avery"]),
        ("Avery", "Avery-Doe", ["Avery"]),
        ("\u2605", "\u2605 \u2605", []),
        ("C. J. Avery", "C.J. Avery and C. J.  Avery", ["C.J. Avery", "C. J.  Avery"]),
        ("C.J. Avery", "C.J. Avery, C. J. Avery\u2019s", ["C.J. Avery", "C. J. Avery"]),
        ("Avery, J.R.R.", "J. R. R. Avery, J.R. R. Avery", ["J. R. R. Avery", "J.R. R. Avery"]),
        ("C.J.", "\U0001f3b9 C. J. and Mac. J. came", ["C. J."]),
        ("J. Avery", "Vitamin C. J. Avery sold it", ["J. Avery"]),
        ("C.J. Avery", "C J Avery, C.J.Avery", []),
    ],
)
def test_what_is_a_name_and_what_only_looks_like_one(
    name: str, line: str, places: list[str]
) -> None:
    assert [words_ for words_, _ in found({1: [name]}, p(line))] == places


def test_a_name_in_bold_across_a_break_and_with_a_note_in_it() -> None:
    names = {1: ["Avery, Thomas"]}
    assert found(names, p("a Tho", text("mas Av", BOLD), "ery b")) == [("Thomas Avery", 1)]
    assert found(names, p("Thomas", BREAK, "Avery")) == [("Thomas Avery", 1)]
    assert found(names, p("Thomas ", BREAK, "Avery")) == [("Thomas  Avery", 1)]
    assert found(names, p("Thomas", footnote("x"), stop(), " Avery")) == [("Thomas Avery", 1)]
    assert found(names, p("Thomas"), p("Avery")) == []


def test_the_longest_name_of_a_record_counts() -> None:
    names = {1: ["Avery, Thomas", "Avery", "Thomas", "Thomas Avery the Elder"]}
    line = p("Thomas Avery and Avery, then Thomas Avery the Elder.")
    assert found(names, line) == [
        ("Thomas Avery", 1),
        ("Avery", 1),
        ("Thomas Avery the Elder", 1),
    ]


def test_a_name_of_several_is_one_place_with_a_choice() -> None:
    names = {1: ["Avery, Thomas", "Avery"], 2: ["Avery, Ruth", "Avery"], 3: ["avery"]}
    made = found(names, p("Ruth Avery saw Avery."))
    assert made == [("Ruth Avery", 2), ("Avery", 1, 3), ("Avery", 1, 2, 3)]


def test_where_it_looks() -> None:
    made = check(
        doc(
            titled(1, A, "Avery one"),
            node("bulletList", node("listItem", p("Avery two", needs(note="Avery hidden")))),
            p(
                "x",
                footnote(
                    "Avery three", source(prefix="Avery four", suffix="Avery five"), "or Avery six"
                ),
            ),
        )
    )
    mentions = look(Names({1: ["Avery"]}, {}), "Avery zero", made)
    assert [one.after for one in mentions] == [" one", " two", " three", " six"]
    every = list(lines({"title": "Avery zero"}, made))
    assert [every[one.line].words[one.start : one.end] for one in mentions] == ["Avery"] * 4
    assert look(Names({1: ["Avery"]}, {}), "Avery", None) == []


@pytest.mark.parametrize(
    ("line", "places"),
    [
        ([text("Thomas Avery", tag(subject_id=1))], []),
        ([text("Avery", tag(subject_id=1))], []),
        ([text("Thomas Avery", tag(subject_id=9))], []),  # inside the name of another one
        ([text("Avery Mill", tag(subject_id=9))], []),
        (["Thomas ", text("Avery", tag(subject_id=9))], [("Thomas Avery", 1)]),
        ([text("Avery " + "x" * 60, tag(subject_id=9))], [("Avery", 1)]),  # a passage
        ([text("Avery " + "x" * 60, tag(subject_id=1))], []),
        ([text("Avery", tag(subject_id=5)), text(" Avery")], [("Avery", 1)]),  # 5 is 1 now
        ([text("A", tag(subject_id=9)), "very ", text("Mill", tag(subject_id=9))], []),
        ([text("Avery", *(tag(f"{n:012d}", n + 20) for n in range(20)))], []),  # no room
    ],
)
def test_what_has_a_tag_already(line: list[Any], places: list[Any]) -> None:
    names = {1: ["Avery, Thomas", "Avery"]}
    assert found(names, p(*line), ends={5: 1}) == places
    assert found(names, p("x", footnote(words(*line))), ends={5: 1}) == places


def test_a_tag_on_two_paragraphs_is_no_name() -> None:
    passage = tag(subject_id=9)
    assert found({1: ["Avery"]}, p(text("Avery", passage)), p(text("x", passage))) == [("Avery", 1)]


def test_the_sentence_around_it() -> None:
    def around(line: str) -> list[tuple[str, str]]:
        made = look(Names({1: ["Avery"]}, {}), "", check(doc(p(line))))
        return [(one.before, one.after) for one in made]

    assert around("It rained. Then Dr. Avery came. He left.") == [("Then Dr. ", " came.")]
    assert around("It rained. Avery came") == [("", " came")]
    assert around("Was it Avery? No.") == [("Was it ", "?")]
    ((before, after),) = around("word " * 90 + "Avery" + " word" * 90)
    assert before.startswith("\u2026word ") and after.endswith(" word\u2026")
    assert 150 < len(before) < 210 and 150 < len(after) < 210


def keys(*blocks: Any) -> list[str]:
    return [one.key for one in look(Names({1: ["Avery"]}, {}), "", check(doc(*blocks)))]


def test_a_no_is_known_by_the_words_around_it() -> None:
    (one,) = keys(p("Then Avery came."))
    assert len(one) == 64
    assert keys(p("x"), h(1, A), p("Then ", text("AVERY", BOLD), " came.")) == [one]
    assert keys(p("then Avery\u00a0came.")) == [one]
    assert one not in keys(p("Then Avery came"), p("Later Avery came."), p("Then came Avery."))
    far = "x" * 60
    (near,) = keys(p(far + " Avery " + far))
    assert keys(p("other " + far[1:] + "x Avery " + far + " words")) == [near]


def test_a_name_in_a_longer_one_waits_until_that_is_answered() -> None:
    made = check(doc(p("Ruth Avery saw Hill Street Hall.")))
    names = Names(
        {1: ["Avery"], 2: ["Ruth Avery"], 3: ["Hill Street"], 4: ["Hill Street Hall"]}, {}
    )
    mentions = look(names, "", made)

    def offered(*refused: tuple[int, str]) -> list[Any]:
        return [(one.words, *one.subject_ids) for one in to_offer(mentions, set(refused))[0]]

    assert offered() == [("Ruth Avery", 2), ("Hill Street Hall", 4)]
    key = {one.words: one.key for one in mentions}
    assert offered((2, key["Ruth Avery"])) == [("Avery", 1), ("Hill Street Hall", 4)]
    assert offered((2, key["Avery"])) == offered()


def test_a_no_for_one_leaves_the_other() -> None:
    mentions = look(Names({1: ["Avery"], 2: ["Avery"]}, {}), "", check(doc(p("Avery came"))))
    ((left,), _) = to_offer(mentions, {(1, mentions[0].key)})
    assert left.subject_ids == (2,)
    assert to_offer(mentions, {(n, mentions[0].key) for n in (1, 2)}) == ([], [])


# --- tagging


def chosen(mentions: list[Mention]) -> list[Tagging]:
    return [Tagging(one.line, one.start, one.end, one.subject_ids[0]) for one in mentions]


def tagged(names: dict[int, list[str]], *blocks: Any) -> Doc:
    made = check(doc(*blocks))
    kept = copy.deepcopy(made)
    result = put_tags(made, chosen(look(Names(names, {}), "", made)))
    assert made == kept
    assert check(result) == result
    return result


def said(made: Doc) -> list[tuple[int, str]]:
    assert all(one.listed and one.sub == "" for one in tags(made))
    return [(one.subject_id, one.excerpt) for one in tags(made)]


def test_only_the_name_gets_the_tag() -> None:
    made = tagged(
        {1: ["Avery"]}, p("Then Avery\u2019s barn burned, and ", text("Avery", BOLD), " left")
    )
    assert said(made) == [(1, "Avery"), (1, "Avery")]
    line = made["content"][0]["content"]
    assert [part["text"] for part in line] == [
        "Then ",
        "Avery",
        "\u2019s barn burned, and ",
        "Avery",
        " left",
    ]
    assert line[3]["marks"][0] == BOLD
    assert len({one.id for one in tags(made)}) == 2


def test_a_tag_goes_on_over_what_stands_in_the_name() -> None:
    note = footnote("Avery too")
    made = tagged(
        {1: ["Thomas Avery"], 2: ["Avery too"]},
        p("a", BREAK, "Tho", text("mas", BOLD), note, BREAK, "Avery", stop(), " b"),
    )
    assert said(made) == [(1, "Thomas Avery"), (2, "Avery too")]
    line = made["content"][0]["content"]
    assert [bool(tags(doc(p(part)))) for part in line if part["type"] != "footnote"] == [
        *(False, False, True, True, True, True, False, False)
    ]
    assert line[4]["marks"] == line[2]["marks"]


def test_tags_that_overlap_and_other_marks_stay() -> None:
    made = check(doc(p("x ", text("Thomas Avery of the Mill", tag(U, 9)), "."), p("no")))
    result = check(put_tags(made, [Tagging(1, 2, 14, 1), Tagging(1, 9, 26, 2)]))
    assert {(one.subject_id, one.excerpt) for one in tags(result)} == {
        (9, "Thomas Avery of the Mill"),
        (1, "Thomas Avery"),
        (2, "Avery of the Mill"),
    }
    assert result["content"][1] == p("no")


def test_a_place_that_can_have_no_tag_is_refused() -> None:
    made = check(doc(p("Avery", footnote(source(prefix="Avery"))), p()))
    for place in [(0, 0, 1), (1, 0, 6), (1, 2, 2), (1, 3, 2), (2, 0, 5), (4, 0, 1), (9, 0, 1)]:
        with pytest.raises(IndexError):
            put_tags(made, [Tagging(*place, 1)])
    with pytest.raises(IndexError):
        put_tags(made, [Tagging(1, -5, 5, 1)])


def test_taking_the_tags_off_gives_the_text_back() -> None:
    made = check(
        doc(p("Then ", text("Thomas Avery", tag(T, 9)), "\u2019s"), p("x", footnote("Avery y")))
    )
    result = tagged({1: ["Avery"], 2: ["\u2019s"]}, *made["content"])
    fresh = {one.id for one in tags(result)} - {T}
    assert fresh
    assert without_tags(result, fresh) == made


def test_random_texts_keep_every_word() -> None:
    rng = random.Random(20261230)
    tagged_ = 0
    for _ in range(400):
        made = random_text(rng, "x", rng.randrange(1, 12))
        mentions = look(Names({50: ["one two"], 51: ["two"], 52: ["7-8 one"]}, {}), "", made)
        every = list(lines({"title": ""}, made))
        places = chosen(mentions)
        for number, line in enumerate(every):
            length = len(line.words)
            can = number > 0 and (line.block is not None or line.runs[0].key == "text")
            if can and length > 1 and rng.random() < 0.3:
                start = rng.randrange(length)
                places.append(Tagging(number, start, rng.randint(start + 1, length), 60))
        result = put_tags(made, places)
        assert check(result) == result
        assert without_private(result) == without_private(made)
        fresh = {one.id for one in tags(result)} - {one.id for one in tags(made)}
        assert len(fresh) == len(places)
        assert without_private(without_tags(result, fresh)) == without_private(made)
        assert tags(without_tags(result, fresh)) == tags(made)
        tagged_ += len(places)
    assert tagged_ > 300


LIVE = {1: 1, 2: 2}
DEAD, OTHER = tag(T, 9, "youth", False), tag(U, 8)


def over(line: list[Any], start: int, end: int, *subject_ids: int) -> tuple[Doc, Doc]:
    """With these tags put on, and with them taken off again."""
    made = check(doc(p(*line)))
    places = [Tagging(1, start, end, one) for one in subject_ids or (1,)]
    result, instead = put_tags_over(made, places, LIVE)
    assert check(result) == result
    assert without_private(result) == without_private(made)
    fresh = [one.id for one in tags(result) if one.id not in {one.id for one in tags(made)}]
    assert len(fresh) == len(places)
    return result, without_tags(result, fresh, coming_back(instead, fresh, set()))


@pytest.mark.parametrize(
    ("line", "makes_way"),
    [
        (["At ", text("Avery", DEAD), " came"], True),
        (["At ", text("Avery", DEAD, BOLD), " came"], True),
        (["At ", text("Avery", BOLD, DEAD), " came"], True),
        (["At ", text("Av", DEAD), text("ery", DEAD, BOLD), " came"], True),
        (["At ", text("Avery", DEAD, OTHER), " came"], True),
        (["At ", text("Av", DEAD), footnote("n") | {"marks": [DEAD]}, text("ery", DEAD)], True),
        # With a gap in it, or with more than the words, it would not come back as it was.
        (["At ", text("Av", DEAD), "e", text("ry", DEAD), " came"], False),
        (["At ", text("Av", DEAD), footnote("n"), text("ery", DEAD), " came"], False),
        (["At ", text("Avery", DEAD), footnote("n") | {"marks": [DEAD]}, " came"], False),
        (["At ", stop("s" * 12) | {"marks": [DEAD]}, text("Avery", DEAD), " came"], False),
        (["At ", text("Avery came", DEAD)], False),
        # This one is in use.
        (["At ", text("Avery", tag(T, 2)), " came"], False),
    ],
)
def test_a_dead_tag_makes_way_only_if_it_can_come_back_as_it_was(
    line: list[Any], makes_way: bool
) -> None:
    before = check(doc(p(*line)))
    for subject_ids in ((1,), (1, 2)):
        result, back = over(line, 3, 8, *subject_ids)
        assert (T in {one.id for one in tags(result)}) != makes_way
        assert back == before


def test_a_dead_tag_comes_back_once_with_the_last_that_took_its_place() -> None:
    made = check(doc(p(text("Avery", DEAD), " came")))
    result, instead = put_tags_over(made, [Tagging(1, 0, 5, 1), Tagging(1, 0, 5, 2)], LIVE)
    first, second = (one.id for one in tags(result))
    assert instead.keys() == {first, second}
    # Somebody has taken the first off by hand since.
    left = without_tags(result, {first})
    assert without_tags(left, {second}, coming_back(instead, [second], set())) == made
    # Somebody has changed it, so it stays, and is for somebody.
    assert coming_back(instead, [first, second], {first}) == {}


def test_a_long_book_with_many_records_is_quick() -> None:
    rng = random.Random(1)
    syllables = ["ba", "do", "ker", "lin", "mar", "ney", "ro", "sel", "ton", "vi"]
    firsts = ["".join(rng.choices(syllables, k=2)).title() for _ in range(40)]
    names: dict[int, list[str]] = {}
    for n in range(500):
        first, last = rng.choice(firsts), "".join(rng.choices(syllables, k=3)).title()
        names[n + 1] = [f"{last}, {first}", f"Brother {last}", first, f"The {last} House"]
    filler = re.split(
        " ", "It is said that the old mill was built in the year of the flood and of the fire"
    )
    chapters = []
    for _ in range(30):
        blocks = []
        for _ in range(100):
            line = rng.choices(filler, k=47)
            line[rng.randrange(47)] = rng.choice(names[rng.randint(1, 500)])
            blocks.append(p(" ".join(line), text(" Zoë", BOLD)))
        chapters.append(check(doc(*blocks)))
    taken = []
    for _ in range(3):
        start = time.perf_counter()
        known = Names(names, {})
        mentions = [
            one for made in chapters for one in to_offer(look(known, "x", made), {(1, "x")})[0]
        ]
        taken.append(time.perf_counter() - start)
    assert len(mentions) > 2_000
    assert min(taken) < 1


def test_many_records_with_one_name_are_quick() -> None:
    """Two names that five hundred have, and one of each, in long paragraphs."""
    names = {n: [f"Avery, N{n}", "Avery", "Brother Avery"] for n in range(500)}
    line = "Then Brother Avery came, and Avery left. " * 250
    made = check(doc(*(p(line) for _ in range(8)), p("N7 Avery")))
    start = time.perf_counter()
    mentions = look(Names(names, {}), "", made)
    assert time.perf_counter() - start < 2
    assert [one.words for one in mentions[:2]] == ["Brother Avery", "Avery"]
    assert len(mentions) == 4002
    assert mentions[0].subject_ids == tuple(range(500))
    assert [(one.words, len(one.subject_ids)) for one in mentions[-2:]] == [
        ("N7 Avery", 1),
        ("Avery", 499),
    ]


def test_a_long_paragraph_with_many_names_is_quick() -> None:
    made = check(doc(p("Then Avery came to the mill " * 5_000)))
    start = time.perf_counter()
    mentions = look(Names({1: ["Avery"]}, {}), "", made)
    assert len(mentions) == 5_000 and len({one.key for one in mentions[:9]}) > 1
    assert all(len(one.before) < 3 * EXCERPT_LENGTH for one in mentions)
    put_tags(made, chosen(mentions[:500]))
    assert time.perf_counter() - start < 1
