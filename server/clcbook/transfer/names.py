"""Names of people and groups, as people type them."""

import re

from clcbook.sources.fields import MOST_NAMES, TEXT_LENGTH, Json


def words_of(words: str) -> frozenset[str]:
    return frozenset(words.split())


SUFFIX = re.compile(r"(?:Jr|Sr|II|III|IV|Esq|Ph\.?D|D\.?D|M\.?D)\.?")
_PARTICLES = ("van", "von", "de", "der", "den", "la", "le", "du", "di", "da", "ten", "ter", "st.")
GROUP = re.compile(
    r"\b(?:church|churches|society|ministries|ministry|press|association|conference|inc|college|"
    r"university|seminary|committee|board|fellowship|department|office|council|institute|school|"
    r"library|center|centre|staff|editors|company|foundation|mission|missions|alliance|the|of|"
    r"assembly|assemblies|union|bureau|museum|club|congregation|news|wikipedia|encyclopedia)\b",
    re.IGNORECASE,
)
_AND = re.compile(r"\s?,?\s(?:and|&)\s|\s?;\s?")
_SMALL_IN_NAMES = {*_PARTICLES, "and", "of", "the", "for", "in", "et", "al.", "al", "y", "e", "&"}
THE_AUTHOR = "the author"


# What an event or a paper is called, and hardly ever a person.
_THINGS = words_of(
    "meeting meetings show video videos service conference celebration interview report magazine "
    "anniversary advertisement newsletter bulletin dvd concert program recording session banquet "
    "broadcast rules guidelines policy statement handbook manual schedule brochure flyer "
    "announcement update retreat convention rally"
)
_WHEN = words_of(
    "sunday monday tuesday wednesday thursday friday saturday morning afternoon evening night"
)
_ORGANIZATION = re.compile(
    r"\b(?:church|churches|ministry|ministries|society|press|association|committee|board|college|"
    r"university|fellowship)\b",
    re.IGNORECASE,
)


_CHURCH_NAME = re.compile(
    r"(?:The\s)?(?:[A-Z][\w.'\u2019&-]*\s){0,5}(?:Church(?:es)?|Ministry|Ministries)"
    r"(?:\s(?:of|in|at)(?:\s[A-Z][\w.'\u2019-]*){1,4})?(?:,?\sInc\.?)?"
)


def is_church(words: str) -> bool:
    return re.search(r"\b(?:church|churches|ministry|ministries)\b", words, re.I) is not None


def is_church_name(words: str) -> bool:
    """Whether it is that name and no more, unlike "A History of Harbor Church"."""
    return _CHURCH_NAME.fullmatch(words.strip(" .,")) is not None


def is_thing(words: str) -> bool:
    """Whether it names an event or a paper, as "Friday Night" or "Annual Report" do."""
    parts = [part.strip(".,:").lower() for part in words.split()]
    if not parts or ("," in words.strip(" ,") and not _WHEN & set(parts)):
        return False
    if _WHEN & set(parts) or parts[-1] in _THINGS:
        return True
    return bool(_THINGS & set(parts)) and not _ORGANIZATION.search(words)


def is_name(words: str) -> bool:
    """Whether it has the look of names: capital letters, and no sentence."""
    words = words.strip(" ,.;:").replace(" ,", ",")
    parts = words.split()
    return (
        0 < len(parts) <= 25
        and words[0].isalpha()
        and re.search(r"[\d?!:\"\u201c\u201d()\[\]/@#]", words) is None
        and any(part[0].isupper() for part in parts)
        and all(part[0].isupper() or part.lower() in _SMALL_IN_NAMES for part in parts)
        and not (len(parts) == 1 and parts[0].lower() in _NOT_A_NAME)
        and parts[0].lower() not in ("this", "that", "these", "he", "she", "they", "it", "see")
    )


_NOT_A_NAME = {"ibid", "see", "same", "yes", "no", "unknown", "anonymous", "note", "source", "also"}


def names_in(words: str, is_entry: bool = False) -> tuple[list[Json], bool]:
    """The names, and whether it was clear which part of each is the last name."""
    words = re.sub(r",?\s(?:et al\.?|and others)\s*$", "", words.strip(" ,;:"))
    if not re.search(r"(?:\b[A-Z]|\b(?:Jr|Sr|Esq|Inc|Co))\.$", words):
        words = words.rstrip(".")
    if not words:
        return [], True
    if GROUP.search(words) and not re.match(r"^[\w'\u2019-]+, [A-Z]", words):
        return [{"literal": words[:TEXT_LENGTH]}], True
    names: list[Json] = []
    clear = True
    for position, some in enumerate(_AND.split(words)):
        parts = [part.strip() for part in some.split(",") if part.strip()]
        if not parts:
            continue
        if position == 0:
            name, used, clear = _first_name(parts, is_entry)
            names.append(name)
            parts = parts[used:]
        while parts:
            suffix = parts[1] if len(parts) > 1 and SUFFIX.fullmatch(parts[1]) else ""
            names.append(_natural(parts[0], suffix))
            parts = parts[2 if suffix else 1 :]
    return names[:MOST_NAMES], clear


def _first_name(parts: list[str], is_entry: bool) -> tuple[Json, int, bool]:
    """The first of several names, which may have its last name in front."""
    first, *rest = parts
    if rest and (before := re.match(r"((?:Jr|Sr|II|III|IV)\b\.?)\s(.+)", rest[0])):
        rest[:1] = before.groups()  # "Smith, Jr. Robert S."
        name, used, clear = _first_name([first, *rest], is_entry)
        return name, used - 1, clear
    if rest and SUFFIX.fullmatch(rest[0]):
        # "Smith, Jr., Robert S." or "Robert S. Smith, Jr."
        if len(rest) > 1 and not _has_more_words(first):
            return {"family": first, "given": rest[1], "suffix": rest[0]}, 3, True
        return _natural(first, rest[0]), 2, True
    if not rest:
        return _natural(first), 1, True
    is_single = not _has_more_words(first)
    if is_single or is_entry:
        name = {"family": first, "given": rest[0]}
        if len(rest) > 1 and SUFFIX.fullmatch(rest[1]):
            return name | {"suffix": rest[1]}, 3, True
        return name, 2, is_single
    # "Ann Lee, Max" is one or the other, "Ann Lee, Max Poe" are two people.
    return _natural(first), 1, _has_more_words(rest[0])


def _has_more_words(name: str) -> bool:
    words = name.split()
    return len(words) > 1 and words[0].lower() not in _PARTICLES


def _natural(name: str, suffix: str = "") -> Json:
    """A name in the order in which it is said."""
    words = name.split()
    if not suffix and len(words) > 2 and SUFFIX.fullmatch(words[-1]):
        suffix = words.pop()
    at = len(words) - 1
    while at > 1 and words[at - 1].lower() in _PARTICLES:
        at -= 1
    found = {"given": " ".join(words[:at]), "family": " ".join(words[at:]), "suffix": suffix}
    return {part: said for part, said in found.items() if said}


_ONE_NAME = r"[^\W\d_][\w'\u2019-]+"
_EITHER_WAY = re.compile(rf"\s?({_ONE_NAME})\s?,\s?({_ONE_NAME})\s?(?:,|$|and\b|&)")
_INITIALS = r"(?:[A-Z]\.\s?){1,3}"
_GIVEN = rf"(?:{_ONE_NAME}(?:\s{_ONE_NAME})?(?:\s{_INITIALS})?|{_INITIALS}(?:{_ONE_NAME})?)"
_WHOLE = rf"(?:{_ONE_NAME}|[A-Z]\.)(?:\s?(?:{_ONE_NAME}|[A-Z]\.)){{1,3}}"
_IN_FRONT = re.compile(
    rf"\s?({_ONE_NAME}(?:\s{_ONE_NAME}){{0,2}}\s?,\s?(?:(?:Jr|Sr|II|III)\b\.?,?\s)?{_GIVEN}"
    rf"(?:(?:,\s{_WHOLE}){{0,5}},?\s(?:and|&)\s{_WHOLE})?)(?:[.,]\s|(?<=\.)\s?)(?=\S)"
)


def is_either_way(words: str) -> bool:
    """Whether a comma stands between two single names: "Lee, Ann", or a slip for "Ann Lee"."""
    found = _EITHER_WAY.match(words)
    return found is not None and not SUFFIX.fullmatch(found[2]) and not GROUP.search(found[0])


def name_in_front(words: str) -> int:
    """Where the title begins after names in the order of a bibliography, or 0."""
    found = _IN_FRONT.match(words)
    return found.end() if found and is_name(found[1]) and not GROUP.search(found[1]) else 0
