"""Words as they are compared when somebody looks for them in a text.

What counts as the same is decided by fold() of Find in the book. A file has more to it: its lines
end where the page did, sometimes in the middle of a word.
"""

import re

from clcbook.writing.find import fold

# A hyphen at the end of a line. The other sign is one that shows only there.
_DIVIDED = re.compile("(?<=\\w)([-\u2010])[^\\S\\n]*\\n\\s*(?=(\\w))|\u00ad\\s*")
_SPACES = re.compile(r"\s\s+")


def _without(found: re.Match[str]) -> int:
    """From where on it is left out. Between small letters the hyphen only divides a word. Before
    anything else it is part of what is written, as in a double name, and only the line end goes."""
    divides = found[1] is None or (found.string[found.start() - 1].isalpha() and found[2].islower())
    return found.start() if divides else found.end(1)


def sought(words: str) -> str:
    """The same as the first of seek(), and quicker."""
    folded, _ = fold(_DIVIDED.sub(lambda it: it[0][: _without(it) - it.start()], words), False)
    return _SPACES.sub(" ", folded).strip()


def seek(words: str) -> tuple[str, list[int]]:
    """The words as they are compared, and for each character of that the place it came from."""
    kept: list[str] = []
    came_from: list[int] = []
    at = 0
    for found in [*_DIVIDED.finditer(words), None]:
        end = len(words) if found is None else _without(found)
        kept.append(words[at:end])
        came_from += range(at, end)
        at = end if found is None else found.end()
    folded, places = fold("".join(kept), False)
    result: list[str] = []
    result_places: list[int] = []
    for index, char in enumerate(folded):
        if char == " " and (not result or result[-1] == " "):
            continue
        result.append(char)
        result_places.append(came_from[index if places is None else places[index]])
    if result and result[-1] == " ":
        result.pop()
        result_places.pop()
    return "".join(result), result_places
