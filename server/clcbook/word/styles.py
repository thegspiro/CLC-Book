"""What the styles and lists of a Word file mean."""

import re
from dataclasses import dataclass, replace

from clcbook.word.package import Element, child


def on(properties: Element | None, name: str) -> bool | None:
    """Whether a switch such as w:b is on or off, or None if it is not there."""
    found = child(properties, name)
    if found is None:
        return None
    return found.get("w:val", "true") not in ("0", "false", "off", "none")


def value(properties: Element | None, *path: str) -> str | None:
    found = child(properties, *path)
    return None if found is None else found.get("w:val")


def number(text: str | None) -> int | None:
    """A whole number as Word writes it, or None for anything else."""
    try:
        return None if text is None else int(float(text))
    except ValueError, OverflowError:
        return None


def indent(properties: Element | None) -> int | None:
    """How far a whole paragraph is set in, in twentieths of a point.

    A paragraph whose first line hangs out is a list or a bibliography, and counts as not set in.
    """
    found = child(properties, "w:ind")
    if found is None:
        return None
    left = number(found.get("w:left") or found.get("w:start"))
    if (number(found.get("w:hanging")) or 0) > 0:
        return 0
    return left


_MOST_NAMES = 50  # no real style is based on so many
_HEADING = re.compile(r"heading ([1-9])")


@dataclass(frozen=True)
class Style:
    names: tuple[str, ...]  # its own first, then those it is based on, in small letters
    level: int | None  # 0 to 8 for a heading
    size: int  # in half points
    bold: bool
    italic: bool
    hidden: bool
    indent: int
    list_id: str | None  # "0" takes a list away that a style before it gave
    list_level: int

    @property
    def name(self) -> str:
        return self.names[0] if self.names else ""


_PLAIN = Style((), None, 20, False, False, False, 0, None, 0)


class Styles:
    def __init__(self, root: Element | None) -> None:
        self._elements: dict[str, Element] = {}
        self._known: dict[str, Style] = {}
        self._default = ""
        self._base = _PLAIN
        if root is None:
            return
        size = number(value(root, "w:docDefaults", "w:rPrDefault", "w:rPr", "w:sz"))
        self._base = replace(_PLAIN, size=size or _PLAIN.size)
        for element in root.iter("w:style"):
            key = element.get("w:styleId", "")
            self._elements[key] = element
            is_default = element.get("w:default") in ("1", "true", "on")
            if is_default and element.get("w:type") == "paragraph":
                self._default = key

    def get(self, key: str | None) -> Style:
        """A paragraph style. An unknown one, or None, is the default style."""
        return self._find(key if key in self._elements else self._default)

    def character(self, key: str | None) -> Style:
        """A character style. An unknown one, or None, says nothing."""
        return self._find(key) if key in self._elements else self._base

    def _find(self, key: str | None) -> Style:
        chain: list[str] = []
        while key in self._elements and key not in chain and key not in self._known:
            chain.append(key)
            key = value(self._elements[key], "w:basedOn")
        style = self._known.get(key or "", self._base)
        for one in reversed(chain):
            style = self._known[one] = self._over(style, self._elements[one])
        return style

    def _over(self, base: Style, element: Element) -> Style:
        """The style of this element, on top of the one it is based on."""
        paragraph, words = child(element, "w:pPr"), child(element, "w:rPr")
        name = (value(element, "w:name") or "").lower()
        level = number(value(paragraph, "w:outlineLvl"))
        if level is None and (heading := _HEADING.fullmatch(name)):
            level = int(heading[1]) - 1  # LibreOffice leaves it to the name
        bold, italic, hidden = on(words, "w:b"), on(words, "w:i"), on(words, "w:vanish")
        set_in = indent(paragraph)
        list_level = number(value(paragraph, "w:numPr", "w:ilvl"))
        return Style(
            names=(name, *base.names)[:_MOST_NAMES],
            level=base.level if level is None else level if 0 <= level <= 8 else None,
            size=number(value(words, "w:sz")) or base.size,
            bold=base.bold if bold is None else bold,
            italic=base.italic if italic is None else italic,
            hidden=base.hidden if hidden is None else hidden,
            indent=base.indent if set_in is None else set_in,
            list_id=value(paragraph, "w:numPr", "w:numId") or base.list_id,
            list_level=base.list_level if list_level is None else list_level,
        )


class Numbering:
    """The forms of the lists: bullet, decimal, and so on."""

    def __init__(self, root: Element | None, styles: Styles | None = None) -> None:
        self._forms: dict[tuple[str, int], str] = {}
        if root is None:
            return
        kinds = {
            element.get("w:abstractNumId"): self._levels(element)
            for element in root.iter("w:abstractNum")
        }
        kind_of = {
            element.get("w:numId"): value(element, "w:abstractNumId")
            for element in root.iter("w:num")
        }
        for element in root.iter("w:abstractNum"):
            # Some lists only name a list style, which names the list that has the levels.
            named = value(element, "w:numStyleLink")
            if named is not None and styles is not None:
                meant = kind_of.get(styles.get(named).list_id)
                kinds[element.get("w:abstractNumId")] = kinds.get(meant, {})
        for element in root.iter("w:num"):
            levels = dict(kinds.get(value(element, "w:abstractNumId"), {}))
            for changed in element.iter("w:lvlOverride"):
                levels |= self._levels(changed)
            for level, form in levels.items():
                self._forms[element.get("w:numId", ""), level] = form

    @staticmethod
    def _levels(element: Element) -> dict[int, str]:
        return {
            number(level.get("w:ilvl")) or 0: value(level, "w:numFmt") or "decimal"
            for level in element.iter("w:lvl")
        }

    def form(self, list_id: str, level: int) -> str | None:
        return self._forms.get((list_id, level))
