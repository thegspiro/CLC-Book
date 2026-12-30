"""Names said and listed: "Thomas Avery" and "Avery, Thomas".

The browser turns names by the same rules, in web/src/subjects/words.ts. Both are held to the cases
in shared/subjects/name-cases.json.
"""

import re

_SUFFIX = re.compile(r"[JS]r\.?|[JS]R\.?|[js]r\.?|II|III|IV|VI{0,3}|IX")
# What belongs to the last name after it, as in "van Dyke" and "de los Santos".
_PARTICLE = re.compile(
    r"v[ao]n|de[lrn]?|della|d[aiou]|dos|l[ae]|l[ao]s|te[nr]|zu[mr]?|st\.?", re.IGNORECASE | re.ASCII
)
# What stands after a whole name, without its dots.
_DEGREE = re.compile(
    r"MD|DDS|DVM|RN|PhD|EdD|JD|LLD|DD|ThD|ThM|STD|DMin|MDiv|BD|BA|BS|MA|MS|MBA|Esq"
)
_NO_FIRST_NAME = re.compile(r"(?:of|the)\Z|.*[,()]", re.IGNORECASE | re.ASCII)


def _is_suffix(word: str) -> bool:
    return _SUFFIX.fullmatch(word) is not None


def _without_comma(name: str) -> str:
    """What comes after the comma in "Thomas Avery, Jr." is no first name."""
    before, comma, after = name.rpartition(",")
    return f"{before} {after}" if comma and before and _is_suffix(after.strip()) else name


def turned(name: str) -> str:
    """The name of a person as the index has it: "Avery, Thomas" for "Thomas Avery". A name that
    is so already, or that says itself no last name, stays as it is."""
    said = _without_comma(name).split()
    suffix = [said.pop()] if len(said) > 1 and _is_suffix(said[-1]) else []
    # "Catherine of Springfield" has no last name, and what is in brackets is none.
    if len(said) < 2 or any(_NO_FIRST_NAME.match(word) for word in said):
        return name
    at = len(said) - 1
    while at > 0 and _PARTICLE.fullmatch(said[at - 1]):
        at -= 1
    if at == 0:  # all of it is a last name
        return name
    return ", ".join([" ".join(said[at:]), " ".join(said[:at]), *suffix])


def spoken(name: str) -> str:
    """The other way: "Thomas Avery" for "Avery, Thomas". Any other name stays as it is."""
    parts = [part.strip() for part in name.split(",")]
    if not 2 <= len(parts) <= 3 or "" in parts[:2] or _is_suffix(parts[1]):
        return name
    last, first, *suffix = parts
    if suffix and not _is_suffix(suffix[0]):
        return name
    # "Ann Lee, M.D." is said so already, but in "Lee, M.D." these are the letters of first names.
    if _DEGREE.fullmatch(re.sub(r"[.\s]", "", first)) and turned(last) != last:
        return name
    given = first.split()
    if not suffix and len(given) > 1 and _is_suffix(given[-1]):
        suffix = [given.pop()]
    return " ".join([*given, last, *suffix])


def parts(name: str) -> tuple[str, str, str]:
    """The first names, the last name, and what stands after it, as "Jr.". A name that does not say
    which is which, such as "Thomas" or "Catherine of Springfield", is all first names."""
    listed = name if spoken(name) != name else turned(name)
    last, comma, rest = listed.partition(",")
    if not comma or spoken(listed) == listed:
        return " ".join(name.split()), "", ""
    first, _, suffix = rest.partition(",")
    given = first.split()
    if not suffix.strip() and len(given) > 1 and _is_suffix(given[-1]):
        suffix = given.pop()
    return " ".join(given), " ".join(last.split()), suffix.strip()
