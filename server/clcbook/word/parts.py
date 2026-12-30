"""Divides the lines of a file into the parts that become pieces, and knows what a line is."""

import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Literal

from clcbook.word.atoms import (
    Atom,
    Bookmark,
    Coming,
    Counted,
    Line,
    LinkEnd,
    Linking,
    Picturing,
    is_blank,
    plain,
)

_FRONT = re.compile(
    r"dedication|preface|foreword|acknowledge?ments?|copyright|(table of )?contents|"
    r"(list of )?(figures|pictures|photos|illustrations)|abbreviations",
    re.IGNORECASE,
)
_BACK = re.compile(
    r"(appendix|appendices)\b.*|afterword|epilogue|glossary|index|timeline|chronology|notes|"
    r"(about the|the) authors?|acknowledge?ments?|(picture|photo|illustration) credits|"
    r"((selected|select|annotated) )?bibliography|works (cited|consulted)|references|sources",
    re.IGNORECASE,
)
BIBLIOGRAPHY = re.compile(
    r"((selected|select|annotated) )?bibliography|works (cited|consulted)|references|sources",
    re.IGNORECASE,
)
_CREDITS = re.compile(
    r"\b(credits?|permissions|pictures|photos|photographs|illustrations|images|figures|plates)\b",
    re.IGNORECASE,
)
_LABEL = re.compile(
    r"\s*(?:figure|fig\.|picture|photo|illustration|table|plate)\s*"
    r"(?!1[5-9]\d\d\b|20\d\d\b)\d+(?:[.\u2011-]\d+)*"
    r"(?![^\W_]|[.\u2011-]\d)",  # not the start of 42nd
    re.IGNORECASE,
)
_IN_NUMBER = frozenset("0123456789.-\u2011")
_AFTER_LABEL = " \t\n:.-\u2010\u2011\u2013\u2014"
_COUNTED_LABEL = re.compile(r"\s*[^\W\d_]*\.?\s*[\d.\u2010-\u2014-]*")


@dataclass
class Part:
    """The lines that become one piece."""

    place: Literal["front", "body", "back"]
    head: Line | None
    lines: list[Line] = field(default_factory=list)

    @property
    def title(self) -> str:
        return "" if self.head is None else " ".join(plain(self.head.atoms).split())


# --- lines into parts


def between(line: Line) -> list[object]:
    return [atom.value for atom in line.atoms if atom.what == "between"]


def has_picture(line: Line) -> bool:
    return any(isinstance(what, Picturing) for what in between(line))


def is_heading(line: Line) -> bool:
    """An empty paragraph in a heading style is only a heading if Word prints a number there."""
    if line.level is None or line.made:
        return False
    return not is_blank(line.atoms) or (is_numbered(line) and not has_picture(line))


def is_numbered(line: Line) -> bool:
    return line.form not in (None, "bullet")


def is_empty_item(line: Line) -> bool:
    """A line of a list on which only its number or bullet is seen."""
    if line.form is None or line.level is not None or line.made:
        return False
    return is_blank(line.atoms) and not has_picture(line)


def is_shown(line: Line) -> bool:
    return not is_blank(line.atoms) or has_picture(line) or is_empty_item(line)


def rank(line: Line) -> tuple[int, int]:
    """Lower is higher up: by outline level, and then by the size of the letters."""
    assert line.level is not None
    return line.level, -line.style.size


def without_blanks(lines: list[Line]) -> tuple[list[Line], list[Atom]]:
    """The lines that show something, and what stood on empty ones and found no other place.

    What stood on an empty line goes to the next that has words of its own, or else to the last.
    """
    kept: list[Line] = []
    waiting: list[Atom] = []
    for line in lines:
        if not (is_shown(line) or is_heading(line) or line.made):
            waiting += [
                atom for atom in line.atoms if not isinstance(atom.value, Linking | LinkEnd | str)
            ]
            continue
        kept.append(line)
        if not is_blank(line.atoms) or has_picture(line):
            line.atoms[:0] = waiting
            waiting = []
    own = [line for line in kept if not is_blank(line.atoms)]
    if waiting and own:
        own[-1].atoms += waiting
        waiting = []
    return kept, waiting


def _split(lines: list[Line], place: Literal["front", "body", "back"]) -> list[Part]:
    """The lines divided at the highest headings among them."""
    ranks = [rank(line)[0] for line in lines if is_heading(line)]
    top = min(ranks, default=None)
    parts: list[Part] = []
    for line in lines:
        if is_heading(line) and line.level == top:
            parts.append(Part(place, line))
        elif parts:
            parts[-1].lines.append(line)
        else:
            parts.append(Part(place, None, [line]))
    return parts


def parts_of(lines: list[Line]) -> list[Part]:
    parts = _split(lines, "body")
    if not any(part.head for part in parts):
        return parts
    opening = _split(parts.pop(0).lines, "front") if parts[0].head is None else []
    numbered = [i for i, part in enumerate(parts) if part.head and is_numbered(part.head)]
    if numbered:
        first, last = numbered[0], numbered[-1]
    else:
        # The familiar names only count where such pages stand: before and after everything else.
        first, last = 0, len(parts) - 1
        while first < last and _FRONT.fullmatch(parts[first].title):
            first += 1
        while last > first and _BACK.fullmatch(parts[last].title):
            last -= 1
    for position, part in enumerate(parts):
        part.place = "front" if position < first else "back" if position > last else "body"
    return opening + parts


# --- captions, credits, and the bibliography


def is_caption(line: Line) -> bool:
    return "caption" in line.style.names or any(isinstance(w, Counted) for w in between(line))


def caption_marks(lines: Iterable[Line]) -> set[str]:
    return {
        what.name.lower()
        for line in lines
        if is_caption(line)
        for what in between(line)
        if isinstance(what, Bookmark)
    }


def may_be_credits(part: Part, lines: list[Line]) -> bool:
    """A chapter may begin with a reference to a picture too, so the title has to say it.

    Or the style of the lines, which writer.py gives them under any title.
    """
    if all("picture credit" in line.style.names for line in lines):
        return True
    if part.head is None or is_numbered(part.head):
        return False
    return _CREDITS.search(part.title) is not None


def is_credit(line: Line, captions: set[str]) -> bool:
    """Whether the line begins with a reference to a caption."""
    for atom in line.atoms:
        if isinstance(atom.value, Linking):
            return atom.value.target.lower() in captions
        if atom.what == "node" or (atom.what == "char" and not is_blank([atom])):
            return False
    return False


def credits_in(lines: list[Line], captions: set[str]) -> list[tuple[str, str]]:
    """The bookmark of each caption, and what is said of it."""
    result: list[tuple[str, list[str]]] = []
    open_links: list[bool] = []  # whether each leads to a caption
    for line in lines:
        for atom in line.atoms:
            if isinstance(atom.value, Linking):
                open_links.append(atom.value.target.lower() in captions)
                if not open_links[-1]:
                    continue
                # A long reference goes on in the next paragraph, where it is named again.
                if not result or result[-1][0] != atom.value.target.lower():
                    result.append((atom.value.target.lower(), []))
            elif isinstance(atom.value, LinkEnd):
                open_links = open_links[:-1]
            elif atom.what == "char" and not any(open_links) and result:
                result[-1][1].append(plain([atom]))
    return [(name, "".join(words).strip(_AFTER_LABEL)) for name, words in result]


def without_label(atoms: list[Atom]) -> list[Atom]:
    """A caption without its "Figure 2-5 - ", which the book counts for itself."""
    counted = [i for i, atom in enumerate(atoms) if isinstance(atom.value, Counted)]
    end = counted[-1] + 1 if counted else 0
    if not end or not _COUNTED_LABEL.fullmatch(plain(atoms[:end])):
        places = [i for i, atom in enumerate(atoms) if atom.what in ("char", "break")]
        label = _LABEL.match(plain(atoms))
        end = places[label.end() - 1] + 1 if label else 0
    if not end:
        return atoms
    new = _new_numbers(atoms, end)
    behind = max((i for i in range(end) if atoms[i].what != "between"), default=-1) + 1
    while end < len(atoms) and (
        atoms[end].what in ("between", "break")
        or (atoms[end].what == "char" and str(atoms[end].value) in _AFTER_LABEL)
    ):
        end += 1
    for i in range(behind, end):  # signs that were added behind the label are no words either
        value = atoms[i].value
        if i not in new and isinstance(value, Coming) and value.atom.what == "char":
            if str(value.atom.value) not in _AFTER_LABEL:
                break
            new.add(i)
    return [
        atom
        for i, atom in enumerate(atoms)
        if i not in new and (i >= end or atom.what in ("between", "node"))
    ]


def _new_numbers(atoms: list[Atom], end: int) -> set[int]:
    """Where digits were added to the number of a label that ends here, or put in its place. What
    else was added beside them is no part of the label."""

    def is_digit(at: int) -> bool:
        return 0 <= at < end and atoms[at].what == "char" and str(atoms[at].value).isdigit()

    found: set[int] = set()
    start = 0
    while start <= end and start < len(atoms):
        after = start
        while after < len(atoms) and atoms[after].what == "between":
            after += 1
        added = {
            i: each.atom for i in range(start, after) if isinstance(each := atoms[i].value, Coming)
        }
        said = plain(added.values())
        if said and set(said) <= _IN_NUMBER and (is_digit(start - 1) or is_digit(after)):
            found |= {i for i, atom in added.items() if atom.what != "node"}
        start = after + 1
    return found
