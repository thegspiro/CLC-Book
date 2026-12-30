"""One paragraph as a row of characters and the things between them.

A paragraph is easier to cut and mark this way than as the runs of Word or the nodes of a text.
settle() turns it into the inline nodes of a text, and says at which character everything stood
that a text has no node for.

What was changed with changes tracked is here in both its versions. What was deleted is there like
everything else, and `gone` says who deleted it. What was added is Coming, which stands between the
others, so that no line is taken for what it only is after the changes. settle() makes suggestions
of both. What can hold no suggestion is given as_before() first.
"""

from collections.abc import Callable, Iterable
from dataclasses import dataclass, field, replace
from itertools import groupby
from typing import Literal, NamedTuple

from clcbook.word.model import Picture
from clcbook.word.styles import Style
from clcbook.writing.document import (
    EXCERPT_LENGTH,
    SUGGESTED_BY_LENGTH,
    SUGGESTED_LENGTH,
    Node,
    new_id,
)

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
    added: bool = False  # with changes tracked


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


@dataclass(frozen=True)
class Coming:
    """Added with changes tracked: a character, a break, a note, or a part of a link or a number."""

    atom: Atom
    by: str


type Between = (
    Indexing | Linking | LinkEnd | Bookmark | Counted | Picturing | Doubtful | Signed | Coming
)


class Atom(NamedTuple):
    what: Literal["char", "break", "node", "between"]
    value: str | Node | Between | Found  # Found is for what stood in the note before it
    marks: tuple[Node, ...] = ()
    gone: str | None = None  # who deleted this character or break with changes tracked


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
    """The atoms without the space and breaks at both ends. What stands there is kept.

    The ends may not be the same before and after the changes. Space that is at an end in only one
    of the two is a change as well.
    """
    before = _seen(atoms, lambda atom: atom)
    if not is_changed(atoms):
        return [at for i, at in enumerate(atoms) if i in before or at.what == "between"]
    after = _seen(atoms, _after)
    result: list[Atom] = []
    for i, (atom, author) in enumerate(zip(atoms, _authors(atoms), strict=True)):
        added = _added(atom)
        is_before = i in before and added is None
        is_after = i in after and _after(atom) is not None
        if (added or atom).what == "between":
            result.append(atom)
        elif is_before:
            result.append(atom if is_after else atom._replace(gone=author))
        elif is_after:
            result.append(atom if added else Atom("between", Coming(atom, author)))
    return result


def _seen(atoms: list[Atom], version: Callable[[Atom], Atom | None]) -> range:
    """From the first to the last that is not space, in one version."""
    there = map(version, atoms)
    seen = [i for i, atom in enumerate(there) if atom is not None and not _is_space(atom)]
    return range(seen[0], seen[-1] + 1) if seen else range(0)


def _authors(atoms: list[Atom]) -> list[str]:
    """For each place, who made the change there, or the next one after it, or else the last."""
    by = _first_author(reversed(atoms))
    result: list[str] = []
    for atom in reversed(atoms):
        author = _author(atom)
        by = by if author is None else author
        result.append(by)
    return result[::-1]


# --- changes that were tracked


def _added(atom: Atom) -> Atom | None:
    return atom.value.atom if isinstance(atom.value, Coming) else None


def _after(atom: Atom) -> Atom | None:
    """What it is once the changes are accepted."""
    return None if atom.gone is not None else _added(atom) or atom


def _author(atom: Atom) -> str | None:
    return atom.value.by if isinstance(atom.value, Coming) else atom.gone


def _first_author(atoms: Iterable[Atom]) -> str:
    return next((by for atom in atoms if (by := _author(atom)) is not None), "")


def is_changed(atoms: Iterable[Atom]) -> bool:
    return any(_author(atom) is not None for atom in atoms)


def after_changes(atoms: Iterable[Atom]) -> list[Atom]:
    return [after for atom in atoms if (after := _after(atom)) is not None]


def with_added(atoms: list[Atom]) -> list[Atom]:
    """A line that showed no words before the changes has those that were added as its own."""
    if not is_changed(atoms) or not is_blank(atoms):
        return atoms
    after = after_changes(atoms)
    if is_blank(after):
        return [atom for atom in atoms if _author(atom) is None]
    words = plain(after).strip()
    return [Atom("between", Doubtful("added", words)), *after] if words else after


def as_before(atoms: list[Atom]) -> list[Atom]:
    """The atoms before the changes, for what can hold no suggestion. If they said something else
    after them, there is a doubt that has those words. A note that was added stays."""
    if not is_changed(atoms):
        return atoms
    result: list[Atom] = []
    for atom in _linked(atoms):
        added = _added(atom)
        if added is None:
            result.append(atom._replace(gone=None))
        elif added.what == "node":
            result.append(added)
    after = after_changes(atoms)
    if _shown(result) != _shown(after):
        words = plain(after).strip()
        # If nothing is left after the changes, it helps more to say what is still there.
        kind = "change_beside" if words else "deleted_kept"
        result.append(Atom("between", Doubtful(kind, words or plain(result).strip())))
    return result


def changes_in_notes(atoms: Iterable[Atom]) -> list[Doubtful]:
    """What is suggested in the notes of a line that goes where no suggestion is shown."""
    found: dict[str, Doubtful] = {}
    for atom in atoms:
        note = (_added(atom) or atom).value
        if not isinstance(note, dict) or note["type"] != "footnote":
            continue
        for node in (node for part in note["attrs"]["parts"] for node in part["content"]):
            for attrs in (m["attrs"] for m in node.get("marks", []) if m["type"] == "suggestion"):
                words = "".join(each["text"] for each in attrs["words"])
                kind = "change_beside" if words else "deleted_kept"
                found[attrs["id"]] = Doubtful(kind, words or attrs["was"])
    return list(found.values())


def _shown(atoms: list[Atom]) -> list[tuple[object, list[Node]]]:
    return [(atom.value, _looks(atom)) for atom in trimmed(atoms) if atom.what in ("char", "break")]


def _looks(atom: Atom) -> list[Node]:
    return [mark for mark in atom.marks if mark["type"] in ("bold", "italic")]


def _linked(atoms: list[Atom]) -> list[Atom]:
    """The atoms with the links that were added among the others. A link whose words are all new
    says them itself, as they are not in the text yet."""
    result = list(atoms)
    opened: list[tuple[int, list[str], list[str]]] = []  # where, its words there, and new ones
    for i, atom in enumerate(atoms):
        added = _added(atom)
        there = added or atom
        if isinstance(there.value, Linking):
            opened.append((i, [], []))
            result[i] = Atom("between", replace(there.value, added=added is not None))
        elif isinstance(there.value, LinkEnd):
            result[i] = there
            if opened:
                start, shown, coming = opened.pop()
                link = result[start].value
                assert isinstance(link, Linking)
                if not "".join(shown).strip():
                    link = replace(link, shown="".join(coming).strip())
                    result[start] = Atom("between", link)
        elif isinstance(there.value, Counted):
            result[i] = there
        elif there.what in ("char", "break"):
            for _, shown, coming in opened:
                (coming if added else shown).append(plain([there]))
    return result


def _suggestion(atom: Atom) -> Node | None:
    return next((mark["attrs"] for mark in atom.marks if mark["type"] == "suggestion"), None)


class _Waiting(NamedTuple):
    """Added words that found no letter before them, and where they stand."""

    words: list[Atom]
    at: int


class _Suggesting:
    """Makes the suggestions of one line.

    What is gone and coming with no letter that stays, no break, and no note between is one
    change. Added words alone take in one letter that stays, if they can the one before them. If
    a note stands between that letter and the words, it has the suggestion too, so that it is
    known on which side of the note they belong. The words of one suggestion are all on the same
    side. Those that would be on the other, and have no other letter, are left out with a doubt.
    """

    def __init__(self) -> None:
        self.result: list[Atom] = []
        self.stretch: list[Atom] = []  # since the last letter, break, or note that stays
        self.waiting: list[_Waiting] = []  # for the next letter
        self.beside_notes: set[str] = set()  # the suggestions that notes have too
        self.has_other_breaks = False

    def all(self, atoms: list[Atom]) -> list[Atom]:
        for atom in atoms:
            added = _added(atom)
            if (added or atom).what == "node":
                self.end(None)
                self.result.append(added or atom)
            elif atom.what == "break":
                self.end(None)
                self.keep_waiting()
                self.has_other_breaks |= atom.gone is not None
                self.result.append(atom._replace(gone=None))
            elif atom.what == "char" and atom.gone is None:
                self.end(atom)
                self.result.append(atom)
                if self.waiting:
                    self.take_waiting([len(self.result) - 1], [atom])
            else:
                self.stretch.append(atom)
        self.end(None)
        self.keep_waiting()
        said = [atom.value for atom in atoms if isinstance(atom.value, Doubtful)]
        if self.has_other_breaks and all(doubt.kind != "paragraphs" for doubt in said):
            self.result.append(Atom("between", paragraphs_changed(atoms)))
        return self.result

    def end(self, after: Atom | None) -> None:
        """Ends the change, if there is one. After it stands this letter, or something else."""
        coming = [atom for atom in self.stretch if isinstance(atom.value, Coming)]
        start = len(self.result)
        self.result += [atom for atom in self.stretch if not isinstance(atom.value, Coming)]
        self.stretch = []
        going = [at for at in range(start, len(self.result)) if self.result[at].what == "char"]
        if going and self.waiting and not self.are_alike(going, self.waiting[0].words):
            # They stand before the note, so those that came after it cannot go with them.
            self.take_waiting(going, [])
            self.leave_out(coming)
        elif going:
            self.leave_out_waiting()
            self.suggest(going, coming, start)
        elif coming:
            letter = self.letter(start)
            is_beside = letter is not None and letter == self.last(start, "char", "node")
            if letter is not None and (is_beside or after is None) and self.can_add(letter, coming):
                self.add_to(letter, coming)
            else:
                self.waiting.append(_Waiting(coming, start))

    def last(self, end: int, *what: str) -> int | None:
        return next((at for at in range(end - 1, -1, -1) if self.result[at].what in what), None)

    def letter(self, end: int) -> int | None:
        """The last letter before this place, if no break stands between."""
        at = self.last(end, "char", "break")
        return at if at is not None and self.result[at].what == "char" else None

    def can_add(self, letter: int, coming: list[Atom]) -> bool:
        """Whether these words can go with the suggestion that the letter has. All the words of
        one stand at one place, so not if a note is between."""
        attrs = _suggestion(self.result[letter])
        if attrs is None:
            return True
        has_note = any(atom.what == "node" for atom in self.result[letter:])
        if attrs["words"]:
            return not has_note and attrs["id"] not in self.beside_notes
        if not has_note:
            return True
        going = [at for at in range(letter + 1) if _suggestion(self.result[at]) is attrs]
        return not self.are_alike(going, coming)

    def are_alike(self, going: list[int], coming: list[Atom]) -> bool:
        """Whether new words begin or end as those that go. That much of these is seen to stay,
        and would be on the wrong side of the note between the two."""
        new = plain(after_changes(coming))
        was = plain(self.result[at] for at in going)
        return bool(new) and (new[0] == was[0] or new[-1] == was[-1])

    def take_waiting(self, letters: list[int], more: list[Atom]) -> None:
        """The first of the words that wait go to these letters, and no others can."""
        first, *others = self.waiting
        self.waiting = []
        self.suggest(letters, first.words + more, first.at)
        for each in others:
            self.leave_out(each.words)

    def leave_out(self, words: list[Atom]) -> None:
        if words:
            said = plain(after_changes(words)).strip()
            self.result.append(Atom("between", Doubtful("change_beside", said)))

    def leave_out_waiting(self) -> None:
        for each in self.waiting:
            self.leave_out(each.words)
        self.waiting = []

    def keep_waiting(self) -> None:
        """What becomes of added words when no letter came. If the letter before them has other
        words already they are left out. If there is none, they are in the text at once."""
        if self.letter(len(self.result)) is not None:
            self.leave_out_waiting()
        for each in reversed(self.waiting):
            words = after_changes(each.words)
            doubt = Atom("between", Doubtful("added", plain(words).strip()))
            self.result[each.at : each.at] = [doubt, *words]
        self.waiting = []

    def suggest(self, letters: list[int], words: list[Atom], start: int) -> None:
        """One suggestion for the letters at these places, and for the notes from the start on."""
        going = [self.result[at] for at in letters]
        ahead = self.last(letters[0], "char", "break", "node")
        new = self.letters_of(words, None if ahead is None else self.result[ahead])
        for at in letters:
            self.result[at] = self.result[at]._replace(gone=None)
        if [(each.value, _looks(each)) for each in going] == new:
            return
        was = plain(going)
        if self.is_too_long(max(len(was), len(new)), words, was):
            return
        by = _first_author([*going, *words])[:SUGGESTED_BY_LENGTH]
        attrs = {"id": new_id(), "by": by, "was": was, "words": _text_nodes(new)}
        mark: Node = {"type": "suggestion", "attrs": attrs}
        for at in letters:
            self.result[at] = self.result[at]._replace(marks=(*self.result[at].marks, mark))
        self.mark_notes(start, mark)

    def add_to(self, letter: int, words: list[Atom]) -> None:
        """Added words that stand on this letter, which may have a suggestion already."""
        atom = self.result[letter]
        mark = next((mark for mark in atom.marks if mark["type"] == "suggestion"), None)
        if mark is None:
            self.suggest([letter], [atom, *words], letter)
            return
        attrs = mark["attrs"]
        there = [(char, n.get("marks", [])) for n in attrs["words"] for char in n["text"]]
        new = self.letters_of(words, atom)
        if not self.is_too_long(len(there) + len(new), words):
            attrs["words"] = _text_nodes(there + new)  # for all the letters that have this mark
            self.mark_notes(letter, mark)

    def mark_notes(self, start: int, mark: Node) -> None:
        for at in range(start, len(self.result)):
            note = self.result[at]
            if isinstance(note.value, dict) and "marks" not in note.value:
                self.result[at] = note._replace(value=note.value | {"marks": [mark]})
                self.beside_notes.add(mark["attrs"]["id"])

    def letters_of(self, atoms: list[Atom], ahead: Atom | None) -> list[tuple[str, list[Node]]]:
        """The new letters and their looks. A suggestion has no breaks, so a space divides the
        words where one was added."""
        result: list[tuple[str, list[Node]]] = []
        for atom in atoms:
            there = _added(atom) or atom
            if there.what == "char":
                result.append((plain([there]), _looks(there)))
            elif there.what == "break":
                self.has_other_breaks = True
                last = result[-1][0] if result else plain([ahead]) if ahead else ""
                if not last.isspace():
                    result.append((" ", []))
        return result

    def is_too_long(self, length: int, words: list[Atom], was: str = "") -> bool:
        """If it is, a doubt has the words that were added, or how those begin that were to go."""
        if length <= SUGGESTED_LENGTH:
            return False
        said = plain(after_changes(atom for atom in words if _added(atom))).strip()
        kept = Doubtful("deleted_kept", was.strip()[:EXCERPT_LENGTH])
        doubt = Doubtful("change_beside", said) if said else kept
        self.result.append(Atom("between", doubt))
        return True


def _text_nodes(letters: list[tuple[str, list[Node]]]) -> list[Node]:
    return [
        {"type": "text", "text": "".join(char for char, _ in same)}
        | ({"marks": looks} if looks else {})
        for looks, same in groupby(letters, key=lambda letter: letter[1])
    ]


def paragraphs_changed(atoms: list[Atom]) -> Doubtful:
    """That a paragraph or line was joined to another or divided. The words are its first."""
    return Doubtful("paragraphs", plain(atoms).strip()[:EXCERPT_LENGTH])


# --- into the nodes of a text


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

    atoms = trimmed(atoms)
    if is_changed(atoms):
        atoms = _Suggesting().all(_linked(atoms))
    for atom in atoms:
        if atom.what == "between":
            what = atom.value
            assert not isinstance(what, str | dict)
            if isinstance(what, Linking):
                open_links.append((offset, what, []))
            elif isinstance(what, LinkEnd):
                if open_links:
                    start, link, shown = open_links.pop()
                    if words := "".join(shown).strip() or link.shown:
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
