"""The writer's own sign for something to come back to, ##, and notes that only remind.

What is between two signs is a note to self if it begins like an instruction: it leaves the text
and goes into the note of the mark. Anything else between them may well be part of the book, so it
stays, and is marked. So does what stands between two signs that do not open and close.

A sign in place of words, as in "built in ## and", leaves a blank to be filled in.

What was added with changes tracked is not looked at, and stays where it was among the others.
"""

import re
from collections import deque

from clcbook.word.atoms import (
    Atom,
    Coming,
    Doubtful,
    Signed,
    after_changes,
    is_changed,
    plain,
)
from clcbook.writing.document import MARK_NOTE_LENGTH, Node, new_id

BLANK = "____"

_SIGN = re.compile(r"##+")
_INSTRUCTION = re.compile(
    r"\s*(?:add|ask|check|cite|confirm|describe|double.check|elaborate|expand|explain|fill|find|"
    r"finish|fix|get|include|insert|look|mention|more|move|need|picture|put|remove|repeats?|"
    r"request|research|rewrite|see if|share|source|talk|todo|to do|update|verify|write)\b",
    re.IGNORECASE,
)
# Only these words, with no more than signs, brackets, and points around them.
_REMINDER = re.compile(
    r"[\W_]*(?:(?:verify|find|cite|check|source|citation|reference|ref|needed|missing|a|the)[\W_]*)*",
    re.IGNORECASE,
)
_PART_OF_YEAR = re.compile(r"(?<!\d)[12]\d{1,2}$")
_NEAR = 100
_SENTENCE_ENDS = ".!?:;\"'\u201d\u2019)]\u2026\n"


def reminder(words: str) -> str | None:
    """What a footnote says that is no more than a reminder to find a source, or None."""
    if any(char.isdigit() for char in words) or not _REMINDER.fullmatch(words):
        return None
    return words.strip("#()[] \n")


def turn_signs(given: list[Atom]) -> list[Atom]:
    """The paragraph with every sign turned into a Come back mark."""
    atoms: list[Atom] = []
    added: dict[int, list[Atom]] = {}  # by how many of the others stand before
    for atom in given:
        if isinstance(atom.value, Coming):
            added.setdefault(len(atoms), []).append(atom)
        else:
            atoms.append(atom)

    def there(start: int, end: int) -> list[Atom]:
        """These, each with what was added after it."""
        if not added:
            return atoms[start:end]
        return [each for at in range(start, end) for each in (atoms[at], *added.get(at + 1, ()))]

    def added_in(start: int, end: int) -> list[Atom]:
        return [each for each in there(start, end) if isinstance(each.value, Coming)]

    # One character for each atom, so that a place in the words is a place in the atoms.
    words = "".join(
        plain([atom]) if atom.what in ("char", "break") else "\0" if atom.what == "node" else "\1"
        for atom in atoms
    )
    signs = deque(_SIGN.finditer(words))
    if not signs:
        return given
    result = added.get(0, [])
    done = 0
    while signs:
        first = signs.popleft()
        start, end = first.span()
        result += there(done, start)
        if signs and _is_pair(words, first, signs[0]):
            second = signs.popleft()
            inside = atoms[end : second.start()]
            note = plain(inside).strip()
            was = plain(atoms[start : second.end()])
            done = second.end()
            if (
                not _INSTRUCTION.match(note)
                or len(note) > MARK_NOTE_LENGTH
                or any(atom.what == "node" for atom in inside)
            ):
                result += _marked(added_in(start, end) + there(end, second.start()), was)
                result += added_in(second.start(), done)
                continue
            # What stood among the words that leave, such as an index mark, stays.
            result += [atom for atom in inside if atom.what == "between"]
        else:
            note, was = "", first.group()
            done = end
        attrs = {"id": new_id(), "note": note}
        result.append(Atom("between", Signed(attrs["id"], was)))
        result.append(Atom("node", {"type": "stop", "attrs": attrs}))
        gone = _gone(atoms[start:done])
        blank = _blank(words, start, done, bool(note))
        result += [Atom("char", char, (), gone) for char in blank]
        beside = added.get(done, [])
        if gone is not None:
            # What was added is in place of the sign. The mark is for its writer to take off.
            result.append(Atom("between", Doubtful("deleted_kept", was)))
            result += added_in(start, done)
        else:
            whole = [*there(start, done - 1), atoms[done - 1]]
            if is_changed(whole):
                result += _changed_note(whole)
            result += beside
        is_doubled = words[max(0, start - 1) : start] == " " == words[done : done + 1]
        if not blank and not beside and is_doubled:
            done += 1  # one space is enough where the sign stood
            result += added.get(done, [])
    return result + there(done, len(atoms))


def _gone(atoms: list[Atom]) -> str | None:
    """Who deleted all of it with changes tracked, if somebody did."""
    chars = [atom.gone for atom in atoms if atom.what == "char"]
    return None if None in chars else chars[0]


def _changed_note(atoms: list[Atom]) -> list[Atom]:
    """What was changed in a sign, or in a note to self that leaves the text. It can hold no
    suggestion, so a doubt has the words after the change."""
    after = after_changes(atoms)
    doubt = Atom("between", Doubtful("change_beside", plain(after).strip()))
    return [doubt, *(atom for atom in after if atom.what == "node")]


def _before(words: str, at: int) -> str:
    """Enough of what is there to judge by, however long the paragraph is."""
    return words[max(0, at - _NEAR) : at].replace("\1", "")


def _after(words: str, at: int) -> str:
    return words[at : at + _NEAR].replace("\1", "")


def _is_pair(words: str, first: re.Match[str], second: re.Match[str]) -> bool:
    """Whether the first sign opens something that the second closes."""
    inside = words[first.end() : second.start()]
    if "\n" in inside or not inside.strip(" \0\1"):
        return False
    before = _before(words, first.start())[-1:]
    after = _after(words, second.end())[:1]
    if not before.strip() and not after.strip() and _INSTRUCTION.match(inside):
        return True  # "## Add a picture ##", with space on the inside
    opens = not inside[0].isspace() and not (before.isalnum() or inside[0] in ".,;:!?)]")
    closes = not inside[-1].isspace() and not after.isalnum()
    return opens and closes


def _marked(inside: list[Atom], was: str) -> list[Atom]:
    attrs = {"id": new_id(), "note": ""}
    mark: Node = {"type": "comeBack", "attrs": attrs}
    return [
        Atom("between", Signed(attrs["id"], was)),
        *(
            atom._replace(marks=(*atom.marks, mark)) if atom.what == "char" else atom
            for atom in inside
        ),
    ]


def _blank(words: str, start: int, end: int, has_note: bool) -> str:
    """What to leave in the text where the sign, or the note between two, was taken out."""
    before, after = _before(words, start), _after(words, end)
    if not has_note and (year := _PART_OF_YEAR.search(before)):
        return "_" * (4 - len(year.group()))
    ends_here = not after.strip() or after.startswith("\n")
    starts_here = not before.strip() or before.rstrip()[-1] in _SENTENCE_ENDS + "\0"
    is_attached = before[-1:].isalnum() or after[:1].isalnum()
    # A sentence that goes on in a small letter, or after a comma, began with what is missing.
    goes_on = after.lstrip()[:1].islower() or after[:1] in tuple(",;")
    if ends_here or is_attached or (starts_here and not goes_on):
        return ""
    return BLANK
