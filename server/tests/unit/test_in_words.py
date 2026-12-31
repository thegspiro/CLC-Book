"""The records as somebody reads them who no longer has the site."""

import json
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest

from clcbook.models import Source, Subject
from clcbook.subjects.in_words import date_words, written
from clcbook.subjects.links import Link
from tests.unit.test_facts import ABOUT, facts, row

CASES = json.loads(
    (Path(__file__).parents[3] / "shared" / "sources" / "date-cases.json").read_text()
)
LETTER = Source(
    id=7,
    kind="letter",
    fields={
        "author": [{"family": "Dyke", "given": "Ann", "non-dropping-particle": "van"}],
        "title": "To My Sister",
        "issued": {"date-parts": [[1950, 6]]},
    },
)


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["words"])
def test_a_date_is_said_as_on_the_screen(case: dict[str, Any]) -> None:
    assert date_words(case["date"]) == case["words"]


def subject(name: str, **more: Any) -> Subject:
    values: dict[str, Any] = {
        "kind": "person",
        "thing": None,
        "others": [],
        "note": "",
        "facts": {},
    }
    return Subject(
        name=name, **(values | {"id": 1, "removed_at": None, "merged_into": None} | more)
    )


def test_all_that_a_record_says() -> None:
    known = facts(
        row(kind="born", words="Springfield", source_id=7, pages="2\u20133", **{"from": ABOUT}),
        row(words="Miller", to={"date-parts": [[1960]]}, **{"from": {"date-parts": [[1950]]}}),
        row(words="", **{"from": {"date-parts": [[1961]]}}),
        row(words="Baker", to={"literal": "the flood"}, source_id=9),
        row(kind="other", words="Sang", source_id=7, **{"from": {"date-parts": [[1970]]}}),
        story="Born near the river.\n\nHe wrote letters.\n",
    )
    others = [{"name": "Tom", "points": False}, {"name": "Brother Avery", "points": True}]
    made = written(
        [subject("Avery, Thomas", others=others, note="Ask Ruth.\n", facts=known)], [LETTER]
    )
    assert made is not None
    _, _, said = made.decode().partition("PEOPLE\n\n")
    assert said == (
        "Avery, Thomas\n"
        "Other names: Tom; Brother Avery (with a pointer in the index)\n"
        "Born: about May 1901, Springfield "
        "(Source: Ann van Dyke, To My Sister, June 1950, 2\u20133)\n"
        "Role: 1950 to 1960, Miller\n"
        "Role: from 1961\n"
        "Role: until the flood, Baker (Source: one that is no longer in the library)\n"
        "Something else: 1970, Sang (Source: Ann van Dyke, To My Sister, June 1950)\n"
        "\nBiography:\nBorn near the river.\n\nHe wrote letters.\n"
        "\nPrivate notes:\nAsk Ruth.\n"
    )


def test_each_kind_is_together_and_by_name() -> None:
    made = written(
        [
            subject("The Lantern", kind="thing", thing="publication", facts=facts(story="Blue.")),
            subject("Zeal, Bo"),
            subject("hill street", kind="place", facts=facts(story="Old.")),
            subject("Émery, Al"),
            subject("Gone", removed_at=1),
            subject("Taken up", merged_into=1),
        ],
        [],
    )
    assert made is not None
    said = made.decode()
    words = ["PEOPLE\n\n", "Émery", "Zeal", "PLACES\n\n", "hill", "History:", "THINGS\n\n"]
    found = [said.index(word) for word in [*words, "The Lantern", "Publication", "Description:"]]
    assert found == sorted(found)
    assert "Gone" not in said and "Taken up" not in said


def test_there_is_none_without_a_record() -> None:
    assert written([], []) is None
    assert written([subject("Gone", removed_at=1)], []) is None


@pytest.mark.parametrize(
    ("fields", "said"),
    [
        ({"container-title": "The Lantern"}, "The Lantern"),
        ({"URL": "https://example.org"}, "https://example.org"),
        ({"author": [{"literal": "Hill Hall"}], "issued": {"literal": "n.d."}}, "Hill Hall, n.d."),
        ({"recipient": [{"given": "Ann", "family": "Lee", "suffix": "Jr."}]}, "Ann Lee Jr."),
    ],
)
def test_a_source_without_a_title(fields: dict[str, Any], said: str) -> None:
    known = facts(row(source_id=7))
    made = written([subject("Avery", facts=known)], [Source(id=7, kind="other", fields=fields)])
    assert made is not None and f"(Source: {said})" in made.decode()


def test_family_is_said_on_both_sides() -> None:
    people = [
        subject("Avery, Thomas"),
        subject("Avery, Ruth", id=2),
        subject("Lee, Ann", id=3, removed_at=datetime(2026, 1, 1)),
    ]
    links = [
        Link(1, 2, 1, "parent", ""),
        Link(2, 1, 3, "spouse", ""),
        Link(3, 3, 2, "other", "godmother of"),
    ]
    made = written(people, [], links)
    assert made is not None
    _, _, said = made.decode().partition("PEOPLE\n\n")
    ruth, thomas = said.split("\n" + "-" * 40 + "\n\n")
    assert ruth == (
        "Avery, Ruth\nFamily: Parent of Avery, Thomas\n"
        "Family: Lee, Ann (removed) is godmother of this person\n"
    )
    assert thomas == (
        "Avery, Thomas\nFamily: Child of Avery, Ruth\nFamily: Married to Lee, Ann (removed)\n"
    )


def test_a_published_name_is_said() -> None:
    others = [{"name": "Tom", "points": True, "published": "Bert"}]
    made = written([subject("Avery, Thomas", others=others, published="Hale, Bertram")], [])
    assert made is not None
    assert "Avery, Thomas\nPublished name: Hale, Bertram\n" in made.decode()
    assert "Other names: Tom (published as Bert) (with a pointer in the index)" in made.decode()


def test_how_many_photos_there_are_of_each() -> None:
    made = written([subject("Avery, Thomas"), subject("Lee, Ann", id=2)], [], photos={1: 3})
    assert made is not None
    said = made.decode()
    assert "Avery, Thomas\nPhotos: 3, listed in Photos.csv\n" in said
    assert said.endswith("Lee, Ann\n")
