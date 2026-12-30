"""One paragraph as a row of characters and the things between them.

A paragraph is easier to cut and mark this way than as the runs of Word or the nodes of a text.
settle() turns it into the inline nodes of a text, and says at which character everything stood
that a text has no node for.
"""

from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from typing import Literal, NamedTuple

from clcbook.word.model import Picture
from clcbook.word.styles import Style
from clcbook.writing.document import Node

# --- what can stand between two characters


@dataclass(frozen=True)
class Indexing:
    entry: str
    sub: str
    see: str
    also: bool
    is_passage: bool


@dataclass(frozen=True)
class Linking:
    """The start of a link, or, once settled, all of it with the words it shows."""

    kind: Literal["page", "passage", "web"]
    target: str = ""  # a bookmark
    address: str = ""
    shown: str = ""


@dataclass(frozen=True)
class LinkEnd:
    pass


@dataclass(frozen=True)
class Bookmark:
    name: str


@dataclass(frozen=True)
class Counted:
    """The end of a number that Word gives to a picture or table."""


@dataclass(frozen=True)
class Picturing:
    picture: Picture  # its spot is not known yet


@dataclass(frozen=True)
class Doubtful:
    kind: str
    words: str


@dataclass(frozen=True)
class Signed:
    mark_id: str
    was: str


@dataclass(frozen=True)
class Found:
    """Something and where it stood: how many characters in, and in which note if in one."""

    what: Between
    offset: int
    note: str | None = None


type Between = Indexing | Linking | LinkEnd | Bookmark | Counted | Picturing | Doubtful | Signed


class Atom(NamedTuple):
    what: Literal["char", "break", "node", "between"]
    value: str | Node | Between | Found  # Found is for what stood in the note before it
    marks: tuple[Node, ...] = ()


@dataclass
class Line:
    """A paragraph."""

    style: Style
    level: int | None = None  # of a heading, from 0
    form: str | None = None  # how it is numbered, if it is
    list_id: str = ""
    list_level: int = 0
    indent: int = 0
    text_left: int = 0  # where the words of a numbered one begin, in twentieths of a point
    atoms: list[Atom] = field(default_factory=list)
    made: Literal["contents", "index"] | None = None  # some of it was made by Word
    made_words: str = ""


def plain(atoms: Iterable[Atom]) -> str:
    return "".join(
        atom.value if atom.what == "char" and isinstance(atom.value, str) else "\n"
        for atom in atoms
        if atom.what in ("char", "break")
    )


def is_blank(atoms: Iterable[Atom]) -> bool:
    """Whether there is nothing to see but, perhaps, pictures."""
    return all(_is_space(atom) for atom in atoms)


def _is_space(atom: Atom) -> bool:
    return atom.what in ("between", "break") or (
        atom.what == "char" and isinstance(atom.value, str) and atom.value.isspace()
    )


def trimmed(atoms: list[Atom]) -> list[Atom]:
    """The atoms without the space and breaks at both ends. What stands there is kept."""
    seen = [position for position, atom in enumerate(atoms) if not _is_space(atom)]
    start, end = (seen[0], seen[-1]) if seen else (len(atoms), len(atoms))
    return [
        atom
        for position, atom in enumerate(atoms)
        if start <= position <= end or atom.what == "between"
    ]


def settle(atoms: list[Atom]) -> tuple[list[Node], list[Found]]:
    nodes: list[Node] = []
    found: list[Found] = []
    letters: list[str] = []  # of the last text node
    offset = 0
    open_links: list[tuple[int, Linking, list[str]]] = []

    def close() -> None:
        if letters:
            nodes[-1]["text"] = "".join(letters)
            letters.clear()

    for atom in trimmed(atoms):
        if atom.what == "between":
            what = atom.value
            assert not isinstance(what, str | dict)
            if isinstance(what, Linking):
                open_links.append((offset, what, []))
            elif isinstance(what, LinkEnd):
                if open_links:
                    start, link, shown = open_links.pop()
                    if words := "".join(shown).strip():
                        found.append(Found(replace(link, shown=words), start))
            elif isinstance(what, Found):
                found.append(what)
            else:
                found.append(Found(what, offset))
            continue
        if atom.what == "node":
            close()
            assert isinstance(atom.value, dict)
            nodes.append(atom.value)
            continue
        char = atom.value if atom.what == "char" else "\n"
        assert isinstance(char, str)
        for _, _, shown in open_links:
            shown.append(char)
        offset += 1
        marks = list(atom.marks)
        if atom.what == "break":
            close()
            nodes.append({"type": "hardBreak"})
        elif letters and nodes[-1].get("marks", []) == marks:
            letters.append(char)
        else:
            close()
            letters.append(char)
            nodes.append({"type": "text", "text": ""} | ({"marks": marks} if marks else {}))
    close()
    return nodes, found
