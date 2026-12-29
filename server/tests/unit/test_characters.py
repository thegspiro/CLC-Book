"""Which characters a look cannot print."""

import pytest

from clcbook.exports.characters import missing
from clcbook.exports.looks import LOOKS

every_look = pytest.mark.parametrize("look", LOOKS)


@every_look
def test_an_ordinary_text_lacks_nothing(look: str) -> None:
    words = [
        "Plain words, 1914\u20131918 — “quoted” and 'typed' \"straight\".",
        "#$*_@<>\\//`~^&%{}[]()=+-|;:!?",
        "José Peña, Łukasz, Dvořák, Zürich, Ærø, œuvre, ½ of £5, §4, 90°, †, ©",
    ]
    assert missing(look, words) == []


@every_look
def test_each_missing_character_is_named_once_and_in_order(look: str) -> None:
    assert missing(look, ["the word שלום", "a 😀 and ש again", "漢"]) == [*"שלום😀漢"]


@every_look
def test_what_prints_nothing_is_not_missing(look: str) -> None:
    spaces = "\t\n\r\x85\xa0\u2003\u2009\u2028\u2029\u202f\u205f\u3000"
    joiners = "\u00ad\u034f\u200b\u200c\u200d\u200e\u200f\u2060\ufeff"
    assert missing(look, [spaces, joiners, "\ufe0f\U000e0101"]) == []


@every_look
def test_a_control_character_and_a_space_with_a_stroke_are_missing(look: str) -> None:
    assert missing(look, ["bell\x07 ogham\u1680"]) == ["\x07", "\u1680"]


@every_look
def test_an_accent_typed_as_a_character_of_its_own_joins_its_letter(look: str) -> None:
    assert missing(look, ["cafe\u0301"]) == []


@every_look
def test_a_hyphen_that_does_not_break_prints_as_a_hyphen(look: str) -> None:
    assert missing(look, ["twenty\u2011one"]) == []


def test_a_character_in_either_font_of_the_look_is_there() -> None:
    assert missing("modern", ["\u012d"]) == []  # only in Source Sans 3


def test_an_unknown_look_is_refused() -> None:
    with pytest.raises(KeyError):
        missing("nothing", ["a"])
