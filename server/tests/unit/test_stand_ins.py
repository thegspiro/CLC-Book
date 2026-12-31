"""Published names in place of the real names of people. Nobody in here is real."""

import copy
import time
from typing import Any

import pytest

from clcbook.exports.book import Entry
from clcbook.exports.photos import Placed, Record
from clcbook.exports.stand_ins import Changed, _People, beside, change
from clcbook.models import Source, Subject
from clcbook.subjects.links import Link
from clcbook.subjects.names import parts
from clcbook.subjects.published import forms, names_said
from clcbook.writing.document import Doc, check, plain_text, tags, textblocks, typed_in
from clcbook.writing.find import lines
from clcbook.writing.mentions import Mention, Names, look
from tests.unit.test_book import piece
from tests.unit.test_document import (
    A,
    doc,
    footnote,
    node,
    p,
    private,
    source,
    suggested,
    tag,
    text,
    titled,
    words,
)
from tests.unit.test_index import NOW, ids, subject

THOMAS, RUTH, JONES = 1, 2, 3
BOLD = {"type": "bold"}


def other(name: str, published: str = "", points: bool = False) -> dict[str, Any]:
    return {"name": name, "points": points} | ({"published": published} if published else {})


def someone(subject_id: int, name: str, published: str = "", **more: Any) -> Subject:
    return subject(subject_id, name, published=published, **more)


HALE = someone(THOMAS, "Avery, Thomas", "Hale, Bertram")


def on(said: str, letter: str = "a", who: int = THOMAS, *looks: Any, **more: Any) -> dict[str, Any]:
    return text(said, *looks, tag(ids(letter), who, **more))


def changed(*blocks: Any, people: Any = (HALE,), refused: Any = (), title: str = "") -> Changed:
    made = check(doc(*blocks))
    before = copy.deepcopy(made)
    entry = Entry(piece(1, title=title, text=made), 1)
    result = change([entry], people, refused)
    assert entry.piece.text == before  # what was given stays as it is
    check(result.entries[0].piece.text)
    return result


def said(result: Changed) -> str:
    found = result.entries[0].piece.text
    assert found is not None
    every = [line for block in found["content"] for line in textblocks(block)]
    return "\n".join(plain_text(line.get("content", []), " ") for line in every)


def left(result: Changed) -> list[tuple[str, int, str]]:
    return [(one.kind, one.subject_id, one.words) for one in result.left]


@pytest.mark.parametrize(
    ("name", "found"),
    [
        ("Avery, Thomas", ("Thomas", "Avery", "")),
        ("Thomas Avery", ("Thomas", "Avery", "")),
        ("van Dyke, Ann Lee", ("Ann Lee", "van Dyke", "")),
        ("Avery, Thomas, Jr.", ("Thomas", "Avery", "Jr.")),
        ("Avery, Thomas Jr.", ("Thomas", "Avery", "Jr.")),
        ("Thomas", ("Thomas", "", "")),
        ("Catherine of Springfield", ("Catherine of Springfield", "", "")),
        ("Avery, Jr.", ("Avery, Jr.", "", "")),
    ],
)
def test_the_parts_of_a_name(name: str, found: tuple[str, str, str]) -> None:
    assert parts(name) == found


@pytest.mark.parametrize(
    ("line", "printed"),
    [
        ("Thomas Avery", "Bertram Hale"),
        ("Avery, Thomas", "Hale, Bertram"),
        ("Thomas", "Bertram"),
        ("Avery", "Hale"),
        ("Avery\u2019s", "Hale\u2019s"),
        ("the Averys", "the Hales"),
        ("T. Avery", "B. Hale"),
        ("THOMAS AVERY", "BERTRAM HALE"),
        ("Mr. Avery", "Mr. Hale"),
        ("Brother Thomas", "Brother Bertram"),
        ("Thomas\u00a0Avery", "Bertram Hale"),
        ("his mother", "his mother"),
        ("he", "he"),
    ],
)
def test_each_way_to_say_a_name(line: str, printed: str) -> None:
    result = changed(p("So ", on(line), " came."))
    assert said(result) == f"So {printed} came."
    assert result.left == []
    assert result.is_changed


@pytest.mark.parametrize(
    ("name", "published", "line", "printed"),
    [
        ("Avery, John Paul", "Hale, Bertram Lee", "John P. Avery", "Bertram Hale"),
        ("Avery, John Paul", "Hale, Bertram Lee", "J. P. Avery", "B.L. Hale"),
        ("Avery, John Paul", "Hale, Bertram Lee", "J.P.", "B.L."),
        ("Avery, John Paul", "Hale, Bertram Lee", "John Paul", "Bertram Lee"),
        ("Avery, John Paul", "Hale, Bertram Lee", "John", "Bertram"),
        ("Avery, John Paul", "Hale, Bertram Lee", "John Avery", "Bertram Hale"),
        ("Avery, Thomas, Jr.", "Hale, Bertram", "Thomas Avery Jr.", "Bertram Hale"),
        ("Avery, Thomas", "Bertram", "Thomas Avery", "Bertram"),
        ("Avery, Thomas", "Bertram", "Avery", "Bertram"),
        ("Thomas", "Bertram", "Thomas", "Bertram"),
        ("Jones, Ann", "Marsh, Eve", "the Joneses", "the Marshes"),
        ("Dyke, Ann", "van Loon, Eve", "Dyke", "van Loon"),
        ("van Dyke, Ann", "de Groot, Eve", "Van Dyke", "De Groot"),
        ("Šimek, Zoë", "Hale, Eve", "Zoe Simek", "Eve Hale"),
    ],
)
def test_names_of_other_kinds(name: str, published: str, line: str, printed: str) -> None:
    result = changed(p(on(line)), people=[someone(THOMAS, name, published)])
    assert said(result) == printed
    assert result.left == []


def test_what_stands_in_for_an_other_name_goes_first() -> None:
    names = [other("Tom", "Bert"), other("Thomas", "Bertie"), other("Tommy"), other("T. Avery")]
    people = [someone(THOMAS, "Avery, Thomas", "Hale, Bertram", others=names)]
    line = p(on("Tom"), ", ", on("Thomas", "b"), ", ", on("Tommy", "c"), ", ", on("T. Avery", "d"))
    result = changed(line, people=people)
    assert said(result) == "Bert, Bertie, Tommy, B. Hale"
    assert left(result) == [("stand_in_missing", THOMAS, "Tom, Thomas, Tommy, T. Avery")]


def test_an_other_name_without_a_stand_in_still_loses_what_is_known() -> None:
    people = [someone(THOMAS, "Avery, Thomas", "Hale, Bertram", others=[other("Tommy Avery")])]
    result = changed(p(on("Tommy Avery")), people=people)
    assert said(result) == "Tommy Hale"
    assert left(result) == [("stand_in_missing", THOMAS, "Tommy Avery")]


# --- how the tag stands


@pytest.mark.parametrize(
    "line",
    [
        [on("Thomas"), " Avery"],
        ["Thomas ", on("Avery")],
        [on("Thomas"), " ", on("Avery", "b")],
        [on("Tho", "a", THOMAS, BOLD), on("mas Avery")],
        [text("Tho", BOLD), on("mas Avery")],
        ["Tho", on("mas Avery")],
    ],
)
def test_a_name_that_is_tagged_in_part_changes_once(line: list[Any]) -> None:
    result = changed(p("So ", *line, " came."))
    assert said(result) == "So Bertram Hale came."
    before = {one.id for one in tags(check(doc(p(*line))))}
    made = result.entries[0].piece.text
    assert made is not None and {one.id for one in tags(made)} == before
    assert result.left == []


def test_a_name_across_a_break_and_with_a_note_in_it() -> None:
    breaks = p(on("Thomas"), node("hardBreak"), on("Avery"))
    assert said(changed(breaks)).split() == ["Bertram", "Hale"]
    result = changed(p(on("Thomas"), footnote(words(text("x"))), on(" Avery")))
    assert said(result).startswith("Bertram Hale")


def test_another_with_the_same_name_stays() -> None:
    people = [HALE, someone(JONES, "Jones, Thomas")]
    result = changed(p(on("Thomas"), " met ", on("Thomas", "b", JONES), "."), people=people)
    assert said(result) == "Bertram met Thomas."
    assert result.left == []
    # And one who is not tagged is told, unless it is the whole name of the other one.
    result = changed(p("Thomas met Thomas Jones."), people=people)
    assert said(result) == "Thomas met Thomas Jones."
    assert left(result) == [("name_untagged", THOMAS, "Thomas met Thomas Jones.")]


def test_in_a_passage_about_them() -> None:
    people = [HALE, someone(JONES, "Jones, Thomas"), someone(RUTH, "Avery, Ruth")]
    passage = tag(ids("a"), THOMAS)
    result = changed(
        p(text("Thomas came. Then ", passage), text("Thomas", passage, tag(ids("b"), JONES))),
        p(text("Thomas Jones and Ruth Avery saw Avery.", passage)),
        people=people,
    )
    assert said(result) == "Bertram came. Then Thomas\nThomas Jones and Ruth Avery saw Hale."
    assert result.left == []


def test_two_with_the_same_last_name() -> None:
    people = [HALE, someone(RUTH, "Avery, Ruth", "Marsh, Eve")]
    line = p(on("Thomas Avery"), " and ", on("Ruth Avery", "b", RUTH), ": ", on("Avery", "c", RUTH))
    assert said(changed(line, people=people)) == "Bertram Hale and Eve Marsh: Marsh"
    # Nobody knows which of the two it is.
    result = changed(p("Avery came."), people=people)
    assert left(result) == [("name_untagged", who, "Avery came.") for who in (THOMAS, RUTH)]


def test_tags_of_one_that_was_merged() -> None:
    old = someone(9, "T. Avery", merged_into=THOMAS, published="Nobody")
    result = changed(p(on("Thomas", "a", 9)), people=[HALE, old])
    assert said(result) == "Bertram"


def test_what_is_removed_still_hides_the_name() -> None:
    gone = someone(THOMAS, "Avery, Thomas", "Hale, Bertram", removed_at=NOW)
    assert said(changed(p(on("Thomas")), people=[gone])) == "Bertram"


def test_nobody_with_a_published_name() -> None:
    result = changed(p(on("Thomas")), people=[someone(THOMAS, "Avery, Thomas")])
    assert (said(result), result.left, result.is_changed) == ("Thomas", [], False)


# --- where names stand


def test_headings_quotations_lists_and_footnotes() -> None:
    result = changed(
        titled(1, A, "About ", on("Thomas")),
        node("blockquote", p("\u201cI told ", on("Thomas", "b"), " to wait.\u201d")),
        node("bulletList", node("listItem", p(on("Avery", "c")))),
        p("x", footnote(words(text("So "), on("Thomas Avery", "d"), text(" said.")))),
    )
    assert said(result).split("\n")[:3] == [
        "About Bertram",
        "\u201cI told Bertram to wait.\u201d",
        "Hale",
    ]
    made = result.entries[0].piece.text
    assert made is not None
    assert typed_in(made["content"][3]["content"][1]) == "So Bertram Hale said."
    assert result.left == []


def test_private_marks_and_suggestions_are_in_nobodys_way() -> None:
    first = text("Tho", private("comeBack"), tag(ids("a"), THOMAS))
    second = text("Avery", tag(ids("a"), THOMAS), suggested("Avery", "Averys"))
    assert said(changed(p(first, on("mas "), second, " came."))) == "Bertram Hale came."


def test_what_no_tag_can_reach() -> None:
    cited = footnote(source(7, prefix="As Avery says, ", suffix=", so Thomas"))
    result = changed(
        p("x", cited),
        p(on("the pastor", "a", 8, sub="friend of Thomas")),
        title="The Averys",
    )
    assert left(result) == [
        ("name_out_of_reach", THOMAS, "The Averys"),
        ("name_out_of_reach", THOMAS, "As Avery says, "),
        ("name_out_of_reach", THOMAS, ", so Thomas"),
        ("name_out_of_reach", THOMAS, "friend of Thomas"),
    ]


def test_what_was_said_no_to_is_not_told_again() -> None:
    made = check(
        doc(
            p(
                "Grace came. ",
                text(
                    "By Grace alone the work went on, and nobody else had a hand in it.",
                    tag(ids("a"), THOMAS),
                ),
            )
        )
    )
    person = someone(THOMAS, "Lee, Grace", "Hale, Eve")
    assert left(changed(*made["content"], people=[person])) == [
        (
            "name_untagged",
            THOMAS,
            "Grace came. By Grace alone the work went on, and nobody else had a hand in it.",
        )
    ]
    line = list(lines({"title": ""}, made))[1]
    spots = [one for one in _People([person]).spots(line.words) if one.subject_id == THOMAS]
    refused = {(THOMAS, Mention(1, one.start, one.end, (THOMAS,), line).key) for one in spots}
    result = changed(*made["content"], people=[person], refused=refused)
    assert (said(result), result.left) == (
        "Grace came. By Grace alone the work went on, and nobody else had a hand in it.",
        [],
    )


def test_find_mentions_offers_what_is_told() -> None:
    made = check(doc(p("Thomas and the Averys. T. A. came with Avery.")))
    found = look(Names({THOMAS: names_said(HALE)}, {}), "", made)
    told = changed(*made["content"]).left
    assert [one.words for one in found] == ["Thomas", "Averys", "Avery"]
    assert len(told) == len(found)
    plain = names_said(someone(THOMAS, "Avery, Thomas", others=[other("Tom")]))
    assert plain == ["Avery, Thomas", "Tom"]


def test_the_records_for_the_index() -> None:
    names = [other("Tom", "Bert", True), other("Tommy", "", True), other("T.", "B.")]
    person = someone(THOMAS, "Avery, Thomas", "Hale, Bertram", others=names)
    hall = someone(8, "Avery Hall", kind="place")
    result = changed(p("x"), people=[person, hall])
    one, place = result.subjects
    assert (one.name, one.others) == ("Hale, Bertram", [other("Bert", "", True)])
    assert place is hall
    assert (person.name, person.others) == ("Avery, Thomas", names)


# --- beside the texts


def nothing(**more: Any) -> Any:
    given: dict[str, Any] = {"entries": [], "subjects": [HALE], "links": [], "sources": []}
    given |= {"title_page": []} | more
    return [(one.kind, one.subject_id, one.words, one.source_id) for one in beside(**given)]


def in_photo(credit: str = "", caption: str = "", own: str | None = None, *people: int) -> Placed:
    record = Record([text(caption)] if caption else [], credit, people=people)
    its = None if own is None else [text(own)]
    return Placed(0, None, ids("a"), 7, "text", its, record)


def test_each_place_of_a_photo_that_names_somebody() -> None:
    """The credit is changed in the library, and the caption for this place in the text."""

    def told(photo: Placed) -> Any:
        left = beside([], [HALE], [], [], [], [photo])
        return [(one.kind, one.words, one.photo_id) for one in left]

    said = "photo_names_person"
    assert told(in_photo("Lent by Thomas Avery", "The mill", "Thomas Avery at home")) == [
        (said, "Lent by Thomas Avery", 7),
        (said, "Thomas Avery at home", None),
    ]
    assert told(in_photo("Thomas Avery", "Thomas Avery")) == [(said, "Thomas Avery", 7)]
    assert told(in_photo("Ann", "Thomas Avery, son of Thomas Avery")) == [
        (said, "Thomas Avery, son of Thomas Avery", 7)
    ]


def test_somebody_who_is_only_in_a_photo_has_a_published_name_in_the_index() -> None:
    entries = [Entry(piece(1, text=doc(p("The mill."))), 1)]
    merged = someone(RUTH, "Avery, Tom", merged_into=THOMAS)
    away = someone(JONES, "Jones, Ida", "Marsh, Ruth", removed_at=NOW)
    people = [HALE, merged, away]
    for who, is_changed in ((THOMAS, True), (RUTH, True), (JONES, False), (99, False)):
        photo = in_photo("", "The mill", None, who)
        assert change(entries, people, (), [photo]).is_changed is is_changed
    assert not change(entries, people, ()).is_changed


def test_the_title_page() -> None:
    assert nothing(title_page=["The Life of Thomas Avery", "", "Ann Lee"]) == [
        ("name_out_of_reach", THOMAS, "The Life of Thomas Avery", None)
    ]


@pytest.mark.parametrize(
    ("kind", "fields", "told"),
    [
        ("book", {"author": [{"family": "Avery", "given": "Thomas"}], "title": "x"}, True),
        ("book", {"author": [{"family": "Avery", "given": "Ruth"}], "title": "x"}, False),
        ("book", {"author": [{"literal": "Avery"}], "title": "x"}, True),
        ("book", {"title": "The Averys of Springfield"}, True),
        ("book", {"title": "Thomas the Doubter"}, False),
        ("letter", {"title": "To Thomas"}, True),
        ("interview", {"author": [{"family": "Avery", "given": "T."}], "title": "x"}, True),
        # It is not printed.
        ("book", {"title": "x", "recipient": [{"family": "Avery", "given": "Thomas"}]}, False),
    ],
)
def test_sources_that_name_them(kind: str, fields: dict[str, Any], told: bool) -> None:
    found = nothing(sources=[Source(id=7, kind=kind, fields=fields)])
    assert [(one[0], one[1], one[3]) for one in found] == (
        [("source_names_person", THOMAS, 7)] if told else []
    )


def test_relatives_who_keep_the_name() -> None:
    ruth, ann = someone(RUTH, "Avery, Ruth"), someone(4, "Lee, Ann")
    links = [Link(1, RUTH, THOMAS, "parent", ""), Link(2, THOMAS, 4, "spouse", "")]
    in_book = [Entry(piece(1, text=doc(p(on("Ruth", "a", RUTH), on("Ann", "b", 4)))), 1)]
    people = [HALE, ruth, ann]
    found = nothing(entries=in_book, subjects=people, links=links)
    assert found == [("relative_unchanged", RUTH, "Avery, Thomas", None)]
    assert nothing(subjects=people, links=links) == []  # she is not in this book


def test_a_stand_in_that_is_somebodys_name() -> None:
    taken = ("stand_in_taken", THOMAS, "Hale, Bertram", None)
    assert nothing(subjects=[HALE, someone(RUTH, "Bertram Hale")]) == [taken]
    twice = [HALE, someone(RUTH, "Avery, Ruth", "Hale, Bertram")]
    assert nothing(subjects=twice) == [taken, ("stand_in_taken", RUTH, "Hale, Bertram", None)]
    # Whoever has a published name too is not called by the real one.
    assert nothing(subjects=[HALE, someone(RUTH, "Hale, Bertram", "Marsh, Eve")]) == []


def test_every_form_is_one_that_can_be_found() -> None:
    for form, new in forms(HALE).items():
        assert form.strip() and new.strip()


def test_a_long_book_is_quick() -> None:
    people = [
        someone(
            n, f"Name{chr(65 + n % 26)}{n}, First{n}", f"New{n}, Other{n}" if n % 5 == 0 else ""
        )
        for n in range(1, 501)
    ]
    long: Doc = doc(
        *(p(on(f"First{n % 500 + 1}", "a", n % 500 + 1), " and so on" * 30) for n in range(1_500))
    )
    for number, block in enumerate(long["content"]):
        block["content"][0]["marks"][0]["attrs"]["id"] = f"{number:012}"
    begun = time.perf_counter()
    result = change([Entry(piece(1, text=long), 1)], people, ())
    assert result.is_changed
    assert time.perf_counter() - begun < 5
