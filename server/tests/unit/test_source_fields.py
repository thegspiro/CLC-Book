"""What a source may hold."""

from typing import Any

import pytest

from clcbook.sources.fields import KINDS, NAMES, TEXTS, FieldsError, clean

Json = dict[str, Any]
TITLE = {"title": "A History of Rivers"}


def date(*parts: list[int], **more: Any) -> Json:
    return {"date-parts": list(parts), **more}


def refused(fields: object, kind: str = "book") -> None:
    with pytest.raises(FieldsError):
        clean(kind, fields)


@pytest.mark.parametrize("kind", KINDS)
def test_every_kind_takes_every_field(kind: str) -> None:
    full: Json = {name: f"some {name}" for name in TEXTS} | {"URL": "https://example.org/a?b=c#d"}
    full |= {name: [{"family": "Doe", "given": "Ann"}] for name in NAMES}
    full |= {"issued": date([1987, 6, 14]), "accessed": date([2020])}
    assert clean(kind, full) == full


def test_the_kinds_are_those_agreed() -> None:
    assert set(KINDS) == {
        *("book", "chapter", "journal", "magazine", "newspaper", "letter", "sermon"),
        *("interview", "church_record", "archive", "website", "other"),
    }


@pytest.mark.parametrize("kind", ["", "Book", "article-journal", "book "])
def test_an_unknown_kind_is_refused(kind: str) -> None:
    refused(TITLE, kind)


@pytest.mark.parametrize("fields", [None, [], "title", 1, {"titel": "x"}, TITLE | {"note": "x"}])
def test_an_unknown_field_or_shape_is_refused(fields: object) -> None:
    refused(fields)


def test_it_is_trimmed_and_what_is_empty_is_dropped() -> None:
    given = {
        "title": "  A  History\u00a0\n",
        "volume": "   ",
        "issue": None,
        "author": [
            {"family": " Doe ", "given": "", "suffix": None},
            {"family": " ", "given": ""},
            {},
            {"literal": " A Group "},
        ],
        "editor": [{"literal": ""}],
        "translator": [],
        "issued": {"date-parts": [[1987]], "season": None, "circa": False},
        "accessed": {"literal": " "},
    }
    before = repr(given)
    assert clean("book", given) == {
        "title": "A  History",
        "author": [{"family": "Doe"}, {"literal": "A Group"}],
        "issued": {"date-parts": [[1987]]},
    }
    assert repr(given) == before  # and what was given is left alone


@pytest.mark.parametrize("empty", [{}, {"date-parts": []}, {"date-parts": [[]]}, None])
def test_an_empty_date_is_dropped(empty: object) -> None:
    assert clean("book", TITLE | {"issued": empty}) == TITLE


@pytest.mark.parametrize("words", ["Ἐν ἀρχῇ", "שָׁלוֹם", "<i>a</i> & \"b\" 'c'", "👩‍💻", "a\u2028b"])
def test_words_stay_as_typed(words: str) -> None:
    assert clean("book", {"title": words}) == {"title": words}


@pytest.mark.parametrize(
    "words", ["a\0b", "a\nb", "a\tb", "a\x7fb", "a\x85b", "a\ud83d", "\udc00b"]
)
def test_control_characters_and_half_ones_are_refused(words: str) -> None:
    refused({"title": words})
    refused({"author": [{"family": words}]})
    refused({"author": [{"literal": words}]})
    refused(TITLE | {"issued": {"literal": words}})


def test_the_longest_text() -> None:
    longest = "😀" * 2000
    assert clean("book", {"title": f" {longest} "}) == {"title": longest}
    refused({"title": longest + "x"})
    refused({"author": [{"given": longest + "x"}]})
    refused(TITLE | {"issued": {"literal": longest + "x"}})


@pytest.mark.parametrize("value", [1, True, ["x"], {"a": "b"}])
def test_a_text_that_is_none_is_refused(value: object) -> None:
    refused(TITLE | {"volume": value})
    refused({"author": [{"family": value}]})
    refused(TITLE | {"issued": {"literal": value}})


def test_the_most_names_are_100_in_all() -> None:
    one = {"family": "Doe"}
    most = {"author": [one] * 60, "editor": [one] * 40}
    assert clean("book", most) == most
    refused(most | {"translator": [one]})
    refused({"author": [one] * 101})


def test_names() -> None:
    whole = {
        "family": "Beeld",
        "given": "Jo",
        "suffix": "Jr.",
        "non-dropping-particle": "van",
        "dropping-particle": "de",
    }
    assert clean("letter", {"recipient": [whole]}) == {"recipient": [whole]}


@pytest.mark.parametrize(
    "name",
    [
        {"suffix": "Jr."},
        {"non-dropping-particle": "van"},
        {"literal": "A Group", "family": "Doe"},
        {"family": "Doe", "middle": "X"},
        {"family": "Doe", "literal": "A Group", "given": "Ann"},
        "Ann Doe",
        None,
    ],
)
def test_a_name_that_is_none_is_refused(name: object) -> None:
    refused(TITLE | {"author": [name]})


@pytest.mark.parametrize("names", [{"family": "Doe"}, "Ann Doe", 5])
def test_names_are_a_list(names: object) -> None:
    refused(TITLE | {"author": names})


@pytest.mark.parametrize(
    "value",
    [
        date([1]),
        date([9999, 12, 31]),
        date([2000, 2, 29]),
        date([1987, 6]),
        date([1987], season=1),
        date([1987], season=4, circa=True),
        date([1998], [2001]),
        date([1998, 5], [1998, 6]),
        date([1998, 5, 1], [1998, 5, 1]),
        date([1998, 5], [1998]),  # the year goes on after May
        date([1998], [1998, 5]),
        date([1998, 5, 30], [1998, 5]),
        {"literal": "sometime in the war"},
    ],
)
def test_dates(value: Json) -> None:
    assert clean("book", TITLE | {"issued": value}) == TITLE | {"issued": value}


@pytest.mark.parametrize(
    "value",
    [
        date([0]),
        date([-5]),
        date([10000]),
        date([1987, 0]),
        date([1987, 13]),
        date([1987, 2, 30]),
        date([1900, 2, 29]),
        date([1987, 6, 0]),
        date([1987, 6, 14, 1]),
        date([1987.0]),  # type: ignore[list-item]
        date(["1987"]),  # type: ignore[list-item]
        date([True]),
        date([1987, None]),  # type: ignore[list-item]
        date([1998], [1997]),
        date([1998, 5], [1998, 4]),
        date([1998, 5, 2], [1998, 5, 1]),
        date([1998, 5, 1], [1998, 4]),
        date([1998], []),
        date([], [1998]),
        date([1998], [1999], [2000]),
        date([1987], season=0),
        date([1987], season=5),
        date([1987], season=True),
        date([1987], season="1"),
        date([1987], circa=1),
        date([1987], circa="yes"),
        date([1987], literal="1987"),
        date([1987], month=6),
        {"literal": "the war", "circa": True},
        {"season": 1},
        {"circa": True},
        {"date-parts": [1987]},
        {"date-parts": "1987"},
        {"date-parts": {"0": [1987]}},
        "1987",
        1987,
        [[1987]],
    ],
)
def test_a_date_that_is_none_is_refused(value: object) -> None:
    refused(TITLE | {"issued": value})
    refused(TITLE | {"accessed": value})


@pytest.mark.parametrize("address", ["http://a", "https://example.org/λόγος"])
def test_addresses(address: str) -> None:
    assert clean("website", {"URL": address}) == {"URL": address}


@pytest.mark.parametrize(
    "address",
    [
        "example.org",
        "www.example.org",
        "javascript:alert(1)",
        "ftp://a",
        "//a",
        "https://",
        "x http://a",
        "https://?a",
        "https://example .org/history",
        "https://example.org/our history",
    ],
)
def test_an_address_that_is_none_is_refused(address: str) -> None:
    refused(TITLE | {"URL": address})


@pytest.mark.parametrize(
    "fields",
    [
        TITLE,
        {"container-title": "River News"},
        {"URL": "https://example.org"},
        *({name: [{"given": "Ann"}]} for name in NAMES),
    ],
)
def test_one_thing_to_find_it_by_is_enough(fields: Json) -> None:
    assert clean("other", fields) == fields


@pytest.mark.parametrize(
    "fields",
    [{}, {"title": " "}, {"publisher": "Example Press", "volume": "2", "issued": date([1987])}],
)
def test_a_source_that_nothing_could_find_is_refused(fields: Json) -> None:
    refused(fields)


def test_a_refusal_does_not_say_what_was_typed() -> None:
    with pytest.raises(FieldsError) as refusal:
        clean("book", {"private words": "more private words"})
    assert "private" not in str(refusal.value)
