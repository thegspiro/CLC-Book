"""Finding words in all texts, and replacing them.

Nothing about the texts is stored for this: every search reads them. A book is a megabyte or two,
which takes less time than a person notices, and a stored copy could disagree with the texts.

What is searched is a line: the title of a piece, a paragraph or heading, or one stretch of typed
words in a footnote. Bold, italic, marks, and the numbers of footnotes do not divide a line. The
matches of a piece are counted from 0 in the order of lines(), so a match can be named by its
number for as long as the title and the text are as they were: see state_of().

What counts as the same is decided by fold(): capitals (unless they are asked for), accents,
and the style of quotation marks, dashes, and spaces make no difference.
"""

import copy
import re
import unicodedata
from collections.abc import Callable, Collection, Iterator
from dataclasses import dataclass, field
from itertools import pairwise
from typing import Any, Literal

from clcbook.writing.document import Doc, Node, textblocks
from clcbook.writing.pieces import fingerprint

AROUND = 60  # characters of a line that are shown on each side of a match

Where = Literal["title", "text", "footnote"]

# One character for one, so that places in the line stay what they are. Then most lines are plain
# ASCII, and need no more than lower().
_ALIKE = str.maketrans(
    dict.fromkeys("\u2018\u2019\u201a\u201b\u02bc\u02bb`\u00b4\u2032", "'")
    | dict.fromkeys("\u201c\u201d\u201e\u201f\u00ab\u00bb\u2033", '"')
    | dict.fromkeys("\u2010\u2011\u2012\u2013\u2014\u2015\u2212", "-")
    | dict.fromkeys("\t\n\r\x0b\x0c\x85\xa0\u1680\u2028\u2029\u202f\u205f\u3000", " ")
    | {chr(code): " " for code in range(0x2000, 0x200B)}
)
# Letters that are no other letter with a sign on it.
_PLAINER = {"ø": "o", "æ": "ae", "œ": "oe", "đ": "d", "ł": "l",
            "Ø": "O", "Æ": "AE", "Œ": "OE", "Đ": "D", "Ł": "L", "ß": "ss"}  # fmt: skip
_WORD = re.compile(r"\w")


class NothingLeftError(Exception):
    """A title or a footnote would have no words any more."""


@dataclass(frozen=True)
class Query:
    words: str
    match_case: bool = False
    whole_words: bool = False


@dataclass
class _Run:
    """Where some of the characters of a line are: in this object under this key. A line break
    has no key, and is one space in the line."""

    holder: dict[str, Any]
    key: str | None
    gone: bool = False

    @property
    def words(self) -> str:
        return " " if self.key is None else str(self.holder[self.key])


@dataclass
class Line:
    where: Where
    runs: list[_Run]
    section_id: str | None = None
    block: int | None = None  # which of the paragraphs and headings, from 0
    note_id: str | None = None
    words: str = field(init=False)

    def __post_init__(self) -> None:
        self.words = "".join(run.words for run in self.runs)

    def replace(self, start: int, end: int, new: str) -> None:
        """The new words come where the first of the old ones were, with their marks. Do the last
        one in a line first, as this does not change where the others before it are."""
        position = 0
        for run in self.runs:
            old = run.words
            first, last = max(start - position, 0), min(end - position, len(old))
            position += len(old)
            if first >= last:
                continue
            if run.key is None:
                run.gone = True
                continue
            run.holder[run.key] = old[:first] + new + old[last:]
            new = ""


@dataclass(frozen=True)
class Match:
    line: Line
    start: int
    end: int

    @property
    def words(self) -> str:
        return self.line.words[self.start : self.end]

    @property
    def before(self) -> str:
        found = self.line.words[: self.start]
        if len(found) <= AROUND:
            return found
        return "\u2026" + found[-AROUND:].partition(" ")[2]

    @property
    def after(self) -> str:
        found = self.line.words[self.end :]
        if len(found) <= AROUND:
            return found
        return found[:AROUND].rpartition(" ")[0] + "\u2026"

    def place(self) -> tuple[int, int]:
        """Start and end as the browser counts them, for which some characters are two."""
        line = self.line.words
        return browser_length(line[: self.start]), browser_length(line[: self.end])


def browser_length(words: str) -> int:
    return len(words.encode("utf-16-le")) // 2


def from_browser(words: str, place: int) -> int:
    """The other way: which character of the words is at that place for the browser. An IndexError
    if none begins or ends there."""
    before = words.encode("utf-16-le")[: 2 * place]
    try:
        found = before.decode("utf-16-le")
    except UnicodeDecodeError:
        raise IndexError(place) from None
    if len(before) != 2 * place:
        raise IndexError(place)
    return len(found)


def state_of(title: str, revision: int) -> str:
    """The same for as long as nobody has changed the title or the text."""
    return fingerprint([title, revision])


# --- the lines


def _note_lines(note: Node, section_id: str | None) -> Iterator[Line]:
    for part in note["attrs"]["parts"]:
        if part["type"] == "words":
            runs = [[_Run(node, "text") for node in part["content"]]]
        else:
            runs = [[_Run(part, "prefix")], [_Run(part, "suffix")]]
        for one in runs:
            yield Line("footnote", one, section_id, note_id=note["attrs"]["id"])


def lines(title: dict[str, Any], doc: Doc | None) -> Iterator[Line]:
    """The title, which is in `title["title"]`, and then the text. The footnotes of a paragraph
    come after it. What is private is no part of it: the notes of marks and sections, and what
    was noted where a source is needed."""
    yield Line("title", [_Run(title, "title")])
    if doc is None:
        return
    section_id: str | None = None
    number = 0
    for block in doc["content"]:
        for textblock in textblocks(block):
            if textblock["type"] == "heading":
                section_id = textblock["attrs"]["id"]
            inline = textblock.get("content", [])
            runs = [
                _Run(node, "text" if node["type"] == "text" else None)
                for node in inline
                if node["type"] in ("text", "hardBreak")
            ]
            where: Where = "title" if textblock["type"] == "heading" else "text"
            yield Line(where, runs, section_id, block=number)
            for node in inline:
                if node["type"] == "footnote":
                    yield from _note_lines(node, section_id)
            number += 1


# --- finding


def fold(words: str, match_case: bool) -> tuple[str, list[int] | None]:
    """The words as they are compared, and for each character of that the place it came from.
    None if each has kept its place."""
    alike = words.translate(_ALIKE)
    if alike.isascii():
        return alike if match_case else alike.lower(), None
    found: list[str] = []
    places: list[int] = []
    for place, char in enumerate(alike):
        plain = _PLAINER.get(char, char)
        if not plain.isascii():
            plain = "".join(
                one for one in unicodedata.normalize("NFKD", char)
                if unicodedata.category(one)[0] != "M"
            )  # fmt: skip
        plain = plain if match_case else plain.lower()
        found.append(plain)
        places += [place] * len(plain)
    return "".join(found), places


def _is_whole(line: str, start: int, end: int) -> bool:
    """Whether no word goes on beyond an end of it. Next to a sign that is no letter, none can."""
    for edge in (start, end):
        if 0 < edge < len(line) and _WORD.match(line[edge - 1]) and _WORD.match(line[edge]):
            return False
    return True


def _finder(query: Query) -> Callable[[Line], Iterator[Match]]:
    sought, _ = fold(query.words.strip(), query.match_case)

    def find(line: Line) -> Iterator[Match]:
        if not sought:
            return
        folded, places = fold(line.words, query.match_case)
        at = folded.find(sought)
        done = 0  # where the last one ended, as half of a character can match too
        while at >= 0:
            last = at + len(sought) - 1
            start, end = (at, last + 1) if places is None else (places[at], places[last] + 1)
            # An accent that is a character of its own belongs to the letter before it.
            while end < len(line.words) and unicodedata.category(line.words[end])[0] == "M":
                end += 1
            fits = start >= done and (not query.whole_words or _is_whole(line.words, start, end))
            if fits:
                done = end
                yield Match(line, start, end)
            at = folded.find(sought, last + 1 if fits else at + 1)

    return find


def find(query: Query, title: str, doc: Doc | None) -> list[Match]:
    """In the order in which they are counted."""
    finder = _finder(query)
    return [match for line in lines({"title": title}, doc) for match in finder(line)]


# --- replacing


def becomes(query: Query, old: str, new: str) -> str:
    """What is put in the place of this match. If capitals were not asked for, it has those of
    the words that it replaces: "hall" by "room" makes "Room" of "Hall", and "ROOM" of "HALL"."""
    sought = query.words.strip()
    if query.match_case or not sought or not old or not new:
        return new
    letters = [char for char in old if char.isalpha()]
    if len(letters) > 1 and all(map(str.isupper, letters)) and not sought.isupper():
        return new.upper()
    if old[0].isupper() and sought[0].islower():
        return new[0].upper() + new[1:]
    return new


def tidy(inline: list[Node], gone: Collection[int]) -> list[Node]:
    """Without what is empty now. Texts that have become neighbors and look the same are one."""
    result: list[Node] = []
    for node in inline:
        if id(node) in gone or (node["type"] == "text" and node["text"] == ""):
            continue
        last = result[-1] if result else None
        if (
            last is not None
            and node["type"] == last["type"] == "text"
            and node.get("marks") == last.get("marks")
        ):
            last["text"] += node["text"]
        else:
            result.append(node)
    return result


def _tidy_note(note: Node) -> None:
    parts = note["attrs"]["parts"]
    for part in parts:
        if part["type"] == "words":
            part["content"] = tidy(part["content"], ())
    note["attrs"]["parts"] = [part for part in parts if part.get("content") != []]
    if not note["attrs"]["parts"]:
        raise NothingLeftError


def replace(
    query: Query, new: str, title: str, doc: Doc | None, chosen: Collection[int]
) -> tuple[str, Doc | None]:
    """The title and the text with the matches of these numbers replaced. The rest is as it was.
    IndexError if there is no such match."""
    named = {"title": title}
    result = copy.deepcopy(doc)
    finder = _finder(query)
    every = [match for line in lines(named, result) for match in finder(line)]
    picked = [every[number] for number in sorted(set(chosen))]
    # They do not overlap, or the later one of two would be somewhere else by then.
    assert all(a.line is not b.line or a.end <= b.start for a, b in pairwise(picked))
    for match in reversed(picked):
        match.line.replace(match.start, match.end, becomes(query, match.words, new))
    changed = {id(match.line): match.line for match in picked}.values()
    if any(
        line.where == "title" and not "".join(r.words for r in line.runs if not r.gone).strip()
        for line in changed
    ):
        raise NothingLeftError
    if result is None:
        return named["title"], None
    gone = {id(run.holder) for line in changed for run in line.runs if run.gone}
    blocks = {line.block for line in changed}
    notes = {line.note_id for line in changed if line.note_id is not None}
    number = 0
    for block in result["content"]:
        for textblock in list(textblocks(block)):
            for node in textblock.get("content", []):
                if node["type"] == "footnote" and node["attrs"]["id"] in notes:
                    _tidy_note(node)
            if number in blocks and "content" in textblock:
                textblock["content"] = tidy(textblock["content"], gone)
                if not textblock["content"]:
                    del textblock["content"]
            number += 1
    return named["title"], result
