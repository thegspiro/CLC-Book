"""Where the words of a comment stand, by the cases that the browser is held to as well."""

import json
import time
from pathlib import Path
from typing import Any

import pytest

from clcbook.sharing.places import find, from_units, plain, stand, to_units

CASES = json.loads(
    (Path(__file__).parents[3] / "shared" / "reading" / "places.json").read_text("utf-8")
)
RAIN = "\U0001f327"


def named(kind: str) -> pytest.MarkDecorator:
    return pytest.mark.parametrize("case", CASES[kind], ids=[case["name"] for case in CASES[kind]])


@named("plain")
def test_a_copy_as_the_page_counts_it(case: dict[str, Any]) -> None:
    assert plain(case["blocks"]) == case["text"]


@named("find")
def test_where_words_stand(case: dict[str, Any]) -> None:
    about = (case["words"], case["before"], case["after"], case["place"])
    assert find(case["text"], *about) == case["found"]


def test_a_place_that_is_found_is_that_of_the_words() -> None:
    for case in CASES["find"]:
        if case["found"] is not None:
            at = from_units(case["text"], case["found"])
            stands = case["text"][at:]
            assert "".join(stands.split()).startswith("".join(case["words"].split()))


def test_where_words_begin_and_end() -> None:
    text = f"{RAIN} It\n rained  hard."
    assert stand(text, "It rained", " ", "", 0) == (2, 12)
    assert stand(text, "It rained ", " ", "", 0) == (2, 14)
    assert stand(text, "hard.", " ", "", 0) == (14, 19)
    assert stand(text, "It snowed", "", "", 0) is None


def test_places_in_the_units_of_a_browser() -> None:
    text = f"a{RAIN}b"
    assert [to_units(text, index) for index in range(4)] == [0, 1, 3, 4]
    assert [from_units(text, units) for units in (0, 1, 3, 4)] == [0, 1, 2, 3]
    for wrong in (2, 5, -1):
        with pytest.raises(ValueError):
            from_units(text, wrong)
    for wrong in (4, -1):
        with pytest.raises(ValueError):
            to_units(text, wrong)


def seconds(text: str, asked: list[tuple[str, str, str, int]]) -> float:
    started = time.process_time()
    for about in asked:
        find(text, *about)
    return time.process_time() - started


# Everything around the words has changed, or they were in other spaces, or are gone: each takes
# another way through.
@pytest.mark.parametrize("way", ["changed", "spaces", "gone", "short", "held"])
def test_many_comments_on_a_long_chapter(way: str) -> None:
    lines = [f"{RAIN} The river rose on day {n}, and the mill stood still." for n in range(1800)]
    text = "\n".join(lines)
    assert len(text.split()) > 20_000
    words = {"changed": "the mill", "spaces": "the  mill", "gone": "the  bridge", "short": "e"}
    # The last is short words in 180 places, where one side holds in each.
    before = "x" * 50 + ("7, and the mi" if way == "held" else "")
    asked = [(words.get(way, "l"), before, "y" * 60, n * 300) for n in range(300)]
    assert seconds(text, asked) < 1


@pytest.mark.parametrize("text", [" " * 100_000, "a" * 100_000, " a" * 50_000])
@pytest.mark.parametrize("words", ["a" * 999 + "b", " " * 1000 + "b", "a " * 500 + "b"])
def test_no_text_makes_it_run_away(text: str, words: str) -> None:
    assert seconds(text, [(words, " " * 60, "a" * 60, 50_000)]) < 0.5
