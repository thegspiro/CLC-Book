"""Sources from Zotero's CSL JSON, and back into it."""

import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from clcbook.models import Source
from clcbook.sources import zotero
from clcbook.sources.fields import KINDS, NAMES, NOTE_LENGTH, TEXTS, clean

Json = dict[str, Any]
ITEM_TS = Path(__file__).parents[3] / "citations/src/item.ts"
ANN = {"family": "Doe", "given": "Ann"}


def item(**more: Any) -> Json:
    """An item as Zotero writes it. `event_place` stands for `event-place`."""
    named = {name.replace("_", "-"): value for name, value in more.items()}
    return {"id": "http://zotero.org/users/1/items/AB", "type": "book", "title": "Rivers"} | named


def fields_of(given: object, *left_out: str) -> Json:
    """What is kept of it, when nothing but these is left out."""
    read = zotero.read(given)
    assert read.content is not None
    assert read.left_out == list(left_out)
    # What is read can be stored as it is.
    assert clean(read.content.kind, read.content.fields) == read.content.fields
    return read.content.fields


def source(source_id: int = 1, **values: Any) -> Source:
    given = {"kind": "book", "fields": {"title": "Rivers"}, "note": "", "always_listed": False}
    return Source(id=source_id, **(given | {"removed_at": None} | values))


# --- kinds


@pytest.mark.parametrize(
    ("csl", "kind", "genre"),
    [
        ("book", "book", None),
        ("chapter", "chapter", None),
        ("entry", "chapter", None),
        ("entry-dictionary", "chapter", None),
        ("entry-encyclopedia", "chapter", None),
        ("paper-conference", "chapter", None),
        ("article-journal", "journal", None),
        ("article-magazine", "magazine", None),
        ("article-newspaper", "newspaper", None),
        ("personal_communication", "letter", None),
        ("speech", "sermon", None),
        ("interview", "interview", None),
        ("manuscript", "archive", None),
        ("webpage", "website", None),
        ("post", "website", None),
        ("post-weblog", "website", None),
        ("document", "other", None),
        ("thesis", "other", "thesis"),
        ("report", "other", "report"),
        ("pamphlet", "other", "pamphlet"),
        ("motion_picture", "other", "motion picture"),
        ("review-book", "other", "book review"),
        ("scroll", "other", "scroll"),
        ("half \ud83d", "other", "half"),
        ("", "other", None),
        (None, "other", None),
        (["book"], "other", None),
    ],
)
def test_the_kind(csl: object, kind: str, genre: str | None) -> None:
    content = zotero.read(item(type=csl)).content
    assert content is not None
    assert (content.kind, content.fields.get("genre")) == (kind, genre)
    content = zotero.read(item(type=csl, genre="Of my own")).content
    assert content is not None
    assert (content.kind, content.fields["genre"]) == (kind, "Of my own")


def test_an_item_with_no_type() -> None:
    content = zotero.read({"title": "Rivers"}).content
    assert content is not None
    assert (content.kind, content.fields) == ("other", {"title": "Rivers"})


# --- texts


def test_what_a_source_does_not_have_is_not_spoken_of() -> None:
    given = item(abstract="Long", language="en", ISSN="1", director=[ANN], shortTitle="R", x={})
    assert fields_of(given) == {"title": "Rivers"}


def test_every_field() -> None:
    full: Json = {name: f"some {name}" for name in TEXTS} | {"URL": "https://example.org/a"}
    full |= {name: [ANN] for name in NAMES}
    full |= {"issued": {"date-parts": [[1987, 6, 14]]}, "accessed": {"date-parts": [[2020]]}}
    assert fields_of(full | {"type": "speech"}) == full


@pytest.mark.parametrize(
    ("typed", "kept"),
    [
        ("On <i>Rivers</i> and <b>Lakes</b>", "On Rivers and Lakes"),
        ('<span class="nocase">von</span> 1<sup>st</sup> H<sub>2</sub>O', "von 1st H2O"),
        ('<span style="font-variant:small-caps;">Lord</span> <sc>God</sc>', "Lord God"),
        ("a < b", "a < b"),
        ("a <b and c> d", "a <b and c> d"),
        ("<ideas> & <spanish>", "<ideas> & <spanish>"),
        ('<SPAN CLASS="nocase" lang="de">von</SPAN> <I >a</i >', "von a"),
        ("<i>a <b>b <i>c</i></i> d</b>", "a b c d"),
        # Half of a pair is a sign of the title.
        ("What <b> means, and </i>", "What <b> means, and </i>"),
        ("What <b> <i>means</i>", "What <b> means"),
        ("one\ntwo\r\n  three\tfour", "one two three four"),
        ("  Rivers \n", "Rivers"),
        ("two  spaces\u00a0stay", "two  spaces\u00a0stay"),
        (1984, "1984"),
        (12.5, "12.5"),
    ],
)
def test_a_text(typed: object, kept: str) -> None:
    assert fields_of(item(title=typed)) == {"title": kept}
    assert fields_of(item(container_title=typed))["container-title"] == kept


def test_a_number_for_a_text() -> None:
    assert fields_of(item(volume=12, issue=0)) == {"title": "Rivers", "volume": "12", "issue": "0"}


@pytest.mark.parametrize(
    "wrong",
    [
        *("x" * 2_001, "\ud83d", ["x"], {"a": 1}, True, float("nan")),
        pytest.param(10**5_000, id="thousands of digits"),
    ],
)
def test_a_text_that_no_source_can_hold(wrong: object) -> None:
    assert fields_of(item(publisher=wrong), "publisher") == {"title": "Rivers"}


@pytest.mark.parametrize("sign", ["\0", "\x1f", "\ud83d"])
def test_the_words_around_what_is_no_text_stay(sign: str) -> None:
    assert fields_of({"title": f"The {sign}Riv{sign}ers{sign}"}, "title") == {"title": "The Rivers"}
    assert fields_of(item(title=f"<{sign}i>Rivers</i>"), "title") == {"title": "Rivers"}
    author = [{"family": f"Do{sign}e", "given": "Ann"}]
    assert fields_of(item(author=author), "author")["author"] == [ANN]
    issued = {"literal": f"in{sign} spring"}
    assert fields_of(item(issued=issued), "issued")["issued"] == {"literal": "in spring"}


@pytest.mark.parametrize("empty", [None, "", "  ", "<i></i>", [], {}])
def test_what_is_empty_is_not_left_out(empty: object) -> None:
    given = item(publisher=empty, author=empty or None, issued=empty or None)
    if isinstance(empty, str) and empty:
        given |= {"author": None, "issued": None}
    assert fields_of(given) == {"title": "Rivers"}


def test_the_longest_text_is_measured_without_its_tags() -> None:
    assert fields_of(item(title=f"<i>{'x' * 2_000}</i>")) == {"title": "x" * 2_000}


@pytest.mark.parametrize(
    "wrong", ["www.example.org", "ftp://example.org", "https://a b", "http://"]
)
def test_an_address_that_leads_nowhere(wrong: str) -> None:
    assert fields_of(item(URL=wrong), "URL") == {"title": "Rivers"}


def test_an_address_and_a_doi_are_not_changed() -> None:
    kept = {"URL": "https://example.org/a<i>b</i>", "DOI": "10.1000/(x)1<1:a>2<b>3"}
    assert fields_of(item(**kept)) == {"title": "Rivers"} | kept


def test_the_older_name_for_an_event() -> None:
    assert fields_of(item(event="Spring Meeting"))["event-title"] == "Spring Meeting"
    both = item(event="Old", event_title="New")
    assert fields_of(both)["event-title"] == "New"
    assert fields_of(item(event=["x"]), "event-title") == {"title": "Rivers"}


def test_the_place_of_a_book_is_kept_once() -> None:
    # Zotero writes the one place of a book under both names.
    places = {"publisher-place": "Rivertown", "event-place": "Rivertown"}
    assert fields_of(item(**places)) == {"title": "Rivers", "publisher-place": "Rivertown"}
    other = places | {"event-place": "Laketown"}
    assert fields_of(item(**other)) == {"title": "Rivers"} | other
    # Where a sermon was preached is what is printed of it.
    assert fields_of(item(type="speech", **places)) == {"title": "Rivers"} | places


# --- names


def test_names() -> None:
    people: list[Json] = [
        ANN,
        {"literal": "The River Society"},
        {"family": "Plato"},
        {"family": "Berg", "given": "Jo", "non-dropping-particle": "van der", "suffix": "Jr."},
        {"family": "Roe", "given": "Al\nBo", "dropping-particle": "de", "parse-names": False},
    ]
    kept = [*people[:4], {"family": "Roe", "given": "Al Bo", "dropping-particle": "de"}]
    assert fields_of(item(author=people)) == {"title": "Rivers", "author": kept}


def test_a_name_that_is_empty_is_passed_over() -> None:
    given = item(author=[{"family": "", "given": ""}, {}, ANN, {"literal": None}], editor=[{}])
    assert fields_of(given) == {"title": "Rivers", "author": [ANN]}


def test_a_name_with_both_is_that_of_a_person() -> None:
    for same in ("Ann Doe", "DOE, Ann"):
        assert fields_of(item(author=[ANN | {"literal": same}]))["author"] == [ANN]
    more = ANN | {"literal": "Ann Doe of Rivertown"}
    assert fields_of(item(author=[more]), "author")["author"] == [ANN]
    more = {"literal": "The River Society", "suffix": "Jr."}
    assert fields_of(item(author=[more]), "author")["author"] == [{"literal": "The River Society"}]


def test_a_name_with_tags() -> None:
    author = [{"family": "<i>Doe</i>", "given": '<span class="x">Ann</span>'}]
    assert fields_of(item(author=author))["author"] == [ANN]


@pytest.mark.parametrize(
    "suffix",
    ["Jr.", "Jr", "jr.", "Sr.", "Junior", "II", "III", "IV", "V", "VIII.", "3rd", "Esq."],
)
def test_a_suffix_in_the_given_name(suffix: str) -> None:
    # Zotero has no place of its own for it.
    apart = [{"family": "Roe", "given": "Al B.", "suffix": suffix}]
    for given in (f"Al B., {suffix}", f"Al B. ,{suffix}"):
        assert fields_of(item(author=[{"family": "Roe", "given": given}]))["author"] == apart
    alone = [{"family": "Roe", "suffix": suffix}]
    assert fields_of(item(author=[{"family": f"Roe, {suffix}"}]))["author"] == alone


@pytest.mark.parametrize(
    "name",
    [
        {"family": "Roe", "given": "Al, Bo"},
        {"family": "Roe", "given": "Al, Vi"},
        {"family": "Roe", "given": "Al Jr."},
        {"family": "Roe", "given": ", Jr."},
        {"family": "Roe, Jr.", "given": "Al"},
        {"family": "Roe", "given": "Al, Jr.", "suffix": "II"},
        {"family": "van der Berg", "given": "Jo"},
        {"literal": "Roe, Jr."},
    ],
)
def test_what_is_no_suffix(name: Json) -> None:
    assert fields_of(item(author=[name]))["author"] == [name]


@pytest.mark.parametrize("wrong", ["Ann Doe", 7, None, {"suffix": "Jr."}, {"family": ["x"]}])
def test_a_name_that_is_none(wrong: object) -> None:
    assert fields_of(item(author=[wrong, ANN]), "author")["author"] == [ANN]
    assert fields_of(item(author=[wrong]), "author") == {"title": "Rivers"}


def test_names_that_are_no_list() -> None:
    assert fields_of(item(author=ANN, editor="Ann"), "author", "editor") == {"title": "Rivers"}


def test_more_names_than_a_source_holds() -> None:
    people = [{"literal": f"Person {number}"} for number in range(101)]
    assert fields_of(item(author=people), "author")["author"] == people[:100]
    kept = fields_of(
        item(author=people[:99], editor=people[:2], recipient=[ANN]), "editor", "recipient"
    )
    assert (len(kept["author"]), kept["editor"], "recipient" in kept) == (99, people[:1], False)


# --- dates


@pytest.mark.parametrize(
    ("typed", "kept"),
    [
        ({"date-parts": [["2013", 1, "02"]]}, {"date-parts": [[2013, 1, 2]]}),
        ({"date-parts": [[2013, 0, 0]]}, {"date-parts": [[2013]]}),
        ({"date-parts": [["2013", None, ""]]}, {"date-parts": [[2013]]}),
        ({"date-parts": [[1998, 5], [1999]]}, {"date-parts": [[1998, 5], [1999]]}),
        ({"date-parts": [[1998]], "season": 1}, {"date-parts": [[1998]], "season": 1}),
        ({"date-parts": [[1998]], "season": "2"}, {"date-parts": [[1998]], "season": 2}),
        ({"date-parts": [[1998]], "season": "Fall"}, {"date-parts": [[1998]], "season": 3}),
        ({"date-parts": [[1998]], "season": "autumn "}, {"date-parts": [[1998]], "season": 3}),
        ({"date-parts": [[1998]], "season": "Winter"}, {"date-parts": [[1998]], "season": 4}),
        ({"date-parts": [[1998]], "season": ""}, {"date-parts": [[1998]]}),
        ({"date-parts": [[1998]], "circa": True}, {"date-parts": [[1998]], "circa": True}),
        ({"date-parts": [[1998]], "circa": 1}, {"date-parts": [[1998]], "circa": True}),
        ({"date-parts": [[1998]], "circa": 0}, {"date-parts": [[1998]]}),
        ({"date-parts": [[1998]], "literal": "1998"}, {"date-parts": [[1998]]}),
        ({"date-parts": [["1998"]], "season": "circa"}, {"date-parts": [[1998]], "circa": True}),
        ({"date-parts": [["1998"]], "season": "ca"}, {"date-parts": [[1998]], "circa": True}),
        ({"date-parts": [["1998"]], "season": "c."}, {"date-parts": [[1998]], "circa": True}),
        ({"date-parts": [["1998"]], "season": "About"}, {"date-parts": [[1998]], "circa": True}),
        ({"date-parts": [["1998"]], "season": "around"}, {"date-parts": [[1998]], "circa": True}),
        ({"date-parts": [["1998"]], "season": "2004"}, {"date-parts": [[1998], [2004]]}),
        ({"date-parts": [["1998", 5]], "season": "-2004"}, {"date-parts": [[1998, 5], [2004]]}),
        ({"date-parts": [["1998"]], "season": "to 2004"}, {"date-parts": [[1998], [2004]]}),
        (
            {"date-parts": [["1998"]], "season": "ca. Spring -2004"},
            {"date-parts": [[1998], [2004]], "season": 1, "circa": True},
        ),
        (
            {"date-parts": [[2013]], "literal": "Spring 2013"},
            {"date-parts": [[2013]], "season": 1},
        ),
        (
            {"date-parts": [[2013]], "season": "Spring", "literal": "spring 2013"},
            {"date-parts": [[2013]], "season": 1},
        ),
        ({"date-parts": [[2013]], "raw": "ca. 2013"}, {"date-parts": [[2013]], "circa": True}),
        ({"date-parts": [[2013, 5, 6]], "literal": "May 6, 2013"}, {"date-parts": [[2013, 5, 6]]}),
        ({"date-parts": [[2013, 5, 6]], "raw": "2013-05-06"}, {"date-parts": [[2013, 5, 6]]}),
        ({"literal": "about 1998", "circa": True}, {"literal": "about 1998"}),
        ({"date-parts": [[-44]]}, {"literal": "44 BC"}),
        ({"date-parts": [["-44", 3, 15]]}, {"literal": "March 15, 44 BC"}),
        ({"date-parts": [[-44, 3]], "circa": True}, {"literal": "about March 44 BC"}),
        ({"date-parts": [[-44]], "season": 1}, {"literal": "Spring 44 BC"}),
        ({"date-parts": [[-44], [14]]}, {"literal": "44 BC to AD 14"}),
        ({"date-parts": [["44"]], "season": "B.C."}, {"literal": "44 BC"}),
        ({"date-parts": [[44]], "literal": "44 BCE"}, {"literal": "44 BC"}),
        ({"date-parts": [[14]], "season": "AD"}, {"date-parts": [[14]]}),
        ({"date-parts": [[14]], "season": "C.E."}, {"date-parts": [[14]]}),
        ({"literal": " in the\nspring "}, {"literal": "in the spring"}),
        ({"date-parts": [[]], "literal": "undated"}, {"literal": "undated"}),
        ({"raw": "2013"}, {"date-parts": [[2013]]}),
        ({"raw": "2013-05-06"}, {"date-parts": [[2013, 5, 6]]}),
        ({"raw": "2013-05/2014-01"}, {"date-parts": [[2013, 5], [2014, 1]]}),
        ({"raw": "2013", "circa": True}, {"date-parts": [[2013]], "circa": True}),
        ({"raw": "2013-02-30"}, {"literal": "2013-02-30"}),
        ({"raw": "after the flood"}, {"literal": "after the flood"}),
        ("2013-05", {"date-parts": [[2013, 5]]}),
        (2013, {"date-parts": [[2013]]}),
    ],
)
def test_a_date(typed: object, kept: Json) -> None:
    assert fields_of(item(issued=typed)) == {"title": "Rivers", "issued": kept}
    assert fields_of(item(accessed=typed)) == {"title": "Rivers", "accessed": kept}


@pytest.mark.parametrize("empty", [{}, {"date-parts": [[]]}, {"date-parts": []}, {"literal": ""}])
def test_an_open_date(empty: Json) -> None:
    assert fields_of(item(issued=empty)) == {"title": "Rivers"}


@pytest.mark.parametrize(
    "wrong",
    [
        {"date-parts": [["long ago"]]},
        {"date-parts": [[0, 5]]},
        {"date-parts": [[-(10**9)]]},
        {"date-parts": [[True]]},
        {"date-parts": [[None, 5]]},
        {"date-parts": [["9" * 5_000]]},
        {"date-parts": [[], [1980]]},
        {"date-parts": 1987},
        {"date-parts": [1987]},
        {"literal": ["x"]},
        {"season": 2},
        [[1987]],
        True,
    ],
)
def test_a_date_that_is_none(wrong: object) -> None:
    assert fields_of(item(issued=wrong), "issued") == {"title": "Rivers"}


@pytest.mark.parametrize(
    ("typed", "kept"),
    [
        ({"date-parts": [[1998]], "season": "Lent"}, {"date-parts": [[1998]]}),
        ({"date-parts": [[1998]], "season": 5}, {"date-parts": [[1998]]}),
        ({"date-parts": [[1998]], "season": ["x"]}, {"date-parts": [[1998]]}),
        ({"date-parts": [[1998]], "season": "1997"}, {"date-parts": [[1998]]}),
        ({"date-parts": [[1998], [1999]], "season": "2004"}, {"date-parts": [[1998], [1999]]}),
        ({"date-parts": [[1998, 5]], "season": "reprinted 2004"}, {"date-parts": [[1998, 5]]}),
        ({"date-parts": [[1998]], "season": "before"}, {"date-parts": [[1998]]}),
        ({"date-parts": [[1998]], "literal": "1998?"}, {"date-parts": [[1998]]}),
        (
            {"date-parts": [[1998]], "literal": "Lent, about 1998"},
            {"date-parts": [[1998]], "circa": True},
        ),
        ({"date-parts": [[1998]], "literal": ["x"]}, {"date-parts": [[1998]]}),
        ({"date-parts": [[1987, 2, 30]]}, {"date-parts": [[1987, 2]]}),
        ({"date-parts": [[1987, 13]]}, {"date-parts": [[1987]]}),
        ({"date-parts": [[1987, 1, 1, 1]]}, {"date-parts": [[1987, 1, 1]]}),
        ({"date-parts": [[1990], [1980]]}, {"date-parts": [[1990]]}),
        ({"date-parts": [[1990], ["later"]]}, {"date-parts": [[1990]]}),
        ({"date-parts": [[1], [2], [3]]}, {"date-parts": [[1], [2]]}),
        ({"date-parts": [[1998], []]}, {"date-parts": [[1998]]}),
        ({"date-parts": [[1998], [0, 0, 0]]}, {"date-parts": [[1998]]}),
        ({"date-parts": [[1998, 2, 30]], "literal": "undated"}, {"literal": "undated"}),
        ({"literal": "undated", "circa": True}, {"literal": "undated"}),
        ({"literal": "undated", "season": "Lent"}, {"literal": "undated"}),
    ],
)
def test_a_date_of_which_a_part_is_kept(typed: Json, kept: Json) -> None:
    assert fields_of(item(issued=typed), "issued") == {"title": "Rivers", "issued": kept}


# --- the note


def test_the_note() -> None:
    note = " two\n\n\tlines with <i>signs</i> \r\n"
    read = zotero.read(item(note=note))
    assert read.content is not None
    assert (read.content.note, read.content.always_listed) == (note, False)
    read = zotero.read(item(note=12))
    assert read.content is not None
    assert read.content.note == "12"


def test_the_words_around_what_is_no_text_stay_in_the_note() -> None:
    read = zotero.read(item(note="a\0b \ud83d\n\x1f"))
    assert read.content is not None
    assert (read.content.note, read.left_out) == ("ab \n\x1f", ["note"])


@pytest.mark.parametrize("wrong", ["x" * (NOTE_LENGTH + 1), ["x"]])
def test_a_note_that_no_source_can_hold(wrong: object) -> None:
    read = zotero.read(item(note=wrong))
    assert read.content is not None
    assert (read.content.note, read.left_out) == ("", ["note"])


# --- what cannot be found, and what it is called


@pytest.mark.parametrize("given", [None, "Rivers", 7, [], [item()], {}, {"type": "book"}])
def test_what_is_no_item(given: object) -> None:
    assert zotero.read(given) == zotero.Read(None, None, "", [])


@pytest.mark.parametrize(
    ("given", "title", "left_out"),
    [
        ({"publisher": "River Press"}, "River Press", []),
        ({"title": "x" * 3_000}, "x" * 200, ["title"]),
        ({"publisher": "a\0 <i>b</i>\nc \ud83d"}, "a b c", ["publisher"]),
        ({"title-short": "Rivers", "publisher": "River Press"}, "Rivers", []),
        ({"URL": "www.example.org"}, "www.example.org", ["URL"]),
        ({"title": ["x"], "volume": 3}, "3", ["title"]),
    ],
)
def test_what_nothing_could_find(given: Json, title: str, left_out: list[str]) -> None:
    assert zotero.read(given) == zotero.Read(None, None, title, left_out)


def test_what_one_that_can_be_found_is_called() -> None:
    assert zotero.read(item()).title == "Rivers"
    assert zotero.read(item(title="x" * 3_000, author=[ANN])).title == "x" * 200
    assert zotero.read({"author": [ANN], "publisher": "River Press"}).title == "Ann Doe"
    assert zotero.read({"author": [{"literal": "x" * 300}]}).title == "x" * 200


ODD: list[Any] = [None, True, 0, -1, 1.5, float("inf"), "", "\ud83d", "\0", [], [[]], [[[]]], {}]
ODD += [[None], [{}], [{"family": {}}], {"date-parts": [[{}]]}, {"date-parts": [None]}]
ODD += [{"date-parts": [[1998]], "season": []}, {"date-parts": [[1998]], "raw": 7}]
ODD += [{"literal": {"a": 1}}, {"raw": "9999-99/0000"}, {"circa": []}, {1: 2}]


@pytest.mark.parametrize("value", ODD, ids=repr)
def test_nothing_makes_it_fail(value: Any) -> None:
    names = (*TEXTS, *NAMES, "issued", "accessed", "event", "note", "type", "title-short")
    for name in names:
        read = zotero.read(item() | {name: value})
        json.dumps([read.title, read.left_out], ensure_ascii=False).encode()
        if read.content is not None:
            assert clean(read.content.kind, read.content.fields) == read.content.fields
    zotero.read(dict.fromkeys(names, value))


# --- the key


def test_the_key_is_made_from_what_it_says() -> None:
    whole = item(author=[ANN], issued={"date-parts": [["2013", 1]]}, note="mine", language="en")
    key = zotero.read(whole).key
    assert key is not None
    assert re.fullmatch(r"[a-z0-9]{12}", key)
    turned = dict(reversed(whole.items())) | {"id": 7, "language": "de"}
    turned["author"] = [dict(reversed(ANN.items()))]
    turned["issued"] = {"date-parts": [[2013, 1]]}
    assert zotero.read(turned).key == key
    for change in ({"title": "Lakes"}, {"note": "other"}, {"type": "chapter"}, {"volume": 1}):
        assert zotero.read(whole | change).key != key


# --- to Zotero


def types() -> dict[str, str]:
    """The types that the footnotes use, from the file that says them."""
    found = re.search(r"const TYPES[^{]*\{(.*?)\}", ITEM_TS.read_text(encoding="utf-8"), re.S)
    assert found is not None
    return dict(re.findall(r'(\w+): "([\w-]+)"', found[1]))


def test_the_types_are_those_of_the_footnotes() -> None:
    assert {kind: zotero.to_items([source(kind=kind)])[0]["type"] for kind in KINDS} == types()


@pytest.mark.parametrize("kind", KINDS)
def test_there_and_back(kind: str) -> None:
    """All comes back as it was but the particles of a name: see below."""
    full: Json = {name: f"some {name}, a < b" for name in TEXTS} | {"URL": "https://example.org/a"}
    full |= {name: [ANN, {"given": "Al"}, {"literal": "A Group"}] for name in NAMES}
    full["author"] = [ANN | {"suffix": "Jr."}, {"family": "Roe", "suffix": "III"}]
    full["author"] += [{"given": "Al", "suffix": "II"}]
    full["issued"] = {"date-parts": [[1998, 5], [1999]], "season": 1, "circa": True}
    full["accessed"] = {"literal": "1998"}
    for fields in (full, {"title": "Rivers"}, {"author": [ANN]}):
        (sent,) = zotero.to_items([source(kind=kind, fields=fields, note=" a\nb ")])
        read = zotero.read(json.loads(json.dumps(sent)))
        assert read.content is not None
        assert (read.content.fields, read.content.note, read.left_out) == (fields, " a\nb ", [])
        # Only these are the same type to Zotero as another kind.
        assert read.content.kind == ("other" if kind == "church_record" else kind)


@pytest.mark.parametrize(
    ("name", "sent", "again"),
    [
        (
            {"family": "Berg", "given": "Jo", "non-dropping-particle": "van der", "suffix": "Jr."},
            {"family": "van der Berg", "given": "Jo, Jr."},
            {"family": "van der Berg", "given": "Jo", "suffix": "Jr."},
        ),
        (
            {"family": "Roe", "dropping-particle": "de", "non-dropping-particle": "la"},
            {"family": "de la Roe"},
            {"family": "de la Roe"},
        ),
        # A suffix that is none of the usual ones stays where Zotero has it.
        (
            ANN | {"suffix": "of Eden"},
            ANN | {"given": "Ann, of Eden"},
            ANN | {"given": "Ann, of Eden"},
        ),
        ({"family": "Roe", "suffix": "Jr."}, {"family": "Roe, Jr."}, None),
        ({"given": "Al", "suffix": "II"}, {"given": "Al, II"}, None),
        ({"literal": "A Group"}, {"literal": "A Group"}, None),
    ],
)
def test_a_name_as_zotero_holds_it(name: Json, sent: Json, again: Json | None) -> None:
    """It reads only `family` and `given`, or `literal`."""
    fields = {"title": "Rivers", "editor": [name]}
    (made,) = zotero.to_items([source(fields=fields)])
    assert made["editor"] == [sent]
    assert fields["editor"] == [name]
    kept = fields_of(made)
    # Which words of a family name are particles is not guessed. All else comes back as it was.
    assert kept["editor"] == [again or name]
    if name.get("suffix") != "of Eden":
        assert zotero.known_by(kept) == zotero.known_by(fields)


def test_an_item() -> None:
    issued = {"date-parts": [[1998], [1999]], "season": 3, "circa": True}
    fields = {"title": "Rivers", "issued": issued}
    given = [source(7, kind="journal", fields=fields, note="mine"), source(9)]
    # The season in words, as Zotero writes it.
    assert zotero.to_items(given) == [
        {
            "id": "7",
            "type": "article-journal",
            "title": "Rivers",
            "issued": issued | {"season": "Autumn"},
            "note": "mine",
        },
        {"id": "9", "type": "book", "title": "Rivers"},
    ]
    assert fields["issued"] == {"date-parts": [[1998], [1999]], "season": 3, "circa": True}


def test_one_that_was_removed_is_left_out() -> None:
    assert zotero.to_items([source(removed_at=datetime.now(UTC))]) == []


def test_the_file() -> None:
    file = zotero.written(source(number, fields={"title": "Flüsse"}) for number in (1, 2))
    assert file.startswith(b'[\n\t{\n\t\t"id": "1",\n')
    assert '"title": "Flüsse"'.encode() in file
    assert [found["id"] for found in json.loads(file)] == ["1", "2"]
    assert zotero.written([]) == b"[]"


# --- the same source


@pytest.mark.parametrize(
    "other",
    [
        {"title": "the RIVERS, of Eden!"},
        {"title": "The Rivers of Éden"},
        {"author": [{"literal": "Ann Doe"}, {"family": "Roe"}]},
        {"author": [{"family": "DOE", "given": "Ann"}]},
        {"issued": {"date-parts": [[1998, 5]], "circa": True}},
        {"issued": {"literal": "about 1998"}},
        {"publisher": "River Press"},
    ],
)
def test_alike(other: Json) -> None:
    fields = {
        "title": "The Rivers of Eden",
        "author": [ANN],
        "issued": {"date-parts": [[1998]]},
    }
    assert zotero.known_by(fields) is not None
    assert zotero.known_by(fields | other) == zotero.known_by(fields)


def test_not_alike() -> None:
    fields = {"title": "Rivers", "author": [ANN], "issued": {"date-parts": [[1998]]}}
    others: list[Json] = [
        {},
        {"title": "Rivers 2"},
        {"author": [{"family": "Doe", "given": "Bob"}]},
        {"issued": {"date-parts": [[1999]]}},
        {"author": []},
        {"issued": None},
    ]
    found = [zotero.known_by(fields | other) for other in others]
    assert len(set(found)) == len(found)


def test_alike_without_a_title() -> None:
    issued = {"date-parts": [[1952, 11, 3]]}
    letter = {"author": [ANN], "recipient": [{"family": "Roe", "given": "Al"}], "issued": issued}
    known = zotero.known_by(letter)
    assert known is not None
    same: list[Json] = [
        {"recipient": [{"literal": "AL ROE"}, ANN]},
        {"archive": "River Library", "genre": "Letter"},
        {"issued": issued | {"season": None}},
    ]
    assert [zotero.known_by(letter | other) for other in same] == [known] * 3
    others: list[Json] = [
        {"author": [{"family": "Poe"}]},
        {"recipient": [ANN]},
        {"recipient": []},
        {"recipient": [], "interviewer": [ANN]},
        {"issued": {"date-parts": [[1952, 11]]}},
        {"issued": issued | {"circa": True}},
        {"issued": {"literal": "November 1952"}},
        {"title": "A Letter"},
    ]
    found = [known, *(zotero.known_by(letter | other) for other in others)]
    assert None not in found
    assert len(set(found)) == len(found)


def test_what_cannot_be_known_by_anything() -> None:
    lone: list[Json] = [
        {"title": "???"},
        {"author": [ANN]},
        {"issued": {"date-parts": [[1998]]}, "container-title": "The River"},
    ]
    assert [zotero.known_by(fields) for fields in lone] == [None] * 3
