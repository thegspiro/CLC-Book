"""The writer's own sign, ##, and the notes that only remind of something."""

import re
from typing import Any

import pytest

from clcbook.word.atoms import Atom, plain, settle
from clcbook.word.signs import reminder, turn_signs
from clcbook.writing.document import Node


def turned(words: str) -> tuple[str, list[tuple[str, str]], list[tuple[str, str]]]:
    """The words left, with [] around marked ones and ! for a stop; then notes; then signs."""
    atoms = turn_signs([Atom("break" if c == "\n" else "char", c) for c in words])
    nodes, places = settle(atoms)
    found: list[Any] = [place.what for place in places]
    shown = ""
    notes: dict[str, tuple[str, str]] = {}
    for node in nodes:
        if node["type"] == "stop":
            shown += "!"
            notes[node["attrs"]["id"]] = ("stop", node["attrs"]["note"])
        elif node.get("marks"):
            shown += f"[{node['text']}]"
            [mark] = node["marks"]
            notes[mark["attrs"]["id"]] = (mark["type"], mark["attrs"]["note"])
        else:
            shown += "\n" if node["type"] == "hardBreak" else node["text"]
    signs = [(f.mark_id, f.was) for f in found]
    assert [mark_id for mark_id, _ in signs] == list(notes)
    return shown, list(notes.values()), [("", was) for _, was in signs]


@pytest.mark.parametrize(
    ("words", "left", "note"),
    [
        ("##Add picture##", "!", "Add picture"),
        ("## Insert the old map here ##", "!", "Insert the old map here"),
        ("It ended. ##Add more about this## Then", "It ended. !Then", "Add more about this"),
        ("It ended.##add more##", "It ended.!", "add more"),
        ("It was built in ##Find Date## and", "It was built in !____ and", "Find Date"),
        ("In ##Find##, it moved", "In !____, it moved", "Find"),
        ("At the fair ##Find##), several", "At the fair !____), several", "Find"),
        ("##Find## came first", "!____ came first", "Find"),
        ("Opened in ## at the mill", "Opened in !____ at the mill", ""),
        ("As far as ##.", "As far as !____.", ""),
        ("For ## years", "For !____ years", ""),
        ("## years ago", "!____ years ago", ""),
        ("In 198##. He", "In 198!_. He", ""),
        ("In 19## he", "In 19!__ he", ""),
        ("In 1950## the wall", "In 1950! the wall", ""),
        ("The barn## stood", "The barn! stood", ""),
        ("It ended. ##", "It ended. !", ""),
        ("It was easy ##", "It was easy !", ""),
        ("It ended. ## Then", "It ended. !Then", ""),
        ("##", "!", ""),
        ("####", "!", ""),
    ],
)
def test_signs_become_a_stop(words: str, left: str, note: str) -> None:
    shown, notes, signs = turned(words)
    assert shown == left
    assert notes == [("stop", note)]
    assert [was for _, was in signs] == [re.findall("##.*##|#+", words)[0]]


def test_words_that_are_no_instruction_stay_and_are_marked() -> None:
    assert turned("It was ##Maple Hall##.")[:2] == (
        "It was [Maple Hall].",
        [("comeBack", "")],
    )
    assert turned("(##1912##)")[0] == "([1912])"


def test_words_between_two_loose_signs_are_never_taken_out() -> None:
    assert turned("In 1950## the walls were washed.##")[0] == "In 1950! the walls were washed.!"
    assert turned("there ##. By ##, it")[0] == "there !____. By !____, it"


def test_several_in_one_paragraph() -> None:
    words = "He [##agreed. ##Two dates are given##. In ##Find## he left."
    shown, notes, _ = turned(words)
    assert shown == "He [!agreed. [Two dates are given]. In !____ he left."
    assert [kind for kind, _ in notes] == ["stop", "comeBack", "stop"]


def test_an_instruction_too_long_for_a_note_stays_in_the_text() -> None:
    words = "Add " + "word " * 500 + "end"
    shown, notes, _ = turned(f"##{words}##")
    assert (shown, notes) == (f"[{words}]", [("comeBack", "")])


def test_one_sign_is_left_alone() -> None:
    assert turned("Family #2 in #2010#")[0] == "Family #2 in #2010#"


def test_signs_do_not_reach_over_a_break() -> None:
    assert turned("##Add this\nand that##")[0] == "!Add this\nand that!"


def test_bold_and_italic_stay_on_marked_words() -> None:
    italic: Node = {"type": "italic"}
    atoms = [Atom("char", c, (italic,)) for c in "##Maple##"]
    [node] = settle(turn_signs(atoms))[0]
    assert [mark["type"] for mark in node["marks"]] == ["italic", "comeBack"]


def test_a_paragraph_without_signs_is_returned_as_it_is() -> None:
    atoms = [Atom("char", c) for c in "Words"]
    assert turn_signs(atoms) is atoms
    assert plain(atoms) == "Words"


@pytest.mark.parametrize(
    ("words", "note"),
    [
        ("Verify", "Verify"),
        ("##Verify", "Verify"),
        ("(verify)", "verify"),
        ("Find/Verify", "Find/Verify"),
        ("##Cite##", "Cite"),
        ("Source needed.", "Source needed."),
        ("##", ""),
        ("", ""),
        ("Verify the date with Jane", None),
        ("Jane Roe, ##, 1:23", None),
        ("Ibid.", None),
        ("12", None),
    ],
)
def test_which_notes_only_remind(words: str, note: str | None) -> None:
    assert reminder(words) == note
