"""One citation, as people type it. Every name, title, and place here is made up."""

import time
from typing import Any

import pytest

from clcbook.transfer.addresses import addresses_in
from clcbook.transfer.bible import is_only_bible
from clcbook.transfer.citation import Reading, Typed, read, split, typed
from clcbook.transfer.names import names_in
from clcbook.transfer.own_words import sends_to_this_book

Json = dict[str, Any]


def slanted(words: str) -> Typed:
    """The words with what stands between two bars in italics."""
    nodes: list[Json] = []
    for at, some in enumerate(words.split("|")):
        if some:
            marks = {"marks": [{"type": "italic"}]} if at % 2 else {}
            nodes.append({"type": "text", "text": some} | marks)
    return typed(nodes)


def note(words: str) -> Reading:
    found = read(slanted(words))
    assert found is not None
    return found


def entry(words: str) -> Reading:
    found = read(slanted(words), is_entry=True)
    assert found is not None
    return found


def year(number: int) -> Json:
    return {"date-parts": [[number]]}


def day(*parts: int) -> Json:
    return {"date-parts": [list(parts)]}


def person(given: str, family: str, suffix: str = "") -> Json:
    return {"given": given, "family": family} | ({"suffix": suffix} if suffix else {})


OREN = person("Tilda", "Oren")
BOOK = {
    "author": [OREN],
    "title": "The Mill Road",
    "publisher": "Larkfield Press",
    "publisher-place": "Dunmere",
    "issued": year(1987),
}


@pytest.mark.parametrize(
    ("words", "page"),
    [
        ("Tilda Oren, |The Mill Road| (Dunmere: Larkfield Press, 1987), 45.", "45"),
        ("Tilda Oren,|The Mill Road|(Dunmere: Larkfield Press,1987),45", "45"),
        ("Tilda Oren,_The Mill Road_ ( Dunmere : Larkfield Press, 1987 ), p. 45.", "45"),
        ("Oren, Tilda. |The Mill Road|. Dunmere: Larkfield Press, 1987. pg. 45-47", "45-47"),
        ("Tilda Oren, |The Mill Road,| (Dunmere: Larkfield Press, 1987), pages 4, 9, and 12", None),
        ("Tilda Oren, |The Mill Road| (Dunmere: Larkfield Press, 1987) xii.", "xii"),
        ("See Tilda Oren, |The Mill Road| (Dunmere: Larkfield Press, 1987), 45n3.", "45n3"),
    ],
)
def test_a_book_in_a_note(words: str, page: str | None) -> None:
    found = note(words)
    assert (found.kind, found.fields, found.sure, found.is_full) == ("book", BOOK, True, True)
    assert found.locator == {"type": "page", "value": page or "4, 9, and 12"}


@pytest.mark.parametrize(
    "words",
    [
        "Oren, Tilda. |The Mill Road|. Dunmere: Larkfield Press, 1987.",
        "Oren, Tilda. |The Mill Road.| Dunmere: Larkfield Press, 1987",
        "Oren, Tilda, |The Mill Road| (Dunmere: Larkfield Press, 1987).",
    ],
)
def test_a_book_in_the_bibliography(words: str) -> None:
    found = entry(words)
    assert (found.kind, found.fields, found.sure) == ("book", BOOK, True)
    assert found.place is None


def test_a_book_without_a_place_or_without_italics() -> None:
    assert note("Tilda Oren, |The Mill Road| (Larkfield Press, 1987), 4").fields == {
        name: value for name, value in BOOK.items() if name != "publisher-place"
    }
    plain = note("Tilda Oren, The Mill Road (Dunmere: Larkfield Press, 1987), 45")
    assert (plain.fields, plain.sure) == (BOOK, False)
    assert plain.locator == {"type": "page", "value": "45"}


def test_two_authors_an_editor_an_edition_and_a_translator() -> None:
    found = note(
        "Tilda Oren and Hob Vance, |The Mill Road|, 2nd ed., trans. Ivo Quill (Dunmere: "
        "Larkfield Press, 1987), 45."
    )
    assert found.fields == BOOK | {
        "author": [OREN, person("Hob", "Vance")],
        "edition": "2nd",
        "translator": [person("Ivo", "Quill")],
    }
    edited = entry("Vance, Hob, ed. |The Mill Road|. Second Edition. Larkfield Press, 1987.")
    assert edited.fields["editor"] == [person("Hob", "Vance")]
    assert edited.fields["edition"] == "2nd"
    assert "author" not in edited.fields


@pytest.mark.parametrize(
    ("words", "is_entry", "names"),
    [
        ("Oren, Jr., Robert S.", True, [person("Robert S.", "Oren", "Jr.")]),
        ("Oren, Robert S., Jr.", True, [person("Robert S.", "Oren", "Jr.")]),
        ("Robert S. Oren, Jr.", False, [person("Robert S.", "Oren", "Jr.")]),
        ("Robert S. Oren Jr.", False, [person("Robert S.", "Oren", "Jr.")]),
        ("C.J. Vance", False, [person("C.J.", "Vance")]),
        ("Ivo van der Quill", False, [person("Ivo", "van der Quill")]),
        ("van der Quill, Ivo", True, [person("Ivo", "van der Quill")]),
        ("Oren", False, [{"family": "Oren"}]),
        ("Larkfield Church of Dunmere", True, [{"literal": "Larkfield Church of Dunmere"}]),
        (
            "Oren, Tilda, Hob Vance, and Ivo Quill",
            True,
            [OREN, person("Hob", "Vance"), person("Ivo", "Quill")],
        ),
        (
            "Tilda Oren, Hob Vance & Ivo Quill",
            False,
            [OREN, person("Hob", "Vance"), person("Ivo", "Quill")],
        ),
    ],
)
def test_names(words: str, is_entry: bool, names: list[Json]) -> None:
    assert names_in(words, is_entry) == (names, True)


def test_a_chapter() -> None:
    fields = {
        "author": [OREN],
        "title": "Winter Wheat",
        "container-title": "Fields of Dunmere",
        "editor": [person("Hob", "Vance")],
        "publisher": "Larkfield Press",
        "publisher-place": "Dunmere",
        "issued": year(1990),
    }
    found = note(
        "Tilda Oren, \u201cWinter Wheat,\u201d in |Fields of Dunmere|, ed. Hob Vance "
        "(Dunmere: Larkfield Press, 1990), 12."
    )
    assert (found.kind, found.fields, found.sure) == ("chapter", fields, True)
    assert found.locator == {"type": "page", "value": "12"}


def test_articles() -> None:
    journal = note(
        "Tilda Oren, \u201cWinter Wheat,\u201d |Dunmere History| 12, no. 3 (1990): 45-46."
    )
    fields = {"author": [OREN], "title": "Winter Wheat"}
    assert (journal.kind, journal.fields) == (
        "journal",
        fields
        | {"container-title": "Dunmere History", "volume": "12", "issue": "3"}
        | {"issued": year(1990)},
    )
    assert journal.locator == {"type": "page", "value": "45-46"}
    listed = entry('Oren, Tilda. "Winter Wheat". |Dunmere History| 12:3 (Spring 1990): 41\u201360.')
    assert listed.fields == journal.fields | {
        "page": "41\u201360",
        "issued": {"date-parts": [[1990]], "season": 1},
    }
    magazine = note("Tilda Oren, \u201cWinter Wheat\u201d, |Farm and Field|, May 1990, 4")
    assert (magazine.kind, magazine.fields, magazine.sure) == (
        "magazine",
        fields | {"container-title": "Farm and Field", "issued": day(1990, 5)},
        True,
    )
    paper = note('"Fire at the Mill," |Dunmere Gazette|, May 4, 1950, p. 3.')
    assert (paper.kind, paper.fields) == (
        "newspaper",
        {
            "title": "Fire at the Mill",
            "container-title": "Dunmere Gazette",
            "issued": day(1950, 5, 4),
        },
    )
    assert paper.locator == {"type": "page", "value": "3"}


SITE = {
    "title": "Our Story",
    "container-title": "Larkfield Church",
    "accessed": day(2015, 5, 1),
    "URL": "https://www.larkfield.example/story",
}


@pytest.mark.parametrize(
    "words",
    [
        "\u201cOur Story,\u201d Larkfield Church, accessed May 1, 2015, "
        "https://www.larkfield.example/story.",
        "\u201cOur Story\u201d, |Larkfield Church|, https://www.larkfield.example/story "
        "( accessed May 1, 2015).",
        '"Our Story", Larkfield Church, https://www.larkfield.example/story, '
        "(Accessed on 1 May 2015)",
    ],
)
def test_a_website(words: str) -> None:
    found = note(words)
    assert (found.kind, found.fields, found.sure) == ("website", SITE, True)
    assert found.place is None


def test_a_bare_address() -> None:
    found = note("https://www.larkfield.example/story.")
    assert (found.kind, found.fields) == ("website", {"URL": SITE["URL"]})
    assert (found.sure, found.is_full) == (True, True)
    assert note("www.larkfield.org/a_(b)").fields == {"URL": "http://www.larkfield.org/a_(b)"}
    [doi] = addresses_in("https://doi.org/10.9999/abc.12.")
    assert (doi.field, doi.value) == ("DOI", "10.9999/abc.12")
    assert addresses_in("tilda@larkfield.org") == []


def test_a_missing_closing_sign_is_a_guess() -> None:
    found = note("Tilda Oren, \u201cWinter Wheat, |Farm and Field|, May 1990, 4")
    assert (found.fields["title"], found.fields["container-title"], found.sure) == (
        "Winter Wheat",
        "Farm and Field",
        False,
    )


def test_recordings_and_talks() -> None:
    film = note("|The Mill Years|, DVD (Dunmere: Larkfield Films, 1995), 35:00-47:00.")
    assert (film.kind, film.fields) == (
        "other",
        {
            "title": "The Mill Years",
            "medium": "DVD",
            "publisher": "Larkfield Films",
            "publisher-place": "Dunmere",
            "issued": year(1995),
        },
    )
    assert film.locator == {"type": "time", "value": "35:00-47:00"}
    talk = note(
        "Hob Vance, \u201cOn Bread\u201d (sermon, Larkfield Church, Dunmere, May 4, 1950), 2:09"
    )
    assert (talk.kind, talk.fields, talk.sure) == (
        "sermon",
        {
            "author": [person("Hob", "Vance")],
            "title": "On Bread",
            "genre": "sermon",
            "event-place": "Larkfield Church, Dunmere",
            "issued": day(1950, 5, 4),
        },
        True,
    )
    assert talk.locator == {"type": "time", "value": "2:09"}


def test_letters() -> None:
    fields = {
        "author": [person("Hob", "Vance")],
        "recipient": [OREN],
        "issued": day(1950, 5, 4),
    }
    for words in (
        "Hob Vance to Tilda Oren, May 4, 1950.",
        "Letter from Hob Vance to Tilda Oren, May 4, 1950",
        "Hob Vance, letter to Tilda Oren, 4 May 1950",
        "Letter, Hob Vance to Tilda Oren, May 4, 1950",
    ):
        found = note(words)
        assert (found.kind, found.fields, found.sure) == ("letter", fields, True), words
    mail = note("Hob Vance, email message to author, May 4, 2010.")
    assert mail.fields == {
        "author": [person("Hob", "Vance")],
        "recipient": [{"literal": "the author"}],
        "genre": "email message",
        "issued": day(2010, 5, 4),
    }


def test_interviews() -> None:
    found = note("Tilda Oren, interview by Hob Vance, May 4, 1999, 1:20:40.")
    assert (found.kind, found.fields, found.sure) == (
        "interview",
        {
            "author": [OREN],
            "interviewer": [person("Hob", "Vance")],
            "issued": day(1999, 5, 4),
        },
        True,
    )
    assert found.locator == {"type": "time", "value": "1:20:40"}
    assert note("Interview with Tilda Oren by Hob Vance, May 4, 1999").fields == found.fields
    bare = note("Tilda Oren Interview")
    assert (bare.kind, bare.fields, bare.sure) == ("interview", {"author": [OREN]}, False)
    assert not bare.is_full


def test_an_issue_of_a_newsletter() -> None:
    found = note("|The Larkfield Letter|, June 1970, 2.")
    assert (found.kind, found.fields, found.sure) == (
        "magazine",
        {"container-title": "The Larkfield Letter", "issued": day(1970, 6)},
        True,
    )
    plain = note("Larkfield Newsletter, June 1970")
    assert (plain.kind, plain.sure) == ("magazine", False)
    assert plain.fields["container-title"] == "Larkfield Newsletter"


def test_what_people_leave_out_or_put_elsewhere() -> None:
    plain = entry("Oren, Tilda. The Mill Road. Dunmere: Larkfield Press, 1987.")
    assert (plain.kind, plain.fields, plain.sure) == ("book", BOOK, False)
    listed = entry(
        "Oren, Tilda. \u201cWinter Wheat.\u201d In |Fields|, edited by Hob Vance, 45\u201360. "
        "Dunmere: Larkfield Press, 1990."
    )
    assert (listed.kind, listed.sure) == ("chapter", True)
    assert (listed.fields["page"], listed.fields["publisher"]) == ("45\u201360", "Larkfield Press")
    assert listed.fields["editor"] == [person("Hob", "Vance")]
    swapped = note("Tilda Oren, |The Mill Road| (Larkfield Press: Dunmere, 1987), 4")
    assert not swapped.sure
    after = note("|The Mill Road| by Tilda Oren, 45")
    assert (after.fields, after.locator) == (
        {"title": "The Mill Road", "author": [OREN]},
        {"type": "page", "value": "45"},
    )


def test_a_paper_in_an_archive() -> None:
    found = note("Ada Finch, Diary, Box 4, Folder 12, Finch Papers, Dunmere Archives")
    assert (found.kind, found.sure) == ("archive", False)
    assert found.fields == {
        "author": [person("Ada", "Finch")],
        "title": "Diary",
        "archive_location": "Box 4, Folder 12",
        "archive_collection": "Finch Papers",
        "archive": "Dunmere Archives",
    }


def test_a_church_record() -> None:
    found = note("Minutes of the Larkfield Church Board, May 4, 1950, Box 4, Folder 12")
    assert (found.kind, found.fields["archive_location"]) == ("church_record", "Box 4, Folder 12")
    assert found.fields["title"] == "Minutes of the Larkfield Church Board"


@pytest.mark.parametrize(
    ("words", "fields", "locator"),
    [
        ("Oren, 45.", {"author": [{"family": "Oren"}]}, ("page", "45")),
        ("Oren,45", {"author": [{"family": "Oren"}]}, ("page", "45")),
        ("Oren, pg. 44-45", {"author": [{"family": "Oren"}]}, ("page", "44-45")),
        ("Oren, p.45", {"author": [{"family": "Oren"}]}, ("page", "45")),
        ("Oren 45", {"author": [{"family": "Oren"}]}, ("page", "45")),
        ("Oren, op. cit., 45", {"author": [{"family": "Oren"}]}, ("page", "45")),
        ("Oren, 45: \u201cIt was dry.\u201d", {"author": [{"family": "Oren"}]}, ("page", "45")),
        ("Oren, page xiv", {"author": [{"family": "Oren"}]}, ("page", "xiv")),
        ("Oren, chapter 4", {"author": [{"family": "Oren"}]}, ("chapter", "4")),
        (
            "Oren, |Mill Road|, 45",
            {"author": [{"family": "Oren"}], "title": "Mill Road"},
            ("page", "45"),
        ),
        (
            "Oren, Mill Road, 45",
            {"author": [{"family": "Oren"}], "title": "Mill Road"},
            ("page", "45"),
        ),
        ("\u201cOn Bread,\u201d 30:40", {"title": "On Bread"}, ("time", "30:40")),
        ("On the Road in Winter, 01:20:40", {"title": "On the Road in Winter"}, ("time", None)),
    ],
)
def test_short_notes(words: str, fields: Json, locator: tuple[str, str | None]) -> None:
    found = note(words)
    assert (found.fields, found.is_full, found.sure) == (fields, False, False)
    kind, value = locator
    assert found.locator == {"type": kind, "value": value or "01:20:40"}


@pytest.mark.parametrize(
    "words",
    [
        "He later moved the mill to the other side of the river.",
        "The word \u201cmill\u201d meant a farm in those days.",
        "There were 45 people there, which was more than they had hoped.",
    ],
)
def test_a_sentence_is_no_citation(words: str) -> None:
    assert read(slanted(words)) is None


def test_the_date_and_page_of_a_remark_are_not_those_of_the_source() -> None:
    found = note("Oren, |The Mill Road|, 45. He repeats it in May 1950 on p. 60.")
    assert "issued" not in found.fields
    assert found.locator == {"type": "page", "value": "45"}
    assert found.end < 30


def test_what_sends_to_a_page_of_this_book() -> None:
    for words in ("See page 45.", "see the photo on p. 12", "See more about Hob Vance on page 4"):
        assert sends_to_this_book(words), words
    for words in ("See Oren, page 45", "Oren, page 45", "See Oren, |The Mill Road|, page 4"):
        assert not sends_to_this_book(words), words


def test_the_bible() -> None:
    for words in ("John 3:16", "See Acts 2:38; 1 Cor. 13:4-7 (KJV).", "Ps. 23:1, 4"):
        assert is_only_bible(words), words
    for words in ("Oren, 3:16", "John 3:16 says so of the mill"):
        assert not is_only_bible(words), words


def test_dates_that_cannot_be_told_stay_as_typed() -> None:
    found = note("Hob Vance to Tilda Oren, 5/4/1950")
    assert found.fields["issued"] == {"literal": "5/4/1950"}
    assert note("Hob Vance to Tilda Oren, 5/14/1950").fields["issued"] == day(1950, 5, 14)
    assert note("Hob Vance to Tilda Oren, May 45, 1950").fields["issued"] == {
        "literal": "May 45, 1950"
    }


def test_two_in_one_note() -> None:
    whole = "Oren, 45; Vance, On Bread, 6; \u201cA; B,\u201d 7. See also Quill, 9"
    parts = split(slanted(whole))
    assert [some.words for _, some in parts] == [
        "Oren, 45; ",
        "Vance, On Bread, 6; ",
        "\u201cA; B,\u201d 7. ",
        "See also Quill, 9",
    ]
    assert [whole[at:][:5] for at, _ in parts] == [some.words[:5] for _, some in parts]


def test_an_entry_that_cannot_be_read_is_kept_whole() -> None:
    found = entry("12345 ... 6789")
    assert (found.kind, found.sure) == ("other", False)
    assert read(slanted(" ... "), is_entry=True) is None


@pytest.mark.parametrize(
    "piece",
    [
        "a-",
        "a.",
        "(",
        "\u201c",
        "1, ",
        "p. 1, ",
        "Ann Lee, ",
        " ed. A",
        "12:",
        "x ",
        "; see ",
        "://w",
    ],
)
def test_a_long_note_takes_no_long_time(piece: str) -> None:
    words = (piece * 10_000)[:10_000]
    began = time.perf_counter()
    read(Typed(words))
    read(Typed(words), is_entry=True)
    split(Typed(words))
    is_only_bible(words)
    sends_to_this_book(words)
    assert time.perf_counter() - began < 1


MARLOW = person("Peter", "Marlow")


@pytest.mark.parametrize(
    ("words", "author", "title"),
    [
        (
            "Marlow, Peter. Harbor Lights: A history of the bay (New York: Quill, 2013)",
            MARLOW,
            "Harbor Lights: A history of the bay",
        ),
        (
            "Oak, Jon, Into the Reeds (Ventura, California: Pine Books, 1998)",
            person("Jon", "Oak"),
            "Into the Reeds",
        ),
        (
            "Finch , Jr. Robert S., One Road: The Long Way (Dunmere: Quill, 1991)",
            person("Robert S.", "Finch", "Jr."),
            "One Road: The Long Way",
        ),
        ("Reed, C.J. Low Sun (Dunmere: Quill, 1970)", person("C.J.", "Reed"), "Low Sun"),
        ("Tarn, Peter. Clap the drum!. Quill, 1988.", person("Peter", "Tarn"), "Clap the drum!"),
    ],
)
def test_entries_without_italics(words: str, author: Json, title: str) -> None:
    found = entry(words)
    assert (found.kind, found.fields["author"], found.fields["title"]) == ("book", [author], title)
    assert "publisher" in found.fields


@pytest.mark.parametrize(
    "typed_edition", ["2 ed.", "2nd ed.", "2nd Edition", "Second edition", "2d ed."]
)
def test_one_edition_has_many_forms(typed_edition: str) -> None:
    for words in (
        f"Tarn, Peter. Clap the drum!. {typed_edition} Springs, Florida: Creek House, 1988.",
        f"Tarn, Peter. |Clap the drum!, {typed_edition}| Springs, Florida: Creek House, 1988.",
    ):
        found = entry(words)
        assert (found.fields["edition"], found.fields["title"]) == ("2nd", "Clap the drum!"), words
        assert found.fields["publisher-place"] == "Springs, Florida"


@pytest.mark.parametrize(
    ("words", "title"),
    [
        ("Ivo Quill, _Holy Rain and The Harbor _Blessing (Grand Falls: Tarn, 1999), 3", None),
        ("Ivo Quill, |Holy Rain and The Harbor |Blessing (Grand Falls: Tarn, 1999), 3", None),
        ("Ivo Quill, |Holy Rain and The |Harbor Blessing, 3", None),
        ("Ivo Quill, Holy |Rain and The Harbor Blessing| (Grand Falls: Tarn, 1999), 3", None),
        ("|The Mill Road| by Tilda Oren, 45", "The Mill Road"),
        ("Oren, |The Mill Road |45", "The Mill Road"),
        ("Oren, |The Mill Road |and more, 45", "The Mill Road"),
        ("Oren, |The Mill Road| Larkfield Press, 1987", "The Mill Road"),
    ],
)
def test_a_title_goes_on_to_the_next_sign(words: str, title: str | None) -> None:
    title = title or "Holy Rain and The Harbor Blessing"
    assert note(words).fields["title"] == title


@pytest.mark.parametrize(
    "title",
    [
        "Friday Night",
        "ABC Members Meeting",
        "Friday Evening Video",
        "Sunday Morning Video",
        "40th Anniversary Show",
        "Harbor Celebration",
        "Annual Report",
        "Autumn Conference",
    ],
)
def test_an_event_is_no_person(title: str) -> None:
    for words in (title, f"{title}, 35:00", f"{title} 35:00"):
        assert note(words).fields == {"title": title}, words


def test_a_newspaper_is_not_called_friday() -> None:
    found = note("\u201cLong Wait Ends\u201d \u201dRiver Post, Friday, October 30, 1987, A1.")
    assert (found.kind, found.fields) == (
        "newspaper",
        {
            "title": "Long Wait Ends",
            "container-title": "River Post",
            "issued": day(1987, 10, 30),
        },
    )
    assert found.locator == {"type": "page", "value": "A1"}


def test_a_name_with_magazine_in_it_is_one() -> None:
    found = note("\u201cMoving\u201d, _Harbor Magazine_, Summer 2003")
    assert (found.kind, found.sure) == ("magazine", True)
    piece = note("Celebration 85 Advertisement, _Harbor Magazine_, March/April 1994, page 13")
    assert (piece.kind, piece.fields) == (
        "magazine",
        {
            "title": "Celebration 85 Advertisement",
            "container-title": "Harbor Magazine",
            "issued": {"date-parts": [[1994, 3], [1994, 4]]},
        },
    )


@pytest.mark.parametrize("timed", ["24:00", "01:20:40"])
def test_a_church_with_a_day_and_a_time_is_a_recording(timed: str) -> None:
    for words in ("_Harbor Ministries_", "Harbor Ministries"):
        found = note(f"{words}, May 4, 1980, {timed}")
        assert (found.kind, found.fields["title"]) == ("sermon", "Harbor Ministries")
        assert found.locator == {"type": "time", "value": timed}
    named = note(f"\u201cWalking,\u201d _Harbor Ministries_, May 4, 1980, {timed}")
    assert (named.kind, named.fields) == (
        "sermon",
        {"title": "Walking", "publisher": "Harbor Ministries", "issued": day(1980, 5, 4)},
    )
    assert note("_Harbor Ministries_, May 4, 1980, 24").kind == "magazine"


def test_a_thing_and_who_put_it_out() -> None:
    found = note("Revised Rules, Harbor Ministries, February 25, 2013, p. 2")
    assert found.fields == {
        "title": "Revised Rules",
        "publisher": "Harbor Ministries",
        "issued": day(2013, 2, 25),
    }


def test_verses_that_are_typed_out() -> None:
    for words in (
        "\u201cand what you have heard, entrust to others also.\u201d -ESV",
        '"Be of good cheer" (John 16:33, KJV)',
    ):
        assert is_only_bible(words), words
    for words in ("\u201cBe of good cheer\u201d", "\u201cGood Cheer,\u201d Harbor Magazine"):
        assert not is_only_bible(words), words


def test_sentences_that_send_to_this_book() -> None:
    for words in (
        "You can read more about this on page 130",
        "This section is more fully described on page 115.",
        "Chapter 8 goes into more detail",
        "The mill was moved in 1950. You can read more about this on page 130, with a picture.",
    ):
        assert sends_to_this_book(words), words
    for words in (
        "Marlow, 69. You can read more about this on page 130",
        "You can read more about this in Marlow on page 130",
        "Marlow says so on page 130",
        "Marlow, chapter 8",
    ):
        assert not sends_to_this_book(words), words


def test_a_comma_between_two_names_leaves_the_order_open() -> None:
    assert note("Peter, Marlow, |Harbor Lights| (New York: Quill, 2013), 12").is_open
    assert not note("Marlow, P., |Harbor Lights| (New York: Quill, 2013), 12").is_open
    assert not note("Peter Marlow, |Harbor Lights| (New York: Quill, 2013), 12").is_open
    assert not entry("Marlow, Peter. |Harbor Lights|. New York: Quill, 2013.").is_open


@pytest.mark.parametrize(
    ("place", "said"),
    [
        ("Stone Springs, Florida: Florida", "Stone Springs, Florida"),
        ("Plainfield, N.J.", "Plainfield, N.J"),
    ],
)
def test_an_entry_with_a_title_in_small_letters(place: str, said: str) -> None:
    words = f"Tarn, Peter. Clap your drum!. 2 ed. {place}: Creek House, 1988."
    reading = read(Typed(words), is_entry=True)
    assert reading is not None
    assert reading.kind == "book"
    assert reading.fields == {
        "author": [{"family": "Tarn", "given": "Peter"}],
        "title": "Clap your drum!",
        "edition": "2nd",
        "publisher-place": said,
        "publisher": "Creek House",
        "issued": {"date-parts": [[1988]]},
    }
