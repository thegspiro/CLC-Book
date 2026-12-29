"""Which source each footnote means. Every name, title, and place here is made up."""

import random
import re
import time
from typing import Any

import pytest

from clcbook.sources.fields import clean
from clcbook.transfer.matching import Known, Proposal, Work, left_over, match
from clcbook.word.model import Book, Entry, Piece
from clcbook.writing.document import new_id, notes, typed_in

Json = dict[str, Any]

MILL = "Oren, Tilda. |The Mill Road|. Dunmere: Larkfield Press, 1987."
FULL = "Tilda Oren, |The Mill Road| (Dunmere: Larkfield Press, 1987), 45."
BREAD = "Vance, Hob. |Bread and Salt|. Dunmere: Larkfield Press, 1990."
WHEAT = "Vance, Hob. |A Year of Wheat|. Dunmere: Larkfield Press, 1994."


def content(words: str) -> list[Json]:
    """Text nodes, with what stands between two bars in italics."""
    return [
        {"type": "text", "text": some} | ({"marks": [{"type": "italic"}]} if at % 2 else {})
        for at, some in enumerate(words.split("|"))
        if some
    ]


def footnote(words: str, unsure: bool = True) -> Json:
    parts = [{"type": "words", "content": content(words)}]
    return {"type": "footnote", "attrs": {"id": new_id(), "unsure": unsure, "parts": parts}}


def book(*chapters: list[str], listed: tuple[str, ...] = ()) -> Book:
    pieces = [
        Piece(
            "body",
            "A Chapter",
            {
                "type": "doc",
                "content": [{"type": "paragraph", "content": [footnote(words)]} for words in lines],
            },
        )
        for lines in chapters
    ]
    return Book(pieces, [Entry("", content(words)) for words in listed])


def matched(*notes: str, listed: tuple[str, ...] = ()) -> tuple[list[Work], list[Proposal]]:
    return match(book(list(notes), listed=listed), [])


def groups(proposals: list[Proposal]) -> list[str]:
    return [each.group for each in proposals]


def page(value: str) -> Json:
    return {"type": "page", "value": value}


def test_a_full_note_and_its_entry_are_one_work() -> None:
    works, [found] = matched(FULL, listed=(MILL,))
    [work] = works
    assert (work.origin, work.words, work.sure, work.source_id) == (
        "bibliography",
        MILL.replace("|", ""),
        True,
        None,
    )
    assert re.fullmatch("[a-z0-9]{12}", work.key)
    assert (found.group, found.work, found.locator, found.left_over, found.piece) == (
        "matched",
        work.key,
        page("45"),
        "",
        0,
    )


def test_a_note_without_an_entry_makes_a_work_of_its_own() -> None:
    works, proposals = matched("Oren, 12", FULL, "Oren, |Mill Road|, 13")
    [work] = works
    assert (work.origin, work.words) == ("footnote", FULL.replace("|", ""))
    # The short one before the full one means it too.
    assert groups(proposals) == ["matched"] * 3
    assert [each.locator for each in proposals] == [page("12"), page("45"), page("13")]


def test_the_same_file_gives_the_same_keys() -> None:
    assert matched(FULL, listed=(BREAD,))[0] == matched(FULL, listed=(BREAD,))[0]


@pytest.mark.parametrize(
    ("words", "group", "lost"),
    [
        ("Oren, 45", "matched", ""),
        ("Oren, |The Mill Road|, p. 45.", "matched", ""),
        ("Oren, |Mill Road|, 45", "matched", ""),
        ("T. Oren, |Mill Road|, 45", "matched", ""),
        ("|The Mill Road|, 45", "matched", ""),
        ("Oren, |Mill Road|, 1987, 45", "matched", ""),
        ("Orren, 45", "probable", "Orren"),
        ("Orne, |The Mill Road|, 45", "probable", "Orne"),
        ("Oren, |The Mil Road|, 45", "probable", "Mil"),
        ("Oren, |The Mill Road|, 45. He was wrong there.", "probable", "He was wrong there"),
        ("Oren, |The Mill Road|, 45; not in later printings", "probable", "not in later printings"),
        ("Oren, |Mill Road|, 1991, 45", "probable", "1991"),
        ("Oren, |Mill Road|, 45, https://a.example/b", "probable", "https://a.example/b"),
        ("Oren, |The Mill Road|, 45 (emphasis mine)", "probable", "emphasis mine"),
        ("Oren, |The Mill Road|, location 455", "probable", "location 455"),
        ("Oren, |The Mill Road|, vol. 2, 45", "probable", "vol. 2"),
        ("Oren, |The Mill Road|, chapter 4, 45", "probable", "45"),
        ("This was denied later. See Oren, 45", "probable", "This was denied later. See"),
        ("See Oren, |Mill Road|, 45", "probable", "See"),
        ("Oren, |Mill Road|, 45?", "matched", ""),
        ("Tilda Oren, |The Mill Road| (Dunmere: Quill House, 1987), 4", "probable", "Quill House"),
        (
            "Tilda Oren, |The Mill Road| (Dunmere: Larkfield Press, 1987), 45, 47. My copy has 48.",
            "probable",
            "My copy has 48",
        ),
    ],
)
def test_what_a_note_says_beside_its_source(words: str, group: str, lost: str) -> None:
    works, [found] = matched(words, listed=(MILL, BREAD))
    assert found.work == works[0].key
    assert (found.group, found.left_over) == (group, lost)


def test_two_by_one_author_mean_the_one_cited_last() -> None:
    works, found = matched(
        "Vance, |Year of Wheat|, 3",
        "Vance, 4",
        "Vance, |Bread|, 5",
        "Vance, 6",
        listed=(BREAD, WHEAT),
    )
    bread, wheat = (work.key for work in works)
    assert [each.work for each in found] == [wheat, wheat, bread, bread]
    assert groups(found) == ["matched", "probable", "matched", "probable"]


def test_two_people_with_one_last_name() -> None:
    other = "Vance, Ada. |River Songs|. Dunmere: Larkfield Press, 1971."
    works, found = matched("Vance, 4", "Ada Vance, 5", "Max Vance, 6", listed=(BREAD, other))
    assert groups(found) == ["probable", "matched", "probable"]
    assert found[1].work == works[1].key
    assert found[2].work == works[2].key  # neither of the two
    assert works[2].fields == {"author": [{"given": "Max", "family": "Vance"}]}


def test_two_editions_are_told_apart() -> None:
    second = "Oren, Tilda. |The Mill Road|. 2nd ed. Dunmere: Larkfield Press, 1995."
    works, found = matched(
        "Oren, |The Mill Road|, 2nd Edition, 4",
        "Oren, |The Mill Road| (1987), 4",
        "Oren, |The Mill Road| (1995), 4",
        "Oren, |The Mill Road|, 4",
        listed=(MILL, second),
    )
    assert len(works) == 2
    assert [each.work == works[1].key for each in found] == [True, False, True, True]
    assert groups(found) == ["matched", "matched", "matched", "probable"]


def test_another_year_in_a_full_note_is_kept_apart_and_never_certain() -> None:
    works, [found] = matched(FULL.replace("1987", "1988"), listed=(MILL,))
    assert [work.origin for work in works] == ["bibliography", "footnote"]
    assert (found.work, found.group) == (works[1].key, "probable")


@pytest.mark.parametrize(
    "again",
    [
        "Tilda Oren, |The Mill Raod| (Dunmere: Larkfield Press, 1987), 4",
        "T. Oren, |The Mill Road| (Larkfield Press, 1987), 4",
        "Tilda Orren, |The Mill Road| (Dunmere: Larkfield Press, 1987), 4",
    ],
)
def test_one_work_typed_in_two_ways(again: str) -> None:
    works, found = matched(FULL, again)
    assert len(works) == 1
    assert found[1].work == works[0].key


def test_letters_with_and_without_points_are_the_same() -> None:
    works, found = matched(
        "CJ Quill, |Tall Reeds| (Larkfield Press, 1987), 4",
        "C.J. Quill, |Tall Reeds| (Larkfield Press, 1987), 5",
        "C. J. Quill, |Tall Reeds|, 6",
    )
    assert len(works) == 1
    assert groups(found) == ["matched"] * 3


@pytest.mark.parametrize(
    "other",
    [
        "Tilda Oren, |The Hill Farm| (Dunmere: Larkfield Press, 1987), 4",
        "Tilda Oren, |The Mill Road, Part 2| (Dunmere: Larkfield Press, 1987), 4",
        "Max Oren, |The Mill Road| (Dunmere: Larkfield Press, 1987), 4",
    ],
)
def test_other_works_stay_apart(other: str) -> None:
    assert len(matched(FULL, other)[0]) == 2


def test_ibid() -> None:
    chapters = book(["Ibid.", FULL, "Ibid.", "Ibid, 9", "ibid., p. 4. He was wrong."], ["Ibid., 3"])
    [work], found = match(chapters, [])
    assert groups(found) == ["unmatched", "matched", "matched", "matched", "probable", "unmatched"]
    # On its own it means the same page too.
    assert [each.locator for each in found[1:5]] == [page("45"), page("45"), page("9"), page("4")]
    assert [each.work for each in found] == [None, *[work.key] * 4, None]
    assert found[4].left_over == "He was wrong"


def test_ibid_after_a_note_without_a_source() -> None:
    made = book([FULL, "The road was dry by then.", "Ibid., 4"])
    assert groups(match(made, [])[1]) == ["matched", "own_words", "unmatched"]
    needed = {"type": "sourceNeeded", "attrs": {"id": new_id(), "note": "Find"}}
    made.pieces[0].text["content"][1] = {"type": "paragraph", "content": [needed]}
    assert groups(match(made, [])[1]) == ["matched", "unmatched"]


def test_ibid_after_a_guess_is_a_guess() -> None:
    _, found = matched("Orren, 4", "Ibid., 5", listed=(MILL,))
    assert groups(found) == ["probable", "probable"]


def test_two_sources_in_one_note() -> None:
    both = "Oren, |The Mill Road|, 45; Ivo Quill, |Tall Reeds| (Larkfield Press, 1960), 9."
    works, found = matched(both, "Quill, 10", "Ibid., 11", listed=(MILL,))
    assert (found[0].group, found[0].work, found[0].left_over) == (
        "unmatched",
        None,
        both.replace("|", ""),
    )
    # The second is known from there all the same.
    assert works[1].fields["title"] == "Tall Reeds"
    assert groups(found[1:]) == ["matched", "matched"]


def test_what_is_never_given_in_full_is_one_work_for_all_who_say_it() -> None:
    works, found = matched(
        "Tilda Oren Interview",
        "\u201cHarvest Evening,\u201d 30:40",
        "Tilda Oren interview.",
        "\u201cHarvest Evening\u201d, 1:02:03",
    )
    talk, event = works
    assert (talk.kind, talk.sure) == ("interview", False)
    assert (event.fields, event.sure) == ({"title": "Harvest Evening"}, False)
    assert [each.work for each in found] == [talk.key, event.key] * 2
    assert groups(found) == ["probable"] * 4
    assert found[3].locator == {"type": "time", "value": "1:02:03"}
    assert not any(each.left_over for each in found)


def test_an_interview_is_not_a_book_by_the_same_person() -> None:
    works, [found] = matched("Tilda Oren Interview", listed=(MILL,))
    assert found.work == works[1].key


def test_two_issues_of_one_newsletter_are_two() -> None:
    works, found = matched(
        "|The Larkfield Letter|, June 1970, 2", "|The Larkfield Letter|, May 1971"
    )
    assert len(works) == 2
    assert groups(found) == ["matched", "matched"]


def test_a_bare_address_is_the_page_that_has_it() -> None:
    works, found = matched(
        "https://a.example/story",
        "\u201cOur Story,\u201d Larkfield Church, https://www.a.example/story/",
        "https://a.example/story, posted May 1, 2015",
    )
    assert [work.fields["title"] for work in works] == ["Our Story"]
    assert groups(found) == ["matched", "matched", "probable"]
    assert found[2].left_over == "posted May 1, 2015"


def test_a_note_never_goes_to_a_work_for_one_word_of_its_title() -> None:
    works, _ = matched("\u201cRoad,\u201d 4", listed=(MILL,))
    assert len(works) == 2


def test_the_same_page_looked_at_on_another_day() -> None:
    site = "\u201cOur Story,\u201d Larkfield Church, accessed May {}, 2015, https://a.example/story"
    works, found = matched(site.format(1), site.format(9))
    assert len(works) == 1
    assert [(each.group, each.left_over) for each in found] == [
        ("matched", ""),
        ("probable", "May 9, 2015"),
    ]


@pytest.mark.parametrize(
    "words",
    [
        "He later moved the mill to the other side of the river.",
        "The word \u201cmill\u201d meant a farm in those days.",
        "See page 45.",
        "See the photo on page 12",
        "John 3:16",
        "You can read more about this on page 130",
        "Chapter 8 goes into more detail",
        "\u201cand what you have heard, entrust to others also.\u201d -ESV",
    ],
)
def test_words_of_ones_own(words: str) -> None:
    works, [found] = matched(words, listed=(MILL,))
    assert (found.group, found.work, found.locator, found.left_over) == (
        "own_words",
        None,
        None,
        "",
    )
    assert len(works) == 1


def test_a_sentence_with_a_page_is_not_said_to_be_ones_own() -> None:
    _, [found] = matched("as was already said there by many of them, p. 45")
    assert found.group in ("unmatched", "probable")


def test_what_is_in_the_library_already() -> None:
    fields = {
        "author": [{"given": "Tilda", "family": "Oren"}],
        "title": "The Mill Road",
        "publisher": "Larkfield Press",
        "publisher-place": "Dunmere",
        "issued": {"date-parts": [[1987]]},
    }
    known = [Known(7, "book", fields), Known(8, "book", {"title": "Never Named"})]
    works, found = match(book([FULL, "Oren, 4"]), known)
    [work] = works
    assert (work.source_id, work.fields, work.sure) == (7, fields, True)
    assert groups(found) == ["matched", "matched"]
    works, found = match(book(["Oren, |Mill Road|, 4", "Oren, 5"]), known)
    assert [work.source_id for work in works] == [7]
    assert groups(found) == ["matched", "matched"]
    # With no more than a last name it could be another.
    assert groups(match(book(["Oren, 4"]), known)[1]) == ["probable"]


def test_a_line_for_the_same_author_again() -> None:
    again = "\u2014\u2014\u2014. |A Year of Wheat|. Dunmere: Larkfield Press, 1994."
    works, _ = matched(listed=(BREAD, again))
    assert works[1].fields["author"] == [{"given": "Hob", "family": "Vance"}]
    assert works[1].sure


def test_only_unsure_notes_have_a_proposal_and_each_has_one() -> None:
    made = book([FULL, "Ibid., 4", "", "?"])
    line = made.pieces[0].text["content"]
    line[0]["content"][0]["attrs"]["unsure"] = False
    _, found = match(made, [])
    ids = [paragraph["content"][0]["attrs"]["id"] for paragraph in line]
    assert [each.note for each in found] == ids[1:]
    assert found[0].group == "matched"


def test_every_entry_has_a_work() -> None:
    works, _ = matched(listed=(MILL, "Something nobody could read 12 (", BREAD))
    assert [work.origin for work in works] == ["bibliography"] * 3
    assert [work.sure for work in works] == [True, False, True]


def test_a_place_that_its_writer_was_not_sure_of_is_never_matched() -> None:
    for words, lost in (
        ("Oren, |The Mill Road|, 47 (?).", "(?)"),
        ("Oren, |The Mill Road|, ____.", "____"),
        ("Ibid., 47 (?)", "(?)"),
        ("Oren, |The Mill Road|, 47.", ""),
    ):
        _, found = matched(FULL, words)
        group = "probable" if lost else "matched"
        assert (found[1].group, found[1].left_over) == (group, lost), words


def test_left_over() -> None:
    fields: Json = {
        "title": "The Mill Road",
        "edition": "2nd",
        "publisher": "Larkfield University Press",
        "issued": {"date-parts": [[1987]]},
    }

    def lost(words: str) -> str:
        return left_over(words, "book", fields, None)

    assert lost("The Mill Road, 2nd ed. (Larkfield Univ. Press, 1987), online, accessed") == ""
    assert lost("The Mill Road, second edition") == ""
    assert lost("The Mill Road, 3rd ed. (1987)") == "3rd"
    assert lost("The Mill Road (1987, 1987)") == "1987"
    assert lost("The Mill Road, 1987. The mill road!") == "mill road"
    assert lost("Mill Road, a dull and very long book, 1987") == "dull and very long book"
    assert lost("Mill Road ##") == "##"


EXAMPLES = [
    FULL,
    MILL,
    BREAD,
    "Ibid., 9",
    "Oren, 45",
    "Vance, |Bread and Salt|, 3; Oren, 4.",
    "Tilda Oren, \u201cWinter Wheat,\u201d in |Fields|, ed. Hob Vance (Dunmere: Quill, 1990), 12.",
    "Tilda Oren, \u201cWinter Wheat,\u201d |Dunmere History| 12, no. 3 (1990): 45-46.",
    "\u201cFire,\u201d |Dunmere Gazette|, May 4, 1950, p. 3.",
    "\u201cOur Story,\u201d Larkfield Church, accessed May 1, 2015, https://a.example/story.",
    "|The Mill Years|, DVD (Dunmere: Larkfield Films, 1995), 35:00-47:00.",
    "Hob Vance, \u201cOn Bread\u201d (sermon, Larkfield Church, May 4, 1950), 2:09",
    "Hob Vance, email message to author, May 4, 2010.",
    "Interview with Tilda Oren by Hob Vance, May 4, 1999",
    "|The Larkfield Letter|, June 1970, 2.",
    "Minutes of the Larkfield Church Board, 5/4/1950, Box 4, Folder 12",
    "He later moved the mill to the river. See page 45.",
]
SCRAPS = ["|", ",", ".", " ", "(", ")", "\u201c", "\u201d", '"', ":", ";", "1", "99", "\n", "\0"]
SCRAPS += ["ed. ", " to ", "\ud800", "://", "Interview", " by ", "May 45, 1990", "I", "'", "_", "#"]


MAY_GO = {"accessed", "ibid", "interview", "letter", "sermon", "page", "from", "with"}
MAY_GO |= {"january", "february", "march", "april", "june", "july"}


def nothing_is_lost(said: str, work: Work, found: Proposal) -> None:
    """Looks for every number and longer word of a matched note, without any cleverness."""
    there = f"{work.fields} {found.locator}".lower()
    for word in re.findall(r"[^\W\d_]{4,}|\d+", said.lower()):
        assert word in there or word in MAY_GO, (said, work, found)


def test_random_edits_never_raise_and_every_work_is_a_source() -> None:
    chance = random.Random(4)
    for _ in range(300):
        lines = []
        for words in chance.sample(EXAMPLES, 10):
            for _ in range(chance.randrange(5)):
                at = chance.randrange(len(words) + 1)
                gone = chance.choice([0, 0, 1, 1, 8])
                words = words[:at] + chance.choice(["", *SCRAPS]) + words[at + gone :]
            lines.append(words)
        made = book(lines[:4], lines[4:7], listed=tuple(lines[7:]))
        said = {
            node["attrs"]["id"]: typed_in(node)
            for piece in made.pieces
            for node in notes(piece.text["content"])
        }
        works, found = match(made, [])
        assert len(found) == 7
        keys = [work.key for work in works]
        assert len(set(keys)) == len(keys)
        for work in works:
            assert clean(work.kind, work.fields) == work.fields
        for each in found:
            assert each.work is None or each.work in keys
            if each.group == "matched":
                nothing_is_lost(said[each.note], works[keys.index(str(each.work))], each)
            assert not (each.group == "matched" and (each.left_over or each.work is None))
            assert (each.work is None) == (each.group in ("unmatched", "own_words"))


def test_a_long_book_takes_no_long_time() -> None:
    chance = random.Random(4)
    several = ["mill", "road", "wheat", "bread", "salt", "river", "reeds", "hill", "farm"]
    lines = []
    for number in range(400):
        title = " ".join(chance.sample(several, chance.randrange(3, 7))).title()
        full = f"Ann Brook, |{title}| (Dunmere: Quill Press, 1990), {number}"
        lines.append(full if number % 2 else f"Brook, |{title}|, {number}")
    began = time.perf_counter()
    match(book(lines, listed=(MILL,) * 30), [])
    assert time.perf_counter() - began < 2


HARBOR = "Marlow, Peter. Harbor Lights: A history of the bay (New York: Quill, 2013)"
PETER = "Peter, Marlow,_Harbor Lights_,(New York: Quill, 2013), 12"


def test_a_stray_comma_in_a_name_is_settled_by_others() -> None:
    [work], found = matched(PETER, "Marlow, 69", listed=(HARBOR,))
    assert work.fields["author"] == [{"given": "Peter", "family": "Marlow"}]
    assert groups(found) == ["matched", "matched"]
    # Another note does as well as the bibliography.
    [work], found = matched(PETER, "Marlow, 69")
    assert work.fields["author"] == [{"given": "Peter", "family": "Marlow"}]
    assert groups(found) == ["matched", "matched"]


def test_a_stray_comma_in_a_name_that_nothing_settles_is_a_guess() -> None:
    [work], found = matched(PETER, "Ibid., 5")
    assert not work.sure
    assert groups(found) == ["probable", "probable"]


@pytest.mark.parametrize(
    "again",
    [
        "Peter Marlow, |Harbor Lights| (Quill, 2013), 4",
        "P. Marlow, |HARBOR LIGHTS!| (New York: Quill, 2013), 4",
        "Marlow, |Harbor Lights?|, 4",
        "Marlow, 4",
    ],
)
def test_one_book_stands_once(again: str) -> None:
    works, [found] = matched(again, listed=(HARBOR,))
    assert len(works) == 1
    assert (found.group, found.left_over) == ("matched", "")


def test_a_sign_for_and_makes_no_other_book() -> None:
    works, found = matched(
        "Hob Vance, |Bread & Salt| (Larkfield Press, 1990), 4", "Vance, 5", listed=(BREAD,)
    )
    assert len(works) == 1
    assert groups(found) == ["matched", "matched"]


def test_one_talk_by_somebody_whose_book_is_there_too() -> None:
    talk = "Peter Marlow, \u201cA Talk\u201d (sermon, Sunday, Larkfield Church, May 4, 1950), 2:09"
    works, found = matched(
        talk, "Marlow, \u201cA Talk,\u201d 30:25", "Marlow, 69", listed=(HARBOR,)
    )
    assert [each.work for each in found[1:]] == [works[1].key, works[0].key]
    assert groups(found[1:]) == ["matched", "matched"]


def test_an_edition_and_a_slip_in_the_name() -> None:
    listed = (
        "Tarn, Peter. Clap the drum!. 2 ed. Springs, Florida: Creek House, 1988.",
        "Tarn, Peter. Clap the Drum. Springs, Florida: Creek House, 1979.",
    )
    works, found = matched(
        "Tarrn, _Clap the Drum, 2nd Edition_, 167",
        "Tarrn, _Clap the Drum_, 2nd Edition, 167",
        "Tarn, _Clap the Drum_, second edition, 167",
        "Tarn, _Clap the Drum_, 2 ed., 167",
        listed=listed,
    )
    assert len(works) == 2
    assert {each.work for each in found} == {works[0].key}
    assert [(each.group, each.left_over) for each in found] == [
        ("probable", "Tarrn"),
        ("probable", "Tarrn"),
        ("matched", ""),
        ("matched", ""),
    ]


def test_a_whole_date_that_differs_is_another_source() -> None:
    works, found = matched(
        "Jo Reed, \u201cFamily Talk,\u201d _Harbor Church_, November 10, 2002, 13:45",
        "Jo Reed, _Harbor Church_, September 19, 2004. DVD, 53:45",
        "_Family Talk_, November 11, 2002. DVD, 5:00",
    )
    assert len(works) == 3
    assert [each.work for each in found] == [work.key for work in works]
    assert works[1].fields["issued"] == {"date-parts": [[2004, 9, 19]]}
    assert found[1].left_over == ""


def test_a_year_before_the_page_tells_which_of_two_is_meant() -> None:
    works, found = matched("Vance, 1990, 45", "Vance, 1994, 16", listed=(BREAD, WHEAT))
    assert [each.work for each in found] == [work.key for work in works]
    assert [each.locator for each in found] == [page("45"), page("16")]
    assert groups(found) == ["matched", "matched"]


def test_another_year_is_no_less_doubtful_without_the_subtitle() -> None:
    _, [found] = matched("Peter Marlow, |Harbor Lights| (Quill, 2012), 5", listed=(HARBOR,))
    assert found.group == "probable"


RECORDING = "Jo Reed, |Harbor Church|, September 19, 2004. DVD, 53:45"


@pytest.mark.parametrize(
    ("words", "title"),
    [
        ("CJ Oak, Building on Hope, |Harbor Church|, DVD, 04:40", "Building on Hope"),
        ("Joan Reed, An Important Notice, |Harbor Church|,", "An Important Notice"),
        ("Jo Reed, An Important Notice, |Harbor Church|, 5:00", "An Important Notice"),
        ("Jo Reed, An Important Notice, Harbor Church, 5:00", "An Important Notice"),
        ("Jo Reed, Joy, |Harbor Church|, 5:00", "Joy"),
    ],
)
def test_a_title_before_a_church_is_a_work_of_its_own(words: str, title: str) -> None:
    works, found = matched(RECORDING, words)
    assert [each.work for each in found] == [work.key for work in works]
    assert (works[1].fields["title"], works[1].fields["publisher"]) == (title, "Harbor Church")
    assert len(works[1].fields["author"]) == 1
    assert found[1].left_over == ""


def test_another_first_name_is_another_person() -> None:
    talk = "{}, \u201cHope Again,\u201d |Harbor Church|, May 4, 2003, 4:40"
    works, found = matched(talk.format("CJ Oak"), talk.format("Carol Oak"))
    assert [each.work for each in found] == [work.key for work in works]
    works, found = matched(talk.format("CJ Oak"), "Carol Oak, \u201cHope Again,\u201d 5:41")
    assert [each.work for each in found] == [work.key for work in works]
    works, _ = matched(talk.format("CJ Oak"), talk.format("C. J. Oak"), "C. Oak, 5:41")
    assert len(works) == 1


CLAP = (
    "Tarn, Peter. Clap your drum!. 2 ed. Stone Springs, Florida: Florida: Creek House, 1988.",
    "Tarn, Peter. Clap your drum!. Plainfield, N.J.: Quill, 1979.",
)


@pytest.mark.parametrize("title", ["{}", "|{}|"])
@pytest.mark.parametrize("edition", ["2nd", "3rd"])
def test_an_edition_goes_to_its_own_book(title: str, edition: str) -> None:
    words = f"Tarrn, {title.format('Clap Your Drum')}, {edition} Edition, 167"
    works, [found] = matched(words, listed=CLAP)
    assert [work.fields.get("edition") for work in works[:2]] == ["2nd", None]
    assert [work.fields["title"] for work in works[:2]] == ["Clap your drum!"] * 2
    assert found.group == "probable"
    if edition == "2nd":
        assert (len(works), found.work, found.left_over) == (2, works[0].key, "Tarrn")
    else:
        assert (found.work, works[2].fields["edition"]) == (works[2].key, "3rd")


def test_a_known_title_shows_where_the_names_end() -> None:
    listed = ("Nane, Rick. |Full Harbor, Open Mind|. Grand Falls, Michigan: Pine, 2005.",)
    works, found = matched(
        "Rick Nane, Full Harbor, Open Mind (Grand Falls, Michigan: Pine, 2005), 39.",
        "Nane, Full Harbor, Open Mind, 40",
        listed=listed,
    )
    assert len(works) == 1
    assert groups(found) == ["matched", "matched"]


def test_what_is_still_to_do_is_no_part_of_a_source() -> None:
    works, found = matched(
        "\u201cEmail to Members\u201d, Wednesday, August 10, 2011. (Find)", "(Find names)", "Verify"
    )
    [work] = works
    assert work.fields == {
        "title": "Email to Members",
        "issued": {"date-parts": [[2011, 8, 10]]},
    }
    assert (found[0].group, found[0].left_over) == ("probable", "Find")
    assert [(each.group, each.work) for each in found[1:]] == [("unmatched", None)] * 2


def test_via_is_a_small_word_and_a_page_may_have_no_number_yet() -> None:
    words = "\u201cOur Story,\u201d Larkfield Church, accessed via http://a.example/story."
    _, found = matched(words, "See page (Topic).")
    assert groups(found) == ["matched", "own_words"]


def test_a_title_before_the_title_of_a_book_is_a_part_of_it() -> None:
    works, found = matched("Ann Lee, The Bridge, |The Mill Road|, 5", listed=(MILL,))
    assert [work.fields["title"] for work in works] == ["The Mill Road", "The Bridge"]
    assert works[1].fields["container-title"] == "The Mill Road"
    assert (found[0].work, found[0].group, found[0].left_over) == (works[1].key, "probable", "")


@pytest.mark.parametrize("name", ["Joan Reed", "John Reed", "Kim Reed"])
def test_a_talk_goes_to_nobody_else(name: str) -> None:
    works, found = matched(RECORDING, f"{name}, |Harbor Church|, 5:00")
    assert [each.work for each in found] == [work.key for work in works]
    assert len(works) == 2
